import json
import random
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2] / "benchmark"


@dataclass(frozen=True)
class Task:
    id: str
    difficulty: str
    signature: str
    description: str
    cases: list

    @property
    def prompt(self):
        return (f"Implement this Python 3 function: {self.signature}\n{self.description}\n"
                "No input or output calls. Only use the Python standard library if needed. "
                "Put the final solution in a single Python code block.")

    @property
    def tests(self):
        function = self.signature.split("(", 1)[0]
        return (f"from solution import {function}\nimport pytest\n\n"
                f"@pytest.mark.parametrize('arguments, expected', {self.cases!r})\n"
                f"def test_solution(arguments, expected):\n    assert {function}(*arguments) == expected\n")


def load(split):
    relative = {"arena": "tasks/arena.json", "holdout": "holdout/holdout.json"}[split]
    return [Task(*row) for row in json.loads((ROOT / relative).read_text(encoding="utf-8"))]


def planned_tasks(tasks, size, seed):
    """Shuffle within each difficulty and balance difficulty quotas before SDK assignment."""
    rng = random.Random(seed)
    by_difficulty = defaultdict(list)
    for task in tasks:
        by_difficulty[task.difficulty].append(task)
    groups = [list(by_difficulty[key]) for key in sorted(by_difficulty)]
    counts = [0] * len(groups)
    for group in groups:
        rng.shuffle(group)
    slots = []
    for index in range(size):
        group_index = index % len(groups)
        group = groups[group_index]
        position = counts[group_index] % len(group)
        if position == 0 and counts[group_index]:
            rng.shuffle(group)
        slots.append(group[position])
        counts[group_index] += 1
    rng.shuffle(slots)
    return slots
