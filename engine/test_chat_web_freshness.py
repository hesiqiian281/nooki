"""Synthetic stale-source repros; no real profile, search, QQ or model calls."""
import copy
import json
import time
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from core import chat_web as web, chatlog, personas
from core.chat_service import ChatRequest, ChatService
from core.web_lookup_errors import LookupFailure
import test_chat_web as fixtures
import test_companion_sync as sync
from test_desktop_relation import A, Request, SCOPE

QUESTION = fixtures.QUESTION
OLD_URL = 'https://endfield.gryphline.com/zh-tw/news/owned-old'
OLD = ('鹰角的官方公告写着已登陆Steam，公告发布于2026-10-13。\n\n'
       f'链接：{OLD_URL}\n\n我只读到公告摘要，正文没核对到；暂未查到可靠来源，没有核实该事实。')
GLOBAL = web.Source('自有全球发行公告', 'https://endfield.gryphline.com/en-us/news/owned-new',
                    snippet='自有全球发行摘要', question_scope='global_release')


def failed(status='unavailable'):
    return web.Evidence(status, '2026-11-06T18:00:00Z', (), True,
                        LookupFailure('search', 'duckduckgo_html', 'challenge'), query=QUESTION)


class FreshnessTests(unittest.TestCase):
    def test_no_current_sources_cannot_publish_old_claim_even_with_a_disclaimer(self):
        for raw in (OLD, '我刚读取官网确认了日期。', '之前那次摘要说2026-10-13，这次又确认了。', ''):
            with self.subTest(raw=raw):
                result = web.cite(raw, failed(), compact=True, links_required=True)
                self.assertTrue(result.strip())
                for unsupported in ('2026-10-13', 'Steam', '官方公告写着', '读取官网', OLD_URL, '链接未获'):
                    self.assertNotIn(unsupported, result)
                self.assertIn('本轮', result)
                self.assertIn('未核实', result)
                self.assertEqual(result.count('未核实'), 1)

    def test_failure_statuses_and_fee_keep_host_truth_without_model_body(self):
        from core.chat_search_provider import SearchUsage
        from dataclasses import replace
        for status in ('unavailable', 'disabled', 'query_rejected', 'no_results'):
            evidence = replace(failed(status), search_usage=SearchUsage('deepseek', 1, 200, 'response_unknown', None))
            result = web.cite(OLD, evidence, compact=True, show_usage=True)
            self.assertNotIn(OLD_URL, result)
            self.assertNotIn('2026-10-13', result)
            self.assertIn('费用未确认', result)
            self.assertIn('非账单', result)
            self.assertIn('challenge', web.presentation(evidence)['detail'])

    def test_current_evidence_authority_is_explicit_not_inferred_from_history(self):
        for evidence, kind in ((failed(), 'none'),
                               (web.Evidence('search_only', 'now', (GLOBAL,), query=QUESTION), 'search_snippets'),
                               (web.Evidence('official_page_read', 'now',
                                 (web.Source(GLOBAL.title, GLOBAL.url, body='自有正文', official_page_read=True),), query=QUESTION), 'page_excerpt')):
            context = web.context(evidence)
            payload = json.loads(context.split('\n', 1)[1])
            self.assertEqual(payload['current_material'], kind)
            self.assertFalse(payload['history_is_current_lookup'])
            self.assertIn('旧回复', context)
            self.assertIn('本轮', context)

    def test_current_success_and_snippets_still_work_and_plain_history_is_unchanged(self):
        snippet = web.Evidence('search_only', 'now', (GLOBAL,), query=QUESTION)
        result = web.cite('本轮取得自有全球公告摘要。', snippet, compact=True, links_required=True)
        self.assertIn('本轮取得', result)
        self.assertIn('未核验正文', result)
        self.assertIn(GLOBAL.url, result)
        page = web.Evidence('official_page_read', 'now',
            (web.Source(GLOBAL.title, GLOBAL.url, body='自有正文', official_page_read=True),), query=QUESTION)
        self.assertEqual(web.cite('自有正文支持的结论。', page, compact=True), '自有正文支持的结论。')
        self.assertEqual(web.cite('之前那次只是摘要。', None, compact=True), '之前那次只是摘要。')


class FreshnessServiceTests(unittest.IsolatedAsyncioTestCase):
    async def test_final_model_request_preserves_old_history_but_search_only_receives_current_query(self):
        self.freshness_review = []
        for channel in ('desktop', 'qq_private', 'qq_group'):
            for evidence in (failed(), web.Evidence('search_only', 'now', (GLOBAL,), query=QUESTION),
                             web.Evidence('official_page_read', 'now',
                                 (web.Source(GLOBAL.title, GLOBAL.url, body='自有正文', official_page_read=True),), query=QUESTION)):
                request = ChatRequest(channel, 'owned', 'local-user', QUESTION,
                    history=({'role': 'assistant', 'content': OLD},), system='自有人设与合成记忆，不得送搜索', web_query=QUESTION)
                before = copy.deepcopy(request)
                model = AsyncMock(return_value=OLD)
                with patch.object(web, 'lookup', AsyncMock(return_value=evidence)) as lookup:
                    generated = await ChatService(model).generate(request)
                lookup.assert_awaited_once_with(QUESTION, deadline=None)
                model.assert_awaited_once()
                self.assertEqual(model.await_args.args[0], list(request.history))
                self.assertEqual(model.await_args.args[1], QUESTION)
                self.assertIn('history_is_current_lookup', model.await_args.kwargs['system'])
                self.assertEqual(request, before)
                self.assertIs(generated.web_evidence, evidence)
                self.freshness_review.append(dict(channel=channel, status=evidence.status,
                    history_retained=True, current_query_only=True, system=model.await_args.kwargs['system']))


class FreshnessWireTests(fixtures.WebWireTests):
    async def test_failed_search_discards_stale_model_claim_in_actual_desktop_private_and_group(self):
        self.freshness_review = []
        for channel in ('desktop', 'qq_private', 'qq_group'):
            key = SCOPE if channel == 'desktop' else 'private:12345' if channel == 'qq_private' else 'group:77777'
            chatlog._cache = {key: {'messages': [dict(role='assistant', content=OLD, ts=time.time()-120, meta={'persona_id': A})]}}
            model = AsyncMock(return_value=OLD)
            service = ChatService(model)
            with patch.object(web, 'lookup', AsyncMock(return_value=failed())) as lookup:
                if channel == 'desktop':
                    with patch.object(self.app, '_CHAT_SERVICE', service):
                        result = await self.app._send_chat(Request(dict(persona_id=A, mode='hybrid', text=QUESTION, request_id='freshness-desktop')))
                    self.assertTrue(result['ok'])
                    body = result['text']
                    self.assertNotIn('reply_parts', result)
                    self.assertIn('challenge', result['web_lookup']['detail'])
                    saved = next(r for r in self.app._history_messages(SCOPE) if r['role'] == 'assistant' and r['message_id'] == result['message_id'])
                    self.assertEqual(saved['content'], body)
                    self.assertEqual(saved['web_lookup'], result['web_lookup'])
                else:
                    self.text = QUESTION
                    ctx = sync.ChannelWireTests.context(self, channel == 'qq_group')
                    ctx.send = AsyncMock(return_value=SimpleNamespace(delivered_text='自有失败状态', complete=True))
                    personas.bind(ctx.key, A, drop_history=False)
                    with patch.object(self.qq, '_CHAT_SERVICE', service), patch.object(self.qq.relation, 'footer', return_value=''):
                        await self.qq._handle_chat_turn(ctx)
                    ctx.send.assert_awaited_once()
                    body = ctx.send.await_args.args[0]
                lookup.assert_awaited_once();model.assert_awaited_once()
                for stale in ('2026-10-13', '官方公告写着', '我只读到', OLD_URL, '链接未获'):
                    self.assertNotIn(stale, body)
                self.assertIn('本轮', body)
                self.assertIn('未核实', body)
                self.freshness_review.append(dict(channel=channel, body=body,
                    model_raw=OLD, request=copy.deepcopy(model.await_args.kwargs)))


if __name__ == '__main__':
    unittest.main()
