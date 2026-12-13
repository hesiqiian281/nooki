"""R32 owned synthetic regressions; no real profile, image library or model."""
import json
import sqlite3
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from test_r29_legacy_gallery import GalleryChecks
from test_r30_daily_integration import ActualDailyChecks


class GalleryRepairs(GalleryChecks):
    def test_r32_bounded_original_manager_resolver_does_not_scan_other_home_directories(self):
        from core import memes
        home = self.root/'owned-home'
        original = home/'.dsh/meme-packs/owned-pack/memes'
        original.mkdir(parents=True)
        unrelated = home/'private-unrelated'; unrelated.mkdir()
        config = SimpleNamespace(MEME_DIRS_RAW='', STICKER_DIR=self.library, BUILTIN_STICKER_DIR=self.library)
        with patch.object(memes, 'config', config), patch.object(Path, 'home', return_value=home):
            roots = memes._roots(bounded=True)
        self.assertIn(original, roots)
        self.assertNotIn(unrelated, roots)

    def test_r32_old_managed_grant_must_not_hide_configured_original_packs(self):
        from core.r29_legacy_gallery import LegacyGallery
        self.image()
        managed = self.root / 'empty-managed'
        managed.mkdir()
        gallery = LegacyGallery(self.root / 'repair-state', index_provider=self.gallery.index_provider,
                                configured_roots=(managed, self.library))
        gallery.authorize(self.a, managed, source='managed')
        before = gallery.path.read_bytes()
        self.assertEqual(gallery.catalog(self.a)['total'], 1)
        self.assertEqual(gallery.path.read_bytes(), before)
        self.assertEqual(gallery.state(self.a)['source'], 'managed')

    def test_r32_native_selection_remains_explicit_and_original_receipt_unchanged(self):
        from core.r29_legacy_gallery import LegacyGallery
        self.image()
        managed = self.root / 'managed'; managed.mkdir()
        gallery = LegacyGallery(self.root/'native-state', index_provider=self.gallery.index_provider,
                                configured_roots=(managed, self.library))
        gallery.authorize(self.a, managed, source='native')
        before = gallery.path.read_bytes()
        self.assertEqual(gallery.catalog(self.a)['total'], 0)
        self.assertEqual(gallery.state(self.a)['source'], 'native')
        self.assertEqual(gallery.path.read_bytes(), before)

    def test_r32_search_uses_original_caption_index_readonly_not_new_database(self):
        from core.r29_legacy_gallery import LegacyGallery
        image = self.image()
        pack = self.root / 'meme-packs' / 'owned-pack'
        library = pack / 'memes'; (library / 'Happy').mkdir(parents=True)
        (library/'Happy'/'one.png').write_bytes(image.read_bytes())
        database = pack/'index.db'
        with closing(sqlite3.connect(database)) as connection:
            connection.execute('CREATE TABLE memes(tag TEXT,file_name TEXT,caption TEXT,keywords TEXT)')
            connection.execute('INSERT INTO memes VALUES(?,?,?,?)', ('Happy','one.png','合成翻白眼','合成吐槽'))
            connection.commit()
        before = database.read_bytes()
        gallery = LegacyGallery(self.root/'search-state', index_provider=self.gallery.index_provider, configured_roots=(library,))
        self.assertEqual(gallery.catalog(self.a, query='合成吐槽')['total'], 1)
        self.assertEqual(gallery.catalog(self.a, query='不匹配')['total'], 0)
        self.assertEqual(gallery.catalog(self.a, tag='Happy')['total'], 1)
        self.assertEqual(gallery.catalog(self.a, tag='Other')['total'], 0)
        self.assertEqual(database.read_bytes(), before)
        self.assertFalse(gallery.path.exists())


class ChatRepairs(ActualDailyChecks):
    async def test_r32_literal_unsuffixed_duration_reaches_existing_approval_contract(self):
        from core import r26_capability_host
        host = self.host()
        marker = '<whale_action>{"tool":"reminder.create","args":{"when":"两分钟","text":"去喝水"}}</whale_action>'
        result = await self.send('两分钟提醒我去喝水', raw=self.reply(marker))
        self.assertEqual(result['capability']['status'], 'pending', result)
        self.assertEqual(host.inbox.list_reminders(r26_capability_host.principal(self.identity)), [])
        receipt = await host.decision(self.identity, result['capability']['proposalId'], 'approve')
        self.assertEqual(receipt['capability']['status'], 'completed', receipt)
        self.assertEqual(len(host.inbox.list_reminders(r26_capability_host.principal(self.identity))), 1)
        self.generated.assert_awaited_once()

    async def test_r32_actual_handler_to_fake_http_uses_one_json_request_and_real_pending_receipt(self):
        import httpx
        from core import llm, config, media_usage
        from core.chat_service import ChatService
        from test_desktop_relation import Request, A
        from unittest.mock import AsyncMock, MagicMock
        host = self.host()
        client = MagicMock()
        client.__aenter__ = AsyncMock(return_value=client)
        client.__aexit__ = AsyncMock(return_value=False)
        marker = '<whale_action>{"tool":"reminder.create","args":{"when":"两分钟后","text":"去喝水"}}</whale_action>'
        client.post = AsyncMock(return_value=httpx.Response(200, json={'choices':[{'finish_reason':'stop','message':{'content':self.reply(marker)}}]},
            request=httpx.Request('POST','https://fixture.invalid/chat/completions')))
        with (patch.object(self.app, '_CHAT_SERVICE', ChatService()),
              patch.multiple(config, API_KEY='owned-fixture-only', PROVIDER='deepseek', BASE_URL='https://fixture.invalid', MODEL='owned-model'),
              patch.object(llm.httpx, 'AsyncClient', return_value=client), patch.object(llm, '_SEMAPHORE', None),
              patch.object(llm.usage, 'over_budget', return_value=False), patch.object(media_usage, 'note_llm_usage')):
            result = await self.app._send_chat(Request({'persona_id':A,'request_id':'owned-real-chain','text':'两分钟提醒我去喝水'}))
        self.assertEqual(result['capability']['status'], 'pending', result)
        client.post.assert_awaited_once()
        payload = client.post.call_args.kwargs['json']
        self.assertEqual(payload['response_format'], {'type':'json_object'})
        self.assertEqual(payload['thinking'], {'type':'disabled'})
        self.assertIn('能力标记与当前JSON的组合', payload['messages'][0]['content'])
        from core import r26_capability_host
        self.assertEqual(host.inbox.list_reminders(r26_capability_host.principal(self.identity)), [])

    async def test_r32_reminder_bad_json_reports_unregistered_and_never_creates_or_retries(self):
        from core import r26_capability_host
        host = self.host()
        result = await self.send('两分钟提醒我去喝水', raw='合成无效JSON<whale_action>{')
        self.assertIn('未登记提醒', result['text'])
        self.assertEqual(host.inbox.list_reminders(r26_capability_host.principal(self.identity)), [])
        self.generated.assert_awaited_once()

    async def test_r32_exact_two_minute_request_valid_wire_needs_approval_and_one_receipt(self):
        from core import r26_capability_host, natural_capability_router
        host = self.host()
        marker = '<whale_action>{"tool":"reminder.create","args":{"when":"两分钟后","text":"去喝水"}}</whale_action>'
        result = await self.send('两分钟提醒我去喝水', raw=self.reply(marker))
        self.assertEqual(result['capability']['status'], 'pending', result)
        self.assertEqual(host.inbox.list_reminders(r26_capability_host.principal(self.identity)), [])
        request = self.generated.call_args.args[0]
        self.assertIn(natural_capability_router.memory_marker_wire(), request.system)
        example = json.loads(natural_capability_router.memory_marker_wire().split('\n')[-1])
        self.assertEqual(set(example), {'version','reply','memory'})
        self.assertIn('<whale_action>', example['reply'])
        ticket = result['capability']['proposalId']
        receipt = await host.decision(self.identity, ticket, 'approve')
        self.assertEqual(receipt['capability']['status'], 'completed')
        self.assertEqual(len(host.inbox.list_reminders(r26_capability_host.principal(self.identity))), 1)
        self.assertFalse((await host.decision(self.identity, ticket, 'approve'))['ok'])
        self.assertEqual(len(host.inbox.list_reminders(r26_capability_host.principal(self.identity))), 1)
        self.generated.assert_awaited_once()

    async def test_r32_truncated_completion_is_distinct_from_json_failure_and_never_executes(self):
        from core import r26_capability_host
        from core.natural_memory_transport import CompletionDiagnostic
        from core.chat_service import ChatResponse
        from test_desktop_relation import Request, A
        from unittest.mock import AsyncMock
        host = self.host()
        with patch.object(self.app._CHAT_SERVICE, 'generate', AsyncMock(return_value=ChatResponse(
                self.reply('合成正文'), 'desktop', self.identity.scope,
                completion=CompletionDiagnostic('length', 'nonempty', False)))) as generated:
            result = await self.app._send_chat(Request({'persona_id': A, 'request_id':'owned-truncated', 'text':'两分钟提醒我去喝水'}))
        self.assertIn('长度', result['text'])
        self.assertIn('未登记提醒', result['text'])
        self.assertEqual(host.inbox.list_reminders(r26_capability_host.principal(self.identity)), [])
        generated.assert_awaited_once()

    async def test_r32_mixed_parts_roundtrip_through_actual_handler_and_reload(self):
        import base64
        import io
        from PIL import Image
        from core.chat_service import ChatResponse
        from core import chatlog
        from test_desktop_relation import Request, A
        from unittest.mock import AsyncMock
        data = io.BytesIO()
        Image.new('RGB', (2, 2), (10, 20, 30)).save(data, 'PNG')
        parts = [{'text': '', 'images': [0], 'files': []}, {'text': '第一句', 'images': [], 'files': []},
                 {'text': '第二句', 'images': [], 'files': []}]
        body = {'persona_id': A, 'request_id': 'owned-r32-mixed', 'text': '第一句\n\n第二句',
                'user_parts': parts, 'attachments': [{'data_url': 'data:image/png;base64,' + base64.b64encode(data.getvalue()).decode()}]}
        with patch.object(self.app._CHAT_SERVICE, 'generate', AsyncMock(return_value=ChatResponse('合成回复', 'desktop', self.identity.scope))) as generated:
            result = await self.app._send_chat(Request(body))
        self.assertIs(type(result), dict, result)
        self.assertTrue(result['ok'], result)
        generated.assert_awaited_once()
        chatlog.flush()
        chatlog.reload()
        shown = next(row for row in self.app._history_messages(self.identity.scope) if row['role'] == 'user')
        self.assertEqual(shown['user_parts'], parts)
        self.assertEqual(shown['content'], body['text'])

    async def test_r32_burst_with_attachment_and_quote_accepted(self):
        import base64
        import io
        from PIL import Image
        from core.chat_service import ChatResponse
        from core import chatlog
        from test_desktop_relation import Request, A
        from unittest.mock import AsyncMock
        data = io.BytesIO()
        Image.new('RGB', (2, 2), (10, 20, 30)).save(data, 'PNG')
        img_url = 'data:image/png;base64,' + base64.b64encode(data.getvalue()).decode()
        chatlog.append(self.identity.scope, 'assistant', '之前那句话', meta={'desktop_message_id': 'q_prev_1'})
        parts = [
            {'text': '帮我调查一个东西', 'images': [], 'files': []},
            {'text': '顺便看看这张图', 'images': [0], 'files': []},
        ]
        body = {
            'persona_id': A,
            'request_id': 'burst-quote-img-1',
            'text': '帮我调查一个东西\n\n顺便看看这张图',
            'user_parts': parts,
            'quote_id': 'q_prev_1',
            'attachments': [{'data_url': img_url}],
        }
        with patch.object(self.app._CHAT_SERVICE, 'generate', AsyncMock(return_value=ChatResponse('收到啦', 'desktop', self.identity.scope))):
            result = await self.app._send_chat(Request(body))
        self.assertIs(type(result), dict, result)
        self.assertTrue(result['ok'], result)


class PartsWireChecks(unittest.TestCase):
    def test_r32_bare_relative_time_requires_the_exact_current_direct_request(self):
        from core.desktop_daily_delivery import preview_reminder
        now = 1700000000
        due = preview_reminder('两分钟', now=now, source='两分钟提醒我去喝水')['due_at']
        self.assertGreaterEqual(due, now+120)
        self.assertLess(due, now+180)
        for source in (None, '', '他说两分钟提醒我去喝水', '“两分钟提醒我去喝水”是什么意思',
                       '每两分钟提醒我去喝水', '二十分钟提醒我去喝水', '两分钟前提醒我去喝水'):
            with self.subTest(source=source), self.assertRaises(ValueError):
                preview_reminder('两分钟', now=now, source=source)

    def test_r32_code_unicode_and_empty_image_part_survive_metadata_roundtrip(self):
        from core import chat_presentation as p
        text = '代码🪼\n```python\ndef f():\n    return 1\n```\n\n第二句'
        parts = [{'text':'','images':[0],'files':[]}, {'text':text.split('\n\n')[0],'images':[],'files':[]},
                 {'text':'第二句','images':[],'files':[]}]
        self.assertEqual(p.user_batch(text, parts, image_count=1, file_count=0), parts)
        self.assertEqual(p.batch_history(text, p.batch_style(parts)), parts)

    def test_r32_duplicate_missing_cross_boundary_or_extra_authority_indices_are_rejected(self):
        from core import chat_presentation as p
        for parts in (
            [{'text':'','images':[0],'files':[]},{'text':'a','images':[0],'files':[]}],
            [{'text':'','images':[1],'files':[]},{'text':'a','images':[],'files':[]}],
            [{'text':'','images':[],'files':[]},{'text':'a','images':[0],'files':[]}],
            [{'text':'','images':[0],'files':[],'confirmed':True},{'text':'a','images':[],'files':[]}],
        ):
            with self.subTest(parts=parts), self.assertRaises(ValueError):
                p.user_batch('a', parts, image_count=1, file_count=0)

    def test_r32_image_only_batch_keeps_both_original_sends_on_history_reload(self):
        from core import chat_presentation as p
        parts = [{'text':'','images':[0],'files':[]},{'text':'','images':[1],'files':[]}]
        self.assertEqual(p.user_batch('',parts,image_count=2,file_count=0),parts)
        self.assertEqual(p.batch_history('（发来图片）',p.batch_style(parts)),parts)

