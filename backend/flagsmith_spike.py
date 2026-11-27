"""Verify the SDK-to-warehouse-to-rollout path with labeled simulation traffic."""

import argparse
import json
import time
from collections import Counter
from uuid import uuid4

from dotenv import load_dotenv

from backend.flagsmith_adapter import FlagsmithAdapter, FlagsmithError


CONTROL = "simulation-control"
CHALLENGER = "simulation-challenger"


def run(adapter, count):
    warehouses = adapter.experiment_api("warehouse-connections/")
    if isinstance(warehouses, dict):
        warehouses = warehouses.get("results", [])
    if not any(connection["status"] == "connected" for connection in warehouses):
        raise FlagsmithError("Connect the warehouse before running the spike.")

    name = f"darwin_simulation_{uuid4().hex[:8]}"
    adapter.cli("feature", "create", name, "--value", CONTROL, "--enabled")
    adapter.cli("feature", "variant", "add", name, "--value", CHALLENGER,
                "--key", "challenger", "--weight", "0")
    feature = adapter.cli("feature", "get", name)
    variant = next(item for item in feature["variants"] if item["key"] == "challenger")
    metric = adapter.experiment_api("experiment-metrics/", method="POST", body={
        "name": f"Simulation pass {name}", "aggregation": "occurrence", "direction": "up",
        "definition": {"version": 1, "event": "darwin_simulation_passed"},
    })
    experiment = adapter.create_experiment(
        f"Simulation | {name}", "Verify the exposure, conversion and rollout integration.",
        feature["id"], metric["id"], CONTROL, {variant["id"]: 50},
    )
    experiment_id = experiment["id"]
    path = f"experiments/{experiment_id}/"
    print(f"Simulation | {adapter.experiment_url(experiment_id)}", flush=True)
    experiment = adapter.experiment_api(path + "start/", method="POST")
    if experiment["status"] != "running":
        raise FlagsmithError("Expected a running experiment.")

    try:
        adapter.cli("flag", "update", name, "--value", CONTROL, "--yes")
    except FlagsmithError as error:
        if "experiment" not in str(error).lower():
            raise
        print(f"Simulation | running flag edit rejected: {error}", flush=True)
    else:
        print("Simulation | CLI accepted a default-state write during the experiment.", flush=True)

    exposures = Counter()
    passed = Counter()
    for _ in range(count):
        identity = f"trial-{uuid4()}"
        value, key = adapter.evaluate(name, identity, experiment_id)
        if (key, value) not in {("control", CONTROL), ("challenger", CHALLENGER)}:
            raise FlagsmithError(f"Unexpected simulation assignment: {(key, value)}")
        exposures[key] += 1
        success = exposures[key] % 4 != 0 if key == "challenger" else exposures[key] % 4 == 0
        adapter.track_trial(identity, success, prefix="darwin_simulation")
        passed[key] += success
    adapter.sdk.flush_events()
    print(json.dumps({"source": "Simulation", "experiment_id": experiment_id, "flag": name,
                      "variant_id": variant["id"], "exposures": exposures, "passes": passed}), flush=True)
    adapter.experiment_api(path + "results/refresh/", method="POST")
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        result = adapter.experiment_api(path + "results/")["results"]
        metrics = ((result or {}).get("payload") or {}).get("metrics", [])
        if metrics:
            metric_result = metrics[0]
            observed = metric_result.get("variants", {})
            chance = metric_result.get("inference", {}).get("challenger", {}).get("chance_to_win")
            if (chance is None or any(observed.get(key, {}).get("n") != exposures[key]
                                      or observed.get(key, {}).get("sum") != passed[key]
                                      for key in ("control", "challenger"))):
                raise FlagsmithError("Simulation results are incomplete. Read or refresh the result after ingestion.")
            print(json.dumps({"source": "Simulation", "results": result}, indent=2))
            return
        time.sleep(3)
    raise FlagsmithError("Results are pending. Read them with the results command.")


def main():
    load_dotenv()
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    start = actions.add_parser("run")
    start.add_argument("--identities", type=int, default=180)
    results = actions.add_parser("results")
    results.add_argument("experiment_id")
    results.add_argument("--refresh", action="store_true")
    complete = actions.add_parser("complete", help="Approve rollout on the isolated simulation flag")
    complete.add_argument("experiment_id")
    complete.add_argument("flag")
    complete.add_argument("variant_id", type=int)
    args = parser.parse_args()
    adapter = FlagsmithAdapter()
    try:
        if args.action == "run":
            if args.identities < 150:
                parser.error("Use at least 150 identities to allow for the per-arm minimum.")
            run(adapter, args.identities)
        elif args.action == "results":
            path = f"experiments/{args.experiment_id}/results/"
            if args.refresh:
                adapter.experiment_api(path + "refresh/", method="POST")
            print(json.dumps({"source": "Simulation", **adapter.experiment_api(path)}, indent=2))
        else:
            experiment = adapter.experiment_api(f"experiments/{args.experiment_id}/")
            feature = adapter.cli("feature", "get", args.flag)
            if (not args.flag.startswith("darwin_simulation_") or feature["id"] != experiment["feature"]["id"]
                    or not experiment["name"].startswith("Simulation | ")):
                parser.error("The completion command only rolls out this spike's simulation flags.")
            finished = adapter.complete(args.experiment_id, args.variant_id)
            values = {adapter.serving_flag(args.flag, f"verify-{uuid4()}").value for _ in range(12)}
            if finished["status"] != "completed" or values != {CHALLENGER}:
                raise FlagsmithError(f"Expected the completed experiment to serve {CHALLENGER}: {values}")
            print(f"Simulation | completed experiment {args.experiment_id}, serving {values.pop()}.")
    finally:
        adapter.close()


if __name__ == "__main__":
    main()
