"""Plan, execute, reconcile, and review a PatchReplay upgrade comparison."""

import logging
import os
import random
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from uuid import uuid4

import httpx
from sqlalchemy import select

from backend.app.governance import authorize, review_fields
from backend.flagsmith_adapter import FlagsmithAdapter, FlagsmithError
from backend.models import write_lock
from backend.patchreplay.models import PatchAttempt, PatchCampaign
from backend.patchreplay.replay import (
    EDIT_INSTRUCTIONS, ERRORS, LOCAL_EDITORS, STRATEGIES, Checkout, Edits, ReplayError, attempt, cases, digest, runner_image,
    runner_snapshot, verify_history,
)
from backend.policy import sample_ratio_p_value
from backend.providers import ChatProvider, ModelSettings


FLAG = "darwin_patch_strategy"
EVENT_PREFIX = "task"
DEFAULT_CURRENT = "patch-current"
LABELS = {"patch-current": "Minimal edit", "patch-challenger": "Trace the contract"}
BUCKETS = ("both", "current_only", "challenger_only", "neither", "unresolved")
LOGGER = logging.getLogger(__name__)


def get_campaign(session, campaign_id):
    item = session.get(PatchCampaign, campaign_id)
    if item is None:
        raise ReplayError("PatchReplay comparison not found.")
    return item


def trials(session, campaign_id, split=None):
    query = select(PatchAttempt).where(PatchAttempt.campaign_id == campaign_id)
    if split:
        query = query.where(PatchAttempt.split == split)
    return session.scalars(query.order_by(PatchAttempt.ordinal, PatchAttempt.id)).all()


def flag_state(adapter):
    flag = adapter.serving_flag(FLAG)
    return {"enabled": bool(flag.enabled), "value": flag.value}


def finish_flagsmith(adapter, experiment, variant=None):
    state = adapter.experiment_api(f"experiments/{experiment['id']}/")
    if state["status"] == "running":
        state = adapter.complete(experiment["id"], variant)
    expected = "variant" if variant is not None else "control"
    if (state["status"] != "completed" or state.get("rollout_decision") != expected
            or (variant is not None and state.get("rollout_variant") != variant)):
        raise ReplayError("Flagsmith did not record the requested completion decision.")


def image_model(settings):
    if settings.provider != "ollama":
        return None
    url = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434")
    try:
        response = httpx.get(f"{url.rstrip('/')}/api/tags", timeout=8)
        response.raise_for_status()
        item = next((model for model in response.json()["models"] if model["name"] == settings.model), None)
    except (httpx.HTTPError, KeyError, ValueError) as error:
        raise ReplayError("The configured Ollama server did not report its installed models.") from error
    if item is None or not item.get("digest"):
        raise ReplayError(f"Install Ollama model {settings.model} before starting PatchReplay.")
    return item["digest"]


def freeze(db, randomized, ceiling, seed, minimum_win, max_cost, minimum_arm):
    catalog = cases()
    settings = ModelSettings.from_env()
    model = os.getenv("DARWIN_PATCH_MODEL") or settings.model
    settings = settings.model_copy(update={"model": model, "max_tokens": ceiling, "temperature": 0.0, "seed": seed})
    model_digest = image_model(settings)
    image = runner_image()
    current = DEFAULT_CURRENT
    if randomized:
        adapter = FlagsmithAdapter()
        try:
            existing = adapter.optional_serving_flag(FLAG)
            if existing:
                if not existing.enabled or existing.value not in STRATEGIES:
                    raise ReplayError("The PatchReplay flag must serve an enabled, registered strategy.")
                current = existing.value
        finally:
            adapter.close()
    challenger = next(strategy for strategy in STRATEGIES if strategy != current)
    plan = {"settings": settings.model_dump(), "model_digest": model_digest, "runner_image": image,
            "runner_hash": digest(runner_snapshot()), "catalog_hash": digest(catalog), "case_catalog": catalog,
            "strategies": dict(STRATEGIES),
            "edit_instructions": EDIT_INSTRUCTIONS, "edit_schema": Edits.model_json_schema(), "editors": LOCAL_EDITORS, "current": current,
            "challenger": challenger, "randomized_attempts": randomized, "assignment_seed": seed,
            "policy": {"minimum_win": minimum_win, "max_tokens_per_fix": max_cost, "minimum_per_arm": minimum_arm,
                       "no_sealed_losses": True, "needs_sealed_gain": True},
            "public_bugs": sum(case["split"] == "public" for case in catalog),
            "sealed_bugs": sum(case["split"] == "sealed" for case in catalog)}
    campaign_id = f"replay-{uuid4().hex[:12]}"
    paired = [(case["split"], case["id"], strategy) for case in catalog for strategy in (current, challenger)]
    public = [case["id"] for case in catalog if case["split"] == "public"]
    workload = [public[index % len(public)] for index in range(randomized)]
    random.Random(seed).shuffle(workload)
    planned = paired + [("randomized", case_id, None) for case_id in workload]
    with db.begin() as session:
        write_lock(session)
        slot = 1 if randomized else 2
        if session.scalar(select(PatchCampaign.id).where(PatchCampaign.active_slot == slot)):
            raise ReplayError("Another comparison is using this evidence mode. Finish that comparison first.")
        session.add(PatchCampaign(id=campaign_id, status="frozen", active_slot=slot,
                                  plan={**plan, "fingerprint": digest(plan)}, historical={}))
        session.flush()
        session.add_all([PatchAttempt(id=f"patch-{uuid4().hex}", campaign_id=campaign_id, split=split,
                                      ordinal=index + 1, case_id=case_id, strategy=strategy)
                         for index, (split, case_id, strategy) in enumerate(planned)])
    return campaign_id


def phase(db, campaign_id, status, reason=None):
    with db.begin() as session:
        item = get_campaign(session, campaign_id)
        item.status, item.reason = status, reason


def continue_run(db, campaign_id, workers=3):
    try:
        execute_run(db, campaign_id, workers)
    except Exception as error:
        LOGGER.exception("PatchReplay failed for %s", campaign_id)
        with db.begin() as session:
            item = get_campaign(session, campaign_id)
            item.status, item.reason = "interrupted", str(error)[:1200]
            if not item.experiment:
                item.active_slot = None


def execute_run(db, campaign_id, workers):
    with db.begin() as session:
        write_lock(session)
        item = get_campaign(session, campaign_id)
        if item.status != "frozen":
            raise ReplayError("PatchReplay can only execute a frozen comparison once.")
        item.status = "verifying_history"
        plan = item.plan
    catalog = cases()
    if digest(catalog) != plan["catalog_hash"] or digest(runner_snapshot()) != plan["runner_hash"]:
        raise ReplayError("The evaluator or bug catalog changed after the comparison was frozen.")
    if plan["edit_instructions"] != EDIT_INSTRUCTIONS or plan["edit_schema"] != Edits.model_json_schema():
        raise ReplayError("The patch tool changed after the comparison was frozen.")
    settings = ModelSettings.model_validate(plan["settings"])
    if image_model(settings) != plan["model_digest"]:
        raise ReplayError("The model weights changed after the comparison was frozen.")
    checkout = Checkout(catalog)
    image = plan["runner_image"]
    sources = {}
    for case in catalog:
        proof = verify_history(case, checkout, image)
        with db.begin() as session:
            item = get_campaign(session, campaign_id)
            item.historical = {**item.historical, case["id"]: proof}
        if not proof["verified"]:
            raise ReplayError(f"Historical fail/pass verification failed for {case['id']}. See its runner output.")
        sources[case["id"]] = (case, checkout.materialize(case), checkout.protected_tests(case))
    phase(db, campaign_id, "paired")
    execute_split(db, campaign_id, "public", sources, plan, settings, workers)
    phase(db, campaign_id, "sealed")
    if image_model(settings) != plan["model_digest"]:
        raise ReplayError("The model weights changed before the sealed check began.")
    execute_split(db, campaign_id, "sealed", sources, plan, settings, workers)
    if plan["randomized_attempts"]:
        if image_model(settings) != plan["model_digest"]:
            raise ReplayError("The model weights changed before randomized traffic began.")
        randomized_run(db, campaign_id, sources, plan, settings, workers)
    else:
        with db.begin() as session:
            item = get_campaign(session, campaign_id)
            item.status, item.active_slot = "paired_complete", None


def execute_split(db, campaign_id, split, sources, plan, settings, workers, adapter=None):
    with db() as session:
        sample = trials(session, campaign_id, split)
    experiment = None
    if adapter:
        with db() as session:
            experiment = get_campaign(session, campaign_id).experiment
        for row in sample:
            value, variant = adapter.evaluate(FLAG, row.id, experiment["id"], arena=True)
            expected = "control" if value == plan["current"] else plan["challenger"].lower()
            if value not in (plan["current"], plan["challenger"]) or variant != expected:
                raise ReplayError("Flagsmith served a strategy outside the frozen allocation.")
            row.strategy, row.variant = value, variant
            with db.begin() as session:
                saved = session.get(PatchAttempt, row.id)
                saved.strategy, saved.variant = value, variant

    def run(row):
        case, base, tests = sources[row.case_id]
        provider = ChatProvider(settings.provider)
        try:
            return attempt(case, base, tests, plan["runner_image"], plan["strategies"][row.strategy], settings, provider,
                           plan.get("editors", {}).get(row.case_id))
        finally:
            provider.close()

    with ThreadPoolExecutor(max_workers=workers) as pool:
        pending = {pool.submit(run, row): row for row in sample}
        for task in as_completed(pending):
            row = pending[task]
            result = task.result()
            with db.begin() as session:
                session.get(PatchAttempt, row.id).result = result
            if adapter and result["category"] not in ERRORS:
                adapter.track_trial(row.id, result["passed"], prefix=EVENT_PREFIX)


def randomized_run(db, campaign_id, sources, plan, settings, workers):
    current, challenger = plan["current"], plan["challenger"]
    adapter = FlagsmithAdapter()
    try:
        feature, metric, audience = adapter.ensure_arena(FLAG, current, [challenger],
                                                        metric_name="PatchReplay verified fixes", success_event="task_passed")
        before = flag_state(adapter)
        variant = next(item["id"] for item in feature["variants"] if item["key"] == challenger.lower())
        phase(db, campaign_id, "randomized")
        experiment = adapter.create_experiment(f"PatchReplay {campaign_id}",
                                               "A strategy improves verified repository fixes under the same token ceiling.",
                                               feature["id"], metric, current, {variant: 50}, audience)
        experiment_id = experiment["id"]
        with db.begin() as session:
            get_campaign(session, campaign_id).experiment = {
                "id": experiment_id, "url": adapter.experiment_url(experiment_id), "metric_id": metric,
                "variant_id": variant, "before": before, "results": None, "reconciled": False,
            }
        remote = adapter.experiment_api(f"experiments/{experiment_id}/start/", method="POST")
        if remote.get("status") != "running":
            raise ReplayError("Flagsmith did not start the experiment.")
        default = adapter.serving_flag(FLAG, f"patch-serving-{uuid4()}")
        if not default.enabled or default.value != current or (default.experiment and default.experiment.in_experiment):
            raise ReplayError("The PatchReplay experiment affected an ordinary serving identity.")
        execute_split(db, campaign_id, "randomized", sources, plan, settings, workers, adapter)
        adapter.flush()
    finally:
        adapter.close()
    phase(db, campaign_id, "awaiting_results")


def totals(rows):
    completed = [row for row in rows if row.result is not None]
    verified = sum(item.result["passed"] for item in completed)
    token_counts = [item.result.get("tokens") for item in completed]
    tokens = sum(token_counts) if completed and all(count is not None for count in token_counts) else None
    return {"attempts": len(completed), "distinct_bugs": len({item.case_id for item in completed}), "fixes": verified,
            "tokens": tokens, "tokens_per_fix": round(tokens / verified, 2) if tokens is not None and verified else None,
            "statuses": dict(Counter(item.result["category"] for item in completed))}


def paired_report(rows, current, challenger):
    grouped = {key: [] for key in BUCKETS}
    for case_id in dict.fromkeys(row.case_id for row in rows):
        pair = {row.strategy: row.result for row in rows if row.case_id == case_id}
        baseline, upgrade = pair.get(current), pair.get(challenger)
        if any(result is None or result["category"] in ERRORS for result in (baseline, upgrade)):
            bucket = "unresolved"
        else:
            bucket = {(True, True): "both", (True, False): "current_only", (False, True): "challenger_only",
                      (False, False): "neither"}[(baseline["passed"], upgrade["passed"])]
        grouped[bucket].append(case_id)
    return grouped


def decision(plan, sealed, experiment, attempts):
    current, challenger = plan["current"], plan["challenger"]
    if not experiment or not experiment.get("results"):
        return {"eligible": False, "reasons": ["A completed, reconciled Flagsmith result is required."], "win_probability": None}
    chance = experiment.get("win_probability")
    policy = plan["policy"]
    reasons = []
    if not experiment["reconciled"]:
        reasons.append("Flagsmith exposures and conversions have not reconciled with the randomized attempts.")
    if experiment["ratio_mismatch"]:
        reasons.append("Randomized traffic has a sample-ratio mismatch.")
    if any(row.result is None or row.result["category"] in ERRORS for row in attempts):
        reasons.append("At least one planned attempt has no reliable result.")
    if any(row.result and row.result["category"] in {"integrity_rejected", "resource_limit", "timeout"}
           for row in attempts if row.strategy == challenger):
        reasons.append("The challenger breached the patch integrity or sandbox rules.")
    if min(experiment["arms"][key]["attempts"] for key in (current, challenger)) < policy["minimum_per_arm"]:
        reasons.append(f"The frozen policy requires {policy['minimum_per_arm']} randomized attempts in each arm.")
    if chance is None or chance < policy["minimum_win"]:
        reasons.append(f"Flagsmith did not establish the frozen {policy['minimum_win']:.0%} win probability threshold.")
    if sealed["current_only"]:
        reasons.append("The challenger lost a fix on the sealed set.")
    if sealed["unresolved"] or not sealed["challenger_only"]:
        reasons.append("The sealed check requires a verified gain and a result for every pair.")
    cost = experiment["arms"][challenger]["tokens_per_fix"]
    if cost is None or cost > policy["max_tokens_per_fix"]:
        reasons.append(f"Randomized cost per verified fix is unavailable or above {policy['max_tokens_per_fix']} completion tokens.")
    return {"eligible": not reasons, "reasons": reasons or ["All frozen criteria passed. A maintainer must approve rollout."],
            "win_probability": chance}


def analyze(db, campaign_id, wait=35):
    with db() as session:
        item = get_campaign(session, campaign_id)
        if item.status not in {"awaiting_results", "awaiting_review"}:
            raise ReplayError("Finish randomized traffic before reading Flagsmith results.")
        plan, experiment = item.plan, dict(item.experiment)
        sample = trials(session, campaign_id, "randomized")
    if len(sample) != plan["randomized_attempts"] or any(row.result is None or row.strategy is None for row in sample):
        raise ReplayError("Analyze requires every frozen randomized attempt to have a recorded assignment and outcome.")
    keys = {plan["current"]: "control", plan["challenger"]: plan["challenger"].lower()}
    arms = {strategy: totals([row for row in sample if row.strategy == strategy]) for strategy in keys}
    adapter = FlagsmithAdapter()
    path = f"experiments/{experiment['id']}/results/"
    end = time.monotonic() + wait
    try:
        try:
            adapter.experiment_api(path + "refresh/", method="POST")
        except FlagsmithError as error:
            if "429" not in str(error):
                raise
        while True:
            observed = adapter.experiment_api(path)["results"] or {}
            payload = observed.get("payload") or {}
            metric = next((item for item in payload.get("metrics", []) if item["metric_id"] == experiment["metric_id"]), {})
            counts = metric.get("variants", {})
            reconciled = bool(metric) and all(counts.get(key, {}).get("n", 0) == arms[strategy]["attempts"] and
                                              counts.get(key, {}).get("sum", 0) == arms[strategy]["fixes"]
                                              for strategy, key in keys.items())
            if reconciled or time.monotonic() >= end:
                break
            time.sleep(3)
    finally:
        adapter.close()
    chance = (metric.get("inference", {}).get(keys[plan["challenger"]]) or {}).get("chance_to_win")
    ratios = [payload.get("srm_p_value"), sample_ratio_p_value([arm["attempts"] for arm in arms.values()])]
    with db.begin() as session:
        write_lock(session)
        item = get_campaign(session, campaign_id)
        if item.status not in {"awaiting_results", "awaiting_review"}:
            raise ReplayError("The comparison moved to release review while results were loading.")
        item.experiment = {**experiment, "results": observed or None, "counts": counts, "arms": arms,
                           "ratio_mismatch": any(value is not None and value < .01 for value in ratios),
                           "reconciled": reconciled, "win_probability": chance}
        item.status = "awaiting_review" if reconciled else "awaiting_results"
        item.reason = None if reconciled else "The warehouse is still reconciling. Refresh after event ingestion."


def close_ineligible(db, campaign_id):
    """Conclude a blocked experiment with the same ordinary-traffic strategy."""
    with db.begin() as session:
        write_lock(session)
        item = get_campaign(session, campaign_id)
        if item.status not in {"awaiting_review", "closing_control"} or item.review or not item.experiment:
            raise ReplayError("Only a reconciled experiment with a blocked rollout can close on control.")
        plan, experiment = item.plan, item.experiment
        rows = trials(session, campaign_id)
        sealed = paired_report([row for row in rows if row.split == "sealed"], plan["current"], plan["challenger"])
        verdict = decision(plan, sealed, experiment, rows)
        if verdict["eligible"] or not experiment["reconciled"]:
            raise ReplayError("The control close requires a reconciled result that blocks rollout.")
        item.status = "closing_control"
    adapter = FlagsmithAdapter()
    try:
        before = flag_state(adapter)
        if before != experiment["before"]:
            raise ReplayError("The serving flag changed since the experiment began.")
        finish_flagsmith(adapter, experiment)
        adapter.verify_release(FLAG, plan["current"])
        after = flag_state(adapter)
    finally:
        adapter.close()
    with db.begin() as session:
        item = get_campaign(session, campaign_id)
        item.experiment = {**experiment, "policy_close": {"actor": "policy", "before": before, "after": after,
                          "at": datetime.now(timezone.utc).isoformat(), "reasons": verdict["reasons"]}}
        item.status, item.active_slot = "policy_retained", None


def review(db, campaign_id, action, who, notes, token):
    authorize(token)
    who, notes = review_fields(who, notes)
    adapter = FlagsmithAdapter()
    try:
        with db.begin() as session:
            write_lock(session)
            item = get_campaign(session, campaign_id)
            if item.review and item.review["status"] == "applied":
                raise ReplayError("A maintainer already recorded the final decision.")
            if item.status not in {"awaiting_review", "awaiting_results", "interrupted", "applying_review", "policy_retained"} or not item.experiment:
                raise ReplayError("This comparison has no Flagsmith rollout awaiting review.")
            if item.status == "policy_retained" and action != "retain":
                raise ReplayError("This experiment already closed on control.")
            plan, experiment = item.plan, item.experiment
            if item.review and item.review["action"] != action:
                raise ReplayError("Retry the pending decision using its original action.")
            if not item.review:
                sample = trials(session, campaign_id)
                sealed = paired_report([row for row in sample if row.split == "sealed"], plan["current"], plan["challenger"])
                report = decision(plan, sealed, experiment, sample)
                if action == "rollout" and not report["eligible"]:
                    raise ReplayError("Rollout is blocked by the frozen release policy.")
                before = flag_state(adapter)
                if before != experiment["before"]:
                    raise ReplayError("The serving flag changed since the experiment began.")
                item.review = {"status": "pending", "action": action, "who": who, "notes": notes,
                               "approved_at": datetime.now(timezone.utc).isoformat(), "before": before, "after": None,
                               "plan": plan["fingerprint"], "policy_decision": report}
                item.status = "applying_review"
            record = dict(item.review)
        target = plan["challenger"] if action == "rollout" else plan["current"]
        finish_flagsmith(adapter, experiment, experiment["variant_id"] if action == "rollout" else None)
        if action == "rollout":
            adapter.restore(FLAG, target)
        else:
            adapter.verify_release(FLAG, target)
        after = flag_state(adapter)
        with db.begin() as session:
            item = get_campaign(session, campaign_id)
            item.review = {**record, "status": "applied", "after": after, "applied_at": datetime.now(timezone.utc).isoformat()}
            item.status, item.active_slot = ("rolled_out" if action == "rollout" else "retained"), None
            return item.review
    finally:
        adapter.close()
