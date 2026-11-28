"""Run DARWIN without the dashboard."""

import argparse
import json
import os

from dotenv import load_dotenv

from backend.app.arena import ArenaError, analyze, create_arena, get_arena, run_arena, seed, transition
from backend.app.governance import Unauthorized, apply_release, approve, authorize, holdout, rollback
from backend.flagsmith_adapter import FlagsmithAdapter, FlagsmithError
from backend.models import Workspace, database
from backend.mutation import mutate
from backend.policy import SelectionPolicy
from backend.providers import InferenceError


def main():
    load_dotenv()
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="command", required=True)
    run = actions.add_parser("arena", help="Plan and run a fixed-size Flagsmith experiment")
    run.add_argument("challengers", nargs="*", default=["G02", "G03"])
    run.add_argument("--trials", type=int, default=210)
    run.add_argument("--seed", type=int, default=20261127)
    run.add_argument("--workers", type=int, choices=range(1, 9), default=3)
    run.add_argument("--min-win", type=float, default=0.95)
    run.add_argument("--token-budget", type=int, default=700)
    run.add_argument("--compare-models", action="store_true", help="Allow pinned model versions to differ while holding other settings fixed")
    resume = actions.add_parser("resume", help="Resume the fixed plan after its runner has stopped")
    resume.add_argument("arena_id")
    resume.add_argument("--workers", type=int, choices=range(1, 9), default=3)
    for command in ("analyze", "show", "abandon"):
        actions.add_parser(command).add_argument("arena_id")
    actions.add_parser("holdout").add_argument("arena_id")
    mutation = actions.add_parser("mutate", help="Generate a child prompt from failed arena trials")
    mutation.add_argument("parent_id")
    mutation.add_argument("arena_id")
    mutation.add_argument("--sample-size", type=int, default=6)
    actions.add_parser("apply").add_argument("release_id")
    for command, key in (("approve", "proposal_id"), ("rollback", "genome_id")):
        action = actions.add_parser(command)
        action.add_argument(key)
        action.add_argument("--who", required=True)
        action.add_argument("--notes", required=True)
    args = parser.parse_args()
    db = database()
    seed(db)
    try:
        if args.command == "arena":
            arena_id = create_arena(db, args.challengers, args.trials, args.seed,
                                    SelectionPolicy(args.min_win, args.token_budget), compare_models=args.compare_models)
            print(f"Planned {arena_id}", flush=True)
            result = run_arena(db, arena_id, args.workers)
        elif args.command == "resume":
            result = run_arena(db, args.arena_id, args.workers, resume=True)
        elif args.command == "show":
            with db() as session:
                arena = get_arena(session, args.arena_id)
                result = {"id": arena.id, "status": arena.status, "reason": arena.reason,
                          "decision": arena.decision, "flagsmith_url": arena.experiment_url}
        elif args.command == "holdout":
            proposal = holdout(db, args.arena_id)
            result = {"id": proposal.id, "status": proposal.status, **proposal.evidence["holdout"]}
        elif args.command == "mutate":
            genome = mutate(db, args.parent_id, args.arena_id, args.sample_size)
            result = {"id": genome.id, "parent": genome.parent_id, "rationale": genome.rationale, "clusters": genome.clusters}
        elif args.command in {"approve", "rollback", "apply"}:
            token = os.getenv("DARWIN_APPROVAL_TOKEN", "")
            if args.command == "approve":
                release = approve(db, args.proposal_id, args.who, args.notes, token)
            elif args.command == "rollback":
                release = rollback(db, args.genome_id, args.who, args.notes, token)
            else:
                authorize(token)
                release = apply_release(db, args.release_id)
            result = {"id": release.id, "kind": release.kind, "status": release.status, "champion": release.after_id}
        else:
            adapter = FlagsmithAdapter()
            try:
                if args.command == "analyze":
                    result = analyze(db, args.arena_id, adapter)
                else:
                    with db.begin() as session:
                        arena = get_arena(session, args.arena_id)
                        if arena.status not in {"planned", "interrupted", "closing", "awaiting_results"}:
                            raise ArenaError("Only an idle or interrupted arena can be abandoned.")
                        if arena.experiment_id is not None:
                            remote = adapter.experiment_api(f"experiments/{arena.experiment_id}/")
                            if remote["status"] in {"running", "paused"}:
                                adapter.complete(arena.experiment_id)
                            elif remote["status"] == "created":
                                adapter.experiment_api(f"experiments/{arena.experiment_id}/", method="DELETE")
                            adapter.verify_default(session.get(Workspace, 1).flag, arena.champion_id)
                        transition(session, arena, "abandoned", "Operator abandoned an incomplete arena.")
                    result = {"id": args.arena_id, "status": "abandoned"}
            finally:
                adapter.close()
        print(json.dumps(result, indent=2))
    except (ArenaError, FlagsmithError, InferenceError, Unauthorized, ValueError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
