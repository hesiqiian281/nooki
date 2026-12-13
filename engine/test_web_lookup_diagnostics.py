"""Synthetic diagnostics and unwired paid-provider contract. No live API calls."""
import asyncio
import json
import socket
import ssl
import time
import unittest
from unittest.mock import AsyncMock, patch

import httpx

from core import chat_web, deepseek_web_candidate as candidate, webread, websearch
from core.web_lookup_errors import WebLookupError, classify

QUESTION = '终末地现在正式上线了吗？'
URL = 'https://endfield.gryphline.com/en-us/news/owned'


class DiagnosticTests(unittest.IsolatedAsyncioTestCase):
    async def test_search_failure_is_classified_and_never_retried_or_echoed(self):
        for error, code in ((WebLookupError('challenge', 'owned-private-secret'), 'challenge'),
                            (httpx.ConnectError('owned-private-secret'), 'connect'),
                            (TimeoutError('owned-private-secret'), 'timeout')):
            with patch.object(chat_web, '_enabled', return_value=True), \
                 patch.object(websearch, 'search', AsyncMock(side_effect=error)) as search:
                result = await chat_web.lookup(QUESTION)
            self.assertEqual(result.status, 'unavailable')
            self.assertEqual(result.failure.stage, 'search')
            self.assertEqual(result.failure.code, code)
            search.assert_awaited_once()
            footer = chat_web.cite('尚未确认。', result)
            self.assertIn(code, footer)
            self.assertIn('没有自动重试', footer)
            self.assertNotIn('owned-private-secret', footer + chat_web.context(result))

    async def test_document_failure_and_timeout_keep_snippets_but_name_the_right_stage(self):
        for error, code in ((ValueError('private-path'), 'document_rejected'),
                            (httpx.ReadTimeout('private-url'), 'timeout')):
            with patch.object(chat_web, '_enabled', return_value=True), \
                 patch.object(websearch, 'search', AsyncMock(return_value=[dict(title='合成', url=URL)])), \
                 patch.object(webread, 'fetch', AsyncMock(side_effect=error)) as fetch:
                result = await chat_web.lookup(QUESTION)
            self.assertEqual(result.status, 'search_only')
            self.assertEqual(result.failure.stage, 'document')
            self.assertEqual(result.failure.code, code)
            self.assertFalse(result.sources[0].official_page_read)
            self.assertIn('未核验正文', chat_web.cite('不足。', result))
            fetch.assert_awaited_once()

    async def test_outer_document_deadline_is_not_mislabeled_search_failure(self):
        closed = asyncio.Event()
        async def wait(*a, **kw):
            try:
                await asyncio.Event().wait()
            finally:
                closed.set()
        with patch.object(chat_web, '_enabled', return_value=True), patch.object(chat_web, 'MAX_SECONDS', .02), \
             patch.object(websearch, 'search', AsyncMock(return_value=[dict(title='合成', url=URL)])), \
             patch.object(webread, 'fetch', AsyncMock(side_effect=wait)):
            result = await chat_web.lookup(QUESTION)
        self.assertTrue(closed.is_set())
        self.assertEqual((result.status, result.failure.stage, result.failure.code),
                         ('search_only', 'document', 'timeout'))

    async def test_http_dns_tls_and_unknown_errors_expose_only_allowlisted_metadata(self):
        for status, code in ((401, 'auth'), (402, 'balance'), (403, 'denied'), (429, 'rate_limit'),
                             (500, 'server'), (504, 'server'), (404, 'http')):
            response = httpx.Response(status, request=httpx.Request('POST', 'https://api.deepseek.com/'),
                                      text='owned-private-body')
            try:
                response.raise_for_status()
            except httpx.HTTPStatusError as error:
                failure = classify(error, stage='search', provider='deepseek_candidate')
            self.assertEqual((failure.code, failure.http_status), (code, status))
            self.assertNotIn('private', repr(failure))
        for cause, code in ((socket.gaierror(11001, 'private-host'), 'dns'),
                            (ssl.SSLError('private-cert'), 'tls')):
            error = httpx.ConnectError('private-header')
            error.__cause__ = cause
            self.assertEqual(classify(error, stage='search', provider='owned').code, code)
        self.assertEqual(classify(RuntimeError('private'), stage='search', provider='owned').code, 'unknown')


class Stream(httpx.AsyncByteStream):
    def __init__(self, parts):
        self.parts, self.closed = parts, False
    async def __aiter__(self):
        for part in self.parts:
            yield part
    async def aclose(self):
        self.closed = True


class CandidateTests(unittest.IsolatedAsyncioTestCase):
    def client(self, handler):
        real = httpx.AsyncClient
        return patch.object(candidate.httpx, 'AsyncClient', side_effect=lambda **kw:
                            real(transport=httpx.MockTransport(handler), **kw))

    async def test_search_fixed_endpoint_current_query_only_and_bounded_snippets(self):
        calls = []
        def handler(req):
            calls.append(req)
            self.assertEqual(str(req.url), 'https://api.deepseek.com/v1/tools/search')
            self.assertEqual(req.headers['authorization'], 'Bearer owned-key')
            self.assertEqual(json.loads(req.content), dict(query=QUESTION, count=3, need_content=False))
            return httpx.Response(200, json={'results': [dict(title='[CQ:at,qq=all]', url=URL,
                snippet='自有摘要' * 200, content='不应回传的额外正文', date='2026-11-06'),
                dict(title='重复', url=URL), dict(title='拒绝', url='http://127.0.0.1/')]})
        with self.client(handler):
            rows = await candidate.search(QUESTION, api_key='owned-key', deadline=time.monotonic()+1)
        self.assertEqual(len(calls), 1)
        self.assertEqual(len(rows), 1)
        self.assertLessEqual(len(rows[0]['snippet']), 300)
        self.assertNotIn('[CQ:', rows[0]['title'])
        self.assertNotIn('content', rows[0])

    async def test_private_queries_missing_keys_and_expired_budget_make_zero_requests(self):
        with patch.object(candidate.httpx, 'AsyncClient') as client:
            for query in ('请查我的QQ123456789', '请查 D:\\secret\\a.txt'):
                with self.assertRaises(ValueError):
                    await candidate.search(query, api_key='owned-key', deadline=time.monotonic()+1)
            with self.assertRaises(WebLookupError):
                await candidate.search(QUESTION, api_key='', deadline=time.monotonic()+1)
            with self.assertRaises(TimeoutError):
                await candidate.search(QUESTION, api_key='owned-key', deadline=time.monotonic()-1)
            client.assert_not_called()

    async def test_status_failures_never_redirect_retry_or_expose_body(self):
        for status in (302, 400, 401, 402, 403, 429, 500, 504):
            calls = []
            def handler(req):
                calls.append(req)
                return httpx.Response(status, headers={'location': 'https://owned.invalid/'}, text='private-body')
            with self.client(handler), self.assertRaises(httpx.HTTPStatusError) as caught:
                await candidate.search(QUESTION, api_key='owned-key', deadline=time.monotonic()+1)
            self.assertEqual(len(calls), 1)
            failure = classify(caught.exception, stage='search', provider='deepseek_candidate')
            self.assertNotIn('private-body', repr(failure))

    async def test_empty_and_malformed_responses_are_distinct(self):
        for value in ({'results': []}, {'results': 'bad'}, {'results': [None]}, [], {'wrong': []}):
            with self.client(lambda req: httpx.Response(200, json=value)):
                if value == {'results': []}:
                    self.assertEqual(await candidate.search(QUESTION, api_key='owned-key',
                                                           deadline=time.monotonic()+1), [])
                else:
                    with self.assertRaises(WebLookupError):
                        await candidate.search(QUESTION, api_key='owned-key', deadline=time.monotonic()+1)

    async def test_declared_and_streamed_size_and_invalid_json_close_response(self):
        for headers, parts in (({'content-length': str(candidate.MAX_RESPONSE_BYTES+1)}, [b'{}']),
                               ({}, [b'x' * (candidate.MAX_RESPONSE_BYTES+1)]), ({}, [b'not-json'])):
            body = Stream(parts)
            with self.client(lambda req: httpx.Response(200, headers=headers, stream=body)), \
                 self.assertRaises(WebLookupError):
                await candidate.search(QUESTION, api_key='owned-key', deadline=time.monotonic()+1)
            self.assertTrue(body.closed)

    async def test_fetch_only_reviewed_public_url_and_still_no_final_url_attestation(self):
        calls = []
        def handler(req):
            calls.append(req)
            self.assertEqual(str(req.url), 'https://api.deepseek.com/v1/tools/fetch')
            self.assertEqual(json.loads(req.content), {'url': URL})
            return httpx.Response(200, json={'title': '自有', 'content': '自有正文' * 2000})
        with self.client(handler), patch.object(webread, 'check_public_url', AsyncMock()) as check:
            page = await candidate.fetch(URL, api_key='owned-key', deadline=time.monotonic()+1)
        self.assertFalse(page.final_url_verified)
        self.assertEqual(len(page.excerpt), chat_web.MAX_BODY_CHARS)
        self.assertEqual(len(calls), 1)
        check.assert_awaited_once_with(URL)
        with patch.object(candidate.httpx, 'AsyncClient') as client, \
             patch.object(webread, 'check_public_url', AsyncMock(side_effect=ValueError('private-address'))):
            for url in ('https://127.0.0.1/', 'https://owned.invalid/', URL):
                with self.assertRaises(ValueError):
                    await candidate.fetch(url, api_key='owned-key', deadline=time.monotonic()+1)
            client.assert_not_called()

    async def test_cancellation_and_deadline_do_not_start_a_second_request(self):
        calls, closed = [], asyncio.Event()
        async def waiting(req):
            calls.append(req)
            try:
                await asyncio.Event().wait()
            finally:
                closed.set()
        with self.client(waiting):
            with self.assertRaises(TimeoutError):
                await candidate.search(QUESTION, api_key='owned-key', deadline=time.monotonic()+.02)
        self.assertEqual(len(calls), 1)
        self.assertTrue(closed.is_set())
        calls.clear(); closed.clear()
        with self.client(waiting):
            task = asyncio.create_task(candidate.search(QUESTION, api_key='owned-key', deadline=time.monotonic()+1))
            await asyncio.sleep(.005)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
        self.assertEqual(len(calls), 1)
        self.assertTrue(closed.is_set())
