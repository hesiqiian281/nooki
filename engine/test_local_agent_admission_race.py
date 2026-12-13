"""Deterministic owned clocks/root objects; no provider, real config or user data."""
import unittest
import asyncio
import json
from unittest.mock import patch
from core import local_agent_runtime_contract as wire
from core import local_agent_root_tasks as roots
from core import local_agent_acceptance as admission
import test_local_agent_daily_guard as daily_tests
from test_local_agent_root_tasks import RootHarness


class SourceBoundaryTests(unittest.TestCase):
    def test_source_crossing_millisecond_is_not_a_future_sample(self):
        h = daily_tests.DailyTests(); h.make()
        def source():
            h.now += 1
            return h.value | {'sampleMonotonicMs': h.now}
        h.guard._source = source
        self.assertEqual(h.check()['parentAdmissionRemaining'], 90)

    def test_future_sample_after_return_is_still_rejected_and_sticky(self):
        h = daily_tests.DailyTests(); h.make()
        def source():
            h.now += 1
            return h.value | {'sampleMonotonicMs': h.now+1}
        h.guard._source = source
        with self.assertRaisesRegex(wire.PortError, '^daily_source_unavailable$'): h.check()
        with self.assertRaisesRegex(wire.PortError, '^daily_revoked$'): h.check()

    def test_source_latency_counts_toward_age_with_original_1000ms_limit(self):
        for delay, accepted in ((1000, True), (1001, False)):
            h = daily_tests.DailyTests(); h.make()
            def source(): h.now += delay; return h.value
            h.guard._source = source
            if accepted: self.assertEqual(h.check()['parentAdmissionRemaining'], 90)
            else:
                with self.assertRaisesRegex(wire.PortError, 'daily_source_unavailable'): h.check()

    def test_rollback_or_invalid_clock_on_either_side_still_refused(self):
        for before, after in ((999,1000),(1001,1000),(1000,float('nan')),
                              (float('nan'),1000),(1000,True),(False,1000),(1000,float('inf'))):
            h = daily_tests.DailyTests(); h.make(); values=iter((before,after))
            h.guard._clock = lambda: next(values)
            with self.subTest(before=before,after=after), self.assertRaisesRegex(wire.PortError,'daily_source_unavailable'):
                h.check()

    def test_pre_read_clock_is_checked_against_previous_post_read_clock(self):
        h = daily_tests.DailyTests(); h.make()
        def source(): h.now += 2; return h.value | {'sampleMonotonicMs': h.now}
        h.guard._source=source; h.check(); self.assertEqual(h.guard._last_now,1002)
        h.now=1001
        with self.assertRaisesRegex(wire.PortError,'daily_source_unavailable'): h.check()


class RootBoundaryTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        # Isolate owned boot identities per test, just like RootTasksTests.
        # Restore the prior namespace AFTER the original objects shut down;
        # never clear/resize production tombstones or reset a live budget.
        namespace=patch.object(admission,'_BOOTS',set())
        namespace.start(); self.addCleanup(namespace.stop)

    async def test_same_original_root_admits_after_source_crosses_millisecond(self):
        h = RootHarness(); self.addAsyncCleanup(h.shutdown); await h.accept()
        row = h.producer._registry._rows[h.producer._owned(h.cap)['ref']]
        guard = row['daily_parent']._guard; original = guard._source
        def source():
            h.mono += .002; h.wall += .002
            return original()
        guard._source = source
        await h.admit()
        self.assertEqual(len(h.parents), 1)
        self.assertEqual(h.parents[0][0].requests, 0)
        self.assertEqual(h.calls, 0)
        self.assertTrue(h.lock.locked())
        self.assertIsNone(h.producer.snapshot()['admissionFailure'])

    async def test_future_sample_diagnostic_binds_same_root_and_retains_no_retry(self):
        h=RootHarness(); self.addAsyncCleanup(h.shutdown); await h.accept()
        row=h.producer._registry._rows[h.producer._owned(h.cap)['ref']]
        guard=row['daily_parent']._guard; source=guard._source
        guard._source=lambda:source()|{'sampleMonotonicMs':int(h.mono*1000)+1}
        with self.assertRaisesRegex(wire.PortError,'daily_source_unavailable'): await h.admit()
        snapshot=h.producer.snapshot(h.cap)
        self.assertEqual(snapshot['reason'],'root_admission_failed')
        self.assertEqual(snapshot['admissionFailure'],dict(stage='registry_admit',code='daily_source_unavailable'))
        self.assertTrue(snapshot['closed']); self.assertFalse(h.lock.locked())
        self.assertEqual((len(h.parents),h.parents[0][0].requests,h.calls),(1,0,0))
        with self.assertRaises(wire.PortError): await h.admit()
        self.assertEqual(h.lock.releases,1)

    async def test_source_read_does_not_extend_original_root_deadline(self):
        h=RootHarness(); self.addAsyncCleanup(h.shutdown); await h.accept()
        before=h.producer._owned(h.cap)['deadline']; budget=h.parents[0][0]
        row=h.producer._registry._rows[h.producer._owned(h.cap)['ref']]
        guard=row['daily_parent']._guard; source=guard._source
        def delayed(): h.mono+=31; h.wall+=31; return source()
        guard._source=delayed
        with self.assertRaises(wire.PortError): await h.admit()
        self.assertEqual(h.producer._owned(h.cap)['deadline'],before)
        self.assertEqual(budget.requests,0); self.assertEqual(h.calls,0)
        self.assertFalse(h.lock.locked())

    async def test_unexpected_and_forged_errors_redacted_without_changing_rejection(self):
        class Forged(wire.PortError): pass
        for error in (RuntimeError('OWNED_PRIVATE_DETAIL'), wire.PortError('OWNED_PRIVATE_DETAIL'),
                      Forged('daily_source_unavailable'),wire.PortError({'key':'OWNED_PRIVATE_DETAIL'})):
            h=RootHarness(); self.addAsyncCleanup(h.shutdown); await h.accept()
            original=h.producer._registry.dispatch
            async def dispatch(operation,payload):
                if operation=='admit': raise error
                return await original(operation,payload)
            with patch.object(h.producer._registry,'dispatch',new=dispatch):
                with self.assertRaises(type(error)): await h.admit()
            self.assertEqual(h.producer.snapshot()['admissionFailure'],dict(stage='registry_admit',code='admission_exception'))
            self.assertNotIn('OWNED_PRIVATE_DETAIL',json.dumps(h.producer.snapshot()))
            self.assertEqual(h.calls,0)

    async def test_cancelled_admission_stays_cancelled_and_cleans_original_lock(self):
        h=RootHarness(); self.addAsyncCleanup(h.shutdown); await h.accept()
        original=h.producer._registry.dispatch
        async def dispatch(operation,payload):
            if operation=='admit': raise asyncio.CancelledError()
            return await original(operation,payload)
        with patch.object(h.producer._registry,'dispatch',new=dispatch):
            with self.assertRaises(asyncio.CancelledError): await h.admit()
        self.assertEqual(h.producer.snapshot()['admissionFailure'],dict(stage='registry_admit',code='cancelled'))
        self.assertFalse(h.lock.locked()); self.assertEqual(h.calls,0)

    async def test_prepare_diagnostic_and_snapshot_copy_do_not_mint_or_mutate_permission(self):
        h=RootHarness(); self.addAsyncCleanup(h.shutdown); h.approved=False
        with self.assertRaisesRegex(wire.PortError,'root_not_approved'): await h.accept()
        result=h.producer.snapshot()
        self.assertEqual(result['admissionFailure'],dict(stage='root_prepare',code='root_not_approved'))
        result['admissionFailure']['code']='approved'
        self.assertEqual(h.producer.snapshot()['admissionFailure']['code'],'root_not_approved')
        self.assertFalse(h.producer.snapshot()['budgetCreated']); self.assertEqual(h.calls,0)

    def test_diagnostic_uses_exact_port_error_and_static_whitelist_only(self):
        for code in roots._ADMISSION_CODES:
            self.assertEqual(roots._admission_diagnostic(wire.PortError(code),'registry_admit')['code'],code)
