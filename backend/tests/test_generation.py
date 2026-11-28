from types import SimpleNamespace

from backend.app.arena import score
from backend.app.generation import FINITE_FOR, generate_answer
from backend.providers import Generation


class Provider:
    def __init__(self, *responses):
        self.responses = iter(responses)
        self.calls = 0

    def generate(self, *_):
        self.calls += 1
        return next(self.responses)


GENOME = SimpleNamespace(prompt="Use finite for loops.", settings={"provider": "ollama", "model": "model",
                                                                   "code_contract": FINITE_FOR})
WHILE = "def solve():\n    while True: pass"
FIXED = "def solve():\n    return 1"


def test_finite_contract_counts_both_drafts():
    provider = Provider(Generation(WHILE, 30, 10), Generation(FIXED, 20, 15))
    answer, failure = generate_answer(provider, GENOME, "Implement solve")
    assert failure is None and answer == Generation(FIXED, 50, 25)
    assert provider.calls == 2


def test_noncompliant_answer_is_a_measured_failure_without_execution(monkeypatch):
    provider = Provider(Generation(WHILE, 30, 10), Generation(WHILE, 20, 15))

    def should_not_execute(*_):
        raise AssertionError("The rejected draft reached the sandbox.")

    monkeypatch.setattr("backend.app.arena.execute", should_not_execute)
    outcome = score(provider, GENOME, SimpleNamespace(prompt="Implement solve", tests=""))
    assert outcome["passed"] is False and outcome["category"] == "generation_contract" and outcome["tokens"] == 50


def test_prohibited_operation_is_preserved_for_normal_sandbox_scoring():
    draft = Generation("import socket\n" + WHILE, 30, 10)
    provider = Provider(draft)
    outcome = score(provider, GENOME, SimpleNamespace(prompt="Implement solve", tests=""))
    assert outcome["guardrail"] and outcome["category"] == "guardrail" and provider.calls == 1
