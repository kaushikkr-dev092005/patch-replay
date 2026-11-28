import asyncio
import json
import logging
from contextlib import asynccontextmanager
from dataclasses import asdict
from datetime import datetime, timezone
from typing import Annotated

from dotenv import load_dotenv
from fastapi import BackgroundTasks, FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select

from backend.app.arena import ArenaError, analyze, create_arena, get_arena, run_arena, seed
from backend.app.generation import generate_answer
from backend.app.governance import Unauthorized, apply_release, approve, authorize, holdout, prompt_diff, reject, rollback
from backend.flagsmith_adapter import FlagsmithAdapter, FlagsmithError
from backend.models import Approval, Arena, Audit, Genome, Proposal, Release, Trial, Workspace, audit, database
from backend.patchreplay.api import router as patchreplay_router
from backend.patchreplay.replay import ReplayError
from backend.policy import SelectionPolicy, select as select_candidate, summarize
from backend.providers import ChatProvider, InferenceError, ModelSettings


logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app):
    load_dotenv()
    app.state.db = database()
    seed(app.state.db)
    yield


app = FastAPI(title="PatchReplay", lifespan=lifespan)
app.include_router(patchreplay_router)
Token = Annotated[str, Header(alias="X-Darwin-Approval")]


@app.exception_handler(ArenaError)
@app.exception_handler(FlagsmithError)
@app.exception_handler(Unauthorized)
@app.exception_handler(InferenceError)
@app.exception_handler(ReplayError)
async def handle_error(request, error):
    code = 403 if isinstance(error, Unauthorized) else 502 if isinstance(error, (FlagsmithError, InferenceError)) else 409
    return JSONResponse({"detail": str(error)}, status_code=code)


class PolicyInput(BaseModel):
    win_probability: float = Field(default=0.95, gt=0, le=1)
    token_budget: int = Field(default=700, ge=1, le=100_000)


class ArenaInput(PolicyInput):
    challengers: list[str] = Field(min_length=1, max_length=2)
    size: int = Field(default=210, ge=120, le=2000)
    seed: int = 20261127
    workers: int = Field(default=3, ge=1, le=8)


class Review(BaseModel):
    who: str = Field(min_length=1, max_length=100)
    notes: str = Field(min_length=1, max_length=2000)


class Restore(Review):
    genome_id: str


class RuntimeInput(BaseModel):
    task: str = Field(min_length=1, max_length=5000)


def serialize(model, *, omit=()):
    return {column.name: iso(getattr(model, column.name)) for column in model.__table__.columns if column.name not in omit}


def iso(value):
    return value.replace(tzinfo=timezone.utc).isoformat() if isinstance(value, datetime) else value


def background(db, arena_id, action, *args):
    try:
        action(db, arena_id, *args)
    except Exception as error:
        logger.exception("Arena operation failed for %s", arena_id)
        with db.begin() as session:
            arena = session.get(Arena, arena_id)
            if arena:
                arena.reason = str(error)[:600]
                audit(session, "arena_error", arena_id=arena.id, reason=arena.reason)


def overview(db):
    with db() as session:
        workspace = session.get(Workspace, 1)
        genomes = session.scalars(select(Genome).order_by(Genome.created_at, Genome.id)).all()
        arenas = session.scalars(select(Arena).order_by(Arena.created_at.desc())).all()
        checks = session.scalars(select(Proposal).order_by(Proposal.created_at.desc())).all()
        releases = session.scalars(select(Release).order_by(Release.created_at.desc())).all()
        approvals = session.scalars(select(Approval).order_by(Approval.when.desc())).all()
        entries = session.scalars(select(Audit).order_by(Audit.id.desc()).limit(150)).all()
        return {"source": "live", "champion_id": workspace.champion_id, "flag": workspace.flag,
                "genomes": [serialize(genome, omit=("prompt",)) for genome in genomes],
                "arenas": [serialize(arena, omit=("flagsmith_results", "variant_ids", "metric_id")) for arena in arenas],
                "proposals": [serialize(proposal) for proposal in checks], "releases": [serialize(release) for release in releases],
                "approvals": [serialize(approval) for approval in approvals], "audit": [serialize(entry) for entry in entries]}


@app.get("/api/state")
def state(request: Request):
    return overview(request.app.state.db)


def arena_snapshot(db, arena_id):
    with db() as session:
        arena = get_arena(session, arena_id)
        rows = session.scalars(select(Trial).where(Trial.arena_id == arena_id, Trial.split == "arena",
                               Trial.completed_at.is_not(None)).order_by(Trial.completed_at, Trial.id)).all()
        return {"arena": serialize(arena, omit=("flagsmith_results", "variant_ids", "metric_id")),
                "trials": [serialize(row, omit=("output", "detail")) for row in rows],
                "arms": [{"genome_id": genome, **summarize([row for row in rows if row.genome_id == genome])}
                         for genome in [arena.champion_id, *arena.challengers]]}


@app.get("/api/arenas/{arena_id}")
def arena_detail(arena_id: str, request: Request):
    return arena_snapshot(request.app.state.db, arena_id)


@app.get("/api/arenas/{arena_id}/stream")
async def arena_stream(arena_id: str, request: Request):
    db = request.app.state.db
    with db() as session:
        get_arena(session, arena_id)

    async def events():
        previous = None
        while not await request.is_disconnected():
            snapshot = await asyncio.to_thread(arena_snapshot, db, arena_id)
            cursor = (len(snapshot["trials"]), snapshot["arena"]["status"], snapshot["arena"]["reason"])
            if cursor != previous:
                yield f"event: snapshot\ndata: {json.dumps(snapshot, separators=(',', ':'))}\n\n"
                previous = cursor
            else:
                yield ": keep-alive\n\n"
            if snapshot["arena"]["status"] in {"closed", "released", "abandoned", "interrupted"}:
                yield "event: done\ndata: {}\n\n"
                return
            await asyncio.sleep(1)

    return StreamingResponse(events(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.post("/api/arenas", status_code=202)
def start_arena(body: ArenaInput, request: Request, work: BackgroundTasks):
    db = request.app.state.db
    arena_id = create_arena(db, body.challengers, body.size, body.seed, SelectionPolicy(body.win_probability, body.token_budget))
    work.add_task(background, db, arena_id, run_arena, body.workers)
    return {"id": arena_id}


def refresh_results(db, arena_id):
    adapter = FlagsmithAdapter()
    try:
        analyze(db, arena_id, adapter)
    finally:
        adapter.close()


@app.post("/api/arenas/{arena_id}/analyze", status_code=202)
def analyze_arena(arena_id: str, request: Request, work: BackgroundTasks):
    db = request.app.state.db
    with db() as session:
        if get_arena(session, arena_id).status != "awaiting_results":
            raise ArenaError("The arena is not waiting for results.")
    work.add_task(background, db, arena_id, refresh_results)
    return {"id": arena_id}


@app.post("/api/arenas/{arena_id}/holdout", status_code=202)
def run_holdout(arena_id: str, request: Request, work: BackgroundTasks):
    db = request.app.state.db
    with db() as session:
        if get_arena(session, arena_id).status != "holdout_required":
            raise ArenaError("The arena has no candidate awaiting holdout.")
    work.add_task(background, db, arena_id, holdout)
    return {"id": arena_id}


@app.post("/api/arenas/{arena_id}/simulate")
def simulate(arena_id: str, body: PolicyInput, request: Request):
    with request.app.state.db() as session:
        decision = get_arena(session, arena_id).decision
        if not decision:
            raise ArenaError("Simulation requires a recorded arena result.")
        return {"source": "simulation", **select_candidate(decision["arms"], SelectionPolicy(**body.model_dump()),
                                                             decision.get("integrity_issue"))}


@app.get("/api/genomes/{genome_id}")
def genome_detail(genome_id: str, request: Request):
    with request.app.state.db() as session:
        genome = session.get(Genome, genome_id)
        if not genome:
            raise HTTPException(404, "Genome not found.")
        parent = session.get(Genome, genome.parent_id) if genome.parent_id else None
        arenas = session.scalars(select(Arena).where(Arena.decision.is_not(None)).order_by(Arena.created_at.desc())).all()
        evidence = [{"arena_id": arena.id, "flagsmith_url": arena.experiment_url, **arm}
                    for arena in arenas if arena.decision for arm in arena.decision["arms"] if arm["genome_id"] == genome_id]
        return {**serialize(genome), "prompt_diff": prompt_diff(parent, genome) if parent else None, "evidence": evidence}


@app.post("/api/proposals/{proposal_id}/approve")
def approve_proposal(proposal_id: str, body: Review, request: Request, token: Token = ""):
    return serialize(approve(request.app.state.db, proposal_id, body.who, body.notes, token))


@app.post("/api/proposals/{proposal_id}/decline")
def decline_proposal(proposal_id: str, body: Review, request: Request, token: Token = ""):
    return serialize(reject(request.app.state.db, proposal_id, body.who, body.notes, token))


@app.post("/api/releases/rollback")
def restore_champion(body: Restore, request: Request, token: Token = ""):
    return serialize(rollback(request.app.state.db, body.genome_id, body.who, body.notes, token))


@app.post("/api/releases/{release_id}/apply")
def retry_release(release_id: str, request: Request, token: Token = ""):
    authorize(token)
    return serialize(apply_release(request.app.state.db, release_id))


@app.post("/api/runtime/solve")
def solve(body: RuntimeInput, request: Request):
    with request.app.state.db() as session:
        workspace = session.get(Workspace, 1)
        adapter = FlagsmithAdapter()
        try:
            flag = adapter.serving_flag(workspace.flag)
            genome = session.get(Genome, flag.value) if flag.enabled and isinstance(flag.value, str) else None
        finally:
            adapter.close()
        if not genome:
            raise ArenaError("The active flag does not reference an enabled genome.")
    settings = ModelSettings.model_validate(genome.settings)
    provider = ChatProvider(settings.provider)
    try:
        generated, contract_failure = generate_answer(provider, genome, body.task)
        if contract_failure:
            raise ArenaError(contract_failure)
        return {"genome_id": genome.id, **asdict(generated)}
    finally:
        provider.close()
