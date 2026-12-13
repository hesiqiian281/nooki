"""Synthetic official pages; no public network or real model acceptance."""
import asyncio
import time
import unittest
from unittest.mock import AsyncMock, patch

import httpx

from core import chat_web as web, chat_search_provider, webread
from core.chat_service import ChatRequest, ChatService


QUESTION = '请联网查一下 Python 当前最新的稳定版本是什么？给我官网来源和发布日期。'
INDEX = ('菜单 Python 3.99.0\nPython releases by version number:\n'
         'Release version Release date Click for more\n'
         'Python 3.98.0rc1 Nov. 2, 2026 Download\n'
         'Python 3.15.1 Oct. 20, 2026 Download\n'
         'Python 3.14.9 Oct. 25, 2026 Download\n'
         'Python 3.15.2 Oct. 25, 2026 Download\n')
RELEASE = ('菜单\nPython 3.15.2\nRelease Date: Oct. 25, 2026\n'
           'Python 3.15.2 is a maintenance release. ' * 3)
BASE = 'https://www.python.org/downloads/'
URL = BASE + 'release/python-3152/'


class OfficialPythonTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.stack = __import__('contextlib').ExitStack()
        self.addCleanup(self.stack.close)
        self.stack.enter_context(patch.object(web, '_enabled', return_value=True))
        self.stack.enter_context(patch.object(chat_search_provider, '_selection', return_value=('duckduckgo_html', False)))
        self.search = self.stack.enter_context(patch.object(chat_search_provider, 'search', AsyncMock(side_effect=AssertionError('unexpected_search'))))

    async def test_two_current_documents_choose_stable_version_and_event_date_not_index_date(self):
        calls = []
        async def fetch(url, **kw):
            calls.append(url)
            self.assertEqual(kw['allowed_hosts'], frozenset({'www.python.org'}))
            self.assertEqual(kw['max_redirects'], 0)
            self.assertEqual(kw['limit'], web.MAX_BODY_CHARS)
            kw['details'].update(url=url, published_at='2099-01-01')
            return ('Download Python | Python.org', INDEX) if url == BASE else ('Python Release Python 3.15.2 | Python.org', RELEASE)
        with patch.object(webread, 'fetch', AsyncMock(side_effect=fetch)):
            result = await web.lookup(web.query_for(QUESTION, channel='desktop'))
        self.assertEqual(calls, [BASE, URL]); self.search.assert_not_awaited()
        self.assertEqual(result.status, 'official_page_read')
        self.assertFalse(result.search_attempted)
        self.assertEqual(result.search_usage.provider, 'python_official_pages')
        self.assertEqual(len(result.sources), 2)
        self.assertTrue(all(s.official_page_read for s in result.sources))
        self.assertTrue(all(s.published_at == '' for s in result.sources))
        self.assertIn('2026-10-25', result.sources[1].body)
        self.assertNotIn('2099', web.context(result))
        self.assertNotIn('3.98', web.context(result))
        self.assertIn(URL, web.cite('合成回答', result, compact=True, links_required=True))

    async def test_missing_changed_or_unmatched_page_does_not_publish_partial_evidence(self):
        for index, title, release in (
            ('JavaScript only', '', ''),
            (INDEX, 'Python Release Python 3.15.3 | Python.org', RELEASE),
            (INDEX, 'Python Release Python 3.15.2 | Python.org', 'No release date'),
            (INDEX, 'Python Release Python 3.15.2 | Python.org', RELEASE.replace('Oct. 25', 'Feb. 31')),
            (INDEX.replace('Python 3.15.2 Oct. 25', 'Python 3.15.2 Oct. 24'), 'Python Release Python 3.15.2 | Python.org', RELEASE),
        ):
            async def fetch(url, **kw):
                kw['details']['url'] = url
                return ('Download Python | Python.org', index) if url == BASE else (title, release)
            with self.subTest(index=index, title=title), patch.object(webread, 'fetch', AsyncMock(side_effect=fetch)) as fn:
                result = await web.lookup(QUESTION)
            self.assertEqual(result.sources, ())
            self.assertEqual(result.status, 'unavailable')
            self.assertEqual(result.failure.code, 'official_index_changed')
            self.assertLessEqual(fn.await_count, 2)
            self.assertEqual(web.cite('旧版本9.9.9和链接不得发布', result, compact=True), '本轮搜索没有完成，尚未核实这个问题。')
        self.search.assert_not_awaited()

    async def test_redirect_address_denial_timeout_cancel_do_not_fallback_or_extend(self):
        for problem in (webread.WebReadRejected('document_address_rejected', 'private'),
                        webread.WebReadRejected('document_scope_rejected', 'scope'),
                        httpx.ConnectError('owned'), TimeoutError()):
            with self.subTest(problem=type(problem)), patch.object(webread, 'fetch', AsyncMock(side_effect=problem)) as fn:
                result = await web.lookup(QUESTION)
            self.assertFalse(result.sources); self.assertIsNotNone(result.failure)
            fn.assert_awaited_once(); self.search.assert_not_awaited()
        closed = asyncio.Event()
        async def wait(*args, **kw):
            try:
                await asyncio.Event().wait()
            finally:
                closed.set()
        with patch.object(webread, 'fetch', AsyncMock(side_effect=wait)):
            result = await web.lookup(QUESTION, deadline=time.monotonic() + .02)
            self.assertEqual(result.failure.code, 'timeout'); self.assertTrue(closed.is_set())
            closed.clear(); task = asyncio.create_task(web.lookup(QUESTION))
            await asyncio.sleep(.001); task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            self.assertTrue(closed.is_set())
        self.search.assert_not_awaited()

    async def test_no_route_for_unrelated_specific_old_unsafe_disabled_or_paid_provider(self):
        from core import python_official_lookup as official
        self.assertTrue(official.supports('Python 最新稳定版是什么'))
        self.assertTrue(official.supports('Python当前最新稳定版是什么'))
        self.assertTrue(official.supports(web.query_for(QUESTION, channel='desktop')))
        for query in ('Python和Node当前最新稳定版本', 'Python 3.12 最新稳定版本',
                      'Python Windows 最新稳定版本', 'Python最新预览版本',
                      'Python稳定版本有哪些', 'Python是什么', '你怎么看Python',
                      '帮我记住Python最新稳定版本', 'Python最新稳定版本 token=secret'):
            self.assertFalse(official.supports(query), query)
        with patch.object(web, '_enabled', return_value=False), patch.object(webread, 'fetch', AsyncMock()) as fn:
            self.assertEqual((await web.lookup(QUESTION)).status, 'disabled'); fn.assert_not_awaited()
        with patch.object(webread, 'fetch', AsyncMock()) as fn:
            self.assertEqual((await web.lookup('搜索手机号12345678901')).status, 'query_rejected'); fn.assert_not_awaited()
        for provider in ('deepseek', 'not_registered'):
            with patch.object(chat_search_provider, '_selection', return_value=(provider, False)), \
                 patch.object(chat_search_provider, 'search', AsyncMock(return_value=[])) as search, \
                 patch.object(webread, 'fetch', AsyncMock()) as fn:
                await web.lookup(QUESTION); search.assert_awaited_once(); fn.assert_not_awaited()

    async def test_three_channel_service_only_uses_current_public_query_and_keeps_history(self):
        from core import prompt
        for channel in ('desktop', 'qq_private', 'qq_group'):
            query = web.query_for(QUESTION, channel=channel, group_addressed=channel == 'qq_group')
            model = AsyncMock(return_value='合成回答')
            history = ({'role': 'user', 'content': '只给模型的自有合成历史'},)
            request = ChatRequest(channel, 'owned', 'owned', QUESTION, history=history,
                                  system=prompt.system_prompt(desktop=channel == 'desktop', persona_text='合成角色'), web_query=query)
            async def fetch(url, **kw):
                self.assertNotIn('历史', url); self.assertNotIn('历史', str(kw))
                kw['details']['url'] = url
                return ('Download Python | Python.org', INDEX) if url == BASE else ('Python Release Python 3.15.2 | Python.org', RELEASE)
            with patch.object(webread, 'fetch', AsyncMock(side_effect=fetch)):
                response = await ChatService(model).generate(request)
            self.assertEqual(response.web_evidence.status, 'official_page_read')
            model.assert_awaited_once(); self.assertEqual(model.await_args.args[0], list(history))
            self.assertEqual(model.await_args.args[1], QUESTION)
            self.assertIn('2026-10-25', model.await_args.kwargs['system'])
            self.assertEqual(request.history, history)
        self.assertIsNone(web.query_for(QUESTION, channel='qq_group'))

    async def test_settings_change_between_documents_stops_before_second_read(self):
        for disable in (False, True):
            selection, enabled = [('duckduckgo_html', False)], [True]
            async def fetch(url, **kw):
                kw['details']['url'] = url
                if disable:
                    enabled[0] = False
                else:
                    selection[0] = ('deepseek', True)
                return 'Download Python | Python.org', INDEX
            with patch.object(chat_search_provider, '_selection', side_effect=lambda: selection[0]), \
                 patch.object(web, '_enabled', side_effect=lambda: enabled[0]), \
                 patch.object(webread, 'fetch', AsyncMock(side_effect=fetch)) as fn:
                result = await web.lookup(QUESTION)
            fn.assert_awaited_once(); self.assertEqual(result.failure.code, 'search_settings_changed')
            self.assertFalse(result.sources); self.search.assert_not_awaited()

    async def test_actual_reader_with_fake_html_pairs_pages_without_network(self):
        html_index = ('<title>Download Python | Python.org</title><nav>Python 9.99.0</nav>'
                      '<h2>Python releases by version number:</h2><ol>'
                      '<li><span>Python 3.15.2</span><span>Oct. 25, 2026</span></li>'
                      '<li><span>Python 3.16.0a1</span><span>Oct. 26, 2026</span></li></ol>')
        html_release = ('<title>Python Release Python 3.15.2 | Python.org</title>'
                        '<h1>Python 3.15.2</h1><p><strong>Release Date:</strong> Oct. 25, 2026</p>')
        seen = []
        def respond(req):
            seen.append(str(req.url))
            return httpx.Response(200, text=html_index if str(req.url) == BASE else html_release)
        real_client = httpx.AsyncClient
        with patch.object(webread, 'check_public_url', AsyncMock()) as guard, \
             patch.object(webread.httpx, 'AsyncClient', side_effect=lambda **kw: real_client(transport=httpx.MockTransport(respond), **kw)):
            result = await web.lookup(QUESTION)
        self.assertEqual(result.status, 'official_page_read'); self.assertEqual(seen, [BASE, URL])
        self.assertEqual(guard.await_count, 2); self.assertEqual(result.sources[0].url, URL)

    async def test_original_address_guard_blocks_real_reader_before_get(self):
        for address in ('127.0.0.1', '198.18.0.1'):
            infos = [(None, None, None, None, (address, 443))]
            with patch.object(webread.socket, 'getaddrinfo', return_value=infos), \
                 patch.object(httpx.AsyncClient, 'stream') as stream:
                result = await web.lookup(QUESTION)
            self.assertEqual(result.failure.code, 'document_address_rejected')
            stream.assert_not_called(); self.assertFalse(result.sources)


class ReaderRedirectTests(unittest.IsolatedAsyncioTestCase):
    async def test_zero_redirect_budget_stops_after_one_public_get(self):
        real_client = httpx.AsyncClient
        seen = []
        def respond(req):
            seen.append(str(req.url)); return httpx.Response(302, headers={'location': URL})
        with patch.object(webread, 'check_public_url', AsyncMock()) as guard, \
             patch.object(webread.httpx, 'AsyncClient', side_effect=lambda **kw: real_client(transport=httpx.MockTransport(respond), **kw)):
            with self.assertRaises(ValueError):
                await webread.fetch(BASE, max_redirects=0, allowed_hosts={'www.python.org'})
        self.assertEqual(seen, [BASE]); guard.assert_awaited_once()

    async def test_invalid_redirect_budget_refused_without_request(self):
        with patch.object(webread.httpx, 'AsyncClient') as client:
            for value in (-1, 4, True, 1.5):
                with self.assertRaises(ValueError):
                    await webread.fetch(BASE, max_redirects=value)
            client.assert_not_called()
