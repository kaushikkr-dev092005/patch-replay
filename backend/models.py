import os
from datetime import datetime, timezone

from sqlalchemy import JSON, ForeignKey, Text, create_engine, event, text
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker


def utcnow():
    return datetime.now(timezone.utc).replace(tzinfo=None)


class Base(DeclarativeBase):
    pass


class Genome(Base):
    __tablename__ = "genomes"

    id: Mapped[str] = mapped_column(primary_key=True)
    name: Mapped[str]
    parent_id: Mapped[str | None] = mapped_column(ForeignKey("genomes.id"))
    prompt: Mapped[str] = mapped_column(Text)
    rationale: Mapped[str] = mapped_column(Text)
    clusters: Mapped[list] = mapped_column(JSON, default=list)
    settings: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(default=utcnow)


class Workspace(Base):
    __tablename__ = "workspace"

    id: Mapped[int] = mapped_column(primary_key=True)
    champion_id: Mapped[str] = mapped_column(ForeignKey("genomes.id"))
    flag: Mapped[str]


class Arena(Base):
    __tablename__ = "arenas"

    id: Mapped[str] = mapped_column(primary_key=True)
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    finished_at: Mapped[datetime | None]
    status: Mapped[str]
    active_slot: Mapped[int | None] = mapped_column(unique=True)
    champion_id: Mapped[str] = mapped_column(ForeignKey("genomes.id"))
    challengers: Mapped[list] = mapped_column(JSON)
    size: Mapped[int]
    seed: Mapped[int]
    policy: Mapped[dict] = mapped_column(JSON)
    experiment_id: Mapped[int | None]
    experiment_url: Mapped[str | None]
    metric_id: Mapped[int | None]
    variant_ids: Mapped[dict | None] = mapped_column(JSON)
    decision: Mapped[dict | None] = mapped_column(JSON)
    flagsmith_results: Mapped[dict | None] = mapped_column(JSON)
    reason: Mapped[str | None] = mapped_column(Text)


class Trial(Base):
    __tablename__ = "trials"

    id: Mapped[str] = mapped_column(primary_key=True)
    arena_id: Mapped[str] = mapped_column(ForeignKey("arenas.id"), index=True)
    ordinal: Mapped[int]
    split: Mapped[str]
    task_id: Mapped[str]
    difficulty: Mapped[str]
    genome_id: Mapped[str | None] = mapped_column(ForeignKey("genomes.id"))
    variant_key: Mapped[str | None]
    passed: Mapped[bool | None]
    tokens: Mapped[int | None]
    latency_ms: Mapped[int | None]
    guardrail: Mapped[bool] = mapped_column(default=False)
    category: Mapped[str | None]
    detail: Mapped[str | None] = mapped_column(Text)
    output: Mapped[str | None] = mapped_column(Text)
    completed_at: Mapped[datetime | None]


class Audit(Base):
    __tablename__ = "audit_log"

    id: Mapped[int] = mapped_column(primary_key=True)
    arena_id: Mapped[str | None] = mapped_column(ForeignKey("arenas.id"), index=True)
    at: Mapped[datetime] = mapped_column(default=utcnow)
    action: Mapped[str]
    actor: Mapped[str]
    detail: Mapped[dict] = mapped_column(JSON)


class Proposal(Base):
    __tablename__ = "proposals"

    id: Mapped[str] = mapped_column(primary_key=True)
    arena_id: Mapped[str] = mapped_column(ForeignKey("arenas.id"), unique=True)
    genome_id: Mapped[str] = mapped_column(ForeignKey("genomes.id"))
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    status: Mapped[str]
    evidence: Mapped[dict] = mapped_column(JSON)


class Approval(Base):
    __tablename__ = "approvals"

    proposal_id: Mapped[str] = mapped_column(ForeignKey("proposals.id"), primary_key=True)
    who: Mapped[str]
    when: Mapped[datetime] = mapped_column(default=utcnow)
    notes: Mapped[str] = mapped_column(Text)


class Release(Base):
    __tablename__ = "release_log"

    id: Mapped[str] = mapped_column(primary_key=True)
    proposal_id: Mapped[str | None] = mapped_column(ForeignKey("proposals.id"), unique=True)
    kind: Mapped[str]
    before_id: Mapped[str] = mapped_column(ForeignKey("genomes.id"))
    after_id: Mapped[str] = mapped_column(ForeignKey("genomes.id"))
    actor: Mapped[str]
    notes: Mapped[str] = mapped_column(Text)
    status: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    applied_at: Mapped[datetime | None]


def write_lock(session):
    session.execute(text("BEGIN IMMEDIATE"))


def audit(session, action, *, arena_id=None, actor="darwin", **detail):
    session.add(Audit(arena_id=arena_id, action=action, actor=actor, detail=detail))


def database():
    engine = create_engine(os.getenv("DARWIN_DATABASE_URL", "sqlite:///darwin.sqlite3"),
                           connect_args={"timeout": 30})

    @event.listens_for(engine, "connect")
    def configure(connection, _):
        cursor = connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.close()

    Base.metadata.create_all(engine)
    return sessionmaker(engine, expire_on_commit=False)
