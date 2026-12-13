"""Characterize actual source bodies with HTTPX MockTransport, no app imports.

Only original function/class AST nodes execute. No config/.env, plugin, chat,
credential, real endpoint or production ledger is loaded. These are source
compatibility/blocker observations, NOT approval of a real provider profile.
"""
import ast
import asyncio
import copy
import hashlib
import json
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import AsyncMock, patch

import httpx
from core.computer_run_budget import normalize_computer_usage
from core.local_agent_request_meter import _measure, RequestMeterError, MODEL

ROOT = Path(__file__).resolve().parent.parent


def definitions(path, names):
    tree = ast.parse((ROOT/path).read_text('utf-8-sig'))
    nodes = [n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and n.name in names]
    assert {n.name for n in nodes} == set(names)
    return compile(ast.Module(body=nodes, type_ignores=[]), path, 'exec')


class Capture:
    def __init__(self):
        self.requests, self.records, self.media, self.callbacks = [], [], [], []
        self.outcomes, self.hook = [], None
        self.sleep = AsyncMock()
        self.revision = 'a'*64
        self.config = types.SimpleNamespace(API_KEY='owned-not-a-credential', BASE_URL='https://owned-source.invalid/v1',
            MODEL='owned-source-text', VISION_MODEL='owned-source-vision', PROVIDER='owned', PROVIDER_NAME='Owned', PROVIDERS={},
            TEMPERATURE=.7, MAX_TOKENS=64, SAMPLING_EXTRAS=False, TOP_P=.9, FREQUENCY_PENALTY=.1,
            PRESENCE_PENALTY=.2, REQUEST_TIMEOUT=1, LLM_RETRIES=2, LLM_RETRY_BASE=.001, LLM_MAX_CONCURRENCY=1)
        self.usage = types.SimpleNamespace(over_budget=lambda:False, record=self.record, should_warn=lambda:False)
        package = types.ModuleType('_owned_llm_source'); package.__path__ = []
        media = types.ModuleType('_owned_llm_source.media_usage')
        media.note_llm_usage = lambda receipt:self.media.append(copy.deepcopy(receipt))
        async def track(_kind, call):return await call()
        media.track = track
        receipt_module = types.ModuleType('_owned_llm_source.computer_run_budget')
        receipt_module.normalize_computer_usage = normalize_computer_usage
        revision_module = types.ModuleType('_owned_llm_source.computer_model_config')
        revision_module.revision = lambda:self.revision
        self.modules = patch.dict(sys.modules, {'_owned_llm_source':package,
            media.__name__:media, receipt_module.__name__:receipt_module, revision_module.__name__:revision_module})
        self.modules.start()
        facade = types.SimpleNamespace(AsyncClient=self.client, TimeoutException=httpx.TimeoutException,
            TransportError=httpx.TransportError, HTTPStatusError=httpx.HTTPStatusError)
        logger = types.SimpleNamespace(**{k:lambda *_a,**_kw:None for k in ('warning','exception','debug')})
        self.ns = dict(__name__='_owned_llm_source.llm', __package__='_owned_llm_source',
            config=self.config, usage=self.usage, httpx=facade, logger=logger,
            asyncio=types.SimpleNamespace(Semaphore=asyncio.Semaphore,sleep=self.sleep), _SEMAPHORE=None,
            prompt=types.SimpleNamespace(system_prompt=lambda:'owned system'))
        exec(definitions('engine/core/llm.py', ['LLMError','_semaphore','_headers','_friendly','_vision_hint','_post',
            '_guard_vision','chat_text','_messages_have_image','chat_tool_turn','chat_readonly_turn','chat_vision','chat_with_history']), self.ns)

    def close(self):self.modules.stop()
    def record(self, model, receipt):self.records.append((model,copy.deepcopy(receipt)))
    def client(self, **options):return httpx.AsyncClient(transport=httpx.MockTransport(self.handle), trust_env=False, **options)
    async def handle(self, request):
        self.requests.append(dict(raw=request.content, body=json.loads(request.content)))
        if self.hook:return await self.hook(request)
        outcome = self.outcomes.pop(0) if self.outcomes else 200
        if isinstance(outcome, Exception):raise outcome
        return httpx.Response(outcome, json={'choices':[{'message':{'role':'assistant','content':'owned reply'}}],
            'usage':{'prompt_tokens':3,'completion_tokens':1,'total_tokens':4}})
    async def post(self, **options):return await self.ns['_post'](self.config.MODEL,[{'role':'user','content':'owned'}],**options)
    def evidence(self, case, *, statistics_writes=None):
        print(json.dumps(dict(ownedSourceProbe=case, sends=len(self.requests),
            statisticsWrites=len(self.records) if statistics_writes is None else statistics_writes,
            statisticsSink='owned_capture' if statistics_writes is None else 'original_usage_in_memory',
            bodyKeys=[sorted(r['body']) for r in self.requests], bodyBytes=[len(r['raw']) for r in self.requests],
            bodySha256=[hashlib.sha256(r['raw']).hexdigest() for r in self.requests],
            realNetwork=False, productionProfileSupported=False), ensure_ascii=False))


class ProductionSourceTests(unittest.IsolatedAsyncioTestCase):
    def make(self):
        h = Capture(); self.addCleanup(h.close); return h

    async def test_original_body_includes_temperature_unicode_history_and_output(self):
        h = self.make()
        history = [{'role':'assistant','content':'先前🐳e\u0301'}]
        await h.ns['chat_with_history'](history,'你好\n"鲸鱼娘"',system='owned system')
        r = h.requests[0]; body = r['body']
        self.assertEqual(set(body), {'model','messages','temperature','max_tokens','stream'})
        self.assertEqual(body['messages'][1],history[0]); self.assertEqual(body['messages'][-1]['content'],'你好\n"鲸鱼娘"')
        self.assertIn('你好'.encode(),r['raw']); self.assertEqual(body['max_tokens'],64)
        self.assertFalse(body['stream']); self.assertEqual(body['temperature'],.7)
        h.evidence('complete-body-unicode-history')

    async def test_sampling_extras_and_overrides_change_the_actual_serialized_body(self):
        h = self.make(); h.config.SAMPLING_EXTRAS=True
        await h.post(temperature=.2,top_p=.8,frequency_penalty=.3,presence_penalty=.4,max_tokens=32)
        b = h.requests[0]['body']
        self.assertEqual((b['temperature'],b['top_p'],b['frequency_penalty'],b['presence_penalty'],b['max_tokens']),(.2,.8,.3,.4,32))
        h.evidence('sampling-body')

    async def test_tool_history_and_host_options_are_separate_from_http_body(self):
        h=self.make(); transcript=[{'role':'assistant','content':None,'tool_calls':[{'id':'owned-call','type':'function',
            'function':{'name':'owned','arguments':'{}'}}]}, {'role':'tool','tool_call_id':'owned-call','content':'owned result'}]
        tools=[{'type':'function','function':{'name':'owned','parameters':{'type':'object'}}}]
        await h.ns['chat_tool_turn'](transcript,tools,retry_limit=0,computer_usage_callback=h.callbacks.append,
            computer_configuration_revision=h.revision,max_tokens=32,parallel_tool_calls=False)
        b=h.requests[0]['body']; self.assertEqual(b['messages'],transcript); self.assertEqual(b['tools'],tools)
        self.assertEqual(b['model'],h.config.VISION_MODEL); self.assertEqual(b['max_tokens'],32)
        for name in ('retry_limit','computer_usage_callback','computer_configuration_revision','return_message','parallel_tool_calls'):
            self.assertNotIn(name,b)
        self.assertEqual(h.callbacks,[{'prompt_tokens':3,'completion_tokens':1,'total_tokens':4}])
        h.evidence('pinned-tool-body-host-options')

    async def test_readonly_entry_uses_pinned_model_no_tools_and_one_send(self):
        h=self.make(); h.config.SAMPLING_EXTRAS=True
        await h.ns['chat_readonly_turn']([{'role':'user','content':'owned'}],[],computer_configuration_revision=h.revision)
        self.assertEqual(len(h.requests),1); self.assertNotIn('tools',h.requests[0]['body'])
        self.assertEqual(h.requests[0]['body']['model'],h.config.VISION_MODEL)
        h.evidence('pinned-readonly')

    async def test_synthetic_meter_does_not_accept_original_body_even_after_model_rename(self):
        h=self.make(); await h.post(); body=copy.deepcopy(h.requests[0]['body'])
        for name in (h.config.MODEL,MODEL):
            body['model']=name
            with self.assertRaises(RequestMeterError):_measure(body)
        h.evidence('body-not-synthetic-profile')

    async def test_each_retry_is_an_actual_mock_send_but_original_statistics_write_once(self):
        h=self.make(); h.outcomes=[500,200]
        await h.post()
        self.assertEqual((len(h.requests),len(h.records)),(2,1)); h.sleep.assert_awaited_once()
        self.assertEqual(h.requests[0]['raw'],h.requests[1]['raw'])
        h.evidence('two-attempts-one-statistic')

    async def test_sampling_fallback_inside_four_attempts_can_make_eight_sends(self):
        h=self.make(); h.config.SAMPLING_EXTRAS=True; h.config.LLM_RETRIES=3
        h.outcomes=[400,500,400,500,400,500,400,200]
        await h.post()
        self.assertEqual((len(h.requests),len(h.records),h.sleep.await_count),(8,1,3))
        self.assertTrue(all('top_p' in h.requests[i]['body'] for i in (0,2,4,6)))
        self.assertTrue(all('top_p' not in h.requests[i]['body'] for i in (1,3,5,7)))
        h.evidence('sampling-fallback-eight-sends')

    async def test_integer_zero_retry_sends_once_on_status_timeout_or_transport_loss(self):
        for outcome in (400,429,500,httpx.ReadTimeout('owned'),httpx.ConnectError('owned')):
            with self.subTest(outcome=type(outcome).__name__ if isinstance(outcome,Exception) else outcome):
                h=self.make(); h.config.SAMPLING_EXTRAS=True; h.outcomes=[outcome]
                with self.assertRaises(h.ns['LLMError']):await h.post(retry_limit=0)
                self.assertEqual((len(h.requests),len(h.records)),(1,0)); h.sleep.assert_not_awaited()
                h.evidence('single-send-'+str(outcome if type(outcome) is int else type(outcome).__name__))

    async def test_string_zero_is_not_the_same_fallback_policy_as_integer_zero(self):
        h=self.make(); h.config.SAMPLING_EXTRAS=True; h.outcomes=[400,200]
        await h.post(retry_limit='0')
        self.assertEqual(len(h.requests),2); h.sleep.assert_not_awaited()
        h.evidence('string-zero-fallback-not-single-send')

    async def test_missing_or_inconsistent_usage_is_not_a_full_computer_receipt(self):
        for receipt in (None, {'prompt_tokens':True,'completion_tokens':1,'total_tokens':2},
                        {'prompt_tokens':3,'completion_tokens':1,'total_tokens':99}):
            h=self.make()
            async def reply(_request):
                return httpx.Response(200,json={'choices':[{'message':{'content':'owned'}}],'usage':receipt})
            h.hook=reply
            self.assertEqual(await h.post(computer_usage_callback=h.callbacks.append),'owned')
            self.assertTrue(any(v is None for v in h.callbacks[0].values()))
            self.assertEqual(len(h.records),1); self.assertEqual(h.records[0][1],h.callbacks[0])
            h.evidence('partial-usage-not-zero')

    async def test_actual_usage_record_selects_arrival_day_not_original_attempt_day(self):
        ns=dict(time=types.SimpleNamespace(strftime=lambda _format:'2026-10-30'),_cache={'days':{}},_KEEP_DAYS=30,
            _save=lambda:None)  # no storage function or real clock/config is loaded
        exec(definitions('engine/core/usage.py',['_today','_load','record']),ns)
        h=self.make(); h.usage.record=ns['record']
        await h.post()
        self.assertNotIn('2026-10-29',ns['_cache']['days'])
        self.assertEqual(ns['_cache']['days']['2026-10-30']['prompt'],3)
        h.evidence('arrival-day-statistics', statistics_writes=ns['_cache']['days']['2026-10-30']['calls'])

    async def test_original_queued_messages_remain_mutable_so_future_meter_must_freeze(self):
        h=self.make(); entered,release=asyncio.Event(),asyncio.Event()
        class Gate:
            async def __aenter__(self):entered.set(); await release.wait()
            async def __aexit__(self,*_args):return False
        h.ns['_semaphore']=lambda:Gate()
        messages=[{'role':'user','content':'owned before'}]
        task=asyncio.create_task(h.ns['chat_text'](messages))
        try:
            await asyncio.wait_for(entered.wait(),1); messages[0]['content']='owned after'
        finally:release.set()
        await asyncio.wait_for(task,1)
        self.assertEqual(h.requests[0]['body']['messages'][0]['content'],'owned after')
        h.evidence('queued-message-alias')

    async def test_configuration_change_before_retry_blocks_second_send(self):
        h=self.make()
        async def changed(_request):h.revision='b'*64; return httpx.Response(500,json={})
        h.hook=changed
        with self.assertRaises(h.ns['LLMError']):
            await h.ns['_post'](h.config.VISION_MODEL,[],computer_configuration_revision='a'*64,retry_limit=1)
        self.assertEqual((len(h.requests),len(h.records)),(1,0))
        h.evidence('revision-change-before-retry')

    async def test_cancel_after_mock_send_does_not_fabricate_usage_or_retry(self):
        h=self.make(); entered=asyncio.Event()
        async def pending(_request):entered.set(); await asyncio.Future()
        h.hook=pending; task=asyncio.create_task(h.post())
        await asyncio.wait_for(entered.wait(),1); task.cancel()
        with self.assertRaises(asyncio.CancelledError):await task
        self.assertEqual((len(h.requests),len(h.records),len(h.media)),(1,0,0)); h.sleep.assert_not_awaited()
        h.evidence('cancel-after-send-no-receipt')
