"""Opt-in paid Search, exclusively fake HTTP and owned profiles."""
import asyncio
import importlib
import json
import os
import time
import unittest
from unittest.mock import AsyncMock, patch

import httpx
import nonebot

from core import chat_search_provider as provider, chat_web, config, webread, websearch
from core import deepseek_web_candidate as api
from core.web_lookup_errors import WebLookupError
import test_chat_web as wire_fixture

REAL_CLIENT = httpx.AsyncClient
QUESTION = '终末地现在正式上线了吗？'
URL = 'https://endfield.gryphline.com/en-us/news/owned'
ROW = dict(title='合成官网', url=URL, snippet='仅合成摘要', date='2026-01-19')


class ProviderTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.settings = patch.object(provider, '_selection', return_value=('deepseek', True))
        self.selection_mock = self.settings.start()
        self.addCleanup(self.settings.stop)
        p = patch.multiple(config, PROVIDER='deepseek', _PROVIDER_RAW='deepseek',
            BASE_URL='https://api.deepseek.com', API_KEY='owned-key')
        p.start(); self.addCleanup(p.stop)
        p = patch.object(provider, '_PAID_LOCK', asyncio.Semaphore(1))
        p.start(); self.addCleanup(p.stop)
        p = patch.object(chat_web, '_enabled', return_value=True)
        self.enabled_mock = p.start(); self.addCleanup(p.stop)
        self.usage = []

    def client(self, handler, on_create=None):
        def create(**kwargs):
            if on_create:
                on_create()
            self.assertIs(kwargs['follow_redirects'], False)
            self.assertIs(kwargs['trust_env'], False)
            return REAL_CLIENT(transport=httpx.MockTransport(handler), **kwargs)
        return patch.object(api.httpx, 'AsyncClient', side_effect=create)

    async def call(self, query=QUESTION, deadline=None):
        return await provider.search(query, site_host='endfield.gryphline.com',
            deadline=deadline if deadline is not None else time.monotonic()+1, usage=self.usage)

    async def test_default_and_console_choices_do_not_enable_paid_search(self):
        from core import runtime
        nonebot.init(_env_file=())
        feature = importlib.import_module('plugins.web_search_cmd').FEATURE
        settings = {s.key: s for s in feature.settings}
        with patch.dict(os.environ, {}, clear=True), patch.object(runtime, 'get', side_effect=lambda k, d=None: d):
            self.assertEqual(settings['CHAT_PROVIDER'].read('web_search'), 'duckduckgo_html')
            self.assertIs(settings['DEEPSEEK_PAID_ENABLED'].read('web_search'), False)
        self.assertEqual(settings['CHAT_PROVIDER'].type, 'select')
        self.assertEqual({p[0] for p in settings['CHAT_PROVIDER'].choices}, {'duckduckgo_html', 'deepseek', 'tavily'})
        self.assertIn('每轮最多1次', settings['DEEPSEEK_PAID_ENABLED'].hint)

    async def test_cost_gate_and_provider_gate_make_zero_http_and_never_fallback(self):
        for selected in (('deepseek', False), ('deepseek', 'true'), ('thirdparty-secret', True)):
            with patch.object(provider, '_selection', return_value=selected), \
                 patch.object(api.httpx, 'AsyncClient') as client, \
                 patch.object(websearch, 'search', AsyncMock()) as free:
                with self.assertRaises(WebLookupError):
                    await self.call()
                client.assert_not_called(); free.assert_not_awaited()
        with patch.object(provider, '_selection', return_value=('duckduckgo_html', True)), \
             patch.object(api.httpx, 'AsyncClient') as client, \
             patch.object(websearch, 'search', AsyncMock(return_value=[])) as free:
            self.assertEqual(await self.call(), [])
            free.assert_awaited_once(); client.assert_not_called()

    async def test_credentials_never_read_before_official_provider_metadata_gate(self):
        class Metadata:
            PROVIDER = 'deepseek'
            _PROVIDER_RAW = 'deepseek'
            @property
            def API_KEY(self):
                raise AssertionError('credential_must_not_be_read')
        for base in ('https://thirdparty.invalid', 'http://api.deepseek.com',
                'https://api.deepseek.com.evil.invalid', 'https://u:p@api.deepseek.com',
                'https://api.deepseek.com/?token=owned', 'https://api.deepseek.com:8443',
                'https://api.deepseek.com/custom'):
            metadata = Metadata(); metadata.BASE_URL = base
            with patch('core.config', metadata), patch.object(api.httpx, 'AsyncClient') as client:
                with self.assertRaises(WebLookupError) as caught:
                    await self.call()
                self.assertEqual(caught.exception.code, 'provider_config_mismatch')
                client.assert_not_called()
        metadata = Metadata(); metadata.BASE_URL = 'https://api.deepseek.com'; metadata._PROVIDER_RAW = 'typo'
        with patch('core.config', metadata), self.assertRaises(WebLookupError):
            await self.call()

    async def test_missing_credential_private_query_and_expiry_send_nothing(self):
        with patch.object(api.httpx, 'AsyncClient') as client:
            with patch.object(config, 'API_KEY', ''), self.assertRaises(WebLookupError):
                await self.call()
            for text in ('查我的QQ123456789', '搜索 D:\\secret\\a.txt'):
                with self.assertRaises(ValueError):
                    await self.call(text)
            with self.assertRaises(ValueError):
                await provider.search(QUESTION, site_host='private.invalid',
                    deadline=time.monotonic()+1, usage=self.usage)
            for deadline in (time.monotonic()-1, float('nan'), float('inf'), True):
                with self.assertRaises(TimeoutError):
                    await self.call(deadline=deadline)
            client.assert_not_called()

    async def test_fixed_endpoint_full_80_char_current_query_and_one_charge_receipt(self):
        calls = []
        query = QUESTION + '很' * (80-len(QUESTION))
        def handler(req):
            calls.append(req)
            self.assertEqual(str(req.url), 'https://api.deepseek.com/v1/tools/search')
            self.assertEqual(req.headers['authorization'], 'Bearer owned-key')
            self.assertEqual(json.loads(req.content), dict(query=query+' site:endfield.gryphline.com',
                count=3, need_content=False))
            return httpx.Response(200, json={'results': [ROW]})
        with self.client(handler):
            rows = await self.call(query)
        self.assertEqual(len(calls), 1)
        self.assertEqual(rows[0]['published_at'], ROW['date'])
        self.assertEqual((self.usage[0].request_attempts, self.usage[0].outcome,
            self.usage[0].documented_cost_usd_estimate), (1, 'success', '0.00075'))
        self.assertNotIn('owned-key', repr(self.usage))

    async def test_http_failures_are_one_request_without_fallback_or_error_body_leak(self):
        for status, code in ((401, 'auth'), (402, 'balance'), (429, 'rate_limit'), (500, 'server'), (302, 'http')):
            calls = []
            def handler(req):
                calls.append(req)
                return httpx.Response(status, text='owned-private-error', headers={'location': 'https://else.invalid'})
            with self.client(handler), patch.object(chat_web, '_enabled', return_value=True), \
                 patch.object(websearch, 'search', AsyncMock()) as free:
                evidence = await chat_web.lookup(QUESTION)
            self.assertEqual(len(calls), 1); free.assert_not_awaited()
            self.assertEqual(evidence.failure.code, code)
            self.assertEqual(evidence.failure.provider, 'deepseek')
            self.assertEqual(evidence.search_usage.documented_cost_usd_estimate, '0')
            self.assertEqual(evidence.search_usage.outcome, 'failed')
            self.assertNotIn('owned-private-error', chat_web.cite('查不到。', evidence)+chat_web.context(evidence))

    async def test_empty_response_and_unreadable_200_have_distinct_cost_certainty(self):
        for response, cost in ((lambda: httpx.Response(200, json={'results': []}), '0'),
                               (lambda: httpx.Response(200, text='broken-json'), None),
                               (lambda: httpx.Response(200, json={'results': [None]}), None)):
            with self.client(lambda req: response()):
                try:
                    await self.call()
                except WebLookupError:
                    pass
            self.assertEqual(self.usage[0].documented_cost_usd_estimate, cost)
            self.assertFalse(self.usage[0].actual_bill_checked)

    async def test_lost_response_is_not_reported_free_and_never_retried(self):
        calls = []
        def handler(req):
            calls.append(req)
            raise httpx.ReadError('owned-private-header')
        with self.client(handler), self.assertRaises(httpx.ReadError):
            await self.call()
        self.assertEqual(len(calls), 1)
        self.assertIsNone(self.usage[0].documented_cost_usd_estimate)
        self.assertEqual(self.usage[0].outcome, 'response_unknown')

    async def test_change_between_admission_and_send_blocks_without_renewal(self):
        for field, new in (('BASE_URL', 'https://else.invalid'), ('API_KEY', 'changed-owned-key'),
                           ('OWNED_DRAFT_CONFIG_EPOCH', config.OWNED_DRAFT_CONFIG_EPOCH+1)):
            old = getattr(config, field)
            try:
                with self.client(lambda req: self.fail('must not send'),
                        on_create=lambda: setattr(config, field, new)):
                    with self.assertRaises(WebLookupError) as caught:
                        await self.call()
                self.assertEqual(caught.exception.code, 'search_settings_changed')
                self.assertEqual(self.usage[0].request_attempts, 0)
            finally:
                setattr(config, field, old)
        with self.client(lambda req: self.fail('must not send'),
                on_create=lambda: setattr(self.selection_mock, 'return_value', ('deepseek', False))):
            with self.assertRaises(WebLookupError):
                await self.call()
        self.assertEqual(self.usage[0].request_attempts, 0)
        self.selection_mock.return_value = ('deepseek', True)
        with self.client(lambda req: self.fail('must not send'),
                on_create=lambda: setattr(self.enabled_mock, 'return_value', False)):
            with self.assertRaises(WebLookupError) as caught:
                await self.call()
        self.assertEqual(caught.exception.code, 'search_settings_changed')
        self.assertEqual(self.usage[0].request_attempts, 0)

    async def test_lock_wait_consumes_original_deadline_and_cancel_makes_zero_requests(self):
        lock = asyncio.Semaphore(0)
        with patch.object(provider, '_PAID_LOCK', lock), patch.object(api.httpx, 'AsyncClient') as client:
            with self.assertRaises(TimeoutError):
                await self.call(deadline=time.monotonic()+.02)
            self.assertEqual(self.usage[0].request_attempts, 0)
            task = asyncio.create_task(self.call())
            await asyncio.sleep(.005); task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            client.assert_not_called()
        self.assertEqual(self.usage[0].documented_cost_usd_estimate, '0')

    async def test_cancel_after_send_closes_transport_and_retains_unknown_charge(self):
        entered, closed = asyncio.Event(), asyncio.Event()
        async def handler(req):
            entered.set()
            try:
                await asyncio.Event().wait()
            finally:
                closed.set()
        with self.client(handler):
            task = asyncio.create_task(self.call())
            await entered.wait(); task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
        self.assertTrue(closed.is_set())
        self.assertEqual(self.usage[0].request_attempts, 1)
        self.assertIsNone(self.usage[0].documented_cost_usd_estimate)

    async def test_paid_search_and_dns_denied_official_read_keep_snippets_and_cost_separate(self):
        with self.client(lambda req: httpx.Response(200, json={'results': [ROW]})), \
             patch.object(chat_web, '_enabled', return_value=True), \
             patch.object(webread, 'fetch', AsyncMock(side_effect=ValueError('private-address'))) as read, \
             patch.object(api, 'fetch', AsyncMock()) as remote:
            evidence = await chat_web.lookup(QUESTION)
        self.assertEqual(evidence.status, 'search_only')
        self.assertFalse(evidence.sources[0].official_page_read)
        self.assertEqual(evidence.search_usage.documented_cost_usd_estimate, '0.00075')
        self.assertEqual(evidence.failure.provider, 'direct_official_html')
        self.assertIn('搜索标注发布时间（未独立核验）', chat_web.cite('尚未核实。', evidence))
        self.assertIn('search_usage', chat_web.context(evidence))
        read.assert_awaited_once(); remote.assert_not_awaited()

    async def test_paid_search_then_original_host_reader_gets_official_body(self):
        calls = []
        def handler(req):
            calls.append((req.method, str(req.url)))
            if req.method == 'POST':
                return httpx.Response(200, json={'results': [ROW]})
            self.assertEqual(str(req.url), URL)
            return httpx.Response(200, text='<title>合成正文</title><p>'+'自有公告正文。'*100+'</p>')
        with self.client(handler), patch.object(chat_web, '_enabled', return_value=True), \
             patch.object(webread, 'check_public_url', AsyncMock()) as dns:
            evidence = await chat_web.lookup(QUESTION)
        self.assertEqual([x[0] for x in calls], ['POST', 'GET'])
        self.assertEqual(evidence.status, 'official_page_read')
        self.assertEqual(evidence.sources[0].published_at, '')  # Index date is not a body-date attestation.
        dns.assert_awaited_once_with(URL)

    async def test_standalone_deepseek_key_works_with_non_deepseek_main_chat_model(self):
        calls = []
        def handler(req):
            calls.append(req)
            self.assertEqual(str(req.url), 'https://api.deepseek.com/v1/tools/search')
            self.assertEqual(req.headers['authorization'], 'Bearer ds-standalone-owned-key')
            return httpx.Response(200, json={'results': [ROW]})
        with patch.multiple(config, PROVIDER='openai', _PROVIDER_RAW='openai',
                            BASE_URL='https://thirdparty.invalid/v1', API_KEY='rp-main-key'), \
             patch.object(provider, '_standalone_deepseek_key', return_value='ds-standalone-owned-key') as sk, \
             self.client(handler):
            rows = await self.call()
        self.assertEqual(len(calls), 1)
        self.assertEqual(rows[0]['url'], URL)
        self.assertEqual(self.usage[0].outcome, 'success')
        self.assertNotIn('ds-standalone-owned-key', repr(self.usage))
        self.assertNotIn('rp-main-key', repr(self.usage))
        # Mid-flight standalone key change must abort before sending.
        with patch.multiple(config, PROVIDER='openai', _PROVIDER_RAW='openai',
                            BASE_URL='https://thirdparty.invalid/v1', API_KEY='rp-main-key'), \
             patch.object(provider, '_standalone_deepseek_key', return_value='ds-standalone-owned-key') as sk2, \
             self.client(lambda req: self.fail('must not send'),
                         on_create=lambda: setattr(sk2, 'return_value', 'ds-changed-key')):
            with self.assertRaises(WebLookupError) as caught:
                await self.call()
        self.assertEqual(caught.exception.code, 'search_settings_changed')
        self.assertEqual(self.usage[0].request_attempts, 0)

    async def test_tavily_provider_parses_results_and_requires_key(self):
        calls = []
        def handler(req):
            calls.append((str(req.url), json.loads(req.content)))
            return httpx.Response(200, json={'results': [
                {'title': 'Tavily Result', 'url': 'https://owned.invalid/tavily',
                 'content': '合成 Tavily 摘要', 'published_date': '2026-12-20'},
            ]})
        def create_tavily(**kwargs):
            self.assertIs(kwargs['follow_redirects'], False)
            return REAL_CLIENT(transport=httpx.MockTransport(handler), **kwargs)
        with patch.object(provider, '_selection', return_value=('tavily', False)), \
             patch.object(provider, '_tavily_key', return_value=''), \
             patch.object(provider.httpx, 'AsyncClient') as client:
            with self.assertRaises(WebLookupError) as caught:
                await self.call()
            self.assertEqual(caught.exception.code, 'auth')
            client.assert_not_called()
        with patch.object(provider, '_selection', return_value=('tavily', False)), \
             patch.object(provider, '_tavily_key', return_value='tvly-owned-key'), \
             patch.object(provider.httpx, 'AsyncClient', side_effect=create_tavily):
            rows = await provider.search('gpt6.3Astra', site_host=None,
                                         deadline=time.monotonic() + 2, usage=self.usage)
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][0], 'https://api.tavily.com/search')
        self.assertEqual(calls[0][1]['api_key'], 'tvly-owned-key')
        self.assertEqual(calls[0][1]['query'], 'gpt6.3Astra')
        self.assertEqual(rows[0]['title'], 'Tavily Result')
        self.assertEqual(rows[0]['snippet'], '合成 Tavily 摘要')
        self.assertEqual(rows[0]['published_at'], '2026-12-20')
        self.assertEqual((self.usage[0].provider, self.usage[0].outcome), ('tavily', 'success'))
        self.assertNotIn('tvly-owned-key', repr(self.usage))

    async def test_duckduckgo_allow_proxy_forwards_trust_env(self):
        with patch.object(provider, '_selection', return_value=('duckduckgo_html', False)), \
             patch.object(provider, '_allow_proxy', return_value=True), \
             patch.object(websearch, 'search', AsyncMock(return_value=[])) as free:
            await self.call()
        self.assertIs(free.await_args.kwargs.get('trust_env'), True)
        with patch.object(provider, '_selection', return_value=('duckduckgo_html', False)), \
             patch.object(provider, '_allow_proxy', return_value=False), \
             patch.object(websearch, 'search', AsyncMock(return_value=[])) as free:
            await self.call()
        self.assertNotIn('trust_env', free.await_args.kwargs)


class PaidWireTests(wire_fixture.WebWireTests):
    async def test_selected_search_reaches_actual_three_channel_final_requests(self):
        self.paid_lookup_review = []
        search_calls = []
        def handler(req):
            search_calls.append(json.loads(req.content))
            self.assertEqual(str(req.url), 'https://api.deepseek.com/v1/tools/search')
            return httpx.Response(200, json={'results': [ROW]})
        def create(**kwargs):
            return REAL_CLIENT(transport=httpx.MockTransport(handler), **kwargs) if 'trust_env' in kwargs else self.http
        for managed in (patch.object(provider, '_selection', return_value=('deepseek', True)),
                patch.object(config, 'BASE_URL', 'https://api.deepseek.com'),
                patch.object(config, '_PROVIDER_RAW', 'deepseek'),
                patch.object(chat_web, '_enabled', return_value=True),
                patch.object(api.httpx, 'AsyncClient', side_effect=create),
                patch.object(webread, 'fetch', AsyncMock(side_effect=ValueError('owned-denied')))):
            self.stack.enter_context(managed)
        number = 970
        for channel in ('desktop', 'qq_private', 'qq_group'):
            for mode in ('hybrid', 'companion', 'work'):
                number += 1
                wire = await self.wire(channel, QUESTION, image=False, mode=mode, number=number)
                system = wire['messages'][0]['content']
                self.assertIn('search_usage', system)
                self.assertIn('0.00075', system)
                self.assertIn('search_only', system)
                self.assertNotIn(config.API_KEY, system)
                self.paid_lookup_review.append(dict(channel=channel, mode=mode, request=wire))
        self.assertEqual(len(search_calls), 9)
        self.assertTrue(all(set(row)=={'query', 'count', 'need_content'} for row in search_calls))
        self.assertTrue(all(row['query']=='终末地现在正式上线了吗 site:endfield.gryphline.com' for row in search_calls))
        self.bot.call_api.assert_not_awaited()
