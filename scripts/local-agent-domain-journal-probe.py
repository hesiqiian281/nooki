"""Explicit, synthetic D2-1a process probe. Creates only its own cache folder.

Shared private store cap and SQL epoch changes are fixture administration, never
production requester authorization or proof of an authorized owner takeover.
"""
import argparse
import hashlib
import json
from pathlib import Path
import queue
import secrets
import sqlite3
import subprocess
import sys
import tempfile
import threading

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "engine"))
from core.local_agent_domain_journal import DomainJournalError, initialize_owned_journal, open_domain_journal  # noqa: E402

POLICY = dict(usageDay="2026-10-28", configuredLimit=100, initialUsed=0, revision="owned-policy-v1")


def emit(value):
    print(json.dumps(value), flush=True)


def connect(path):
    c = sqlite3.connect(str(path), isolation_level=None, timeout=2)
    c.execute("PRAGMA synchronous=FULL")
    return c


def open_store(c, config, **extra):
    return open_domain_journal(enabled=True, connection=c, anchor=config["anchor"],
        owner_cap=bytes.fromhex(config["cap"]), expected_epoch=1, expected_policy=POLICY,
        clock_ms=lambda: 1000, **extra)


def child():
    config = json.loads(sys.stdin.readline(8192))
    owned = Path(config["owned"]).resolve(strict=True)
    if owned.parent != (ROOT / ".runtime-cache").resolve() or not owned.name.startswith("d2-journal-process-owned-"):
        raise ValueError("owned fixture required")
    path = owned / config["case"] / "quota.sqlite"
    if config["case"] not in {"race", "uncommitted", "committed", "intent", "fencing"} or not path.is_file():
        raise ValueError("owned fixture database required")
    c = connect(path)
    fake_entries = 0

    def fake_sender():
        nonlocal fake_entries
        fake_entries += 1
        return {"kind": "owned_fake_ack"}

    try:
        j = open_store(c, config)
        emit({"event": "ready"})
        if sys.stdin.readline(64).strip() != "go":
            raise ValueError("fixture start required")
        request = dict(parent_id="a" * 48, attempt_id=config["attempt"], participant=config["role"],
            input_bound=20, output_cap=40, expires_at_ms=31000)
        if config["case"] == "uncommitted":
            # Fixture-only crash point before durable commit, not a core hook.
            c.execute("BEGIN IMMEDIATE")
            c.execute("INSERT INTO quota_attempts VALUES(?,?,?,?,?,?,?,?,?)", (config["attempt"], "a" * 48,
                config["role"], 20, 40, 31000, POLICY["usageDay"], "reserved", 1))
            emit({"event": "before_commit", "grantReturned": False})
        else:
            try:
                j.reserve(**request)
                if config["case"] in {"intent", "race"}:
                    j.dispatch(parent_id=request["parent_id"], attempt_id=request["attempt_id"])
                if config["case"] == "race":
                    assert fake_sender() == {"kind": "owned_fake_ack"}
                emit({"event": "result", "code": "admitted", "hold": j.snapshot()["reservedTokens"],
                    "fakeSenderEntries": fake_entries})
            except DomainJournalError as exc:
                emit({"event": "result", "code": str(exc), "fakeSenderEntries": 0})
        command = sys.stdin.readline(64).strip()
        if command == "dispatch" and config["case"] == "fencing":
            try:
                j.dispatch(parent_id="a" * 48, attempt_id=config["attempt"])
                fake_sender()
                code = "unexpected_dispatch"
            except DomainJournalError as exc:
                code = str(exc)
            emit({"event": "fenced_dispatch", "code": code, "fakeSenderEntries": fake_entries})
        elif command != "stop":
            raise ValueError("fixture stop required")
    finally:
        c.close()


class OwnedChild:
    def __init__(self):
        self.p = subprocess.Popen([sys.executable, str(Path(__file__).resolve()), "--owned-child"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, cwd=ROOT)
        self.events = queue.Queue()
        self.reader = threading.Thread(target=self._read, daemon=True)
        self.reader.start()

    def _read(self):
        for line in self.p.stdout:
            self.events.put(line)

    def read(self):
        return json.loads(self.events.get(timeout=5))

    def write(self, value):
        self.p.stdin.write(value + "\n")
        self.p.stdin.flush()

    def finish(self, crash=False, send_stop=True):
        if crash:
            self.p.kill()  # ONLY this probe-created child at an asserted crash point
        elif send_stop:
            self.write("stop")
        code = self.p.wait(timeout=5)
        self.reader.join(timeout=2)
        stderr = self.p.stderr.read()
        self.p.stdin.close()
        self.p.stdout.close()
        self.p.stderr.close()
        assert not stderr, stderr[:200]
        assert (code != 0) if crash else (code == 0)
        return {"exitCode": code, "intentionalCrash": crash, "actualExited": self.p.poll() is not None}


def run_probe():
    owned = Path(tempfile.mkdtemp(prefix="d2-journal-process-owned-", dir=ROOT / ".runtime-cache"))
    cap, anchor = secrets.token_hex(32), secrets.token_hex(24)
    children, result = [], {"scope": "owned_shared_journal_only", "runtime": sys.version.split()[0],
        "sqlite": sqlite3.sqlite_version, "globalHardLimitGuaranteed": False, "cases": {}}

    def setup(case):
        folder = owned / case
        folder.mkdir()
        c = connect(folder / "quota.sqlite")
        initialize_owned_journal(enabled=True, connection=c, anchor=anchor, owner_cap=bytes.fromhex(cap),
            usage_day=POLICY["usageDay"], configured_limit=100, initial_used=0)
        return c

    def start(case, index=1):
        config = dict(owned=str(owned), case=case, cap=cap, anchor=anchor, attempt=f"{index:048x}",
            role="qq" if index == 1 else "desktop_chat")
        worker = OwnedChild()
        children.append(worker)
        worker.write(json.dumps(config))
        assert worker.read() == {"event": "ready"}
        return worker, config

    try:
        c = setup("race")
        try:
            a, config = start("race", 1)
            b, _ = start("race", 2)
            both_alive = a.p.poll() is None and b.p.poll() is None
            a.write("go")
            b.write("go")
            events = [a.read(), b.read()]
            assert both_alive
            assert sorted(event["code"] for event in events) == ["admitted", "journal_exhausted"]
            assert sum(event["fakeSenderEntries"] for event in events) == 1
            snap = open_store(c, config).snapshot()
            assert snap["reservedTokens"] == 60
            result["cases"]["race"] = dict(bothAlive=both_alive, results=events, reservedTokens=60,
                processes=[a.finish(), b.finish()])
        finally:
            c.close()
        for case in ("uncommitted", "committed", "intent"):
            c = setup(case)
            try:
                worker, config = start(case)
                worker.write("go")
                event = worker.read()
                assert event["event"] == ("before_commit" if case == "uncommitted" else "result")
                death = worker.finish(crash=True)
                reopened = open_store(c, config, recover=True)
                snap = reopened.snapshot()
                assert snap["reservedTokens"] == (0 if case == "uncommitted" else 60)
                assert snap["usageUnknown"] == (case == "intent")
                try:
                    reopened.reserve(parent_id="c" * 48, attempt_id="d" * 48, participant="desktop_chat",
                        input_bound=20, output_cap=40, expires_at_ms=31000)
                    next_code = "admitted"
                except DomainJournalError as exc:
                    next_code = str(exc)
                assert next_code == {"uncommitted": "admitted", "committed": "journal_exhausted",
                    "intent": "journal_usage_unknown"}[case]
                result["cases"][case] = dict(checkpoint=event, process=death, recovered=snap, nextCode=next_code)
            finally:
                c.close()
        c = setup("fencing")
        try:
            worker, config = start("fencing")
            worker.write("go")
            assert worker.read()["code"] == "admitted"
            # ADMIN FAULT INJECTION: this does NOT prove takeover is authorized.
            c.execute("UPDATE quota_meta SET epoch=2,cap_hash=?", (hashlib.sha256(b"r" * 32).digest(),))
            worker.write("dispatch")
            event = worker.read()
            assert event["code"] == "journal_fenced" and event["fakeSenderEntries"] == 0
            assert c.execute("SELECT sum(input_cap+output_cap) FROM quota_attempts").fetchone()[0] == 60
            result["cases"]["fencing"] = dict(result=event, retainedTokens=60,
                process=worker.finish(send_stop=False),
                takeoverAuthorized=False)
        finally:
            c.close()
        result["passed"] = True
    finally:
        cleanup_failures = []
        for worker in children:
            if worker.p.poll() is None:
                worker.p.kill()
                worker.p.wait(timeout=5)
                cleanup_failures.append(worker.p.pid)
        result["watchdogKills"] = len(cleanup_failures)
        result["ownedDirectory"] = str(owned)
        (owned / "result.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    assert not result["watchdogKills"], "unexpected owned child cleanup"
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--owned-journal-probe", action="store_true")
    modes.add_argument("--owned-child", action="store_true")
    options = parser.parse_args()
    if options.owned_child:
        child()
    else:
        emit(run_probe())
