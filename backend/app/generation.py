"""Apply an optional, versioned output contract before a solution is scored."""

import ast

from backend.executor import extract_code, validate
from backend.providers import Generation, ModelSettings


FINITE_FOR = "finite_for_v1"
LOOP_FAILURE = "The model still used a while loop after one contract repair."


def needs_loop_repair(output):
    code = extract_code(output)
    # Let the usual sandbox scorer record syntax errors and prohibited operations as-is.
    if validate(code) is not None:
        return False
    return any(isinstance(node, ast.While) for node in ast.walk(ast.parse(code)))


def generate_answer(provider, genome, task_prompt):
    settings = ModelSettings.model_validate(genome.settings)
    draft = provider.generate(genome.prompt, task_prompt, settings)
    if genome.settings.get("code_contract") != FINITE_FOR or not needs_loop_repair(draft.output):
        return draft, None

    repair = provider.generate(
        genome.prompt,
        f"{task_prompt}\n\nThe draft below has a while loop. Rewrite it using finite for loops only. "
        "Return the complete function in one Python code block.\n\n" + draft.output,
        settings,
    )
    tokens = draft.tokens + repair.tokens if draft.tokens is not None and repair.tokens is not None else None
    answer = Generation(repair.output, tokens, draft.latency_ms + repair.latency_ms)
    return answer, LOOP_FAILURE if needs_loop_repair(repair.output) else None
