"""Actual new-stage handlers with owned stores/fake generation only.

Run through scripts/check-r28-python-stage.py, which isolates environment before
import and rejects socket connections. No application/server startup is run.
"""
import ast
import base64
import hashlib
import importlib.util
import json
import os
import sys
import unittest
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import nonebot
from core import r27_daily_host, r28_runtime, r26_capability_host, memes
from test_desktop_memory_natural import NaturalMemoryApiTests
from test_desktop_relation import Request, A, B, SCOPE

ROOT = Path(__file__).resolve().parents[1]
STAGE = ROOT / '.runtime-cache/companion-ph1/candidate-ph1-r28-unified-daily/bundle/win-unpacked/resources/engine'
PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1xkAAAAASUVORK5CYII=')
ASSET = 'u_' + hashlib.sha256(PNG).hexdigest()[:32]


class StageDesktopTests(NaturalMemoryApiTests):
    @classmethod
    def setUpClass(cls):
        nonebot.init(_env_file=())
        path = STAGE/'plugins/desktop_app.py'
        spec = importlib.util.spec_from_file_location('plugins.r28_stage_desktop', path)
        cls.app = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = cls.app
        spec.loader.exec_module(cls.app)

    def setUp(self):
        super().setUp()
        self.stack.enter_context(patch.dict(os.environ, {'WHALE_R28_UNIFIED':'1', 'WHALE_R27_DAILY':'1', 'WHALE_R26_CAPABILITIES':'0'}))
        self.stack.enter_context(patch.object(memes, '_roots', return_value=[]))
        self.stack.enter_context(patch.object(memes, '_loaded', False))
        self.stack.enter_context(patch.object(memes, '_index', {}))
        self.epoch = 1
        self.host = Mock()
        self.host.view = dict(personaId=A)
        self.host.assets.return_value = dict(ok=True, items=[dict(asset_id=ASSET, label='合成小鲸图片'), dict(asset_id='app_icon', label='应用图标')])
        self.host.asset.return_value = dict(asset_id=ASSET, mime='image/png', base64=base64.b64encode(PNG).decode())
        self.host.proactive.status.side_effect = lambda _p: dict(epoch=self.epoch)
        self.host.activity.side_effect = lambda identity: setattr(self, 'epoch', self.epoch+1)
        self.stack.enter_context(patch.object(r27_daily_host, 'get_host', return_value=self.host))
        self.stack.enter_context(patch.object(r28_runtime, 'get_host', return_value=self.host))

    def raw(self, reply):
        return json.dumps(dict(version=1, reply=reply, memory=dict(intent='none')), ensure_ascii=False)

    async def test_stage_same_turn_catalog_live_and_history(self):
        result = await self.send('合成分享', raw=self.raw('在呢。<whale_sticker>{"asset_id":"'+ASSET+'"}</whale_sticker>'))
        self.assertTrue(result['ok'])
        self.assertEqual(result['text'], '在呢。')
        self.assertEqual(result['sticker_id'], ASSET)
        self.assertIn(ASSET, self.last_request.system)
        self.assertIn(json.dumps('合成小鲸图片', ensure_ascii=True), self.last_request.system)
        self.assertNotIn('app_icon', self.last_request.system)
        rows = self.app._history_messages(SCOPE)
        self.assertEqual(rows[-1]['sticker_id'], ASSET)
        self.assertEqual(rows[-1]['content'], '在呢。')
        self.generated.assert_awaited_once()

    async def test_stage_normalizes_before_capability_observe(self):
        capability = Mock()
        capability.observe = AsyncMock(return_value=('在呢。', None, None))
        action='<whale_action>{"tool":"reminder.list","args":{}}</whale_action>'
        with patch.dict(os.environ, {'WHALE_R26_CAPABILITIES':'1'}), patch.object(r26_capability_host, 'get_host', return_value=capability):
            result = await self.send('合成分享', raw=self.raw('在呢。<whale_sticker>{"asset_id":"'+ASSET+'"}</whale_sticker>'+action))
        self.assertEqual(capability.observe.await_count, 1)
        self.assertEqual(capability.observe.await_args.args[-1], '在呢。'+action)
        self.assertEqual(result['sticker_id'], ASSET)

    async def test_stage_normalization_preserves_multiline_code_and_history(self):
        code='```python\ndef owned():\n    x = 1\n\n    return x\n```'
        result=await self.send('合成代码',raw=self.raw('正文\n'+code+'\n<whale_sticker>{"asset_id":"'+ASSET+'"}</whale_sticker>'))
        self.assertIn(code,result['text'])
        self.assertIn(code,self.app._history_messages(SCOPE)[-1]['content'])
        self.assertEqual(result['sticker_id'],ASSET)

    async def test_stage_stale_epoch_role_missing_asset_text_fallback(self):
        changes = [lambda: setattr(self, 'epoch', self.epoch+1),
                   lambda: self.host.view.update(personaId=B),
                   lambda: setattr(self.host.asset, 'side_effect', FileNotFoundError('owned missing fixture'))]
        for change in changes:
            self.host.view['personaId'] = A
            self.host.asset.side_effect = None
            result = await self.send('合成分享', raw=self.raw('在呢。<whale_sticker>{"asset_id":"'+ASSET+'"}</whale_sticker>'), change=change)
            self.assertEqual(result['text'], '在呢。')
            self.assertNotIn('sticker_id', result)

    async def test_stage_invalid_control_never_uses_app_icon(self):
        result = await self.send('合成分享', raw=self.raw('在呢。<whale_sticker>{"asset_id":"app_icon"}</whale_sticker>'))
        self.assertEqual(result['text'], '在呢。')
        self.assertNotIn('sticker_id', result)
        self.host.asset.assert_not_called()

    async def test_stage_unavailable_catalog_retains_text_only(self):
        self.host.proactive.status.side_effect = ValueError('owned unavailable store')
        result = await self.send('合成分享', raw=self.raw('在呢。<whale_sticker>{"asset_id":"'+ASSET+'"}</whale_sticker>'))
        self.assertEqual(result['text'], '在呢。')
        self.assertNotIn('sticker_id',result)

    async def test_stage_recall_notifies_lifecycle_after_success(self):
        result = await self.send('合成分享', raw=self.raw('在呢。'))
        with patch.object(r28_runtime, 'note_lifecycle', create=True) as notify:
            recalled = await self.app._recall_chat(Request(dict(persona_id=A, mode='hybrid', message_id=result['user_message_id'])))
        self.assertTrue(recalled['ok'])
        notify.assert_called_once_with(A, 'recall', result['user_message_id'])


def stage_functions(filename, names, namespace):
    """Execute exact stage function AST bodies without module startup side effects."""
    tree = ast.parse((STAGE/'plugins'/filename).read_text(encoding='utf-8'))
    nodes = [node for node in tree.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name in names]
    assert {node.name for node in nodes} == set(names)
    exec(compile(ast.Module(body=nodes, type_ignores=[]), filename, 'exec'), namespace)
    return namespace


class StagePrivateAndProactiveTests(unittest.IsolatedAsyncioTestCase):
    async def test_stage_private_activity_follows_actual_selected_role_and_has_no_body(self):
        class Captured(Exception): pass
        class Context:
            bot = object()
            event = SimpleNamespace(user_id=12345, message_id=456)
            key = hist_key = mem_key = 'private:12345'
            mem_keys = []
            user_id = '12345'
            group_id = ''
            is_group = False
            text = 'private synthetic text must not reach activity helper'
            state = {}
            @property
            def envelope(self): raise Captured()
        ns = dict(os=os, logger=Mock(), names=SimpleNamespace(friend_name=AsyncMock(return_value='合成名')),
            personas=SimpleNamespace(for_scope=lambda *_: dict(id=A)), FEATURE=SimpleNamespace(setting=lambda _:False))
        stage_functions('deepseek_chat.py', ['_handle_chat_turn'], ns)
        from core import mode_policy
        with patch.dict(os.environ, {'WHALE_R28_UNIFIED':'1'}), patch.object(mode_policy, 'resolve', return_value=('hybrid','','合成鲸')), patch.object(r28_runtime, 'note_qq_activity') as activity:
            with self.assertRaises(Captured): await ns['_handle_chat_turn'](Context())
        activity.assert_called_once_with('private:12345', A, '456')
        self.assertNotIn('synthetic text', repr(activity.call_args))
        Context.is_group=True
        with patch.dict(os.environ, {'WHALE_R28_UNIFIED':'1'}), patch.object(mode_policy, 'resolve', return_value=('hybrid','','合成鲸')), patch.object(r28_runtime, 'note_qq_activity') as activity:
            with self.assertRaises(Captured): await ns['_handle_chat_turn'](Context())
        activity.assert_not_called()

    def proactive(self, busy):
        empty = SimpleNamespace(context=lambda *_a,**_k:'')
        bot = SimpleNamespace(send_private_msg=AsyncMock(), send_group_msg=AsyncMock())
        ns = dict(os=os, logger=Mock(), datetime=datetime, Bot=object,
            config=SimpleNamespace(), dialog=SimpleNamespace(safe_recent=lambda *_:[]),
            chatlog=SimpleNamespace(summary=lambda *_:''), personas=SimpleNamespace(scope_name=lambda *_:'合成鲸'),
            memory=empty, clock=empty, relation=SimpleNamespace(context=lambda *_a,**_k:'',mode_of=lambda *_:'hybrid'),
            countdown=empty, life=empty, memory_review=empty, prompt=SimpleNamespace(system_prompt=lambda *_a,**_k:'合成prompt'),
            _PROMPT_PRIVATE='合成主动提示', _PROMPT_GROUP='合成群提示', _WEEK=['日']*7,
            deepseek=SimpleNamespace(chat_text=AsyncMock(return_value='在呢。')),
            get_bots=lambda:{'synthetic':bot}, FEATURE=SimpleNamespace(setting=lambda _:False),
            _remember_bubble=Mock(), send=SimpleNamespace(qq_text=lambda x:x, image_segment=lambda x:x),
            memes=SimpleNamespace(pick=Mock(return_value='owned-fake-image')),
            reply_mod=SimpleNamespace(parse=lambda _:('合成文本',[('sticker','合成'),('sticker','合成2')])))
        stage_functions('proactive.py', ['_r28_linked_desktop_busy','_compose','_deliver','bubble_now'], ns)
        ns['_r28_linked_desktop_busy'] = Mock(side_effect=busy)
        return ns, bot

    async def test_stage_proactive_blocks_before_generation_and_each_send(self):
        ns, bot = self.proactive([True])
        with self.assertRaises(RuntimeError): await ns['bubble_now']('user','12345')
        ns['deepseek'].chat_text.assert_not_awaited()
        bot.send_private_msg.assert_not_awaited()
        ns, bot = self.proactive([False,True])
        await ns['_deliver'](bot,'user','12345','raw')
        self.assertEqual(bot.send_private_msg.await_count,1)  # text already accepted; image suppressed, no replay
        self.assertEqual(ns['_remember_bubble'].call_count,1)

    async def test_stage_proactive_blocks_after_generation(self):
        ns, bot = self.proactive([False,True])
        result = await ns['_compose']('user','12345')
        self.assertEqual(result,'')
        self.assertEqual(ns['deepseek'].chat_text.await_count,1)
        bot.send_private_msg.assert_not_awaited()

    async def test_stage_proactive_checks_each_image_and_post_compose(self):
        ns, bot = self.proactive([False,False,True])
        await ns['_deliver'](bot,'user','12345','raw')
        self.assertEqual(bot.send_private_msg.await_count,2)
        self.assertEqual(ns['_remember_bubble'].call_count,2)
        ns, bot = self.proactive([False,True])
        ns['_compose'] = AsyncMock(return_value='在呢。')
        with self.assertRaises(RuntimeError): await ns['bubble_now']('user','12345')
        bot.send_private_msg.assert_not_awaited()

    async def test_stage_old_proactive_flag_off_unchanged_and_unknown_blocked(self):
        ns, bot = self.proactive([False])
        stage_functions('proactive.py', ['_r28_linked_desktop_busy'], ns)
        with patch.dict(os.environ, {'WHALE_R28_UNIFIED':'0'}), patch.object(r28_runtime, 'linked_desktop_busy') as live:
            self.assertFalse(ns['_r28_linked_desktop_busy']('user','12345'))
            live.assert_not_called()
        with patch.dict(os.environ, {'WHALE_R28_UNIFIED':'1'}), patch.object(r28_runtime, 'get_host', return_value=object()), patch.object(r28_runtime, 'linked_desktop_busy', side_effect=ValueError('unknown')):
            self.assertTrue(ns['_r28_linked_desktop_busy']('user','12345'))
        with patch.dict(os.environ, {'WHALE_R28_UNIFIED':'1'}), patch.object(r28_runtime, 'get_host', side_effect=ValueError('not initialized')), patch.object(r28_runtime, 'linked_desktop_busy', return_value=False) as live:
            self.assertTrue(ns['_r28_linked_desktop_busy']('user','12345'))
            live.assert_not_called()

    async def test_stage_install_precedes_old_host_captures_and_shutdown_is_wired(self):
        source=(STAGE/'plugins/desktop_app.py').read_text(encoding='utf-8')
        start=source.index('async def _mount_desktop_api')
        body=source[start:]
        self.assertLess(body.index('r28_runtime.install('), body.index('r26_capability_host.register_routes('))
        self.assertLess(body.index('r28_runtime.install('), body.index('host=r27_daily_host.get_host()'))
        self.assertIn('on_shutdown=_driver.on_shutdown',body)
        compile(source, 'stage-desktop', 'exec')

