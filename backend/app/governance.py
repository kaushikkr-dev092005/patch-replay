import hmac
import os
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from difflib import unified_diff
from uuid import uuid4

from sqlalchemy import select

from backend.app.arena import ArenaError, get_arena, score, transition
from backend.app.benchmark import load
from backend.flagsmith_adapter import FlagsmithAdapter
from backend.models import Approval, Arena, Genome, Proposal, Release, Trial, Workspace, audit, utcnow, write_lock
from backend.policy import summarize
from backend.providers import ChatProvider


class Unauthorized(RuntimeError):
    pass


def authorize(token):
    expected = os.getenv("DARWIN_APPROVAL_TOKEN", "")
    if not expected or not hmac.compare_digest(token.encode(), expected.encode()):
        raise Unauthorized("A valid DARWIN approval token is required.")


def review_fields(who, notes):
    who, notes = who.strip(), notes.strip()
    if not 1 <= len(who) <= 100 or not 1 <= len(notes) <= 2000:
        raise ArenaError("Enter a reviewer name and approval notes.")
    return who, notes


def prompt_diff(parent, child):
    return "\n".join(unified_diff(parent.prompt.splitlines(), child.prompt.splitlines(),
                                  fromfile=parent.id, tofile=child.id, lineterm=""))


def complete_control(adapter, arena, flag):
    status = adapter.experiment_api(f"experiments/{arena.experiment_id}/")
    if status["status"] != "completed":
        adapter.complete(arena.experiment_id)
    adapter.verify_release(flag, arena.champion_id)


def holdout(db, arena_id, workers=3):
    with db.begin() as session:
        write_lock(session)
        arena = get_arena(session, arena_id)
        if arena.status != "holdout_required" or not arena.decision["winner"]:
            raise ArenaError("Holdout is available only for a recorded eligible winner.")
        tasks = {task.id: task for task in load("holdout")}
        champion = session.get(Genome, arena.champion_id)
        candidate = session.get(Genome, arena.decision["winner"])
        flag = session.get(Workspace, 1).flag
        genomes = {genome.id: genome for genome in (champion, candidate)}
        staged = session.scalars(select(Trial).where(Trial.arena_id == arena_id, Trial.split == "holdout")).all()
        if not staged:
            staged = [Trial(id=f"trial-{uuid4()}", arena_id=arena_id, ordinal=index, split="holdout",
                            task_id=task.id, difficulty=task.difficulty, genome_id=genome_id)
                      for index, task in enumerate(tasks.values(), 1) for genome_id in genomes]
            session.add_all(staged)
        transition(session, arena, "holdout_running")

    provider = ChatProvider(champion.settings["provider"])
    try:
        batches = defaultdict(list)
        for row in staged:
            if row.completed_at is None:
                batches[genomes[row.genome_id].settings["model"]].append(row)
        with ThreadPoolExecutor(max_workers=workers) as executor:
            for batch in batches.values():
                pending = {executor.submit(score, provider, genomes[row.genome_id], tasks[row.task_id]): row.id
                           for row in batch}
                for future in as_completed(pending):
                    with db.begin() as session:
                        row = session.get(Trial, pending[future])
                        for attribute, value in future.result().items():
                            setattr(row, attribute, value)
                        row.completed_at = utcnow()
    except Exception:
        with db.begin() as session:
            transition(session, get_arena(session, arena_id), "holdout_required", "Holdout interrupted. Retry to resume.")
        raise
    finally:
        provider.close()

    with db.begin() as session:
        arena = get_arena(session, arena_id)
        rows = session.scalars(select(Trial).where(Trial.arena_id == arena.id, Trial.split == "holdout")).all()
        by_genome = {genome: [row for row in rows if row.genome_id == genome] for genome in genomes}
        results = {genome: summarize(group) for genome, group in by_genome.items()}
        base, test = results[champion.id], results[candidate.id]
        checks = {
            "matched_tasks": len(rows) == len(tasks) * len(genomes) and all(
                len(group) == len(tasks) and {row.task_id for row in group} == tasks.keys()
                for group in by_genome.values()
            ),
            "completed_trials": all(row.completed_at is not None and row.passed is not None
                                    and row.category not in {"inference", "infrastructure"} for row in rows),
            "non_regression": test["passes"] >= base["passes"],
            "sandbox": test["guardrails"] == 0,
            "token_budget": test["mean_tokens"] is not None and test["measured_tokens"] == len(tasks)
                            and test["mean_tokens"] <= arena.policy["token_budget"],
        }
        verified = all(checks.values())
        proof = {"verified": verified, "results": results, "control": champion.id, "challenger": candidate.id,
                 "checks": checks,
                 "reason": ("Holdout matched or exceeded the champion within the resource policy." if verified else
                            "Holdout did not meet the non-regression, token, sandbox or data-integrity checks.")}
        record = Proposal(id=f"proposal-{uuid4().hex[:10]}", arena_id=arena.id, genome_id=candidate.id,
                          status="awaiting_approval" if verified else "holdout_failed",
                          evidence={"arena": arena.decision, "flagsmith_url": arena.experiment_url,
                                    "holdout": proof, "prompt_diff": prompt_diff(champion, candidate)})
        session.add(record)
        audit(session, "holdout_verified" if verified else "holdout_failed", arena_id=arena.id, **proof)
        transition(session, arena, "awaiting_approval" if verified else "closing", proof["reason"])
    if not verified:
        adapter = FlagsmithAdapter()
        try:
            complete_control(adapter, arena, flag)
            with db.begin() as session:
                transition(session, get_arena(session, arena.id), "closed", proof["reason"])
        finally:
            adapter.close()
    return record


def pending_release(session):
    return session.scalar(select(Release).where(Release.status == "pending").limit(1))


def approve(db, proposal_id, who, notes, token):
    authorize(token)
    who, notes = review_fields(who, notes)
    with db.begin() as session:
        write_lock(session)
        proposal = session.get(Proposal, proposal_id)
        if proposal is None or proposal.status != "awaiting_approval" or not proposal.evidence["holdout"]["verified"]:
            raise ArenaError("Approval requires a verified holdout and a pending proposal.")
        arena = get_arena(session, proposal.arena_id)
        if arena.status != "awaiting_approval" or pending_release(session):
            raise ArenaError("The proposal cannot be approved in the current state.")
        session.add(Approval(proposal_id=proposal.id, who=who, notes=notes))
        operation = Release(id=f"release-{uuid4().hex[:10]}", proposal_id=proposal.id, kind="promotion",
                            before_id=arena.champion_id, after_id=proposal.genome_id,
                            actor=who, notes=notes, status="pending")
        session.add(operation)
        proposal.status = "approved"
        audit(session, "human_approval", arena_id=arena.id, actor=who, proposal=proposal.id, notes=notes)
        transition(session, arena, "releasing")
    return apply_release(db, operation.id)


def reject(db, proposal_id, who, notes, token):
    authorize(token)
    who, notes = review_fields(who, notes)
    with db.begin() as session:
        write_lock(session)
        proposal = session.get(Proposal, proposal_id)
        if proposal is None or proposal.status != "awaiting_approval":
            raise ArenaError("Only a proposal awaiting approval can be declined.")
        arena = get_arena(session, proposal.arena_id)
        if arena.status != "awaiting_approval" or pending_release(session):
            raise ArenaError("The proposal cannot be declined in the current state.")
        adapter = FlagsmithAdapter()
        try:
            complete_control(adapter, arena, session.get(Workspace, 1).flag)
        finally:
            adapter.close()
        proposal.status = "declined"
        audit(session, "human_declined", arena_id=arena.id, actor=who, proposal=proposal.id, notes=notes)
        transition(session, arena, "closed", f"Release declined by {who}.")
        return proposal


def rollback(db, genome_id, who, notes, token):
    authorize(token)
    who, notes = review_fields(who, notes)
    with db.begin() as session:
        write_lock(session)
        workspace = session.get(Workspace, 1)
        active = session.scalar(select(Arena.id).where(Arena.active_slot == 1).limit(1))
        previous = session.scalar(select(Release.id).where(Release.status == "applied",
                                   (Release.before_id == genome_id) | (Release.after_id == genome_id)).limit(1))
        if active or pending_release(session):
            raise ArenaError("Finish the active arena or pending release before restoring a champion.")
        if not previous or genome_id == workspace.champion_id:
            raise ArenaError("Rollback requires a different previously served champion.")
        operation = Release(id=f"release-{uuid4().hex[:10]}", kind="rollback", before_id=workspace.champion_id,
                            after_id=genome_id, actor=who, notes=notes, status="pending")
        session.add(operation)
        audit(session, "rollback_requested", actor=who, release=operation.id, notes=notes)
    return apply_release(db, operation.id)


def apply_release(db, release_id):
    try:
        with db.begin() as session:
            write_lock(session)
            release = session.get(Release, release_id)
            if release is None:
                raise ArenaError("Release does not exist.")
            if release.status == "applied":
                return release
            workspace = session.get(Workspace, 1)
            if release.before_id != workspace.champion_id:
                raise ArenaError("The champion changed after approval.")
            proposal = arena = None
            if release.kind == "promotion":
                proposal = session.get(Proposal, release.proposal_id) if release.proposal_id else None
                approval = session.get(Approval, release.proposal_id) if proposal else None
                if (not approval or proposal.status != "approved" or approval.who != release.actor
                        or proposal.genome_id != release.after_id or not proposal.evidence["holdout"]["verified"]):
                    raise ArenaError("Promotion requires a stored human approval and verified holdout.")
                arena = get_arena(session, proposal.arena_id)
                if arena.status != "releasing" or arena.champion_id != release.before_id:
                    raise ArenaError("Promotion requires an approved arena in the release state.")
            elif release.kind != "rollback" or session.scalar(select(Arena.id).where(Arena.active_slot == 1)):
                raise ArenaError("Rollback requires an idle environment.")

            adapter = FlagsmithAdapter()
            try:
                if arena:
                    remote = adapter.experiment_api(f"experiments/{arena.experiment_id}/")
                    expected = arena.variant_ids[release.after_id]
                    if remote["status"] != "completed":
                        remote = adapter.complete(arena.experiment_id, expected)
                    if remote["rollout_decision"] != "variant" or remote["rollout_variant"] != expected:
                        raise ArenaError("Flagsmith completed the experiment with a different rollout decision.")
                adapter.restore(workspace.flag, release.after_id)
            finally:
                adapter.close()
            workspace.champion_id = release.after_id
            if proposal:
                proposal.status = "released"
                transition(session, arena, "released", f"{release.after_id} is the champion.")
            release.status = "applied"
            release.applied_at = utcnow()
            audit(session, "release_applied", actor=release.actor, arena_id=arena.id if arena else None,
                  release=release.id, kind=release.kind, before=release.before_id, after=release.after_id)
            return release
    except Exception as error:
        with db.begin() as session:
            audit(session, "release_failed", release=release_id, reason=str(error)[:600])
        raise
