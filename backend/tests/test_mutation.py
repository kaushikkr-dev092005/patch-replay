from backend.app.arena import seed
from backend.models import Arena, Audit, Trial, database, utcnow
from backend.providers import Generation
from backend import mutation
from sqlalchemy import select


def test_mutation_reads_only_parent_arena_failures(tmp_path, monkeypatch):
    monkeypatch.setenv("DARWIN_DATABASE_URL", f"sqlite:///{tmp_path.as_posix()}/mutation.sqlite3")
    db = database()
    seed(db)
    with db.begin() as session:
        session.add(Arena(id="arena-test", champion_id="G01", challengers=["G02"], status="closed", size=120,
                          seed=1, policy={}, decision={"winner": None}))
        session.flush()
        rows = [
            ("trial-arena", "arena", "G01", False, "arena-evidence"),
            ("trial-holdout", "holdout", "G01", False, "private-holdout"),
            ("trial-other", "arena", "G02", False, "other-genome"),
            ("trial-pass", "arena", "G01", True, "successful-example"),
        ]
        for index, (key, split, genome, passed, output) in enumerate(rows):
            session.add(Trial(id=key, arena_id="arena-test", ordinal=index, split=split, task_id="last_word",
                              difficulty="easy", genome_id=genome, category="tests", passed=passed, output=output,
                              detail=output, completed_at=utcnow()))

    class Provider:
        def __init__(self, _):
            pass

        def generate(self, system, prompt, settings, *, schema):
            assert "arena-evidence" in prompt and "private-holdout" not in prompt
            assert "other-genome" not in prompt and "successful-example" not in prompt
            assert schema["required"] == ["prompt", "rationale", "clusters"]
            return Generation('{"prompt":"Use a single Python block and handle the empty input.",'
                              '"rationale":"Target failing empty input contracts.","clusters":["Empty input"]}', 30, 10)

        def close(self):
            pass

    monkeypatch.setattr(mutation, "ChatProvider", Provider)
    child = mutation.mutate(db, "G01", "arena-test")
    assert child.id == "G04" and child.parent_id == "G01"
    with db() as session:
        event = session.scalar(select(Audit).where(Audit.action == "genome_mutated"))
        assert event.detail["arena_trial_ids"] == ["trial-arena"]
