"""Local campaign runner and portable saved-patch reproduction."""

import argparse
import json
from zipfile import ZipFile

from dotenv import load_dotenv

from backend.models import database
from backend.patchreplay.api import Start, archive, comparison, rerun
from backend.patchreplay.campaign import analyze, close_ineligible, continue_run, freeze
from backend.patchreplay.replay import Edits, ReplayError, apply_edits, cases, diff, digest, evaluate, runner_image, runner_snapshot


def rerun_bundle(filename):
    with ZipFile(filename) as bundle:
        manifest = json.loads(bundle.read("manifest.json"))
        case = next((case for case in cases() if case == manifest["case"]), None)
        if not case:
            raise ReplayError("The archive does not refer to a registered historical bug.")
        sources = {name.removeprefix("checkout/"): bundle.read(name).decode() for name in bundle.namelist() if name.startswith("checkout/")}
        checks = {name.removeprefix("checks/"): bundle.read(name).decode() for name in bundle.namelist() if name.startswith("checks/")}
        if digest(sources) != manifest["base_hash"] or digest(checks) != manifest["tests_hash"]:
            raise ReplayError("The checkout or protected test contents differ from the manifest.")
        if digest(runner_snapshot()) != manifest["runner_hash"]:
            raise ReplayError("Use the Darwin revision that produced this bundle to reproduce it.")
        edits = Edits.model_validate_json(bundle.read("edits.json")).edits
        if digest([edit.model_dump() for edit in edits]) != manifest["edits_hash"]:
            raise ReplayError("The saved edits differ from the manifest.")
        patched = apply_edits(case, sources, edits)
        if digest(diff(sources, patched)) != manifest["patch_hash"] or bundle.read("patch.diff").decode() != diff(sources, patched):
            raise ReplayError("The saved diff does not match the materialized patch.")
    observed = evaluate(case, patched, checks, runner_image())
    return {**observed, "recorded_category": manifest["recorded_category"],
            "reproduced": observed["category"] == manifest["recorded_category"]}


def main():
    load_dotenv()
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    run = actions.add_parser("run")
    run.add_argument("--randomized-attempts", type=int, default=120)
    run.add_argument("--token-ceiling", type=int, default=850)
    run.add_argument("--minimum-arm", type=int, default=50)
    run.add_argument("--workers", type=int, default=3)
    for name in ("show", "analyze", "close-ineligible", "rerun", "export", "rerun-bundle"):
        sub = actions.add_parser(name)
        sub.add_argument("value")
        if name == "export":
            sub.add_argument("filename")
    args = parser.parse_args()
    if args.action == "rerun-bundle":
        print(json.dumps(rerun_bundle(args.value), indent=2))
        return
    db = database()
    if args.action == "run":
        plan = Start(randomized_attempts=args.randomized_attempts, token_ceiling=args.token_ceiling,
                     workers=args.workers, minimum_arm=args.minimum_arm)
        campaign_id = freeze(db, plan.randomized_attempts, plan.token_ceiling, plan.seed, plan.minimum_win,
                             plan.max_tokens_per_fix, plan.minimum_arm)
        print(campaign_id, flush=True)
        continue_run(db, campaign_id, plan.workers)
        outcome = comparison(db, campaign_id)["campaign"]
        print(json.dumps({key: outcome[key] for key in ("id", "status", "reason", "paired", "sealed", "progress")}, indent=2))
        if outcome["status"] == "interrupted":
            raise SystemExit(1)
    elif args.action == "export":
        with open(args.filename, "wb") as output:
            output.write(archive(db, args.value))
    elif args.action == "rerun":
        print(json.dumps(rerun(db, args.value), indent=2))
    else:
        if args.action == "analyze":
            analyze(db, args.value, wait=45)
        if args.action == "close-ineligible":
            close_ineligible(db, args.value)
        print(json.dumps(comparison(db, args.value)["campaign"], indent=2, default=str))


if __name__ == "__main__":
    main()
