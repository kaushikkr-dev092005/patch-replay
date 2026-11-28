"""Materialize pinned repository code, generate edits, and score saved patches."""

import ast
import difflib
import hashlib
import json
import os
import subprocess
import tempfile
import time
from collections import Counter
from pathlib import Path
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from backend.providers import InferenceError


ROOT = Path(__file__).parent
REPOSITORY = "https://github.com/pallets/click"
RUNNER_FILES = ("Dockerfile", "requirements.txt", "evaluate.py")
IMAGE = "darwin-patchreplay:click"
STRATEGIES = {
    "patch-current": "Act as a Python maintainer. Implement a minimal fix for the reported behavior.",
    "patch-challenger": "Act as a Python maintainer. Trace the public contract through the code. Check which values bypass the current logic and preserve the behavior of valid edge cases before making the smallest fix.",
}
EDIT_INSTRUCTIONS = """Return only JSON with an edits list. Each edit has path, before, and after strings. Copy before exactly, including indentation and newlines, from one shown source window. Use the smallest unique replacement. Multiple non-overlapping edits are allowed. Keep all public APIs, tests and unrelated behavior intact. Do not add comments describing your reasoning. An empty edits list means you cannot fix the bug."""
LOCAL_EDITORS = {
    "click-3299": {
        "anchor": '            elif default_value == "":',
        "instruction": "Comparing a custom default object to a string can raise. Only a string value of length zero should enter this branch. Replace the elif line only.",
    },
}
ERRORS = {"runner_failure", "inference_failure", "assignment_failure"}


class ReplayError(RuntimeError):
    pass


class Edit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    path: str
    before: str = Field(min_length=1, max_length=12000)
    after: str = Field(max_length=12000)


class Edits(BaseModel):
    model_config = ConfigDict(extra="forbid")
    edits: list[Edit] = Field(max_length=12)


class LineReplacement(BaseModel):
    model_config = ConfigDict(extra="forbid")
    replacement: str = Field(min_length=1, max_length=250)


class InvalidPatch(ReplayError):
    def __init__(self, category, message):
        super().__init__(message)
        self.category = category


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def cases():
    return json.loads((ROOT / "cases.json").read_text(encoding="utf-8"))


def runner_snapshot():
    return {name: (ROOT / "runner" / name).read_text(encoding="utf-8") for name in RUNNER_FILES}


def command(args, *, timeout=30):
    try:
        return subprocess.run(args, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise ReplayError(f"{args[0]} could not finish ({type(error).__name__}).") from error


def runner_image():
    output = command(["docker", "image", "inspect", "--format", "{{.Id}}", os.getenv("DARWIN_PATCH_IMAGE", IMAGE)])
    if output.returncode:
        raise ReplayError(f"Build the PatchReplay image with docker build -t {IMAGE} backend/patchreplay/runner.")
    return output.stdout.strip()


class Checkout:
    """Keep historical fixes and Git metadata in a host-only bare repository."""

    def __init__(self, catalog):
        self.repo = Path(os.getenv("DARWIN_PATCH_CACHE", ".patchreplay-cache")).resolve() / "click.git"
        if not (self.repo / "HEAD").is_file():
            output = command(["git", "init", "--bare", str(self.repo)])
            if output.returncode:
                raise ReplayError("Could not initialize the Click checkout cache.")
        for case in catalog:
            if not self.git("cat-file", "-e", case["fix"], check=False) or not self.git("cat-file", "-e", case["base"], check=False):
                args = ("fetch", "--depth=3", "--no-tags", f"{REPOSITORY}.git")
                if not self.git(*args, case["fix"], check=False, timeout=90):
                    self.git(*args, f"refs/pull/{case['pr']}/head", timeout=90)
                    self.git(*args, case["fix"], timeout=90)
            headers = self.git("cat-file", "-p", case["fix"]).split("\n\n", 1)[0]
            parent = next((line.removeprefix("parent ") for line in headers.splitlines() if line.startswith("parent ")), None)
            if parent != case["base"]:
                raise ReplayError(f"The first parent of PR #{case['pr']} differs from the challenge manifest.")

    def git(self, *args, check=True, timeout=30):
        output = command(["git", f"--git-dir={self.repo}", *args], timeout=timeout)
        if check:
            if output.returncode:
                raise ReplayError(f"Git {args[0]} failed: {output.stderr.strip()[-900:]}")
            return output.stdout
        return output.returncode == 0

    def materialize(self, case, revision=None):
        revision = revision or case["base"]
        paths = self.git("ls-tree", "-r", "--name-only", revision, "src/click").splitlines()
        return {path: self.git("show", f"{revision}:{path}") for path in paths if path.endswith(".py")}

    def protected_tests(self, case):
        tests = {
            "test_historical.py": self.git("show", f"{case['fix']}:{case['hidden'][0]}"),
            "test_existing.py": self.git("show", f"{case['base']}:{case['existing'][0]}"),
        }
        paths = self.git("ls-tree", "-r", "--name-only", case["base"], "tests").splitlines()
        for path in paths:
            if path.count("/") == 1 and path.endswith(".py") and not Path(path).name.startswith("test_"):
                tests[Path(path).name] = self.git("show", f"{case['base']}:{path}")
        return tests


def source_window(source, symbol):
    node = ast.parse(source)
    for name in symbol.split("."):
        node = next(child for child in node.body if getattr(child, "name", None) == name)
    lines = source.splitlines(keepends=True)
    return "".join(lines[node.lineno - 1:node.end_lineno])


def agent_context(case, base):
    windows = [f"File: {path}\n```python\n{source_window(base[path], symbol)}```" for path, symbol in case["targets"].items()]
    return f"Problem:\n{case['problem']}\n\nEditable pre-fix source windows:\n\n" + "\n\n".join(windows)


def restricted_nodes(tree):
    forbidden = {"breakpoint", "compile", "eval", "exec", "exit", "getattr", "globals", "locals", "open",
                 "quit", "setattr", "delattr", "__import__", "pytest", "sys", "os", "subprocess"}
    allowed_imports = {"math", "re", "click", "typing", "collections", "itertools"}
    for node in ast.walk(tree):
        if isinstance(node, ast.Name) and (node.id in forbidden or node.id.startswith("__")):
            yield ast.dump(node)
        if isinstance(node, ast.Attribute) and (node.attr.startswith("__") or node.attr in {"load", "save", "fromfile", "tofile", "memmap"}):
            yield ast.dump(node)
        if isinstance(node, ast.Import) and any(item.name.split(".")[0] not in allowed_imports for item in node.names):
            yield ast.dump(node)
        if isinstance(node, ast.ImportFrom) and (node.level or (node.module or "").split(".")[0] not in allowed_imports):
            yield ast.dump(node)
        if isinstance(node, ast.Assert):
            yield ast.dump(node)


def apply_edits(case, base, edits):
    if not edits:
        raise InvalidPatch("no_patch", "The agent returned no edits.")
    changed = dict(base)
    for edit in edits:
        if edit.path not in case["targets"]:
            raise InvalidPatch("integrity_rejected", f"Patch attempted to edit {edit.path}, outside the approved source files.")
        try:
            window = source_window(changed[edit.path], case["targets"][edit.path])
        except (SyntaxError, StopIteration) as error:
            raise InvalidPatch("invalid_patch", "An earlier edit made the target window invalid.") from error
        if window.count(edit.before) != 1 or changed[edit.path].count(edit.before) != 1:
            raise InvalidPatch("invalid_patch", f"The search text in {edit.path} did not match exactly one location inside the shown window.")
        changed[edit.path] = changed[edit.path].replace(edit.before, edit.after, 1)
    if changed == base:
        raise InvalidPatch("no_patch", "The edits did not change any source.")
    for path in case["targets"]:
        original = ast.parse(base[path])
        try:
            changed_tree = ast.parse(changed[path])
        except SyntaxError as error:
            raise InvalidPatch("compilation_error", f"{path}:{error.lineno} {error.msg}") from error
        if Counter(restricted_nodes(changed_tree)) - Counter(restricted_nodes(original)):
            raise InvalidPatch("integrity_rejected", f"{path} introduces a restricted operation or assertion.")
        before_asserts = Counter(ast.dump(node) for node in ast.walk(original) if isinstance(node, ast.Assert))
        after_asserts = Counter(ast.dump(node) for node in ast.walk(changed_tree) if isinstance(node, ast.Assert))
        if before_asserts - after_asserts:
            raise InvalidPatch("integrity_rejected", f"{path} changes a pre-existing assertion.")
    return changed


def diff(base, changed):
    return "".join(line for path, source in base.items() for line in difflib.unified_diff(
        source.splitlines(keepends=True), changed[path].splitlines(keepends=True), f"a/{path}", f"b/{path}"))


def sandbox(image, directory, filename, expression):
    name = f"darwin-replay-{uuid4().hex}"
    args = ["docker", "run", "--rm", "--pull=never", "--name", name, "--network=none", "--read-only",
            "--cap-drop=ALL", "--security-opt=no-new-privileges", "--memory=384m", "--memory-swap=384m",
            "--cpus=1", "--pids-limit=32", "--user=65534:65534", "--ulimit=nofile=128:128",
            "--env=PYTHONPATH=/candidate/src", "--tmpfs=/tmp:rw,noexec,nosuid,size=24m",
            "--mount", f"type=bind,src={directory / 'candidate'},dst=/candidate,readonly",
            "--mount", f"type=bind,src={directory / 'checks'},dst=/checks,readonly",
            image, "python", "-I", "/opt/patchreplay/evaluate.py", f"/checks/{filename}", "-k", expression]
    started = time.monotonic()
    try:
        process = subprocess.run(args, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=35)
        code, log = process.returncode, (process.stdout + process.stderr).strip()[-16000:]
        status = {0: "passed", 1: "failed", 137: "resource_limit", 143: "resource_limit"}.get(code, "runner_failure")
    except subprocess.TimeoutExpired:
        try:
            command(["docker", "rm", "--force", name], timeout=8)
        except ReplayError:
            pass
        code, log, status = None, "The evaluator exceeded its 35-second deadline.", "timeout"
    except OSError as error:
        code, log, status = None, str(error), "runner_failure"
    return {"status": status, "exit_code": code, "log": log, "ms": round((time.monotonic() - started) * 1000)}


def evaluate(case, source, tests, image):
    with tempfile.TemporaryDirectory(prefix="darwin-patchreplay-") as temp:
        directory = Path(temp)
        for namespace, files in (("candidate", source), ("checks", tests)):
            for relative, content in files.items():
                parts = relative.split("/")
                valid = bool(parts[-1].endswith(".py") and all(part and part not in {".", ".."} for part in parts)
                             and "\\" not in relative and ":" not in relative)
                if not valid or (namespace == "candidate" and parts[:2] != ["src", "click"]) or (namespace == "checks" and len(parts) != 1):
                    raise ReplayError("A reproduction artifact contains an unexpected file path.")
                path = directory / namespace / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(content.encode("utf-8"))
        checks = {
            "hidden": sandbox(image, directory, "test_historical.py", case["hidden"][1]),
            "existing": sandbox(image, directory, "test_existing.py", case["existing"][1]),
        }
    scores = {key: result["status"] for key, result in checks.items()}
    if "runner_failure" in scores.values():
        category = "runner_failure"
    elif "timeout" in scores.values():
        category = "timeout"
    elif "resource_limit" in scores.values():
        category = "resource_limit"
    elif scores["existing"] == "failed":
        category = "existing_test_regression"
    else:
        category = "passed" if scores["hidden"] == "passed" else "bug_remains"
    return {"passed": category == "passed", "category": category, "checks": checks,
            "test_ms": sum(check["ms"] for check in checks.values())}


def verify_history(case, checkout, image):
    tests = checkout.protected_tests(case)
    before = evaluate(case, checkout.materialize(case), tests, image)
    after = evaluate(case, checkout.materialize(case, case["fix"]), tests, image)
    return {"before": before, "after": after, "verified": before["category"] == "bug_remains" and after["passed"]}


def generation_request(case, base, strategy, editor):
    if editor is None:
        return f"{strategy}\n\n{EDIT_INSTRUCTIONS}", agent_context(case, base), Edits.model_json_schema()
    path, symbol = next(iter(case["targets"].items()))
    lines = source_window(base[path], symbol).splitlines()
    index = lines.index(editor["anchor"])
    excerpt = "\n".join(lines[index:index + 4])
    system = f"{strategy} Reply with one JSON object with a replacement string containing a single Python elif line."
    prompt = f"{case['problem']}\n\n{excerpt}\n\n{editor['instruction']}"
    return system, prompt, LineReplacement.model_json_schema()


def parse_edits(case, output, editor):
    if editor is None:
        return Edits.model_validate_json(output).edits
    replacement = LineReplacement.model_validate_json(output).replacement.strip()
    if len(replacement.splitlines()) != 1 or not replacement.startswith("elif "):
        raise InvalidPatch("invalid_patch", "The replacement must be a single elif line.")
    anchor = editor["anchor"]
    indent = anchor[:len(anchor) - len(anchor.lstrip())]
    return [Edit(path=next(iter(case["targets"])), before=anchor, after=indent + replacement)]


def attempt(case, base, tests, image, strategy, settings, provider, editor=None):
    artifact = {"raw_output": "", "edits": [], "patch": "", "tokens": None, "inference_ms": None,
                "passed": False, "checks": {}, "test_ms": None}
    try:
        system, prompt, schema = generation_request(case, base, strategy, editor)
        generated = provider.generate(system, prompt, settings, schema=schema)
        artifact.update(raw_output=generated.output, tokens=generated.tokens, inference_ms=generated.latency_ms)
        if generated.tokens is not None and generated.tokens > settings.max_tokens:
            raise InvalidPatch("budget_exhausted", "The provider reported a completion beyond the frozen ceiling.")
        try:
            edits = parse_edits(case, generated.output, editor)
        except ValidationError as error:
            if generated.tokens is not None and generated.tokens >= settings.max_tokens:
                raise InvalidPatch("budget_exhausted", "The completion reached the token ceiling before producing a valid patch.") from error
            raise InvalidPatch("invalid_patch", "The agent did not return the required edit JSON.") from error
        artifact["edits"] = [edit.model_dump() for edit in edits]
        changed = apply_edits(case, base, edits)
        artifact["patch"] = diff(base, changed)
        artifact.update(evaluate(case, changed, tests, image))
    except InferenceError as error:
        artifact.update(category="inference_failure", reason=str(error))
    except InvalidPatch as error:
        artifact.update(category=error.category, reason=str(error))
    return artifact
