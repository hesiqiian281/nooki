"""D4 original registry/acceptance + D1 + v2, synthetic parents/sender only."""
import asyncio
import copy
import json
import secrets
import threading
import unittest
from unittest.mock import patch

from core import local_agent_request_meter as metering
from core import local_agent_runtime_contract as wire
from core import local_agent_budget_service as service
from core.computer_run_budget import ComputerRunBudget
from core.local_agent_append_ledger import open_append_ledger
from core.local_agent_daily_guard import create_daily_guard
from core.local_agent_parent_registry import create_registry
from test_local_agent_acceptance import Harness, FIXTURE
from test_local_agent_append_ledger import Ports
from test_local_agent_request_meter import actual_owned_prompt_tokens


class RegistryMeterHarness(Harness):
    def __init__(self):
        self.key, self.boot = b"q"*32, secrets.token_hex(24)
        self.mono, self.wall, self.calls, self.seq, self.used = 1., 1000., 0, 0, 0
        self.lock, self.hook, self.parents = threading.Lock(), None, []
        self.config = copy.deepcopy(FIXTURE["configuration"])
        self.config.update(model=metering.MODEL, dailyLimit=50000)
        self.ports = Ports()
        self.ports.b["binding"]["configuredLimit"] = 50000
        self.ledger = open_append_ledger(enabled=True, settlement_enabled=True, **self.ports.args())
        self.registry = create_registry(enabled=True, key=self.key, boot_ref=self.boot, shared_lock=self.lock,
            configuration=lambda:self.config, model_call=self.model, clock=lambda:self.mono, wall=lambda:self.wall)
        self.new_parent()

    def new_parent(self, register=True):
        def source():
            return dict(configuredDailyLimit=50000, usageDay="2026-10-29", observedDailyUsed=self.used,
                unknownUsage=False, sampleMonotonicMs=int(self.mono*1000), localMaxOutputTokens=64,
                policyRevision=self.config["policyRevision"], networkRevision=self.config["networkRevision"])
        self.daily = create_daily_guard(enabled=True, source=source, clock=lambda:self.mono*1000)
        self.ticket, remaining = self.daily.prepare()
        self.budget = ComputerRunBudget(1, max_output_tokens=64, reported_total_limit=remaining)
        self.daily.bind(self.ticket, self.budget)
        self.config["dailyLimit"] = remaining
        self.claim = dict(admissionVersion="local-agent-admission-v1", bootRef=self.boot,
            runId=secrets.token_hex(24), generation=len(self.parents)+1, nonce=secrets.token_hex(24),
            recipientRevision=wire.configuration(self.config)["revision"], policyRevision=self.config["policyRevision"],
            networkRevision=self.config["networkRevision"], expiresAtMs=1030000, remainingMs=30000, localSteps=1, modelSlots=2)
        self.binding = {k:self.claim[k] for k in ("runId", "bootRef", "generation")}
        self.meter = metering.create_request_meter(enabled=True, settlement_enabled=True, profile=metering.PROFILE,
            budget=self.budget, binding=self.binding, ledger=self.ledger, clock_ms=lambda:int(self.mono*1000))
        self.seq = 0
        if register:
            self.ref = self.register()
        self.parents.append((self.budget, self.meter, self.claim.copy()))

    def register(self, **change):
        args = dict(binding=self.binding, expires_at_ms=self.claim["expiresAtMs"], remaining_ms=self.claim["remainingMs"],
            daily_guard=self.daily, daily_ticket=self.ticket, request_meter=self.meter)
        return self.registry.register(self.budget, **(args | change))

    async def admit(self):
        return await self.registry.dispatch("admit", dict(parentRef=self.ref, proof=self.signed()))

    async def rpc(self, operation, payload=None):
        result = await self.registry.dispatch("rpc", dict(parentRef=self.ref, raw=self.frame(operation, payload)))
        return json.loads(result["raw"])

    async def model(self, body):
        self.calls += 1
        assert self.lock.locked()
        if self.hook:
            await self.hook()
        prompt = actual_owned_prompt_tokens(body); self.used += prompt+1
        return dict(usage=dict(prompt_tokens=prompt, completion_tokens=1, total_tokens=prompt+1))

    async def shutdown(self):
        try:
            await asyncio.wait_for(self.registry.close(), 2)
        finally:
            self.ledger.close()


class RegistryMeterTests(unittest.IsolatedAsyncioTestCase):
    async def make(self):
        h = RegistryMeterHarness(); self.addAsyncCleanup(h.shutdown); return h

    async def send(self, h, second=False):
        self.assertEqual((await h.rpc("execute", h.payload(second)))["code"], "accepted")
        result = await h.settled(second)
        self.assertEqual(result["budgetRequest"], 2 if second else 1)
        return result

    async def test_two_original_parents_share_v2_cost_and_lock_without_refill(self):
        h = await self.make(); first_ref = h.ref
        await h.admit(); await self.send(h); await self.send(h, True)
        a_budget, a_meter, _ = h.parents[0]
        first_charge = h.used
        self.assertEqual(h.ledger.snapshot()["committedTokens"], first_charge)
        self.assertEqual(h.ledger.snapshot()["reservedTokens"], 0)
        self.assertTrue(h.lock.locked())  # service settled != admission released
        await h.rpc("close"); self.assertFalse(h.lock.locked())
        h.new_parent(); self.assertIsNot(h.budget, a_budget)
        self.assertEqual(h.budget.reported_total_limit, 50000-first_charge)
        await h.admit()
        await h.registry.dispatch("revoke", dict(parentRef=first_ref))
        self.assertTrue(h.lock.locked()); self.assertEqual(h.meter.snapshot()["reason"], "")
        self.assertTrue(a_meter.snapshot()["reason"])
        await self.send(h); await self.send(h, True); await h.rpc("close")
        self.assertEqual((a_budget.requests, h.budget.requests, h.calls), (2, 2, 4))
        self.assertEqual(h.ledger.snapshot()["settledAttempts"], 4)
        self.assertEqual(h.ledger.snapshot()["committedTokens"], h.used)
        self.assertFalse(h.lock.locked()); self.assertFalse(h.ledger.snapshot()["closed"])

    async def test_second_parent_cannot_admit_while_original_lock_owned(self):
        h = await self.make(); await h.admit(); h.new_parent()
        with self.assertRaisesRegex(wire.PortError, "acceptance_busy"): await h.admit()
        with self.assertRaisesRegex(wire.PortError, "parent_already_used"): await h.admit()
        self.assertTrue(h.lock.locked()); self.assertEqual((h.calls, h.budget.requests), (0, 0))

    async def test_omitted_required_meter_cannot_fall_back_at_registration(self):
        h = await self.make(); h.new_parent(register=False)
        with self.assertRaisesRegex(wire.PortError, "parent_meter_denied"): h.register(request_meter=None)
        with self.assertRaisesRegex(wire.PortError, "parent_registration_denied"): h.register()
        self.assertEqual(h.calls, 0)

    async def test_omitted_required_meter_cannot_fall_back_at_direct_admission(self):
        h = await self.make()
        with self.assertRaisesRegex(wire.PortError, "parent_meter_denied"):
            await h.registry._receiver.admit(h.signed(), budget=h.budget,
                daily_parent=h.registry._rows[h.ref]["daily_parent"])
        self.assertFalse(h.lock.locked()); self.assertEqual(h.budget.requests, 0)

    async def test_foreign_parent_meter_and_json_copies_denied_before_lock(self):
        h = await self.make(); other = await self.make()
        for meter in (other.meter, dict(h.meter.snapshot()), object()):
            h.new_parent(register=False)
            with self.assertRaisesRegex(wire.PortError, "parent_meter_denied"): h.register(request_meter=meter)
        self.assertFalse(h.lock.locked()); self.assertEqual(h.calls, 0)

    async def test_wrong_generation_or_boot_meter_denied(self):
        h = await self.make()
        for change in (dict(generation=9), dict(bootRef="e"*48)):
            with self.assertRaises(metering.RequestMeterError):
                metering.validate_parent_meter(h.meter, h.budget, h.binding | change)
        self.assertEqual(h.ledger.snapshot()["reservedTokens"], 0)

    async def test_cancel_before_admit_tombstones_meter_without_closing_shared_ledger(self):
        h = await self.make(); old = h.ref
        await h.registry.dispatch("revoke", dict(parentRef=old))
        with self.assertRaisesRegex(wire.PortError, "parent_already_used"): await h.admit()
        self.assertEqual(h.meter.snapshot()["reason"], "meter_revoked")
        h.new_parent(); await h.admit(); await self.send(h)
        self.assertFalse(h.ledger.snapshot()["closed"]); self.assertEqual(h.calls, 1)

    async def test_closed_source_denied_before_admission_without_new_ledger(self):
        h = await self.make(); h.ledger.close()
        with self.assertRaisesRegex(wire.PortError, "parent_meter_denied"): await h.admit()
        self.assertFalse(h.lock.locked()); self.assertEqual(h.calls, 0)

    async def test_changed_source_denied_before_admission(self):
        h = await self.make(); h.ports.b["binding"]["revision"] = "changed"
        with self.assertRaisesRegex(wire.PortError, "parent_meter_denied"): await h.admit()
        self.assertFalse(h.lock.locked()); self.assertEqual(h.calls, 0)

    async def test_source_read_time_does_not_renew_admission_window(self):
        h = await self.make(); original = h.ledger._policy
        def slow():
            h.mono += 31
            return original()
        with patch.object(h.ledger, "_policy", slow):
            with self.assertRaisesRegex(wire.PortError, "expired"): await h.admit()
        self.assertFalse(h.lock.locked()); self.assertEqual(h.calls, 0)

    async def test_registration_source_time_cannot_renew_original_deadline(self):
        h = await self.make(); h.new_parent(register=False); original = h.ledger._policy
        def slow():
            h.mono += 31
            return original()
        with patch.object(h.ledger, "_policy", slow):
            with self.assertRaisesRegex(wire.PortError, "parent_registration_denied"): h.register()
        self.assertFalse(h.lock.locked()); self.assertEqual(h.calls, 0)

    async def test_source_callback_revocation_cannot_return_valid_parent(self):
        h = await self.make(); original = h.ledger._policy
        def revoke():
            h.meter.revoke()
            return original()
        with patch.object(h.ledger, "_policy", revoke):
            with self.assertRaisesRegex(wire.PortError, "parent_meter_denied"): await h.admit()
        self.assertFalse(h.lock.locked())

    async def test_constructor_source_time_cannot_publish_expired_admission(self):
        h = await self.make(); original = h.ledger._policy
        def slow():
            if h.budget in service._BOUND: h.mono += 31
            return original()
        with patch.object(h.ledger, "_policy", slow):
            with self.assertRaisesRegex(wire.PortError, "acceptance_unavailable"): await h.admit()
        self.assertFalse(h.lock.locked()); self.assertEqual(h.calls, 0)

    async def test_constructor_config_read_cannot_extend_original_parent_window(self):
        h = await self.make(); reads = 0
        def slow_config():
            nonlocal reads
            reads += 1
            if reads == 2: h.mono += 10  # original service constructor's read
            return h.config
        h.registry._receiver._configuration = slow_config
        await h.admit()
        row = h.registry._receiver._row
        self.assertEqual(row["service"]._deadline, row["deadline"])
        h.mono = 31.01
        self.assertNotEqual((await h.rpc("execute", h.payload()))["code"], "accepted")
        self.assertEqual(h.calls, 0); self.assertEqual(h.budget.requests, 0)

    async def test_changed_original_budget_limits_cannot_be_reattached(self):
        h = await self.make(); h.budget.max_output_tokens = 65
        with self.assertRaises(metering.RequestMeterError):
            metering.validate_parent_meter(h.meter, h.budget, h.binding)
        self.assertEqual(h.calls, 0)

    async def test_config_reload_after_admit_has_no_send_and_no_refund_of_known_charge(self):
        h = await self.make(); await h.admit(); await self.send(h)
        charge = h.ledger.snapshot()["committedTokens"]
        h.config["networkRevision"] = "changed"
        self.assertNotEqual((await h.rpc("execute", h.payload(True)))["code"], "accepted")
        self.assertEqual(h.calls, 1); self.assertEqual(h.ledger.snapshot()["committedTokens"], charge)

    async def test_meter_prepare_denial_closes_original_lock_without_worker(self):
        h = await self.make(); await h.admit()
        # Replay the first fixture failure deliberately, with bounded cleanup.
        h.meter._clock = lambda:1000000
        result = await h.rpc("execute", h.payload())
        self.assertEqual(result["code"], "meter_unavailable")
        self.assertEqual((h.calls, h.budget.requests), (0, 0))
        await asyncio.wait_for(h.registry.close(), 2)
        self.assertFalse(h.lock.locked()); self.assertFalse(h.registry.snapshot()["receiver"]["busy"])

    async def test_cancel_resistant_sender_keeps_lock_and_late_receipt_unknown(self):
        h = await self.make(); entered, release = asyncio.Event(), asyncio.Event()
        async def resist():
            entered.set()
            while not release.is_set():
                try: await release.wait()
                except asyncio.CancelledError: pass
        h.hook = resist; self.addCleanup(release.set)
        await h.admit(); await h.rpc("execute", h.payload()); await entered.wait()
        bound = h.ledger.snapshot()["reservedTokens"]
        self.assertGreater(bound, 64)
        result = await h.registry.dispatch("revoke", dict(parentRef=h.ref))
        self.assertTrue(result["cleanupPending"]); self.assertTrue(h.lock.locked())
        self.assertEqual(h.budget.snapshot()["modelCallsOutstanding"], 1)
        release.set(); await h.settled(); await h.rpc("close")
        self.assertFalse(h.lock.locked()); self.assertEqual(h.calls, 1)
        self.assertEqual(h.budget.snapshot()["modelCallsOutstanding"], 0)
        self.assertEqual(h.ledger.snapshot()["reservedTokens"], bound)
        self.assertTrue(h.ledger.snapshot()["usageUnknown"])
        self.assertEqual(h.ledger.snapshot()["committedTokens"], 0)

    async def test_old_boot_proof_or_foreign_ref_cannot_attach_to_new_registry(self):
        h = await self.make(); other = await self.make()
        with self.assertRaises(wire.PortError):
            await other.registry.dispatch("admit", dict(parentRef=h.ref, proof=h.signed()))
        with self.assertRaises(wire.PortError):
            await other.registry.dispatch("admit", dict(parentRef=other.ref, proof=h.signed()))
        self.assertEqual((h.calls, other.calls), (0, 0))
        self.assertFalse(other.lock.locked())

    async def test_closed_registry_does_not_close_ledger_or_accept_queued_old_work(self):
        h = await self.make(); await h.registry.close()
        self.assertFalse(h.ledger.snapshot()["closed"])
        self.assertEqual(h.meter.snapshot()["reason"], "meter_revoked")
        with self.assertRaisesRegex(wire.PortError, "channel_closed"): await h.admit()
        self.assertEqual(h.calls, 0); self.assertFalse(h.lock.locked())


if __name__ == "__main__":
    unittest.main()
