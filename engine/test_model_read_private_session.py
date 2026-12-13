"""MR8 original ledger, once admission and private frame counterexamples."""
import asyncio
import base64
import hashlib
import time
import unittest
from unittest.mock import patch

from core import model_read_private_session as session
from core.computer_run_budget import ComputerRunBudget


def original_budget():
    budget = ComputerRunBudget(3, max_output_tokens=128, reported_total_limit=256)
    n = budget.reserve([dict(role='user', content='own prior')], semantic=True)
    budget.report_usage(n, dict(prompt_tokens=2, completion_tokens=1, total_tokens=3))
    budget.complete_request(n)
    return budget


class PrivateDataTests(unittest.TestCase):
    def test_disabled_does_not_construct_budget_or_touch_ports(self):
        with patch.object(session, 'PrivateReadSessionForTest', side_effect=AssertionError('touched')):
            self.assertIsNone(session.create_private_read_session_for_test(budget=object()))
        with self.assertRaisesRegex(session.PrivateReadError, 'enablement_invalid'):
            session.create_private_read_session_for_test(enabled=1)

    def test_wire_requires_bounded_canonical_unique_keys(self):
        self.assertEqual(session.decode_frame(b'{"x":1}\n'), {'x': 1})
        for raw in (b'{"x":1,"x":1}\n', b'{ "x":1}\n', b'{"x":NaN}\n', b'{}', b'\xff\n', b'x'*32769, b'[]\n'):
            with self.subTest(raw=raw[:25]), self.assertRaises(session.PrivateReadError):
                session.decode_frame(raw)


class PrivateSessionTests(unittest.IsolatedAsyncioTestCase):
    async def own(self, *, case='normal', budget=None, lock=None, lifetime=10):
        budget = original_budget() if budget is None else budget
        lock = asyncio.Lock() if lock is None else lock
        binding = dict(ownerRef='a'*48, runId='b'*48, nonce='c'*48, generation=1, revision='revision1')
        owner = session.create_private_read_session_for_test(enabled=True, budget=budget, shared_lock=lock, binding=binding,
            deadline=time.monotonic()+lifetime, expires_at_ms=int((time.time()+lifetime)*1000), case=case)
        self.addAsyncCleanup(owner.close)
        await owner.start()
        return owner, budget, lock

    async def call(self, o, op, payload=None):
        return await o.handle(dict(protocol=session.PROTOCOL, **{k: o._binding[k] for k in ('ownerRef', 'runId', 'nonce', 'generation')},
            sequence=o._sequence+1, operation=op, payload={} if payload is None else payload))

    async def ready(self, o):
        frozen = None
        for stage in ('source', 'metadata', 'body', 'forward'):
            r = await self.call(o, 'consent', dict(stage=stage, approved=True, requestHash=frozen['requestHash'] if frozen else None))
            self.assertTrue(r['ok'])
            if stage == 'body':
                frozen = r['payload']['frozen']
        return frozen

    async def finish_work(self, o):
        await asyncio.wait_for(asyncio.shield(o._task), 5)

    async def test_same_original_budget_exists_before_confirm_and_pays_actual_mr2_flow(self):
        o, b, lock = await self.own()
        self.assertEqual(b.requests, 1)
        self.assertTrue(lock.locked())
        frozen = await self.ready(o)
        raw = base64.b64decode(frozen['rawBase64'], validate=True)
        self.assertEqual(hashlib.sha256(raw).hexdigest(), frozen['requestHash'])
        self.assertIn(b'"messages"', raw)
        self.assertIs(o._flow._budget, b)
        r = await self.call(o, 'dispatch', {'requestHash': frozen['requestHash']})
        self.assertTrue(r['ok'])
        await self.finish_work(o)
        state = o.status()
        self.assertEqual(state['operation'], 'preview_verified')
        self.assertTrue(state['formatterExited'])
        self.assertEqual(state['formatterExitCode'], 0)
        self.assertEqual(b.requests, 2)
        self.assertEqual(b.snapshot()['reportedTotalTokensLowerBound'], 15)
        self.assertTrue(o.status()['sharedLockHeld'])
        closed = await o.close()
        self.assertTrue(closed['closed'])
        self.assertEqual(closed['cleanup'], 'complete')
        self.assertFalse(lock.locked())
        self.assertTrue(closed['dataReleased'])
        self.assertFalse(closed['auditBound'])

    async def test_refuse_each_stage_without_new_reservation_or_retry(self):
        for target in ('source', 'metadata', 'body', 'forward'):
            with self.subTest(stage=target):
                o, b, lock = await self.own()
                for stage in ('source', 'metadata', 'body', 'forward'):
                    r = await self.call(o, 'consent', dict(stage=stage, approved=stage != target,
                        requestHash=o._meta['requestHash'] if stage == 'forward' else None))
                    if stage == target:
                        self.assertEqual(r['code'], stage+'_denied')
                        break
                self.assertEqual(b.requests, 1)
                self.assertEqual(o.status()['modelCallsStarted'], 0)
                await o.close()
                self.assertFalse(lock.locked())

    async def test_hold_cancel_late_receipt_stays_in_original_budget_and_lock(self):
        o, b, lock = await self.own(case='hold')
        frozen = await self.ready(o)
        await self.call(o, 'dispatch', {'requestHash': frozen['requestHash']})
        await o._flow._model.started.wait()
        await self.call(o, 'cancel')
        await asyncio.sleep(.03)
        self.assertTrue(o.status()['taskPending'])
        self.assertEqual(b.snapshot()['modelCallsOutstanding'], 1)
        self.assertTrue(lock.locked())
        await self.call(o, 'release')
        await self.finish_work(o)
        self.assertEqual(b.snapshot()['reportedTotalTokensLowerBound'], 15)
        self.assertEqual(b.snapshot()['modelCallsOutstanding'], 0)
        self.assertEqual(o.status()['reason'], 'cancelled')
        self.assertEqual((await o.close())['cleanup'], 'complete')

    async def test_unknown_response_keeps_reservation_and_missing_usage(self):
        o, b, _ = await self.own(case='unknown')
        f = await self.ready(o)
        await self.call(o, 'dispatch', {'requestHash': f['requestHash']})
        await self.finish_work(o)
        self.assertTrue(o.status()['modelOutcomeUnknown'])
        self.assertEqual(b.requests, 2)
        self.assertEqual(b.snapshot()['reportedTotalTokensLowerBound'], 3)
        self.assertEqual(b.snapshot()['usageReceiptsMissing'], 1)
        self.assertEqual((await o.close())['cleanup'], 'complete')

    async def test_replayed_sequence_and_wrong_owner_nonce_generation_fail_closed(self):
        for change in ({'sequence': 0}, {'sequence': True}, {'ownerRef': 'd'*48}, {'nonce': 'd'*48}, {'generation': True}, {'runId': 'd'*48}):
            with self.subTest(change=change):
                o, b, _ = await self.own()
                f = dict(protocol=session.PROTOCOL, **{k: o._binding[k] for k in ('ownerRef', 'runId', 'nonce', 'generation')}, sequence=1, operation='state', payload={})
                f.update(change)
                with self.assertRaises(session.PrivateReadError):
                    await o.handle(f)
                self.assertEqual(o.status()['reason'], 'protocol_invalid')
                self.assertEqual(b.requests, 1)

    async def test_hash_change_or_duplicate_dispatch_never_mints_second_attempt(self):
        o, b, _ = await self.own()
        await self.ready(o)
        r = await self.call(o, 'dispatch', {'requestHash': '0'*64})
        self.assertEqual(r['code'], 'dispatch_denied')
        self.assertEqual(b.requests, 1)
        o2, b2, _ = await self.own(case='hold')
        f = await self.ready(o2)
        await self.call(o2, 'dispatch', {'requestHash': f['requestHash']})
        r = await self.call(o2, 'dispatch', {'requestHash': f['requestHash']})
        self.assertEqual(r['code'], 'dispatch_denied')
        await o2.close()
        self.assertEqual(b2.requests, 2)

    async def test_old_budget_reuse_copied_budget_and_shared_lock_conflict(self):
        o, b, lock = await self.own()
        with self.assertRaisesRegex(session.PrivateReadError, 'session_ports_invalid'):
            await self.own(budget=b)
        with self.assertRaisesRegex(session.PrivateReadError, 'session_ports_invalid'):
            await self.own(budget={})
        other = original_budget()
        with self.assertRaisesRegex(session.PrivateReadError, 'shared_lock_busy'):
            await self.own(budget=other, lock=lock)
        self.assertTrue(lock.locked())
        await o.close()
        self.assertFalse(lock.locked())

    async def test_deadline_not_renewed_by_late_consent(self):
        o, b, _ = await self.own(lifetime=.04)
        expires = o.status()['expiresAtMs']
        await asyncio.sleep(.06)
        r = await self.call(o, 'consent', dict(stage='source', approved=True, requestHash=None))
        self.assertEqual(r['code'], 'expired')
        self.assertEqual(o.status()['expiresAtMs'], expires)
        self.assertEqual(b.requests, 1)

    async def test_forward_requires_exact_mr1_hash_and_no_extra_budget_fields(self):
        for change in ({'requestHash': '0'*64}, {'approved': 'yes'}, {'newBudget': True}):
            with self.subTest(change=change):
                o, b, _ = await self.own()
                for stage in ('source', 'metadata', 'body'):
                    await self.call(o, 'consent', dict(stage=stage, approved=True, requestHash=None))
                p = dict(stage='forward', approved=True, requestHash=o._meta['requestHash'])
                p.update(change)
                r = await self.call(o, 'consent', p)
                self.assertEqual(r['code'], 'consent_invalid')
                self.assertEqual(b.requests, 1)

    async def test_close_is_idempotent_and_does_not_revoke_other_lock_owner(self):
        o, b, lock = await self.own()
        a = await o.close()
        again = await o.close()
        self.assertTrue(a['closed'] and again['closed'])
        self.assertEqual(a['cleanup'], again['cleanup'])
        self.assertEqual(b.requests, 1)
        await lock.acquire()
        await o.close()
        self.assertTrue(lock.locked())
        lock.release()
