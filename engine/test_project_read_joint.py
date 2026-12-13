"""PR3 fixed-owned source only. Real Windows workers, original budget, no API."""
import asyncio
import hashlib
import json
import secrets
import time
import unittest

from core.computer_run_budget import ComputerRunBudget, CANCELLED
from core.local_code_pipe import create_owned_project_read_pipe_for_test, PipeError, ROOT
from core import local_code_channel as wire
import test_project_read_windows as unit

EVIDENCE = ROOT / '.runtime-cache/project-read-pr3-20261030'
ROWS = []


def tearDownModule():
    EVIDENCE.mkdir(exist_ok=True)
    (EVIDENCE/'joint-cases.json').write_text(json.dumps(ROWS, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')


class PrepareTests(unittest.TestCase):
    setUp = unit.ReaderTests.setUp
    make = unit.ReaderTests.make

    def test_prepare_and_reverify_never_read_body(self):
        obj = self.make()
        result = obj.prepare()
        self.assertTrue(result['ok'])
        self.assertEqual(result['identity'], obj.verify_prepared())
        self.assertEqual(self.native.reads, [])
        self.assertEqual(obj.status()['readBytes'], 0)
        self.assertTrue(obj.capture()['ok'])
        self.assertEqual(obj.status()['readBytes'], len(self.native.data))
        self.assertEqual(obj.status()['cleanup'], 'complete')

    def test_original_expiry_after_metadata_prevents_body(self):
        obj = self.make()
        self.assertTrue(obj.prepare()['ok'])
        self.now = 9000
        self.assertFalse(obj.capture()['ok'])
        self.assertEqual(self.native.reads, [])
        self.assertEqual(obj.status()['cleanup'], 'complete')

    def test_shrunken_original_physical_budget(self):
        obj = self.make(physical_read_limit=1)
        self.assertTrue(obj.prepare()['ok'])
        self.assertFalse(obj.capture()['ok'])
        self.assertEqual(self.native.reads, [])
        self.assertEqual(obj.status()['cleanup'], 'complete')


class JointTests(unittest.IsolatedAsyncioTestCase):
    def make(self, *, fault='none', max_actions=30, read_bytes=524288, lifetime=12, **kw):
        binding = dict(runId=secrets.token_hex(24), parentRef=secrets.token_hex(24), rootRef=secrets.token_hex(24),
                       rootVersion='owned-native-v1', recipientVersion='local-only-v1', generation=1)
        budget = ComputerRunBudget(4, max_output_tokens=10)
        # A preceding fake-model call belongs to this exact original budget.
        n = budget.reserve([dict(role='user', content='owned fake prior')], semantic=True)
        budget.complete_request(n)
        current = dict(binding)
        deadline, expires = time.monotonic()+lifetime, time.time_ns()//1000000+int(lifetime*1000)
        pipe = create_owned_project_read_pipe_for_test(enabled=True, binding=binding, deadline=deadline,
            expires_at_ms=expires, budget=budget, current=lambda: current, max_actions=max_actions,
            source=dict(variant='small', fault=fault, readBytes=read_bytes, ackDelayMs=0), **kw)
        self.addAsyncCleanup(pipe.aclose, 1)
        return pipe, budget, current

    async def start(self, **kw):
        pipe, budget, current = self.make(**kw)
        await pipe.start()
        pipe.claim(pipe.binding, pipe.deadline, pipe.expires_at_ms, budget=budget)
        return pipe, budget, current

    async def query(self, pipe, kind, data=None):
        request = dict(version=wire.VERSION, binding=pipe.binding, requestId=secrets.token_hex(24),
                       sequence=pipe._sequence+1, operation='query', arguments=dict(kind=kind, data=data or {}))
        reply = wire.decode(await pipe.exchange(wire.encode(request)))
        self.assertTrue(reply['ok'], reply)
        return reply['result']

    async def closed(self, pipe):
        pipe.cancel()
        status = await pipe.aclose(1)
        for _ in range(3):
            if status['cleanup'] == 'complete':
                break
            status = await pipe.aclose(1)
        self.assertEqual(status['cleanup'], 'complete', status)
        self.assertTrue(all(w['exited'] for w in status['nativeWorkers']))
        events = []
        if pipe.receipt:
            audit = pipe.receipt['audit']
            target = (ROOT/audit['path']).resolve(strict=True)
            self.assertTrue(target.is_relative_to(ROOT/'.runtime-cache'))
            raw = target.read_bytes()
            self.assertEqual(hashlib.sha256(raw).hexdigest(), audit['sha256'])
            events = [json.loads(x) for x in raw.splitlines()]
        ROWS.append(dict(test=self.id(), status=status, receipt=pipe.receipt, events=events))
        return status, events

    async def test_default_off_and_no_replacement_budget(self):
        self.assertIsNone(create_owned_project_read_pipe_for_test())
        pipe, budget, _ = await self.start()
        self.assertIs(pipe.source_budget, budget)
        self.assertEqual(budget.requests, 1)
        with self.assertRaises(PipeError):
            pipe.claim(pipe.binding, pipe.deadline, pipe.expires_at_ms, budget=ComputerRunBudget(4))
        await self.closed(pipe)

    async def test_metadata_approval_bounded_read_search_original_audit_actual_exit(self):
        pipe, budget, _ = await self.start()
        selected = await self.query(pipe, 'select')
        self.assertEqual(selected['phase'], 'awaiting_confirmation', selected)
        self.assertFalse(selected['bodyRead'])
        self.assertEqual(selected['io']['readBytes'], 0)
        ready = await self.query(pipe, 'approve', dict(nativeDecision=True))
        self.assertEqual(ready['phase'], 'ready', ready)
        self.assertTrue(ready['native']['exited'])
        self.assertEqual(ready['actionsUsed'], 7)
        listing = await self.query(pipe, 'list', dict(dirRef=ready['root']['rootDirRef'], pageSize=32, cursor=None))
        self.assertTrue(listing['ok'], listing)
        directory = next(r for r in listing['result']['entries'] if r['kind'] == 'directory')
        listing = await self.query(pipe, 'list', dict(dirRef=directory['ref'], pageSize=32, cursor=None))
        row = next(r for r in listing['result']['entries'] if r['kind'] == 'file')
        read = await self.query(pipe, 'read', dict(fileRef=row['ref'], offset=0, maxBytes=64))
        self.assertTrue(read['ok'], read)
        search = await self.query(pipe, 'search', dict(dirRef=ready['root']['rootDirRef'], query='owned', maxMatches=4, cursor=None))
        self.assertTrue(search['ok'], search)
        self.assertEqual(budget.requests, 1)
        self.assertLessEqual(ready['expiresAtMs'], pipe.expires_at_ms)
        _, events = await self.closed(pipe)
        self.assertEqual(events[-1]['stage'], 'closing')
        self.assertFalse(events[-1]['nativeIO']['cleanupPending'])
        self.assertGreater(events[-1]['nativeIO']['readBytes'], 0)

    async def test_denial_zero_body_no_retry_and_closed_audit(self):
        pipe, _, _ = await self.start()
        await self.query(pipe, 'select')
        denied = await self.query(pipe, 'approve', dict(nativeDecision=False))
        self.assertNotEqual(denied['phase'], 'ready')
        self.assertEqual(denied['io']['readBytes'], 0)
        self.assertTrue(denied['native']['exited'])
        self.assertIsNone(denied['root'])
        again = await self.query(pipe, 'approve', dict(nativeDecision=True))
        self.assertEqual(again['io']['readBytes'], 0)
        status, _ = await self.closed(pipe)
        self.assertFalse(status['failed'], status)

    async def test_original_action_limit_prevents_capture(self):
        pipe, _, _ = await self.start(max_actions=6)
        await self.query(pipe, 'select')
        result = await self.query(pipe, 'approve', dict(nativeDecision=True))
        self.assertNotEqual(result['phase'], 'ready')
        self.assertEqual(result['actionsUsed'], 6)
        self.assertEqual(result['io']['readBytes'], 0)
        await self.closed(pipe)

    async def test_original_byte_limit_prevents_body(self):
        pipe, _, _ = await self.start(read_bytes=1)
        await self.query(pipe, 'select')
        result = await self.query(pipe, 'approve', dict(nativeDecision=True))
        self.assertNotEqual(result['phase'], 'ready')
        self.assertEqual(result['io']['readBytes'], 0)
        await self.closed(pipe)

    async def test_read_ack_lost_is_unknown_no_result_actual_exit(self):
        pipe, _, _ = await self.start(fault='read_count_unknown')
        await self.query(pipe, 'select')
        result = await self.query(pipe, 'approve', dict(nativeDecision=True))
        self.assertNotEqual(result['phase'], 'ready')
        self.assertTrue(result['io']['readBytesUnknown'], result)
        self.assertTrue(result['native']['exited'])
        self.assertIsNone(result['root'])
        await self.closed(pipe)

    async def test_close_ack_lost_withholds_result_even_after_worker_exit(self):
        pipe, _, _ = await self.start(fault='close_ack_lost')
        await self.query(pipe, 'select')
        result = await self.query(pipe, 'approve', dict(nativeDecision=True))
        self.assertNotEqual(result['phase'], 'ready')
        self.assertTrue(result['native']['exited'])
        self.assertIsNone(result['root'])
        await self.closed(pipe)

    async def test_original_budget_and_binding_change_revoke_existing_worker(self):
        for change in ['binding', 'budget']:
            pipe, budget, current = await self.start()
            await self.query(pipe, 'select')
            if change == 'binding':
                current['generation'] += 1
            else:
                budget.finish(CANCELLED)
            with self.assertRaises(PipeError):
                await self.query(pipe, 'approve', dict(nativeDecision=True))
            await self.closed(pipe)

    async def test_audit_ack_failure_prevents_native_start(self):
        pipe, _, _ = await self.start(journal_fault='before_ack')
        result = await self.query(pipe, 'select')
        self.assertNotEqual(result['phase'], 'ready')
        self.assertFalse(result['native']['started'])
        self.assertEqual(result['io']['readBytes'], 0)
        await self.closed(pipe)

    async def test_original_expiry_does_not_create_a_new_approval_window(self):
        pipe, _, _ = await self.start(lifetime=1.5)
        selected = await self.query(pipe, 'select')
        self.assertEqual(selected['io']['readBytes'], 0)
        await asyncio.sleep(max(0, pipe.deadline-time.monotonic())+.02)
        with self.assertRaisesRegex(PipeError, 'expired'):
            await self.query(pipe, 'approve', dict(nativeDecision=True))
        _, events = await self.closed(pipe)
        self.assertEqual(events[-1]['nativeIO']['readBytes'], 0)

    async def test_audit_settlement_ack_failure_retains_io_and_closes_original_owner(self):
        for at in [2, 4, 14]:
            pipe, _, _ = await self.start(journal_fault='before_ack', journal_fail_at=at)
            result = await self.query(pipe, 'select')
            if result['phase'] == 'awaiting_confirmation':
                result = await self.query(pipe, 'approve', dict(nativeDecision=True))
            self.assertNotEqual(result['phase'], 'ready')
            self.assertEqual(result['reason'], 'audit_failed')
            self.assertIsNone(result['root'])
            self.assertTrue(result['native']['exited'])
            status, _ = await self.closed(pipe)
            self.assertFalse(status['failed'], status)
            self.assertEqual(pipe.receipt['parent']['journal']['pendingHandles'], 0)
            self.assertTrue(pipe.receipt['parent']['journal']['failed'])
            if at == 14:
                self.assertGreater(pipe.receipt['parent']['sourceImport']['io']['readBytes'], 0)

    async def test_cancel_during_inflight_approval_never_publishes_or_replays(self):
        pipe, _, _ = await self.start(fault='hold_read_ack')
        await self.query(pipe, 'select')
        pending = asyncio.create_task(self.query(pipe, 'approve', dict(nativeDecision=True)))
        await asyncio.sleep(.025)
        pipe.cancel()
        with self.assertRaises(PipeError):
            await pending
        status, _ = await self.closed(pipe)
        self.assertEqual(status['outstanding'], 0)

    async def test_owned_parent_process_crash_still_requires_native_exit_witness(self):
        pipe, _, _ = await self.start()
        selected = await self.query(pipe, 'select')
        self.assertFalse(selected['native']['exited'])
        pipe._process.kill()  # exact Process created by this test, no PID scan
        status, _ = await self.closed(pipe)
        self.assertTrue(status['failed'])
        self.assertTrue(status['nativeWorkers'][0]['exited'])

    async def test_stale_refs_and_mutation_operations_cannot_escape_read_only_scope(self):
        pipe, _, _ = await self.start()
        await self.query(pipe, 'select')
        ready = await self.query(pipe, 'approve', dict(nativeDecision=True))
        self.assertEqual(ready['phase'], 'ready')
        stale = await self.query(pipe, 'read', dict(fileRef='0'*48, offset=0, maxBytes=64))
        self.assertFalse(stale['ok'])
        self.assertEqual(stale['code'], 'ref_invalid')
        request = dict(version=wire.VERSION, binding=pipe.binding, requestId=secrets.token_hex(24), sequence=pipe._sequence+1,
                       operation='query', arguments=dict(kind='write', data=dict(path='D:/user')))
        rejected = wire.decode(await pipe.exchange(wire.encode(request)))
        self.assertFalse(rejected['ok'])
        self.assertEqual(rejected['code'], 'arguments_invalid')
        await self.closed(pipe)
