"""Injected fake transport/model; every counter is the actual budget class."""
import asyncio
import unittest

from core.computer_run_budget import ComputerRunBudget
from core.local_agent_adapter import LocalAgentAdapterForTest
from core import local_agent_protocol as wire

USAGE = {"prompt_tokens": 2, "completion_tokens": 1, "total_tokens": 3}
VIEW = {"status": "read_verified", "byteCount": 439, "truncated": False}


class Harness:
    def __init__(self, *, budget=None):
        self.budget = budget or ComputerRunBudget(1, max_output_tokens=10)
        self.mono, self.wall = 1., 1000.
        self.current = True
        self.calls, self.reads, self.settled = 0, 0, 0
        self.frames, self.messages = [], []
        self.usage = USAGE
        self.turn = None
        self.mutate = lambda _f, reply: reply
        self.model_hook = None
        self.adapter = LocalAgentAdapterForTest(budget=self.budget, binding={"runId": "a" * 48,
            "bridgeRef": "b" * 48, "generation": 1, "expiresAtMs": 1010000, "remainingMs": 10000},
            exchange=self.exchange, model_call=self.model, current=lambda: self.current,
            clock=lambda: self.mono, wall=lambda: self.wall)

    async def exchange(self, raw):
        f = wire.decode(raw)
        self.frames.append(f)
        payload = {}
        code = "completed"
        if f["kind"] == "model_permit":
            code = "reserved"
            payload = {"permitRef": "d" * 48, "content": wire.FIXED_TASK if self.calls == 0 else wire.canonical(VIEW),
                       "remainingMs": 10000, "expiresAtMs": 1010000}
        elif f["kind"] == "tool_proposal":
            self.reads += 1
            payload = {"view": VIEW, "stepConsumed": True}
        elif f["kind"] == "model_settled":
            self.settled += 1
        elif f["kind"] == "cancel":
            code = "cancelled"
        reply = {k: f[k] for k in ("wireVersion", "runId", "bridgeRef", "requestId", "sequence", "generation")}
        reply.update(kind="reply", operation=f["kind"], code=code, payload=payload)
        return wire.encode(self.mutate(f, reply))

    async def model(self, messages):
        self.calls += 1
        self.messages.append(messages)
        if self.model_hook:
            await self.model_hook()
        return {"turn": self.turn or ({"kind": "tool", "tool": "local_read", "arguments": {}}
                                      if self.calls == 1 else {"kind": "final"}), "usage": self.usage}


class AdapterTests(unittest.IsolatedAsyncioTestCase):
    async def test_normal_metadata_only_and_original_budget_identity(self):
        h = Harness()
        result = await h.adapter.run()
        final = await h.adapter.aclose()
        self.assertEqual((result["code"], h.reads, h.calls, h.settled), ("completed", 1, 2, 2))
        self.assertIs(h.adapter.budget, h.budget)
        self.assertEqual(final["budget"]["modelRequestsReserved"], 2)
        self.assertEqual(final["budget"]["usageReceiptsReceived"], 2)
        self.assertEqual(final["budget"]["reportedTotalTokensLowerBound"], 6)
        self.assertEqual(final["cleanup"], "complete")
        self.assertEqual(h.messages, [[{"role": "user", "content": wire.FIXED_TASK}],
                                      [{"role": "user", "content": wire.canonical(VIEW)}]])
        with self.assertRaises(wire.LocalAgentProtocolError):
            await h.adapter.run()

    async def test_preused_budget_never_reset(self):
        b = ComputerRunBudget(1)
        n = b.reserve([{"content": "prior"}], semantic=True)
        b.report_usage(n, USAGE)
        b.complete_request(n)
        h = Harness(budget=b)
        await h.adapter.run()
        self.assertEqual([f["modelSequence"] for f in h.frames if f["kind"] == "model_permit"], [2, 3])
        self.assertEqual(b.requests, 3)
        self.assertEqual(b.snapshot()["usageReceiptsReceived"], 3)

    async def test_missing_incomplete_and_inconsistent_usage_stop_even_unlimited(self):
        for usage in (None, {}, {"prompt_tokens": 2, "completion_tokens": 1},
                      {"prompt_tokens": 2, "completion_tokens": 1, "total_tokens": 9},
                      {"prompt_tokens": True, "completion_tokens": 1, "total_tokens": 2}):
            with self.subTest(usage=usage):
                h = Harness()
                h.usage = usage
                r = await h.adapter.run()
                self.assertEqual((r["code"], h.calls, h.reads), ("budget_exhausted", 1, 0))
                self.assertEqual((await h.adapter.aclose())["cleanup"], "complete")

    async def test_daily_output_and_request_caps(self):
        for budget, usage, calls, reads in ((ComputerRunBudget(1, reported_total_limit=3), USAGE, 1, 0),
                (ComputerRunBudget(1, max_output_tokens=1), {"prompt_tokens": 1, "completion_tokens": 2, "total_tokens": 3}, 1, 0),
                (ComputerRunBudget(1, single_frame=True), USAGE, 1, 1)):
            h = Harness(budget=budget)
            h.usage = usage
            r = await h.adapter.run()
            self.assertEqual((r["code"], h.calls, h.reads), ("budget_exhausted", calls, reads))

    async def test_early_final_and_invalid_tools_do_not_read(self):
        for turn in ({"kind": "final"}, {"kind": "tool", "tool": "local_read", "arguments": {"path": "sentinel"}},
                     {"kind": "tool", "tool": "shell", "arguments": {}}, [{"kind": "final"}],
                     {"kind": "final", "text": "I declare host success"}):
            h = Harness()
            h.turn = turn
            r = await h.adapter.run()
            self.assertNotEqual(r["code"], "completed")
            self.assertEqual((h.calls, h.reads), (1, 0))

    async def test_wrong_reply_tuple_and_recipient_never_send(self):
        for key, value in (("runId", "e" * 48), ("bridgeRef", "e" * 48), ("requestId", "e" * 48),
                           ("sequence", 2), ("generation", 2), ("operation", "state")):
            h = Harness()
            h.mutate = lambda _f, reply: {**reply, key: value}
            r = await h.adapter.run()
            self.assertEqual((r["code"], h.calls, h.reads), ("transport_uncertain", 0, 0))
            self.assertEqual(h.budget.requests, 1)

    async def test_transport_loss_after_host_is_not_replayed(self):
        h = Harness()
        original = h.exchange
        async def drop(raw):
            response = await original(raw)
            if wire.decode(raw)["kind"] == "tool_proposal":
                raise ConnectionError("SENTINEL raw transport message")
            return response
        h.adapter._exchange = drop
        r = await h.adapter.run()
        self.assertEqual((r["code"], r["hostRead"], h.reads, h.calls), ("transport_uncertain", "may_have_read", 1, 1))
        self.assertNotIn("SENTINEL", wire.canonical(r))

    async def test_cancel_resistant_model_keeps_busy_until_actual_settlement(self):
        h = Harness()
        started = asyncio.Event()
        async def hook():
            started.set()
            try:
                await asyncio.sleep(10)
            except asyncio.CancelledError:
                await asyncio.sleep(.15)
        h.model_hook = hook
        task = asyncio.create_task(h.adapter.run())
        await started.wait()
        h.adapter.cancel()
        first = await task
        self.assertEqual((first["code"], first["cleanup"], first["budget"]["modelCallsOutstanding"]), ("cancelled", "pending", 1))
        final = await h.adapter.aclose()
        self.assertEqual((final["cleanup"], final["budget"]["modelCallsOutstanding"], h.settled, h.reads), ("complete", 0, 1, 0))
        self.assertEqual(final["budget"]["usageReceiptsReceived"], 1)
        self.assertEqual([f["outcome"] for f in h.frames if f["kind"] == "model_settled"], ["withheld"])

    async def test_config_deadline_clock_and_budget_changes_latch(self):
        mutations = [(lambda h: setattr(h, "current", False), "config_changed"),
                     (lambda h: setattr(h, "mono", 12.), "expired"),
                     (lambda h: setattr(h, "wall", 999.), "clock_invalid"),
                     (lambda h: setattr(h, "mono", float("nan")), "clock_invalid"),
                     (lambda h: setattr(h.budget, "max_requests", 50), "parent_invalid")]
        for mutate, code in mutations:
            h = Harness()
            async def hook():
                mutate(h)
            h.model_hook = hook
            r = await h.adapter.run()
            self.assertEqual((r["code"], h.calls, h.reads), (code, 1, 0))
            await h.adapter.aclose()

    async def test_cancel_before_start_no_budget_or_model(self):
        h = Harness()
        h.adapter.cancel()
        r = await h.adapter.run()
        self.assertEqual((r["code"], h.calls, h.reads, h.budget.requests), ("cancelled", 0, 0, 0))

    async def test_cancel_between_grant_and_coroutine_entry_does_not_leak_reservation(self):
        h = Harness()
        original = h.adapter._job
        def cancel_on_model(awaitable):
            task = original(awaitable)
            if awaitable.cr_code.co_name == "_model":
                h.adapter.cancel()
            return task
        h.adapter._job = cancel_on_model
        first = await h.adapter.run()
        final = await h.adapter.aclose()
        self.assertEqual((first["code"], h.calls, h.reads), ("cancelled", 0, 0))
        self.assertEqual((final["budget"]["modelCallsOutstanding"], final["cleanup"], h.settled), (0, "complete", 1))

    async def test_receipt_channel_loss_and_model_failure_are_not_retried(self):
        h = Harness()
        async def fail():
            raise ConnectionError("SENTINEL provider error")
        h.model_hook = fail
        r = await h.adapter.run()
        self.assertEqual((r["code"], h.calls, h.reads, h.settled), ("model_failed", 1, 0, 1))
        self.assertEqual(r["budget"]["usageReceiptsMissing"], 1)
        self.assertEqual(r["budget"]["modelCallsOutstanding"], 0)
        self.assertNotIn("SENTINEL", wire.canonical(r))

    async def test_settlement_failure_is_visible_and_does_not_refund(self):
        h = Harness()
        original = h.exchange
        async def drop_settlement(raw):
            if wire.decode(raw)["kind"] == "model_settled":
                raise ConnectionError("lost")
            return await original(raw)
        h.adapter._exchange = drop_settlement
        r = await h.adapter.run()
        self.assertEqual(r["cleanup"], "failed")
        self.assertEqual((r["code"], h.budget.requests, h.reads), ("transport_uncertain", 1, 0))

    async def test_host_deadline_can_shrink_but_not_extend_original(self):
        h = Harness()
        def extend(_frame, reply):
            if reply["operation"] == "model_permit":
                reply["payload"]["expiresAtMs"] += 1
            return reply
        h.mutate = extend
        r = await h.adapter.run()
        self.assertEqual((r["code"], h.calls, h.reads), ("recipient_denied", 0, 0))
        h = Harness()
        def shrink(_frame, reply):
            if reply["operation"] == "model_permit":
                reply["payload"]["remainingMs"] = 1
            return reply
        h.mutate = shrink
        async def cross_deadline():
            h.mono += .002
        h.model_hook = cross_deadline
        r = await h.adapter.run()
        self.assertEqual((r["code"], h.calls, h.reads), ("expired", 1, 0))

    async def test_inflight_transport_is_not_cancelled_or_published_after_deadline(self):
        h = Harness()
        release = asyncio.Event()
        original = h.exchange
        async def delayed(raw):
            reply = await original(raw)
            if wire.decode(raw)["kind"] == "tool_proposal":
                h.mono = 12.
                await release.wait()
            return reply
        h.adapter._exchange = delayed
        first = await h.adapter.run()
        self.assertEqual((first["code"], first["cleanup"], first["hostRead"]), ("expired", "pending", "may_have_read"))
        self.assertEqual((h.calls, h.reads), (1, 1))
        release.set()
        final = await h.adapter.aclose()
        self.assertEqual(final["cleanup"], "complete")
        self.assertIsNone(final["view"])
        self.assertEqual((h.calls, h.reads), (1, 1))
