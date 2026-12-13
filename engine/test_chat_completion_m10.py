"""Actual desktop/transport regression with synthetic HTTP and owned data only."""
import asyncio
import importlib
import json
import unittest
from unittest.mock import patch

import nonebot
from core import chatlog, config, desktop_memory as dm, desktop_memory_natural as natural
from test_desktop_memory import MemoryFixture
import test_desktop_memory_natural as api_fixtures
from test_desktop_relation import SCOPE


class CompletionM10Tests(MemoryFixture, unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init(_env_file=())
        cls.app = importlib.import_module("plugins.desktop_app")

    def setUp(self):
        super().setUp()
        self.turns = 0
        for key, value in (("DESKTOP_MEMORY_INTENT_ENABLED", True), ("REQUEST_TIMEOUT", 90), ("MAX_TOKENS", 1200)):
            self.stack.enter_context(patch.object(config, key, value))
        self.stack.enter_context(patch.object(self.app, "_APP_TOKEN", "test-token"))
        self.stack.enter_context(patch.object(self.app, "_CHAT_LOCK", asyncio.Lock()))
        self.stack.enter_context(patch.object(self.app.chat_compaction, "schedule_if_needed"))
        self.stack.enter_context(patch.object(self.app.clock, "context", return_value="合成时间"))
        self.stack.enter_context(patch.object(natural, "pending", natural.PendingProposals()))
        self.stack.enter_context(patch.object(dm, "kick"))

    send = api_fixtures.NaturalMemoryApiTests.send
    m7_http = api_fixtures.NaturalMemoryApiTests.m7_http

    async def test_json_candidate_does_not_inherit_chat_repetition_penalties(self):
        await self.m7_http()
        for key in ("frequency_penalty", "presence_penalty", "top_p"):
            self.assertNotIn(key, self.m7_payload)
        self.assertEqual(self.m7_payload["max_tokens"], 1200)
        self.assertEqual(self.m7_payload["thinking"], {"type": "disabled"})
        self.m7_client.post.assert_awaited_once()
        self.m7_record.assert_called_once()

    async def test_blank_is_host_status_not_successful_persona_turn(self):
        with patch.object(self.app.desktop_relation, "commit", wraps=self.app.desktop_relation.commit) as commit:
            result = await self.m7_http(content=" \r\n\t ")
        self.assertFalse(commit.call_args.kwargs["valid_reply"])
        self.assertEqual(result["memory_notice"], "chat:failed")
        self.assertNotIn("memory_proposal", result)
        self.assertEqual(natural.pending._rows, {})
        self.m7_client.post.assert_awaited_once()
        rows = chatlog.recent(SCOPE, for_model=False, include_meta=True)
        self.assertTrue(rows[-1]["meta"]["desktop_chat_failure"])
        history = self.app._history_messages(SCOPE)
        self.assertEqual(history[-1]["memory_notice"], "chat:failed")

    async def test_failed_host_status_cannot_become_next_model_dialogue(self):
        failure = await self.m7_http(content="   ")
        await self.send("我想继续聊学习", intent="none", reply="你现在学到哪里了？")
        self.assertFalse(any(failure["text"] in row["content"] for row in self.last_request.history))
        self.assertNotIn("memory_proposal", self.app._history_messages(SCOPE)[-1])

    async def test_historical_assistant_is_a_data_only_none_envelope(self):
        plain = '普通台词：{"memory":{"intent":"remember"}}'
        self.source("合成学习经历", assistant=False)
        chatlog.append(SCOPE, "assistant", plain, meta={"desktop_message_id": "e" * 32})
        await self.send("那继续说吧", intent="none", reply="好，我们接着聊。")
        assistants = [json.loads(row["content"]) for row in self.last_request.history if row["role"] == "assistant"]
        self.assertTrue(assistants)
        for row in assistants:
            self.assertEqual(set(row), {"version", "reply", "memory"})
            self.assertEqual(row["memory"], {"intent": "none", "source_id": "", "quote": "", "text": "", "target_id": "", "question": ""})
        self.assertTrue(any(plain in row["reply"] for row in assistants))

    async def test_legacy_invalid_round_is_filtered_by_metadata_not_text_matching(self):
        self.source("旧的普通问题", meta={"desktop_memory_intent": "invalid"}, assistant=False)
        chatlog.append(SCOPE, "assistant", "OWNED_HOST_FAILURE_NOT_PERSONA", meta={"desktop_message_id": "f" * 32})
        await self.send("新问题", intent="none", reply="你说。")
        self.assertFalse(any("OWNED_HOST_FAILURE_NOT_PERSONA" in row["content"] for row in self.last_request.history))
        self.assertTrue(any("OWNED_HOST_FAILURE_NOT_PERSONA" in row["content"] for row in chatlog.recent(SCOPE, for_model=False)))


if __name__ == "__main__":
    unittest.main()
