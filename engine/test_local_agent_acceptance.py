"""Offline admissions: synthetic boot key, actual budget class and original lock."""
import ast
import asyncio
import copy
import hashlib
import hmac
import json
from pathlib import Path
import secrets
import threading
import unittest

from core import local_agent_acceptance as admission
from core import local_agent_runtime_contract as wire
from core.computer_run_budget import ComputerRunBudget

FIXTURE = json.loads((Path(__file__).parent.parent / "scripts/fixtures/local-agent-session.fixture.json").read_text("utf-8"))
USAGE = {"prompt_tokens": 2, "completion_tokens": 1, "total_tokens": 3}


def app_factory(lock):
    source = (Path(__file__).parent / "plugins/desktop_app.py").read_text("utf-8")
    node = next(n for n in ast.parse(source).body if isinstance(n, ast.FunctionDef) and n.name == "_create_local_agent_acceptance")
    namespace = {"_SCREEN_ANALYSIS_LOCK": lock}
    exec(compile(ast.Module(body=[node], type_ignores=[]), "owned_actual_app_assembly", "exec"), namespace)
    return namespace["_create_local_agent_acceptance"]


class Harness:
    def __init__(self, budget=None, lock=None, actual_app=False):
        self.key = b"q" * 32  # fixed synthetic transport key, never an API credential
        self.boot = secrets.token_hex(24)
        self.lock = lock or threading.Lock()
        self.config = copy.deepcopy(FIXTURE["configuration"])
        self.budget = budget or ComputerRunBudget(1, max_output_tokens=64)
        self.config["dailyLimit"] = self.budget.reported_total_limit
        self.mono, self.wall = 1., 1000.
        self.calls, self.seq = 0, 0
        self.hook, self.usage, self.cap = None, USAGE, None
        ports = dict(key=self.key, boot_ref=self.boot, configuration=lambda: self.config, model_call=self.model,
                     clock=lambda: self.mono, wall=lambda: self.wall)
        self.receiver = (app_factory(self.lock)(enabled=True, **ports) if actual_app
                         else admission.create_acceptance(enabled=True, shared_lock=self.lock, **ports))
        self.claim = {"admissionVersion": admission.VERSION, "bootRef": self.boot, "runId": secrets.token_hex(24),
            "generation": 1, "nonce": secrets.token_hex(24), "recipientRevision": wire.configuration(self.config)["revision"],
            "policyRevision": self.config["policyRevision"], "networkRevision": self.config["networkRevision"],
            "expiresAtMs": 1030000, "remainingMs": 30000, "localSteps": 1, "modelSlots": 2}

    def signed(self, claim=None, key=None):
        p = claim or self.claim
        mac = hmac.new(key or self.key, (admission.VERSION + "\n" + wire.canonical(p)).encode(), hashlib.sha256).hexdigest()
        return wire.canonical({"payload": p, "mac": mac})

    async def admit(self):
        self.cap = await self.receiver.admit(self.signed(), budget=self.budget)
        return self.cap

    async def model(self, _body):
        self.calls += 1
        if self.lock.acquire(blocking=False):
            self.lock.release()
            raise AssertionError("original shared lock not held")
        if self.hook:
            await self.hook()
        return {"usage": self.usage}

    def payload(self, second=False):
        phase = "result" if second else "initial"
        recipient = wire.configuration(self.config)
        return {"callId": ("2" if second else "1") * 48, "phase": phase, "messageVersion": wire.MESSAGE,
            "recipient": recipient, "body": wire.message(recipient, 64, phase), "expiresAtMs": 1030000, "remainingMs": 30000}

    def frame(self, operation, payload=None):
        self.seq += 1
        return wire.canonical({"portVersion": wire.VERSION, **{k: self.claim[k] for k in ("bootRef", "runId", "generation")},
            "sequence": self.seq, "operation": operation, "payload": payload or {}})

    async def rpc(self, operation, payload=None):
        return json.loads(await self.receiver.handle(self.cap, self.frame(operation, payload)))

    async def settled(self, second=False):
        for _ in range(100):
            state = await self.rpc("state", {"callId": ("2" if second else "1") * 48})
            if state["payload"]["stage"] == "settled":
                return state["payload"]
            await asyncio.sleep(.002)
        raise AssertionError("owned sender did not settle")


class AcceptanceTests(unittest.IsolatedAsyncioTestCase):
    async def test_default_disabled_and_actual_app_factory_touch_no_ports(self):
        deny = lambda: self.fail("disabled config read")
        self.assertIsNone(admission.create_acceptance(configuration=deny))
        self.assertIsNone(app_factory(threading.Lock())(configuration=deny))

    async def test_actual_app_lock_held_from_admission_through_two_calls_and_close(self):
        h = Harness(actual_app=True)
        await h.admit()
        self.assertTrue(h.lock.locked())
        self.assertFalse(h.lock.acquire(blocking=False))
        self.assertEqual(h.budget.requests, 0)
        await h.rpc("execute", h.payload())
        self.assertEqual((await h.settled())["budgetRequest"], 1)
        self.assertTrue(h.lock.locked())
        await h.rpc("execute", h.payload(True))
        self.assertEqual((await h.settled(True))["budgetRequest"], 2)
        self.assertTrue(h.lock.locked())  # service completion alone cannot release admission owner
        self.assertEqual((await h.rpc("close"))["code"], "closed")
        self.assertFalse(h.lock.locked())
        self.assertFalse(h.receiver.snapshot()["busy"])
        self.assertEqual((await h.rpc("close"))["code"], "closed")
        self.assertEqual((h.calls, h.budget.requests), (2, 2))

    async def test_copied_json_wrong_key_boot_and_mutated_claim_zero_io(self):
        h = Harness()
        bad = json.loads(h.signed())
        bad["payload"]["remainingMs"] = 30001
        for raw in ('{}', h.signed(key=b"w" * 32), wire.canonical(bad),
                    h.signed(h.claim | {"bootRef": "f" * 48}), h.signed(h.claim | {"approved": True}),
                    h.signed(h.claim | {"localSteps": True})):
            with self.subTest(raw=raw[:24]), self.assertRaises(wire.PortError):
                await h.receiver.admit(raw, budget=h.budget)
        self.assertEqual(h.budget.requests, 0)
        self.assertFalse(h.lock.locked())
        self.assertEqual(h.calls, 0)

    async def test_missing_copied_and_other_instance_cap_cannot_dispatch(self):
        h = Harness()
        cap = await h.admit()
        for wrong in (None, {}, {"approved": True}, object(), copy.copy(cap)):
            with self.assertRaises(wire.PortError):
                await h.receiver.handle(wrong, h.frame("execute", h.payload()))
        other = Harness()
        with self.assertRaises(wire.PortError):
            await other.receiver.handle(cap, h.frame("execute", h.payload()))
        await h.receiver.revoke()
        self.assertEqual(h.calls, 0)

    async def test_proof_replay_and_parent_rewrapping_cannot_refill(self):
        h = Harness()
        await h.admit()
        await h.rpc("close")
        with self.assertRaisesRegex(wire.PortError, "replayed"):
            await h.receiver.admit(h.signed(), budget=ComputerRunBudget(1, max_output_tokens=64))
        h.claim["nonce"] = secrets.token_hex(24)
        with self.assertRaisesRegex(wire.PortError, "parent_reused"):
            await h.receiver.admit(h.signed(), budget=h.budget)
        self.assertEqual(h.budget.requests, 0)

    async def test_boot_cannot_be_recreated_to_erase_tombstones(self):
        h = Harness()
        with self.assertRaisesRegex(wire.PortError, "boot_reused"):
            admission.create_acceptance(enabled=True, key=h.key, boot_ref=h.boot, shared_lock=h.lock,
                                       configuration=lambda: h.config, model_call=h.model)

    async def test_cancelled_proof_arriving_late_never_accepts_or_reserves(self):
        h = Harness()
        await h.receiver.revoke_admission(h.signed())
        with self.assertRaisesRegex(wire.PortError, "admission_replayed"):
            await h.admit()
        self.assertEqual((h.calls, h.budget.requests), (0, 0))
        self.assertFalse(h.lock.locked())

    async def test_old_parent_cancellation_cannot_cancel_next_parent(self):
        h = Harness()
        old_proof = h.signed()
        await h.admit()
        await h.receiver.revoke_admission(old_proof)
        self.assertFalse(h.lock.locked())
        h.claim.update(nonce=secrets.token_hex(24), runId=secrets.token_hex(24), generation=2)
        h.budget = ComputerRunBudget(1, max_output_tokens=64)
        await h.admit()
        await h.receiver.revoke_admission(old_proof)
        self.assertTrue(h.lock.locked())
        await h.rpc("execute", h.payload())
        await h.settled()
        await h.rpc("close")
        self.assertEqual(h.calls, 1)

    async def test_preused_budget_object_keeps_original_receipts(self):
        budget = ComputerRunBudget(1, max_output_tokens=64)
        number = budget.reserve([{"content": "prior synthetic call"}], semantic=True)
        budget.report_usage(number, USAGE)
        budget.complete_request(number)
        h = Harness(budget)
        await h.admit()
        await h.rpc("execute", h.payload())
        self.assertEqual((await h.settled())["budgetRequest"], 2)
        await h.rpc("close")
        self.assertEqual(budget.snapshot()["usageReceiptsReceived"], 2)

    async def test_foreign_lock_occupancy_denies_admission_without_release(self):
        h = Harness()
        h.lock.acquire()
        with self.assertRaisesRegex(wire.PortError, "shared_lock_busy"):
            await h.admit()
        self.assertTrue(h.lock.locked())
        self.assertEqual(h.budget.requests, 0)
        h.lock.release()  # only the fixture's foreign owner

    async def test_configuration_change_before_accept_rejects_then_stops_before_dispatch(self):
        h = Harness()
        h.config["epoch"] += 1
        with self.assertRaises(wire.PortError):
            await h.admit()
        self.assertFalse(h.lock.locked())
        active = Harness()
        await active.admit()
        active.config["epoch"] += 1
        self.assertEqual((await active.rpc("execute", active.payload()))["code"], "configuration_changed")
        self.assertEqual(active.calls, 0)
        self.assertFalse(active.lock.locked())

    async def test_expiry_is_original_and_larger_execute_window_cannot_extend_it(self):
        h = Harness()
        h.claim["remainingMs"] = 50
        await h.admit()
        h.mono += .06
        reply = await h.rpc("execute", h.payload())
        self.assertEqual(reply["code"], "expired")
        self.assertEqual(h.calls, 0)
        self.assertFalse(h.lock.locked())

    async def test_idle_admission_expiry_releases_original_lock_without_a_caller(self):
        h = Harness()
        await h.admit()
        h.mono += 31
        await asyncio.sleep(.05)
        self.assertFalse(h.lock.locked())
        self.assertFalse(h.receiver.snapshot()["busy"])

    async def test_cancellation_resistance_keeps_lock_until_actual_settlement(self):
        h = Harness()
        entered, cancelled, finish = asyncio.Event(), asyncio.Event(), asyncio.Event()

        async def pending():
            entered.set()
            try:
                await finish.wait()
            except asyncio.CancelledError:
                cancelled.set()
                await finish.wait()

        h.hook = pending
        await h.admit()
        await h.rpc("execute", h.payload())
        await entered.wait()
        await h.receiver.revoke()
        await cancelled.wait()
        self.assertTrue(h.receiver.snapshot()["busy"])
        self.assertTrue(h.lock.locked())
        self.assertEqual(h.budget.snapshot()["modelCallsOutstanding"], 1)
        with self.assertRaises(wire.PortError):
            await h.receiver.admit(h.signed(), budget=ComputerRunBudget(1, max_output_tokens=64))
        finish.set()
        await h.settled()
        await h.receiver.observe_cleanup(h.cap)
        self.assertFalse(h.lock.locked())
        self.assertEqual(h.budget.snapshot()["modelCallsOutstanding"], 0)
        self.assertEqual(h.calls, 1)

    async def test_lost_execute_reply_never_authorizes_duplicate(self):
        h = Harness()
        await h.admit()
        raw = h.frame("execute", h.payload())
        await h.receiver.handle(h.cap, raw)  # deliberately discard actual acknowledgement
        with self.assertRaises(wire.PortError):
            await h.receiver.handle(h.cap, raw)
        await h.settled()
        await h.rpc("close")
        self.assertEqual((h.calls, h.budget.requests), (1, 1))

    async def test_parent_request_limit_and_invalid_usage_are_not_replenished(self):
        for mode in ("requests", "usage"):
            h = Harness(ComputerRunBudget(1, max_output_tokens=64, single_frame=mode == "requests"))
            if mode == "usage":
                h.usage = {}
            await h.admit()
            await h.rpc("execute", h.payload())
            first = await h.settled()
            if mode == "requests":
                self.assertEqual(first["code"], "model_settled")
                self.assertEqual((await h.rpc("execute", h.payload(True)))["code"], "budget_exhausted")
            else:
                self.assertEqual(first["code"], "budget_exhausted")
            await h.rpc("close")
            self.assertEqual(h.calls, 1)

    async def test_wrong_binding_cannot_consume_service_sequence(self):
        h = Harness()
        await h.admit()
        wrong = json.loads(h.frame("execute", h.payload()))
        wrong["bootRef"] = "e" * 48
        with self.assertRaises(wire.PortError):
            await h.receiver.handle(h.cap, wire.canonical(wrong))
        await h.rpc("execute", h.payload())
        await h.settled()
        await h.rpc("close")
        self.assertEqual(h.calls, 1)

    async def test_lock_failure_stays_owned_and_errors_are_content_free(self):
        class FaultLock:
            def acquire(self, blocking=False):
                raise RuntimeError("synthetic private detail")

            def release(self):
                self.fail = True

        h = Harness(lock=FaultLock())
        with self.assertRaisesRegex(wire.PortError, "^shared_lock_unavailable$"):
            await h.admit()
        self.assertTrue(h.receiver.snapshot()["busy"])
        self.assertTrue(h.receiver.snapshot()["cleanupFailed"])

    async def test_release_failure_never_makes_factory_available(self):
        class FaultLock:
            releases = 0

            def acquire(self, blocking=False):
                return True

            def release(self):
                self.releases += 1
                raise RuntimeError("synthetic private detail")

        h = Harness(lock=FaultLock())
        await h.admit()
        self.assertEqual((await h.rpc("close"))["code"], "pending")
        await h.receiver.observe_cleanup(h.cap)
        await h.receiver.revoke()
        self.assertTrue(h.receiver.snapshot()["busy"])
        self.assertTrue(h.receiver.snapshot()["cleanupFailed"])
        self.assertEqual(h.lock.releases, 1)  # an uncertain release must never be retried
        replacement = Harness(lock=h.lock)
        with self.assertRaisesRegex(wire.PortError, "shared_lock_busy"):
            await replacement.admit()

    async def test_other_boot_cannot_take_same_lock_then_can_after_clean_close(self):
        h = Harness()
        await h.admit()
        other = Harness(lock=h.lock)
        with self.assertRaisesRegex(wire.PortError, "shared_lock_busy"):
            await other.admit()
        self.assertEqual(other.budget.requests, 0)
        await h.rpc("close")
        later = Harness(lock=h.lock)
        await later.admit()
        self.assertTrue(h.lock.locked())
        await later.rpc("close")
        self.assertFalse(h.lock.locked())

    async def test_construction_failure_releases_only_its_lock_without_provider(self):
        h = Harness(ComputerRunBudget(1, max_output_tokens=32))  # proof valid, budget/config output mismatch
        with self.assertRaisesRegex(wire.PortError, "acceptance_unavailable"):
            await h.admit()
        self.assertFalse(h.receiver.snapshot()["busy"])
        self.assertFalse(h.lock.locked())
        self.assertEqual((h.calls, h.budget.requests), (0, 0))

    async def test_terminal_cap_cannot_dispatch_after_new_parent_admitted(self):
        h = Harness()
        old = await h.admit()
        await h.rpc("close")
        h.claim.update(nonce=secrets.token_hex(24), runId=secrets.token_hex(24), generation=2)
        h.budget = ComputerRunBudget(1, max_output_tokens=64)
        await h.admit()
        self.assertTrue(h.lock.locked())
        # Previous binding is immutable and the old capability is never rebound.
        with self.assertRaisesRegex(wire.PortError, "identity_denied"):
            await h.receiver.handle(old, h.frame("execute", h.payload()))
        await h.rpc("close")
        self.assertEqual(h.calls, 0)


if __name__ == "__main__":
    unittest.main()
