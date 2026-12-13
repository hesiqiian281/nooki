"""Synthetic readers only. Passing is not proof of global atomic reservation."""
import copy
import unittest

from core.local_agent_daily_guard import create_daily_guard
from core.computer_run_budget import ComputerRunBudget
from core import local_agent_runtime_contract as wire
from test_local_agent_acceptance import FIXTURE, USAGE


class DailyTests(unittest.TestCase):
    def make(self, configured=100):
        self.now = 1000
        self.value = {"configuredDailyLimit": configured, "usageDay": "2026-10-28", "observedDailyUsed": 10,
            "unknownUsage": False, "sampleMonotonicMs": self.now, "policyRevision": "policy-1",
            "networkRevision": "network-1", "localMaxOutputTokens": 64}
        self.guard = create_daily_guard(enabled=True, source=lambda: self.value, clock=lambda: self.now)
        self.ticket, remaining = self.guard.prepare()
        self.budget = ComputerRunBudget(1, max_output_tokens=64, reported_total_limit=remaining)
        self.guard.bind(self.ticket, self.budget)
        return self.guard

    def check(self):
        return self.guard.before_send(self.ticket, self.budget)

    def test_disabled_never_reads_sources(self):
        self.assertIsNone(create_daily_guard(source=lambda: self.fail("read"), clock=lambda: self.fail("clock")))

    def test_configured_zero_is_unlimited_but_frozen_zero_is_exhausted(self):
        self.make(0)
        self.assertIsNone(self.budget.reported_total_limit)
        self.assertFalse(self.check()["globalReservationGuaranteed"])
        self.value["configuredDailyLimit"] = 10
        guard = create_daily_guard(enabled=True, source=lambda: self.value, clock=lambda: self.now)
        with self.assertRaisesRegex(wire.PortError, "daily_exhausted"):
            guard.prepare()

    def test_own_receipt_keeps_frozen_pin_and_original_ledger(self):
        self.make()
        config = copy.deepcopy(FIXTURE["configuration"])
        config["dailyLimit"] = self.budget.reported_total_limit
        before = wire.configuration(config)["revision"]
        n = self.budget.reserve([{"content": "own fixed text"}], semantic=True)
        self.budget.report_usage(n, USAGE)
        self.budget.complete_request(n)
        self.value["observedDailyUsed"] += 3
        self.assertEqual(self.check()["parentAdmissionRemaining"], 90)
        self.assertEqual(self.budget.requests, 1)
        self.assertEqual(before, wire.configuration(config)["revision"])

    def test_other_consumer_exhaustion_stops_without_refunding_original(self):
        self.make()
        self.value["observedDailyUsed"] = 100
        with self.assertRaisesRegex(wire.PortError, "daily_exhausted"):
            self.check()
        self.value["observedDailyUsed"] = 10
        with self.assertRaisesRegex(wire.PortError, "daily_revoked"):
            self.check()
        self.assertEqual((self.budget.requests, self.budget.reported_total_limit), (0, 90))

    def test_policy_day_output_and_network_changes_are_sticky(self):
        for key, new in [("usageDay", "2026-10-29"), ("configuredDailyLimit", 200),
                         ("localMaxOutputTokens", 65), ("policyRevision", "policy-2"), ("networkRevision", "network-2")]:
            with self.subTest(key=key):
                self.make()
                old = self.value[key]
                self.value[key] = new
                with self.assertRaisesRegex(wire.PortError, "daily_policy_changed"):
                    self.check()
                self.value[key] = old
                with self.assertRaisesRegex(wire.PortError, "daily_revoked"):
                    self.check()

    def test_invalid_and_missing_daily_metadata_never_becomes_zero(self):
        for key, bad in [("configuredDailyLimit", True), ("configuredDailyLimit", -1),
                         ("observedDailyUsed", "0"), ("observedDailyUsed", float("nan")),
                         ("unknownUsage", True), ("unknownUsage", 0), ("localMaxOutputTokens", 1200),
                         ("usageDay", "2026-02-31"), ("sampleMonotonicMs", 1001)]:
            with self.subTest(key=key, bad=bad):
                self.make(0)
                self.value[key] = bad
                with self.assertRaisesRegex(wire.PortError, "daily_source_unavailable"):
                    self.check()
                self.assertEqual(self.budget.requests, 0)

    def test_reader_exception_is_fixed_and_permanent(self):
        def fail():
            raise RuntimeError("synthetic secret should not escape")
        guard = create_daily_guard(enabled=True, source=fail)
        with self.assertRaisesRegex(wire.PortError, "^daily_source_unavailable$"):
            guard.prepare()
        with self.assertRaisesRegex(wire.PortError, "^daily_revoked$"):
            guard.prepare()

    def test_stale_backwards_samples_clock_and_usage_stop(self):
        for mode in ("stale", "clock", "sample", "usage"):
            with self.subTest(mode=mode):
                self.make()
                if mode == "stale":
                    self.now += 1001
                if mode == "clock":
                    self.now -= 1
                if mode == "sample":
                    self.value["sampleMonotonicMs"] -= 1
                if mode == "usage":
                    self.value["observedDailyUsed"] -= 1
                with self.assertRaisesRegex(wire.PortError, "daily_source_unavailable"):
                    self.check()

    def test_unknown_inflight_missing_and_incomplete_receipts_stop_even_unlimited(self):
        for mode in ("inflight", "missing", "incomplete"):
            with self.subTest(mode=mode):
                self.make(0)
                n = self.budget.reserve([{"content": "own"}], semantic=True)
                if mode != "inflight":
                    self.budget.complete_request(n)
                if mode == "incomplete":
                    self.budget.report_usage(n, {})
                with self.assertRaisesRegex(wire.PortError, "daily_parent_uncertain"):
                    self.check()
                self.assertEqual(self.budget.requests, 1)

    def test_copied_ticket_replacement_or_mutated_budget_denied(self):
        for mode in ("ticket", "replacement", "mutation"):
            with self.subTest(mode=mode):
                self.make()
                if mode == "ticket":
                    self.ticket = object()
                if mode == "replacement":
                    self.budget = ComputerRunBudget(1, max_output_tokens=64, reported_total_limit=90)
                if mode == "mutation":
                    self.budget.reported_total_limit = 200
                with self.assertRaises(wire.PortError):
                    self.check()

    def test_same_ledger_cannot_be_rebound_to_new_guard(self):
        self.make()
        guard = create_daily_guard(enabled=True, source=lambda: self.value, clock=lambda: self.now)
        ticket, _ = guard.prepare()
        with self.assertRaisesRegex(wire.PortError, "daily_parent_denied"):
            guard.bind(ticket, self.budget)

    def test_finite_original_ledger_exhausted_independently_of_stale_global_usage(self):
        self.make(13)
        n = self.budget.reserve([{"content": "own"}], semantic=True)
        self.budget.report_usage(n, USAGE)
        self.budget.complete_request(n)
        with self.assertRaisesRegex(wire.PortError, "daily_parent_exhausted"):
            self.check()

    def test_two_readers_are_explicitly_not_global_reservations(self):
        self.make()
        other = create_daily_guard(enabled=True, source=lambda: self.value, clock=lambda: self.now)
        ticket, remaining = other.prepare()
        budget = ComputerRunBudget(1, max_output_tokens=64, reported_total_limit=remaining)
        other.bind(ticket, budget)
        self.assertFalse(self.check()["globalReservationGuaranteed"])
        self.assertFalse(other.before_send(ticket, budget)["globalReservationGuaranteed"])
        self.assertEqual((self.budget.requests, budget.requests), (0, 0))
