"""Owned HTML and fake HTTP only; no challenge solving or provider availability claim."""
import unittest
from unittest.mock import patch

import httpx

from core import websearch
from core.web_lookup_errors import WebLookupError


class SearchHtmlTests(unittest.IsolatedAsyncioTestCase):
    async def search_html(self, body, status=200, limit=5):
        self.requests = []
        original = httpx.AsyncClient

        def reply(request):
            self.requests.append(request)
            return httpx.Response(status, text=body, headers={'content-type': 'text/html; charset=utf-8'})

        transport = httpx.MockTransport(reply)
        with patch.object(websearch.httpx, 'AsyncClient', side_effect=lambda **kw: original(transport=transport, **kw)):
            return await websearch.search('自有公开查询', limit=limit)

    async def test_href_order_quotes_classes_and_markup_keep_title_link_together(self):
        rows = await self.search_html('''<a href="https://owned.invalid/first" class="extra result__a">第一<b>标题</b></a>
            <a class="result__snippet" href="#">第一摘要</a>
            <a href='https://owned.invalid/second' class='result__a'>第二标题</a>
            <div class='result__snippet'>第二 <b>摘要</b></div>''')
        self.assertEqual(rows, [dict(title='第一标题', url='https://owned.invalid/first', snippet='第一摘要'),
                                dict(title='第二标题', url='https://owned.invalid/second', snippet='第二 摘要')])
        self.assertEqual(len(self.requests), 1)

    async def test_missing_or_bad_href_never_shifts_another_result_url_or_snippet(self):
        rows = await self.search_html('''<a class="result__a">不能发布的标题</a>
            <a class="result__snippet">不能发布的摘要</a>
            <a class="result__a" href="https://owned.invalid/valid">有效标题</a>
            <a class="result__snippet">有效摘要</a>
            <a class="result__a" href="javascript:void(0)">无效链接</a>''')
        self.assertEqual(rows, [dict(title='有效标题', url='https://owned.invalid/valid', snippet='有效摘要')])

    async def test_legitimate_captcha_challenge_topics_are_not_a_block_page(self):
        rows = await self.search_html('''<a class="result__a" href="https://owned.invalid/captcha">CAPTCHA challenge 研究</a>
            <a class="result__snippet">解释 unusual traffic 与 challenge 的区别。</a>''')
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['title'], 'CAPTCHA challenge 研究')

    async def test_actual_challenge_forms_block_even_with_a_result_looking_anchor(self):
        for status in (200, 202):
            for form in ('<form id="challenge-form" action="/anomaly.js"></form>',
                         '<form action="/anomaly.js"><input name="image-check_owned"></form>'):
                with self.subTest(status=status, form=form):
                    with self.assertRaises(WebLookupError) as raised:
                        await self.search_html(form + '<a class="result__a" href="https://owned.invalid/">诱饵</a>', status)
                    self.assertEqual(raised.exception.code, 'challenge')
                    self.assertEqual(len(self.requests), 1)

    async def test_plain_challenge_fallback_and_real_empty_results_are_distinct(self):
        with self.assertRaises(WebLookupError) as raised:
            await self.search_html('captcha challenge', 202)
        self.assertEqual(raised.exception.code, 'challenge')
        self.assertEqual(await self.search_html('<div class="no-results">No results found.</div>'), [])

    async def test_redirect_url_and_field_limits_remain_bounded(self):
        rows = await self.search_html('''<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fowned.invalid%2Fa%3Fx%3D1%26y%3D2">'''
            + '题' * 180 + '</a><a class="result__snippet">' + '摘' * 330 + '</a>'
            + '<a class="result__a" href="https://owned.invalid/b">第二条</a>', limit=1)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['url'], 'https://owned.invalid/a?x=1&y=2')
        self.assertEqual(len(rows[0]['title']), 160)
        self.assertEqual(len(rows[0]['snippet']), 300)


if __name__ == '__main__':
    unittest.main()
