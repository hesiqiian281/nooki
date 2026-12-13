"""Fault-port contract and OWNED ordinary-file tests. Not a safe Windows opener."""
import hashlib
import json
import os
from pathlib import Path
import struct
import tempfile
import threading
import unittest
from unittest.mock import patch

from core.local_agent_append_ledger import AppendLedgerError, open_append_ledger, ZERO, _frame

ROOT = Path(__file__).resolve().parent.parent


class Ports:
    def __init__(self, backing=None):
        self.b = backing if backing is not None else dict(data=b"", durable=b"", sequence=0, digest=ZERO,
            binding=dict(domainId="d"*48, epoch=1, usageDay="2026-10-29", configuredLimit=100, initialUsed=0, revision="owned-v1"),
            identity=dict(store=object(), anchor=object(), owner=object(), boot=object(), domainId="d"*48, epoch=1),
            lock=threading.Lock())
        self.proof, self.mode, self.now = object(), "create", 1000
        self.closed, self.fault, self.hook, self.barrier = False, None, None, None
        self.writes = self.flushes = self.advances = self.closes = 0

    def identity(self):
        return self.b["identity"] | dict(active=True, closed=self.closed)

    def continuity(self, proof):
        if proof is not self.proof:
            return None
        return self.b["identity"] | dict(proof=proof, mode=self.mode, sequence=self.b["sequence"], digest=self.b["digest"])

    def read(self):
        return self.b["data"]

    def append(self, offset, frame):
        if self.barrier:
            self.barrier.wait(timeout=3)
        with self.b["lock"]:
            self.writes += 1
            if offset != len(self.b["data"]):
                raise OSError("PRIVATE_RAW stale offset")
            if self.fault == "append_before":
                raise OSError("PRIVATE_RAW")
            if self.fault == "short":
                self.b["data"] += frame[:7]
                return 7
            self.b["data"] += frame
            if self.fault == "append_after":
                raise OSError("PRIVATE_RAW")
            return True if self.fault == "append_bool" else len(frame)

    def flush(self):
        self.flushes += 1
        if self.fault == "flush_before":
            raise OSError("PRIVATE_RAW")
        self.b["durable"] = self.b["data"]
        if self.fault == "flush_after":
            raise OSError("PRIVATE_RAW")
        if self.hook:
            self.hook("flush")
        return True if self.fault == "flush_return" else None

    def advance(self, proof, old_seq, old_digest, seq, digest):
        self.advances += 1
        if self.fault == "advance_before":
            raise OSError("PRIVATE_RAW")
        with self.b["lock"]:
            assert proof is self.proof and (old_seq, old_digest) == (self.b["sequence"], self.b["digest"])
            self.b.update(sequence=seq, digest=digest)
        if self.fault == "advance_after":
            raise OSError("PRIVATE_RAW")
        if self.hook:
            self.hook("advance")
        return True if self.fault == "advance_return" else None

    def close(self):
        self.closes += 1
        if self.fault == "close_before":
            raise OSError("PRIVATE_RAW")
        self.closed = True
        if self.fault == "close_after":
            raise OSError("PRIVATE_RAW")
        return True if self.fault == "close_return" else None

    def args(self):
        return dict(mode=self.mode, binding=self.b["binding"], proof=self.proof, identity_lookup=self.identity,
            policy_lookup=lambda:self.b["binding"], continuity_lookup=self.continuity, read_bytes=self.read,
            append_at=self.append, flush=self.flush, advance_progress=self.advance,
            close_port=self.close, closed_lookup=lambda:self.closed, clock_ms=lambda:self.now)

    def open(self):
        return open_append_ledger(enabled=True, **self.args())

    def recover_ports(self, *, crash=False):
        if crash:
            self.b["data"] = self.b["durable"]
        port = Ports(self.b); port.mode = "recover"; port.now = self.now
        return port


class FilePorts(Ports):
    def __init__(self, path, backing=None, recover=False):
        super().__init__(backing)
        self.path = path
        self.f = path.open("r+b" if recover else "x+b")
        if recover:
            self.mode = "recover"

    def read(self):
        self.f.seek(0)
        return self.f.read(262145)  # bounded port; no arbitrary file reader

    def append(self, offset, frame):
        self.writes += 1
        if self.f.seek(0, 2) != offset:
            raise OSError("owned file offset changed")
        return self.f.write(frame)

    def flush(self):
        self.flushes += 1
        self.f.flush(); os.fsync(self.f.fileno())

    def close(self):
        self.closes += 1
        self.f.close(); self.closed = self.f.closed


class LedgerTests(unittest.TestCase):
    def setUp(self):
        self.p, self.ledgers = Ports(), []
        self.g = self.open(self.p)

    def open(self, port):
        g = port.open(); self.ledgers.append(g); return g

    def tearDown(self):
        for g in self.ledgers:
            g.close()

    def reserve(self, g=None, attempt=1, **overrides):
        return (self.g if g is None else g).reserve(**(dict(parent_id="a"*48, attempt_id=f"{attempt:048x}",
            participant="desktop_chat", input_bound=20, output_cap=40, expires_at_ms=31000) | overrides))

    def denied(self, action, code=None):
        with self.assertRaises(AppendLedgerError) as e:
            action()
        self.assertNotIn("PRIVATE_RAW", str(e.exception))
        if code:
            self.assertEqual(str(e.exception), code)

    def test_default_off_and_strict_flag_missing_ports(self):
        self.assertIsNone(open_append_ledger(read_bytes=object()))
        for flag in (1, None, "true"):
            self.denied(lambda:open_append_ledger(enabled=flag))
        self.denied(lambda:open_append_ledger(enabled=True))

    def test_normal_commit_then_intent_not_provider_success(self):
        self.assertEqual(self.g.snapshot()["sequence"], 1)
        t = self.reserve()
        self.assertEqual(self.g.snapshot()["reservedTokens"], 60)
        self.assertEqual(self.g.dispatch(t), dict(code="intent_recorded"))
        self.assertEqual(self.g.snapshot()["sequence"], 3)
        self.assertFalse(self.g.snapshot()["productionReady"])
        self.assertFalse(self.g.snapshot()["globalHardLimitGuaranteed"])
        self.assertEqual((self.p.writes, self.p.flushes, self.p.advances), (3, 3, 3))

    def test_cancel_reserved_is_explicit_and_idempotent(self):
        t = self.reserve(); self.assertEqual(self.g.cancel(t), dict(code="cancelled"))
        count = self.p.writes
        self.assertEqual(self.g.cancel(t), dict(code="cancelled"))
        self.assertEqual(self.p.writes, count); self.assertEqual(self.g.snapshot()["reservedTokens"], 0)
        self.denied(lambda:self.g.dispatch(t))

    def test_cancel_after_intent_keeps_unknown_60(self):
        t = self.reserve(); self.g.dispatch(t)
        self.assertEqual(self.g.cancel(t), dict(code="unknown"))
        self.assertEqual(self.g.snapshot()["reservedTokens"], 60)
        self.denied(lambda:self.reserve(attempt=2), "append_usage_unknown")

    def test_duplicate_attempt_and_ticket_never_append_again(self):
        t = self.reserve(); count = self.p.writes
        self.denied(self.reserve, "append_attempt_replayed")
        self.assertEqual(self.p.writes, count)
        self.g.dispatch(t); count = self.p.writes
        self.denied(lambda:self.g.dispatch(t)); self.assertEqual(self.p.writes, count)

    def test_two_sixty_reservations_cannot_exceed_100(self):
        self.reserve(); count = self.p.writes
        self.denied(lambda:self.reserve(attempt=2), "append_exhausted")
        self.assertEqual(self.p.writes, count); self.assertEqual(self.g.snapshot()["reservedTokens"], 60)

    def test_invalid_request_types_and_identity_are_rejected_before_write(self):
        for kwargs in (dict(parent_id="bad"), dict(attempt_id={}), dict(input_bound=True), dict(output_cap=40.0),
                dict(participant="host_command"), dict(expires_at_ms=True), dict(expires_at_ms=1000), dict(expires_at_ms=31001)):
            count = self.p.writes
            self.denied(lambda:self.reserve(**kwargs), "append_request_invalid")
            self.assertEqual(self.p.writes, count)

    def test_json_and_foreign_tickets_cannot_dispatch(self):
        t = self.reserve()
        for forged in (dict(attempt="1"*48), object(), True):
            self.denied(lambda:self.g.dispatch(forged), "append_ticket_denied")
        p = self.p.recover_ports(); other = self.open(p)
        self.denied(lambda:other.dispatch(t), "append_ticket_denied")

    def test_committed_reserve_ack_lost_retains_hold_without_reissuing_ticket(self):
        self.reserve()  # caller deliberately discards the private ticket
        self.g.close()
        p = self.p.recover_ports(); recovered = self.open(p)
        self.assertEqual(recovered.snapshot()["reservedTokens"], 60)
        self.denied(lambda:self.reserve(recovered), "append_attempt_replayed")
        self.denied(lambda:self.reserve(recovered, attempt=2), "append_exhausted")

    def test_intent_crash_projection_is_unknown_and_never_refunded(self):
        t = self.reserve(); self.g.dispatch(t)
        p = self.p.recover_ports(crash=True); recovered = self.open(p)
        self.assertTrue(recovered.snapshot()["usageUnknown"])
        self.assertEqual(recovered.snapshot()["reservedTokens"], 60)
        self.denied(lambda:self.reserve(recovered, attempt=2), "append_usage_unknown")
        self.denied(lambda:recovered.cancel(t), "append_ticket_denied")

    def test_flush_before_durability_never_issues_ticket(self):
        self.p.fault = "flush_before"; self.denied(self.reserve)
        self.assertEqual(self.g.snapshot()["sequence"], 1)
        self.assertTrue(self.g.snapshot()["usageUnknown"])
        p = self.p.recover_ports(crash=True); recovered = self.open(p)
        self.assertEqual(recovered.snapshot()["reservedTokens"], 0)  # failed before durable commit; no grant ever returned

    def test_durable_suffix_without_progress_is_not_salvaged_or_truncated(self):
        self.p.fault = "advance_before"; self.denied(self.reserve)
        raw = self.p.b["data"]; p = self.p.recover_ports(crash=True)
        self.denied(p.open, "append_open_unproven")
        self.assertEqual(p.b["data"], raw); p.close()

    def test_progress_updated_but_response_lost_recovers_reserved_hold(self):
        self.p.fault = "advance_after"; self.denied(self.reserve)
        p = self.p.recover_ports(crash=True); recovered = self.open(p)
        self.assertEqual(recovered.snapshot()["reservedTokens"], 60)
        self.denied(lambda:self.reserve(recovered), "append_attempt_replayed")

    def test_post_commit_delay_does_not_renew_original_expiry(self):
        self.p.hook = lambda stage:setattr(self.p, "now", 1300) if stage == "advance" else None
        self.denied(lambda:self.reserve(expires_at_ms=1200), "append_expired_after_commit")
        self.assertEqual(self.g.snapshot()["reservedTokens"], 60)
        self.denied(lambda:self.reserve(attempt=2))

    def test_expired_dispatch_never_writes_intent(self):
        t = self.reserve(expires_at_ms=1200); self.p.now = 1200; count = self.p.writes
        self.denied(lambda:self.g.dispatch(t)); self.assertEqual(self.p.writes, count)

    def test_source_owner_change_is_sticky_and_never_falls_back(self):
        old = self.p.b["identity"]["owner"]; self.p.b["identity"]["owner"] = object()
        self.denied(self.reserve)
        self.p.b["identity"]["owner"] = old
        self.denied(self.reserve); self.assertEqual(self.p.writes, 1)

    def test_policy_day_or_limit_change_cannot_clear_existing_hold(self):
        self.reserve(); self.p.b["binding"]["usageDay"] = "2026-10-30"
        self.denied(lambda:self.reserve(attempt=2)); self.assertEqual(self.g.snapshot()["reservedTokens"], 60)

    def test_clock_rollback_is_sticky(self):
        self.p.now = 999; self.denied(self.reserve)
        self.p.now = 1000; self.denied(self.reserve)

    def test_source_loss_during_flush_never_returns_permit(self):
        self.p.hook = lambda _:self.p.b["identity"].update(boot=object())
        self.denied(self.reserve)
        self.assertEqual(self.g.snapshot()["reservedTokens"], 60)
        self.assertEqual(self.g.snapshot()["sequence"], 1)

    def test_reentry_during_append_is_denied_without_deadlock(self):
        original = self.p._append if hasattr(self.p, "_append") else self.g._append
        def reentrant(offset, frame):
            self.g.snapshot()
            return original(offset, frame)
        self.g._append = reentrant
        self.denied(self.reserve)

    def test_wrong_thread_cannot_write_or_close(self):
        errors = []
        def run():
            for f in (self.reserve, self.g.close):
                try:
                    f()
                except AppendLedgerError as e:
                    errors.append(str(e))
        t = threading.Thread(target=run); t.start(); t.join(timeout=2)
        self.assertFalse(t.is_alive()); self.assertEqual(errors, ["append_thread_denied"]*2)
        self.assertEqual(self.p.writes, 1)

    def test_byte_record_and_attempt_limits_do_not_auto_compact(self):
        for constant, value in (("MAX_BYTES", len(self.p.b["data"])+10), ("MAX_RECORDS", 1), ("MAX_ATTEMPTS", 0)):
            count = self.p.writes
            with patch("core.local_agent_append_ledger."+constant, value):
                self.denied(self.reserve, "append_capacity")
            self.assertEqual(self.p.writes, count)

    def test_nonempty_create_and_empty_recover_never_reset_storage(self):
        p = Ports(self.p.b)
        self.denied(p.open); p.close()
        empty = Ports(); empty.mode = "recover"
        self.denied(empty.open); self.assertEqual(empty.writes, 0); empty.close()

    def test_restore_old_valid_log_with_new_progress_is_rejected(self):
        old = self.p.b["data"]; self.reserve(); self.p.b["data"] = old
        p = self.p.recover_ports(); self.denied(p.open); self.assertEqual(p.writes, 0); p.close()

    def test_restore_both_synthetic_log_and_progress_is_an_out_of_scope_counterexample(self):
        old_data, old_seq, old_digest = self.p.b["data"], self.p.b["sequence"], self.p.b["digest"]
        self.reserve()
        self.p.b.update(data=old_data, durable=old_data, sequence=old_seq, digest=old_digest)
        p = self.p.recover_ports(); recovered = self.open(p); self.reserve(recovered, attempt=2)
        self.assertEqual(recovered.snapshot()["reservedTokens"], 60)
        self.assertFalse(recovered.snapshot()["globalHardLimitGuaranteed"])  # prior 60 is lost when ALL trusted state rolls back

    def test_corrupt_truncated_oversize_or_unanchored_tail_never_trimmed(self):
        original = self.p.b["data"]
        samples = (original[:-1], original+b"x", original[:5], b"\xff\xff\xff\xff", original[:-32]+b"x"*32)
        for raw in samples:
            p = self.p.recover_ports(); p.b["data"] = raw
            self.denied(p.open); self.assertEqual(p.b["data"], raw); p.close()
        self.p.b["data"] = original

    def test_semantically_invalid_but_rehashed_record_is_rejected(self):
        raw = self.p.b["data"]
        size = struct.unpack(">I", raw[:4])[0]; event = json.loads(raw[4:4+size])
        for change in (dict(seq=True), dict(v=1.0), dict(prev="1"*64), dict(op="shell"), dict(body=self.p.b["binding"] | {"epoch": True})):
            p = self.p.recover_ports(); altered = _frame(event | change)
            p.b.update(data=altered, sequence=1, digest=altered[-32:].hex())
            self.denied(p.open); p.close()
        self.p.b.update(data=raw, sequence=1, digest=raw[-32:].hex())

    def test_duplicate_json_keys_and_noncanonical_encoding_rejected(self):
        raw = self.p.b["data"]; size = struct.unpack(">I", raw[:4])[0]; payload = raw[4:4+size]
        for altered in (payload.replace(b'"v":1', b'"v":1,"v":1'), b" "+payload):
            p = self.p.recover_ports()
            frame = struct.pack(">I", len(altered))+altered+hashlib.sha256(altered).digest()
            p.b.update(data=frame, digest=frame[-32:].hex())
            self.denied(p.open); p.close()
        self.p.b.update(data=raw, digest=raw[-32:].hex())

    def test_recovery_epoch_day_or_domain_mismatch_is_denied(self):
        raw = self.p.b["data"]
        for change in (dict(epoch=2), dict(usageDay="2026-10-30"), dict(domainId="c"*48)):
            p = self.p.recover_ports()
            p.b["binding"].update(change)
            self.denied(p.open); p.close()
        self.assertEqual(self.p.b["data"], raw)

    def test_recovery_does_not_renew_monotonic_clock_across_boot(self):
        self.p.now = 1100; self.reserve()
        p = self.p.recover_ports(); p.now = 1000
        self.denied(p.open); p.close()

    def test_close_after_intent_preserves_unknown_and_is_idempotent(self):
        t = self.reserve(); self.g.dispatch(t)
        self.assertTrue(self.g.close()); self.assertTrue(self.g.close())
        self.assertEqual(self.p.closes, 1); self.assertTrue(self.g.snapshot()["usageUnknown"])
        self.assertEqual(self.g.snapshot()["reservedTokens"], 60)
        self.denied(lambda:self.g.cancel(t))

    def test_failed_open_keeps_original_port_with_caller_for_exactly_once_cleanup(self):
        p = Ports(); p.fault = "flush_before"
        self.denied(p.open); self.assertEqual(p.closes, 0)
        p.close(); self.assertEqual(p.closes, 1)

    def test_closed_source_must_confirm_cleanup(self):
        self.g._closed_source = lambda:False
        self.assertFalse(self.g.close()); self.assertFalse(self.g.close())
        self.assertEqual(self.p.closes, 1); self.assertTrue(self.g.snapshot()["cleanupPending"])

    def test_atomic_compare_append_port_arbitrates_two_actual_threads(self):
        self.g.close()
        ports = [self.p.recover_ports(), self.p.recover_ports()]
        barrier = threading.Barrier(2); results = []
        def run(p, attempt):
            g = p.open(); p.barrier = barrier
            try:
                self.reserve(g, attempt=attempt)
                results.append("granted")
            except AppendLedgerError:
                results.append("denied")
            finally:
                g.close()
        workers = [threading.Thread(target=run, args=(p, i+1)) for i,p in enumerate(ports)]
        for t in workers:
            t.start()
        for t in workers:
            t.join(timeout=5)
        self.assertTrue(all(not t.is_alive() for t in workers))
        self.assertEqual(sorted(results), ["denied", "granted"])

    def test_prewrite_source_change_cannot_revive_after_restore(self):
        old_boot = self.p.b["identity"]["boot"]; reads = []
        def changed_read():
            reads.append(True)
            if len(reads) == 3:
                self.p.b["identity"]["boot"] = object()
            return self.p.b["data"]
        self.g._read = changed_read
        self.denied(self.reserve)
        self.p.b["identity"]["boot"] = old_boot; self.g._read = self.p.read
        self.denied(self.reserve)

    def test_final_read_cannot_hide_progress_rollback_and_issue_ticket(self):
        old_seq, old_digest = self.p.b["sequence"], self.p.b["digest"]
        reads = []
        def changed_read():
            reads.append(True)
            if len(reads) == 8:
                self.p.b.update(sequence=old_seq, digest=old_digest)
            return self.p.b["data"]
        self.g._read = changed_read
        self.denied(self.reserve)
        self.assertEqual(self.g.snapshot()["reservedTokens"], 60)
        self.assertTrue(self.g.snapshot()["usageUnknown"])


def fault_test(fault):
    def run(self):
        self.p.fault = fault
        if fault.startswith("close_"):
            self.reserve()
            self.assertFalse(self.g.close()); self.assertFalse(self.g.close())
            self.assertEqual(self.p.closes, 1); self.assertTrue(self.g.snapshot()["cleanupPending"])
        else:
            self.denied(self.reserve)
            self.assertTrue(self.g.snapshot()["usageUnknown"])
            self.assertEqual(self.g.snapshot()["reservedTokens"], 60)
            writes = self.p.writes; self.p.fault = None
            self.denied(self.reserve); self.assertEqual(self.p.writes, writes)
    return run


for _fault in ("short", "append_before", "append_after", "append_bool", "flush_before", "flush_after", "flush_return",
               "advance_before", "advance_after", "advance_return", "close_before", "close_after", "close_return"):
    setattr(LedgerTests, "test_fault_"+_fault, fault_test(_fault))


class OwnedFileTests(unittest.TestCase):
    def test_actual_owned_file_flush_close_and_recovery_unknown(self):
        owned = Path(tempfile.mkdtemp(prefix="d2-append-owned-", dir=ROOT/".runtime-cache"))
        p = FilePorts(owned/"ledger.bin")
        g = p.open()
        try:
            t = g.reserve(parent_id="a"*48, attempt_id="b"*48, participant="desktop_chat", input_bound=20,
                          output_cap=40, expires_at_ms=31000)
            g.dispatch(t)
        finally:
            self.assertTrue(g.close()); self.assertTrue(p.f.closed)
        again = FilePorts(p.path, p.b, recover=True)
        recovered = again.open()
        try:
            state = recovered.snapshot()
            self.assertTrue(state["usageUnknown"]); self.assertEqual(state["reservedTokens"], 60)
            with self.assertRaises(AppendLedgerError):
                recovered.dispatch(t)
            (owned/"result.json").write_text(json.dumps(dict(scope="owned_ordinary_file_only", fsyncCalls=p.flushes,
                originalClosed=p.f.closed, result=state, externalProgressSource="in-memory synthetic, not durable authority"), indent=2), encoding="utf-8")
        finally:
            self.assertTrue(recovered.close()); self.assertTrue(again.f.closed)

    def test_actual_partial_tail_is_preserved_and_recovery_refused(self):
        owned = Path(tempfile.mkdtemp(prefix="d2-append-owned-", dir=ROOT/".runtime-cache"))
        p = FilePorts(owned/"ledger.bin"); g = p.open(); self.assertTrue(g.close())
        with p.path.open("ab") as own_file:
            own_file.write(b"\x00\x00"); own_file.flush(); os.fsync(own_file.fileno())
        original = p.path.read_bytes()
        again = FilePorts(p.path, p.b, recover=True)
        try:
            with self.assertRaises(AppendLedgerError):
                again.open()
            self.assertEqual(p.path.read_bytes(), original)
        finally:
            again.close()
