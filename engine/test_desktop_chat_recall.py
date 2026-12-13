"""Offline contract for desktop-local chat recall.

Only owned temporary stores and fake services are used.  No real API, QQ,
persona data, attachments, history or native probe is touched.
"""
import asyncio
import copy
import importlib
import json
import time
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import nonebot

from core import chatlog, config, jsonstore, memory, relation
from core import desktop_chat_input as inputs
from core import desktop_chat_recall as recall
from core import desktop_memory as dm, desktop_memory_natural as natural
from core import desktop_relation as dr
from core.chat_service import ChatResponse
from test_desktop_memory import MemoryFixture
from test_desktop_relation import SCOPE, A, B, Request

MESSAGE = "a" * 32
TEXT = "本地撤回测试暗号：蓝色狐狸"
FACT = "我喜欢蓝色鲸鱼"


def natural_envelope(payload):
    source = payload["sources"][-1]
    return json.dumps({"version": 1, "reply": "先核对一下。", "memory": {
        "intent": "remember", "source_id": source["id"], "quote": FACT,
        "text": FACT, "target_id": "", "question": ""}}, ensure_ascii=False)


class DesktopChatRecallTests(MemoryFixture, unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init(_env_file=())
        cls.app = importlib.import_module("plugins.desktop_app")

    def setUp(self):
        super().setUp()
        self.stack.enter_context(patch.object(config, "DESKTOP_MEMORY_INTENT_ENABLED", True))
        self.stack.enter_context(patch.object(config, "REQUEST_TIMEOUT", 90))
        self.stack.enter_context(patch.object(config, "MAX_TOKENS", 1200))
        self.stack.enter_context(patch.object(self.app, "_APP_TOKEN", "test-token"))
        self.stack.enter_context(patch.object(self.app.clock, "context", return_value="owned"))
        self.stack.enter_context(patch.object(self.app.chat_compaction, "schedule_if_needed"))
        self.stack.enter_context(patch.object(self.app.desktop_memory, "enqueue", return_value=False))
        self.stack.enter_context(patch.object(natural, "pending", natural.PendingProposals()))
        self.stack.enter_context(patch.object(dm, "kick"))
        recall.reset_generations()
        self.addCleanup(recall.reset_generations)
        self._next = 0

    def new_id(self):
        self._next += 1
        return f"{0x1000 + self._next:032x}"

    def add_turn(self, text=TEXT, *, user_id=MESSAGE, assistant="收到。", user_meta=None):
        assistant_id = self.new_id()
        chatlog.append(SCOPE, "user", text, meta={"desktop_message_id": user_id, **(user_meta or {})})
        if assistant is not None:
            chatlog.append(SCOPE, "assistant", assistant, meta={"desktop_message_id": assistant_id})
        chatlog.flush()
        return assistant_id

    def body(self, message_id=MESSAGE, *, persona=A, mode="hybrid"):
        return {"persona_id": persona, "mode": mode, "message_id": message_id}

    def request(self, message_id=MESSAGE, *, persona=A, mode="hybrid", authorized=True,
                disconnected=False):
        return Request(self.body(message_id, persona=persona, mode=mode),
                       authorized=authorized, disconnected=disconnected)

    async def call(self, message_id=MESSAGE, **kwargs):
        return await self.app._recall_chat(self.request(message_id, **kwargs))

    def row(self, message_id=MESSAGE):
        return next(row for row in chatlog.recent(
            SCOPE, limit=100, for_model=False, include_meta=True, include_recalled=True)
            if (row.get("meta") or {}).get("desktop_message_id") == message_id)

    async def test_auth_and_exact_body_are_rejected_before_any_write(self):
        self.add_turn()
        before = copy.deepcopy(chatlog._load())
        denied = await self.app._recall_chat(
            Request(self.body(), authorized=False))
        self.assertEqual(denied.status_code, 401)
        invalid_bodies = [
            {},
            {**self.body(), "extra": True},
            {key: value for key, value in self.body().items() if key != "mode"},
            {**self.body(), "mode": "unsupported"},
            {**self.body(), "message_id": MESSAGE.upper()},
            {**self.body(), "message_id": "legacy-" + "a" * 24},
            {**self.body(), "persona_id": "not-a-persona"},
        ]
        for body in invalid_bodies:
            with self.subTest(body=body):
                response = await self.app._recall_chat(Request(body))
                self.assertIn(response.status_code, {400, 404})
        self.assertEqual(chatlog._load(), before)

    async def test_only_current_user_row_in_this_scope_is_recallable(self):
        self.add_turn()
        assistant_id = chatlog.recent(SCOPE, limit=100, for_model=False, include_meta=True)[-1]["meta"]["desktop_message_id"]
        cross_role = await self.call(persona=B)
        self.assertEqual(cross_role.status_code, 404)
        assistant = await self.call(assistant_id)
        self.assertEqual(assistant.status_code, 409)

        other_scope = f"desktop:local-user:persona:{B}"
        other_id = self.new_id()
        chatlog.append(other_scope, "user", "B 的私有消息", meta={"desktop_message_id": other_id})
        chatlog.flush()
        cross = await self.call(other_id)
        self.assertEqual(cross.status_code, 404)
        self.assertEqual(self.row()["content"], TEXT)
        self.assertEqual(chatlog.recent(other_scope, for_model=False, include_recalled=True)[0]["content"],
                         "B 的私有消息")

    async def test_recall_persists_empty_row_and_edit_text_only_in_receipt(self):
        self.add_turn()
        result = await self.call()
        self.assertTrue(result["ok"])
        self.assertTrue(result["recalled"])
        self.assertTrue(result["local_only"])
        self.assertFalse(result["replayed"])
        self.assertEqual(result["message_id"], MESSAGE)
        self.assertEqual(result["edit_text"], TEXT)
        self.assertTrue(result["edit_text_available"])
        self.assertIn("仅从本机聊天记录撤回", result["notice"])
        self.assertIn("QQ", result["notice"])

        # Reload from disk: the row is a persistent empty placeholder, not a
        # hidden copy of the original.
        chatlog.reload()
        stored = self.row()
        self.assertEqual(stored["content"], "")
        self.assertIn(stored["meta"].get("desktop_recalled"), (True, "True"))
        self.assertEqual(stored["meta"]["desktop_message_id"], MESSAGE)
        self.assertNotIn("desktop_input_pending", stored["meta"])
        self.assertNotIn("desktop_user_parts", stored["meta"])

        history = self.app._history_messages(SCOPE)
        user = next(row for row in history if row["message_id"] == MESSAGE)
        self.assertEqual(user["content"], "")
        self.assertIs(user["recalled"], True)
        self.assertNotIn("user_parts", user)
        self.assertNotIn("reply_missing", user)
        self.assertEqual(user["ts"], stored["ts"])
        self.assertNotIn(TEXT, json.dumps(history, ensure_ascii=False))
        self.assertEqual(history[-1]["content"], "收到。")

        # Model context excludes the withdrawn row; raw UI history includes the
        # explicit empty placeholder only when requested.
        self.assertNotIn(TEXT, [row["content"] for row in chatlog.recent(SCOPE, for_model=True)])
        self.assertFalse(any(row["content"] == TEXT for row in chatlog.recent(
            SCOPE, for_model=False, include_recalled=True)))
        self.assertEqual([row["role"] for row in chatlog.recent(SCOPE, for_model=False)],
                         ["assistant"])

    async def test_quoted_recalled_message_cannot_be_quoted_again(self):
        self.add_turn()
        referring_id = self.new_id()
        chatlog.append(SCOPE, "user", "引用它继续问", meta={
            "desktop_message_id": referring_id, "desktop_quote_id": MESSAGE})
        chatlog.flush()
        self.assertTrue((await self.call())["ok"])

        referring = next(row for row in self.app._history_messages(SCOPE)
                         if row["message_id"] == referring_id)
        self.assertTrue(referring.get("quote_unavailable"))
        self.assertNotIn("quote", referring)

        generator = AsyncMock(return_value=ChatResponse("好的。", "desktop", SCOPE))
        with patch.object(self.app, "_CHAT_SERVICE", SimpleNamespace(generate=generator)):
            rejected = await self.app._send_chat(Request({
                "persona_id": A, "mode": "hybrid", "text": "再引用一次",
                "request_id": "recall-quote-rejected", "quote_id": MESSAGE}))
            self.assertEqual(rejected.status_code, 409)
            generator.assert_not_awaited()

            accepted = await self.app._send_chat(Request({
                "persona_id": A, "mode": "hybrid", "text": "普通下一句",
                "request_id": "recall-normal-next"}))
        self.assertTrue(accepted["ok"])
        sent = generator.await_args.args[0]
        self.assertNotIn(TEXT, [row["content"] for row in sent.history])

    async def test_scope_generation_makes_recall_fail_closed_without_waiting(self):
        entered, release = asyncio.Event(), asyncio.Event()

        async def generating(chat_request):
            entered.set()
            await release.wait()
            return ChatResponse("生成完成", "desktop", SCOPE)

        with patch.object(self.app, "_CHAT_SERVICE",
                          SimpleNamespace(generate=generating)):
            sending = asyncio.create_task(self.app._send_chat(Request({
                "persona_id": A, "mode": "hybrid", "text": "正在生成的消息",
                "request_id": "recall-busy-1"})))
            await asyncio.wait_for(entered.wait(), timeout=2)
            message_id = inputs.message_id(SCOPE, "recall-busy-1")
            # Must return now, not after release: wait_for would time out if
            # recall queued behind the generation lock.
            blocked = await asyncio.wait_for(self.call(message_id), timeout=1)
            self.assertEqual(blocked.status_code, 409)
            self.assertEqual(json.loads(blocked.body)["code"], "chat_busy")
            self.assertFalse(release.is_set())
            release.set()
            sent = await sending
        self.assertTrue(sent["ok"])
        recalled = await self.call(message_id)
        self.assertTrue(recalled["ok"])
        self.assertEqual(recalled["edit_text"], "正在生成的消息")

    async def test_idempotent_repeat_does_not_write_or_resurrect(self):
        self.add_turn()
        first = await self.call()
        self.assertFalse(first["replayed"])
        relation_before = copy.deepcopy(relation._load())
        memory_before = copy.deepcopy(memory._load())
        chatlog_before = copy.deepcopy(chatlog._load())
        second = await self.call()
        self.assertTrue(second["replayed"])
        self.assertEqual(second["edit_text"], TEXT)
        self.assertEqual(second["ts"], first["ts"])
        self.assertEqual(chatlog._load(), chatlog_before)
        self.assertEqual(relation._load(), relation_before)
        self.assertEqual(memory._load(), memory_before)
        self.assertEqual(self.row()["content"], "")

    async def test_summary_with_exact_original_is_cleared_but_unrelated_summary_is_kept(self):
        self.add_turn()
        chatlog.set_summary(SCOPE, "更早的摘要里出现了" + TEXT + "，不应留给模型。")
        result = await self.call()
        self.assertTrue(result["summary_cleared"])
        self.assertEqual(result["summary_status"], "cleared_exact_match")
        self.assertEqual(chatlog.summary(SCOPE), "")
        self.assertNotIn(TEXT, [row["content"] for row in chatlog.recent(SCOPE, for_model=True)])

        second_id = self.new_id()
        second_text = "另一条普通消息"
        self.add_turn(second_text, user_id=second_id)
        chatlog.set_summary(SCOPE, "与第二条无关的旧摘要")
        second = await self.call(second_id)
        self.assertFalse(second["summary_cleared"])
        self.assertEqual(second["summary_status"], "kept_no_exact_match")
        self.assertEqual(chatlog.summary(SCOPE), "与第二条无关的旧摘要")

    async def test_storage_failure_rolls_back_row_summary_and_journal(self):
        self.add_turn()
        chatlog.set_summary(SCOPE, "包含" + TEXT + "的摘要")
        before = copy.deepcopy(chatlog._load())
        original_dump = jsonstore.dump

        def fail_chatlog(path, *args, **kwargs):
            if path == chatlog.FILE:
                raise OSError("owned chatlog unavailable")
            return original_dump(path, *args, **kwargs)

        with patch.object(jsonstore, "dump", side_effect=fail_chatlog):
            response = await self.call()
        self.assertEqual(response.status_code, 500)
        self.assertEqual(chatlog._load(), before)
        self.assertIn(TEXT, self.row()["content"])
        self.assertNotIn("desktop_recalled", self.row()["meta"])
        self.assertNotIn("desktop_recall_edits", chatlog._load()[SCOPE])
        self.assertIn(TEXT, chatlog.summary(SCOPE))

        # The same recall can be retried after storage recovers; no partial
        # success was claimed.
        result = await self.call()
        self.assertTrue(result["ok"])
        self.assertEqual(result["edit_text"], TEXT)

    async def test_outbox_history_recovery_does_not_resurrect_recalled_user_text(self):
        self.add_turn(assistant=None)
        assistant_id = self.new_id()
        digest = "d" * 64
        receipt_result = {"ok": True, "message_id": assistant_id,
                          "user_message_id": MESSAGE, "mode": "hybrid",
                          "emotion": "neutral", "text": "迟到的回复"}
        dr.commit(self.identity, "hybrid", "迟到的回复", "recall-outbox-1", digest,
                  receipt_result, valid_reply=True,
                  history_turn=[
                      {"role": "user", "content": TEXT,
                       "meta": {"desktop_message_id": MESSAGE}},
                      {"role": "assistant", "content": "迟到的回复",
                       "meta": {"desktop_message_id": assistant_id}},
                  ])
        self.assertTrue((await self.call())["ok"])
        dr.recover_history(SCOPE, "recall-outbox-1", digest)
        rows = chatlog.recent(SCOPE, limit=100, for_model=False, include_meta=True,
                              include_recalled=True)
        user = next(row for row in rows if (row.get("meta") or {}).get("desktop_message_id") == MESSAGE)
        self.assertEqual(user["content"], "")
        self.assertNotIn(TEXT, [row["content"] for row in rows])
        self.assertEqual([row["content"] for row in rows if row["role"] == "assistant"],
                         ["迟到的回复"])

    async def test_clear_removes_edit_journal_and_revokes_pending_outbox(self):
        self.add_turn(assistant=None)
        assistant_id = self.new_id()
        digest = "e" * 64
        receipt_result = {"ok": True, "message_id": assistant_id,
                          "user_message_id": MESSAGE, "mode": "hybrid",
                          "emotion": "neutral", "text": "清空后的迟到回复"}
        dr.commit(self.identity, "hybrid", "清空后的迟到回复", "recall-clear-outbox", digest,
                  receipt_result, valid_reply=True,
                  history_turn=[
                      {"role": "user", "content": TEXT,
                       "meta": {"desktop_message_id": MESSAGE}},
                      {"role": "assistant", "content": "清空后的迟到回复",
                       "meta": {"desktop_message_id": assistant_id}},
                  ])
        self.assertTrue((await self.call())["ok"])
        self.assertIn("desktop_recall_edits", chatlog._load()[SCOPE])
        chatlog.clear(SCOPE)
        self.assertNotIn("desktop_recall_edits", chatlog._load().get(SCOPE) or {})
        dr.recover_history(SCOPE, "recall-clear-outbox", digest)
        self.assertEqual(chatlog.recent(SCOPE, for_model=False, include_recalled=True), [])

        missing = await self.call()
        self.assertEqual(missing.status_code, 404)

    async def test_natural_memory_and_memory_source_cannot_read_recalled_row(self):
        source_proof = "eligible:" + "f" * 32
        self.add_turn(user_meta={"desktop_memory_source": source_proof})
        chatlog.append(SCOPE, "assistant", "收到。", meta={
            "desktop_message_id": self.new_id(), "desktop_memory_source": source_proof})
        chatlog.flush()
        self.assertIsNotNone(dm._source(SCOPE, MESSAGE))
        self.assertTrue((await self.call())["ok"])
        self.assertIsNone(dm._source(SCOPE, MESSAGE))

        snapshot = natural.capture(self.identity, "下一句普通聊天", "1" * 32, "2" * 32,
                                   started_at=time.monotonic(), input_at=time.time())
        self.assertFalse(any(source.message_id == MESSAGE
                             for source in snapshot.context.sources))

    async def test_pending_natural_memory_cannot_confirm_from_recalled_row(self):
        async def proposing(chat_request):
            payload = json.loads(chat_request.text)
            return ChatResponse(natural_envelope(payload), "desktop", SCOPE)

        with patch.object(self.app, "_CHAT_SERVICE",
                          SimpleNamespace(generate=proposing)):
            sent = await self.app._send_chat(Request({
                "persona_id": A, "mode": "hybrid", "text": FACT,
                "request_id": "natural-recall-source"}))
        self.assertIn("memory_proposal", sent)
        proposal_id = sent["memory_proposal"]["id"]
        message_id = sent["user_message_id"]
        self.assertTrue((await self.call(message_id))["ok"])
        response = await self.app._respond_natural_memory(Request({
            "persona_id": A, "proposal_id": proposal_id, "confirmed": True}))
        self.assertEqual(response.status_code, 409)
        self.assertEqual(memory.facts(SCOPE, A), [])

    async def test_recall_does_not_erase_confirmed_memory_or_relationship(self):
        fact = self.mutate(text="我喜欢蓝色狐狸并已确认")
        self.add_turn()
        relation_before = copy.deepcopy(relation._load())
        memory_before = copy.deepcopy(memory._load())
        result = await self.call()
        self.assertTrue(result["ok"])
        self.assertEqual(relation._load(), relation_before)
        self.assertEqual(memory._load(), memory_before)
        self.assertTrue(next(row for row in memory._load()["facts"] if row["id"] == fact["id"])["active"])

    async def test_clear_after_recall_blocks_late_outbox_even_with_feature_off(self):
        with patch.object(config, "DESKTOP_MEMORY_INTENT_ENABLED", False):
            self.add_turn(assistant=None)
            assistant_id = self.new_id()
            digest = "c" * 64
            receipt_result = {"ok": True, "message_id": assistant_id,
                              "user_message_id": MESSAGE, "mode": "hybrid",
                              "emotion": "neutral", "text": "默认关闭时的迟到回复"}
            dr.commit(self.identity, "hybrid", "默认关闭时的迟到回复",
                      "recall-clear-off-outbox", digest, receipt_result, valid_reply=True,
                      history_turn=[
                          {"role": "user", "content": TEXT,
                           "meta": {"desktop_message_id": MESSAGE}},
                          {"role": "assistant", "content": "默认关闭时的迟到回复",
                           "meta": {"desktop_message_id": assistant_id}},
                      ])
            self.assertTrue((await self.call())["ok"])
            chatlog.clear(SCOPE)
            slot = chatlog._load().get(SCOPE) or {}
            self.assertNotIn("desktop_recall_edits", slot)
            self.assertIn(MESSAGE, slot.get(chatlog.RECALL_TOMBSTONE_SLOT, {}))
            dr.recover_history(SCOPE, "recall-clear-off-outbox", digest)
            rows = chatlog.recent(SCOPE, for_model=False, include_recalled=True,
                                  include_meta=True)
            self.assertFalse(any(row["role"] == "user" for row in rows))
            self.assertNotIn(TEXT, [row["content"] for row in rows])
            self.assertEqual([row["content"] for row in rows if row["role"] == "assistant"],
                             ["默认关闭时的迟到回复"])

    async def test_disconnected_recall_does_not_write(self):
        self.add_turn()
        before = copy.deepcopy(chatlog._load())
        response = await self.app._recall_chat(self.request(disconnected=True))
        self.assertEqual(response.status_code, 499)
        self.assertEqual(chatlog._load(), before)


if __name__ == "__main__":
    unittest.main()
