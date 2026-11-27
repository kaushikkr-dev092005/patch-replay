"""Run DARWIN without the dashboard."""

import argparse
import json

from dotenv import load_dotenv

from backend.app.arena import ArenaError, analyze, create_arena, get_arena, run_arena, seed, transition
from backend.flagsmith_adapter import FlagsmithAdapter, FlagsmithError
from backend.models import Workspace, database
from backend.policy import SelectionPolicy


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
    for command in ("analyze", "show", "abandon"):
        actions.add_parser(command).add_argument("arena_id")
    args = parser.parse_args()
    db = database()
    seed(db)
    try:
        if args.command == "arena":
            arena_id = create_arena(db, args.challengers, args.trials, args.seed,
                                    SelectionPolicy(args.min_win, args.token_budget))
            print(f"Planned {arena_id}", flush=True)
            result = run_arena(db, arena_id, args.workers)
        elif args.command == "show":
            with db() as session:
                arena = get_arena(session, args.arena_id)
                result = {"id": arena.id, "status": arena.status, "reason": arena.reason,
                          "decision": arena.decision, "flagsmith_url": arena.experiment_url}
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
    except (ArenaError, FlagsmithError, ValueError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
