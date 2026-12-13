"""D1 + original service, owned clocks/readers and fake sender only."""
import asyncio
import copy
import threading
import unittest

from core import local_agent_runtime_contract as wire
from core.computer_run_budget import ComputerRunBudget
from core.local_agent_budget_service import create_service
from core.local_agent_daily_guard import create_daily_guard, bind_service
from test_local_agent_budget_service import Harness, FIXTURE, USAGE


class DailyHarness(Harness):
    def __init__(self, *, configured=100, used=10, preused=False):
        self.now = 1000
        self.value = {"configuredDailyLimit": configured, "usageDay": "2026-10-28", "observedDailyUsed": used,
            "unknownUsage": False, "sampleMonotonicMs": self.now, "policyRevision": FIXTURE["configuration"]["policyRevision"],
            "networkRevision": FIXTURE["configuration"]["networkRevision"], "localMaxOutputTokens": 64}
        self.reads = 0
        self.source_error = False
        self.source_hook = None
        self.unwritten_late_usage = 0
        self.guard = create_daily_guard(enabled=True, source=self.source, clock=lambda: self.now)
        self.ticket, remaining = self.guard.prepare()
        self.budget = ComputerRunBudget(1, max_output_tokens=64, reported_total_limit=remaining)
        if preused:
            number = self.budget.reserve([{"content": "owned prior usage"}], semantic=True)
            self.budget.report_usage(number, USAGE)
            self.budget.complete_request(number)
        self.guard.bind(self.ticket, self.budget)
        self.config = copy.deepcopy(FIXTURE["configuration"])
        self.config["dailyLimit"] = remaining
        self.pin = copy.deepcopy(self.config)
        self.lock = threading.Lock()
        self.mono, self.wall, self.calls, self.seq = 1., 1000., 0, 0
        self.usage, self.hook, self.fail_config = USAGE, None, False
        self.binding = {"runId": "a" * 48, "bootRef": "b" * 48, "generation": 1}
        self.service = create_service(enabled=True, budget=self.budget, binding=self.binding, configuration=self.configuration,
            model_call=self.model, shared_lock=self.lock, expires_at_ms=1030000, remaining_ms=30000,
            clock=lambda: self.mono, wall=lambda: self.wall, daily_guard=self.guard, daily_ticket=self.ticket)

    def source(self):
        self.reads += 1
        if self.source_error:
            raise ValueError("owned source failure")
        if self.source_hook:
            self.source_hook()
        return self.value

    async def model(self, body):
        original_day = self.value["usageDay"]
        result = await super().model(body)
        if self.usage is not None and set(self.usage) == set(USAGE) and self.usage == USAGE:
            if self.value["usageDay"] == original_day:
                self.value["observedDailyUsed"] += 3  # owned source, not a production usage writer
            else:
                self.unwritten_late_usage += 3  # D3 global attribution is deliberately not implemented
        return result


class DailyServiceTests(unittest.IsolatedAsyncioTestCase):
    async def test_two_calls_keep_original_snapshot_and_check_their_own_reservations(self):
        h = DailyHarness()
        before = wire.configuration(h.config)
        for number in (1, 2):
            self.assertEqual((await h.rpc("execute", h.payload(number)))["code"], "accepted")
            self.assertEqual((await h.finish_call(number))["code"], "model_settled")
        self.assertIs(h.service.budget, h.budget)
        self.assertEqual((h.calls, h.budget.requests), (2, 2))
        self.assertEqual(h.budget.reported_total_limit, 90)
        self.assertEqual(h.value["observedDailyUsed"], 16)
        self.assertEqual(wire.configuration(h.config), before)
        self.assertEqual(h.budget.snapshot()["usageReceiptsReceived"], 2)
        self.assertFalse(h.lock.locked())
        await h.close()

    async def test_preused_ledger_and_unlimited_daily_limit_keep_their_original_caps(self):
        for configured in (100, 0):
            with self.subTest(configured=configured):
                h = DailyHarness(configured=configured, preused=True)
                for number in (1, 2):
                    await h.rpc("execute", h.payload(number))
                    self.assertEqual((await h.finish_call(number))["code"], "model_settled")
                self.assertEqual((h.calls, h.budget.requests), (2, 3))
                self.assertEqual(h.budget.snapshot()["usageReceiptsReceived"], 3)
                self.assertEqual(h.budget.reported_total_limit, 90 if configured else None)
                self.assertFalse(h.service.snapshot()["globalReservationGuaranteed"])
                await h.close()

    async def test_precheck_exhaustion_consumes_no_new_request_and_never_revives(self):
        h = DailyHarness()
        h.value["observedDailyUsed"] = 100
        self.assertEqual((await h.rpc("execute", h.payload()))["code"], "budget_exhausted")
        self.assertEqual(h.service.snapshot()["dailyCode"], "daily_exhausted")
        h.value["observedDailyUsed"] = 10
        self.assertEqual((await h.rpc("execute", h.payload()))["code"], "budget_exhausted")
        self.assertEqual((h.calls, h.budget.requests), (0, 0))
        self.assertFalse(h.lock.locked())
        await h.close()

    async def test_consumer_between_reserve_and_sender_stops_with_original_reservation_retained(self):
        h = DailyHarness()
        self.assertEqual((await h.rpc("execute", h.payload()))["code"], "accepted")
        h.value["observedDailyUsed"] = 100  # before the worker's first event-loop turn
        first = await h.finish_call()
        self.assertEqual(first["code"], "budget_exhausted")
        self.assertEqual(h.service.snapshot()["dailyCode"], "daily_exhausted")
        self.assertEqual((h.calls, h.budget.requests), (0, 1))
        self.assertFalse(first["deliveryUnknown"])
        self.assertEqual(h.budget.snapshot()["modelCallsOutstanding"], 0)
        self.assertFalse(h.lock.locked())
        await h.close()

    async def test_other_consumer_after_first_call_stops_result_without_changing_pin(self):
        h = DailyHarness()
        pin = wire.configuration(h.config)
        await h.rpc("execute", h.payload())
        self.assertEqual((await h.finish_call())["code"], "model_settled")
        h.value["observedDailyUsed"] = 100
        self.assertEqual((await h.rpc("execute", h.payload(2)))["code"], "budget_exhausted")
        self.assertEqual((h.calls, h.budget.requests), (1, 1))
        self.assertEqual(wire.configuration(h.config), pin)
        self.assertFalse(h.lock.locked())
        await h.close()

    async def test_policy_day_and_output_change_at_either_check_never_send(self):
        for after_reserve in (False, True):
            for key, bad in (("usageDay", "2026-10-29"), ("configuredDailyLimit", 200),
                             ("policyRevision", "changed"), ("networkRevision", "changed"), ("localMaxOutputTokens", 128)):
                with self.subTest(after_reserve=after_reserve, key=key):
                    h = DailyHarness()
                    old = h.value[key]
                    if after_reserve:
                        await h.rpc("execute", h.payload())
                    h.value[key] = bad
                    result = await h.finish_call() if after_reserve else await h.rpc("execute", h.payload())
                    self.assertEqual(result["code"], "configuration_changed")
                    self.assertEqual(h.service.snapshot()["dailyCode"], "daily_policy_changed")
                    h.value[key] = old
                    self.assertEqual((await h.rpc("execute", h.payload(2) if after_reserve else h.payload()))["code"], "configuration_changed")
                    self.assertEqual((h.calls, h.budget.requests), (0, int(after_reserve)))
                    self.assertEqual(h.budget.reported_total_limit, 90)
                    self.assertFalse(h.lock.locked())
                    await h.close()

    async def test_reader_failure_unknown_stale_and_rollback_stop_at_both_checks(self):
        for after_reserve in (False, True):
            for mode in ("failure", "unknown", "stale", "clock", "sample", "used", "invalid"):
                with self.subTest(after_reserve=after_reserve, mode=mode):
                    h = DailyHarness(configured=0)
                    if after_reserve:
                        await h.rpc("execute", h.payload())
                    if mode == "failure":
                        h.source_error = True
                    elif mode == "unknown":
                        h.value["unknownUsage"] = True
                    elif mode == "stale":
                        h.now += 1001
                    elif mode == "clock":
                        h.now -= 1
                    elif mode == "sample":
                        h.value["sampleMonotonicMs"] -= 1
                    elif mode == "used":
                        h.value["observedDailyUsed"] -= 1
                    else:
                        h.value["observedDailyUsed"] = True
                    result = await h.finish_call() if after_reserve else await h.rpc("execute", h.payload())
                    self.assertEqual(result["code"], "configuration_unavailable")
                    self.assertEqual(h.service.snapshot()["dailyCode"], "daily_source_unavailable")
                    self.assertNotIn("owned source failure", wire.canonical(h.service.snapshot()))
                    self.assertEqual((h.calls, h.budget.requests), (0, int(after_reserve)))
                    self.assertFalse(h.lock.locked())
                    await h.close()

    async def test_other_outstanding_or_receipt_cannot_hide_behind_own_reservation(self):
        for mode in ("other_outstanding", "other_completed", "unexpected_receipt", "own_completed"):
            with self.subTest(mode=mode):
                h = DailyHarness()
                await h.rpc("execute", h.payload())
                if mode.startswith("other"):
                    number = h.budget.reserve([{"content": "another owned request"}], semantic=True)
                    if mode == "other_completed":
                        h.budget.report_usage(number, USAGE)
                        h.budget.complete_request(number)
                elif mode == "unexpected_receipt":
                    h.budget.report_usage(1, USAGE)
                else:
                    h.budget.complete_request(1)
                state = await h.finish_call()
                self.assertEqual(h.calls, 0)
                self.assertIn(state["code"], {"budget_exhausted", "configuration_unavailable"})
                if mode == "unexpected_receipt":
                    self.assertNotEqual(h.service.snapshot()["dailyCode"], "ready")
                # Keep foreign outstanding visible, do not synthesize its receipt.
                self.assertEqual(h.budget.snapshot()["modelCallsOutstanding"], int(mode == "other_outstanding"))
                await h.close()

    async def test_missing_or_inconsistent_usage_stops_even_unlimited(self):
        for usage in (None, {}, {"prompt_tokens": 2, "completion_tokens": 1, "total_tokens": 99}):
            h = DailyHarness(configured=0)
            h.usage = usage
            await h.rpc("execute", h.payload())
            self.assertEqual((await h.finish_call())["code"], "budget_exhausted")
            self.assertEqual((await h.rpc("execute", h.payload(2)))["code"], "budget_exhausted")
            self.assertEqual((h.calls, h.budget.requests), (1, 1))
            self.assertEqual(h.budget.snapshot()["usageReceiptsReceived"], 1)
            self.assertFalse(h.lock.locked())
            await h.close()

    async def test_original_frozen_cap_stops_when_global_source_has_not_caught_up(self):
        h = DailyHarness(configured=13)
        await h.rpc("execute", h.payload())
        self.assertEqual((await h.finish_call())["code"], "budget_exhausted")
        self.assertEqual((h.calls, h.budget.requests), (1, 1))
        self.assertEqual(h.budget.reported_total_limit, 3)
        self.assertEqual(h.budget.snapshot()["reportedTotalTokensLowerBound"], 3)
        await h.close()

    async def test_cancel_resistance_and_cross_day_late_usage_stay_on_original_ledger(self):
        h = DailyHarness()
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
        h.value["usageDay"] = "2026-10-29"
        self.assertEqual((await h.rpc("cancel"))["code"], "pending")
        self.assertTrue(h.lock.locked())
        self.assertEqual(h.budget.snapshot()["modelCallsOutstanding"], 1)
        release.set()
        result = await h.finish_call()
        self.assertEqual((result["code"], result["usageState"]), ("cancelled", "valid"))
        self.assertEqual(h.budget.snapshot()["reportedTotalTokensLowerBound"], 3)
        self.assertEqual(h.budget.snapshot()["usageReceiptsReceived"], 1)
        self.assertEqual(h.budget.reported_total_limit, 90)
        self.assertEqual((h.calls, h.budget.requests), (1, 1))
        self.assertEqual(h.value["observedDailyUsed"], 10)
        self.assertEqual(h.unwritten_late_usage, 3)
        self.assertFalse(h.lock.locked())
        await h.close()

    async def test_cancel_before_sender_preserves_reservation_with_zero_send(self):
        h = DailyHarness()
        await h.rpc("execute", h.payload())
        await h.rpc("cancel")
        self.assertEqual((await h.finish_call())["code"], "cancelled")
        self.assertEqual((h.calls, h.budget.requests), (0, 1))
        self.assertEqual(h.budget.snapshot()["modelCallsOutstanding"], 0)
        await h.close()

    async def test_source_side_effect_cannot_renew_parent_deadline_or_pin(self):
        for mode in ("deadline", "pin"):
            h = DailyHarness()
            def change():
                if mode == "deadline":
                    h.mono += 30
                else:
                    h.config["epoch"] += 1
            h.source_hook = change
            self.assertEqual((await h.rpc("execute", h.payload()))["code"], "expired" if mode == "deadline" else "configuration_changed")
            self.assertEqual((h.calls, h.budget.requests), (0, 0))
            self.assertFalse(h.lock.locked())
            await h.close()

    async def test_default_off_does_not_touch_daily_ports_and_old_service_shape_is_unchanged(self):
        class Bomb:
            def __getattribute__(self, name):
                raise AssertionError("disabled daily port read")
        self.assertIsNone(create_service(daily_guard=Bomb(), daily_ticket=Bomb()))
        h = Harness()
        self.assertNotIn("dailyCode", h.service.snapshot())
        self.assertNotIn("globalReservationGuaranteed", h.service.snapshot())
        await h.rpc("execute", h.payload())
        self.assertEqual((await h.finish_call())["code"], "model_settled")
        await h.close()


class DailyClaimTests(unittest.TestCase):
    def make(self):
        value = {"configuredDailyLimit": 100, "usageDay": "2026-10-28", "observedDailyUsed": 10,
            "unknownUsage": False, "sampleMonotonicMs": 1000, "policyRevision": "p", "networkRevision": "n", "localMaxOutputTokens": 64}
        guard = create_daily_guard(enabled=True, source=lambda: value, clock=lambda: 1000)
        ticket, remaining = guard.prepare()
        budget = ComputerRunBudget(1, max_output_tokens=64, reported_total_limit=remaining)
        guard.bind(ticket, budget)
        return guard, ticket, budget, value

    def bind(self, guard, ticket, budget):
        return bind_service(guard, ticket, budget, policy_revision="p", network_revision="n")

    def test_private_claim_is_single_use_and_copies_or_numbers_are_not_proofs(self):
        for mode in ("copy", "number", "wrong_number", "repeat"):
            guard, ticket, budget, _ = self.make()
            checks = self.bind(guard, ticket, budget)
            claim = checks.before_reserve()
            number = budget.reserve([{"content": "fixed"}], semantic=True)
            if mode == "repeat":
                checks.before_dispatch(claim, number)
            with self.assertRaises(wire.PortError):
                checks.before_dispatch(object() if mode == "copy" else number if mode == "number" else claim,
                    True if mode == "wrong_number" else number)
            self.assertEqual(budget.requests, 1)

    def test_only_one_service_can_claim_original_guard_and_budget(self):
        guard, ticket, budget, _ = self.make()
        self.bind(guard, ticket, budget)
        with self.assertRaisesRegex(wire.PortError, "daily_service_reused"):
            self.bind(guard, ticket, budget)
        self.assertEqual(budget.requests, 0)

    def test_unconsumed_claim_cannot_be_renewed_or_followed_by_another(self):
        guard, ticket, budget, _ = self.make()
        checks = self.bind(guard, ticket, budget)
        checks.before_reserve()
        with self.assertRaisesRegex(wire.PortError, "daily_reservation_pending"):
            checks.before_reserve()
        self.assertEqual(budget.requests, 0)

    def test_standalone_before_send_still_rejects_even_the_current_reservation(self):
        guard, ticket, budget, _ = self.make()
        checks = self.bind(guard, ticket, budget)
        checks.before_reserve()
        budget.reserve([{"content": "fixed"}], semantic=True)
        with self.assertRaisesRegex(wire.PortError, "daily_parent_uncertain"):
            guard.before_send(ticket, budget)

    def test_service_policy_and_guard_identity_must_match(self):
        for mode in ("copied_guard", "ticket", "budget", "policy", "network"):
            guard, ticket, budget, _ = self.make()
            with self.assertRaises(wire.PortError):
                bind_service({} if mode == "copied_guard" else guard, object() if mode == "ticket" else ticket,
                    ComputerRunBudget(1, max_output_tokens=64, reported_total_limit=90) if mode == "budget" else budget,
                    policy_revision="wrong" if mode == "policy" else "p", network_revision="wrong" if mode == "network" else "n")
            self.assertEqual(budget.requests, 0)
