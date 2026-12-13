"""Owned source-scope and presentation regressions; no live search or profiles."""
import json
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from core import chat_web as web, chat_web_scope as scope, chatlog, webread
from core.chat_search_provider import SearchUsage
from core.web_lookup_errors import LookupFailure, WebReadRejected, classify
from core.chat_service import ChatResponse
import test_chat_web as wire_fixture
import test_companion_sync as sync_fixture
from test_desktop_relation import A, Request, SCOPE

QUERY = '合成游戏现在正式上线了吗'
GLOBAL = dict(title='合成游戏全球正式发行', url='https://endfield.gryphline.com/en-us/news/owned-global',
              snippet='自有公告：全球发行于2026年1月22日。', published_at='2026-01-20')
STEAM = dict(title='合成游戏现已登陆Steam', url='https://endfield.gryphline.com/en-us/news/owned-steam',
             snippet='自有公告：Steam于2026年10月15日上线。', published_at='2026-10-13')


class ScopeTests(unittest.TestCase):
    def test_global_platform_update_and_unknown_are_not_event_date_proof(self):
        self.assertEqual(scope.relation(QUERY, STEAM['title'], STEAM['snippet']), 'platform_only')
        self.assertEqual(scope.relation(QUERY, GLOBAL['title'], '包含PC Android和Steam介绍'), 'global_release')
        self.assertEqual(scope.relation('合成游戏Steam什么时候上线', STEAM['title']), 'platform_match')
        self.assertEqual(scope.relation('合成游戏PS5什么时候上线', STEAM['title']), 'other_platform')
        self.assertEqual(scope.relation(QUERY, '维护更新公告'), 'other_event')
        self.assertEqual(scope.relation(QUERY, '不明标题', '一篇文章'), 'unconfirmed')
        self.assertEqual(scope.relation('合成游戏多少钱', STEAM['title']), 'unconfirmed')
        self.assertEqual(scope.focus('在Steam上线')['platforms'], ['steam'])
        self.assertEqual(scope.focus('steampunk epicenter bios pcap')['platforms'], [])

    def test_context_separates_index_date_event_scope_and_body_evidence(self):
        source = web.Source(STEAM['title'], STEAM['url'], STEAM['snippet'],
                            published_at=STEAM['published_at'], question_scope='platform_only')
        evidence = web.Evidence('search_only', '2026-11-06T12:00:00Z', (source,), True, query=QUERY)
        payload = json.loads(web.context(evidence).split('\n', 1)[1])
        self.assertEqual(payload['current_question'], QUERY)
        self.assertTrue(payload['sources'][0]['scope_mismatch'])
        self.assertEqual(payload['sources'][0]['index_published_at'], '2026-10-13')
        self.assertEqual(payload['sources'][0]['page_published_at'], '')
        self.assertIn('不自行补时区', web.context(evidence))
        compact = web.cite('已于2026年10月15日正式上线。', evidence, compact=True)
        self.assertNotIn('2026年10月15日', compact)
        self.assertIn('不足以确认', compact)
        self.assertIn('范围不符', web.presentation(evidence)['summary'])
        self.assertIn('未独立核验', web.presentation(evidence)['detail'])

    def test_compact_body_deduplicates_known_host_footer_and_keeps_failure_outside_bubbles(self):
        evidence = web.Evidence('unavailable', '2026-11-06T12:00:00Z', (), True,
            LookupFailure('search', 'duckduckgo_html', 'challenge'), query=QUERY)
        raw = web.cite('现在没查到，暂时不能确认。', evidence)
        compact = web.cite(raw, evidence, compact=True)
        self.assertIn('本轮', compact)
        self.assertIn('未核实', compact)
        self.assertNotIn('本次查证来源', compact)
        self.assertNotIn('challenge', compact)
        self.assertIn('challenge', web.presentation(evidence)['detail'])
        self.assertIn('没有自动重试', web.presentation(evidence)['detail'])
        self.assertEqual(web.cite('普通闲聊', None, compact=True), '普通闲聊')

    def test_host_required_link_uses_only_current_sources_and_optional_link_is_not_forced(self):
        evidence = web.Evidence('official_page_read', 'now',
            (web.Source('自有公告', GLOBAL['url'], body='自有正文', official_page_read=True),), query=QUERY)
        self.assertEqual(web.cite('这是我的回答。', evidence, compact=True), '这是我的回答。')
        result = web.cite('结论。 https://forged.invalid/', evidence, compact=True, links_required=True)
        self.assertNotIn('https://forged.invalid/', result)
        self.assertEqual(result.count(GLOBAL['url']), 1)
        self.assertNotIn('查询于', result)
        self.assertTrue(web.wants_sources('给我日期和链接'))
        self.assertFalse(web.wants_sources('你怎么看这游戏'))

    def test_summary_uncertainty_and_qq_fee_receipt_cannot_disappear(self):
        evidence = web.Evidence('search_only', 'now',
            (web.Source('自有公告', GLOBAL['url']),), search_usage=SearchUsage('deepseek', 1, 200, 'response_unknown', None))
        compact = web.cite('候选信息。', evidence, compact=True, show_usage=True)
        self.assertIn('未核验正文', compact)
        self.assertIn('费用未确认', compact)
        self.assertNotIn('查询于', compact)
        self.assertIn('计费结果未确认', web.presentation(evidence)['detail'])
        mixed = web.Evidence('official_page_read', 'now', (
            web.Source('自有公告', GLOBAL['url'], body='正文', official_page_read=True),
            web.Source('另一份摘要', STEAM['url']),))
        text = web.cite('这是回答。', mixed, compact=True)
        self.assertIn('部分来源仅有搜索摘要', text)
        self.assertNotIn('目前只有搜索摘要', text)

    def test_record_is_literal_bounded_and_does_not_infer_receipt_from_model_prose(self):
        self.assertIsNone(web.read_presentation('模型说已经查证'))
        for value in ('{}', '[]', 'x'*8001, json.dumps(dict(summary='x', detail='x', grant=True)),
                      json.dumps(dict(summary='x', detail='x'*6001))):
            self.assertIsNone(web.read_presentation(value))
        receipt = dict(summary='仅搜索摘要', detail='<script>owned</script> https://owned.invalid')
        self.assertEqual(web.read_presentation(json.dumps(receipt)), receipt)


class ScopeLookupTests(unittest.IsolatedAsyncioTestCase):
    async def test_global_question_prefers_matching_global_over_first_platform_result(self):
        async def fetch(url, **kwargs):
            self.assertEqual(url, GLOBAL['url'])
            kwargs['details'].update(url=url, published_at='2026-01-20T10:00:00')
            return GLOBAL['title'], '自有全球发行正文。'*20
        with patch.object(web, '_enabled', return_value=True), \
             patch('core.chat_search_provider.search', AsyncMock(return_value=[STEAM, GLOBAL])) as search, \
             patch.object(webread, 'fetch', AsyncMock(side_effect=fetch)) as reader:
            result = await web.lookup('终末地现在正式上线了吗')
        self.assertEqual(result.sources[0].url, GLOBAL['url'])
        self.assertEqual(result.sources[0].question_scope, 'global_release')
        payload = json.loads(web.context(result).split('\n', 1)[1])
        self.assertEqual(payload['sources'][0]['index_published_at'], '2026-01-20')
        self.assertEqual(payload['sources'][0]['page_published_at'], '2026-01-20T10:00:00')
        self.assertEqual(result.sources[1].question_scope, 'platform_only')
        search.assert_awaited_once(); reader.assert_awaited_once()

    async def test_only_platform_results_do_not_trigger_useless_read_or_second_search(self):
        with patch.object(web, '_enabled', return_value=True), \
             patch('core.chat_search_provider.search', AsyncMock(return_value=[STEAM])) as search, \
             patch.object(webread, 'fetch', AsyncMock()) as reader:
            result = await web.lookup('终末地现在正式上线了吗')
        self.assertEqual(result.status, 'search_only')
        self.assertEqual(result.sources[0].question_scope, 'platform_only')
        search.assert_awaited_once(); reader.assert_not_awaited()

    async def test_explicit_platform_reads_matching_platform_and_rechecks_loaded_title(self):
        async def fetch(url, **kwargs):
            self.assertEqual(url, STEAM['url'])
            kwargs['details'].update(url=url)
            return '合成游戏PS5发售', '自有正文。'*30
        with patch.object(web, '_enabled', return_value=True), \
             patch('core.chat_search_provider.search', AsyncMock(return_value=[GLOBAL, STEAM])), \
             patch.object(webread, 'fetch', AsyncMock(side_effect=fetch)):
            result = await web.lookup('终末地Steam什么时候上线')
        source = next(s for s in result.sources if s.official_page_read)
        self.assertEqual(source.question_scope, 'other_platform')

    async def test_non_public_dns_gets_typed_diagnostic_without_bypassing_original_guard(self):
        for address in ('198.18.0.1', '127.0.0.1', 'fd00::1'):
            with patch.object(webread.socket, 'getaddrinfo', return_value=[(None, None, None, None, (address, 443))]):
                with self.assertRaises(WebReadRejected) as caught:
                    await webread.check_public_url(GLOBAL['url'])
            failure = classify(caught.exception, stage='document', provider='direct_official_html')
            self.assertEqual(failure.code, 'document_address_rejected')
            self.assertNotIn(address, repr(failure))


class ScopeWireTests(wire_fixture.WebWireTests):
    async def test_desktop_compact_reply_separate_diagnostics_and_history_survive_recovery(self):
        evidence = web.Evidence('unavailable', '2026-11-06T12:00:00Z', (), True,
            LookupFailure('search', 'duckduckgo_html', 'challenge'), query=QUERY)
        raw = web.cite('现在没查到，暂时不能确认。', evidence)
        with patch.object(self.app._CHAT_SERVICE, 'generate', AsyncMock(return_value=ChatResponse(
                raw, 'desktop', SCOPE, web_evidence=evidence))):
            result = await self.app._send_chat(Request(dict(persona_id=A, mode='hybrid',
                text=QUERY, request_id='source-display-recovery')))
        self.assertTrue(result['ok'])
        self.assertIn('本轮', result['text'])
        self.assertIn('未核实', result['text'])
        self.assertNotIn('reply_parts', result)
        self.assertIn('challenge', result['web_lookup']['detail'])
        self.assertNotIn('本次查证来源', result['text'])
        row = next(row for row in self.app._history_messages(SCOPE) if row['role']=='assistant')
        self.assertEqual(row['web_lookup'], result['web_lookup'])
        self.assertEqual(row['content'], result['text'])
        chatlog.flush()
        chatlog._cache = None
        row = next(row for row in self.app._history_messages(SCOPE) if row['role']=='assistant')
        self.assertEqual(row['web_lookup'], result['web_lookup'])

    async def test_qq_private_and_group_receive_compact_links_not_technical_footer(self):
        evidence = web.Evidence('search_only', 'now', (web.Source('自有公告', GLOBAL['url']),), True, query=QUERY)
        from core import personas
        for group in (False, True):
            self.text = '终末地上线了吗，请给链接'
            ctx = sync_fixture.ChannelWireTests.context(self, group)
            ctx.send = AsyncMock(return_value=SimpleNamespace(delivered_text='合成回答', complete=True))
            personas.bind(ctx.key, A, drop_history=False)
            with patch.object(self.qq._CHAT_SERVICE, 'generate', AsyncMock(return_value=ChatResponse(
                    '合成回答', 'qq_group' if group else 'qq_private', ctx.hist_key, web_evidence=evidence))), \
                 patch.object(self.qq.relation, 'footer', return_value=''):
                await self.qq._handle_chat_turn(ctx)
            actual = ctx.send.await_args.args[0]
            self.assertIn(GLOBAL['url'], actual)
            self.assertIn('未核验正文', actual)
            self.assertNotIn('查询于', actual)
            self.assertNotIn('本次查证来源', actual)


if __name__ == '__main__':
    unittest.main()
