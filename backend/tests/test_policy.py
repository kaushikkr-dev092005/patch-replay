from backend.policy import SelectionPolicy, select


def arm(genome, pass_rate, tokens, probability, *, guardrails=0):
    return {"genome_id": genome, "role": "challenger", "n": 100, "measured_tokens": 100,
            "pass_rate": pass_rate, "mean_tokens": tokens, "guardrails": guardrails, "win_probability": probability}


def test_budget_effect_identifies_only_otherwise_eligible_arms():
    evidence = [arm("light", 0.72, 100, 0.96), arm("deep", 0.8, 200, 0.99),
                arm("unsafe", 0.95, 200, 1, guardrails=1), arm("uncertain", 0.9, 200, None)]
    decision = select(evidence, SelectionPolicy(token_budget=150))
    assert decision["winner"] == "light"
    assert decision["budget_effect"] == {"changed_winner": True, "winner_without_budget": "deep",
                                         "budget_only_rejections": ["deep"]}


def test_budget_rejection_alone_does_not_imply_the_winner_changed():
    evidence = [arm("best", 0.8, 100, 0.99), arm("deep", 0.72, 200, 0.96)]
    decision = select(evidence, SelectionPolicy(token_budget=150))
    assert not decision["budget_effect"]["changed_winner"]
    assert decision["budget_effect"]["budget_only_rejections"] == ["deep"]
