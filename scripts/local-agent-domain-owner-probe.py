"""Owned negative evidence ONLY: real Node isolation and Win32 mutex lifetime.

Not a production election, authorization source, database opener or recovery.
Never import this fixture from main/bot. All kernel names are fresh random Local names.
"""
import argparse
import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import queue
import re
import secrets
import subprocess
import sys
import tempfile
import threading

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT/"engine"))
from core.local_agent_domain_journal import initialize_owned_journal, open_domain_journal, DomainJournalError  # noqa: E402
import sqlite3  # noqa: E402

NODE = Path(r"D:\chengku2\node\node.exe")
NAMES = re.compile(r"Local\\WhaleD2Owned_[a-f0-9]{32}\Z")
POLICY = dict(usageDay="2026-10-28", configuredLimit=100, initialUsed=0, revision="owned-policy-v1")


def emit(value):
    print(json.dumps(value), flush=True)


class NativeMutex:
    """Test-only kernel object. No production namespace or security descriptor."""
    def __init__(self, name):
        if os.name != "nt" or not NAMES.fullmatch(name):
            raise ValueError("owned mutex name required")
        self.k = ctypes.WinDLL("kernel32", use_last_error=True, winmode=0x800)
        self.k.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
        self.k.CreateMutexW.restype = wintypes.HANDLE
        self.k.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        self.k.WaitForSingleObject.restype = wintypes.DWORD
        self.k.ReleaseMutex.argtypes, self.k.ReleaseMutex.restype = [wintypes.HANDLE], wintypes.BOOL
        self.k.CloseHandle.argtypes, self.k.CloseHandle.restype = [wintypes.HANDLE], wintypes.BOOL
        ctypes.set_last_error(0)
        self.handle = self.k.CreateMutexW(None, False, name)
        error = ctypes.get_last_error()
        if not self.handle:
            raise OSError(error, "owned mutex creation failed")
        self.existed, self.owned = error == 183, False

    def wait(self):
        code = self.k.WaitForSingleObject(self.handle, 0)
        if code not in (0, 128, 258):
            raise OSError("owned mutex wait failed")
        if code in (0, 128):
            self.owned = True
        return code

    def release(self):
        assert self.owned
        if not self.k.ReleaseMutex(self.handle):
            raise OSError("owned mutex release failed")
        self.owned = False

    def close(self):
        if self.owned:
            self.release()
        h, self.handle = self.handle, None  # never retry an uncertain numeric handle
        if h and not self.k.CloseHandle(h):
            raise OSError("owned mutex close failed")


def worker():
    name = sys.stdin.readline(256).strip()
    mutex = NativeMutex(name)
    try:
        emit(dict(event="held", wait=mutex.wait(), existed=mutex.existed))
        for line in sys.stdin:
            cmd = line.strip()
            if cmd == "wrong-thread":
                result = []
                def release_wrong_thread():
                    ok = bool(mutex.k.ReleaseMutex(mutex.handle))
                    result.append(dict(released=ok, error=ctypes.get_last_error()))
                t = threading.Thread(target=release_wrong_thread)
                t.start(); t.join(timeout=2)
                assert not t.is_alive()
                emit(dict(event="wrong-thread", **result[0]))
            elif cmd == "release":
                mutex.release(); emit(dict(event="released"))
            elif cmd == "stop":
                break
            elif cmd == "crash":
                os._exit(23)  # deliberate owned process failure, NOT normal cleanup
            else:
                raise ValueError("owned command required")
    finally:
        mutex.close()


class OwnedProcess:
    def __init__(self, args):
        self.p = subprocess.Popen(args, cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, encoding="utf-8", creationflags=subprocess.CREATE_NO_WINDOW)
        self.lines, self.finished = queue.Queue(), False
        self.reader = threading.Thread(target=self._read, daemon=True)
        self.reader.start()

    def _read(self):
        try:
            for line in self.p.stdout:
                self.lines.put(line)
        finally:
            self.lines.put(None)

    def read(self):
        raw = self.lines.get(timeout=5)
        assert raw is not None and len(raw) <= 8192, "owned worker ended or frame invalid"
        return json.loads(raw)

    def send(self, line):
        self.p.stdin.write(line+"\n"); self.p.stdin.flush()

    def finish(self, expected=0):
        code = self.p.wait(timeout=5)
        self.reader.join(timeout=2)
        assert not self.reader.is_alive(), "owned stdout has not closed"
        errors = self.p.stderr.read(8192)
        for stream in (self.p.stdin, self.p.stdout, self.p.stderr):
            stream.close()
        if not self.p._handle.closed:
            self.p._handle.Close()
        self.finished = True
        assert code == expected and not errors, "owned worker exit mismatch: "+str(code)+errors
        return dict(exitCode=code, originalHandleClosed=self.p._handle.closed, stdioClosed=True)

    def cleanup(self):
        if self.finished:
            return
        # EOF requests bounded normal teardown, including for a partially failed Node fixture.
        self.p.stdin.close()
        try:
            self.finish()
        except subprocess.TimeoutExpired:
            self.p.kill()  # only own child; watchdog makes the probe FAIL
            self.p.wait(timeout=5)
            raise AssertionError("owned watchdog fired") from None


def probe():
    owned = Path(tempfile.mkdtemp(prefix="d2-owner-plan-owned-", dir=ROOT/".runtime-cache"))
    children, handles = [], []
    def name():
        return "Local\\WhaleD2Owned_"+secrets.token_hex(16)
    def mutex(n):
        m = NativeMutex(n); handles.append(m); return m
    def start_mutex(n):
        p = OwnedProcess([sys.executable, str(Path(__file__).resolve()), "--owned-mutex-worker"])
        children.append(p); p.send(n)
        assert p.read()["wait"] == 0
        return p
    result = dict(scope="owned_negative_evidence_only", cases={}, watchdogKills=0,
        productionEnabled=False, globalHardLimitGuaranteed=False, realApiCalls=0, ownedDirectory=str(owned))
    try:
        nodes = []
        for _ in range(2):
            p = OwnedProcess([str(NODE), str(ROOT/"scripts/local-agent-domain-owner-node-fixture.cjs"), "--owned-node-owner"])
            children.append(p); nodes.append(p)
        ready = [p.read() for p in nodes]
        assert ready[0] == ready[1] == dict(event="ready", domainLabel="owned-synthetic-account/pool")
        for p in nodes:
            p.send("go")
        intents = [p.read() for p in nodes]
        both_alive = all(p.p.poll() is None for p in nodes)
        for p in nodes:
            p.send("close")
        closed = [p.read() for p in nodes]
        exits = [p.finish() for p in nodes]
        assert all(e["hold"] == 60 and e["originalSlots"] == 1 for e in intents)
        assert all(e["actualOwnerClosed"] and e["usageUnknown"] for e in closed)
        assert closed[0]["ownedDirectory"] != closed[1]["ownedDirectory"]
        result["cases"]["two_node_hosts"] = dict(sameSyntheticDomainLabel=True, bothAliveAtIntents=both_alive,
            intents=intents, closed=closed, processes=exits, combinedHold=sum(e["hold"] for e in closed), configuredLimit=100)

        n = name(); holder = start_mutex(n); observer = mutex(n)
        busy = observer.wait()
        holder.send("wrong-thread"); wrong_thread = holder.read()
        after_wrong = observer.wait()
        holder.send("release"); assert holder.read()["event"] == "released"
        after_release = observer.wait(); observer.release()
        holder.send("stop"); normal_exit = holder.finish()
        observer.close()
        result["cases"]["normal_mutex"] = dict(busy=busy, wrongThread=wrong_thread,
            afterWrongThread=after_wrong, afterRelease=after_release, process=normal_exit)

        # Persist the old hold BEFORE the crash/recreation experiment; do not
        # manufacture an unrelated unknown after recreation and call it recovery.
        db = sqlite3.connect(owned/"retained.sqlite", isolation_level=None)
        cap, anchor = secrets.token_bytes(32), secrets.token_hex(24)
        try:
            initialize_owned_journal(enabled=True, connection=db, owner_cap=cap, anchor=anchor,
                usage_day=POLICY["usageDay"], configured_limit=100, initial_used=0)
            j = open_domain_journal(enabled=True, connection=db, owner_cap=cap, anchor=anchor,
                expected_epoch=1, expected_policy=POLICY, clock_ms=lambda:1000)
            args = dict(parent_id="a"*48, attempt_id="b"*48)
            j.reserve(**args, participant="desktop_chat", input_bound=20, output_cap=40, expires_at_ms=31000)
            j.dispatch(**args); j.mark_transport_unknown(**args)
            before_hold = j.snapshot()["reservedTokens"]
        finally:
            db.close()
        n = name(); holder = start_mutex(n); observer = mutex(n)
        assert observer.wait() == 258
        holder.send("crash"); crash_exit = holder.finish(expected=23)
        abandoned = observer.wait(); observer.release(); observer.close()
        restarted = mutex(n)
        fresh = dict(existed=restarted.existed, wait=restarted.wait())
        restarted.close()
        db = sqlite3.connect(owned/"retained.sqlite", isolation_level=None)
        try:
            j = open_domain_journal(enabled=True, connection=db, owner_cap=cap, anchor=anchor,
                expected_epoch=1, expected_policy=POLICY, clock_ms=lambda:1000, recover=True)
            try:
                j.reserve(parent_id="a"*48, attempt_id="c"*48, participant="qq", input_bound=20, output_cap=40, expires_at_ms=31000)
            except DomainJournalError as e:
                next_code = str(e)
            else:
                raise AssertionError("unknown was forgotten")
            hold = j.snapshot()["reservedTokens"]
        finally:
            db.close()
        result["cases"]["abandon_and_restart"] = dict(abandonedWait=abandoned, process=crash_exit,
            freshKernelObject=fresh, beforeCrashHold=before_hold, retainedHold=hold, nextCode=next_code)

        a, b = mutex(name()), mutex(name())
        different_names = [a.wait(), b.wait()]
        a.close(); b.close()
        result["cases"]["different_names"] = dict(waitCodes=different_names,
            sameSyntheticDomainLabel=True, canonicalMappingImplemented=False)
        result["providerImported"] = "core.config" in sys.modules or "core.llm" in sys.modules
        (owned/"result.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
        return result
    finally:
        for p in children:
            p.cleanup()
        for m in reversed(handles):
            if m.handle is not None:
                m.close()


if __name__=="__main__":
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--owned-owner-probe", action="store_true")
    group.add_argument("--owned-mutex-worker", action="store_true")
    args = parser.parse_args()
    if args.owned_mutex_worker:
        worker()
    else:
        emit(probe())
