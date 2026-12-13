"""Fixed owned fixture: keep an uncertain native close pending until fixture exit."""
import argparse
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "engine"))
from core.local_agent_domain_process_peer import create_process_peer_source  # noqa: E402


def run(kind):
    child = subprocess.Popen([sys.executable, "-I", "-c", "import sys; sys.stdin.buffer.readline()"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        creationflags=subprocess.CREATE_NO_WINDOW, cwd=ROOT)
    source = create_process_peer_source(enabled=True, is_current=lambda p: p is child)
    subject = source.register(child, object())
    child.communicate(input=b"stop\n", timeout=5)
    assert child.returncode == 0
    calls = 0

    def failure(*_args):
        nonlocal calls
        calls += 1
        if kind == "original_no_close":
            return None  # an ACK without the original handle closing is not proof
        if kind == "duplicate_false":
            return False
        if kind == "original":
            child._handle.closed = True  # match CPython Handle.Close's uncertain-failure semantics
        raise OSError("OWNED_SYNTHETIC_CLOSE_FAILURE")

    if kind in {"duplicate", "duplicate_false"}:
        source._native.release = failure
    else:
        child._handle.Close = failure
    first, second = source.close_exited(subject), source.close_exited(subject)
    snap = source.snapshot()
    assert first is False and second is False and calls == 1
    assert snap["cleanupPending"] and snap["failed"] and snap["ownedHandles"] == 1
    print(json.dumps(dict(kind=kind, innerExitCode=child.returncode, firstClose=first, secondClose=second,
        nativeCloseCalls=calls, state=snap, expectedFailure=True, cleanupSuccess=False)), flush=True)
    # Do not retry, detach, clear the owner registry or falsely report cleanup.
    # The outer test separately observes this dedicated fixture's actual exit.


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--owned-close-failure", choices=("duplicate", "original", "original_no_close", "duplicate_false"), required=True)
    run(parser.parse_args().owned_close_failure)
