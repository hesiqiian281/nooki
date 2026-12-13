import asyncio
import copy
import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

from core.b_work_trial_session import BWorkSession, TrialError, ROUTING, RESERVE

ROOT = Path(__file__).resolve().parents[1]
FROZEN = ROOT / '.runtime-cache/short-style-ab-scale-20261111-dot'
PERSONA = FROZEN / 'engine/n1-persona.txt'
STYLE = FROZEN / 'short-style.txt'


def raw(text='这是离线假运输输出', tool=None):
    return dict(model='deepseek-flash', choices=[dict(finish_reason='tool_calls' if tool else 'stop',
        message={'content': text, **({'tool_calls': [tool]} if tool else {})})],
        usage=dict(prompt_tokens=100, completion_tokens=30, total_tokens=130,
                   completion_tokens_details={'reasoning_tokens': 0}))


def call(name='request_readonly_work', args=None):
    return dict(id='read-1', type='function', function=dict(name=name, arguments=json.dumps(args or dict(
        resourceId='requirements', operation='list_pending_markers'))))


TOOLS = [dict(type='function', function=dict(name='whale_read_resource', parameters={'type': 'object'}))]
MESSAGES = [dict(role='system', content='自有合成工作状态'), dict(role='user', content='只读合成样例')]


class BWorkTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.calls = []
        async def fake(payload, key):
            self.calls.append(copy.deepcopy(payload)); return raw()
        self.session = BWorkSession(self.temp.name, PERSONA, STYLE, transport=fake)

    async def test_exact_frozen_b_all_24_conditions_and_n1_unchanged(self):
        cases = json.loads((FROZEN / 'cases.synthetic.json').read_text(encoding='utf-8'))
        frozen = json.loads((FROZEN / 'requests.synthetic.json').read_text(encoding='utf-8'))
        for case in cases:
            self.session.rows = [dict(row, ts=1794321000.-120+60*i, kind='chat') for i, row in enumerate(case['history'])]
            with patch('time.localtime', time.gmtime):
                request = self.session.request(case['user'], now=1794321000.)
            system = request.system.removesuffix('\n\n' + ROUTING).replace(
                '本窗口可提请主机对两份合成样例做只读核对；没有QQ发送、搜索、任意文件、电脑控制、提醒、图片或长期记忆工具。',
                '本窗口只有文字聊天；没有QQ发送、搜索、文件、电脑控制、提醒、图片或长期记忆工具。', 1)
            wire = BWorkSession.envelope(request.history, request.text, system=system)
            for key in ['tools', 'tool_choice', 'parallel_tool_calls']: del wire[key]
            original = next(row['request'] for row in frozen if row['case'] == case['id'] and row['arm'] == 'B')
            self.assertEqual(wire, original, case['id'])
            self.assertEqual(request.system.count(self.session.persona), 1)

    async def test_normal_chat_preserves_full_multiline_code_not_hard_shortened(self):
        self.session.set_key('offline-key-placeholder')
        text = '说明\n```python\ndef f():\n    x = 1\n\n    return x\n```\n' + '完整解释' * 100
        async def fake(payload, key): self.calls.append(payload); return raw(text)
        self.session._transport = fake
        state = await self.session.send('认真给完整代码')
        self.assertEqual(state['rows'][-1]['content'], text)
        self.assertNotIn('offline-key-placeholder', self.session.path.read_text(encoding='utf-8'))
        self.assertEqual(len(self.calls), 1)
        loaded = BWorkSession(self.temp.name, PERSONA, STYLE)
        self.assertFalse(loaded.state()['keyReady'])

    async def test_model_proposal_only_no_executor_or_claimed_completion(self):
        self.session.set_key('offline-key')
        async def fake(payload, key): return raw('', call())
        self.session._transport = fake
        state = await self.session.send('认真帮我看看样例需求文档，哪些地方还没定')
        self.assertEqual(state['workProposal']['resourceId'], 'requirements')
        self.assertFalse(self.session.grants)
        self.assertNotIn('认真帮我看看', self.session.request('闲聊').history.__repr__())
        for bad in [call('shell'), call(args={'resourceId': 'private', 'operation': 'list_pending_markers'})]:
            with self.assertRaises(TrialError): self.session.validate_response(raw('', bad))

    async def test_missing_key_and_oversize_work_never_send(self):
        with self.assertRaises(TrialError): await self.session.send('你好')
        self.session.set_key('offline-key')
        token = self.session.grant_work('a'*32, time.time()+300)
        with self.assertRaises(TrialError): await self.session.work_call(token, [dict(role='user', content='x'*24001)], TOOLS)
        self.assertFalse(self.calls)

    async def test_work_two_calls_limit_zero_retry_and_memory_only_capability(self):
        self.session.set_key('offline-key')
        token = self.session.grant_work('a'*32, time.time()+300)
        for _ in range(2): await self.session.work_call(token, MESSAGES, TOOLS)
        with self.assertRaises(TrialError): await self.session.work_call(token, MESSAGES, TOOLS)
        self.assertEqual(len(self.calls), 2)
        self.assertTrue(all(p['max_tokens'] == 8192 and p['thinking'] == {'type':'disabled'} for p in self.calls))
        stored = self.session.ledger.read_text(encoding='utf-8')
        self.assertNotIn(token, stored); self.assertNotIn('offline-key', stored)
        self.session.revoke_work(token)
        with self.assertRaises(TrialError): await self.session.work_call(token, MESSAGES, TOOLS)

    async def test_first_failure_preserves_reservation_and_blocks_next(self):
        self.session.set_key('offline-key')
        async def fail(payload, key): self.calls.append(payload); raise ValueError('synthetic failure')
        self.session._transport = fail
        token = self.session.grant_work('b'*32, time.time()+300)
        for _ in range(2):
            with self.assertRaises(TrialError): await self.session.work_call(token, MESSAGES, TOOLS)
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(self.session.grants[token]['exposure'], RESERVE)
        self.assertEqual(self.session.ledger_rows[0]['status'], 'unknown')

    async def test_bad_model_usage_truncation_key_echo_fail_once(self):
        for mutate in [lambda r:r.update(model='other'), lambda r:r['usage'].update(completion_tokens=9000,total_tokens=9100),
                       lambda r:r['usage'].update(prompt_tokens=0,completion_tokens=0,total_tokens=0),
                       lambda r:r['choices'][0].update(finish_reason='length'),
                       lambda r:r['choices'][0]['message'].update(content='offline-key')]:
            self.session.set_key('offline-key'); token = self.session.grant_work('b'*32, time.time()+300)
            async def bad(payload,key): r=raw();mutate(r);return r
            self.session._transport=bad
            with self.assertRaises(TrialError): await self.session.work_call(token,MESSAGES,TOOLS)
            self.assertTrue(self.session.grants[token]['stopped']);self.session.revoke_work(token)

    async def test_reservation_persistence_failure_prevents_http(self):
        self.session.set_key('offline-key'); token=self.session.grant_work('c'*32,time.time()+300)
        with patch('core.b_work_trial_session.os.replace', side_effect=OSError('synthetic')):
            with self.assertRaises(TrialError): await self.session.work_call(token,MESSAGES,TOOLS)
        self.assertFalse(self.calls);self.assertTrue(self.session.faulted)

    async def test_cancel_does_not_hide_inflight_settlement_or_reuse_key(self):
        self.session.set_key('offline-key'); token=self.session.grant_work('d'*32,time.time()+300)
        entered,release=asyncio.Event(),asyncio.Event()
        async def wait(payload,key): entered.set();await release.wait();return raw()
        self.session._transport=wait
        pending=asyncio.create_task(self.session.work_call(token,MESSAGES,TOOLS));await entered.wait()
        self.session.revoke_work(token)
        with self.assertRaises(TrialError):self.session.set_key('other-key')
        self.assertTrue(self.session.work_busy);release.set();await pending
        self.assertEqual(self.session.ledger_rows[-1]['status'],'settled')
        with self.assertRaises(TrialError):await self.session.work_call(token,MESSAGES,TOOLS)

    async def test_full_context_reservation_covers_tool_wrapping_and_deadline_stops_hung_body(self):
        from decimal import Decimal
        from core.b_work_trial_session import CAP,INPUT_TOKEN_BOUND,MAX_WORK_OUTPUT
        self.assertEqual(RESERVE,Decimal(INPUT_TOKEN_BOUND)*Decimal('0.000002')+Decimal(MAX_WORK_OUTPUT)*Decimal('0.000008'))
        self.assertLessEqual(RESERVE*2,CAP)
        self.session.set_key('offline-key');token=self.session.grant_work('e'*32,time.time()+.08)
        async def wait(payload,key):self.calls.append(payload);await asyncio.Event().wait()
        self.session._transport=wait
        with self.assertRaises(TrialError):await self.session.work_call(token,MESSAGES,TOOLS)
        self.assertEqual(len(self.calls),1);self.assertFalse(self.session.work_busy);self.assertFalse(self.session.outbound)
        self.assertEqual(self.session.grants[token]['exposure'],RESERVE);self.assertTrue(self.session.grants[token]['stopped'])
        self.assertEqual(self.session.ledger_rows[-1]['status'],'unknown')

