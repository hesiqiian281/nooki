import io
import json
import unittest
from unittest.mock import patch, AsyncMock

from core import computer_diagnostics as diagnostic, computer_assist_agent, computer_run_budget


class ComputerDiagnosticTests(unittest.TestCase):
    def test_v3_workflow_checkpoint_and_revision_are_finite_without_content(self):
        row = json.loads(diagnostic.format_diagnostic('a' * 48, 'workflow_check',
            workflow_revision='site-completion-v3', checkpoint='plan_finish', reason='prepared_finished',
            plan_revision=3, plan_remaining=0, prepared=True, text='PRIVATE', missingInformation=['PRIVATE']))
        self.assertEqual(row['workflow_revision'], 'site-completion-v3')
        self.assertEqual(row['checkpoint'], 'plan_finish')
        self.assertEqual(row['plan_revision'], 3)
        self.assertEqual(row['plan_remaining'], 0)
        self.assertTrue(row['prepared'])
        self.assertNotIn('PRIVATE', json.dumps(row))
        bad = json.loads(diagnostic.format_diagnostic('a' * 48, 'workflow_check',
            checkpoint='PRIVATE', plan_revision=4, plan_remaining=True, prepared='PRIVATE'))
        self.assertEqual(bad['checkpoint'], 'unknown')
        self.assertNotIn('plan_revision', bad)
        self.assertNotIn('plan_remaining', bad)
        self.assertNotIn('prepared', bad)

    def test_workflow_check_logs_only_fixed_version_reason_counts_and_booleans(self):
        row = json.loads(diagnostic.format_diagnostic('a' * 48, 'workflow_check',
            workflow_revision='site-completion-v2', reason='information_pending', writes=1, missing_count=1,
            reminded=False, continuation=True, text='PRIVATE', plan={'goal': 'PRIVATE'}, missingInformation=['PRIVATE']))
        self.assertEqual(row['reason'], 'information_pending')
        self.assertEqual(row['workflow_revision'], 'site-completion-v2')
        self.assertEqual(row['writes'], 1)
        self.assertTrue(row['continuation'])
        self.assertNotIn('PRIVATE', json.dumps(row))
        row = json.loads(diagnostic.format_diagnostic('a' * 48, 'workflow_check',
            workflow_revision='PRIVATE', reason=['PRIVATE'], writes=True, missing_count=100, reminded='PRIVATE'))
        self.assertEqual(row['reason'], 'unknown')
        self.assertEqual(row['workflow_revision'], 'unknown')
        self.assertNotIn('writes', row); self.assertNotIn('missing_count', row)
        self.assertNotIn('reminded', row); self.assertNotIn('PRIVATE', json.dumps(row))

    def test_g3_plan_reasons_are_only_the_shared_finite_categories(self):
        from core.computer_plan_diagnostics import PLAN_FAILURE_CODES
        for code in PLAN_FAILURE_CODES:
            row = json.loads(diagnostic.format_diagnostic('a' * 48, 'protocol_error', phase=code, goal='PRIVATE', error='PRIVATE'))
            self.assertEqual(row['phase'], code); self.assertNotIn('PRIVATE', json.dumps(row))
        row = json.loads(diagnostic.format_diagnostic('a' * 48, 'protocol_error', phase='web_plan_PRIVATE'))
        self.assertEqual(row['phase'], 'unknown')

    def test_same_anonymous_run_key_as_main_and_no_raw_identifiers(self):
        row = json.loads(diagnostic.format_diagnostic('a' * 48, 'tool_result', tool='computer_type_text',
                                                    status='rejected', ok=False, text='PRIVATE', title='PRIVATE', error='PRIVATE'))
        import hashlib
        self.assertEqual(row['run'], hashlib.sha256(('a' * 48).encode()).hexdigest()[:12])
        self.assertEqual(row['tool'], 'computer_type_text')
        self.assertNotIn('PRIVATE', json.dumps(row))
        self.assertNotIn('a' * 48, json.dumps(row))

    def test_unknown_unhashable_or_infinite_fields_are_bounded_and_cannot_log_content(self):
        for value in ['PRIVATE' * 10000, {}, [], None, True]:
            line = diagnostic.format_diagnostic('PRIVATE', 'protocol_error', tool=value, outcome=value,
                                                status=value, phase=value, step=float('inf'), duration_ms=float('nan'), ok=value)
            self.assertLess(len(line), 600)
            self.assertNotIn('PRIVATE', line)
            self.assertNotIn('Infinity', line)
            self.assertNotIn('NaN', line)
        self.assertEqual(diagnostic.format_diagnostic('a' * 48, 'PRIVATE'), '')

    def test_budget_terminal_codes_are_named_not_exception_messages(self):
        for outcome, expected in [(computer_run_budget.CANCELLED, 'cancelled'),
                                  (computer_run_budget.MODEL_FAILED, 'model_failed'),
                                  (computer_run_budget.UNCERTAIN, 'uncertain'),
                                  (computer_run_budget.PARTIAL, 'partial')]:
            row = json.loads(diagnostic.format_diagnostic('a' * 48, 'run_end', outcome=outcome))
            self.assertEqual(row['outcome'], expected)

    def test_broken_sink_never_raises_or_changes_execution(self):
        with patch.object(diagnostic.sys, 'stderr') as sink:
            sink.write.side_effect = OSError('PRIVATE path')
            diagnostic.emit('a' * 48, 'model_start', request=1)


class ComputerDiagnosticFlowTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        from core import desktop_media
        computer_assist_agent._ACTIVE_RUNS.clear()
        computer_assist_agent._CANCELLED_STARTS.clear()
        computer_assist_agent._CANCEL_OVERFLOW_UNTIL = 0.0
        prepare = patch.object(desktop_media, 'prepare_uploads', new=AsyncMock(return_value=[
            {'data_url': 'data:image/jpeg;base64,synthetic'}]))
        prepare.start()
        self.addCleanup(prepare.stop)

    async def test_real_model_failure_records_pending_stage_and_final_model_failed_without_content(self):
        from core import llm
        from test_computer_assist_agent import FakeBroker
        sink = io.StringIO()
        model = AsyncMock(side_effect=llm.LLMError('PRIVATE provider body'))
        with patch.object(diagnostic.sys, 'stderr', sink):
            with self.assertRaises(llm.LLMError):
                await computer_assist_agent.run_computer_assist('image', 'PRIVATE task', 'PRIVATE title',
                    'a' * 48, 3, 30, model_call=model, broker=FakeBroker())
        rows = [json.loads(line.split('[computer-diagnostic] ')[1]) for line in sink.getvalue().splitlines()
                if '[computer-diagnostic]' in line]
        self.assertEqual(rows[0]['event'], 'run_start')
        self.assertTrue(any(row['event'] == 'model_start' for row in rows))
        self.assertEqual(rows[-1]['outcome'], 'model_failed')
        self.assertNotIn('PRIVATE', sink.getvalue())

    async def test_refused_input_has_one_proposal_receipt_and_protocol_stop_no_retry(self):
        from core import desktop_tool_model
        from test_computer_assist_agent import FakeBroker, tool_call
        sink = io.StringIO()
        broker = FakeBroker([{'ok': False, 'status': 'rejected', 'error': 'PRIVATE reason'}])
        model = AsyncMock(return_value=tool_call('computer_type_text', {'x': 500, 'y': 500, 'text': 'PRIVATE body'}, 'one'))
        with patch.object(diagnostic.sys, 'stderr', sink):
            with self.assertRaises(desktop_tool_model.DesktopToolProtocolError):
                await computer_assist_agent.run_computer_assist('image', 'PRIVATE task', 'PRIVATE title',
                    'a' * 48, 3, 30, model_call=model, broker=broker)
        self.assertEqual(len(broker.calls), 1)
        rows = [json.loads(line.split('[computer-diagnostic] ')[1]) for line in sink.getvalue().splitlines()
                if '[computer-diagnostic]' in line]
        self.assertTrue(any(row['event'] == 'tool_result' and row.get('status') == 'rejected' for row in rows))
        self.assertEqual(rows[-1]['outcome'], 'protocol_stop')
        self.assertTrue(any(row['event'] == 'protocol_error' and row['phase'] == 'tool_receipt' for row in rows))
        self.assertNotIn('PRIVATE', sink.getvalue())

    def test_every_zero_input_refusal_code_is_a_named_status_not_a_typo(self):
        # The desktop side refuses a step without issuing any input and names the reason; if that name
        # is missing from STATUSES the diagnostic row says 'unknown' and the receipt reads like a mystery.
        from core.computer_assist_agent import _REFUSED_WITHOUT_INPUT
        for code in sorted(_REFUSED_WITHOUT_INPUT):
            row = json.loads(diagnostic.format_diagnostic('a' * 48, 'tool_result', status=code, ok=False))
            self.assertEqual(row['status'], code, code)
