"""Owned NTFS probes and fault ports. No production owner/ACL/rollback proof."""
import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from core import local_agent_append_windows as candidate
from core.local_agent_append_ledger import AppendLedgerError
from core.local_agent_domain_process_peer import create_process_peer_source

ROOT = Path(__file__).resolve().parent.parent
BINDING = dict(domainId="d"*48, epoch=1, usageDay="2026-10-29", configuredLimit=100,
               initialUsed=0, revision="owned-v1")


def reserve(ledger, attempt="b"):
    return ledger.reserve(parent_id="a"*48, attempt_id=attempt*48, participant="desktop_chat",
        input_bound=20, output_cap=40, expires_at_ms=time.monotonic_ns()//1_000_000+10000)


class FakeNative:
    def __init__(self):
        self.data, self.offset, self.opens, self.closes = b"", 0, [], []
        self.fault, self.writes, self.flushes, self.id_changed = None, 0, 0, False

    def open(self, name, **kwargs):
        self.opens.append((name, kwargs))
        if self.fault == "open":
            raise OSError("PRIVATE path")
        return len(self.opens)

    def identity(self, handle, *, directory):
        return (1, 0, handle+(10 if self.id_changed else 0), 1)

    def local_ntfs(self, handle):
        return None

    def size(self, handle):
        return len(self.data)

    def seek(self, handle, offset):
        self.offset = offset

    def read(self, handle):
        if self.fault == "read":
            raise OSError("PRIVATE path")
        return self.data

    def write(self, handle, data):
        self.writes += 1
        if self.fault == "write_before":
            raise OSError("PRIVATE path")
        count = 7 if self.fault == "short" else len(data)
        self.data += data[:count]
        if self.fault == "write_after":
            raise OSError("PRIVATE path")
        return True if self.fault == "write_bool" else count

    def flush(self, handle):
        self.flushes += 1
        if self.fault == "flush":
            raise OSError("PRIVATE path")
        return True if self.fault == "flush_bool" else None

    def close(self, handle):
        self.closes.append(handle)
        if self.fault == "close":
            raise OSError("PRIVATE path")
        return None


class CandidateTests(unittest.TestCase):
    def setUp(self):
        self.claims = patch.dict(candidate._CLAIMS, {}, clear=True); self.claims.start()
        self.addCleanup(self.claims.stop)
        self.native = FakeNative()
        self.native_patch = patch.object(candidate, "_Native", return_value=self.native)
        self.native_patch.start(); self.addCleanup(self.native_patch.stop)
        self.owner, self.boot, self.live = object(), object(), True
        self.sessions = []; self.addCleanup(self.cleanup)

    def cleanup(self):
        for session in self.sessions:
            session.close()

    def open(self, **overrides):
        session = candidate.open_owned_windows_ledger(**(dict(enabled=True, host_path=r"D:\owned",
            file_id="a"*48, binding=BINDING, owner=self.owner, boot=self.boot,
            owner_current=lambda owner, boot:owner is self.owner and boot is self.boot and self.live) | overrides))
        self.sessions.append(session)
        return session

    def test_disabled_has_no_native_side_effect(self):
        self.assertIsNone(candidate.open_owned_windows_ledger())
        self.assertFalse(self.native.opens)
        for value in (1, "true", None):
            with self.assertRaises(candidate.WindowsAppendError):
                candidate.open_owned_windows_ledger(enabled=value)

    def test_untrusted_arguments_have_no_claim_or_open(self):
        for kwargs in (dict(owner={}), dict(boot="boot"), dict(owner_current=True),
                       dict(file_id=".."), dict(host_path=r"D:\owned\..\other"), dict(binding={})):
            with self.assertRaises(candidate.WindowsAppendError):
                self.open(**kwargs)
        self.assertFalse(self.native.opens)
        self.assertEqual(candidate.cleanup_state()["claims"], 0)

    def test_normal_create_relative_child_and_no_claim_reuse(self):
        session = self.open(); ledger = session.ledger()
        ticket = reserve(ledger)
        self.assertEqual(ledger.dispatch(ticket), dict(code="intent_recorded"))
        self.assertEqual(session.snapshot()["sequence"], 3)
        self.assertEqual(self.native.opens[1], ("a"*48+".ledger", dict(root=1)))
        self.assertFalse(session.snapshot()["durableContinuity"])
        self.assertFalse(session.snapshot()["globalHardLimitGuaranteed"])
        self.assertTrue(ledger.close()); self.assertTrue(session.close())
        self.assertEqual(self.native.closes, [2, 1])
        with self.assertRaises(candidate.WindowsAppendError):
            self.open(file_id="c"*48)

    def test_same_boot_recovery_keeps_hold_and_rejects_old_ticket(self):
        session = self.open(); old = session.ledger(); ticket = reserve(old)
        writes = self.native.writes
        recovered = session.recover(old)
        self.assertEqual(recovered.snapshot()["reservedTokens"], 60)
        self.assertEqual(self.native.writes, writes)
        with self.assertRaises(AppendLedgerError):
            recovered.dispatch(ticket)
        with self.assertRaises(AppendLedgerError):
            old.dispatch(ticket)
        self.assertFalse(old.close())  # stale view cannot close successor
        self.assertFalse(session.snapshot()["failed"])
        with self.assertRaisesRegex(AppendLedgerError, "exhausted"):
            reserve(recovered, "c")
        self.assertTrue(recovered.close())

    def test_recovered_intent_is_unknown_and_not_refunded(self):
        session = self.open(); old = session.ledger(); old.dispatch(reserve(old))
        recovered = session.recover(old)
        self.assertTrue(recovered.snapshot()["usageUnknown"])
        self.assertEqual(recovered.snapshot()["reservedTokens"], 60)
        with self.assertRaisesRegex(AppendLedgerError, "unknown"):
            reserve(recovered, "c")

    def test_restored_old_bytes_rejected_without_reinitializing(self):
        session = self.open(); old = session.ledger(); original = self.native.data
        reserve(old); self.native.data = original
        writes = self.native.writes
        with self.assertRaises(candidate.WindowsAppendError):
            session.recover(old)
        self.assertEqual(self.native.writes, writes)
        self.assertEqual(session.snapshot()["sequence"], 2)

    def test_observed_owner_loss_is_sticky(self):
        session = self.open(); ledger = session.ledger(); self.live = False
        with self.assertRaises(AppendLedgerError):
            reserve(ledger)
        self.live = True
        with self.assertRaises(candidate.WindowsAppendError):
            session.recover(ledger)
        with self.assertRaises(candidate.WindowsAppendError):
            self.open(file_id="c"*48)

    def test_owner_hook_exception_is_fixed_error(self):
        def denied(*args):
            raise OSError("PRIVATE path")
        with self.assertRaisesRegex(candidate.WindowsAppendError, "^windows_open_unproven$"):
            self.open(owner_current=denied)
        self.assertFalse(self.native.opens)

    def test_source_change_after_flush_blocks_progress_and_recovery(self):
        session = self.open(); ledger = session.ledger(); original = self.native.flush
        def flush(handle):
            original(handle); self.live = False
        self.native.flush = flush
        with self.assertRaises(AppendLedgerError):
            reserve(ledger)
        self.assertEqual(session.snapshot()["sequence"], 1)
        self.assertEqual(ledger.snapshot()["reservedTokens"], 60)
        self.live = True
        with self.assertRaises(candidate.WindowsAppendError):
            session.recover(ledger)

    def test_identity_change_is_sticky(self):
        session = self.open(); ledger = session.ledger(); self.native.id_changed = True
        with self.assertRaises(AppendLedgerError):
            reserve(ledger)
        self.native.id_changed = False
        with self.assertRaises(candidate.WindowsAppendError):
            session.ledger()

    def test_failed_construction_closes_once_and_keeps_tombstone(self):
        self.native.fault = "flush"
        with self.assertRaises(candidate.WindowsAppendError):
            self.open()
        self.assertEqual(self.native.closes, [2, 1])
        self.assertEqual(candidate.cleanup_state()["ownedHandles"], 0)
        self.native.fault = None
        with self.assertRaises(candidate.WindowsAppendError):
            self.open(file_id="c"*48)

    def test_ambiguous_acquire_keeps_handle_owned_until_one_close(self):
        def uncertain(*args, **kwargs):
            raise candidate.abi._OpenUncertain(17)
        self.native.open = uncertain
        with self.assertRaises(candidate.WindowsAppendError):
            self.open()
        self.assertEqual(self.native.closes, [17])
        self.assertEqual(candidate.cleanup_state()["ownedHandles"], 0)

    def test_close_failure_retains_pending_and_never_retries(self):
        session = self.open(); ledger = session.ledger(); self.native.fault = "close"
        self.assertFalse(ledger.close()); self.assertFalse(session.close())
        self.native.fault = None
        self.assertFalse(session.close())
        self.assertEqual(self.native.closes, [2, 1])
        self.assertEqual(session.snapshot()["ownedHandles"], 2)
        self.assertTrue(candidate.cleanup_state()["cleanupPending"])

    def test_wrong_previous_and_generation_limit_fail_closed(self):
        session = self.open(); old = session.ledger()
        for _ in range(15):
            old = session.recover(old)
        self.assertEqual(session.snapshot()["generations"], 16)
        with self.assertRaises(candidate.WindowsAppendError):
            session.recover(old)

    def test_thread_cannot_use_or_close_original_handle(self):
        session = self.open(); results = []
        def other_thread():
            results.append(session.close())
            try:
                session.ledger()
            except candidate.WindowsAppendError:
                results.append("denied")
        thread = threading.Thread(target=other_thread); thread.start(); thread.join(timeout=3)
        self.assertFalse(thread.is_alive()); self.assertEqual(results, [False, "denied"])
        self.assertFalse(self.native.closes)

    def test_capacity_is_bounded_without_eviction(self):
        with patch.object(candidate, "_MAX_CLAIMS", 1):
            session = self.open(); session.close()
            with self.assertRaises(candidate.WindowsAppendError):
                self.open(owner=object())

    def test_wrong_recovery_parent_does_not_mint_a_view(self):
        session = self.open(); generations = session.snapshot()["generations"]
        with self.assertRaises(candidate.WindowsAppendError):
            session.recover(object())
        self.assertEqual(session.snapshot()["generations"], generations)
        self.assertTrue(session.snapshot()["failed"])

    def test_fake_new_owner_is_not_global_domain_uniqueness_counterexample(self):
        first = self.open(); reserve(first.ledger())
        second_native = FakeNative()
        with patch.object(candidate, "_Native", return_value=second_native):
            second = self.open(owner=object(), owner_current=lambda owner, boot:True, file_id="c"*48)
        reserve(second.ledger(), "c")
        self.assertEqual(first.ledger().snapshot()["reservedTokens"]+second.ledger().snapshot()["reservedTokens"], 120)
        self.assertFalse(second.snapshot()["globalHardLimitGuaranteed"])

    def test_no_production_entry_imports_candidate(self):
        for path in ("engine/bot.py", "desktop/main.js", "desktop/source-launch.js", "engine/core/local_agent_domain_host.py"):
            source = ROOT/path
            if source.exists():
                self.assertNotIn("local_agent_append_windows", source.read_text(encoding="utf-8"))


def fault_test(fault):
    def test(self):
        session = self.open(); ledger = session.ledger(); old_writes = self.native.writes
        self.native.fault = fault
        with self.assertRaises(AppendLedgerError):
            reserve(ledger)
        self.assertTrue(session.snapshot()["failed"])
        self.native.fault = None
        with self.assertRaises(candidate.WindowsAppendError):
            session.recover(ledger)
        self.assertLessEqual(self.native.writes-old_writes, 1)
        self.assertEqual(session.snapshot()["sequence"], 1)
        self.assertTrue(session.close())
    return test


for _fault in ("read", "write_before", "short", "write_after", "write_bool", "flush", "flush_bool"):
    setattr(CandidateTests, "test_fault_"+_fault, fault_test(_fault))


@unittest.skipUnless(os.name == "nt", "Windows own NTFS fixtures")
class OwnedWindowsTests(unittest.TestCase):
    def setUp(self):
        self.claims = patch.dict(candidate._CLAIMS, {}, clear=True); self.claims.start()
        self.addCleanup(self.claims.stop)
        self.owned = Path(tempfile.mkdtemp(prefix="d2-native-append-owned-", dir=ROOT/".runtime-cache")).resolve()
        self.owner, self.boot, self.live = object(), object(), True
        self.sessions = []
        self.evidence = dict(test=self._testMethodName, scope="owned_native_handles_boot_memory_only",
                             productionReady=False, durableContinuity=False)
        print(json.dumps(dict(test=self._testMethodName, ownedDirectory=str(self.owned))), flush=True)

    def tearDown(self):
        try:
            for session in self.sessions:
                self.assertTrue(session.close())
                self.assertEqual(session.snapshot()["ownedHandles"], 0)
            self.assertEqual(candidate.cleanup_state()["ownedHandles"], 0)
            self.assertFalse(candidate.cleanup_state()["cleanupPending"])
            self.evidence["allOwnedHandlesClosed"] = True
        finally:
            (self.owned/"evidence.json").write_text(json.dumps(self.evidence, indent=2), encoding="utf-8")

    def open(self, path=None, **overrides):
        session = candidate.open_owned_windows_ledger(**(dict(enabled=True, host_path=str(path or self.owned),
            file_id="a"*48, binding=BINDING, owner=self.owner, boot=self.boot,
            owner_current=lambda owner, boot:owner is self.owner and boot is self.boot and self.live) | overrides))
        self.sessions.append(session)
        return session

    def test_real_read_write_flush_recover_unknown_close_and_cold_refusal(self):
        session = self.open(); ledger = session.ledger(); ticket = reserve(ledger)
        self.assertEqual(ledger.dispatch(ticket)["code"], "intent_recorded")
        before = session._native.read(session._file)
        recovered = session.recover(ledger)
        self.assertEqual(session._native.read(session._file), before)
        self.assertEqual(recovered.snapshot()["reservedTokens"], 60)
        self.assertTrue(recovered.snapshot()["usageUnknown"])
        self.assertTrue(recovered.close())
        with self.assertRaises(candidate.WindowsAppendError):
            self.open(owner=object())  # FILE_CREATE refuses old even with a fresh synthetic owner
        self.assertEqual((self.owned/("a"*48+".ledger")).read_bytes(), before)
        self.evidence.update(sequence=3, bytes=len(before), unknownTokens=60, coldOpenRejected=True)

    def test_existing_hardlink_refused_without_canary_write(self):
        canary = self.owned/"canary.bin"; canary.write_bytes(b"OWNED CANARY")
        os.link(canary, self.owned/("a"*48+".ledger"))
        with self.assertRaises(candidate.WindowsAppendError):
            self.open()
        self.assertEqual(canary.read_bytes(), b"OWNED CANARY")
        self.evidence.update(existingHardlinkRejected=True, canaryUnchanged=True)

    def test_existing_directory_and_plain_file_refused(self):
        for index, directory in enumerate((True, False)):
            parent = self.owned/str(index); parent.mkdir(); child = parent/("a"*48+".ledger")
            if directory:
                child.mkdir()
            else:
                child.write_bytes(b"OLD")
            with self.assertRaises(candidate.WindowsAppendError):
                self.open(parent, owner=object())
            self.assertTrue(child.is_dir()) if directory else self.assertEqual(child.read_bytes(), b"OLD")

    def test_root_junction_and_ancestor_junction_rejected(self):
        target, alias = self.owned/"target", self.owned/"alias"; target.mkdir()
        (target/"child").mkdir()
        node = shutil.which("node.exe") or r"D:\chengku2\node\node.exe"
        run = subprocess.run([node, "-e", "require('fs').symlinkSync(process.argv[1],process.argv[2],'junction')",
            str(target), str(alias)], capture_output=True, timeout=10)
        self.assertEqual(run.returncode, 0, run.stderr[:200])
        for path in (alias, alias/"child"):
            with self.assertRaises(candidate.WindowsAppendError):
                self.open(path, owner=object())
        self.assertEqual(list((target/"child").iterdir()), [])
        self.evidence.update(rootAndAncestorJunctionRejected=True)

    def test_second_open_rename_denied_but_new_hardlink_requires_identity_rejection(self):
        session = self.open(); file = self.owned/("a"*48+".ledger")
        with self.assertRaises(OSError):
            file.open("r+b")
        with self.assertRaises(OSError):
            file.rename(self.owned/"moved.bin")
        before = session._native.read(session._file)
        os.link(file, self.owned/"linked.bin")  # Actual NTFS boundary: share NONE is insufficient.
        with self.assertRaises(candidate.WindowsAppendError):
            session.ledger()
        self.assertEqual(session.snapshot()["sequence"], 1)
        self.assertTrue(session.close())
        self.assertEqual((self.owned/"linked.bin").read_bytes(), before)
        self.evidence.update(secondOpenDenied=True, renameDenied=True, hardlinkCreationAllowed=True,
                             linkCountChangeRejectedBeforeNextWrite=True)

    def test_retained_root_blocks_rename_and_keeps_relative_file(self):
        parent = self.owned/"parent"; parent.mkdir()
        session = self.open(parent)
        with self.assertRaises(OSError):
            parent.rename(self.owned/"moved")
        reserve(session.ledger()); self.assertTrue(session.close())
        self.assertTrue((parent/("a"*48+".ledger")).is_file())
        self.evidence.update(retainedRootRenameDenied=True)

    def test_owned_ancestor_rename_blocked_while_open_control_succeeds_after_close(self):
        ancestor, moved = self.owned/"ancestor", self.owned/"moved"
        ancestor.mkdir(); root = ancestor/"root"; root.mkdir()
        session = self.open(root)
        with self.assertRaises(OSError):
            ancestor.rename(moved)
        ledger = session.ledger(); reserve(ledger); self.assertTrue(session.close())
        ancestor.rename(moved)  # independent control after releasing our handles
        ancestor.mkdir(); (ancestor/"root").mkdir()
        canary = ancestor/"root"/("a"*48+".ledger"); canary.write_bytes(b"OWNED replacement")
        with self.assertRaises(candidate.WindowsAppendError):
            session.recover(ledger)
        self.assertEqual(canary.read_bytes(), b"OWNED replacement")
        self.assertGreater((moved/"root"/("a"*48+".ledger")).stat().st_size, len(b"OWNED replacement"))
        self.evidence.update(ancestorRenameDeniedWhileOpen=True, renameAllowedAfterClose=True, replacementUnchanged=True,
                             pathContinuityProven=False)

    def test_same_native_handle_rollback_rejected_by_boot_progress(self):
        session = self.open(); ledger = session.ledger(); genesis = session._native.read(session._file)
        reserve(ledger)
        # Test-only mutation using the OWNED handle, never exposed by caller API.
        session._native.seek(session._file, 0); session._native.write(session._file, genesis)
        session._native.seek(session._file, len(genesis))
        truncate = ctypes.WinDLL("kernel32", use_last_error=True, winmode=0x800).SetEndOfFile
        truncate.argtypes, truncate.restype = [wintypes.HANDLE], wintypes.BOOL
        self.assertTrue(truncate(session._file))
        self.assertEqual(session._native.read(session._file), genesis)
        with self.assertRaises(candidate.WindowsAppendError):
            session.recover(ledger)
        self.assertEqual(session.snapshot()["sequence"], 2)
        self.evidence.update(observedMutationRejected=True, newTicketIssued=False)

    def test_actual_original_peer_exit_revokes_source_no_resurrection(self):
        source = create_process_peer_source(enabled=True, is_current=lambda process:True)
        process = subprocess.Popen([str(ROOT/"engine/.venv/Scripts/python.exe"), "-I", "-c",
            "import sys; sys.stdin.buffer.read(1)"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        subject = None
        try:
            subject = source.register(process, self.boot)
            def current(owner, boot):
                state = source.lookup(subject)
                return state is not None and state["alive"] is True and boot is self.boot
            session = self.open(owner_current=current); ledger = session.ledger(); reserve(ledger)
            process.stdin.write(b"x"); process.stdin.flush(); process.wait(timeout=5)
            with self.assertRaises(AppendLedgerError):
                reserve(ledger, "c")
            with self.assertRaises(candidate.WindowsAppendError):
                session.recover(ledger)
            self.assertEqual(ledger.snapshot()["reservedTokens"], 60)
            self.evidence.update(actualPeerExitRejected=True, reservedTokens=60)
        finally:
            if process.poll() is None:
                process.stdin.close(); process.wait(timeout=5)
            for stream in (process.stdin, process.stdout, process.stderr):
                stream.close()
            if subject is not None:
                self.assertTrue(source.close_exited(subject))
                self.assertEqual(source.snapshot()["ownedHandles"], 0)

    def test_hardlink_between_last_guard_and_write_is_unresolved_counterexample(self):
        session = self.open(); ledger = session.ledger()
        file, alias = self.owned/("a"*48+".ledger"), self.owned/"late-link.bin"
        before = session._native.read(session._file)
        original = session._native.write
        def inject(handle, data):
            os.link(file, alias)  # self-owned deterministic TOCTOU, no racing user resources
            return original(handle, data)
        with patch.object(session._native, "write", side_effect=inject):
            with self.assertRaises(AppendLedgerError):
                reserve(ledger)
        self.assertEqual(session.snapshot()["sequence"], 1)
        self.assertEqual(ledger.snapshot()["reservedTokens"], 60)
        self.assertTrue(session.close())
        self.assertGreater(len(alias.read_bytes()), len(before))
        self.evidence.update(lateHardlinkStillAliasesWrittenBytes=True, ticketIssued=False,
                             conservativeHold=60, productionPathVerified=False)

    def test_native_partial_write_stops_without_second_write_or_recovery(self):
        session = self.open(); ledger = session.ledger(); native_write = session._native.write
        calls = []
        def partial(handle, data):
            calls.append(len(data))
            return native_write(handle, data[:7])
        with patch.object(session._native, "write", side_effect=partial):
            with self.assertRaises(AppendLedgerError):
                reserve(ledger)
        self.assertEqual(len(calls), 1)
        self.assertEqual(ledger.snapshot()["reservedTokens"], 60)
        with self.assertRaises(candidate.WindowsAppendError):
            session.recover(ledger)
        self.evidence.update(partialWriteCalls=1, retry=False, conservativeHold=60)

    def test_native_flush_ack_loss_keeps_hold_and_refuses_recovery(self):
        session = self.open(); ledger = session.ledger(); native_flush = session._native.flush
        calls = []
        def lost(handle):
            native_flush(handle); calls.append(1)
            raise OSError("OWNED lost ACK after actual FlushFileBuffers")
        with patch.object(session._native, "flush", side_effect=lost):
            with self.assertRaises(AppendLedgerError):
                reserve(ledger)
        self.assertEqual(calls, [1]); self.assertEqual(ledger.snapshot()["reservedTokens"], 60)
        self.assertEqual(session.snapshot()["sequence"], 1)
        with self.assertRaises(candidate.WindowsAppendError):
            session.recover(ledger)
        self.evidence.update(actualFlushThenLostAck=True, conservativeHold=60, retry=False)


if __name__ == "__main__":
    unittest.main()
