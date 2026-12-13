"""C3-4A contracts and single-slot runtime with actual original budget and lock."""
import asyncio
import copy
import json
from pathlib import Path
import threading
import unittest

from core import local_agent_offline_contract as wire
from core.local_agent_offline_service import LocalAgentServiceForTest, parse_owned_response, _Stop
from core.computer_run_budget import ComputerRunBudget

FIXTURE = json.loads((Path(__file__).resolve().parents[1] / "scripts/fixtures/local-agent-session.fixture.json").read_text(encoding="utf-8"))
USAGE = {"prompt_tokens": 2, "completion_tokens": 1, "total_tokens": 3}


def response(tool=True, usage=USAGE):
    calls = [{"id": "owned-call", "type": "function", "function": {"name": "local_read", "arguments": "{}"}}] if tool else []
    return {"choices": [{"message": {"role": "assistant", "content": None, "tool_calls": calls}, "finish_reason": "tool_calls" if calls else "stop"}], "usage": copy.deepcopy(usage)}


class Harness:
    def __init__(self, *, budget=None):
        self.config = copy.deepcopy(FIXTURE["configuration"])
        self.budget = budget or ComputerRunBudget(1, max_output_tokens=64)
        self.config["dailyLimit"] = self.budget.reported_total_limit
        self.config["maxOutputTokens"] = self.budget.max_output_tokens
        self.lock = threading.Lock()
        self.calls, self.seq = 0, 0
        self.events = []
        self.hook = None
        self.reply_override = None
        self.usage = USAGE
        self.first_final = False
        self.mono, self.wall = 1., 1000.
        self.service = LocalAgentServiceForTest(binding=FIXTURE["binding"], budget=self.budget, configuration=lambda: self.config,
            model_call=self.model, shared_lock=self.lock, expires_at_ms=1010000, remaining_ms=10000,
            clock=lambda: self.mono, wall=lambda: self.wall)

    async def model(self, body):
        self.calls += 1
        phase = "initial" if self.calls == 1 else "result"
        expected = wire.message(self.service.recipient, self.config["maxOutputTokens"], phase, None if phase == "initial" else FIXTURE["view"])
        assert body == expected
        if self.hook:
            await self.hook()
        return self.reply_override or response(self.calls == 1 and not self.first_final, self.usage)

    def packet(self, op, payload=None):
        self.seq += 1
        return {"sessionVersion": wire.SESSION, **FIXTURE["binding"], "operation": op, "sequence": self.seq,
                "payload": {"eventId": None} if payload is None and op == "state" else payload or {}}

    async def rpc(self, op, payload=None):
        return wire.decode(await self.service.handle(wire.canonical(self.packet(op, payload)).encode()), True)

    def event_reply(self, ev):
        code, payload = "settled", {}
        if ev["event"] == "prepare":
            code, payload = "prepared", {"permitRef": f'{ev["payload"]["modelSequence"]:048x}'}
        elif ev["event"] == "take":
            code, payload = "authorized", {"permitRef": ev["payload"]["permitRef"]}
        elif ev["event"] == "tool":
            code, payload = "read_verified", {"view": FIXTURE["view"]}
        return {"wireVersion": wire.BRIDGE, **FIXTURE["binding"], "eventId": ev["eventId"], "sequence": ev["sequence"], "code": code, "payload": payload}

    async def drain(self, stop_at=None):
        for _ in range(50):
            ev = (await self.rpc("next"))["payload"]["event"]
            if ev:
                self.events.append(ev)
                if ev["event"] == stop_at:
                    return ev
                reply = await self.rpc("respond", {"reply": self.event_reply(ev)})
                assert reply["code"] == "accepted"
            state = (await self.rpc("state"))["payload"]
            if state["phase"] == "done":
                return state
        raise AssertionError("owned driver exceeded bound")


class ContractTests(unittest.TestCase):
    def test_full_message_and_epoch_are_pinned(self):
        config = copy.deepcopy(FIXTURE["configuration"])
        rec = wire.configuration(config)
        body = wire.message(rec, 64, "initial")
        self.assertTrue(wire.valid_body(body, rec, "initial", 64))
        for key, value in (("model", "other"), ("max_tokens", 65), ("stream", True), ("tools", []), ("parallel_tool_calls", True)):
            changed = copy.deepcopy(body)
            changed[key] = value
            self.assertFalse(wire.valid_body(changed, rec, "initial", 64))
        for slot, key, value in ((0, "role", "user"), (0, "content", "SENTINEL"), (1, "content", "arbitrary user task")):
            changed = copy.deepcopy(body)
            changed["messages"][slot][key] = value
            self.assertFalse(wire.valid_body(changed, rec, "initial"))
        config["epoch"] += 1
        self.assertNotEqual(wire.configuration(config)["revision"], rec["revision"])
        self.assertNotIn("credentialRevision", wire.canonical(body))

    def test_configuration_rejects_ambiguous_credentials_and_extra_fields(self):
        for change in ({"endpoint": "https://user:password@synthetic.invalid"}, {"endpoint": "https://synthetic.invalid/?query=secret"},
                       {"epoch": True}, {"maxOutputTokens": 513}, {"path": "SENTINEL"}, {"credentialRevision": "secret"}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                wire.configuration({**FIXTURE["configuration"], **change})

    def test_session_versions_shape_and_noncanonical_encoding(self):
        h = {"sessionVersion": wire.SESSION, **FIXTURE["binding"], "operation": "start", "sequence": 1, "payload": {}}
        self.assertEqual(wire.decode(wire.canonical(h)), h)
        for change in ({"sessionVersion": "local-agent-bridge-v1"}, {"sequence": True}, {"approved": True}, {"payload": {"budget": 99}}):
            with self.assertRaises(ValueError):
                wire.decode(wire.canonical({**h, **change}))
        raw = wire.canonical(h)
        for changed in (raw + " ", raw.replace('"sequence":1', '"sequence":1,"sequence":1'), raw.replace('"sequence":1', '"sequence":1.0')):
            with self.assertRaises(ValueError):
                wire.decode(changed)

    def test_provider_shaped_fake_parser_never_turns_text_into_success(self):
        self.assertEqual(parse_owned_response(response()), "tool")
        self.assertEqual(parse_owned_response(response(False)), "final")
        for change in ([], {"text": "success"}, {**response(), "extra": True}):
            with self.assertRaises(_Stop):
                parse_owned_response(change)


class ServiceTests(unittest.IsolatedAsyncioTestCase):
    async def test_done_phase_waits_for_shared_lock_cleanup(self):
        h = Harness()
        completed = asyncio.get_running_loop().create_future()
        completed.set_result(None)
        h.service.task = completed
        h.service.started = True
        self.assertTrue(h.lock.acquire(blocking=False))
        h.service.locked = True
        self.assertNotEqual(h.service.snapshot()["phase"], "done")
        self.assertTrue(h.service.snapshot()["busy"])
        h.lock.release()
        h.service.locked = False
        self.assertEqual(h.service.snapshot()["phase"], "done")

    async def test_normal_original_budget_and_single_delivery(self):
        h = Harness()
        self.assertEqual((await h.rpc("start"))["code"], "started")
        state = await h.drain()
        self.assertEqual((state["code"], state["calls"], state["reads"], state["requests"], state["receipts"], state["outstanding"]),
                         ("completed", 2, 1, 2, 2, 0))
        self.assertEqual([e["event"] for e in h.events], ["prepare", "take", "model_settled", "tool", "prepare", "take", "model_settled"])
        self.assertIs(h.service.budget, h.budget)
        self.assertEqual((await h.rpc("start"))["code"], "denied")
        self.assertEqual((await h.rpc("close"))["code"], "closed")

    async def test_preused_budget_has_no_reset(self):
        b = ComputerRunBudget(1, max_output_tokens=64)
        n = b.reserve([{"content": "prior"}], semantic=True)
        b.report_usage(n, USAGE)
        b.complete_request(n)
        h = Harness(budget=b)
        await h.rpc("start")
        state = await h.drain()
        self.assertEqual((state["requests"], state["receipts"]), (3, 3))
        self.assertEqual([e["payload"]["modelSequence"] for e in h.events if e["event"] == "prepare"], [2, 3])

    async def test_actual_shared_lock_blocks_other_callers_both_directions(self):
        for _channel in ("chat", "native", "owned-draft"):
            h = Harness()
            h.lock.acquire()
            self.assertEqual((await h.rpc("start"))["code"], "busy")
            self.assertEqual(h.budget.requests, 0)
            h.lock.release()
            await h.rpc("start")
            await h.drain("prepare")
            self.assertFalse(h.lock.acquire(blocking=False))
            await h.rpc("cancel")
            await h.service.task
            await asyncio.sleep(0)
            self.assertTrue(h.lock.acquire(blocking=False))
            h.lock.release()

    async def test_queue_dequeues_only_once_and_duplicate_reply_cannot_reexecute(self):
        h = Harness()
        await h.rpc("start")
        ev = await h.drain("prepare")
        self.assertIsNone((await h.rpc("next"))["payload"]["event"])
        r = h.event_reply(ev)
        self.assertEqual((await h.rpc("respond", {"reply": r}))["code"], "accepted")
        self.assertEqual((await h.rpc("state", {"eventId": ev["eventId"]}))["payload"]["accepted"], True)
        self.assertEqual((await h.rpc("respond", {"reply": r}))["code"], "denied")
        state = await h.drain()
        self.assertEqual(state["requests"], 2)

    async def test_stale_boot_sequence_and_old_v1_are_denied_without_reservation(self):
        h = Harness()
        packet = h.packet("start")
        packet["bootRef"] = "e" * 48
        self.assertEqual(wire.decode(await h.service.handle(wire.canonical(packet)), True)["code"], "denied")
        self.assertEqual(h.budget.requests, 0)
        packet["bootRef"] = FIXTURE["binding"]["bootRef"]
        raw = wire.canonical(packet)
        await h.service.handle(raw)
        self.assertEqual(wire.decode(await h.service.handle(raw), True)["code"], "denied")
        await h.rpc("cancel")
        await asyncio.gather(h.service.task, return_exceptions=True)
        await asyncio.sleep(0)
        self.assertEqual((h.service.snapshot()["code"], h.service.snapshot()["busy"], h.budget.requests), ("cancelled", False, 0))

    async def test_missing_usage_and_invalid_tool_stop_before_host(self):
        for usage in (None, {}, {"prompt_tokens": 2, "completion_tokens": 1}, {"prompt_tokens": 2, "completion_tokens": 1, "total_tokens": 9}):
            h = Harness()
            h.usage = usage
            await h.rpc("start")
            state = await h.drain()
            self.assertEqual((state["code"], state["calls"], state["reads"], state["requests"]), ("budget_exhausted", 1, 0, 1))
        h = Harness()
        h.reply_override = response()
        h.reply_override["choices"][0]["message"]["tool_calls"][0]["function"]["arguments"] = '{"path":"SENTINEL"}'
        await h.rpc("start")
        state = await h.drain()
        self.assertEqual((state["code"], state["receipts"], state["reads"]), ("arguments_invalid", 1, 0))

    async def test_early_final_never_claims_read(self):
        h = Harness()
        h.first_final = True
        await h.rpc("start")
        state = await h.drain()
        self.assertEqual((state["code"], state["calls"], state["reads"]), ("withheld", 1, 0))

    async def test_actual_daily_output_and_request_caps_are_never_refunded(self):
        for b, expected_reads in ((ComputerRunBudget(1, max_output_tokens=64, reported_total_limit=3), 0),
                                  (ComputerRunBudget(1, max_output_tokens=1), 0),
                                  (ComputerRunBudget(1, max_output_tokens=64, single_frame=True), 1)):
            h = Harness(budget=b)
            if b.max_output_tokens == 1:
                h.usage = {"prompt_tokens": 1, "completion_tokens": 2, "total_tokens": 3}
            await h.rpc("start")
            state = await h.drain()
            self.assertEqual((state["code"], state["calls"], state["reads"], state["requests"]), ("budget_exhausted", 1, expected_reads, 1))

    async def test_configuration_restore_and_deadline_changes_do_not_extend(self):
        for change, expected in ((lambda h: h.config.update(epoch=2), "config_changed"),
                                 (lambda h: setattr(h, "mono", 12.), "expired"),
                                 (lambda h: setattr(h, "wall", 999.), "expired")):
            h = Harness()
            async def hook():
                change(h)
            h.hook = hook
            await h.rpc("start")
            state = await h.drain()
            self.assertEqual((state["code"], state["reads"], state["calls"]), (expected, 0, 1))

    async def test_cancel_resistant_sender_keeps_real_lock_and_budget_busy(self):
        h = Harness()
        entered = asyncio.Event()
        async def hook():
            entered.set()
            try:
                await asyncio.sleep(10)
            except asyncio.CancelledError:
                await asyncio.sleep(.15)
        h.hook = hook
        await h.rpc("start")
        driver = asyncio.create_task(h.drain())
        await entered.wait()
        await h.rpc("cancel")
        state = (await h.rpc("state"))["payload"]
        self.assertEqual((state["busy"], state["outstanding"]), (True, 1))
        self.assertFalse(h.lock.acquire(blocking=False))
        final = await driver
        self.assertEqual((final["code"], final["busy"], final["outstanding"], final["reads"], final["receipts"]), ("cancelled", False, 0, 0, 1))
