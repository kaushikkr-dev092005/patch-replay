from types import SimpleNamespace

import pytest

from backend.patchreplay.campaign import decision, paired_report, review, totals
from backend.patchreplay.replay import Edit, InvalidPatch, apply_edits
from backend.app.governance import Unauthorized


def row(case, strategy, category="passed", tokens=20):
    return SimpleNamespace(case_id=case, strategy=strategy,
                           result={"category": category, "passed": category == "passed", "tokens": tokens})


def test_paired_outcomes_count_distinct_bugs_and_keep_errors_unresolved():
    attempts = [row("stable", "a"), row("stable", "b"), row("lost", "a"), row("lost", "b", "bug_remains"),
                row("gained", "a", "bug_remains"), row("gained", "b"), row("missing", "a", "runner_failure"),
                row("missing", "b"), row("neither", "a", "existing_test_regression"), row("neither", "b", "bug_remains")]
    assert paired_report(attempts, "a", "b") == {"both": ["stable"], "current_only": ["lost"],
                                                  "challenger_only": ["gained"], "neither": ["neither"],
                                                  "unresolved": ["missing"]}
    assert totals([row("stable", "a"), row("stable", "a", "bug_remains", 40)])["tokens_per_fix"] == 60


def test_policy_requires_reconciled_traffic_and_blocks_sealed_losses():
    attempts = [row("bug", "a", "bug_remains"), row("bug", "b")]
    plan = {"current": "a", "challenger": "b", "policy": {"minimum_per_arm": 50, "minimum_win": .95,
                                                          "max_tokens_per_fix": 700}}
    report = paired_report(attempts, "a", "b")
    summary = {"attempts": 60, "tokens_per_fix": 80}
    experiment = {"results": {"source": "test double"}, "win_probability": .96, "reconciled": True,
                  "ratio_mismatch": False, "arms": {"a": summary, "b": summary}}
    assert decision(plan, report, experiment, attempts)["eligible"]
    assert not decision(plan, {**report, "current_only": ["lost"]}, experiment, attempts)["eligible"]
    assert not decision(plan, report, {**experiment, "reconciled": False}, attempts)["eligible"]


def test_protected_files_out_of_scope_and_existing_assertions_are_kept():
    path = "src/click/core.py"
    case = {"targets": {path: "work"}}
    base = {path: "def work(n):\n    assert n > 0\n    return n\n"}
    for edit in (Edit(path="tests/test_hidden.py", before="assert True", after="pass"),
                 Edit(path=path, before="assert n > 0", after="pass")):
        with pytest.raises(InvalidPatch) as rejected:
            apply_edits(case, base, [edit])
        assert rejected.value.category == "integrity_rejected"
    assert apply_edits(case, base, [Edit(path=path, before="return n", after="return n + 1")])[path].endswith("return n + 1\n")


def test_review_requires_a_valid_human_token_before_using_flagsmith(monkeypatch):
    monkeypatch.setenv("DARWIN_APPROVAL_TOKEN", "test-approval-token")
    with pytest.raises(Unauthorized):
        review(None, "campaign", "rollout", "Reviewer", "Evidence checked", "incorrect")
