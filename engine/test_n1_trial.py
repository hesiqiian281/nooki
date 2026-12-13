"""Focused offline contracts for the isolated N1/MAX product entry."""
import asyncio
import copy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import httpx

from core import prompt, personas, memes
from core.n1_trial_session import TrialError, TrialSession, PERSONA_SHA256

ROOT = Path(__file__).resolve().parents[1]
PERSONA = ROOT / '.runtime-cache/companion-dsh-prompt-review/n1-draft-20261110-430c1c5815/鲸鱼娘-N1-自然相处-审阅稿.txt'


def response(text='这是离线替身，不是实测回复。'):
    return dict(model='deepseek-flash', choices=[dict(finish_reason='stop', message={'content': text})],
                usage=dict(prompt_tokens=100, completion_tokens=30, total_tokens=130,
                           completion_tokens_details={'reasoning_tokens': 12}))


class TrialTests(unittest.IsolatedAsyncioTestCase):
    captures = []
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.calls = []

        async def fake(payload, key):
            self.calls.append(copy.deepcopy(payload))
            return response('说明\n```python\ndef f():\n    x = 1\n\n    return x\n```\n')
        self.session = TrialSession(self.temp.name, PERSONA, transport=fake, clock=lambda: 1794300000.)

    async def test_missing_key_never_calls_or_writes_history(self):
        with self.assertRaises(TrialError):
            await self.session.send('你好')
        self.assertFalse(self.calls)
        self.assertFalse(self.session.path.exists())

    async def test_persona_and_common_a_no_old_role_or_gallery_reads(self):
        with patch.object(personas, '_load', side_effect=AssertionError('role_library_read')), patch.object(
                memes, '_roots', side_effect=AssertionError('gallery_scan')):
            req = self.session.request('只是分享一个画面。')
        self.assertEqual(req.system.count(self.session.persona), 1)
        for text in (prompt._SOCIAL_CONTRACT, prompt._SOCIAL_EXAMPLES, prompt._RESPONSE_PURPOSE,
                     prompt._PRIVATE_CHAT_GATE, prompt._TASK_CONTENT_GUIDE, prompt._PRACTICAL_SAFETY,
                     prompt._KNOWLEDGE_BOUNDARY):
            self.assertEqual(req.system.count(text), 1)
        self.assertNotIn('让 DSH 去做', req.system)
        self.assertNotIn('说话样例】', req.system)
        self.assertEqual(req.text, '只是分享一个画面。')

    async def test_actual_chat_service_two_turn_disk_reload_preserves_code(self):
        key = 'offline-placeholder-not-a-real-key'
        self.session.set_key(key)
        await self.session.send('第一轮\n用户原文')
        raw = self.session.rows[-1]['content']
        await self.session.send('只改一个条件')
        self.assertEqual(len(self.calls), 2)
        first, second = self.calls
        type(self).captures.extend(self.calls)
        self.assertEqual(set(first), {'model', 'messages', 'stream', 'max_tokens', 'thinking', 'reasoning_effort'})
        self.assertEqual(first['thinking'], {'type': 'enabled'})
        self.assertEqual(first['reasoning_effort'], 'max')
        self.assertEqual(first['model'], 'deepseek-flash')
        self.assertEqual(first['max_tokens'], 100000)
        self.assertEqual([m['role'] for m in second['messages']], ['system', 'user', 'assistant', 'user'])
        self.assertTrue(second['messages'][2]['content'].endswith(raw))
        self.assertNotIn(key, self.session.path.read_text(encoding='utf-8'))
        loaded = TrialSession(self.temp.name, PERSONA)
        self.assertFalse(loaded.state()['keyReady'])
        self.assertEqual(loaded.rows, self.session.rows)

    async def test_failed_transport_one_call_keeps_pending_original(self):
        count = []

        async def fail(_payload, _key):
            count.append(1)
            raise TrialError('http_500', 'HTTP500；未重试。')
        self.session._transport = fail
        self.session.set_key('offline-key')
        result = await self.session.send('失败原话\n原缩进')
        self.assertEqual(len(count), 1)
        self.assertEqual(len(result['rows']), 1)
        self.assertTrue(result['rows'][0]['meta']['desktop_input_pending'])
        self.assertEqual(result['rows'][0]['content'], '失败原话\n原缩进')
        self.assertIn('HTTP500', result['lastError'])
        next_request = self.session.request('下一轮')
        self.assertIn('未收到回复', next_request.system)

    async def test_single_inflight_no_queued_double_send(self):
        entered, release = asyncio.Event(), asyncio.Event()

        async def waiting(_payload, _key):
            entered.set()
            await release.wait()
            return response()
        self.session._transport = waiting
        self.session.set_key('offline-key')
        first = asyncio.create_task(self.session.send('第一条'))
        await entered.wait()
        with self.assertRaises(TrialError):
            await self.session.send('第二条')
        with self.assertRaises(TrialError):
            self.session.set_key('another-offline-key')
        release.set()
        await first
        self.assertEqual(len(self.session.rows), 2)

    async def test_response_contract_rejects_truncation_model_tools_unknown_usage(self):
        bad = []
        r = response(); r['model'] = 'other'; bad.append(r)
        r = response(); r['choices'][0]['finish_reason'] = 'length'; bad.append(r)
        r = response(); r['choices'][0]['message']['tool_calls'] = [{'type': 'function'}]; bad.append(r)
        r = response(); del r['usage']['completion_tokens_details']; bad.append(r)
        r = response(); r['usage']['total_tokens'] = 1; bad.append(r)
        r = response(); r['choices'][0]['message']['content'] = ''; bad.append(r)
        for r in bad:
            with self.subTest(response=r), self.assertRaises(TrialError):
                self.session.validate_response(r)

    async def test_key_is_memory_only_clear_and_never_echoed_by_error(self):
        self.session.set_key('offline-secret-value')
        with self.assertRaises(TrialError):
            self.session.validate_response(response('echo offline-secret-value'))
        self.assertNotIn('offline-secret-value', json.dumps(self.session.state()))
        self.session.set_key('')
        self.assertFalse(self.session.state()['keyReady'])

    async def test_persistence_failure_prevents_model_send(self):
        self.session.set_key('offline-key')
        with patch('core.n1_trial_session.os.replace', side_effect=OSError('fixture')):
            result = await self.session.send('不能落盘')
        self.assertTrue(result['faulted'])
        self.assertFalse(self.calls)

    async def test_history_and_persona_isolation(self):
        self.session.set_key('offline-key')
        await self.session.send('隔离内容')
        with tempfile.TemporaryDirectory() as other:
            second = TrialSession(other, PERSONA)
            self.assertFalse(second.rows)
            self.assertNotIn('隔离内容', second.request('你好').system)
        changed = Path(self.temp.name) / 'changed.txt'
        changed.write_text('不是N1', encoding='utf-8')
        with self.assertRaises(ValueError):
            TrialSession(Path(self.temp.name) / 'separate', changed)
        self.assertEqual(self.session.state()['personaSHA256'], PERSONA_SHA256)

    async def test_invalid_or_oversize_input_never_calls(self):
        self.session.set_key('offline-key')
        for value in ('', ' ', '字' * 8001, None):
            with self.assertRaises(TrialError):
                await self.session.send(value)
        self.assertFalse(self.calls)

    async def test_real_httpx_wire_max_and_zero_retry_with_mock_http(self):
        self.session._transport = None
        self.session.set_key('offline-http-key')
        wires = []

        def handler(request):
            wires.append(request)
            self.assertEqual(str(request.url), 'https://api.deepseek.com/chat/completions')
            self.assertEqual(request.headers['Authorization'], 'Bearer offline-http-key')
            return httpx.Response(200, json=response('完整\n    缩进\n\n尾行'))
        with patch('core.n1_trial_session.httpx.AsyncHTTPTransport',
                   return_value=httpx.MockTransport(handler)) as factory:
            result = await self.session.send('保持当前原话\n第二行')
        factory.assert_called_once_with(retries=0)
        self.assertEqual(len(wires), 1)
        payload = json.loads(wires[0].content)
        type(self).captures.append(payload)
        self.assertEqual(payload['thinking'], {'type': 'enabled'})
        self.assertEqual(payload['reasoning_effort'], 'max')
        self.assertEqual(payload['messages'][-1]['content'], '保持当前原话\n第二行')
        self.assertEqual(result['rows'][-1]['content'], '完整\n    缩进\n\n尾行')

    async def test_http_500_key_echo_body_ignored_and_no_fallback(self):
        self.session._transport = None
        self.session.set_key('offline-http-key')
        calls = []

        def fail(request):
            calls.append(request)
            return httpx.Response(500, text='offline-http-key upstream echo')
        with patch('core.n1_trial_session.httpx.AsyncHTTPTransport',
                   return_value=httpx.MockTransport(fail)):
            result = await self.session.send('测试首败')
        self.assertEqual(len(calls), 1)
        self.assertIn('HTTP 500', result['lastError'])
        self.assertNotIn('offline-http-key', json.dumps(result))
        self.assertNotIn('offline-http-key', self.session.path.read_text(encoding='utf-8'))

    async def test_frozen_n1_shared_rules_match_and_channel_differences_declared(self):
        templates = json.loads((ROOT / '.runtime-cache/companion-scale-review/on1-three-modes-20261110/templates.frozen.json').read_text(encoding='utf-8'))
        rows = [row for row in templates.values() if row['arm'] == 'N1']
        self.assertEqual(len(rows), 96)
        trial = self.session.request('合成离线核对当前请求')
        self.assertNotIn('在 QQ 里', trial.system)
        common = (prompt._SOCIAL_CONTRACT, prompt._SOCIAL_EXAMPLES, prompt._RESPONSE_PURPOSE,
                  prompt._TASK_CONTENT_GUIDE, prompt._PRACTICAL_SAFETY, prompt._KNOWLEDGE_BOUNDARY)
        for row in rows:
            system = row['system']['content']
            self.assertEqual(system.count(self.session.persona), 1)
            self.assertFalse(row['sampleBlock'])
            for block in common:
                self.assertEqual(system.count(block), 1)
                self.assertEqual(trial.system.count(block), 1)
        type(self).comparison = dict(n1FrozenTemplates=96, commonABlocksExact=True,
            personaFullBodyExactlyOnce=True, oldCardSamplesAbsent=True,
            declaredDifferences=['desktop introduction and mode/capabilities', 'live local time and own history',
                'no synthetic relationship/dynamic state', 'no QQ marker protocol or periodic anchor',
                'no cross-channel context or natural-memory JSON'])


if __name__ == '__main__':
    unittest.main()
