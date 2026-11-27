import pytest

from backend.app.arena import ArenaError, create_arena, seed
from backend.models import Genome, database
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
