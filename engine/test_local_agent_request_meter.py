"""Complete synthetic requests + original service/budget/append core, no real API."""
import asyncio
import copy
import gc
import hashlib
import json
from pathlib import Path
import threading
import unittest
import weakref
from unittest.mock import patch

from core import local_agent_request_meter as metering
from core import local_agent_runtime_contract as wire
from core.computer_run_budget import ComputerRunBudget
from core.local_agent_budget_service import create_service
from test_local_agent_append_ledger import Ports

ROOT = Path(__file__).resolve().parent.parent
FIXTURE = json.loads((ROOT/"scripts/fixtures/local-agent-session.fixture.json").read_text(encoding="utf-8"))


def actual_owned_prompt_tokens(body):
    # Independent fake provider's public test protocol, not the meter implementation.
    payload = json.dumps(body, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
    return len(payload)+4


class MeterHarness:
    def __init__(self, *, limit=50000, budget=None, ports=None, binding=None, attach=True):
        self.budget = budget or ComputerRunBudget(1, max_output_tokens=64)
        self.ports = ports or Ports()
        self.ports.b["binding"]["configuredLimit"] = limit
        self.ledger = self.ports.open()
        self.binding = binding or dict(runId="a"*48, bootRef="b"*48, generation=1)
        self.now, self.current = 1000, True
        self.meter = metering.create_request_meter(enabled=True, profile=metering.PROFILE,
            budget=self.budget, binding=self.binding, ledger=self.ledger, clock_ms=lambda:self.now)
        if attach:
            metering.bind_service_meter(self.meter, self.budget, self.binding, lambda:self.current)
        self.body = wire.message(dict(model=metering.MODEL), 64, "initial")

    def prepare(self, *, body=None, call_id="1"*48):
        return self.meter.prepare(self.body if body is None else body, call_id, expires_at_ms=31000)

    def reserve(self, **kwargs):
        claim = self.prepare(**kwargs)
        number = self.budget.reserve(self.body["messages"], semantic=True)
        self.meter.bind_reservation(claim, number)
        return claim

    def response(self, body=None, **usage):
        prompt = actual_owned_prompt_tokens(self.body if body is None else body)
        return dict(usage=dict(prompt_tokens=prompt, completion_tokens=1, total_tokens=prompt+1) | usage)


class RequestMeterTests(unittest.TestCase):
    def test_default_off_and_unsupported_real_profiles_have_zero_side_effect(self):
        self.assertIsNone(metering.create_request_meter())
        for value in (True, "deepseek-v3", "gpt-4", {}, None):
            with self.assertRaises(metering.RequestMeterError):
                metering.create_request_meter(enabled=True, profile=value)
        for value in (1, "true", None):
            with self.assertRaises(metering.RequestMeterError):
                metering.create_request_meter(enabled=value)

    def test_complete_body_bound_and_hash_match_independent_provider(self):
        h = MeterHarness(); claim = h.reserve()
        row = h.meter.snapshot()["requestsMetadata"][0]
        raw = wire.canonical(h.body).encode("utf-8")
        self.assertEqual(row["bodyHash"], hashlib.sha256(raw).hexdigest())
        self.assertEqual(row["inputBound"], actual_owned_prompt_tokens(h.body))
        self.assertGreater(row["inputBound"], len(wire.canonical(h.body["messages"]).encode()))
        self.assertEqual(h.ledger.snapshot()["reservedTokens"], row["inputBound"]+64)
        h.meter.before_dispatch(claim, 1, h.body)
        h.meter.observe_usage(claim, h.response()); h.meter.finish(claim, completed=True)
        self.assertTrue(h.meter.snapshot()["requestsMetadata"][0]["finished"])
        self.assertFalse(h.meter.snapshot()["productionMeteringVerified"])

    def test_unicode_empty_history_and_tool_schema_are_included(self):
        h = MeterHarness()
        bodies = []
        for content in ("", "你好，鲸鱼娘。", "A\U0001f433\u0301\n\t\"\\"):
            body = copy.deepcopy(h.body); body["messages"] += [{"role":"assistant", "content":content}]
            body["tools"][0]["function"]["description"] = content*3
            bodies.append(body)
        for body in bodies:
            raw, bound, _ = metering._measure(body)
            self.assertEqual(bound, actual_owned_prompt_tokens(body))
            self.assertEqual(len(raw)+4, bound)
        self.assertGreater(metering._measure(bodies[1])[1], len(wire.canonical(bodies[1]))+4)

    def test_nested_tools_change_hash_and_bound(self):
        body = MeterHarness().body
        first = metering._measure(body)
        body["tools"][0]["function"]["parameters"]["properties"]["nested"] = {
            "type":"object", "properties":{"text":{"type":"string", "description":"owned"}}}
        second = metering._measure(body)
        self.assertNotEqual(first[2], second[2]); self.assertGreater(second[1], first[1])

    def test_unknown_fields_models_images_or_invalid_types_refused(self):
        original = MeterHarness().body
        variants = [original | {"temperature":0}, original | {"model":"deepseek-real"},
            original | {"stream":True}, original | {"max_tokens":True}, original | {"tools":{}},
            original | {"messages":[{"role":"user", "content":[{"type":"image_url"}]}]},
            original | {"messages":[{"role":"user", "content":"owned", "secret":"no"}]},
            original | {"messages":[{"role":"tool", "content":"owned"}]}]
        for body in variants:
            with self.assertRaises(metering.RequestMeterError):
                metering._measure(body)

    def test_wire_capacity_depth_and_surrogate_fail_without_reservation(self):
        h = MeterHarness()
        cases = [h.body | {"messages":[{"role":"user", "content":"x"*17000}]},
                 h.body | {"messages":[{"role":"user", "content":"\ud800"}]},
                 h.body | {"tools":[{}]*9}]
        nested = {}; nested["loop"] = nested; cases.append(h.body | {"tools":[nested]})
        for body in cases:
            with self.assertRaises(metering.RequestMeterError):
                h.prepare(body=body)
        self.assertEqual((h.budget.requests, h.ledger.snapshot()["reservedTokens"]), (0, 0))

    def test_original_budget_and_binding_not_replaceable(self):
        h = MeterHarness(attach=False)
        with self.assertRaises(metering.RequestMeterError):
            metering.bind_service_meter(h.meter, ComputerRunBudget(1), h.binding, lambda:True)
        with self.assertRaises(metering.RequestMeterError):
            metering.bind_service_meter(h.meter, h.budget, h.binding | {"generation":2}, lambda:True)
        metering.bind_service_meter(h.meter, h.budget, h.binding, lambda:True)
        with self.assertRaises(metering.RequestMeterError):
            metering.bind_service_meter(h.meter, h.budget, h.binding, lambda:True)

    def test_rewrapping_original_budget_after_stop_denied(self):
        h = MeterHarness(); h.meter.revoke()
        with self.assertRaises(metering.RequestMeterError):
            metering.create_request_meter(enabled=True, profile=metering.PROFILE, budget=h.budget,
                binding=h.binding, ledger=h.ledger, clock_ms=lambda:1000)

    def test_registry_does_not_retain_dead_parent_budget(self):
        budget = ComputerRunBudget(1, max_output_tokens=64); ports = Ports(); ledger = ports.open()
        binding = dict(runId="a"*48, bootRef="b"*48, generation=1)
        meter = metering.create_request_meter(enabled=True, profile=metering.PROFILE, budget=budget,
            binding=binding, ledger=ledger, clock_ms=lambda:1000)
        budget_ref, meter_ref = weakref.ref(budget), weakref.ref(meter)
        del meter, budget; gc.collect()
        self.assertIsNone(meter_ref()); self.assertIsNone(budget_ref())

    def test_output_change_and_expired_prepare_do_not_write(self):
        h = MeterHarness()
        with self.assertRaises(metering.RequestMeterError):
            h.prepare(body=h.body | {"max_tokens":65})
        with self.assertRaises(metering.RequestMeterError):
            h.meter.prepare(h.body, "1"*48, expires_at_ms=1000)
        self.assertEqual(h.ports.writes, 1)  # only original ledger genesis

    def test_body_or_output_mutation_before_dispatch_has_zero_intent(self):
        for field in ("messages", "tools", "max_tokens", "model"):
            h = MeterHarness(); claim = h.reserve(); body = copy.deepcopy(h.body)
            if field == "messages": body[field][1]["content"] += "changed"
            elif field == "tools": body[field][0]["function"]["description"] += "changed"
            elif field == "max_tokens": body[field] += 1
            else: body[field] += "changed"
            with self.assertRaises(metering.RequestMeterError):
                h.meter.before_dispatch(claim, 1, body)
            h.meter.finish(claim, completed=False)
            self.assertEqual(h.ledger.snapshot()["reservedTokens"], 0)
            self.assertFalse(h.meter.snapshot()["requestsMetadata"][0]["dispatched"])
            self.assertEqual(h.budget.requests, 1)  # original slot is never refunded

    def test_same_call_or_copied_claim_cannot_replay(self):
        h = MeterHarness(); claim = h.reserve()
        with self.assertRaises(metering.RequestMeterError): h.prepare()
        with self.assertRaises(metering.RequestMeterError): h.meter.before_dispatch(object(), 1, h.body)
        h.meter.before_dispatch(claim, 1, h.body)
        with self.assertRaises(metering.RequestMeterError): h.meter.before_dispatch(claim, 1, h.body)
        self.assertEqual(h.ledger.snapshot()["sequence"], 3)

    def test_usage_missing_underreported_total_or_breached_bound_stop(self):
        for mutate in (dict(prompt_tokens=True), dict(completion_tokens=65), dict(prompt_tokens=99999),
                       dict(total_tokens=0)):
            h = MeterHarness(); claim = h.reserve(); h.meter.before_dispatch(claim, 1, h.body)
            with self.assertRaises(metering.RequestMeterError):
                h.meter.observe_usage(claim, h.response(**mutate))
            h.meter.finish(claim, completed=False)
            self.assertTrue(h.ledger.snapshot()["usageUnknown"])
            self.assertGreater(h.ledger.snapshot()["reservedTokens"], 64)

    def test_actual_byte_count_receipt_not_character_count(self):
        h = MeterHarness(); body = copy.deepcopy(h.body); body["messages"][1]["content"] = "鲸鱼娘"*5
        claim = h.prepare(body=body); number = h.budget.reserve(body["messages"], semantic=True)
        h.meter.bind_reservation(claim, number); h.meter.before_dispatch(claim, number, body)
        h.meter.observe_usage(claim, h.response(body)); h.meter.finish(claim, completed=True)
        self.assertFalse(h.meter.snapshot()["reservationUnknown"])

    def test_source_loss_after_reserve_keeps_hold_zero_parent_slots(self):
        h = MeterHarness(); h.ports.hook = lambda event:setattr(h, "current", False)
        with self.assertRaises(metering.RequestMeterError): h.prepare()
        self.assertEqual(h.budget.requests, 0)
        self.assertGreater(h.ledger.snapshot()["reservedTokens"], 64)
        self.assertTrue(h.meter.snapshot()["reservationUnknown"])

    def test_intent_ack_loss_keeps_hold_and_does_not_cancel_or_retry(self):
        h = MeterHarness(); claim = h.reserve(); h.ports.fault = "advance_after"
        with self.assertRaises(metering.RequestMeterError): h.meter.before_dispatch(claim, 1, h.body)
        writes = h.ports.writes
        h.ports.fault = None; h.meter.finish(claim, completed=False)
        self.assertEqual(h.ports.writes, writes)
        self.assertTrue(h.meter.snapshot()["reservationUnknown"])
        self.assertGreater(h.ledger.snapshot()["reservedTokens"], 64)

    def test_cancellation_after_intent_cannot_refund(self):
        h = MeterHarness(); claim = h.reserve(); h.meter.before_dispatch(claim, 1, h.body)
        held = h.ledger.snapshot()["reservedTokens"]
        h.meter.revoke(); h.meter.finish(claim, completed=False); h.meter.finish(claim, completed=False)
        self.assertEqual(h.ledger.snapshot()["reservedTokens"], held)
        self.assertTrue(h.ledger.snapshot()["usageUnknown"])

    def test_counter_budget_limits_and_clock_changes_fail_closed(self):
        for mutate in (lambda h:setattr(h.budget, "max_output_tokens", 65),
                       lambda h:setattr(h, "now", 999), lambda h:setattr(h, "current", False)):
            h = MeterHarness(); claim = h.reserve(); mutate(h)
            with self.assertRaises(metering.RequestMeterError): h.meter.before_dispatch(claim, 1, h.body)
            self.assertEqual(h.ledger.snapshot()["sequence"], 2)

    def test_two_parents_share_one_metadata_limit(self):
        body = wire.message(dict(model=metering.MODEL), 64, "initial")
        first = MeterHarness(limit=actual_owned_prompt_tokens(body)+64); second_budget = ComputerRunBudget(1, max_output_tokens=64)
        second_binding = dict(runId="c"*48, bootRef="d"*48, generation=1)
        second = metering.create_request_meter(enabled=True, profile=metering.PROFILE, budget=second_budget,
            binding=second_binding, ledger=first.ledger, clock_ms=lambda:1000)
        metering.bind_service_meter(second, second_budget, second_binding, lambda:True)
        first.prepare()
        with self.assertRaises(metering.RequestMeterError): second.prepare(first.body, "2"*48, expires_at_ms=31000)
        self.assertEqual(first.budget.requests+second_budget.requests, 0)
        self.assertFalse(second.snapshot()["globalHardLimitGuaranteed"])

    def test_boolean_number_cannot_alias_original_integer_reservation(self):
        h = MeterHarness(); claim = h.reserve()
        with self.assertRaises(metering.RequestMeterError):
            h.meter.before_dispatch(claim, True, h.body)
        self.assertEqual(h.ledger.snapshot()["sequence"], 2)

    def test_boolean_generation_cannot_alias_original_binding(self):
        h = MeterHarness(attach=False)
        with self.assertRaises(metering.RequestMeterError):
            metering.bind_service_meter(h.meter, h.budget, h.binding | {"generation":True}, lambda:True)

    def test_body_mutation_during_intent_source_io_cannot_pass_final_guard(self):
        h = MeterHarness(); claim = h.reserve()
        h.ports.hook = lambda event:h.body["messages"][1].update(content="changed during intent IO")
        with self.assertRaises(metering.RequestMeterError):
            h.meter.before_dispatch(claim, 1, h.body)

    def test_dispatch_payload_is_a_fresh_copy_of_pinned_canonical_body(self):
        h = MeterHarness(); claim = h.reserve(); h.meter.before_dispatch(claim, 1, h.body)
        first = h.meter.dispatch_body(claim, 1, h.body)
        first["messages"][1]["content"] = "changed by fake caller"
        second = h.meter.dispatch_body(claim, 1, h.body)
        self.assertEqual(second, h.body); self.assertIsNot(second, h.body)


class ServiceHarness:
    def __init__(self, *, limit=50000, model=metering.MODEL):
        self.config = copy.deepcopy(FIXTURE["configuration"]); self.config["model"] = model
        self.budget = ComputerRunBudget(1, max_output_tokens=64)
        self.config["dailyLimit"] = None
        self.binding = dict(runId="a"*48, bootRef="b"*48, generation=1)
        self.lock, self.mono, self.wall, self.sequence = threading.Lock(), 1., 1000., 0
        self.ports = Ports(); self.ports.b["binding"]["configuredLimit"] = limit
        self.ledger = self.ports.open(); self.calls, self.bodies, self.hook = 0, [], None
        self.usage_change = {}
        self.meter = metering.create_request_meter(enabled=True, profile=metering.PROFILE, budget=self.budget,
            binding=self.binding, ledger=self.ledger, clock_ms=lambda:int(self.mono*1000))
        self.service = create_service(enabled=True, budget=self.budget, binding=self.binding,
            configuration=lambda:self.config, model_call=self.model, shared_lock=self.lock,
            expires_at_ms=1030000, remaining_ms=30000, clock=lambda:self.mono, wall=lambda:self.wall,
            request_meter=self.meter)

    async def model(self, body):
        self.calls += 1; self.bodies.append(copy.deepcopy(body))
        if self.hook: await self.hook(body)
        prompt = actual_owned_prompt_tokens(body)
        return dict(usage=dict(prompt_tokens=prompt, completion_tokens=1, total_tokens=prompt+1) | self.usage_change)

    def payload(self, number=1):
        recipient = wire.configuration(self.config)
        phase = "initial" if number == 1 else "result"
        return dict(callId=str(number)*48, phase=phase, messageVersion=wire.MESSAGE, recipient=recipient,
            body=wire.message(recipient, 64, phase), expiresAtMs=1030000, remainingMs=30000)

    async def rpc(self, operation, payload=None):
        self.sequence += 1
        return json.loads(await self.service.handle(wire.canonical(dict(portVersion=wire.VERSION, **self.binding,
            sequence=self.sequence, operation=operation, payload=payload or {}))))

    async def settled(self, number=1):
        for _ in range(100):
            state = (await self.rpc("state", dict(callId=str(number)*48)))["payload"]
            if state["stage"] == "settled": return state
            await asyncio.sleep(.002)
        raise AssertionError("owned sender did not settle")


class MeteredServiceTests(unittest.IsolatedAsyncioTestCase):
    async def test_failed_daily_constructor_does_not_bind_meter_to_partial_service(self):
        h = MeterHarness(attach=False); config = copy.deepcopy(FIXTURE["configuration"])
        config.update(model=metering.MODEL, dailyLimit=None)
        async def forbidden(body): self.fail("constructor failure must never call sender")
        with self.assertRaises(wire.PortError):
            create_service(enabled=True, budget=h.budget, binding=h.binding, configuration=lambda:config,
                model_call=forbidden, shared_lock=threading.Lock(), expires_at_ms=1030000, remaining_ms=30000,
                clock=lambda:1., wall=lambda:1000., daily_guard=object(), daily_ticket=object(), request_meter=h.meter)
        self.assertIsNone(h.meter._guard_source)
        self.assertEqual((h.budget.requests, h.ledger.snapshot()["reservedTokens"]), (0, 0))

    async def test_two_calls_use_original_slots_full_bound_and_same_body(self):
        h = ServiceHarness()
        for number in (1, 2):
            self.assertEqual((await h.rpc("execute", h.payload(number)))["code"], "accepted")
            self.assertEqual((await h.settled(number))["code"], "model_settled")
        self.assertEqual((h.calls, h.budget.requests), (2, 2))
        self.assertEqual(h.service.snapshot()["budget"]["usageReceiptsReceived"], 2)
        self.assertEqual(h.ledger.snapshot()["reservedTokens"], sum(actual_owned_prompt_tokens(body)+64 for body in h.bodies))
        self.assertFalse(h.lock.locked())
        self.assertTrue(await h.service.shutdown())

    async def test_unknown_model_is_not_counted_as_known_profile(self):
        h = ServiceHarness(model="deepseek-real")
        self.assertEqual((await h.rpc("execute", h.payload()))["code"], "meter_unavailable")
        self.assertEqual((h.calls, h.budget.requests, h.ledger.snapshot()["reservedTokens"]), (0, 0, 0))
        self.assertEqual(h.service.snapshot()["meterCode"], "meter_request_unproven")
        self.assertFalse(h.lock.locked()); self.assertTrue(await h.service.shutdown())

    async def test_global_limit_denies_before_original_slot_and_sender(self):
        h = ServiceHarness(limit=100)
        await h.rpc("execute", h.payload())
        self.assertEqual((h.calls, h.budget.requests), (0, 0))
        self.assertEqual(h.service.snapshot()["meterCode"], "meter_reservation_unavailable")
        self.assertFalse(h.lock.locked()); self.assertTrue(await h.service.shutdown())

    async def test_original_budget_exhaustion_cancels_proven_unsent_hold_only(self):
        h = ServiceHarness(); h.budget.requests = h.budget.max_requests
        h.service._expected_requests = h.meter._expected = h.budget.requests
        await h.rpc("execute", h.payload())
        self.assertEqual(h.calls, 0); self.assertEqual(h.ledger.snapshot()["reservedTokens"], 0)
        self.assertEqual(h.budget.requests, h.budget.max_requests)
        self.assertTrue(await h.service.shutdown())

    async def test_payload_change_has_zero_count_reserve_and_sender(self):
        h = ServiceHarness(); payload = h.payload(); payload["body"]["tools"][0]["function"]["description"] += "changed"
        self.assertEqual((await h.rpc("execute", payload))["code"], "denied")
        self.assertEqual((h.meter.snapshot()["requests"], h.calls, h.budget.requests), (0, 0, 0))
        self.assertTrue(await h.service.shutdown())

    async def test_configuration_change_in_global_reserve_stops_before_slot(self):
        h = ServiceHarness(); h.ports.hook = lambda event:h.config.update(policyRevision="changed")
        await h.rpc("execute", h.payload())
        self.assertEqual((h.calls, h.budget.requests), (0, 0))
        self.assertGreater(h.ledger.snapshot()["reservedTokens"], 64)
        self.assertTrue(h.meter.snapshot()["reservationUnknown"])
        self.assertTrue(await h.service.shutdown())

    async def test_cancel_after_acceptance_before_worker_has_zero_sender(self):
        h = ServiceHarness(); await h.rpc("execute", h.payload()); await h.rpc("cancel")
        await h.settled()
        self.assertEqual((h.calls, h.budget.requests), (0, 1))
        self.assertEqual(h.ledger.snapshot()["reservedTokens"], 0)
        self.assertTrue(await h.service.shutdown())

    async def test_actual_fake_sender_ack_loss_marks_unknown_without_retry(self):
        h = ServiceHarness()
        async def lost(body): raise OSError("PRIVATE_RAW ACK lost after owned fake sender")
        h.hook = lost
        await h.rpc("execute", h.payload()); state = await h.settled()
        self.assertEqual((h.calls, h.budget.requests), (1, 1))
        self.assertTrue(state["deliveryUnknown"])
        self.assertTrue(h.ledger.snapshot()["usageUnknown"])
        self.assertGreater(h.ledger.snapshot()["reservedTokens"], 64)
        await h.rpc("execute", h.payload(2)); self.assertEqual(h.calls, 1)
        self.assertTrue(await h.service.shutdown())

    async def test_receipt_over_bound_keeps_original_receipt_and_stops(self):
        h = ServiceHarness(); h.usage_change = dict(prompt_tokens=99999, total_tokens=100000)
        await h.rpc("execute", h.payload()); state = await h.settled()
        self.assertEqual(state["usageState"], "invalid")
        self.assertEqual(h.budget.snapshot()["reportedPromptTokens"], 99999)
        self.assertEqual(h.service.snapshot()["meterCode"], "meter_usage_outside_bound")
        self.assertTrue(h.ledger.snapshot()["usageUnknown"])
        self.assertTrue(await h.service.shutdown())

    async def test_cancel_resistant_sender_keeps_lock_until_actual_return(self):
        h = ServiceHarness(); entered, release = asyncio.Event(), asyncio.Event()
        async def stubborn(body):
            entered.set()
            try: await release.wait()
            except asyncio.CancelledError: await release.wait()
        h.hook = stubborn
        await h.rpc("execute", h.payload()); await entered.wait(); await h.rpc("cancel")
        self.assertFalse(await h.service.shutdown())
        self.assertTrue(h.lock.locked()); self.assertEqual(h.budget.snapshot()["modelCallsOutstanding"], 1)
        release.set(); await h.settled()
        self.assertFalse(h.lock.locked()); self.assertTrue(h.ledger.snapshot()["usageUnknown"])
        self.assertTrue(await h.service.shutdown())

    async def test_source_change_after_original_slot_has_no_phantom_outstanding_call(self):
        h = ServiceHarness(); original = h.budget.reserve
        def reserve_then_change(*args, **kwargs):
            number = original(*args, **kwargs)
            h.config["policyRevision"] = "changed"
            return number
        with patch.object(h.budget, "reserve", side_effect=reserve_then_change):
            await h.rpc("execute", h.payload())
        self.assertEqual((h.calls, h.budget.requests), (0, 1))
        self.assertEqual(h.budget.snapshot()["modelCallsOutstanding"], 0)
        self.assertEqual(h.ledger.snapshot()["reservedTokens"], 0)
        self.assertFalse(h.lock.locked())
        self.assertTrue(await h.service.shutdown())

    async def test_body_change_after_intent_before_sender_has_zero_sender_calls(self):
        h = ServiceHarness(); original = h.meter.before_dispatch
        def dispatch_then_change(claim, number, body):
            original(claim, number, body)
            body["messages"][1]["content"] += "late change"
        with patch.object(h.meter, "before_dispatch", side_effect=dispatch_then_change):
            await h.rpc("execute", h.payload()); await h.settled()
        self.assertEqual(h.calls, 0)
        self.assertTrue(h.ledger.snapshot()["usageUnknown"])
        self.assertTrue(await h.service.shutdown())

    async def test_original_slot_cleanup_failure_is_not_closed_or_unlocked(self):
        h = ServiceHarness(); original = h.budget.reserve
        def reserve_then_change(*args, **kwargs):
            number = original(*args, **kwargs); h.config["policyRevision"] = "changed"; return number
        with patch.object(h.budget, "reserve", side_effect=reserve_then_change), patch.object(h.budget,
                "complete_request", side_effect=ValueError("OWNED close source failed")):
            await h.rpc("execute", h.payload())
        self.assertEqual(h.calls, 0); self.assertTrue(h.service.snapshot()["cleanupFailed"])
        self.assertFalse(await h.service.shutdown()); self.assertTrue(h.lock.locked())
        self.assertEqual(h.budget.snapshot()["modelCallsOutstanding"], 1)
        h.lock.release()  # fixture disposal only; original service still records cleanup failure


if __name__ == "__main__":
    unittest.main()
