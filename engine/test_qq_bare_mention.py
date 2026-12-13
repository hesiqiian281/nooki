"""Offline source-contract checks; no provider, QQ, credentials or user data."""
import ast
from pathlib import Path
import unittest

SOURCE = (Path(__file__).parent / "plugins/deepseek_chat.py").read_text(encoding="utf-8")

class BareMentionContract(unittest.TestCase):
    def test_syntax(self):
        ast.parse(SOURCE)

    def test_empty_group_gate_is_explicit_mention_not_help(self):
        block = SOURCE.split("    bare_group_call = False", 1)[1].split("    # 5)", 1)[0]
        self.assertIn("is_explicit_at_self(event)", block)
        self.assertIn("not has_file and not quote_blocks", block)
        self.assertNotIn("_help_text()", block)
        self.assertIn("if not bare_group_call:", block)

    def test_explicit_help_retained(self):
        self.assertIn("if text in HELP_WORDS:\n        await ctx.finish(_help_text())", SOURCE)

    def test_call_is_context_not_fabricated_user_speech(self):
        block = SOURCE.split("    if bare_group_call:", 1)[1].split("    # 7)", 1)[0]
        self.assertIn('ask = "[主机事件：', block)
        self.assertIn('ctx.state.pop("qq_memory_source", None)', block)
        self.assertIn('previous_private_history = []', block)
        self.assertIn("这是主机提供的呼唤事件", SOURCE)
        self.assertIn('actor_id=ctx.user_id', SOURCE)

if __name__ == "__main__":
    unittest.main()
from unittest.mock import AsyncMock, patch
from test_companion_sync import ChannelWireTests
from core import config, runtime, mode_policy, personas
from test_desktop_relation import A

class BareMentionHandler(ChannelWireTests):
    # Do not inherit unrelated matrix tests into this focused run.
    test_actual_handlers_reach_http_for_all_channels_modes_and_distinct_cards = None
    test_group_not_addressed_remains_silent_and_cannot_read_private_memory = None

    async def test_actual_bare_handler(self):
        self.text = ""
        ctx = self.context(group=True)
        personas.bind(ctx.key, A, drop_history=False)
        class Captured(BaseException): pass
        calls = []
        async def capture(request):
            calls.append(request)
            raise Captured()
        with (patch.object(config, 'CLOCK_ENABLED', False),
              patch.object(config, 'WEATHER_ENABLED', False),
              patch.object(runtime, 'group_need_at', return_value=True),
              patch.object(self.qq.FEATURE, 'setting', return_value=0),
              patch.object(self.qq.names, 'member_name', AsyncMock(return_value='合成人')),
              patch.object(self.qq.names, 'group_name', AsyncMock(return_value='合成群')),
              patch.object(mode_policy, 'resolve', return_value=('hybrid', '', '鲸鱼娘候选')),
              patch.object(self.qq._CHAT_SERVICE, 'generate', side_effect=capture)):
            with self.assertRaises(Captured):
                await self.qq._handle_chat_turn(ctx)
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0].actor_id, '12345')
        self.assertIn('主机提供的呼唤事件', calls[0].system)
        self.assertTrue(calls[0].text.startswith('[主机事件：'))
        self.assertNotIn('qq_memory_source', ctx.state)
        ctx.finish.assert_not_awaited()
        self.bot.call_api.assert_not_awaited()
