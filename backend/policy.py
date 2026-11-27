"""Selection is a pure decision over recorded evidence and policy thresholds."""

import math
from dataclasses import asdict, dataclass


@dataclass(frozen=True)
class SelectionPolicy:
    win_probability: float = 0.95
    token_budget: int = 700

    def __post_init__(self):
        if not 0 < self.win_probability <= 1 or self.token_budget < 1:
            raise ValueError("Win probability must be in (0, 1] and token budget must be positive.")


def wilson(passes, total):
    if not total:
        return None
    p = passes / total
    z = 1.959963984540054
    div = 1 + z * z / total
    center = (p + z * z / (2 * total)) / div
    radius = z * math.sqrt(p * (1 - p) / total + z * z / (4 * total * total)) / div
    return [max(0, center - radius), min(1, center + radius)]


def sample_ratio_p_value(counts):
    if len(counts) < 2 or not sum(counts):
        return None
    expected = sum(counts) / len(counts)
    statistic = sum((count - expected) ** 2 / expected for count in counts)
    return math.erfc(math.sqrt(statistic / 2)) if len(counts) == 2 else math.exp(-statistic / 2)


def summarize(rows):
    successes = sum(row.passed is True for row in rows)
    observed = [row.tokens for row in rows if row.tokens is not None]
    return {"n": len(rows), "passes": successes,
            "pass_rate": successes / len(rows) if rows else None,
            "interval": wilson(successes, len(rows)),
            "mean_tokens": sum(observed) / len(observed) if observed else None,
            "measured_tokens": len(observed), "guardrails": sum(row.guardrail for row in rows)}


def select(arms, policy, integrity_issue=None):
    decisions = []
    budget_only = []
    for arm in arms:
        probability, tokens = arm["win_probability"], arm["mean_tokens"]
        if arm["role"] == "control":
            status, reason = "Champion", "Control for this arena."
        elif integrity_issue:
            status, reason = "Inconclusive", integrity_issue
        elif arm["guardrails"]:
            status, reason = "Rejected", f"Sandbox guardrail breached on {arm['guardrails']} trial(s)."
        elif tokens is not None and tokens > policy.token_budget:
            status, reason = "Rejected", f"Token budget {tokens:.1f} > {policy.token_budget}."
            if arm["measured_tokens"] == arm["n"] and probability is not None and probability >= policy.win_probability:
                budget_only.append(arm)
        elif arm["measured_tokens"] < arm["n"] or tokens is None:
            status, reason = "Inconclusive", "Completion token usage is incomplete."
        elif probability is None:
            status, reason = "Inconclusive", "Flagsmith has insufficient exposures or conversions."
        elif probability < policy.win_probability:
            status, reason = "Inconclusive", f"Win probability {probability:.1%} is below {policy.win_probability:.1%}."
        else:
            status, reason = "Eligible", "Win probability, token budget and sandbox checks passed."
        decisions.append({**arm, "status": status, "reason": reason})
    eligible = [arm for arm in decisions if arm["status"] == "Eligible"]

    def best(candidates):
        return min(candidates, key=lambda arm: (-arm["pass_rate"], arm["mean_tokens"], arm["genome_id"]), default=None)

    winner = best(eligible)
    uncapped = best([*eligible, *budget_only])
    winner_id = winner["genome_id"] if winner else None
    uncapped_id = uncapped["genome_id"] if uncapped else None
    return {"arms": decisions, "policy": asdict(policy), "winner": winner_id,
            "budget_effect": {"changed_winner": uncapped_id != winner_id,
                              "winner_without_budget": uncapped_id,
                              "budget_only_rejections": [arm["genome_id"] for arm in budget_only]},
            "integrity_issue": integrity_issue,
            "reason": (f"{winner['genome_id']} qualified for holdout with the highest eligible pass rate."
                       if winner else integrity_issue or "No challenger met the selection policy.")}
