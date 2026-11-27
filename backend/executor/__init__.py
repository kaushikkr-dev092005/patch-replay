"""Run generated Python functions against trusted tests in a restricted container."""

import ast
import os
import re
import subprocess
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4


SAFE_MODULES = {"bisect", "collections", "decimal", "fractions", "functools", "heapq", "itertools",
                "math", "operator", "re", "statistics", "string", "typing"}
SENSITIVE_NAMES = {"breakpoint", "compile", "delattr", "dir", "eval", "exec", "exit", "getattr",
                   "globals", "help", "input", "locals", "open", "quit", "setattr", "vars", "print"}
FENCE = re.compile(r"```(?:python|py)?\s*\n(.*?)```", re.IGNORECASE | re.DOTALL)


@dataclass(frozen=True)
class Execution:
    passed: bool
    category: str
    detail: str
    latency_ms: int = 0
    guardrail: bool = False


def extract_code(output):
    blocks = FENCE.findall(output)
    return blocks[-1].strip() if blocks else output.strip()


def validate(code):
    if len(code.encode("utf-8")) > 48_000:
        return Execution(False, "guardrail", "Solution exceeded the code size limit.", guardrail=True)
    try:
        tree = ast.parse(code)
    except (SyntaxError, ValueError):
        return Execution(False, "syntax", "Solution was not valid Python.")
    for node in ast.walk(tree):
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            modules = [item.name for item in node.names] if isinstance(node, ast.Import) else [node.module]
            if (any(module not in SAFE_MODULES for module in modules)
                    or isinstance(node, ast.ImportFrom) and (node.level or any(
                        item.name.startswith("_") or item.name == "*" for item in node.names))):
                return Execution(False, "guardrail", "Solution imported a module outside the allowlist.", guardrail=True)
        if ((isinstance(node, ast.Name) and (node.id in SENSITIVE_NAMES or node.id.startswith("__")))
                or (isinstance(node, ast.Attribute) and node.attr.startswith("_"))):
            return Execution(False, "guardrail", "Solution attempted a restricted Python operation.", guardrail=True)
    return None


def run_container(files, command, *, timeout=15):
    image = os.getenv("DARWIN_SANDBOX_IMAGE", "darwin-pytest:local")
    name = f"darwin-trial-{uuid4().hex}"
    with tempfile.TemporaryDirectory(prefix="darwin-sandbox-") as temporary:
        directory = Path(temporary)
        directory.chmod(0o755)
        for filename, content in files.items():
            path = directory / filename
            path.write_text(content, encoding="utf-8")
            path.chmod(0o644)
        args = ["docker", "run", "--rm", "--pull=never", "--name", name, "--network=none", "--read-only",
                "--cap-drop=ALL", "--security-opt=no-new-privileges", "--memory=128m", "--memory-swap=128m",
                "--cpus=1", "--pids-limit=32", "--user=65534:65534", "--ulimit=nofile=64:64",
                "--tmpfs=/tmp:rw,noexec,nosuid,size=16m", "--mount", f"type=bind,src={directory},dst=/work,readonly",
                image, *command]
        try:
            return subprocess.run(args, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)
        except subprocess.TimeoutExpired:
            subprocess.run(["docker", "rm", "--force", name], capture_output=True, timeout=10, check=False)
            raise


def execute(code, tests):
    if rejected := validate(code):
        return rejected
    started = time.monotonic()
    try:
        result = run_container({"solution.py": code, "test_solution.py": tests},
                               ["python", "-m", "pytest", "-q", "-p", "no:cacheprovider", "--tb=short"])
    except subprocess.TimeoutExpired:
        return Execution(False, "timeout", "Execution exceeded the sandbox deadline.", 15_000, True)
    except OSError as error:
        return Execution(False, "infrastructure", str(error))
    elapsed = round((time.monotonic() - started) * 1000)
    if result.returncode in {125, 126, 127}:
        return Execution(False, "infrastructure", result.stderr.strip()[-600:], elapsed)
    if result.returncode in {137, 143}:
        return Execution(False, "resource_limit", "Sandbox process was terminated.", elapsed, True)
    detail = result.stdout.strip()[-1800:]
    return Execution(result.returncode == 0, "passed" if result.returncode == 0 else "tests", detail, elapsed)
