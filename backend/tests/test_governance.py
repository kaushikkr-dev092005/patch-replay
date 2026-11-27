from fastapi.testclient import TestClient

from backend.api import app
from backend.app import governance
from backend.models import Approval, Arena, Proposal, Release, Workspace


def stage(db, *, verified=True, status="awaiting_approval"):
    with db.begin() as session:
        session.add(Arena(id="test-arena", champion_id="G01", challengers=["G02"], status=status,
                          active_slot=1, size=120, seed=9, policy={}, experiment_id=123, variant_ids={"G02": 42}))
        session.flush()
        session.add(Proposal(id="test-proposal", arena_id="test-arena", genome_id="G02",
                             status="awaiting_approval" if verified else "holdout_failed",
                             evidence={"holdout": {"verified": verified}}))


def configure(tmp_path, monkeypatch):
    monkeypatch.setenv("DARWIN_DATABASE_URL", f"sqlite:///{tmp_path.as_posix()}/isolated.sqlite3")
    monkeypatch.setenv("DARWIN_APPROVAL_TOKEN", "test-only-token")
    monkeypatch.setenv("DARWIN_PROVIDER", "ollama")
    monkeypatch.setenv("DARWIN_MODEL", "test-model")


def test_api_cannot_apply_without_approval(tmp_path, monkeypatch):
    configure(tmp_path, monkeypatch)
    with TestClient(app) as client:
        db = app.state.db
        stage(db, status="releasing")
        with db.begin() as session:
            session.get(Proposal, "test-proposal").status = "approved"
            session.add(Release(id="test-release", proposal_id="test-proposal", kind="promotion",
                                before_id="G01", after_id="G02", actor="Reviewer", notes="test", status="pending"))
        response = client.post("/api/releases/test-release/apply", headers={"X-Darwin-Approval": "test-only-token"})
        assert response.status_code == 409 and "stored human approval" in response.json()["detail"]
        with db() as session:
            assert session.get(Workspace, 1).champion_id == "G01"


def test_api_requires_holdout_and_commits_human_approval_before_flagsmith(tmp_path, monkeypatch):
    configure(tmp_path, monkeypatch)
    with TestClient(app) as client:
        db = app.state.db
        stage(db, verified=False)
        review = {"who": "Reviewer", "notes": "Checked the benchmark evidence."}
        headers = {"X-Darwin-Approval": "test-only-token"}
        path = "/api/proposals/test-proposal/approve"
        assert client.post(path, json=review).status_code == 403
        assert client.post(path, json=review, headers=headers).status_code == 409
        with db.begin() as session:
            proposal = session.get(Proposal, "test-proposal")
            proposal.status = "awaiting_approval"
            proposal.evidence = {"holdout": {"verified": True}}
        calls = []

        class Adapter:
            def experiment_api(self, path):
                with db() as session:
                    assert session.get(Approval, "test-proposal").who == "Reviewer"
                calls.append(path)
                return {"status": "running"}

            def complete(self, experiment, variant):
                calls.append((experiment, variant))
                return {"status": "completed", "rollout_decision": "variant", "rollout_variant": variant}

            def restore(self, flag, genome):
                calls.append((flag, genome))

            def close(self):
                pass

        monkeypatch.setattr(governance, "FlagsmithAdapter", Adapter)
        promoted = client.post(path, json=review, headers=headers)
        assert promoted.status_code == 200 and promoted.json()["after_id"] == "G02"
        assert calls[:2] == ["experiments/123/", (123, 42)]
        rolled_back = client.post("/api/releases/rollback", json={**review, "genome_id": "G01"}, headers=headers)
        assert rolled_back.status_code == 200 and rolled_back.json()["after_id"] == "G01"
        assert calls[-1] == ("darwin_strategy", "G01")
