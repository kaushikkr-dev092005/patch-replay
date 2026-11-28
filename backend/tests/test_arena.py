from types import SimpleNamespace

import pytest
from sqlalchemy import select

from backend.app import arena as worker
from backend.app.arena import ArenaError, create_arena, seed
from backend.models import Arena, Audit, Genome, Trial, database, utcnow
from backend.policy import SelectionPolicy


def test_model_comparison_changes_only_the_model(tmp_path, monkeypatch):
    monkeypatch.setenv("DARWIN_DATABASE_URL", f"sqlite:///{tmp_path.as_posix()}/arena.sqlite3")
    db = database()
    seed(db)
    with db.begin() as session:
        control = session.get(Genome, "G01")
        session.add_all([
            Genome(id="G04", name="Different model", prompt=control.prompt, rationale="test",
                   parent_id=control.id, settings={**control.settings, "model": "another-model"}),
            Genome(id="G05", name="Different seed", prompt=control.prompt, rationale="test",
                   parent_id=control.id, settings={**control.settings, "seed": control.settings["seed"] + 1}),
        ])

    with pytest.raises(ArenaError, match="fixed inference settings"):
        create_arena(db, ["G04"], 120, 1, SelectionPolicy())
    with pytest.raises(ArenaError, match="fixed inference settings"):
        create_arena(db, ["G05"], 120, 1, SelectionPolicy(), compare_models=True)
    assert create_arena(db, ["G04"], 120, 1, SelectionPolicy(), compare_models=True)


def test_resume_replays_committed_outcomes_and_only_scores_pending_trials(tmp_path, monkeypatch):
    monkeypatch.setenv("DARWIN_DATABASE_URL", f"sqlite:///{tmp_path.as_posix()}/resume.sqlite3")
    db = database()
    seed(db)
    arena_id = create_arena(db, ["G02"], 120, 1, SelectionPolicy())
    with db.begin() as session:
        arena = session.get(Arena, arena_id)
        arena.status = "running"
        arena.experiment_id = 7
        trials = session.scalars(select(Trial).where(Trial.arena_id == arena_id).order_by(Trial.ordinal)).all()
        for trial in trials[:-1]:
            trial.genome_id = "G01"
            trial.variant_key = "control"
            trial.passed = False
            trial.completed_at = utcnow()
        pending_id = trials[-1].id
    events = {}

    class Adapter:
        def __init__(self):
            self.sdk = self

        def experiment_api(self, path):
            assert path == "experiments/7/"
            return {"status": "running"}

        def experiment_url(self, experiment):
            return f"/experiments/{experiment}"

        def serving_flag(self, *_):
            return SimpleNamespace(value="G01", experiment=None)

        def evaluate(self, flag, identity, experiment, *, arena):
            assert arena and experiment == 7
            return ("G02", "g02") if identity == pending_id else ("G01", "control")

        def track_trial(self, identity, passed):
            assert identity not in events
            events[identity] = passed

        def flush_events(self):
            pass

        def close(self):
            pass

    def score(_provider, genome, _task):
        assert genome.id == "G02"
        return {"passed": True, "category": "passed", "tokens": 9, "latency_ms": 1}

    monkeypatch.setattr(worker, "FlagsmithAdapter", Adapter)
    monkeypatch.setattr(worker, "ChatProvider", lambda _provider: SimpleNamespace(close=lambda: None))
    monkeypatch.setattr(worker, "score", score)
    monkeypatch.setattr(worker, "analyze", lambda *_: {"analyzed": True})
    assert worker.run_arena(db, arena_id, resume=True) == {"analyzed": True}
    assert len(events) == 120 and sum(events.values()) == 1 and events[pending_id]
    with db() as session:
        assert session.get(Trial, pending_id).tokens == 9
        event = session.scalar(select(Audit).where(Audit.action == "arena_resumed"))
        assert event.detail == {"retained": 119, "pending": 1}
