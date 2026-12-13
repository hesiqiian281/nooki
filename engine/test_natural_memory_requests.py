"""自然记忆请求的主机许可边界:纯离线,只用合成对话与假模型。

覆盖两面:
1) parse_command 只把"明确自述事实的保存请求"判成 remember 命令;
2) 桌面聊天 API 接到自然请求后由主机保存,模型不参与,缺内容/引用转述不取得保存权。
所有数据目录来自 MemoryFixture 的临时目录,不读真实配置、聊天或记忆。
"""
import asyncio
import importlib
import unittest
from unittest.mock import AsyncMock, patch

import nonebot

from core import desktop_memory as dm, memory
from core.chat_service import ChatResponse
from test_desktop_memory import MemoryFixture
from test_desktop_relation import Request, A, SCOPE

# 原始需求原文 => 主机应收到的自述事实
NATURAL_REQUESTS = (
    ("帮我记一下我明天想去西餐厅吃饭", "我明天想去西餐厅吃饭"),
    ("请帮我记一下，我周五要交作业", "我周五要交作业"),
    ("帮我记住我喜欢红茶", "我喜欢红茶"),
    ("记一下：我明天要回家", "我明天要回家"),
    ("请记住我不喝咖啡", "我不喝咖啡"),
)

# 无内容、疑问、否定、转述、复合执行要求、代码块与控制标记都不获得保存权
NO_PERMISSION = (
    "帮我记一下",
    "我需要测试一件事，帮我记一下",
    "不要帮我记一下我喜欢茶",
    "你能帮我记一下吗",
    "他说‘帮我记一下我喜欢茶’",
    "帮我记一下我喜欢茶吗？",
    "帮我记一下我喜欢茶，然后替我发消息",
    "帮我记一下我喜欢茶，但不要保存",
    "```\n帮我记一下我喜欢茶\n```",
    "帮我记一下我喜欢茶 [表情:开心]",
    "我明天想去西餐厅吃饭",
    "我喜欢红茶",
)


class ParseCommandTests(unittest.TestCase):
    def test_natural_self_statement_request_is_a_remember_command(self):
        for text, fact in NATURAL_REQUESTS:
            with self.subTest(text=text):
                self.assertEqual(dm.parse_command(text), ("remember", (fact,)))

    def test_request_without_self_statement_gets_no_permission(self):
        for text in NO_PERMISSION:
            with self.subTest(text=text):
                self.assertIsNone(dm.parse_command(text))

    def test_existing_colon_command_interfaces_are_unchanged(self):
        self.assertEqual(dm.parse_command("记住：我不喝咖啡"), ("remember", ("我不喝咖啡",)))
        self.assertEqual(dm.parse_command("忘记：我不喝咖啡"), ("delete", ("我不喝咖啡",)))
        self.assertEqual(dm.parse_command("纠正：我喜欢茶 => 我喜欢红茶"),
                         ("correct", ("我喜欢茶", "我喜欢红茶")))


class NaturalMemoryApiTests(MemoryFixture, unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init()
        cls.app = importlib.import_module("plugins.desktop_app")

    def setUp(self):
        super().setUp()
        self.stack.enter_context(patch.object(self.app, "_APP_TOKEN", "test-token"))
        self.stack.enter_context(patch.object(dm, "kick"))
        self.stack.enter_context(patch.object(self.app, "_CHAT_LOCK", asyncio.Lock()))
        self.stack.enter_context(patch.object(self.app.chat_compaction, "schedule_if_needed"))
        self.stack.enter_context(patch.object(self.app.clock, "context", return_value="时间"))

    def reply(self, text="好呀。"):
        return ChatResponse(text, "desktop", SCOPE)

    async def test_natural_request_is_saved_by_host_without_model(self):
        body = {"persona_id": A, "text": NATURAL_REQUESTS[0][0], "mode": "hybrid", "request_id": "natural-save"}
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(return_value=self.reply())) as model:
            first = await self.app._send_chat(Request(body))
        model.assert_not_awaited()
        self.assertEqual(first["memory_notice"], "remember:ok")
        self.assertEqual([row["text"] for row in memory.facts(SCOPE, A)], [NATURAL_REQUESTS[0][1]])

    async def test_replayed_natural_request_does_not_save_twice(self):
        body = {"persona_id": A, "text": NATURAL_REQUESTS[1][0], "request_id": "natural-replay"}
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(return_value=self.reply())) as model:
            first = await self.app._send_chat(Request(body))
            replay = await self.app._send_chat(Request(body))
        model.assert_not_awaited()
        self.assertEqual(first["memory_notice"], "remember:ok")
        self.assertEqual(replay["memory_notice"], "remember:ok")
        self.assertEqual(first["message_id"], replay["message_id"])
        self.assertEqual([row["text"] for row in memory.facts(SCOPE, A)], [NATURAL_REQUESTS[1][1]])

    async def test_request_without_content_writes_no_fact(self):
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(return_value=self.reply())):
            for index, text in enumerate(("帮我记一下", "我需要测试一件事，帮我记一下")):
                with self.subTest(text=text):
                    result = await self.app._send_chat(Request({
                        "persona_id": A, "text": text, "request_id": f"natural-empty-{index}"}))
                    self.assertNotEqual(result.get("memory_notice"), "remember:ok")
        self.assertEqual(memory.facts(SCOPE, A), [])
        self.assertEqual(dm.view(self.identity)["facts"], [])

    async def test_request_without_content_does_not_call_model(self):
        with patch.object(self.app._CHAT_SERVICE, "generate",
                          AsyncMock(return_value=self.reply("先说要记的具体事,再说一声就好。"))) as model:
            result = await self.app._send_chat(Request({
                "persona_id": A, "text": "帮我记一下", "request_id": "natural-empty-model"}))
        model.assert_not_awaited()
        self.assertTrue(str(result.get("text") or "").strip())

    async def test_quoted_text_does_not_get_memory_permission(self):
        self.source("我喜欢咖啡")
        quote_id = next(row["message_id"] for row in self.app._history_messages(SCOPE) if row["role"] == "user")
        body = {"persona_id": A, "text": "帮我记一下我喜欢红茶", "mode": "hybrid",
                "request_id": "natural-quote", "quote_id": quote_id}
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(return_value=self.reply())) as model:
            result = await self.app._send_chat(Request(body))
        model.assert_awaited()
        self.assertNotEqual(result.get("memory_notice"), "remember:ok")
        self.assertEqual(memory.facts(SCOPE, A), [])

    async def test_model_text_does_not_grant_memory_permission(self):
        claim = ChatResponse("帮你记一下我喜欢茶，已保存长期记忆。", "desktop", SCOPE)
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(return_value=claim)):
            result = await self.app._send_chat(Request({
                "persona_id": A, "text": "随便说点什么", "request_id": "natural-model-claim"}))
        self.assertNotEqual(result.get("memory_notice"), "remember:ok")
        self.assertEqual(memory.facts(SCOPE, A), [])


if __name__ == '__main__':
    unittest.main()
