"""长期记忆否定请求的离线边界:合成暗号、假模型、临时目录。

覆盖三面:
1) desktop_memory.is_memory_veto 只认直接否定;普通否定自述、显式保存、反问和引用都不算;
2) 桌面聊天 API 接到否定请求由主机直接答复:不保存、无回执、不调用模型、不进提取队列;
3) 原始聊天记录保留原文供界面与压缩前缀验真,只有模型视图和压缩文本换成占位。

数据目录全部来自 MemoryFixture 的临时目录,不读真实配置、聊天或记忆。
"""
import asyncio
import importlib
import time
import unittest
from unittest.mock import AsyncMock, patch

import nonebot

from core import chatlog, config, desktop_memory as dm, desktop_recall, memory
from test_desktop_memory import MemoryFixture
from test_desktop_relation import Request, A, SCOPE

VETO_PHRASE = "别记住这句话：测试暗号是红色狐狸。"
VETO_PREFERENCE = "不要记住：我喜欢红色狐狸"
VETO_TEXTS = (VETO_PHRASE, VETO_PREFERENCE)
ORDINARY_TEXTS = (
    "我不喝咖啡",
    "记住：我不喝咖啡",
    "不要忘记我喜欢茶",
    "你说别记住是什么意思？",
    "他说“别记住这句话：测试暗号是红色狐狸。”",
)
RED_MARKERS = ("红色狐狸", "暗号")
RED_TOKENS = ("红色", "狐狸", "暗号")
NO_SAVE_WORDS = ("不保存", "不记", "不存", "不会记", "未保存")
PLACEHOLDER_WORDS = ("不保存", "不记", "非事实")
BLUE_FACT = "我最喜欢的动物是蓝色鲸鱼"


def assert_veto_reply(test, reply):
    """主机答复只说明没保存:既不是权限拒绝,也不是保存/删除回执。"""
    text = str(reply or "")
    test.assertTrue(text.strip())
    test.assertTrue(any(word in text for word in NO_SAVE_WORDS), text)
    for word in ("没有权限", "无权限", "无权", "已保存", "已经记住", "记下了"):
        test.assertNotIn(word, text)


class MemoryVetoDetectionTests(unittest.TestCase):
    def test_direct_veto_is_detected_and_never_a_save_delete_or_correct_command(self):
        for text in VETO_TEXTS:
            with self.subTest(text=text):
                self.assertTrue(dm.is_memory_veto(text))
                self.assertIsNone(dm.parse_command(text))

    def test_ordinary_negation_save_request_question_and_quote_are_not_vetoed(self):
        for text in ORDINARY_TEXTS:
            with self.subTest(text=text):
                self.assertFalse(dm.is_memory_veto(text))
        # 显式保存仍然有权限,否定词本身不改变命令解析。
        self.assertEqual(dm.parse_command("记住：我不喝咖啡"), ("remember", ("我不喝咖啡",)))


class MemoryVetoChatTests(MemoryFixture, unittest.IsolatedAsyncioTestCase):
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

    async def send(self, text, request_id):
        body = {"persona_id": A, "text": text, "mode": "hybrid", "request_id": request_id}
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock()) as model:
            result = await self.app._send_chat(Request(body))
        return result, model

    async def test_veto_request_is_answered_by_host_without_model_notice_or_fact(self):
        result, model = await self.send(VETO_PHRASE, "veto-host-reply")
        model.assert_not_awaited()
        self.assertTrue(result.get("ok"), result)
        assert_veto_reply(self, result.get("text"))
        self.assertNotIn("memory_notice", result)
        self.assertEqual(memory.facts(SCOPE, A), [])
        view = dm.view(self.identity)
        self.assertEqual(view["facts"], [])
        self.assertEqual(view["jobs"], [])
        self.assertEqual(view["candidates"], [])

    async def test_explicit_save_then_veto_keeps_fact_identity_and_queues_no_job(self):
        self.mutate("settings", enabled=True, auto_preferences=True)
        saved, model = await self.send(f"记住：{BLUE_FACT}", "veto-save-blue")
        model.assert_not_awaited()
        self.assertEqual(saved["memory_notice"], "remember:ok")
        before = [(row["id"], row["text"], row.get("active")) for row in memory.facts(SCOPE, A)]
        self.assertEqual([row[1] for row in before], [BLUE_FACT])
        vetoed, model = await self.send(VETO_PREFERENCE, "veto-after-blue")
        model.assert_not_awaited()
        self.assertNotIn("memory_notice", vetoed)
        self.assertEqual([(row["id"], row["text"], row.get("active"))
                          for row in memory.facts(SCOPE, A)], before)
        view = dm.view(self.identity)
        self.assertEqual([row["text"] for row in view["facts"]], [BLUE_FACT])
        self.assertEqual(view["jobs"], [])
        self.assertEqual(view["candidates"], [])

    async def test_legacy_veto_source_without_meta_is_not_enqueued(self):
        self.mutate("settings", enabled=True, auto_preferences=True)
        source, reply = self.source(VETO_PHRASE)
        self.assertIsNone(dm._source(SCOPE, source, assistant_id=reply))
        self.assertFalse(dm.enqueue(self.identity, source, reply))
        self.assertEqual(dm.view(self.identity)["jobs"], [])

    async def test_history_keeps_original_text_while_model_view_omits_veto_body(self):
        result, model = await self.send(VETO_PHRASE, "veto-history")
        model.assert_not_awaited()
        self.assertTrue(result.get("ok"), result)
        raw = chatlog.recent(SCOPE, limit=20, for_model=False, include_meta=True)
        user_rows = [row for row in raw if row["role"] == "user"]
        self.assertEqual([row["content"] for row in user_rows], [VETO_PHRASE])
        self.assertTrue(user_rows[0]["meta"].get("desktop_memory_veto"))
        modeled = "\n".join(str(row.get("content") or "") for row in chatlog.recent(SCOPE, for_model=True))
        for marker in RED_MARKERS:
            self.assertNotIn(marker, modeled)
        self.assertTrue(any(word in modeled for word in PLACEHOLDER_WORDS), modeled)
        self.assertIn(VETO_PHRASE, [message["content"] for message in self.app._history_messages(SCOPE)])

    async def test_compaction_snapshot_hides_veto_body_but_keeps_raw_prefix_for_verification(self):
        self.stack.enter_context(patch.object(config, "CHATLOG_KEEP", 4))
        await self.send(VETO_PHRASE, "veto-compaction")
        for index in range(6):
            chatlog.append(SCOPE, "user" if index % 2 == 0 else "assistant", f"普通闲聊第{index}句")
        chatlog.flush()
        snapshot = chatlog.compaction_snapshot(SCOPE)
        self.assertTrue(snapshot)
        for marker in RED_MARKERS:
            self.assertNotIn(marker, snapshot["text"])
        self.assertIn(VETO_PHRASE, [str(row.get("content") or "") for row in snapshot["messages"]])
        # 前缀验真用的是原文,占位只出现在给模型看的文本里。
        self.assertTrue(chatlog.commit_compaction(SCOPE, snapshot, "旧的普通闲聊摘要"))
        self.assertEqual(len(chatlog.recent(SCOPE, for_model=False)), 4)


class MemoryVetoProjectionTests(MemoryFixture, unittest.TestCase):
    def test_qq_scope_projection_keeps_the_same_text_for_model(self):
        scope = "private:12345"
        chatlog.append(scope, "user", VETO_PHRASE)
        chatlog.append(scope, "assistant", "好")
        chatlog.flush()
        modeled = "\n".join(str(row.get("content") or "") for row in chatlog.recent(scope, for_model=True))
        self.assertIn("红色狐狸", modeled)
        self.assertEqual([row["content"] for row in chatlog.recent(scope, for_model=False)],
                         [VETO_PHRASE, "好"])

    def test_short_follow_up_recall_does_not_reuse_veto_body(self):
        now = time.time()
        recent = [
            {"role": "user", "content": "我喜欢蓝色鲸鱼", "ts": now - 90, "kind": "chat",
             "meta": {"desktop_message_id": "a" * 32}},
            {"role": "user", "content": VETO_PHRASE, "ts": now - 60, "kind": "chat",
             "meta": {"desktop_message_id": "b" * 32}},
            {"role": "user", "content": VETO_PREFERENCE, "ts": now - 30, "kind": "chat",
             "meta": {"desktop_message_id": "c" * 32, "desktop_memory_veto": True}},
        ]
        query, sources, chars = desktop_recall.query_tokens("那这个呢？", recent, now)
        self.assertEqual(chars, len("那这个呢？"))
        for token in RED_TOKENS:
            self.assertNotIn(token, query)
        self.assertIn("鲸鱼", query)
        self.assertEqual(sources, ["a" * 32])


if __name__ == '__main__':
    unittest.main()
