"""D2 isolated metadata owner, synthetic aliases/bounds/receipts only."""
from concurrent.futures import ThreadPoolExecutor
import ast
import copy
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
import unittest
import uuid

from core.local_agent_domain_budget import create_domain_owner, PARTICIPANTS, DomainBudgetError


class Harness:
    def __init__(self, *, limit=100, used=0, participants=PARTICIPANTS, initial_unknown=False):
        self.now = 1000
        self.policy = {"usageDay": "2026-10-28", "configuredLimit": limit, "revision": "owned-policy-v1"}
        self.bounds, self.receipts = {}, {}
        self.read_error = self.bound_error = self.receipt_error = False
        self.account, self.pool = "owned-" + uuid.uuid4().hex, "owned-billing-pool"
        self.sent = 0
        self.owner = create_domain_owner(enabled=True, account_alias=self.account, billing_pool=self.pool,
            participants=participants, policy=self.read_policy, initial_used=used, initial_unknown=initial_unknown,
            bound_lookup=self.read_bound, receipt_lookup=self.read_receipt, clock=lambda: self.now)

    def read_policy(self):
        if self.read_error:
            raise ValueError("owned policy detail")
        return self.policy

    def read_bound(self, ref):
        if self.bound_error:
            raise ValueError("owned bound detail")
        return self.bounds.get(ref)

    def read_receipt(self, ref):
        if self.receipt_error:
            raise ValueError("owned receipt detail")
        return self.receipts.get(ref)

    def request(self, *, participant="qq", input_bound=20, output=40, deadline=31000, parent=None, request=None):
        parent, request, bound = parent or object(), request or object(), object()
        self.bounds[bound] = {"parent": parent, "request": request, "participant": participant,
            "inputTokensUpperBound": input_bound, "outputTokensUpperBound": output, "revision": "owned-policy-v1"}
        return dict(parent=parent, request=request, participant=participant, bound=bound, output_cap=output, deadline=deadline)

    def reserve(self, **kw):
        return self.owner.reserve(**self.request(**kw))

    def send(self, ticket):
        self.owner.dispatch(ticket)
        self.sent += 1  # actual fake sender entry, no transport/provider

    def receipt(self, ticket, *, prompt=10, completion=5, total=None, receipt_id=None):
        ref = object()
        self.receipts[ref] = {"ticket": ticket, "receiptId": receipt_id or object(), "promptTokens": prompt,
            "completionTokens": completion, "totalTokens": prompt + completion if total is None else total}
        return ref


class DomainBudgetTests(unittest.TestCase):
    def test_two_participants_cannot_both_reserve_the_same_remaining_tokens(self):
        h = Harness(used=10)
        barrier = threading.Barrier(3)
        requests = [h.request(participant=role) for role in ("qq", "local_candidate")]

        def attempt(request):
            barrier.wait(timeout=2)
            try:
                return h.owner.reserve(**request)
            except DomainBudgetError as error:
                return str(error)

        with ThreadPoolExecutor(max_workers=2) as executor:
            jobs = [executor.submit(attempt, request) for request in requests]
            barrier.wait(timeout=2)
            results = [job.result(timeout=2) for job in jobs]
        self.assertEqual(sum(type(result) is not str for result in results), 1)
        self.assertEqual([result for result in results if type(result) is str], ["domain_exhausted"])
        self.assertEqual(h.owner.snapshot()["reservedTokens"], 60)
        self.assertEqual(h.owner.snapshot()["committedTokens"], 10)
        self.assertEqual(h.sent, 0)

    def test_default_off_reads_no_ports_and_rejects_non_boolean_enablement(self):
        class Bomb:
            def __call__(self):
                raise AssertionError("disabled port read")
        self.assertIsNone(create_domain_owner(policy=Bomb(), bound_lookup=Bomb()))
        for value in (None, 0, 1, "true"):
            with self.assertRaisesRegex(DomainBudgetError, "enablement_invalid"):
                create_domain_owner(enabled=value)

    def test_all_declared_participants_share_the_same_owner_balance(self):
        h = Harness(limit=120)
        tickets = [h.reserve(participant=role, input_bound=10, output=10) for role in PARTICIPANTS]
        self.assertEqual(h.owner.snapshot()["reservedTokens"], 120)
        with self.assertRaisesRegex(DomainBudgetError, "domain_exhausted"):
            h.reserve(input_bound=0, output=1)
        for ticket in tickets:
            h.owner.cancel(ticket)
        self.assertEqual(h.owner.snapshot()["reservedTokens"], 0)

    def test_missing_participant_declaration_never_becomes_full_coverage(self):
        h = Harness(participants=PARTICIPANTS[:-1])
        with self.assertRaisesRegex(DomainBudgetError, "domain_coverage_incomplete"):
            h.reserve()
        self.assertFalse(h.owner.snapshot()["coverageDeclaredComplete"])
        self.assertFalse(h.owner.snapshot()["globalHardLimitGuaranteed"])
        self.assertEqual(h.sent, 0)

    def test_duplicate_domain_cannot_reset_by_close_day_revision_or_new_limits(self):
        h = Harness()
        h.owner.close()
        for mode in ("same", "day", "policy", "limit"):
            with self.subTest(mode=mode):
                policy = dict(h.policy)
                if mode == "day":
                    policy["usageDay"] = "2026-10-29"
                if mode == "policy":
                    policy["revision"] = "new-policy"
                if mode == "limit":
                    policy["configuredLimit"] = 1000
                with self.assertRaisesRegex(DomainBudgetError, "domain_already_owned"):
                    create_domain_owner(enabled=True, account_alias=h.account, billing_pool=h.pool, participants=PARTICIPANTS,
                        policy=lambda: policy, initial_used=0, initial_unknown=False, bound_lookup=h.read_bound,
                        receipt_lookup=h.read_receipt, clock=lambda: h.now)

    def test_failed_owner_creation_leaves_tombstone(self):
        account = "owned-" + uuid.uuid4().hex
        ports = dict(account_alias=account, billing_pool="pool", participants=PARTICIPANTS, policy=lambda: {},
            initial_used=0, initial_unknown=False, bound_lookup=lambda _: None, receipt_lookup=lambda _: None, clock=lambda: 1)
        with self.assertRaisesRegex(DomainBudgetError, "domain_policy_unavailable"):
            create_domain_owner(enabled=True, **ports)
        ports["policy"] = lambda: {"usageDay": "2026-10-28", "configuredLimit": 0, "revision": "fixed"}
        with self.assertRaisesRegex(DomainBudgetError, "domain_already_owned"):
            create_domain_owner(enabled=True, **ports)

    def test_unlimited_is_not_permission_for_unknown_usage(self):
        h = Harness(limit=0)
        ticket = h.reserve(input_bound=1000000, output=1000)
        h.send(ticket)
        h.owner.cancel(ticket)
        with self.assertRaisesRegex(DomainBudgetError, "domain_usage_unknown"):
            h.reserve()
        self.assertEqual(h.owner.snapshot()["reservedTokens"], 1001000)
        unknown = Harness(limit=0, initial_unknown=True)
        with self.assertRaisesRegex(DomainBudgetError, "domain_usage_unknown"):
            unknown.reserve()

    def test_input_and_output_are_both_reserved_not_only_output(self):
        h = Harness(limit=50)
        with self.assertRaisesRegex(DomainBudgetError, "domain_exhausted"):
            h.reserve(input_bound=40, output=20)
        self.assertEqual(h.owner.snapshot()["reservedTokens"], 0)
        self.assertEqual(h.sent, 0)

    def test_missing_forged_or_cross_parent_input_bound_is_zero_admission(self):
        for mode in ("missing", "json", "wrong_parent", "wrong_request", "wrong_role", "wrong_revision", "negative", "bool", "extra", "reader"):
            with self.subTest(mode=mode):
                h = Harness()
                request = h.request()
                value = h.bounds[request["bound"]]
                if mode == "missing":
                    h.bounds.clear()
                elif mode == "json":
                    request["bound"] = {"inputTokensUpperBound": 1}
                elif mode in ("wrong_parent", "wrong_request"):
                    value[mode.removeprefix("wrong_")] = object()
                elif mode == "wrong_role":
                    value["participant"] = "local_candidate"
                elif mode == "wrong_revision":
                    value["revision"] = "changed"
                elif mode in ("negative", "bool"):
                    value["inputTokensUpperBound"] = -1 if mode == "negative" else True
                elif mode == "extra":
                    value["modelSaysApproved"] = True
                else:
                    h.bound_error = True
                with self.assertRaises(DomainBudgetError):
                    h.owner.reserve(**request)
                self.assertEqual(h.owner.snapshot()["reservedTokens"], 0)
                self.assertEqual(h.sent, 0)

    def test_parent_and_request_objects_cannot_be_replaced_by_json(self):
        h = Harness()
        for key in ("parent", "request", "participant", "output_cap", "deadline"):
            request = h.request()
            request[key] = True if key in ("output_cap", "deadline") else {}
            with self.assertRaisesRegex(DomainBudgetError, "domain_request_invalid"):
                h.owner.reserve(**request)
        self.assertEqual(h.owner.snapshot()["reservations"], 0)

    def test_request_id_replay_is_denied_after_cancel_and_after_failed_admission(self):
        h = Harness()
        request = h.request()
        ticket = h.owner.reserve(**request)
        h.owner.cancel(ticket)
        with self.assertRaisesRegex(DomainBudgetError, "domain_request_replayed"):
            h.owner.reserve(**request)
        rejected = h.request(input_bound=100, output=100)
        with self.assertRaisesRegex(DomainBudgetError, "domain_exhausted"):
            h.owner.reserve(**rejected)
        h.policy["configuredLimit"] = 1000
        with self.assertRaisesRegex(DomainBudgetError, "domain_policy_changed"):
            h.owner.reserve(**rejected)

    def test_cancel_before_dispatch_releases_only_known_unsent_reservation(self):
        h = Harness()
        ticket = h.reserve()
        self.assertEqual(h.owner.cancel(ticket), "cancelled")
        self.assertEqual(h.owner.cancel(ticket), "cancelled")
        self.assertEqual(h.owner.snapshot()["reservedTokens"], 0)
        with self.assertRaisesRegex(DomainBudgetError, "domain_dispatch_denied"):
            h.send(ticket)
        self.assertEqual(h.sent, 0)

    def test_sent_cancel_or_timeout_keeps_hold_and_blocks_other_queued_sender(self):
        h = Harness(limit=200)
        sent, queued = h.reserve(), h.reserve(participant="desktop_chat")
        h.send(sent)
        h.owner.cancel(sent)
        h.now += 60000
        with self.assertRaisesRegex(DomainBudgetError, "domain_usage_unknown"):
            h.send(queued)
        with self.assertRaisesRegex(DomainBudgetError, "domain_usage_unknown"):
            h.reserve(parent=object())
        self.assertEqual(h.sent, 1)
        self.assertEqual(h.owner.snapshot()["reservedTokens"], 120)
        self.assertTrue(h.owner.snapshot()["cleanupPending"])

    def test_late_host_receipt_resolves_original_hold_and_only_remainder_is_released(self):
        h = Harness(limit=70)
        ticket = h.reserve()
        h.send(ticket)
        h.owner.cancel(ticket)
        h.owner.settle(ticket, h.receipt(ticket))
        self.assertEqual(h.owner.snapshot()["committedTokens"], 15)
        self.assertEqual(h.owner.snapshot()["reservedTokens"], 0)
        self.assertFalse(h.owner.snapshot()["usageUnknown"])
        with self.assertRaisesRegex(DomainBudgetError, "domain_exhausted"):
            h.reserve()
        next_ticket = h.reserve(input_bound=10, output=10)
        h.owner.cancel(next_ticket)

    def test_zero_usage_requires_a_host_receipt_and_cannot_be_model_json(self):
        h = Harness()
        ticket = h.reserve()
        h.send(ticket)
        with self.assertRaisesRegex(DomainBudgetError, "domain_receipt_unavailable"):
            h.owner.settle(ticket, {"totalTokens": 0})
        self.assertEqual(h.owner.snapshot()["reservedTokens"], 60)
        h.owner.settle(ticket, h.receipt(ticket, prompt=0, completion=0))
        self.assertEqual(h.owner.snapshot()["committedTokens"], 0)

    def test_missing_inconsistent_or_failed_receipt_keeps_full_unknown_reservation(self):
        for mode in ("missing", "inconsistent", "boolean", "extra", "reader", "cross_ticket"):
            h = Harness()
            ticket = h.reserve()
            h.send(ticket)
            receipt = h.receipt(ticket)
            if mode == "missing":
                h.receipts.clear()
            elif mode == "inconsistent":
                h.receipts[receipt]["totalTokens"] = 1
            elif mode == "boolean":
                h.receipts[receipt]["promptTokens"] = True
            elif mode == "extra":
                h.receipts[receipt]["approved"] = True
            elif mode == "reader":
                h.receipt_error = True
            else:
                h.receipts[receipt]["ticket"] = object()
            with self.assertRaisesRegex(DomainBudgetError, "domain_receipt_unavailable"):
                h.owner.settle(ticket, receipt)
            self.assertEqual(h.owner.snapshot()["reservedTokens"], 60)
            self.assertEqual(h.owner.snapshot()["committedTokens"], 0)
            self.assertTrue(h.owner.snapshot()["usageUnknown"])

    def test_same_receipt_or_settlement_cannot_be_counted_twice(self):
        h = Harness(limit=200)
        one, two = h.reserve(), h.reserve()
        h.send(one)
        h.send(two)
        receipt_id = object()
        first = h.receipt(one, receipt_id=receipt_id)
        h.owner.settle(one, first)
        with self.assertRaisesRegex(DomainBudgetError, "domain_settlement_denied"):
            h.owner.settle(one, first)
        with self.assertRaisesRegex(DomainBudgetError, "domain_receipt_replayed"):
            h.owner.settle(two, h.receipt(two, receipt_id=receipt_id))
        self.assertEqual(h.owner.snapshot()["committedTokens"], 15)
        self.assertEqual(h.owner.snapshot()["reservedTokens"], 60)

    def test_copied_or_foreign_owner_ticket_never_dispatches(self):
        h, other = Harness(), Harness()
        ticket = h.reserve()
        for fake in (copy.copy(ticket), {}, object(), other.reserve()):
            with self.assertRaisesRegex(DomainBudgetError, "domain_ticket_denied"):
                h.send(fake)
        self.assertEqual(h.sent, 0)
        self.assertEqual(h.owner.snapshot()["reservedTokens"], 60)

    def test_dispatch_is_single_use_and_cannot_extend_original_deadline(self):
        h = Harness()
        ticket = h.reserve(deadline=1100)
        h.now = 1100
        with self.assertRaisesRegex(DomainBudgetError, "domain_expired"):
            h.send(ticket)
        self.assertEqual(h.owner.snapshot()["reservedTokens"], 0)
        ticket = h.reserve()
        h.send(ticket)
        with self.assertRaisesRegex(DomainBudgetError, "domain_dispatch_denied"):
            h.send(ticket)
        self.assertEqual(h.sent, 1)

    def test_source_lookup_time_cannot_renew_or_bypass_deadline(self):
        h = Harness()
        read = h.owner._bounds
        def delayed(ref):
            h.now += 100
            return read(ref)
        h.owner._bounds = delayed
        with self.assertRaisesRegex(DomainBudgetError, "domain_expired"):
            h.reserve(deadline=1100)
        self.assertEqual(h.owner.snapshot()["reservedTokens"], 0)

    def test_policy_day_limit_or_revision_change_latches_even_if_restored(self):
        for field, changed in (("usageDay", "2026-10-29"), ("configuredLimit", 1000), ("revision", "new-policy")):
            h = Harness()
            ticket = h.reserve()
            old = h.policy[field]
            h.policy[field] = changed
            with self.assertRaisesRegex(DomainBudgetError, "domain_policy_changed"):
                h.send(ticket)
            h.policy[field] = old
            with self.assertRaisesRegex(DomainBudgetError, "domain_policy_changed"):
                h.reserve()
            h.owner.cancel(ticket)
            self.assertEqual(h.sent, 0)

    def test_cross_day_late_receipt_keeps_original_day_and_owner_closed(self):
        h = Harness()
        ticket = h.reserve()
        h.send(ticket)
        h.policy["usageDay"] = "2026-10-29"
        result = h.owner.settle(ticket, h.receipt(ticket))
        self.assertEqual(result["usageDay"], "2026-10-28")
        self.assertEqual(h.owner.snapshot()["committedTokens"], 15)
        self.assertTrue(h.owner.snapshot()["closed"])
        with self.assertRaisesRegex(DomainBudgetError, "domain_policy_changed"):
            h.reserve()

    def test_clock_failure_and_policy_reader_errors_do_not_leak_raw_detail(self):
        for mode in ("rollback", "nan", "reader"):
            h = Harness()
            if mode == "rollback":
                h.now -= 1
            elif mode == "nan":
                h.now = float("nan")
            else:
                h.read_error = True
            with self.assertRaises(DomainBudgetError):
                h.reserve()
            self.assertTrue(h.owner.snapshot()["closed"])
            self.assertNotIn("owned policy detail", json.dumps(h.owner.snapshot()))

    def test_receipt_over_input_or_output_bound_records_actual_usage_then_stops(self):
        for prompt, completion in ((21, 5), (10, 41)):
            h = Harness()
            ticket = h.reserve()
            h.send(ticket)
            with self.assertRaisesRegex(DomainBudgetError, "domain_bound_breached"):
                h.owner.settle(ticket, h.receipt(ticket, prompt=prompt, completion=completion))
            self.assertEqual(h.owner.snapshot()["committedTokens"], prompt + completion)
            self.assertEqual(h.owner.snapshot()["reservedTokens"], 0)
            self.assertTrue(h.owner.snapshot()["closed"])
            with self.assertRaisesRegex(DomainBudgetError, "domain_bound_breached"):
                h.reserve()

    def test_close_never_reports_unknown_sent_work_reclaimed(self):
        h = Harness(limit=200)
        one, two = h.reserve(), h.reserve()
        h.send(one)
        state = h.owner.close()
        self.assertEqual(state["reservedTokens"], 60)
        self.assertTrue(state["cleanupPending"])
        self.assertTrue(state["usageUnknown"])
        self.assertEqual(h.owner.cancel(two), "cancelled")
        h.owner.settle(one, h.receipt(one))
        self.assertFalse(h.owner.snapshot()["cleanupPending"])
        self.assertTrue(h.owner.snapshot()["closed"])

    def test_port_reentrancy_is_rejected_without_mutating_balance(self):
        h = Harness()
        original = h.owner._bounds
        reentrant = []
        def read(ref):
            try:
                h.owner.close()
            except DomainBudgetError as error:
                reentrant.append(str(error))
            return original(ref)
        h.owner._bounds = read
        ticket = h.reserve()
        self.assertEqual(reentrant, ["domain_reentrant"])
        self.assertFalse(h.owner.snapshot()["closed"])
        h.owner.cancel(ticket)

    def test_local_metadata_never_claims_cross_process_durability_or_global_hard_limit(self):
        h = Harness()
        snapshot = h.owner.snapshot()
        self.assertEqual(snapshot["scope"], "in_process_offline")
        for field in ("globalHardLimitGuaranteed", "durable", "crossProcessCoordinated"):
            self.assertFalse(snapshot[field])
        self.assertNotIn(h.account, json.dumps(snapshot))

    def test_finite_request_and_owner_capacity_without_clearing_tombstones(self):
        h = Harness(limit=0)
        for _ in range(128):
            h.owner.cancel(h.reserve(input_bound=0, output=1))
        with self.assertRaisesRegex(DomainBudgetError, "domain_request_capacity"):
            h.reserve()
        script = '''from core.local_agent_domain_budget import create_domain_owner,PARTICIPANTS,DomainBudgetError
for n in range(128):
 create_domain_owner(enabled=True,account_alias="owned-"+str(n),billing_pool="pool",participants=PARTICIPANTS,policy=lambda:{"usageDay":"2026-10-28","configuredLimit":0,"revision":"owned"},initial_used=0,initial_unknown=False,bound_lookup=lambda _:None,receipt_lookup=lambda _:None,clock=lambda:1)
try:
 create_domain_owner(enabled=True,account_alias="one-more",billing_pool="pool")
except DomainBudgetError as e:
 assert str(e)=="domain_capacity"
else:
 raise AssertionError("owner capacity bypass")
print("owned-capacity-ok")'''
        child = subprocess.run([sys.executable, "-c", script], cwd=Path(__file__).parent, capture_output=True, text=True, timeout=10,
            env={"SystemRoot": os.environ.get("SystemRoot", "C:\\Windows"), "PYTHONIOENCODING": "utf-8"})
        self.assertEqual(child.returncode, 0, child.stderr)
        self.assertEqual(child.stdout.strip(), "owned-capacity-ok")

    def test_output_limit_cannot_be_reduced_after_host_bound_was_pinned(self):
        h = Harness()
        request = h.request()
        request["output_cap"] = 1
        with self.assertRaisesRegex(DomainBudgetError, "domain_bound_unavailable"):
            h.owner.reserve(**request)
        self.assertEqual(h.owner.snapshot()["reservedTokens"], 0)

    def test_policy_lookup_elapsed_time_is_part_of_original_deadline(self):
        h = Harness()
        original = h.owner._policy
        def policy():
            h.now += 100
            return original()
        h.owner._policy = policy
        with self.assertRaises(DomainBudgetError):
            h.reserve(deadline=1100)
        self.assertEqual(h.sent, 0)
        self.assertEqual(h.owner.snapshot()["reservedTokens"], 0)

    def test_two_concurrent_receipts_cannot_release_one_reservation_twice(self):
        h = Harness()
        ticket = h.reserve()
        h.send(ticket)
        receipt = h.receipt(ticket)
        barrier = threading.Barrier(3)
        def settle():
            barrier.wait(timeout=2)
            try:
                h.owner.settle(ticket, receipt)
                return "settled"
            except DomainBudgetError as error:
                return str(error)
        with ThreadPoolExecutor(max_workers=2) as executor:
            jobs = [executor.submit(settle) for _ in range(2)]
            barrier.wait(timeout=2)
            outcomes = sorted(job.result(timeout=2) for job in jobs)
        self.assertEqual(outcomes, ["domain_settlement_denied", "settled"])
        self.assertEqual(h.owner.snapshot()["committedTokens"], 15)
        self.assertEqual(h.owner.snapshot()["reservedTokens"], 0)

    def test_concurrent_settlement_and_other_participant_reserve_stay_within_limit(self):
        h = Harness()
        first = h.reserve()
        h.send(first)
        receipt = h.receipt(first)
        second = h.request(participant="background_llm", input_bound=20, output=30)
        barrier = threading.Barrier(3)
        def settle():
            barrier.wait(timeout=2)
            return h.owner.settle(first, receipt)
        def reserve():
            barrier.wait(timeout=2)
            try:
                return h.owner.reserve(**second)
            except DomainBudgetError as error:
                return str(error)
        with ThreadPoolExecutor(max_workers=2) as executor:
            settled, reserved = executor.submit(settle), executor.submit(reserve)
            barrier.wait(timeout=2)
            settled.result(timeout=2)
            outcome = reserved.result(timeout=2)
        state = h.owner.snapshot()
        self.assertEqual(state["committedTokens"], 15)
        self.assertIn(state["reservedTokens"], (0, 50))
        self.assertLessEqual(state["committedTokens"] + state["reservedTokens"], 100)
        if type(outcome) is str:
            self.assertEqual(outcome, "domain_exhausted")
        else:
            h.owner.cancel(outcome)

    def test_exact_imports_and_no_production_or_d1_assembly(self):
        root = Path(__file__).resolve().parent.parent
        tree = ast.parse((root / "engine/core/local_agent_domain_budget.py").read_text("utf-8"))
        modules = [node.module for node in ast.walk(tree) if isinstance(node, ast.ImportFrom)]
        modules += [alias.name for node in ast.walk(tree) if isinstance(node, ast.Import) for alias in node.names]
        self.assertEqual(sorted(modules), ["contextlib", "datetime", "math", "re", "threading"])
        for name in ("desktop/main.js", "desktop/preload.js", "desktop/source-launch.js", "engine/bot.py",
                     "engine/plugins/desktop_app.py", "engine/core/llm.py", "engine/core/usage.py",
                     "engine/core/owned_draft_model.py", "engine/core/local_agent_daily_guard.py",
                     "engine/core/local_agent_budget_service.py", "engine/core/local_agent_acceptance.py", "engine/core/local_agent_parent_registry.py"):
            self.assertNotIn("local_agent_domain_budget", (root / name).read_text("utf-8"), name)
