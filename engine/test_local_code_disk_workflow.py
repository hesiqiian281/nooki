"""CA5-2 original budget + owned disk parent/pipe/journal/fake-model joint tests."""
import asyncio
import hashlib
import json
import tempfile
import time
import unittest
from unittest.mock import patch
from pathlib import Path

from core.computer_run_budget import ComputerRunBudget, CANCELLED
from core.local_code_pipe import create_synthetic_code_pipe_for_test, PipeError, ROOT
from core.local_code_workflow import create_synthetic_code_workflow_for_test
from core import local_code_channel as channel
from test_local_code_workflow import BINDING, USAGE, FakeModel, CASES

SOURCE = dict(variant='workflow', fault='none', readBytes=524288, ackDelayMs=0)
EVIDENCE = Path(tempfile.mkdtemp(prefix='ca5-2-joint-evidence-', dir=ROOT/'.runtime-cache'))
ROWS = []


def tearDownModule():
    (EVIDENCE/'cases.json').write_text(json.dumps(ROWS, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
    print('CA52_JOINT_EVIDENCE='+str((EVIDENCE/'cases.json').relative_to(ROOT)).replace('\\', '/'))


class DiskWorkflowTests(unittest.IsolatedAsyncioTestCase):
    def make(self, *, source=None, single=False, limit=None, **options):
        budget = ComputerRunBudget(4, single_frame=single, max_output_tokens=10, reported_total_limit=limit)
        number = budget.reserve([dict(role='user', content='prior synthetic model call')], semantic=True)
        budget.require_receipt(number); budget.report_usage(number, USAGE); budget.complete_request(number)
        current = dict(BINDING)
        deadline, expires = time.monotonic()+8, time.time_ns()//1000000+8000
        pipe = create_synthetic_code_pipe_for_test(enabled=True, binding=BINDING, deadline=deadline,
            expires_at_ms=expires, source={**SOURCE, **(source or {})}, budget=budget, current=lambda: current, **options)
        self.addAsyncCleanup(pipe.aclose, 1)
        return pipe, budget, current, deadline, expires

    async def closed(self, pipe, expected_failure=False):
        state = await pipe.aclose(1)
        if state['cleanup'] == 'pending':
            state = await pipe.aclose(1)
        self.assertEqual(state['cleanup'], 'complete')
        self.assertEqual(state['failed'], expected_failure)
        self.assertEqual(state['exitCode'], 0)
        receipt = pipe.receipt
        self.assertIsNotNone(receipt)
        self.assertEqual(receipt['parent']['cleanup'], 'complete')
        self.assertLessEqual(receipt['effectiveExpiresAtMs'], receipt['originalExpiresAtMs'])
        files = []
        for value in (receipt.get('diskSource') or {}).get('files', []):
            target = (ROOT/value['path']).resolve(strict=True)
            self.assertTrue(target.is_relative_to(ROOT/'.runtime-cache'))
            actual = target.read_bytes()
            self.assertEqual(hashlib.sha256(actual).hexdigest(), value['seedSha256'])
            files.append({**value, 'actualSha256': hashlib.sha256(actual).hexdigest()})
        audit = receipt['audit']
        target = (ROOT/audit['path']).resolve(strict=True)
        self.assertTrue(target.is_relative_to(ROOT/'.runtime-cache'))
        raw = target.read_bytes()
        self.assertEqual(hashlib.sha256(raw).hexdigest(), audit['sha256'])
        events = [json.loads(line) for line in raw.decode('utf-8').splitlines()]
        artifacts = []
        for artifact in receipt['artifacts']:
            target = (ROOT/artifact['path']).resolve(strict=True)
            self.assertTrue(target.is_relative_to(ROOT/'.runtime-cache'))
            self.assertEqual(hashlib.sha256(target.read_bytes()).hexdigest(), artifact['sha256'])
            artifacts.append(artifact)
        ROWS.append(dict(test=self.id(), state=state, receipt=receipt, auditEvents=events,
                         sourceFiles=files, artifacts=artifacts))
        return receipt, events

    async def progress(self, pipe):
        for _ in range(500):
            if pipe.source_progress:
                self.assertGreater(pipe.source_progress['readBytes'], 0)
                return
            await asyncio.sleep(.001)
        self.fail('actual source read ACK was not held')

    async def test_default_off_and_source_requires_exact_original_budget(self):
        self.assertIsNone(create_synthetic_code_pipe_for_test())
        with self.assertRaises(PipeError):
            create_synthetic_code_pipe_for_test(enabled=True, binding=BINDING, deadline=time.monotonic()+1,
                expires_at_ms=time.time_ns()//1000000+1000, source=SOURCE)
        pipe, budget, _, deadline, expires = self.make()
        await pipe.start()
        with self.assertRaises(PipeError):
            create_synthetic_code_workflow_for_test(enabled=True, pipe=pipe, budget=ComputerRunBudget(4),
                binding=BINDING, goal='Synthetic only', deadline=deadline, expires_at_ms=expires,
                current=lambda: dict(BINDING), model_call=FakeModel())
        self.assertIs(pipe.source_budget, budget)
        await self.closed(pipe)

    async def test_CD27_complete_disk_import_original_model_budget_audit_export_and_actual_exit(self):
        pipe, budget, current, deadline, expires = self.make()
        await pipe.start()
        self.assertEqual(budget.requests, 1)
        self.assertEqual(pipe.import_receipt['physicalReadBytes'], 20)
        model = FakeModel()
        flow = create_synthetic_code_workflow_for_test(enabled=True, pipe=pipe, budget=budget, binding=BINDING,
            goal='Inspect and export the full synthetic patch only.', deadline=deadline, expires_at_ms=expires,
            current=lambda: current, model_call=model)
        self.assertIs(flow.budget, budget)
        result = await flow.run()
        self.assertEqual(result['code'], 'patch_export_verified')
        self.assertEqual(model.sequences, list(range(2, 10)))
        self.assertEqual((budget.requests, budget.snapshot()['usageReceiptsReceived']), (9, 9))
        self.assertFalse(result['goalVerified']); self.assertFalse(result['appliedVerified']); self.assertFalse(result['testsExecuted'])
        receipt, events = await self.closed(pipe)
        self.assertEqual(receipt['parent']['used'], 8)
        self.assertEqual(len(events), 17)
        self.assertEqual(events[0]['operation'], 'import_source')
        self.assertEqual(events[1]['io']['readBytes'], 20)
        self.assertEqual(events[1]['io']['captureId'], pipe.import_receipt['captureId'])
        self.assertTrue(receipt['artifacts'][0]['receiptMatched'])
        self.assertIsNone(receipt['sourceUnchanged'])  # runtime did not re-read source after its permit
        self.assertFalse(receipt['parent']['applicationParentLedgerBound'])

    async def test_CD25_import_and_describe_share_parent_action_limit(self):
        pipe, budget, current, deadline, expires = self.make(max_actions=7)
        await pipe.start()
        flow = create_synthetic_code_workflow_for_test(enabled=True, pipe=pipe, budget=budget, binding=BINDING,
            goal='Inspect and export only.', deadline=deadline, expires_at_ms=expires,
            current=lambda: current, model_call=FakeModel())
        result = await flow.run()
        self.assertEqual(result['code'], 'limit_exhausted')
        receipt, _ = await self.closed(pipe)
        self.assertEqual(receipt['parent']['used'], 7)
        self.assertEqual(receipt['artifacts'], [])

    async def test_CD25_original_model_budget_exhausted_before_boot_never_spawns(self):
        for options in (dict(single=True), dict(limit=3)):
            with self.subTest(options=options):
                pipe, budget, _, _, _ = self.make(**options)
                with self.assertRaises(PipeError) as error:
                    await pipe.start()
                self.assertEqual(error.exception.code, 'budget_exhausted')
                self.assertFalse(pipe.status()['started']); self.assertEqual(budget.requests, 1)

    async def test_CD25_binding_or_budget_revision_before_boot_never_spawns(self):
        for mode in ('binding', 'counter', 'limits'):
            with self.subTest(mode=mode):
                pipe, budget, current, _, _ = self.make()
                if mode == 'binding': current['generation'] += 1
                if mode == 'counter': budget.reserve([dict(role='user', content='other original call')], semantic=True)
                if mode == 'limits': budget.max_requests += 1
                with self.assertRaises(PipeError): await pipe.start()
                self.assertFalse(pipe.status()['started'])

    async def test_source_lookup_cannot_mutate_original_budget_after_its_precheck(self):
        pipe, budget, _, _, _ = self.make()
        def mutate():
            budget.max_requests += 1
            return dict(BINDING)
        pipe._current = mutate
        with self.assertRaises(PipeError) as error: await pipe.start()
        self.assertEqual(error.exception.code, 'parent_invalid')
        self.assertFalse(pipe.status()['started'])

    async def test_original_budget_cannot_spawn_a_second_disk_parent_or_rebind_after_close(self):
        pipe, budget, current, deadline, expires = self.make()
        options = dict(enabled=True, binding=BINDING, deadline=deadline, expires_at_ms=expires,
                       source=SOURCE, budget=budget, current=lambda: current)
        with self.assertRaises(PipeError): create_synthetic_code_pipe_for_test(**options)
        await pipe.aclose(1)
        with self.assertRaises(PipeError): create_synthetic_code_pipe_for_test(**options)
        self.assertEqual(budget.requests, 1)

    async def test_import_receipt_transport_rejects_foreign_snapshot_flags_and_bad_byte_accounting(self):
        for kind in ('snapshot', 'production', 'bytes', 'boolean'):
            with self.subTest(kind=kind):
                pipe, _, _, _, _ = self.make()
                original = channel.decode
                def changed(raw):
                    value = original(raw)
                    if type(value) is dict and value.get('version') == 'synthetic-code-disk-boot-v1' and value.get('code') == 'synthetic_result':
                        receipt = value['importReceipt']
                        if kind == 'snapshot': receipt['snapshotRef'] = 'f'*48
                        if kind == 'production': receipt['productionReady'] = True
                        if kind == 'bytes': receipt['physicalReadBytes'] += 1
                        if kind == 'boolean': receipt['files'] = True
                    return value
                with patch.object(channel, 'decode', changed):
                    with self.assertRaises(PipeError) as error: await pipe.start()
                self.assertEqual(error.exception.code, 'host_reply_invalid')
                self.assertIsNone(pipe.import_receipt); self.assertIsNone(pipe.descriptor)
                await self.closed(pipe)

    async def test_CD26_actual_read_journal_ACK_failure_is_not_a_boot_descriptor(self):
        for at, count in ((1, 0), (2, 20)):
            with self.subTest(at=at):
                pipe, budget, _, _, _ = self.make(journal_fault='before_ack', journal_fail_at=at)
                with self.assertRaises(PipeError) as error: await pipe.start()
                self.assertEqual(error.exception.code, 'audit_failed')
                self.assertIsNone(pipe.descriptor); self.assertIsNone(pipe.import_receipt)
                receipt, _ = await self.closed(pipe)
                self.assertEqual(receipt['parent']['sourceImport']['io']['readBytes'], count)
                self.assertEqual(budget.requests, 1)

    async def test_CD26_unknown_read_count_and_close_faults_remain_withheld(self):
        for fault in ('read_count_unknown', 'close_before', 'close_ack_lost', 'read_after_chunk'):
            with self.subTest(fault=fault):
                pipe, _, _, _, _ = self.make(source=dict(fault=fault))
                with self.assertRaises(PipeError): await pipe.start()
                self.assertIsNone(pipe.descriptor)
                receipt, events = await self.closed(pipe)
                self.assertEqual(events[-2]['stage'], 'withheld')
                self.assertEqual(receipt['parent']['sourceImport']['state'], 'withheld')
                if fault == 'read_count_unknown': self.assertTrue(events[-2]['io']['readBytesUnknown'])

    async def test_CD25_physical_read_limit_is_not_reset_by_bootstrap(self):
        pipe, _, _, _, _ = self.make(source=dict(readBytes=1))
        with self.assertRaises(PipeError): await pipe.start()
        receipt, events = await self.closed(pipe)
        self.assertEqual(receipt['parent']['used'], 1)
        self.assertEqual(events[-2]['io']['readBytes'], 0)
        with self.assertRaises(PipeError): await pipe.start()

    async def test_CD28_mid_import_revocation_preserves_pending_until_actual_exit(self):
        for mode in ('cancel', 'binding', 'budget_stop', 'budget_limits', 'expiry'):
            with self.subTest(mode=mode):
                pipe, budget, current, deadline, _ = self.make(source=dict(fault='hold_read_ack', ackDelayMs=100))
                starting = asyncio.create_task(pipe.start())
                await self.progress(pipe)
                self.assertEqual(pipe.status()['cleanup'], 'pending')
                if mode == 'cancel': pipe.cancel()
                if mode == 'binding': current['generation'] += 1
                if mode == 'budget_stop': budget.finish(CANCELLED)
                if mode == 'budget_limits': budget.max_requests += 1
                if mode == 'expiry': budget._clock = lambda: deadline+1
                with self.assertRaises(PipeError): await starting
                self.assertIsNone(pipe.descriptor)
                receipt, events = await self.closed(pipe)
                self.assertEqual(receipt['parent']['used'], 1)
                self.assertGreater(events[-2]['io']['readBytes'], 0)
                self.assertEqual(events[-2]['stage'], 'withheld')

    async def test_CD28_late_fake_model_after_disk_import_settles_same_original_receipt(self):
        pipe, budget, current, deadline, expires = self.make(); await pipe.start()
        model = FakeModel(); entered, release = asyncio.Event(), asyncio.Event()
        async def hook(_request):
            entered.set(); await release.wait()
        model.hook = hook
        flow = create_synthetic_code_workflow_for_test(enabled=True, pipe=pipe, budget=budget, binding=BINDING,
            goal='Export synthetic only.', deadline=deadline, expires_at_ms=expires,
            current=lambda: current, model_call=model)
        running = asyncio.create_task(flow.run()); await entered.wait(); flow.cancel()
        result = await running
        self.assertEqual(result['code'], 'cancelled'); self.assertEqual(result['pendingJobs'], 1)
        release.set(); await flow.aclose(1)
        receipt, _ = await self.closed(pipe)
        self.assertEqual(budget.snapshot()['usageReceiptsReceived'], 2)
        self.assertEqual(receipt['parent']['used'], 2)
        self.assertEqual(receipt['artifacts'], [])


def disk_case(index, kind):
    async def run(self):
        options = {}
        if kind == 'node_budget': options['max_actions'] = 7
        if kind == 'audit_ack': options.update(journal_fault='before_ack', journal_fail_at=16)
        if kind == 'artifact_receipt': options['artifact_fault'] = 'before_receipt'
        if kind == 'close_pending': options['journal_fault'] = 'close_once'
        if kind == 'reported_budget': options['limit'] = 4
        pipe, budget, current, deadline, expires = self.make(**options)
        await pipe.start()
        model = FakeModel(kind)
        flow = create_synthetic_code_workflow_for_test(enabled=True, pipe=pipe, budget=budget, binding=BINDING,
            goal='Inspect and export the full synthetic patch only.', deadline=deadline, expires_at_ms=expires,
            current=lambda: current, model_call=model)
        if kind == 'model_limit': flow._max_models = 7
        result = await flow.run()
        positive = kind in ('normal', 'unicode', 'crlf', 'bom', 'no_lf', 'new_file', 'close_pending')
        expected = {'bad_base': 'baseline_conflict', 'duplicate_file': 'patch_invalid', 'escape': 'patch_invalid',
            'secret': 'patch_invalid', 'delete': 'patch_invalid', 'stale_ref': 'ref_invalid', 'unavailable': 'tool_unavailable',
            'missing_plan': 'plan_required', 'early_finish': 'incomplete', 'needs_user': 'needs_user',
            'malformed': 'invalid_data', 'wrong_reply': 'model_reply_invalid', 'node_budget': 'limit_exhausted',
            'audit_ack': 'audit_failed', 'artifact_receipt': 'artifact_unknown', 'model_limit': 'budget_exhausted',
            'reported_budget': 'budget_exhausted'}
        self.assertEqual(result['code'], 'patch_export_verified' if positive else expected[kind])
        self.assertFalse(result['goalVerified']); self.assertFalse(result['appliedVerified']); self.assertFalse(result['testsExecuted'])
        self.assertLessEqual(model.calls, 8)
        await flow.aclose(1)
        receipt, events = await self.closed(pipe)
        self.assertEqual(budget.snapshot()['modelCallsOutstanding'], 0)
        self.assertEqual(events[0]['operation'], 'import_source')
        self.assertEqual(events[1]['io']['readBytes'], 20)
        if positive:
            self.assertTrue(receipt['artifacts'][0]['receiptMatched'])
        ROWS[-1].update(taskId=f'DW-{index:02}', kind=kind, code=result['code'], modelCalls=model.calls,
            budgetRequests=budget.requests, usageReceipts=budget.snapshot()['usageReceiptsReceived'],
            patchExportVerified=result['patchExportVerified'], terminalExport=positive,
            applicationParentLedgerBound=False)
    return run


for number, case in enumerate(CASES, 1):
    setattr(DiskWorkflowTests, f'test_disk_full_task_{number:02}_{case}', disk_case(number, case))
