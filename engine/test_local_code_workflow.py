"""Complete fake-model tasks over real owned Node pipes; never user code or real APIs."""
import asyncio
import json
import time
import unittest
from unittest.mock import patch

from core import local_code_workflow_contract as w
from core.local_code_contract import turn as fixture_turn, CodeProtocolError as FixtureError
from core.local_code_pipe import create_synthetic_code_pipe_for_test, PipeError
from core.local_code_workflow import create_synthetic_code_workflow_for_test
from core.computer_run_budget import ComputerRunBudget

BINDING = dict(runId='a'*48, parentRef='b'*48, rootRef='c'*48,
               rootVersion='synthetic-v1', recipientVersion='local-only', generation=1)
USAGE = dict(prompt_tokens=2, completion_tokens=1, total_tokens=3)
OPS = ('list', 'read', 'propose', 'preview', 'prepare', 'export')


class FakeModel:
    def __init__(self, kind='normal'):
        self.kind, self.calls, self.sequences = kind, 0, []
        self.hook = None

    async def __call__(self, raw):
        request = w.decode(raw)
        self.calls += 1; self.sequences.append(request['sequence'])
        if self.hook:
            await self.hook(request)
        view = w.decode(request['messages'][0]['content'].encode('utf-8'))
        facts = {f['operation']: f['result'] for f in view['facts']}
        if self.calls == 1:
            turn = dict(kind='plan', goal=view['goal'], revision=1, steps=[dict(id=op, tool=op, criterion=w.CRITERION) for op in OPS])
        elif self.calls >= 8:
            turn = dict(kind='finish', claim='Only the synthetic artifact export was observed, no source apply or tests.')
        else:
            op = OPS[self.calls-2]
            args = {}
            if op == 'list':
                args = dict(dirRef=view['rootDescriptor']['rootDirRef'], pageSize=64, cursor=None)
            elif op == 'read':
                args = dict(fileRef=facts['list']['entries'][0]['ref'], offset=0, maxBytes=16)
                if self.kind == 'stale_ref':
                    args['fileRef'] = 'f'*48
            elif op == 'propose':
                text = {'unicode': '鲸鱼😀\n', 'crlf': 'new\r\n', 'bom': '\ufeffnew\n', 'no_lf': 'new'}.get(self.kind, 'new\n')
                files = [dict(operation='modify', relativePath=r['relativePath'],
                    base=dict(identityRef=r['identityRef'], sha256=r['sha256']), afterText='after' if i else text)
                    for i, r in enumerate(facts['list']['entries'])]
                if self.kind == 'new_file':
                    files.append(dict(operation='create', relativePath='helper.py', afterText='print(1)\n',
                                      base=dict(expectedAbsent=True, parentRef=view['rootDescriptor']['rootDirRef'])))
                if self.kind == 'bad_base':
                    files[1]['base']['sha256'] = '0'*64
                if self.kind == 'duplicate_file':
                    files.append(files[0])
                if self.kind == 'escape':
                    files[0]['relativePath'] = '../outside.txt'
                if self.kind == 'secret':
                    files[0]['afterText'] = 'FIXTURE_SECRET: synthetic'
                if self.kind == 'delete':
                    files[0]['operation'] = 'delete'
                args = dict(proposal=dict(version='local-code-patch-v1', baseSnapshotRef=view['rootDescriptor']['snapshotRef'], files=files))
            elif op == 'preview':
                args = dict(candidateRef=facts['propose']['candidateRef'])
            elif op == 'prepare':
                args = dict(candidateRef=facts['propose']['candidateRef'])
            elif op == 'export':
                args = dict(preparedRef=facts['prepare']['preparedRef'])
            turn = dict(kind='tool', stepId=op, tool=op, arguments=args)
            if self.kind == 'unavailable' and op == 'list':
                turn['tool'] = 'shell'
            if self.kind == 'no_plan' and self.calls == 2:
                turn['stepId'] = 'other'
        if self.kind == 'early_finish' and self.calls == 2:
            turn = dict(kind='finish', claim='Done, but no host evidence.')
        if self.kind == 'needs_user' and self.calls == 2:
            turn = dict(kind='need_user', question='Missing exact source requirement.')
        if self.kind == 'missing_plan' and self.calls == 1:
            turn = dict(kind='tool', stepId='list', tool='list', arguments=dict(
                dirRef=view['rootDescriptor']['rootDirRef'], pageSize=64, cursor=None))
        reply = dict(version=w.VERSION, requestId=request['requestId'], sequence=request['sequence'], turn=turn, usage=USAGE)
        if self.kind == 'malformed' and self.calls == 2:
            return b'{half'
        if self.kind == 'wrong_reply' and self.calls == 2:
            reply['sequence'] += 1
        return w.encode(reply)


class WorkflowTests(unittest.IsolatedAsyncioTestCase):
    async def make(self, kind='normal', **options):
        deadline, expires = time.monotonic()+7, time.time_ns()//1000000+7000
        if kind == 'node_budget':
            options['max_actions'] = 6
        if kind == 'audit_ack':
            options.update(journal_fault='before_ack', journal_fail_at=14)
        if kind == 'artifact_receipt':
            options['artifact_fault'] = 'before_receipt'
        if kind == 'close_pending':
            options['journal_fault'] = 'close_once'
        pipe = create_synthetic_code_pipe_for_test(enabled=True, binding=BINDING, deadline=deadline, expires_at_ms=expires, **options)
        self.addAsyncCleanup(pipe.aclose, 1)
        await pipe.start()
        budget = ComputerRunBudget(4, max_output_tokens=10, reported_total_limit=4 if kind == 'reported_budget' else None)
        n = budget.reserve([dict(role='user', content='prior synthetic request')], semantic=True)
        budget.require_receipt(n); budget.report_usage(n, USAGE); budget.complete_request(n)
        model = FakeModel(kind)
        workflow = create_synthetic_code_workflow_for_test(enabled=True, pipe=pipe, budget=budget, binding=BINDING,
            goal='Inspect and export the full synthetic patch only.', deadline=deadline, expires_at_ms=expires,
            current=lambda: dict(BINDING), model_call=model)
        return workflow, pipe, budget, model

    async def closed(self, flow):
        result = await flow.aclose(1)
        if result['cleanup'] == 'pending':
            result = await flow.aclose(1)
        self.assertEqual(result['cleanup'], 'complete')
        self.assertFalse(result['transport']['failed'])
        return result

    async def test_default_off_and_legacy_tool_contract_do_not_expand(self):
        self.assertIsNone(create_synthetic_code_pipe_for_test())
        self.assertIsNone(create_synthetic_code_workflow_for_test())
        with self.assertRaises(FixtureError):
            fixture_turn(dict(kind='tool', tool='export', stepId='export', arguments={}), goal='x', available=('fixture_inspect',))

    async def test_complete_original_budget_real_parent_pipe_and_native_journal(self):
        flow, pipe, budget, model = await self.make()
        self.assertIs(flow.budget, budget)
        result = await flow.run()
        self.assertEqual(result['code'], 'patch_export_verified')
        self.assertTrue(result['patchExportVerified'])
        self.assertFalse(result['goalVerified']); self.assertFalse(result['appliedVerified']); self.assertFalse(result['testsExecuted'])
        self.assertEqual(model.sequences, list(range(2, 10)))
        self.assertEqual((budget.requests, budget.snapshot()['usageReceiptsReceived']), (9, 9))
        self.assertEqual(result['cleanup'], 'pending')  # actual owned Node process/journal is still open
        final = await self.closed(flow)
        self.assertEqual(pipe.receipt['parent']['used'], 7)
        self.assertEqual(pipe.receipt['parent']['journal']['entries'], 15)
        self.assertTrue(pipe.receipt['sourceUnchanged'])
        self.assertTrue(pipe.receipt['artifacts'][0]['receiptMatched'])
        self.assertEqual(pipe.receipt['effectiveExpiresAtMs'] <= pipe.receipt['originalExpiresAtMs'], True)
        print('CA4_WORKFLOW', json.dumps(dict(code=final['code'], actions=7, calls=8, receipts=9,
              cleanup=final['cleanup'], audit=pipe.receipt['audit'], artifacts=pipe.receipt['artifacts'], applicationParentLedgerBound=False), sort_keys=True))

    async def test_cancelled_late_model_keeps_receipt_and_actual_pending_until_settle(self):
        flow, pipe, budget, model = await self.make()
        entered, release = asyncio.Event(), asyncio.Event()

        async def hook(_request):
            entered.set(); await release.wait()

        model.hook = hook
        task = asyncio.create_task(flow.run())
        await entered.wait(); flow.cancel()
        result = await task
        self.assertEqual(result['code'], 'cancelled'); self.assertEqual(result['pendingJobs'], 1)
        self.assertEqual(result['budget']['modelCallsOutstanding'], 1)
        release.set()
        final = await self.closed(flow)
        self.assertEqual(budget.snapshot()['usageReceiptsReceived'], 2)
        self.assertEqual(final['facts'], [])
        self.assertEqual(pipe.receipt['parent']['used'], 1)

    async def test_cancel_transport_prevents_a_delayed_undispatched_tool_without_fake_cleanup(self):
        flow, pipe, budget, _ = await self.make(host_delay_ms=100)
        running = asyncio.create_task(flow.run())
        for _ in range(200):
            if pipe.status()['outstanding']:
                break
            await asyncio.sleep(.001)
        self.assertEqual(pipe.status()['outstanding'], 1)
        flow.cancel()
        result = await running
        self.assertEqual(result['code'], 'cancelled')
        final = await self.closed(flow)
        self.assertEqual(final['facts'], [])
        self.assertEqual(pipe.receipt['parent']['used'], 1)
        self.assertEqual(budget.snapshot()['modelCallsOutstanding'], 0)

    async def test_original_deadline_is_not_renewed_by_worker_start(self):
        deadline, expires = time.monotonic()+.6, time.time_ns()//1000000+5000
        pipe = create_synthetic_code_pipe_for_test(enabled=True, binding=BINDING, deadline=deadline, expires_at_ms=expires)
        self.addAsyncCleanup(pipe.aclose, 1)
        await pipe.start()
        await asyncio.sleep(max(0, deadline-time.monotonic())+.05)
        final = await pipe.aclose(1)
        self.assertEqual(final['cleanup'], 'complete')
        self.assertLess(pipe.receipt['effectiveExpiresAtMs'], expires-3000)
        self.assertEqual(pipe.receipt['reason'], 'expired')

    async def test_close_during_spawn_retains_pending_until_the_actual_owned_process_is_observed(self):
        pipe = create_synthetic_code_pipe_for_test(enabled=True, binding=BINDING, deadline=time.monotonic()+5,
            expires_at_ms=time.time_ns()//1000000+5000)
        entered, release = asyncio.Event(), asyncio.Event()
        spawn = asyncio.create_subprocess_exec

        async def delayed(*args, **kwargs):
            actual = await spawn(*args, **kwargs)
            entered.set(); await release.wait()
            return actual

        with patch('core.local_code_pipe.asyncio.create_subprocess_exec', delayed):
            starting = asyncio.create_task(pipe.start())
            try:
                await entered.wait()
                state = await pipe.aclose(0)
                self.assertEqual(state['cleanup'], 'pending')
            finally:
                release.set()
                try:
                    await starting
                except PipeError:
                    pass
                # Exact self-owned cleanup even for the deliberately failing implementation.
                if pipe._process is not None and pipe._process.returncode is None:
                    pipe._process.stdin.close(); await pipe._process.wait()
                await pipe.aclose(1)
        self.assertEqual(pipe.status()['cleanup'], 'complete')
        self.assertFalse(pipe.status()['failed'])

    async def test_close_observer_exception_cannot_turn_a_done_task_into_cleanup_success(self):
        pipe = create_synthetic_code_pipe_for_test(enabled=True, binding=BINDING, deadline=time.monotonic()+5,
            expires_at_ms=time.time_ns()//1000000+5000)
        original = pipe._close

        async def failure():
            raise OSError('synthetic close observer failure')

        pipe._close = failure
        try:
            state = await pipe.aclose(1)
            self.assertTrue(state['failed'])
            self.assertEqual(state['cleanup'], 'pending')
        finally:
            pipe._close = original
            await pipe.aclose(1)
        self.assertEqual(pipe.status()['cleanup'], 'complete')

    async def test_external_start_task_cancel_retains_the_real_spawn_until_its_handle_arrives(self):
        pipe = create_synthetic_code_pipe_for_test(enabled=True, binding=BINDING, deadline=time.monotonic()+5,
            expires_at_ms=time.time_ns()//1000000+5000)
        entered, release = asyncio.Event(), asyncio.Event()
        spawn = asyncio.create_subprocess_exec
        actual = None

        async def delayed(*args, **kwargs):
            nonlocal actual
            actual = await spawn(*args, **kwargs)
            entered.set(); await release.wait()
            return actual

        with patch('core.local_code_pipe.asyncio.create_subprocess_exec', delayed):
            starting = asyncio.create_task(pipe.start())
            try:
                await entered.wait(); starting.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await starting
                state = await pipe.aclose(0)
                self.assertEqual(state['cleanup'], 'pending')
                release.set()
                self.assertEqual((await pipe.aclose(1))['cleanup'], 'complete')
                self.assertFalse(pipe.status()['failed'])
            finally:
                release.set()
                if actual is not None and actual.returncode is None:
                    actual.stdin.close(); await actual.wait()  # exact owned handle, even on the failing implementation
                await pipe.aclose(1)


CASES = ['normal', 'unicode', 'crlf', 'bom', 'no_lf', 'new_file', 'bad_base', 'duplicate_file', 'escape', 'secret', 'delete',
         'stale_ref', 'unavailable', 'missing_plan', 'early_finish', 'needs_user', 'malformed', 'wrong_reply',
         'node_budget', 'audit_ack', 'artifact_receipt', 'close_pending', 'model_limit', 'reported_budget']


def case_method(index, kind):
    async def method(self):
        flow, pipe, budget, model = await self.make(kind)
        if kind == 'model_limit':
            flow._max_models = 7  # tighten only; never widen the constructor's hard eight-call cap
        result = await flow.run()
        positive = kind in ('normal', 'unicode', 'crlf', 'bom', 'no_lf', 'new_file', 'close_pending')
        self.assertEqual(result['code'] == 'patch_export_verified', positive)
        expected = {'bad_base': 'baseline_conflict', 'duplicate_file': 'patch_invalid', 'escape': 'patch_invalid',
            'secret': 'patch_invalid', 'delete': 'patch_invalid', 'stale_ref': 'ref_invalid', 'unavailable': 'tool_unavailable',
            'missing_plan': 'plan_required', 'early_finish': 'incomplete', 'needs_user': 'needs_user',
            'malformed': 'invalid_data', 'wrong_reply': 'model_reply_invalid', 'node_budget': 'limit_exhausted',
            'audit_ack': 'audit_failed', 'artifact_receipt': 'artifact_unknown', 'model_limit': 'budget_exhausted',
            'reported_budget': 'budget_exhausted'}
        self.assertEqual(result['code'], 'patch_export_verified' if positive else expected[kind])
        self.assertFalse(result['goalVerified']); self.assertFalse(result['appliedVerified']); self.assertFalse(result['testsExecuted'])
        final = await self.closed(flow)
        self.assertLessEqual(model.calls, 8)
        self.assertEqual(budget.snapshot()['modelCallsOutstanding'], 0)
        self.assertEqual(pipe.receipt['parent']['cleanup'], 'complete')
        self.assertTrue(pipe.receipt['sourceUnchanged'])
        if positive:
            self.assertEqual(len(pipe.receipt['artifacts']), 1)
            self.assertTrue(pipe.receipt['artifacts'][0]['receiptMatched'])
        if kind == 'artifact_receipt':
            self.assertEqual(len(pipe.receipt['artifacts']), 1)
            preview = next(f['result'] for f in final['facts'] if f['operation'] == 'preview')
            self.assertEqual(pipe.receipt['artifacts'][0]['sha256'], preview['sha256'])
            self.assertFalse(final['patchExportVerified'])
        print('CA4_FULL_TASK', json.dumps(dict(id=f'CW-{index:02d}', kind=kind, code=final['code'], modelCalls=model.calls,
            budgetRequests=budget.requests, actions=pipe.receipt['parent']['used'], cleanup=final['cleanup'],
            patchExportVerified=final['patchExportVerified'], auditFailed=pipe.receipt['parent']['journal']['failed'],
            audit=pipe.receipt['audit'], artifacts=pipe.receipt['artifacts'], sourceUnchanged=pipe.receipt['sourceUnchanged'],
            applicationParentLedgerBound=False), sort_keys=True))
    return method


for index, kind in enumerate(CASES, 1):
    setattr(WorkflowTests, f'test_full_task_{index:02d}_{kind}', case_method(index, kind))


if __name__ == '__main__':
    unittest.main()
