"""Safe expression-layer regressions for the third anthropomorphism batch."""

import importlib
import unittest
from unittest.mock import AsyncMock, patch

import nonebot

from core import personas, prompt, send


class GroupChunkTests(unittest.IsolatedAsyncioTestCase):
    def test_long_group_text_splits_at_chinese_sentence_boundaries(self):
        text = "今天先把这部分检查完。" * 18
        chunks = send._natural_chunks(text, group=True)
        self.assertGreaterEqual(len(chunks), 2)
        self.assertLessEqual(len(chunks), 3)
        self.assertEqual("".join(chunks), text)

    def test_short_group_text_remains_one_message(self):
        self.assertEqual(send._natural_chunks("你好。" * 10, group=True), ["你好。" * 10])
        multiline = ("第一行代码\n第二行代码\n" * 20).strip()
        self.assertEqual(send._natural_chunks(multiline, group=True), [multiline])

    async def test_group_split_is_opt_in_and_preserves_delivery_result(self):
        class GroupEvent:
            pass

        text = "这是一段用于分段测试的群聊回复。" * 13
        event = GroupEvent()
        bot = type("Bot", (), {"send": AsyncMock()})()
        with (
            patch.object(send, "GroupMessageEvent", GroupEvent),
            patch.object(send.config, "QQ_PLAIN_FORMAT", False),
            patch.object(send, "_human_bool", return_value=False),
        ):
            single = await send.send_text(bot, event, text)
        self.assertEqual(single.sent_chunks, 1)
        self.assertEqual(bot.send.await_count, 1)

        bot.send.reset_mock()
        with (
            patch.object(send, "GroupMessageEvent", GroupEvent),
            patch.object(send.config, "QQ_PLAIN_FORMAT", False),
            patch.object(send, "_human_bool", side_effect=lambda key, default:
                         key in {"HUMAN_GROUP_SPLIT", "HUMAN_REPLY_DELAY"}),
            patch.object(send.asyncio, "sleep", new=AsyncMock()) as sleep,
            patch.object(send.random, "uniform", return_value=1.2),
        ):
            split = await send.send_text(bot, event, text)
        self.assertTrue(split.complete)
        self.assertGreaterEqual(split.sent_chunks, 2)
        self.assertLessEqual(split.sent_chunks, 3)
        self.assertEqual(bot.send.await_count, split.sent_chunks)
        self.assertEqual(sleep.await_count, split.sent_chunks - 1)
        self.assertTrue(all(call.args == (1.2,) for call in sleep.await_args_list))


class PersonaExpressionTests(unittest.TestCase):
    def test_legacy_persona_text_remains_unchanged(self):
        self.assertEqual(personas.render({"text": "原始人设"}), "原始人设")

    def test_examples_precede_identity_and_reminder_is_bounded(self):
        card = {"identity": "鲸鱼", "examples": [{"user": "你好", "her": "在呢。"}]}
        rendered = personas.render({"text": "补充", "card": card})
        self.assertLess(rendered.index("说话样例"), rendered.index("你是谁"))
        with patch.object(personas, "for_scope", return_value={"card": card}):
            reminder = personas.example_reminder("private:test", "你好", limit=100)
        self.assertIn("对方：你好 → 你：在呢。", reminder)
        self.assertLessEqual(len(reminder), 100)

    def test_optional_error_lines_are_scoped_and_not_in_normal_prompt(self):
        card = {"error_model": "  咦，断线了。\n稍等  ", "error_empty": "我刚卡住了。",
                "error_voice": "我没听清。", "error_file": "这页打不开。"}
        with patch.object(personas, "for_scope", return_value={"card": card}) as selected:
            self.assertEqual(personas.error_line("private:test", "model", "当前消息"),
                             "咦，断线了。 稍等")
            self.assertEqual(personas.error_line("private:test", "empty"), "我刚卡住了。")
            self.assertEqual(personas.error_line("private:test", "voice"), "我没听清。")
            self.assertEqual(personas.error_line("private:test", "file"), "这页打不开。")
            self.assertEqual(personas.error_line("private:test", "unknown"), "")
        selected.assert_any_call("private:test", "当前消息")
        self.assertEqual(personas.render({"text": "  原始人设\n", "card": card}),
                         "  原始人设\n")

    def test_recent_context_stays_system_side_and_style_gate_is_last(self):
        system = "基础设定" + prompt._STYLE_GATE + "\n后加的安全说明"
        result = prompt.with_turn_context(system, "【旧记忆资料】事实", "【人设样例】在呢")
        self.assertIn("后加的安全说明", result)
        self.assertLess(result.index("【旧记忆资料】"), result.index("【人设样例】"))
        self.assertTrue(result.endswith(prompt._STYLE_GATE))


class PersonaFailureTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init()
        cls.chat = importlib.import_module("plugins.deepseek_chat")

    def test_configured_failure_line_never_hides_actual_failure(self):
        with patch.object(self.chat.personas, "error_line", return_value="我刚断线啦") as line:
            result = self.chat._persona_failure_reply("private:test", "你好", "model")
        line.assert_called_once_with("private:test", "model", "你好")
        self.assertIn("我刚断线啦", result)
        self.assertIn("没连上回复服务", result)

    def test_missing_card_uses_plain_truthful_fallback(self):
        with patch.object(self.chat.personas, "error_line", return_value=""):
            result = self.chat._persona_failure_reply("private:test", "你好", "empty")
        self.assertIn("没有生成可用回复", result)
        self.assertNotIn("😶", result)

    def test_voice_and_file_notes_keep_the_reason(self):
        with patch.object(self.chat.personas, "error_line", return_value="刚才没接好。"):
            note = self.chat._persona_failure_note("private:test", "", "voice", "转写服务超时")
        self.assertEqual(note, "刚才没接好。\n转写服务超时")
