"""PatchReplay workbench and downloadable reproduction artifacts."""

import io
import json
from typing import Annotated, Literal
from zipfile import ZIP_DEFLATED, ZipFile

from fastapi import APIRouter, BackgroundTasks, Header, HTTPException, Request, Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select

from backend.patchreplay.campaign import LABELS, analyze, continue_run, decision, freeze, get_campaign, paired_report, review, totals, trials
from backend.patchreplay.models import PatchAttempt, PatchCampaign
from backend.patchreplay.replay import REPOSITORY, Checkout, Edits, ReplayError, apply_edits, cases, digest, evaluate, runner_snapshot


router = APIRouter(prefix="/api/patchreplay")


class Start(BaseModel):
    randomized_attempts: int = Field(default=40, ge=0, le=240)
    token_ceiling: int = Field(default=850, ge=150, le=1500)
    seed: int = 417
    minimum_win: float = Field(default=.95, gt=.5, le=1)
    minimum_arm: int = Field(default=50, ge=5, le=120)
    max_tokens_per_fix: int = Field(default=3000, ge=100, le=100000)
    workers: int = Field(default=3, ge=1, le=4)

    @model_validator(mode="after")
    def sample(self):
        if 0 < self.randomized_attempts < 12:
            raise ValueError("Choose 0 for paired checks only, or at least 12 randomized attempts.")
        return self


class Review(BaseModel):
    action: Literal["retain", "rollout"]
    who: str = Field(min_length=1, max_length=100)
    notes: str = Field(min_length=1, max_length=2000)


def bug_view(case):
    return {key: case[key] for key in ("id", "pr", "title", "problem", "split", "base", "fix")} | {
        "url": f"{REPOSITORY}/pull/{case['pr']}", "repository": REPOSITORY, "test": case["hidden"][1],
        "existing_test": case["existing"][1], "targets": list(case["targets"]),
    }


def comparison(db, campaign_id=None):
    catalog = cases()
    with db() as session:
        campaigns = session.scalars(select(PatchCampaign).order_by(PatchCampaign.created_at.desc()).limit(25)).all()
        item = get_campaign(session, campaign_id) if campaign_id else (campaigns[0] if campaigns else None)
        history = [{"id": row.id, "status": row.status, "created_at": row.created_at} for row in campaigns]
        if item is None:
            return {"campaign": None, "history": [], "public_bugs": [bug_view(case) for case in catalog if case["split"] == "public"]}
        rows = trials(session, item.id)
    plan = item.plan
    catalog = plan.get("case_catalog", catalog)
    current, challenger = plan["current"], plan["challenger"]
    paired = [row for row in rows if row.split == "public"]
    sealed = [row for row in rows if row.split == "sealed"]
    randomized = [row for row in rows if row.split == "randomized"]
    sealed_done = all(row.result is not None for row in sealed)
    grouped = paired_report(paired, current, challenger)
    sealed_report = paired_report(sealed, current, challenger)
    visible = [case for case in catalog if case["split"] == "public" or sealed_done]
    pair_rows = paired + (sealed if sealed_done else [])
    bugs = [{**bug_view(case), "historical": item.historical.get(case["id"]), "attempts": [
        {"id": row.id, "strategy": row.strategy, "result": {key: value for key, value in row.result.items()
                                                             if key not in {"raw_output", "edits"}} if row.result else None}
        for row in pair_rows if row.case_id == case["id"]]} for case in visible]
    progress = {split: {"finished": sum(row.result is not None for row in group), "planned": len(group)}
                for split, group in (("public", paired), ("sealed", sealed), ("randomized", randomized))}
    arms = {strategy: {"label": LABELS[strategy], "public": totals([r for r in paired if r.strategy == strategy]),
                      "sealed": totals([r for r in sealed if r.strategy == strategy]) if sealed_done else None,
                      "randomized": totals([r for r in randomized if r.strategy == strategy])}
            for strategy in (current, challenger)}
    repeatability = [{"case_id": case["id"], "title": case["title"], "pr": case["pr"],
                      "arms": {strategy: totals([row for row in randomized if row.case_id == case["id"] and row.strategy == strategy])
                               for strategy in (current, challenger)}}
                     for case in visible if case["split"] == "public" and any(row.case_id == case["id"] for row in randomized)]
    return {"history": history, "public_bugs": [], "campaign": {
        "id": item.id, "status": item.status, "created_at": item.created_at, "reason": item.reason,
        "plan": {key: value for key, value in plan.items() if key != "case_catalog"},
        "bugs": bugs, "paired": grouped, "sealed": sealed_report if sealed_done else None,
        "experiment": item.experiment, "arms": arms, "review": item.review, "progress": progress, "repeatability": repeatability,
        "decision": decision(plan, sealed_report, item.experiment, rows),
    }}


def saved(db, attempt_id):
    with db() as session:
        row = session.get(PatchAttempt, attempt_id)
        if not row or not row.result or not row.result.get("patch"):
            raise HTTPException(404, "There is no saved patch for this attempt.")
        item = get_campaign(session, row.campaign_id)
        if row.split == "sealed" and any(run.result is None for run in trials(session, item.id, "sealed")):
            raise HTTPException(409, "The sealed comparison is still running.")
        plan = item.plan
    catalog = plan.get("case_catalog") or cases()
    if digest(catalog) != plan["catalog_hash"] or digest(runner_snapshot()) != plan["runner_hash"]:
        raise ReplayError("The local case catalog or runner does not match the saved comparison.")
    case = next(case for case in catalog if case["id"] == row.case_id)
    return row, plan, case


def rerun(db, attempt_id):
    row, plan, case = saved(db, attempt_id)
    checkout = Checkout([case])
    edits = Edits.model_validate({"edits": row.result["edits"]}).edits
    outcome = evaluate(case, apply_edits(case, checkout.materialize(case), edits), checkout.protected_tests(case), plan["runner_image"])
    return {"attempt_id": row.id, "recorded_category": row.result["category"], **outcome}


def archive(db, attempt_id):
    row, plan, case = saved(db, attempt_id)
    checkout = Checkout([case])
    base = checkout.materialize(case)
    tests = checkout.protected_tests(case)
    out = io.BytesIO()
    manifest = {"attempt_id": row.id, "strategy": row.strategy, "case": case, "settings": plan["settings"],
                "model_digest": plan["model_digest"], "runner_image": plan["runner_image"], "plan": plan["fingerprint"],
                "runner_hash": plan["runner_hash"], "base_hash": digest(base), "tests_hash": digest(tests),
                "patch_hash": digest(row.result["patch"]), "edits_hash": digest(row.result["edits"]),
                "recorded_category": row.result["category"], "repository": REPOSITORY}
    with ZipFile(out, "w", ZIP_DEFLATED) as bundle:
        bundle.writestr("manifest.json", json.dumps(manifest, indent=2))
        bundle.writestr("patch.diff", row.result["patch"])
        bundle.writestr("edits.json", json.dumps({"edits": row.result["edits"]}, indent=2))
        bundle.writestr("observed.json", json.dumps({key: value for key, value in row.result.items() if key not in {"raw_output", "edits"}}, indent=2))
        bundle.writestr("README.txt", "From the Darwin checkout, run python -m backend.patchreplay.cli rerun-bundle <archive.zip>. Docker is required; the command does not call an inference provider.\n")
        bundle.writestr("UPSTREAM-LICENSE", checkout.git("show", f"{case['base']}:LICENSE.txt"))
        for directory, files in (("checkout", base), ("checks", tests), ("runner", runner_snapshot())):
            for path, content in files.items():
                bundle.writestr(f"{directory}/{path}", content)
    return out.getvalue()


@router.get("")
def overview(request: Request, campaign: str | None = None):
    return comparison(request.app.state.db, campaign)


@router.post("/runs", status_code=202)
def start(body: Start, request: Request, work: BackgroundTasks):
    db = request.app.state.db
    campaign_id = freeze(db, body.randomized_attempts, body.token_ceiling, body.seed, body.minimum_win,
                         body.max_tokens_per_fix, body.minimum_arm)
    work.add_task(continue_run, db, campaign_id, body.workers)
    return {"id": campaign_id}


@router.post("/runs/{campaign_id}/analyze")
def refresh(campaign_id: str, request: Request):
    analyze(request.app.state.db, campaign_id, wait=15)
    return comparison(request.app.state.db, campaign_id)


@router.post("/runs/{campaign_id}/review")
def decide(campaign_id: str, body: Review, request: Request, token: Annotated[str, Header(alias="X-Darwin-Approval")] = ""):
    return review(request.app.state.db, campaign_id, body.action, body.who, body.notes, token)


@router.post("/attempts/{attempt_id}/rerun")
def rerun_test(attempt_id: str, request: Request):
    return rerun(request.app.state.db, attempt_id)


@router.get("/attempts/{attempt_id}/bundle")
def download(attempt_id: str, request: Request):
    return Response(archive(request.app.state.db, attempt_id), media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="{attempt_id}.zip"'})
