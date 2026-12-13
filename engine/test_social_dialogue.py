"""Owned prompt/card fixtures and fake deliveries; no model quality claim."""
import ast
import asyncio
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

from core import prompt, personas, send, chat_presentation


class PromptTests(unittest.TestCase):
    def setUp(self):
        self.stack = __import__('contextlib').ExitStack()
        self.addCleanup(self.stack.close)
        self.stack.enter_context(patch.object(prompt.memes, 'tags', return_value=[]))
        self.stack.enter_context(patch.object(prompt.feature, 'prompt_fragments', return_value=''))
        self.stack.enter_context(patch.object(prompt.feature, 'all_features', return_value=[]))
        self.stack.enter_context(patch.object(prompt, 'persona', return_value='角色甲喜欢直说，不喜欢被使唤'))
        self.stack.enter_context(patch.object(prompt, 'persona_name', return_value='角色甲'))
        self.stack.enter_context(patch.object(prompt, 'persona_anchor', return_value='角色甲'))
        self.stack.enter_context(patch.object(personas, 'group_style', return_value='群里不抢话'))

    def test_social_contract_reaches_group_private_desktop_and_preview(self):
        for mode in ('hybrid', 'companion', 'work'):
            for desktop, group in ((True, False), (False, False), (False, True)):
                with self.subTest(mode=mode, desktop=desktop, group=group):
                    actual = prompt.system_prompt(mode=mode, desktop=desktop, is_group=group)
                    preview = '\n'.join(p['text'] for p in prompt.source_of(mode=mode, is_group=group)['parts'])
                    for value in (actual, preview):
                        self.assertEqual(prompt._SOCIAL_CONTRACT in value, mode != 'work')
                        self.assertEqual(prompt._SOCIAL_EXAMPLES in value, mode != 'work')
                        self.assertEqual(prompt._GROUP_STYLE_GUIDE in value, group)
                    self.assertTrue(actual.endswith(prompt._STYLE_GATE))
                    self.assertIn('角色甲', actual)
                    self.assertNotIn('优先级最高', actual)

    def test_role_snapshot_and_examples_do_not_import_another_role(self):
        card = {'name': '角色乙', 'text': '乙的独立口吻', 'card': {
            'examples': [{'user': '你好', 'her': '乙在呢'}]}}
        actual = prompt.system_prompt(mode='hybrid', desktop=True, persona_snapshot=card)
        self.assertIn('乙的独立口吻', actual)
        self.assertIn('乙在呢', actual)
        self.assertNotIn('角色甲', actual)
        self.assertIn('不改变既定角色、事实和能力边界', actual)

    def test_recent_context_keeps_social_posture_and_host_truthfulness(self):
        actual = prompt.with_turn_context(prompt.system_prompt(mode='hybrid', desktop=True),
                                          '【旧记忆资料】旧回复', '【角色提醒】角色甲')
        self.assertEqual(actual.count(prompt._SOCIAL_CONTRACT), 1)
        self.assertTrue(actual.endswith(prompt._STYLE_GATE))
        self.assertIn('除非本应用针对当前请求返回明确成功结果', actual)
        self.assertIn('旧回复仅是对话历史', actual)
        self.assertIn('缺失不等于没有安排', prompt.system_prompt(context='仅有时间'))

    def test_qq_periodic_anchor_changes_system_not_original_user_text(self):
        # Execute the real finite anchor block in isolation, stopping before any API call.
        tree = ast.parse((Path(__file__).parent / 'plugins/deepseek_chat.py').read_text(encoding='utf-8'))
        handle = next(n for n in tree.body if isinstance(n, ast.AsyncFunctionDef) and n.name == '_handle_chat_turn')
        anchor = next(n for n in ast.walk(handle) if isinstance(n, ast.Try)
                      and any(isinstance(c, ast.Assign) and any(isinstance(t, ast.Name) and t.id == 'anchor'
                              for t in c.targets) for c in n.body))
        ns = dict(ask='让你写你真写？', text='让你写你真写？', key='owned', sys_prompt='系统' + prompt._STYLE_GATE,
                  ctx=SimpleNamespace(key='group:owned'), prompt=prompt,
                  FEATURE=SimpleNamespace(setting=lambda _: 10),
                  personas=SimpleNamespace(anchor_block=lambda *a, **kw: '角色甲的提醒'),
                  chatlog=SimpleNamespace(turn_count=lambda _: 10),
                  logger=SimpleNamespace(info=lambda *a: None, debug=lambda *a: None))
        exec(compile(ast.fix_missing_locations(ast.Module(body=[anchor], type_ignores=[])), '<owned-anchor>', 'exec'), ns)
        self.assertEqual(ns['ask'], '让你写你真写？')
        self.assertIn('角色甲的提醒', ns['sys_prompt'])
        self.assertTrue(ns['sys_prompt'].endswith(prompt._STYLE_GATE))


class GroupPacingTests(unittest.IsolatedAsyncioTestCase):
    async def test_group_shares_bubbles_waits_after_ack_and_honors_off_switch(self):
        class Group: pass
        text = '你这句分明在逗我。\n\n真有想做的小东西也可以聊聊。'
        events = []
        async def deliver(event, message): events.append(('ack', str(message)))
        async def wait(delay): events.append(('wait', delay))
        with (patch.object(send, 'GroupMessageEvent', Group),
              patch.object(send.config, 'QQ_PLAIN_FORMAT', False),
              patch.object(send, '_human_bool', side_effect=lambda key, default: key == 'HUMAN_GROUP_SPLIT'),
              patch.object(send.asyncio, 'sleep', side_effect=wait)):
            result = await send.send_text(SimpleNamespace(send=deliver), Group(), text, mode='hybrid')
        self.assertTrue(result.complete)
        self.assertEqual([k for k, _ in events], ['ack', 'wait', 'ack'])
        self.assertGreaterEqual(events[1][1], 1.5)
        self.assertLessEqual(events[1][1], 6)
        self.assertEqual([v for k, v in events if k == 'ack'], chat_presentation.desktop_messages(text))
        bot = SimpleNamespace(send=AsyncMock())
        with (patch.object(send, 'GroupMessageEvent', Group), patch.object(send.config, 'QQ_PLAIN_FORMAT', False),
              patch.object(send, '_human_bool', return_value=False)):
            await send.send_text(bot, Group(), text, mode='hybrid')
        bot.send.assert_awaited_once()

    async def test_group_cancel_and_second_send_failure_never_replay(self):
        class Group: pass
        text = '先说第一件事情。\n\n还有第二件事情。'
        for failure in ('cancel', 'send'):
            bot = SimpleNamespace(send=AsyncMock(side_effect=[None, RuntimeError('owned')] if failure == 'send' else None))
            with (patch.object(send, 'GroupMessageEvent', Group), patch.object(send.config, 'QQ_PLAIN_FORMAT', False),
                  patch.object(send, '_human_bool', return_value=True),
                  patch.object(send.asyncio, 'sleep', side_effect=asyncio.CancelledError() if failure == 'cancel' else None)):
                if failure == 'cancel':
                    with self.assertRaises(asyncio.CancelledError):
                        await send.send_text(bot, Group(), text, mode='hybrid')
                    self.assertEqual(bot.send.await_count, 1)
                else:
                    result = await send.send_text(bot, Group(), text, mode='hybrid')
                    self.assertFalse(result.complete)
                    self.assertEqual(result.delivered_text, text.split('\n\n')[0])
                    self.assertEqual(bot.send.await_count, 2)

    def test_work_code_and_single_short_reaction_stay_whole(self):
        for value, mode in [('收到啦。', 'hybrid'), ('解释\n\n```py\npass\n```', 'hybrid'),
                            ('先做第一件事。\n\n再做第二件事。', 'work')]:
            self.assertEqual(send._natural_chunks(value, group=True, mode=mode), [value])


if __name__ == '__main__': unittest.main()
