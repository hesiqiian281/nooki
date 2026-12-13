"""Owned port fixtures; original budget object, no provider or application import."""
import asyncio
import copy
import json
import pathlib
import threading
import unittest

from core.computer_run_budget import ComputerRunBudget
from core.local_agent_budget_service import create_service
from core import local_agent_runtime_contract as wire

FIXTURE = json.loads((pathlib.Path(__file__).parent.parent / "scripts/fixtures/local-agent-session.fixture.json").read_text(encoding="utf-8"))
USAGE = {"prompt_tokens": 2, "completion_tokens": 1, "total_tokens": 3}


class Harness:
    def __init__(self, budget=None):
        self.config = copy.deepcopy(FIXTURE["configuration"])
        self.budget = budget or ComputerRunBudget(1, max_output_tokens=64)
        self.config["dailyLimit"] = self.budget.reported_total_limit
        self.pin = copy.deepcopy(self.config)
        self.lock = threading.Lock()
        self.mono, self.wall = 1., 1000.
        self.calls, self.seq = 0, 0
        self.usage, self.hook, self.fail_config = USAGE, None, False
        self.binding = {"runId": "a" * 48, "bootRef": "b" * 48, "generation": 1}
        self.service = create_service(enabled=True, budget=self.budget, binding=self.binding, configuration=self.configuration,
            model_call=self.model, shared_lock=self.lock, expires_at_ms=1030000, remaining_ms=30000,
            clock=lambda: self.mono, wall=lambda: self.wall)

    def configuration(self):
        if self.fail_config:
            raise ValueError("private config detail")
        return self.config

    async def model(self, body):
        self.calls += 1
        if self.lock.acquire(blocking=False):
            self.lock.release()
            raise ValueError("lock not held")
        if self.hook:
            await self.hook()
        return {"usage": self.usage, "outcome": "completed", "usageState": "valid"}

    def payload(self, number=1):
        recipient = wire.configuration(self.pin)
        return {"callId": str(number) * 48, "phase": "initial" if number == 1 else "result", "messageVersion": wire.MESSAGE,
                "recipient": recipient, "body": wire.message(recipient, 64, "initial" if number == 1 else "result"),
                "expiresAtMs": 1030000, "remainingMs": 30000}

    async def rpc(self, op, payload=None, mutate=None):
        self.seq += 1
        frame = {"portVersion": wire.VERSION, **self.binding, "sequence": self.seq, "operation": op, "payload": payload or {}}
        if mutate:
            mutate(frame)
        return json.loads(await self.service.handle(wire.canonical(frame)))

    async def finish_call(self, number=1):
        for _ in range(60):
            state = await self.rpc("state", {"callId": str(number) * 48})
            if state["payload"]["stage"] == "settled":
                return state["payload"]
            await asyncio.sleep(.002)
        raise AssertionError("owned call did not settle")

    async def close(self):
        return await self.rpc("close")


class ServiceTests(unittest.IsolatedAsyncioTestCase):
    async def test_default_off_does_not_consume_ports_or_budget(self):
        self.assertIsNone(create_service(configuration=lambda: self.fail("read disabled config")))
        with self.assertRaises(wire.PortError):
            create_service(enabled="true")

    async def test_original_identity_two_receipts_and_shared_lock_lifetime(self):
        h = Harness()
        self.assertIs(h.service.budget, h.budget)
        self.assertEqual((await h.rpc("execute", h.payload()))["code"], "accepted")
        first = await h.finish_call()
        self.assertEqual((first["code"], first["budgetRequest"]), ("model_settled", 1))
        self.assertTrue(h.lock.locked())  # also held across host read / second request
        self.assertEqual((await h.rpc("execute", h.payload(2)))["code"], "accepted")
        self.assertEqual((await h.finish_call(2))["budgetRequest"], 2)
        self.assertEqual((h.calls, h.budget.requests, h.budget.snapshot()["usageReceiptsReceived"]), (2, 2, 2))
        self.assertEqual(h.budget.snapshot()["reportedTotalTokensLowerBound"], 6)
        self.assertFalse(h.lock.locked())
        self.assertEqual((await h.close())["code"], "closed")

    async def test_preused_original_budget_and_no_rewrapping_reset(self):
        b = ComputerRunBudget(1, max_output_tokens=64)
        n = b.reserve([{"content": "owned prior request"}], semantic=True)
        b.report_usage(n, USAGE)
        b.complete_request(n)
        h = Harness(b)
        await h.rpc("execute", h.payload())
        self.assertEqual((await h.finish_call())["budgetRequest"], 2)
        await h.rpc("execute", h.payload(2))
        self.assertEqual((await h.finish_call(2))["budgetRequest"], 3)
        await h.close()
        with self.assertRaises(wire.PortError):
            Harness(b)
        self.assertEqual(b.requests, 3)

    async def test_payload_mutations_never_reserve_or_call(self):
        for field, value in (("messageVersion", "old"), ("phase", "result"), ("remainingMs", True), ("expiresAtMs", 1030001)):
            h = Harness()
            payload = h.payload()
            payload[field] = value
            self.assertEqual((await h.rpc("execute", payload))["code"], "denied")
            self.assertEqual((h.calls, h.budget.requests), (0, 0))
            await h.close()
        for field in ("model", "messages", "tools", "max_tokens", "stream", "parallel_tool_calls", "tool_choice"):
            h = Harness()
            payload = h.payload()
            payload["body"][field] = None
            self.assertEqual((await h.rpc("execute", payload))["code"], "denied")
            self.assertEqual(h.budget.requests, 0)
            await h.close()

    async def test_identity_extra_duplicate_and_stale_sequence_fail_closed(self):
        h = Harness()
        for change in (lambda f: f.update(bootRef="c" * 48), lambda f: f.update(generation=2),
                       lambda f: f["payload"].update(approved=True)):
            with self.assertRaises(wire.PortError):
                await h.rpc("execute", h.payload(), change)
        frame = {"portVersion": wire.VERSION, **h.binding, "sequence": 10, "operation": "execute", "payload": h.payload()}
        raw = wire.canonical(frame)
        await h.service.handle(raw)
        with self.assertRaises(wire.PortError):
            await h.service.handle(raw)
        h.seq = 10
        await h.finish_call()
        self.assertEqual((h.calls, h.budget.requests), (1, 1))
        await h.close()

    async def test_existing_caller_lock_blocks_local_with_zero_reservation(self):
        h = Harness()
        h.lock.acquire()
        self.assertEqual((await h.rpc("execute", h.payload()))["code"], "busy")
        self.assertEqual((h.calls, h.budget.requests), (0, 0))
        h.lock.release()
        await h.close()

    async def test_request_daily_and_output_caps_use_original_ledger(self):
        for mode in ("requests", "daily", "output"):
            b = ComputerRunBudget(1, single_frame=mode == "requests", max_output_tokens=64,
                                  reported_total_limit=3 if mode == "daily" else None)
            h = Harness(b)
            if mode == "output":
                h.usage = {"prompt_tokens": 1, "completion_tokens": 65, "total_tokens": 66}
            await h.rpc("execute", h.payload())
            first = await h.finish_call()
            if mode == "requests":
                self.assertEqual(first["code"], "model_settled")
                self.assertEqual((await h.rpc("execute", h.payload(2)))["code"], "budget_exhausted")
            else:
                self.assertEqual(first["code"], "budget_exhausted")
            self.assertEqual((h.calls, b.requests), (1, 1))
            await h.close()

    async def test_bad_or_missing_usage_cannot_be_overridden_by_model_claims(self):
        for usage in (None, {}, {"prompt_tokens": 2, "completion_tokens": 1},
                      {"prompt_tokens": 2, "completion_tokens": 1, "total_tokens": 9},
                      {"prompt_tokens": True, "completion_tokens": 1, "total_tokens": 2}):
            h = Harness()
            h.usage = usage
            await h.rpc("execute", h.payload())
            self.assertEqual((await h.finish_call())["code"], "budget_exhausted")
            self.assertEqual(h.budget.requests, 1)
            await h.close()

    async def test_cancel_resistant_sender_keeps_lock_and_original_outstanding(self):
        h = Harness()
        entered, release = asyncio.Event(), asyncio.Event()

        async def resist():
            entered.set()
            try:
                await release.wait()
            except asyncio.CancelledError:
                await release.wait()

        h.hook = resist
        await h.rpc("execute", h.payload())
        await entered.wait()
        self.assertEqual((await h.rpc("cancel"))["code"], "pending")
        self.assertEqual((await h.close())["code"], "pending")
        self.assertTrue(h.lock.locked())
        self.assertEqual(h.budget.snapshot()["modelCallsOutstanding"], 1)
        release.set()
        state = await h.finish_call()
        self.assertEqual((state["code"], state["usageState"]), ("cancelled", "valid"))
        self.assertEqual(h.budget.snapshot()["modelCallsOutstanding"], 0)
        self.assertEqual(h.budget.snapshot()["usageReceiptsReceived"], 1)
        self.assertFalse(h.lock.locked())
        self.assertEqual((await h.close())["code"], "closed")

    async def test_configuration_and_budget_mutation_stop_without_revival(self):
        for mode in ("epoch", "limit", "requests", "read_error"):
            h = Harness()
            if mode == "epoch":
                h.config["epoch"] += 1
            elif mode == "limit":
                h.budget.max_requests += 1
            elif mode == "requests":
                h.budget.requests += 1
            else:
                h.fail_config = True
            denied = await h.rpc("execute", h.payload())
            self.assertIn(denied["code"], {"configuration_changed", "configuration_unavailable", "budget_exhausted"})
            h.config["epoch"] = 1
            h.fail_config = False
            self.assertEqual((await h.rpc("execute", h.payload()))["code"], denied["code"])
            self.assertEqual(h.calls, 0)
            await h.close()

    async def test_dual_clock_expiry_and_remaining_cannot_extend_original(self):
        for mode in ("wall", "mono", "rollback", "nan"):
            h = Harness()
            if mode == "wall":
                h.wall += 30
            elif mode == "mono":
                h.mono += 30
            elif mode == "rollback":
                h.mono -= 1
            else:
                h.wall = float("nan")
            self.assertIn((await h.rpc("execute", h.payload()))["code"], {"expired", "clock_invalid"})
            self.assertEqual(h.budget.requests, 0)
            await h.close()

    async def test_cancel_before_worker_entry_consumes_no_provider_or_receipt(self):
        h = Harness()
        await h.rpc("execute", h.payload())
        await h.rpc("cancel")
        state = await h.finish_call()
        self.assertEqual((h.calls, h.budget.requests), (0, 1))
        self.assertEqual(state["code"], "cancelled")
        self.assertEqual(h.budget.snapshot()["usageReceiptsReceived"], 0)
        self.assertEqual(h.budget.snapshot()["modelCallsOutstanding"], 0)
        self.assertEqual((await h.close())["code"], "closed")

    async def test_remaining_time_can_only_shorten_and_not_renew(self):
        h = Harness()
        p = h.payload()
        p["remainingMs"] = 1000
        await h.rpc("execute", p)
        await h.finish_call()
        h.mono += 1
        self.assertEqual((await h.rpc("execute", h.payload(2)))["code"], "expired")
        self.assertEqual(h.calls, 1)
        await h.close()

    async def test_idle_gap_expires_without_another_request_from_main(self):
        h = Harness()
        await h.rpc("execute", h.payload())
        await h.finish_call()
        self.assertTrue(h.lock.locked())
        h.mono += 30
        h.wall += 30
        await asyncio.sleep(.04)  # no state/cancel/close request to trigger guard
        try:
            self.assertFalse(h.lock.locked())
            self.assertEqual(h.service.snapshot()["code"], "expired")
        finally:
            await h.close()

    async def test_late_usage_is_recorded_after_config_epoch_changed_while_suspended(self):
        h = Harness()
        entered, release = asyncio.Event(), asyncio.Event()

        async def resist():
            entered.set()
            try:
                await release.wait()
            except asyncio.CancelledError:
                await release.wait()

        h.hook = resist
        await h.rpc("execute", h.payload())
        await entered.wait()
        h.config["epoch"] += 1
        state = await h.rpc("state", {"callId": "1" * 48})
        self.assertEqual(state["payload"]["code"], "configuration_changed")
        await asyncio.sleep(.01)
        release.set()
        self.assertEqual((await h.finish_call())["code"], "configuration_changed")
        self.assertEqual(h.budget.snapshot()["usageReceiptsReceived"], 1)
        self.assertEqual(h.calls, 1)
        await h.close()

    async def test_lock_release_exception_is_explicit_and_cannot_report_closed(self):
        h = Harness()

        class BadRelease:
            def acquire(self, blocking=False):
                return h.lock.acquire(blocking=blocking)

            def release(self):
                raise OSError("owned release fault")

        # Trusted fixture wraps only its own lock, never the application's mutex.
        h.service._lock = BadRelease()
        await h.rpc("execute", h.payload())
        await h.finish_call()
        self.assertEqual((await h.close())["code"], "pending")
        self.assertTrue(h.service.snapshot()["cleanupFailed"])
        self.assertTrue(h.lock.locked())
        h.lock.release()  # fixture owner teardown; not a service repair or success claim

    async def test_strict_json_duplicate_bool_float_and_downgrade(self):
        h = Harness()
        for raw in ('{"x":1,"x":2}', '{"x":1.0}', '{"x":NaN}'):
            with self.assertRaises(wire.PortError):
                wire.decode(raw)
        self.assertEqual(h.budget.requests, 0)
        await h.close()


if __name__ == "__main__":
    unittest.main()
