import asyncio
import json
import unittest
from unittest.mock import AsyncMock, patch

from core import computer_assist_agent as agent, computer_model_config, desktop_media, desktop_tool_broker, desktop_tool_model


REF_A, REF_B = 'd' * 48, 'e' * 48
MEMBERS = [{'ref': REF_A, 'name': 'Fixture A'}, {'ref': REF_B, 'name': 'Fixture B'}]


def switch_call(ref):
    return {'role': 'assistant', 'content': None, 'tool_calls': [{'id': 'switch-1', 'type': 'function',
            'function': {'name': 'computer_switch_app', 'arguments': json.dumps({'app_ref': ref})}}]}


class MultiApplicationTests(unittest.IsolatedAsyncioTestCase):
    async def test_transfer_flag_requires_two_apps_and_is_not_a_truthy_grant(self):
        for options in ({'text_transfer': True}, {'text_transfer': 'true'}, {'text_transfer': 1}):
            with patch.object(desktop_media, 'prepare_uploads', new_callable=AsyncMock) as prepare:
                with self.assertRaises(ValueError):
                    await agent.run_computer_assist('private-image', 'task', 'Fixture', 'a' * 48, 4, 60, **options)
                prepare.assert_not_awaited()

    async def test_transfer_tool_is_conditional_and_replaces_post_write_image_with_one_atomic_call(self):
        class Broker:
            def __init__(self): self.calls = []
            async def request(self, *args, **kwargs):
                self.calls.append((args, kwargs))
                return {'ok': True, 'status': 'input_sent', 'observation': 'data:image/jpeg;base64,new-after-write'}
            def cancel_run(self, _session): return 0
        broker = Broker()
        call = {'role': 'assistant', 'content': None, 'tool_calls': [{'id': 'flow-1', 'type': 'function',
                'function': {'name': 'computer_transfer_text', 'arguments': json.dumps({'source_app_ref': REF_B, 'ref': 1, 'text': 'transcription'})}}]}
        model = AsyncMock(side_effect=[call, {'role': 'assistant', 'content': '完成'}])
        with patch.object(desktop_media, 'prepare_uploads', new=AsyncMock(return_value=[{'data_url': 'data:image/jpeg;base64,initial'}])):
            result = await agent.run_computer_assist('image', 'task', 'Fixture', 'a' * 48, 2, 60, model_call=model, broker=broker,
                configuration_revision=computer_model_config.revision(), window_lease_refresh=True, task_applications=MEMBERS,
                active_app_ref=REF_A, text_transfer=True)
        self.assertEqual(result, '完成'); self.assertEqual(len(broker.calls), 1)
        self.assertEqual(broker.calls[0][0][2], 'computer_transfer_text')
        self.assertEqual(broker.calls[0][1]['generation'], 0)
        self.assertNotIn('initial', json.dumps(model.await_args.args[0]))
        tools = model.await_args.args[1]
        self.assertIn('computer_transfer_text', [row['function']['name'] for row in tools])
        self.assertNotIn('computer_transfer_text', agent._ALLOWED_TOOLS)
        self.assertIn('不是可靠OCR', model.await_args.args[0][0]['content'])

    async def test_bad_source_disabled_tool_denial_and_uncertain_write_never_retry_or_fall_back(self):
        class Broker:
            def __init__(self, mode): self.calls = 0; self.mode = mode
            async def request(self, *_args, **_kwargs):
                self.calls += 1
                return ({'ok': True} if self.mode == 'missing-image' else
                        {'ok': False, 'status': 'uncertain', 'uncertain': True} if self.mode == 'uncertain' else
                        {'ok': False, 'status': 'blocked', 'error': 'Source expired'})
            def cancel_run(self, _session): return 0
        for mode in ('disabled', 'unknown-source', 'same-source', 'deny', 'uncertain', 'missing-image'):
            args = {'source_app_ref': 'f' * 48 if mode == 'unknown-source' else REF_A if mode == 'same-source' else REF_B, 'ref': 1, 'text': 'transcription'}
            call = {'role': 'assistant', 'content': None, 'tool_calls': [{'id': 'flow-1', 'type': 'function',
                    'function': {'name': 'computer_transfer_text', 'arguments': json.dumps(args)}}]}
            model = AsyncMock(return_value=call); broker = Broker(mode)
            with patch.object(desktop_media, 'prepare_uploads', new=AsyncMock(return_value=[{'data_url': 'data:image/jpeg;base64,initial'}])):
                exception = desktop_tool_model.ToolExecutionUncertain if mode in ('uncertain', 'missing-image') else desktop_tool_model.DesktopToolProtocolError
                with self.assertRaises(exception):
                    await agent.run_computer_assist('image', 'task', 'Fixture', 'a' * 48, 4, 60, model_call=model, broker=broker,
                        configuration_revision=computer_model_config.revision(), window_lease_refresh=True, task_applications=MEMBERS,
                        active_app_ref=REF_A, text_transfer=mode != 'disabled')
            # A tool this task never offered is refused twice with the available list, then fatal.
            self.assertEqual(model.await_count, 3 if mode == 'disabled' else 1, mode)
            self.assertEqual(broker.calls, 0 if mode in ('disabled', 'unknown-source', 'same-source') else 1, mode)

    def test_transfer_broker_bounds_unicode_and_rejects_approval_fields(self):
        valid = {'source_app_ref': REF_B, 'ref': 1, 'text': 'x' * 280}
        self.assertTrue(desktop_tool_broker._valid_request_fields('a' * 48, 'step-1', 'computer_transfer_text', valid))
        for invalid in (dict(valid, approved=True), dict(valid, source_app_ref='Editor'), dict(valid, ref=True),
                        dict(valid, text='😀' * 141), dict(valid, text='secret\0')):
            self.assertFalse(desktop_tool_broker._valid_request_fields('a' * 48, 'step-1', 'computer_transfer_text', invalid))

    def test_scope_and_broker_strict_schemas(self):
        self.assertEqual(len(agent.normalize_task_applications(MEMBERS, REF_A)), 2)
        for members, ref in [(MEMBERS, 'f' * 48), ([MEMBERS[0]] * 2, REF_A), (MEMBERS + [MEMBERS[0]], REF_A),
                             ([dict(MEMBERS[0], path='C:/x.exe'), MEMBERS[1]], REF_A), (None, REF_A)]:
            with self.assertRaises(ValueError):
                agent.normalize_task_applications(members, ref)
        self.assertTrue(desktop_tool_broker._valid_request_fields('a' * 48, 'step-1', 'computer_switch_app', {'app_ref': REF_B}))
        for args in ({}, {'app_ref': 'Editor'}, {'app_ref': REF_B, 'approved': True}):
            self.assertFalse(desktop_tool_broker._valid_request_fields('a' * 48, 'step-1', 'computer_switch_app', args))

    async def test_control_switch_requires_original_task_ref_and_replaces_old_image(self):
        control = agent.AssistControl((REF_A, REF_B), REF_A)
        self.assertTrue(control.pause(1))
        for ref in (REF_A, 'f' * 48, None):
            self.assertFalse(control.resume(1, 'data:image/jpeg;base64,new', 'application_switch', ref))
        self.assertTrue(control.resume(1, 'data:image/jpeg;base64,new', 'application_switch', REF_B))
        transcript = [{'role': 'user', 'content': [{'type': 'image_url', 'image_url': {'url': 'old'}}, {'type': 'text', 'text': 'task'}]}]
        await control.checkpoint(transcript, asyncio.get_running_loop().time() + 2)
        self.assertNotIn('"url": "old"', json.dumps(transcript))
        self.assertIn(REF_B, transcript[-1]['content'])
        single = agent.AssistControl()
        self.assertTrue(single.pause(1))
        self.assertFalse(single.resume(1, 'data:image/jpeg;base64,new', 'application_switch', REF_B))

    async def test_bad_scope_rejected_before_image_decode_or_model(self):
        with patch.object(desktop_media, 'prepare_uploads', new_callable=AsyncMock) as prepare:
            with self.assertRaises(ValueError):
                await agent.run_computer_assist('private-image', 'task', 'Fixture', 'a' * 48, 4, 60,
                    task_applications=MEMBERS, active_app_ref=REF_A)
            prepare.assert_not_awaited()

    async def test_conditional_tool_and_two_switches_share_original_step_count(self):
        class Broker:
            def __init__(self): self.calls = []
            async def request(self, session, step, name, args, **kwargs):
                self.calls.append((step, name, args))
                generation = kwargs['generation'] + 1
                self_test.assertTrue(agent.control_computer_assist(session, generation))
                self_test.assertTrue(agent.control_computer_assist(session, generation, f'data:image/jpeg;base64,new{generation}',
                                     'application_switch', args['app_ref']))
                return {'ok': False, 'status': 'paused', 'stepConsumed': True}
            def cancel_run(self, _session): return 0
        self_test = self
        broker = Broker()
        model = AsyncMock(side_effect=[switch_call(REF_B), switch_call(REF_A), {'role': 'assistant', 'content': '完成'}])
        with patch.object(desktop_media, 'prepare_uploads', new=AsyncMock(return_value=[{'data_url': 'data:image/jpeg;base64,initial'}])):
            result = await agent.run_computer_assist('image', 'task', 'Fixture', 'a' * 48, 2, 60, model_call=model, broker=broker,
                configuration_revision=computer_model_config.revision(), window_lease_refresh=True, task_applications=MEMBERS, active_app_ref=REF_A)
        self.assertEqual(result, '完成')
        self.assertEqual([row[0] for row in broker.calls], ['step-1', 'step-2'])
        tools = model.await_args.args[1]
        switch = next(row for row in tools if row['function']['name'] == 'computer_switch_app')
        self.assertEqual(switch['function']['parameters']['properties']['app_ref']['enum'], [REF_A, REF_B])
        self.assertNotIn('computer_switch_app', agent._ALLOWED_TOOLS)
        combos = next(row for row in tools if row['function']['name'] == 'computer_hotkey')['function']['parameters']['properties']['combo']['enum']
        self.assertNotIn('CTRL+C', combos)
        self.assertNotIn('CTRL+V', combos)
        self.assertNotIn('initial', json.dumps(model.await_args.args[0]))

    async def test_unknown_ref_single_window_and_failed_switch_are_fatal_without_retry(self):
        class Broker:
            def __init__(self): self.calls = 0
            async def request(self, *_args, **_kwargs):
                self.calls += 1
                return {'ok': False, 'status': 'blocked', 'error': 'Host denied'}
            def cancel_run(self, _session): return 0
        for mode in ('unknown', 'same', 'v1', 'failed'):
            broker = Broker()
            model = AsyncMock(return_value=switch_call('f' * 48 if mode == 'unknown' else REF_A if mode == 'same' else REF_B))
            options = {} if mode == 'v1' else dict(configuration_revision=computer_model_config.revision(),
                window_lease_refresh=True, task_applications=MEMBERS, active_app_ref=REF_A)
            with patch.object(desktop_media, 'prepare_uploads', new=AsyncMock(return_value=[{'data_url': 'data:image/jpeg;base64,initial'}])):
                with self.assertRaises(desktop_tool_model.DesktopToolProtocolError):
                    await agent.run_computer_assist('image', 'task', 'Fixture', 'a' * 48, 4, 60, model_call=model, broker=broker, **options)
            self.assertEqual(broker.calls, 1 if mode == 'failed' else 0, mode)
            # v1 offers no switch tool at all, so it is refused twice before stopping.
            self.assertEqual(model.await_count, 3 if mode == 'v1' else 1, mode)


if __name__ == '__main__':
    unittest.main()
