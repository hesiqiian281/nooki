"""D3 host-only v2 settlement, owned files and original-service fake sender tests."""
import asyncio
import copy
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

from core import local_agent_request_meter as metering
from core import local_agent_runtime_contract as wire
from core.computer_run_budget import ComputerRunBudget
from core.local_agent_append_ledger import AppendLedgerError, open_append_ledger
from core.local_agent_budget_service import create_service
from test_local_agent_append_ledger import Ports, FilePorts
from test_local_agent_request_meter import FIXTURE, actual_owned_prompt_tokens

ROOT = Path(__file__).resolve().parent.parent
HASH, RID = "a"*64, "b"*64


def open_v2(ports):
    return open_append_ledger(enabled=True, settlement_enabled=True, **ports.args())


def reserve(ledger, attempt="b", *, request_hash=HASH, input_bound=20, output_cap=40):
    return ledger.reserve(parent_id="a"*48, attempt_id=attempt*48, participant="local_candidate",
        input_bound=input_bound, output_cap=output_cap, expires_at_ms=31000, request_hash=request_hash)


def settle(ledger, ticket, **change):
    return ledger.settle(ticket, **(dict(request_hash=HASH, usage_day="2026-10-29", receipt_id=RID,
        prompt_tokens=10, completion_tokens=5, total_tokens=15) | change))


class SettlementLedgerTests(unittest.TestCase):
    def setUp(self):
        self.ports = Ports(); self.ledger = open_v2(self.ports)

    def tearDown(self):
        self.ledger.close()

    def dispatched(self):
        ticket = reserve(self.ledger); self.ledger.dispatch(ticket); return ticket

    def test_v2_explicit_and_v1_not_silently_upgraded(self):
        self.assertEqual(self.ledger.snapshot()["formatVersion"], 2)
        old = Ports(); legacy = old.open()
        with self.assertRaises(AppendLedgerError): open_v2(old.recover_ports())
        with self.assertRaises(AppendLedgerError): settle(legacy, object())
        legacy.close()
        with self.assertRaises(AppendLedgerError): self.ports.recover_ports().open()
        with self.assertRaises(AppendLedgerError):
            open_append_ledger(enabled=True, settlement_enabled=1, **Ports().args())

    def test_actual_charge_releases_only_difference_and_counts_toward_next_reserve(self):
        ticket = self.dispatched(); self.assertEqual(self.ledger.snapshot()["reservedTokens"], 60)
        self.assertEqual(settle(self.ledger, ticket), dict(code="settled", chargedTokens=15))
        snap = self.ledger.snapshot()
        self.assertEqual((snap["committedTokens"], snap["reservedTokens"], snap["settledAttempts"]), (15, 0, 1))
        reserve(self.ledger, "c", input_bound=20, output_cap=40)
        with self.assertRaisesRegex(AppendLedgerError, "exhausted"):
            reserve(self.ledger, "d", input_bound=1, output_cap=25)

    def test_identical_duplicate_is_idempotent_conflict_is_denied(self):
        ticket = self.dispatched(); settle(self.ledger, ticket); writes = self.ports.writes
        self.assertEqual(settle(self.ledger, ticket)["code"], "already_settled")
        with self.assertRaises(AppendLedgerError): settle(self.ledger, ticket, total_tokens=16, completion_tokens=6)
        with self.assertRaises(AppendLedgerError): settle(self.ledger, ticket, receipt_id="c"*64)
        self.assertEqual(self.ports.writes, writes)
        self.assertEqual(self.ledger.snapshot()["committedTokens"], 15)

    def test_original_ticket_request_hash_day_and_types_required(self):
        ticket = self.dispatched()
        for change in (dict(request_hash="c"*64), dict(usage_day="2026-10-30"), dict(receipt_id=True),
                       dict(prompt_tokens=True), dict(completion_tokens=True), dict(total_tokens=True),
                       dict(prompt_tokens=21, total_tokens=26), dict(completion_tokens=41, total_tokens=51),
                       dict(total_tokens=16), dict(total_tokens=-1)):
            with self.assertRaises(AppendLedgerError): settle(self.ledger, ticket, **change)
        with self.assertRaises(AppendLedgerError): settle(self.ledger, object())
        self.assertEqual((self.ports.writes, self.ledger.snapshot()["reservedTokens"]), (3, 60))

    def test_reserved_cancelled_unknown_expired_are_not_settleable(self):
        for state in ("reserved", "cancelled", "unknown", "expired"):
            p = Ports(); g = open_v2(p); t = reserve(g)
            if state in {"unknown", "expired"}: g.dispatch(t)
            if state in {"cancelled", "unknown"}: g.cancel(t)
            if state == "expired": p.now = 31000
            with self.assertRaises(AppendLedgerError): settle(g, t)
            g.close()

    def test_unknown_is_persistent_idempotent_and_blocks_new_admission(self):
        ticket = self.dispatched(); self.assertEqual(self.ledger.cancel(ticket), dict(code="unknown"))
        writes = self.ports.writes
        self.assertEqual(self.ledger.cancel(ticket), dict(code="unknown")); self.assertEqual(self.ports.writes, writes)
        recovered = open_v2(self.ports.recover_ports())
        self.assertEqual(recovered.snapshot()["reservedTokens"], 60)
        self.assertTrue(recovered.snapshot()["usageUnknown"])
        with self.assertRaises(AppendLedgerError): reserve(recovered, "c")
        recovered.close()

    def test_same_receipt_cannot_be_reused_for_another_attempt(self):
        ticket = self.dispatched(); settle(self.ledger, ticket)
        other = reserve(self.ledger, "c"); self.ledger.dispatch(other)
        with self.assertRaises(AppendLedgerError): settle(self.ledger, other)
        self.assertEqual((self.ledger.snapshot()["committedTokens"], self.ledger.snapshot()["reservedTokens"]), (15, 60))

    def test_cross_parent_ticket_and_day_change_never_charge_new_domain(self):
        ticket = self.dispatched(); other = open_v2(Ports())
        with self.assertRaises(AppendLedgerError): settle(other, ticket)
        self.ports.b["binding"]["usageDay"] = "2026-10-30"
        with self.assertRaises(AppendLedgerError): settle(self.ledger, ticket)
        self.assertEqual(other.snapshot()["committedTokens"], 0); other.close()

    def test_recovery_reads_known_charge_but_never_reissues_ticket(self):
        ticket = self.dispatched(); settle(self.ledger, ticket)
        recovered = open_v2(self.ports.recover_ports())
        self.assertEqual((recovered.snapshot()["committedTokens"], recovered.snapshot()["reservedTokens"]), (15, 0))
        with self.assertRaises(AppendLedgerError): settle(recovered, ticket)
        with self.assertRaises(AppendLedgerError): reserve(recovered)
        recovered.close()

    def test_close_does_not_turn_settled_charge_back_into_unknown_hold(self):
        ticket = self.dispatched(); settle(self.ledger, ticket)
        self.assertTrue(self.ledger.close())
        self.assertFalse(self.ledger.snapshot()["usageUnknown"])
        self.assertEqual(self.ledger.snapshot()["committedTokens"], 15)

    def test_settle_ack_lost_after_progress_recovers_once_without_full_refund(self):
        ticket = self.dispatched(); self.ports.fault = "advance_after"
        with self.assertRaises(AppendLedgerError): settle(self.ledger, ticket)
        self.assertEqual(self.ledger.snapshot()["reservedTokens"], 60)
        self.ports.fault = None
        recovered = open_v2(self.ports.recover_ports())
        self.assertEqual((recovered.snapshot()["committedTokens"], recovered.snapshot()["reservedTokens"]), (15, 0))
        with self.assertRaises(AppendLedgerError): settle(recovered, ticket)
        recovered.close()

    def test_ack_after_deadline_freezes_old_instance_without_losing_known_charge(self):
        ticket = self.dispatched()
        self.ports.hook = lambda event:setattr(self.ports, "now", 31000)
        with self.assertRaisesRegex(AppendLedgerError, "ack_late"): settle(self.ledger, ticket)
        self.assertEqual(self.ledger.snapshot()["committedTokens"], 15)
        with self.assertRaises(AppendLedgerError): reserve(self.ledger, "c")
        self.ports.hook = None
        recovered = open_v2(self.ports.recover_ports())
        self.assertEqual(recovered.snapshot()["committedTokens"], 15); recovered.close()

    def test_two_parent_holds_compete_and_only_confirmed_difference_is_reusable(self):
        ticket = self.dispatched()
        args = dict(parent_id="c"*48, attempt_id="c"*48, participant="desktop_chat", input_bound=20,
            output_cap=40, expires_at_ms=31000, request_hash="c"*64)
        with self.assertRaises(AppendLedgerError): self.ledger.reserve(**args)
        settle(self.ledger, ticket); other = self.ledger.reserve(**args)
        self.assertEqual(self.ledger.snapshot()["committedTokens"]+self.ledger.snapshot()["reservedTokens"], 75)
        with self.assertRaises(AppendLedgerError): self.ledger.settle(other, request_hash=HASH,
            usage_day="2026-10-29", receipt_id="c"*64, prompt_tokens=10, completion_tokens=5, total_tokens=15)


def settlement_fault(fault):
    def test(self):
        ticket = self.dispatched(); self.ports.fault = fault
        with self.assertRaises(AppendLedgerError): settle(self.ledger, ticket)
        self.assertEqual(self.ledger.snapshot()["reservedTokens"], 60)
        writes = self.ports.writes; self.ports.fault = None
        with self.assertRaises(AppendLedgerError): settle(self.ledger, ticket)
        self.assertEqual(self.ports.writes, writes)
        with self.assertRaises(AppendLedgerError): open_v2(self.ports.recover_ports())
    return test


for _fault in ("short", "write_after", "flush_before", "flush_after", "advance_before"):
    # Ports calls its write-after failure append_after (the others are direct).
    setattr(SettlementLedgerTests, "test_fault_"+_fault,
            settlement_fault("append_after" if _fault == "write_after" else _fault))


class OwnedSettlementFilesTests(unittest.TestCase):
    def test_actual_fsync_file_recovery_preserves_charge_and_rejects_v1(self):
        owned = Path(tempfile.mkdtemp(prefix="d3-settlement-owned-", dir=ROOT/".runtime-cache"))
        path = owned/"ledger.bin"; ports = FilePorts(path); ledger = open_v2(ports)
        self.addCleanup(ledger.close)
        ticket = reserve(ledger); ledger.dispatch(ticket); settle(ledger, ticket); ledger.close()
        reopened = FilePorts(path, ports.b, recover=True); recovered = open_v2(reopened)
        snap = recovered.snapshot(); self.assertEqual((snap["committedTokens"], snap["reservedTokens"]), (15, 0))
        recovered.close()
        before = path.read_bytes()
        old = FilePorts(path, ports.b, recover=True)
        try:
            with self.assertRaises(AppendLedgerError): old.open()
        finally: old.close()
        self.assertEqual(path.read_bytes(), before)
        (owned/"evidence.json").write_text(json.dumps(dict(scope="owned_regular_file_fsync_not_secure_opener",
            committedTokens=15, reservedTokens=0, allFilesClosed=True, productionReady=False)), encoding="utf-8")
        print(json.dumps(dict(ownedDirectory=str(owned), bytes=len(before))), flush=True)

    def test_actual_partial_settlement_tail_is_retained_and_recovery_rejected(self):
        owned = Path(tempfile.mkdtemp(prefix="d3-settlement-owned-", dir=ROOT/".runtime-cache"))
        path = owned/"partial.bin"; ports = FilePorts(path); ledger = open_v2(ports)
        self.addCleanup(ledger.close)
        ticket = reserve(ledger); ledger.dispatch(ticket)
        original = ports.append
        # Ledger owns the original bound callback; replace that exact owned test port.
        with patch.object(ledger, "_append", side_effect=lambda offset, data:original(offset, data[:7])):
            with self.assertRaises(AppendLedgerError): settle(ledger, ticket)
        self.assertEqual(ledger.snapshot()["reservedTokens"], 60); ledger.close()
        before = path.read_bytes(); reopened = FilePorts(path, ports.b, recover=True)
        try:
            with self.assertRaises(AppendLedgerError): open_v2(reopened)
        finally: reopened.close()
        self.assertEqual(path.read_bytes(), before)
        (owned/"evidence.json").write_text(json.dumps(dict(scope="owned_regular_file_partial_write_fault",
            reservedTokens=60, recoveryRejected=True, tailRetained=True, allFilesClosed=True, productionReady=False)), encoding="utf-8")
        print(json.dumps(dict(ownedDirectory=str(owned), bytes=len(before))), flush=True)


class D3Harness:
    def __init__(self, *, limit=50000):
        self.budget = ComputerRunBudget(1, max_output_tokens=64)
        self.binding = dict(runId="a"*48, bootRef="b"*48, generation=1)
        self.ports = Ports(); self.ports.b["binding"]["configuredLimit"] = limit
        self.ledger = open_v2(self.ports)
        self.mono, self.wall, self.seq = 1., 1000., 0
        self.config = copy.deepcopy(FIXTURE["configuration"]); self.config.update(model=metering.MODEL, dailyLimit=None)
        self.lock, self.calls, self.hook, self.response_hook = threading.Lock(), 0, None, None
        self.usage_change = {}
        self.meter = metering.create_request_meter(enabled=True, profile=metering.PROFILE, budget=self.budget,
            binding=self.binding, ledger=self.ledger, clock_ms=lambda:int(self.mono*1000), settlement_enabled=True)
        self.service = create_service(enabled=True, budget=self.budget, binding=self.binding,
            configuration=lambda:self.config, model_call=self.model, shared_lock=self.lock,
            expires_at_ms=1030000, remaining_ms=30000, clock=lambda:self.mono, wall=lambda:self.wall, request_meter=self.meter)

    async def model(self, body):
        self.calls += 1
        if self.hook: await self.hook(body)
        count = actual_owned_prompt_tokens(body)
        return dict(usage=dict(prompt_tokens=count, completion_tokens=1, total_tokens=count+1) | self.usage_change)

    def payload(self, number=1):
        recipient = wire.configuration(self.config); phase = "initial" if number == 1 else "result"
        return dict(callId=str(number)*48, phase=phase, messageVersion=wire.MESSAGE, recipient=recipient,
            body=wire.message(recipient, 64, phase), expiresAtMs=1030000, remainingMs=30000)

    async def rpc(self, op, payload=None):
        self.seq += 1
        return json.loads(await self.service.handle(wire.canonical(dict(portVersion=wire.VERSION, **self.binding,
            sequence=self.seq, operation=op, payload=payload or {}))))

    async def settled(self, number=1):
        for _ in range(100):
            row = (await self.rpc("state", dict(callId=str(number)*48)))["payload"]
            if row["stage"] == "settled": return row
            await asyncio.sleep(.002)
        raise AssertionError("owned fake sender did not settle")


class D3ServiceTests(unittest.IsolatedAsyncioTestCase):
    async def test_two_original_requests_charge_once_release_difference(self):
        h = D3Harness(); expected = 0
        for number in (1, 2):
            payload = h.payload(number); expected += actual_owned_prompt_tokens(payload["body"])+1
            self.assertEqual((await h.rpc("execute", payload))["code"], "accepted")
            self.assertEqual((await h.settled(number))["code"], "model_settled")
            self.assertEqual(h.ledger.snapshot()["committedTokens"], expected)
            self.assertEqual(h.ledger.snapshot()["reservedTokens"], 0)
        self.assertEqual((h.calls, h.budget.requests, h.budget.snapshot()["usageReceiptsReceived"]), (2, 2, 2))
        self.assertEqual(h.meter.snapshot()["chargedTokens"], expected)
        self.assertTrue(await h.service.shutdown()); self.assertFalse(h.lock.locked())

    async def test_duplicate_wire_execute_or_finish_never_sends_or_charges_twice(self):
        h = D3Harness(); await h.rpc("execute", h.payload()); await h.settled()
        before = h.ledger.snapshot(); writes = h.ports.writes
        self.assertEqual((await h.rpc("execute", h.payload()))["code"], "denied")
        claim = next(iter(h.meter._rows)); h.meter.finish(claim, completed=True)
        self.assertEqual((h.calls, h.ports.writes, h.ledger.snapshot()["committedTokens"]), (1, writes, before["committedTokens"]))
        self.assertTrue(await h.service.shutdown())

    async def test_private_send_claim_is_consumed_once(self):
        h = D3Harness(); await h.rpc("execute", h.payload()); await h.settled()
        claim = next(iter(h.meter._rows))
        with self.assertRaises(metering.RequestMeterError): h.meter.take_send(claim, 1, h.payload()["body"])
        self.assertEqual(h.calls, 1); self.assertTrue(await h.service.shutdown())

    async def test_missing_or_invalid_usage_preserves_entire_hold(self):
        for change in (dict(total_tokens=None), dict(prompt_tokens=True), dict(total_tokens=999999)):
            h = D3Harness(); h.usage_change = change
            await h.rpc("execute", h.payload()); await h.settled()
            self.assertEqual(h.ledger.snapshot()["committedTokens"], 0)
            self.assertGreater(h.ledger.snapshot()["reservedTokens"], 64)
            self.assertTrue(h.ledger.snapshot()["usageUnknown"])
            self.assertEqual(h.calls, 1); self.assertTrue(await h.service.shutdown())

    async def test_ack_lost_after_owned_sender_never_retries_or_refunds(self):
        h = D3Harness()
        async def lost(body): raise OSError("OWNED ACK lost after fake sender")
        h.hook = lost
        await h.rpc("execute", h.payload()); await h.settled()
        await h.rpc("execute", h.payload(2))
        self.assertEqual((h.calls, h.budget.requests, h.ledger.snapshot()["committedTokens"]), (1, 1, 0))
        self.assertTrue(h.ledger.snapshot()["usageUnknown"])
        self.assertTrue(await h.service.shutdown())

    async def test_cancelled_late_response_records_old_slot_without_refund(self):
        h = D3Harness(); entered, release = asyncio.Event(), asyncio.Event()
        async def stubborn(body):
            entered.set()
            try: await release.wait()
            except asyncio.CancelledError: await release.wait()
        h.hook = stubborn
        await h.rpc("execute", h.payload()); await entered.wait(); await h.rpc("cancel")
        self.assertFalse(await h.service.shutdown()); self.assertTrue(h.lock.locked())
        release.set(); await h.settled()
        self.assertEqual(h.budget.snapshot()["usageReceiptsReceived"], 1)
        self.assertEqual(h.ledger.snapshot()["committedTokens"], 0)
        self.assertTrue(h.ledger.snapshot()["usageUnknown"])
        self.assertTrue(await h.service.shutdown()); self.assertFalse(h.lock.locked())

    async def test_expired_receipt_cannot_release_hold_or_gain_second_request(self):
        h = D3Harness()
        async def late(body): h.mono, h.wall, h.ports.now = 31., 1030., 31000
        h.hook = late
        await h.rpc("execute", h.payload()); await h.settled()
        self.assertEqual(h.calls, 1); self.assertEqual(h.budget.snapshot()["usageReceiptsReceived"], 1)
        self.assertEqual(h.ledger.snapshot()["committedTokens"], 0)
        self.assertTrue(h.ledger.snapshot()["usageUnknown"])
        self.assertTrue(await h.service.shutdown())

    async def test_settlement_write_failure_is_pending_not_model_success(self):
        h = D3Harness()
        async def arm(body): h.ports.fault = "flush_after"
        h.hook = arm
        await h.rpc("execute", h.payload()); row = await h.settled()
        self.assertEqual(row["code"], "meter_unavailable")
        self.assertTrue(h.service.snapshot()["cleanupFailed"])
        self.assertFalse(await h.service.shutdown()); self.assertTrue(h.lock.locked())
        self.assertEqual(h.calls, 1); self.assertGreater(h.ledger.snapshot()["reservedTokens"], 64)
        h.lock.release()  # own fixture disposal; never changes original failure flags

    async def test_different_parent_receipt_cannot_replace_original_budget_record(self):
        h = D3Harness(); original = h.meter.observe_usage
        def observe_then_replace(claim, response):
            original(claim, response)
            h.budget._receipts[1] = dict(h.budget._receipts[1])
        with patch.object(h.meter, "observe_usage", side_effect=observe_then_replace):
            await h.rpc("execute", h.payload()); await h.settled()
        self.assertEqual(h.ledger.snapshot()["committedTokens"], 0)
        self.assertGreater(h.ledger.snapshot()["reservedTokens"], 64)
        self.assertFalse(await h.service.shutdown()); h.lock.release()

    async def test_success_boolean_without_host_receipt_cannot_authorize_settlement(self):
        h = D3Harness()
        with patch.object(h.meter, "observe_usage", return_value=None):
            await h.rpc("execute", h.payload()); row = await h.settled()
        self.assertEqual(row["code"], "meter_unavailable")
        self.assertEqual(h.ledger.snapshot()["committedTokens"], 0)
        self.assertGreater(h.ledger.snapshot()["reservedTokens"], 64)
        self.assertFalse(await h.service.shutdown()); h.lock.release()

    async def test_source_day_change_does_not_reassign_receipt_to_new_day(self):
        h = D3Harness()
        async def next_day(body): h.ports.b["binding"]["usageDay"] = "2026-10-30"
        h.hook = next_day
        await h.rpc("execute", h.payload()); await h.settled()
        self.assertEqual(h.budget.snapshot()["usageReceiptsReceived"], 1)
        self.assertEqual(h.meter.snapshot()["usageDay"], "2026-10-29")
        self.assertEqual(h.ledger.snapshot()["committedTokens"], 0)
        self.assertFalse(await h.service.shutdown()); h.lock.release()


if __name__ == "__main__":
    unittest.main()
