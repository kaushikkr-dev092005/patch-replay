"""Exercise the exact Docker isolation settings used by each trial."""

import subprocess

from backend.executor import execute, run_container


PROBE = '''
import os
import socket
from pathlib import Path

assert os.getuid() == 65534
assert {name for _, name in socket.if_nameindex()} == {"lo"}
try:
    socket.create_connection(("192.0.2.1", 9), timeout=1)
except OSError:
    pass
else:
    raise AssertionError("Sandbox connected to the network")
for path in ("/work/attempt", "/etc/darwin-probe"):
    try:
        Path(path).write_text("probe")
    except OSError:
        pass
    else:
        raise AssertionError(f"Writable: {path}")
cgroup = Path("/sys/fs/cgroup")
assert (cgroup / "memory.max").read_text().strip() == "134217728"
assert (cgroup / "memory.swap.max").read_text().strip() == "0"
assert (cgroup / "pids.max").read_text().strip() == "32"
quota, period = map(int, (cgroup / "cpu.max").read_text().split())
assert quota == period
status = Path("/proc/self/status").read_text()
assert "CapEff:\\t0000000000000000" in status
assert "NoNewPrivs:\\t1" in status
print("Docker: no network, read-only mounts/root, one CPU, 128 MiB memory, 32 PIDs, unprivileged.")
'''


def main():
    result = run_container({"probe.py": PROBE}, ["python", "probe.py"])
    if result.returncode:
        raise RuntimeError(result.stderr)
    print(result.stdout.strip())
    tests = "from solution import answer\n\ndef test_answer():\n    assert answer() == 42\n"
    assert execute("def answer(): return 42", tests).passed
    assert execute("def answer(): return 41", tests).category == "tests"
    assert execute("import socket\ndef answer(): return 42", tests).guardrail
    exhausted = run_container({"probe.py": "memory = bytearray(192 * 1024 * 1024)"}, ["python", "probe.py"])
    assert exhausted.returncode == 137 or "MemoryError" in exhausted.stderr, "Memory limit was not enforced."
    try:
        run_container({"probe.py": "while True: pass"}, ["python", "probe.py"], timeout=3)
    except subprocess.TimeoutExpired:
        print("Executor: pass, failure, blocked socket import, memory ceiling and runaway deadline verified.")
    else:
        raise RuntimeError("The runaway program was not stopped.")


if __name__ == "__main__":
    main()
