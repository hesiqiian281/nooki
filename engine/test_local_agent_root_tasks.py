"""Default-off backend root/actual original-budget/physical-lock integration.

All approval, D1 source, v2 storage and provider inputs are owned synthetic
ports. The app factory is AST-extracted, not a running desktop/QQ instance.
"""
import ast
import asyncio
import copy
import json
from pathlib import Path
import secrets
import threading
import unittest
from unittest.mock import patch

from core import local_agent_root_tasks as roots
from core import local_agent_root_lock as locks
from core import local_agent_runtime_contract as wire
from core import local_agent_request_meter as meter
from core import local_agent_acceptance as admission
from core.computer_run_budget import ComputerRunBudget
from core.local_agent_append_ledger import open_append_ledger
from core.local_agent_daily_guard import create_daily_guard
from test_local_agent_acceptance import Harness, FIXTURE
from test_local_agent_append_ledger import Ports
from test_local_agent_request_meter import actual_owned_prompt_tokens


class CountingLock:
    def __init__(self):
        self.inner = threading.Lock()
        self.acquires = self.releases = 0
        self.fail_release = self.fail_acquire = False

    def acquire(self, blocking=False):
        self.acquires += 1
        if self.fail_acquire:
            self.inner.acquire(blocking=False)
            raise RuntimeError('owned acquire failure')
        return self.inner.acquire(blocking=blocking)

    def release(self):
        self.releases += 1
        if self.fail_release:
            raise RuntimeError('owned release failure')
        self.inner.release()

    def locked(self):
        return self.inner.locked()


def app_factory(lock):
    source = (Path(__file__).parent/'plugins/desktop_app.py').read_text('utf-8')
    node = next(n for n in ast.parse(source).body if isinstance(n, ast.FunctionDef)
                and n.name == '_create_local_text_root_tasks')
    namespace = {'_SCREEN_ANALYSIS_LOCK':lock}
    exec(compile(ast.Module(body=[node], type_ignores=[]), 'owned_root_app_factory', 'exec'), namespace)
    return namespace[node.name]


class RootHarness:
    payload = Harness.payload
    frame = Harness.frame
    settled = Harness.settled

    def __init__(self, *, lock=None, actual_app=False):
        self.lock = lock or CountingLock()
        self.mono, self.wall, self.used, self.seq, self.calls = 1., 1000., 0, 0, 0
        self.approval_hook = self.model_hook = self.source_hook = None
        self.approved = True
        self.approvals, self.parents = [], []
        self.key, self.boot = b'q'*32, secrets.token_hex(24)
        self.config = copy.deepcopy(FIXTURE['configuration'])
        self.config.update(model=meter.MODEL, dailyLimit=50000)
        self.ports = Ports()
        self.ports.b['binding']['configuredLimit'] = 50000
        self.ledger = open_append_ledger(enabled=True, settlement_enabled=True, **self.ports.args())
        ports = dict(key=self.key, boot_ref=self.boot, configuration=lambda:self.config,
            approve=self.approve, parent_ports=self.parent_ports, model_call=self.model,
            clock=lambda:self.mono, wall=lambda:self.wall)
        self.producer = (app_factory(self.lock)(enabled=True, **ports) if actual_app else
            roots.create_root_tasks(enabled=True, shared_lock=self.lock, **ports))
        self.cap = None
        self.request = secrets.token_hex(24)
        self.claim = dict(bootRef=self.boot, runId=self.request, generation=1)

    async def approve(self, request):
        self.approvals.append(request)
        if self.approval_hook:
            await self.approval_hook()
        return self.approved

    def parent_ports(self, budget, binding):
        def source():
            return dict(configuredDailyLimit=50000, usageDay='2026-10-29', observedDailyUsed=self.used,
                unknownUsage=False, sampleMonotonicMs=int(self.mono*1000), localMaxOutputTokens=64,
                policyRevision=self.config['policyRevision'], networkRevision=self.config['networkRevision'])
        daily = create_daily_guard(enabled=True, source=source, clock=lambda:self.mono*1000)
        ticket, remaining = daily.prepare()
        assert remaining == budget.reported_total_limit
        daily.bind(ticket, budget)
        request_meter = meter.create_request_meter(enabled=True, settlement_enabled=True,
            profile=meter.PROFILE, budget=budget, binding=binding, ledger=self.ledger,
            clock_ms=lambda:int(self.mono*1000))
        self.parents.append((budget, dict(binding), request_meter))
        if self.source_hook:
            self.source_hook()
        return dict(daily_guard=daily, daily_ticket=ticket, request_meter=request_meter)

    async def model(self, body):
        self.calls += 1
        assert self.lock.locked()
        if self.model_hook:
            await self.model_hook()
        count = actual_owned_prompt_tokens(body)
        self.used += count+1
        return dict(usage=dict(prompt_tokens=count, completion_tokens=1, total_tokens=count+1))

    async def accept(self):
        self.cap = await self.producer.accept(self.request, dict(roots.INTENT))
        return self.cap

    async def admit(self):
        return await self.producer.admit_child(self.cap)

    async def rpc(self, operation, payload=None):
        value = await self.producer.rpc(self.cap, self.frame(operation, payload))
        return json.loads(value['raw'])

    async def shutdown(self):
        try:
            await self.producer.shutdown()
        finally:
            self.ledger.close()


class RootTaskTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        # Separate owned boot namespace for this test, not a larger production
        # tombstone limit. Existing acceptance capacity/replay tests stay intact.
        namespace = patch.object(admission, '_BOOTS', set())
        namespace.start()
        self.addCleanup(namespace.stop)

    async def make(self, **kw):
        h = RootHarness(**kw)
        self.addAsyncCleanup(h.shutdown)
        return h

    async def send(self, h, second=False):
        self.assertEqual((await h.rpc('execute', h.payload(second)))['code'], 'accepted')
        return await h.settled(second)

    async def test_disabled_core_and_app_factory_touch_no_sources(self):
        def denied(*args, **kwargs):self.fail('disabled source touched')
        self.assertIsNone(roots.create_root_tasks(configuration=denied))
        self.assertIsNone(app_factory(CountingLock())(configuration=denied))
        for value in (0, 1, 'true', None):
            with self.assertRaises(wire.PortError):roots.create_root_tasks(enabled=value)

    async def test_actual_app_factory_one_root_budget_same_child_physical_lock_and_cost(self):
        h = await self.make(actual_app=True)
        with patch.object(roots, 'ComputerRunBudget', wraps=ComputerRunBudget) as create:
            await h.accept(); self.assertEqual(create.call_count, 1)
            await h.admit()
            a = await self.send(h); b = await self.send(h, True)
            self.assertEqual(create.call_count, 1)
        budget = h.parents[0][0]
        original = h.producer._registry._receiver._row
        self.assertIs(original['service'].budget, budget)
        self.assertIs(h.producer._registry._rows[h.producer._owned(h.cap)['ref']]['budget'], budget)
        self.assertEqual((a['budgetRequest'], b['budgetRequest'], budget.requests), (1, 2, 2))
        self.assertEqual((h.lock.acquires, h.lock.releases), (1, 0))
        self.assertTrue(h.lock.locked())
        self.assertEqual(h.ledger.snapshot()['committedTokens'], h.used)
        self.assertTrue((await h.producer.close(h.cap))['closed'])
        self.assertEqual((h.lock.acquires, h.lock.releases), (1, 1))
        self.assertFalse(h.lock.locked())

    async def test_json_budget_screenshot_or_changed_goal_not_an_admission(self):
        h = await self.make()
        for intent in (roots.INTENT | {'budget':{}}, roots.INTENT | {'approved':True},
                       roots.INTENT | {'screenshot':'fake'}, dict(domain='computer', task='fixed-fixture-metadata'), {}):
            with self.assertRaisesRegex(wire.PortError, 'root_intent_denied'):
                await h.producer.accept(h.request, intent)
        self.assertEqual((h.lock.acquires, len(h.parents), len(h.approvals)), (0, 0, 0))

    async def test_rejected_and_non_boolean_approval_never_create_budget(self):
        h = await self.make()
        with patch.object(roots, 'ComputerRunBudget', wraps=ComputerRunBudget) as create:
            for value in (False, None, 1, {'approved':True}):
                h.approved = value
                with self.assertRaisesRegex(wire.PortError, 'root_not_approved'):
                    await h.producer.accept(secrets.token_hex(24), dict(roots.INTENT))
            self.assertEqual(create.call_count, 0)
        self.assertEqual(h.lock.acquires, 0)

    async def test_same_request_and_child_cannot_rebuild_budget(self):
        h = await self.make(); await h.accept(); await h.admit()
        with self.assertRaisesRegex(wire.PortError, 'root_child_reused'):await h.admit()
        await h.producer.close(h.cap)
        with self.assertRaisesRegex(wire.PortError, 'root_request_reused'):await h.accept()
        self.assertEqual((len(h.parents), h.lock.acquires), (1, 1))

    async def test_copy_and_foreign_cap_denied(self):
        h = await self.make(); other = await self.make(); await h.accept()
        for cap in (None, {}, dict(approved=True), copy.copy(h.cap), object()):
            with self.assertRaises(wire.PortError):await h.producer.admit_child(cap)
        with self.assertRaises(wire.PortError):await other.producer.admit_child(h.cap)
        self.assertEqual(h.calls, 0)

    async def test_cancel_before_delivery_tombstones_late_and_duplicate_cancel(self):
        h = await self.make()
        await h.producer.cancel(h.request)
        await h.producer.cancel(h.request)
        with self.assertRaisesRegex(wire.PortError, 'root_request_reused'):await h.accept()
        self.assertEqual(len(h.approvals), 0)

    async def test_cancel_resistant_late_approval_creates_no_budget_and_stays_pending(self):
        h = await self.make(); entered, release = asyncio.Event(), asyncio.Event()
        async def wait():
            entered.set()
            while not release.is_set():
                try:await release.wait()
                except asyncio.CancelledError:pass
        h.approval_hook = wait
        pending = asyncio.create_task(h.accept())
        await entered.wait(); await h.producer.cancel(h.request)
        with self.assertRaisesRegex(wire.PortError, 'cancelled'):await pending
        self.assertTrue(h.producer.snapshot()['approvalPending'])
        with self.assertRaisesRegex(wire.PortError, 'root_busy'):
            await h.producer.accept(secrets.token_hex(24), dict(roots.INTENT))
        release.set(); await asyncio.sleep(.01)
        self.assertTrue(h.producer.snapshot()['closed'])
        self.assertEqual((len(h.parents), h.calls, h.lock.acquires), (0, 0, 0))

    async def test_approval_wait_spends_original_deadline(self):
        h = await self.make()
        async def slow():h.mono += 31
        h.approval_hook = slow
        with self.assertRaisesRegex(wire.PortError, 'expired'):await h.accept()
        self.assertEqual((len(h.parents), h.lock.acquires), (0, 0))

    async def test_configuration_changed_while_approval_pending_denied(self):
        h = await self.make()
        async def changed():h.config['networkRevision'] = 'changed'
        h.approval_hook = changed
        with self.assertRaisesRegex(wire.PortError, 'configuration_changed'):await h.accept()
        self.assertEqual(len(h.parents), 0)

    async def test_clock_reversal_at_approval_denied_without_budget(self):
        h = await self.make()
        async def rollback():h.wall -= 1
        h.approval_hook = rollback
        with self.assertRaisesRegex(wire.PortError, 'clock_invalid'):await h.accept()
        self.assertEqual(len(h.parents), 0)

    async def test_parent_source_time_cannot_extend_original_deadline(self):
        h = await self.make(); h.source_hook = lambda:setattr(h, 'mono', 32.)
        with self.assertRaisesRegex(wire.PortError, 'expired'):await h.accept()
        self.assertEqual((h.calls, h.lock.acquires, h.lock.releases), (0, 1, 1))
        with self.assertRaisesRegex(wire.PortError, 'root_request_reused'):await h.accept()

    async def test_original_deadline_passed_to_registry_and_service_without_renewal(self):
        h = await self.make()
        async def wait():h.mono += 8
        h.approval_hook = wait
        await h.accept(); h.mono += 4; await h.admit()
        row = h.producer._registry._receiver._row
        self.assertLessEqual(row['deadline'], 31)
        self.assertLessEqual(row['service']._deadline, 31)
        h.mono = 31.01
        with self.assertRaisesRegex(wire.PortError, 'expired'):await h.rpc('execute', h.payload())
        self.assertFalse(h.lock.locked()); self.assertEqual(h.calls, 0)

    async def test_child_close_returns_borrow_but_root_keeps_physical_lock(self):
        h = await self.make(); await h.accept(); await h.admit()
        self.assertEqual((await h.rpc('close'))['code'], 'closed')
        self.assertTrue(h.lock.locked()); self.assertEqual(h.lock.releases, 0)
        await h.producer.close(h.cap)
        self.assertEqual(h.lock.releases, 1)

    async def test_close_before_child_admission_releases_once(self):
        h = await self.make(); await h.accept()
        self.assertTrue((await h.producer.close(h.cap))['closed'])
        await h.producer.close(h.cap)
        self.assertEqual(h.lock.releases, 1)
        with self.assertRaises(wire.PortError):await h.admit()

    async def test_another_root_on_same_physical_lock_is_busy_without_fallback(self):
        h = await self.make(); other = await self.make(lock=h.lock)
        await h.accept(); await h.admit()
        with self.assertRaisesRegex(wire.PortError, 'shared_lock_busy'):await other.accept()
        self.assertTrue(h.lock.locked()); self.assertEqual(other.calls, 0)
        await h.producer.close(h.cap)
        with self.assertRaisesRegex(wire.PortError, 'root_request_reused'):await other.accept()

    async def test_cancel_resistant_provider_retains_physical_lock_until_actual_completion(self):
        h = await self.make(); await h.accept(); await h.admit()
        entered, release = asyncio.Event(), asyncio.Event()
        async def resist():
            entered.set()
            while not release.is_set():
                try:await release.wait()
                except asyncio.CancelledError:pass
        h.model_hook = resist
        self.assertEqual((await h.rpc('execute', h.payload()))['code'], 'accepted')
        await entered.wait()
        state = await h.producer.cancel(h.request)
        self.assertFalse(state['closed']); self.assertTrue(state['cleanupPending'])
        self.assertTrue(h.lock.locked()); self.assertEqual(h.lock.releases, 0)
        release.set()
        for _ in range(100):
            state = await h.producer.close(h.cap)
            if state['closed']:break
            await asyncio.sleep(.002)
        self.assertTrue(state['closed']); self.assertEqual((h.calls, h.lock.releases), (1, 1))
        self.assertTrue(h.ledger.snapshot()['usageUnknown'])
        self.assertGreater(h.ledger.snapshot()['reservedTokens'], 0)
        self.assertEqual(h.ledger.snapshot()['settledAttempts'], 0)

    async def test_repeated_shutdown_after_registry_close_is_readonly_and_idempotent(self):
        h = await self.make(); await h.accept(); await h.admit()
        self.assertTrue((await h.producer.shutdown())['closed'])
        self.assertTrue(h.producer._registry.snapshot()['closed'])
        with patch.object(h.producer._registry, 'dispatch', side_effect=AssertionError('closed wire reused')):
            self.assertTrue((await h.producer.shutdown())['closed'])
            self.assertTrue((await h.producer.close(h.cap))['closed'])
        self.assertEqual((h.calls, h.lock.acquires, h.lock.releases), (0, 1, 1))

    async def test_repeated_shutdown_keeps_original_inflight_lock_and_unknown_usage(self):
        h = await self.make(); await h.accept(); await h.admit()
        entered, release = asyncio.Event(), asyncio.Event()
        async def resist():
            entered.set()
            while not release.is_set():
                try:await release.wait()
                except asyncio.CancelledError:pass
        h.model_hook = resist
        self.assertEqual((await h.rpc('execute', h.payload()))['code'], 'accepted')
        await asyncio.wait_for(entered.wait(), 1)
        try:
            for _ in range(2):
                state = await h.producer.shutdown()
                self.assertFalse(state['closed']); self.assertTrue(state['cleanupPending'])
                self.assertTrue(h.lock.locked()); self.assertEqual(h.lock.releases, 0)
                self.assertEqual(h.parents[0][0].snapshot()['modelCallsOutstanding'], 1)
        finally:
            release.set()
        for _ in range(100):
            state = await h.producer.shutdown()
            if state['closed']:break
            await asyncio.sleep(.002)
        self.assertTrue(state['closed']); self.assertEqual((h.calls, h.lock.releases), (1, 1))
        self.assertTrue(h.ledger.snapshot()['usageUnknown'])
        self.assertGreater(h.ledger.snapshot()['reservedTokens'], 0)
        self.assertEqual(h.ledger.snapshot()['settledAttempts'], 0)

    async def test_missing_d1_or_meter_cannot_silently_use_bare_service(self):
        h = await self.make(); h.producer._parent_ports = lambda *_:{}
        with self.assertRaisesRegex(wire.PortError, 'root_parent_sources_required'):await h.accept()
        self.assertFalse(h.lock.locked()); self.assertEqual(h.calls, 0)

    async def test_release_exception_retains_owner_and_never_retries(self):
        h = await self.make(); await h.accept(); h.lock.fail_release = True
        self.assertTrue((await h.producer.close(h.cap))['cleanupFailed'])
        await h.producer.close(h.cap)
        self.assertEqual(h.lock.releases, 1)
        self.assertTrue(h.lock.locked())
        with self.assertRaisesRegex(wire.PortError, 'root_busy'):
            await h.producer.accept(secrets.token_hex(24), dict(roots.INTENT))

    async def test_throwing_acquire_retains_owner_and_no_retry(self):
        h = await self.make(); h.lock.fail_acquire = True
        with self.assertRaisesRegex(wire.PortError, 'shared_lock_unavailable'):await h.accept()
        self.assertTrue(h.producer.snapshot()['cleanupFailed'])
        self.assertEqual((h.lock.acquires, h.calls), (1, 0))

    async def test_foreign_budget_binding_lock_and_copied_lease_denied(self):
        h = await self.make(); await h.accept(); row = h.producer._owned(h.cap)
        args = dict(lock=h.lock, budget=row['budget'], binding=row['binding'])
        for proof, changes in ((copy.copy(row['lease']), {}), ({'approved':True}, {}),
                (row['lease'], dict(budget=ComputerRunBudget(1, max_output_tokens=64))),
                (row['lease'], dict(lock=CountingLock())),
                (row['lease'], dict(binding=row['binding'] | {'generation':9}))):
            with self.assertRaises(wire.PortError):locks.borrow_root(proof, **(args | changes))
        self.assertEqual(h.lock.acquires, 1)

    async def test_lease_is_one_shot_and_cannot_return_twice(self):
        h = await self.make(); await h.accept(); row = h.producer._owned(h.cap)
        borrowed = locks.borrow_root(row['lease'], lock=h.lock, budget=row['budget'], binding=row['binding'])
        self.assertTrue(borrowed.acquire()); self.assertFalse(borrowed.acquire())
        borrowed.release()
        with self.assertRaises(wire.PortError):borrowed.release()
        with self.assertRaises(wire.PortError):
            locks.borrow_root(row['lease'], lock=h.lock, budget=row['budget'], binding=row['binding'])
        self.assertTrue(h.lock.locked())

    async def test_ordinary_admission_cannot_reenter_an_already_held_root_lock(self):
        h = await self.make(); await h.accept()
        legacy = Harness(lock=h.lock)
        with self.assertRaisesRegex(wire.PortError, 'shared_lock_busy'):await legacy.admit()
        self.assertTrue(h.lock.locked()); self.assertEqual(legacy.calls, 0)
        await legacy.receiver.revoke()

    async def test_initial_config_read_spends_root_deadline_before_any_confirmation(self):
        h = await self.make()
        def slow():
            h.mono += 31
            return h.config
        h.producer._configuration = slow
        with self.assertRaisesRegex(wire.PortError, 'expired'):await h.accept()
        self.assertEqual((len(h.approvals), len(h.parents), h.lock.acquires), (0, 0, 0))

    async def test_expired_unborrowed_root_timer_releases_without_next_rpc(self):
        h = await self.make(); await h.accept(); h.mono += 31
        for _ in range(30):
            if h.producer.snapshot()['closed']:break
            await asyncio.sleep(.004)
        self.assertTrue(h.producer.snapshot()['closed'])
        self.assertEqual(h.producer.snapshot()['reason'], 'expired')
        self.assertEqual(h.lock.releases, 1)

    async def test_config_changed_unborrowed_root_timer_releases_without_next_rpc(self):
        h = await self.make(); await h.accept(); h.config['epoch'] += 1
        for _ in range(30):
            if h.producer.snapshot()['closed']:break
            await asyncio.sleep(.004)
        self.assertTrue(h.producer.snapshot()['closed'])
        self.assertEqual(h.producer.snapshot()['reason'], 'configuration_changed')

    async def test_cancellation_tombstone_idempotent_at_capacity(self):
        h = await self.make()
        for _ in range(64):await h.producer.cancel(secrets.token_hex(24))
        old = next(iter(h.producer._rows))
        self.assertTrue((await h.producer.cancel(old))['closed'])
        with self.assertRaisesRegex(wire.PortError, 'root_capacity'):
            await h.producer.cancel(secrets.token_hex(24))

    async def test_old_root_cancel_does_not_stop_new_original_root(self):
        h = await self.make(); await h.accept(); await h.admit()
        old_request = h.request
        await h.producer.close(h.cap)
        h.request = secrets.token_hex(24)
        h.claim = dict(bootRef=h.boot, runId=h.request, generation=2)
        await h.accept(); await h.admit()
        await h.producer.cancel(old_request)
        self.assertTrue(h.lock.locked())
        self.assertEqual((await self.send(h))['code'], 'model_settled')
        self.assertIsNot(h.parents[0][0], h.parents[1][0])
        self.assertEqual((h.parents[0][0].requests, h.parents[1][0].requests), (0, 1))

    async def test_cross_loop_root_proof_cannot_be_borrowed(self):
        h = await self.make(); await h.accept(); row = h.producer._owned(h.cap)
        async def foreign():
            with self.assertRaisesRegex(wire.PortError, 'root_loop_denied'):
                locks.borrow_root(row['lease'], lock=h.lock, budget=row['budget'], binding=row['binding'])
        await asyncio.to_thread(lambda:asyncio.run(foreign()))
        await h.admit()
        self.assertEqual(h.lock.acquires, 1)

    async def test_live_legacy_physical_lock_denial_never_releases_foreign_owner(self):
        h = await self.make(); self.assertTrue(h.lock.acquire())
        with self.assertRaisesRegex(wire.PortError, 'shared_lock_busy'):await h.accept()
        self.assertTrue(h.lock.locked()); self.assertEqual(h.lock.releases, 0)
        h.lock.release()

    async def test_source_exception_private_text_not_exposed_and_own_lock_released(self):
        h = await self.make()
        def bad(*_):raise wire.PortError('owned_private_source_detail')
        h.producer._parent_ports = bad
        with self.assertRaisesRegex(wire.PortError, '^root_source_unavailable$'):await h.accept()
        self.assertFalse(h.lock.locked())
        self.assertNotIn('owned_private_source_detail', json.dumps(h.producer.snapshot()))

    async def test_external_accept_cancellation_never_uses_late_approval(self):
        h = await self.make(); entered, release = asyncio.Event(), asyncio.Event()
        async def resist():
            entered.set()
            while not release.is_set():
                try:await release.wait()
                except asyncio.CancelledError:pass
        h.approval_hook = resist
        task = asyncio.create_task(h.accept()); await entered.wait(); task.cancel()
        with self.assertRaises(asyncio.CancelledError):await task
        self.assertTrue(h.producer.snapshot()['cleanupPending'])
        release.set(); await asyncio.sleep(.01)
        self.assertTrue(h.producer.snapshot()['closed'])
        self.assertEqual((h.calls, len(h.parents)), (0, 0))

    async def test_configuration_change_during_active_child_zero_send_and_releases_root(self):
        h = await self.make(); await h.accept(); await h.admit(); h.config['epoch'] += 1
        for _ in range(30):
            if h.producer.snapshot()['closed']:break
            await asyncio.sleep(.004)
        self.assertTrue(h.producer.snapshot()['closed'])
        self.assertEqual((h.calls, h.lock.releases), (0, 1))

    async def test_replayed_execute_ack_loss_cannot_duplicate_actual_call(self):
        h = await self.make(); await h.accept(); await h.admit()
        raw = h.frame('execute', h.payload())
        await h.producer.rpc(h.cap, raw)  # discard original ACK
        with self.assertRaises(wire.PortError):await h.producer.rpc(h.cap, raw)
        await h.settled()
        self.assertEqual((h.calls, h.parents[0][0].requests), (1, 1))

    async def test_all_64_root_tombstones_retained_and_new_request_denied(self):
        h = await self.make()
        for _ in range(64):await h.producer.cancel(secrets.token_hex(24))
        with self.assertRaisesRegex(wire.PortError, 'root_request_reused'):await h.accept()
        self.assertEqual((len(h.approvals), h.lock.acquires), (0, 0))
