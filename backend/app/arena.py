import os
import sqlite3
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import closing
from dataclasses import asdict
from uuid import uuid4

from sqlalchemy import select as query
from sqlalchemy.exc import IntegrityError

from backend.app.benchmark import load, planned_tasks
from backend.app.generation import FINITE_FOR, generate_answer
from backend.executor import Execution, execute, extract_code
from backend.flagsmith_adapter import FlagsmithAdapter, FlagsmithError
from backend.models import Arena, Genome, Release, Trial, Workspace, audit, utcnow, write_lock
from backend.policy import SelectionPolicy, sample_ratio_p_value, select, summarize
from backend.providers import ChatProvider, InferenceError, ModelSettings


BASELINE = "Implement the requested Python function directly. Return the final code in one Python code block."
STRATEGIES = [
    ("G02", "Plan first", "Think through the function contract and edge cases before implementing. Briefly plan the algorithm, including how to handle empty inputs, duplicate values and boundary conditions when relevant. Then return the final code in one Python code block.",
     "Test whether explicit planning improves correctness on boundary cases."),
    ("G03", "Self-critique", "Work out an implementation privately in your response, then challenge it with concrete counterexamples. Check the exact return type, tie breaking, negative inputs and boundary cases where relevant. Correct any issue you find and finish with exactly one Python code block containing only the final implementation.",
     "Test whether a counterexample pass catches contract and edge-case mistakes."),
]


class ArenaError(RuntimeError):
    pass


def seed(db):
    with db.begin() as session:
        write_lock(session)
        if session.get(Workspace, 1):
            return
        settings = ModelSettings.from_env().model_dump()
        session.add(Genome(id="G01", name="Direct baseline", prompt=BASELINE,
                           rationale="Direct implementation with fixed inference settings.", settings=settings))
        session.flush()
        for genome_id, name, prompt, reason in STRATEGIES:
            session.add(Genome(id=genome_id, name=name, parent_id="G01", prompt=prompt,
                               rationale=reason, settings=settings.copy()))
        workspace = Workspace(id=1, champion_id="G01", flag=os.getenv("DARWIN_FLAG", "darwin_strategy"))
        session.add(workspace)
        audit(session, "workspace_initialized", champion="G01")


def get_arena(session, arena_id):
    arena = session.get(Arena, arena_id)
    if arena is None:
        raise ArenaError(f"Arena {arena_id} was not found.")
    return arena


def transition(session, arena, status, reason=None):
    before = arena.status
    arena.status = status
    arena.reason = reason
    if status in {"closed", "released", "abandoned"}:
        arena.active_slot = None
        arena.finished_at = utcnow()
    audit(session, "arena_transition", arena_id=arena.id, previous=before, status=status, reason=reason)


def create_arena(db, challengers, size, seed_value, policy, *, compare_models=False):
    if len(set(challengers)) != len(challengers) or not 1 <= len(challengers) <= 2:
        raise ArenaError("Choose one or two distinct challengers.")
    minimum = 60 * (len(challengers) + 1)
    if not minimum <= size <= 2000:
        raise ArenaError(f"Choose a fixed sample size between {minimum} and 2000 trials.")
    tasks = planned_tasks(load("arena"), size, seed_value)
    arena_id = f"arena-{uuid4().hex[:10]}"
    try:
        with db.begin() as session:
            write_lock(session)
            if session.scalar(query(Release.id).where(Release.status == "pending").limit(1)):
                raise ArenaError("A previous release is pending verification.")
            workspace = session.get(Workspace, 1)
            champion = session.get(Genome, workspace.champion_id)
            baseline_settings = ModelSettings.model_validate(champion.settings).model_dump()
            models = {champion.id: champion.settings["model"]}
            contracts = {champion.id: champion.settings.get("code_contract")}
            for genome_id in challengers:
                candidate = session.get(Genome, genome_id)
                if not candidate or candidate.id == champion.id:
                    raise ArenaError("Each challenger must be a registered genome other than the champion.")
                permitted = {**baseline_settings, "model": candidate.settings["model"]} if compare_models else baseline_settings
                if ModelSettings.model_validate(candidate.settings).model_dump() != permitted:
                    raise ArenaError("Challengers must share the champion's fixed inference settings. Use --compare-models to compare model versions.")
                models[candidate.id] = candidate.settings["model"]
                contracts[candidate.id] = candidate.settings.get("code_contract")
            if any(contract not in (None, FINITE_FOR) for contract in contracts.values()):
                raise ArenaError("The arena references an unknown generation contract.")
            arena = Arena(id=arena_id, status="planned", active_slot=1, champion_id=champion.id,
                          challengers=challengers, size=size, seed=seed_value, policy=asdict(policy))
            session.add(arena)
            session.flush()
            session.add_all(Trial(id=f"trial-{uuid4()}", arena_id=arena_id, ordinal=index,
                                  split="arena", task_id=task.id, difficulty=task.difficulty)
                            for index, task in enumerate(tasks, 1))
            audit(session, "arena_planned", arena_id=arena_id, size=size, seed=seed_value,
                  champion=champion.id, challengers=challengers, policy=arena.policy, models=models, contracts=contracts)
    except IntegrityError as error:
        raise ArenaError("Another arena or release already owns the active slot.") from error
    return arena_id


def score(provider, genome, task):
    started = time.monotonic()
    try:
        generated, contract_failure = generate_answer(provider, genome, task.prompt)
    except InferenceError as error:
        return {"passed": False, "category": "inference", "detail": str(error),
                "latency_ms": round((time.monotonic() - started) * 1000)}
    result = (Execution(False, "generation_contract", contract_failure) if contract_failure
              else execute(extract_code(generated.output), task.tests))
    return {"passed": result.passed, "tokens": generated.tokens, "guardrail": result.guardrail,
            "latency_ms": round((time.monotonic() - started) * 1000), "category": result.category,
            "detail": result.detail, "output": generated.output[:30_000]}


def run_arena(db, arena_id, workers=3, *, resume=False):
    with db() as session:
        path = session.get_bind().url.database
    if path is None or path == ":memory:":
        return _run_arena(db, arena_id, workers, resume)
    # SQLite releases this separate process lock automatically when a runner exits.
    with closing(sqlite3.connect(f"{path}.arena-runner.sqlite3", timeout=0)) as lock:
        try:
            lock.execute("BEGIN EXCLUSIVE")
        except sqlite3.OperationalError as error:
            if error.sqlite_errorcode in {sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED}:
                raise ArenaError("An arena runner already owns this workspace.") from error
            raise
        return _run_arena(db, arena_id, workers, resume)


def _run_arena(db, arena_id, workers, resume):
    adapter = FlagsmithAdapter()
    provider = None
    claimed = False
    try:
        with db.begin() as session:
            write_lock(session)
            arena = get_arena(session, arena_id)
            if resume:
                if arena.status not in {"starting", "running", "interrupted"} or arena.experiment_id is None:
                    raise ArenaError("Resume requires an interrupted arena with a recorded Flagsmith experiment.")
            elif arena.status != "planned":
                raise ArenaError("Only a planned arena can start.")
            flag = session.get(Workspace, 1).flag
            genomes = {key: session.get(Genome, key) for key in [arena.champion_id, *arena.challengers]}
            trials = session.scalars(query(Trial).where(Trial.arena_id == arena.id).order_by(Trial.ordinal)).all()
            transition(session, arena, "starting")
            if resume:
                retained = sum(trial.completed_at is not None for trial in trials)
                audit(session, "arena_resumed", arena_id=arena_id, retained=retained, pending=len(trials) - retained)
        claimed = True

        if resume:
            experiment_id = arena.experiment_id
            started = adapter.experiment_api(f"experiments/{experiment_id}/")
        else:
            feature, metric, audience = adapter.ensure_arena(flag, arena.champion_id, arena.challengers)
            options = {item["value"]: item["id"] for item in feature["variants"]}
            allocations = {variant: 100 / len(genomes) if genome in arena.challengers else 0
                           for genome, variant in options.items()}
            experiment = adapter.create_experiment(f"DARWIN | {arena.id}",
                                                   "The challenger genome changes hidden-test pass probability.",
                                                   feature["id"], metric, arena.champion_id, allocations, audience)
            experiment_id = experiment["id"]
            with db.begin() as session:
                row = get_arena(session, arena_id)
                row.experiment_id = experiment_id
                row.experiment_url = adapter.experiment_url(experiment_id)
                row.metric_id = metric
                row.variant_ids = {key: options[key] for key in arena.challengers}
                audit(session, "flagsmith_experiment_created", arena_id=arena_id, experiment_id=experiment_id)
            started = adapter.experiment_api(f"experiments/{experiment_id}/start/", method="POST")
        if started["status"] != "running":
            raise ArenaError("The recorded Flagsmith experiment must be running.")
        default = adapter.serving_flag(flag, f"serve-{uuid4()}")
        if default.value != arena.champion_id or (default.experiment and default.experiment.in_experiment):
            raise ArenaError("The Flagsmith experiment leaked outside its intended trial audience.")
        with db.begin() as session:
            transition(session, get_arena(session, arena_id), "running")
        print(f"{arena_id} | {len(trials)} planned trials | {adapter.experiment_url(experiment_id)}", flush=True)
        provider = ChatProvider(genomes[arena.champion_id].settings["provider"])
        tasks = {task.id: task for task in load("arena")}

        def assign_trial(trial):
            try:
                value, variant = adapter.evaluate(flag, trial.id, experiment_id, arena=True)
                if value not in genomes or variant != ("control" if value == arena.champion_id else value.lower()):
                    raise FlagsmithError("Flagsmith returned an unexpected strategy or variant key.")
            except Exception as error:
                return trial, None, None, str(error)[:600]
            return trial, value, variant, None

        def evaluate_trial(assigned):
            trial, value, variant, error = assigned
            if error is not None:
                return trial.id, {"passed": False, "category": "assignment", "detail": error}
            outcome = score(provider, genomes[value], tasks[trial.task_id])
            return trial.id, {**outcome, "genome_id": value, "variant_key": variant}

        def run_trial(trial):
            return evaluate_trial(assign_trial(trial))

        def complete_trials(futures, count):
            for future in as_completed(futures):
                trial_id, outcome = future.result()
                with db.begin() as session:
                    record = session.get(Trial, trial_id)
                    for attribute, value in outcome.items():
                        setattr(record, attribute, value)
                    record.completed_at = utcnow()
                if record.genome_id:
                    adapter.track_trial(record.id, record.passed)
                count += 1
                if count % 15 == 0 or count == len(trials):
                    print(f"{arena_id} | {count}/{len(trials)} trials completed", flush=True)
            return count

        models = {key: genome.settings["model"] for key, genome in genomes.items()}
        with ThreadPoolExecutor(max_workers=workers) as executor:
            if not resume and len(set(models.values())) == 1:
                complete_trials([executor.submit(run_trial, trial) for trial in trials], 0)
            else:
                # Preserve Flagsmith assignment and keep one model warm through each inference batch.
                batches = defaultdict(list)
                count = 0
                for assigned in executor.map(assign_trial, trials):
                    trial, genome, variant, error = assigned
                    if trial.completed_at is None:
                        batches[models.get(genome)].append(assigned)
                        continue
                    if error is not None or (genome, variant) != (trial.genome_id, trial.variant_key):
                        raise ArenaError(f"Assignment drift for completed trial {trial.id}.")
                    # Occurrence measurements deduplicate by identity. Replay committed outcomes after a crash.
                    adapter.track_trial(trial.id, trial.passed)
                    count += 1
                for batch in batches.values():
                    count = complete_trials([executor.submit(evaluate_trial, assigned) for assigned in batch], count)
        adapter.sdk.flush_events()
        with db.begin() as session:
            transition(session, get_arena(session, arena_id), "awaiting_results")
        return analyze(db, arena_id, adapter)
    except Exception as error:
        if claimed:
            with db.begin() as session:
                current = get_arena(session, arena_id)
                if current.status in {"starting", "running"}:
                    transition(session, current, "interrupted", str(error)[:600])
        raise
    finally:
        if provider:
            provider.close()
        adapter.close()


def analyze(db, arena_id, adapter):
    with db() as session:
        arena = get_arena(session, arena_id)
        if arena.status != "awaiting_results":
            raise ArenaError("Analysis is available after the predefined arena sample finishes.")
        flag = session.get(Workspace, 1).flag
        models = {key: session.get(Genome, key).settings["model"] for key in [arena.champion_id, *arena.challengers]}
        trials = session.scalars(query(Trial).where(Trial.arena_id == arena.id, Trial.split == "arena")).all()
    if len(trials) != arena.size or any(record.completed_at is None for record in trials):
        raise ArenaError("Analysis requires the complete planned sample.")
    path = f"experiments/{arena.experiment_id}/results/"
    try:
        adapter.experiment_api(path + "refresh/", method="POST")
    except FlagsmithError as error:
        if "429" not in str(error):
            raise
    by_genome = defaultdict(list)
    for trial in trials:
        by_genome[trial.genome_id].append(trial)
    keys = {arena.champion_id: "control", **{key: key.lower() for key in arena.challengers}}
    local = {genome: summarize(by_genome[genome]) for genome in keys}
    issue = None
    if any(trial.category in {"assignment", "inference", "infrastructure"} for trial in trials):
        issue = "Assignment, inference or sandbox infrastructure failed on at least one trial."
    deadline = time.monotonic() + 45
    while True:
        result = adapter.experiment_api(path)["results"] or {}
        payload = result.get("payload") or {}
        metric = next((item for item in payload.get("metrics", []) if item["metric_id"] == arena.metric_id), {})
        observed = metric.get("variants", {})
        reconciled = all(observed.get(key, {}).get("n", 0) == local[genome]["n"] and
                         observed.get(key, {}).get("sum", 0) == local[genome]["passes"]
                         for genome, key in keys.items())
        if metric and (reconciled or issue) or time.monotonic() >= deadline:
            break
        time.sleep(3)
    if not metric or not reconciled and not issue:
        raise ArenaError("Flagsmith results have not reconciled with the trial logs. Retry analyze after ingestion.")
    srm = payload.get("srm_p_value")
    local_srm = sample_ratio_p_value([item["n"] for item in local.values()])
    if (srm is not None and srm < 0.01) or (local_srm is not None and local_srm < 0.01):
        issue = issue or "Sample ratio mismatch (p < 0.01)."
    arms = []
    for genome, key in keys.items():
        arm = local[genome]
        chance = (metric.get("inference", {}).get(key) or {}).get("chance_to_win")
        if min(arm["n"], local[arena.champion_id]["n"]) < 50 or min(arm["passes"], local[arena.champion_id]["passes"]) < 5:
            chance = None
        arms.append({**arm, "genome_id": genome, "variant_key": key, "role": "control" if key == "control" else "challenger",
                     "win_probability": chance, "model": models[genome]})
    decision = select(arms, SelectionPolicy(**arena.policy), issue)
    with db.begin() as session:
        write_lock(session)
        current = get_arena(session, arena_id)
        if current.status != "awaiting_results":
            raise ArenaError("This arena was already analyzed.")
        current.decision = {**decision, "assignment_p_value": local_srm}
        current.flagsmith_results = result
        if decision["budget_effect"]["changed_winner"]:
            audit(session, "token_budget_changed_selection", arena_id=arena_id, winner=decision["winner"],
                  token_budget=arena.policy["token_budget"], **decision["budget_effect"],
                  reason=f"The token budget blocked {decision['budget_effect']['winner_without_budget']} from holdout.")
        transition(session, current, "holdout_required" if decision["winner"] else "closing", decision["reason"])
    if not decision["winner"]:
        adapter.complete(arena.experiment_id)
        adapter.verify_default(flag, arena.champion_id)
        with db.begin() as session:
            transition(session, get_arena(session, arena_id), "closed", decision["reason"])
    return decision
