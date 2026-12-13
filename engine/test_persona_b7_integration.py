"""Cross-batch acceptance with synthetic files and mocked models only."""
import asyncio
import copy
import importlib
import unittest
from unittest.mock import AsyncMock, patch

import nonebot
from core import chatlog, desktop_memory as dm, desktop_recall as recall
from core import desktop_relation as dr, memory, personas, relation, stage_profiles
from core.chat_service import ChatResponse
from test_desktop_memory import MemoryFixture
from test_desktop_relation import Request, A, B, SCOPE


class IntegratedPersonaTests(MemoryFixture, unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init()
        cls.app = importlib.import_module("plugins.desktop_app")

    def setUp(self):
        super().setUp()
        self.stack.enter_context(patch.object(self.app, "_APP_TOKEN", "test-token"))
        self.stack.enter_context(patch.object(self.app, "_CHAT_LOCK", asyncio.Lock()))
        self.stack.enter_context(patch.object(self.app.chat_compaction, "schedule_if_needed"))
        self.stack.enter_context(patch.object(self.app.clock, "context", return_value="合成时间"))
        self.addAsyncCleanup(dm.shutdown)

    async def send(self, text, request_id, *, persona=A, mode="hybrid"):
        result = await self.app._send_chat(Request({"persona_id": persona, "text": text,
            "request_id": request_id, "mode": mode}))
        self.assertIsInstance(result, dict, getattr(result, "body", b""))
        self.assertTrue(result["ok"])
        return result

    async def test_two_personas_memory_history_growth_and_expression_are_isolated(self):
        saved = self.mutate(text="我不喝咖啡")
        requests = []
        async def model(request):
            requests.append(request)
            return ChatResponse("在呢。[好感变化:+1][表情:开心]", "desktop", request.conversation_id)
        with patch.object(self.app._CHAT_SERVICE, "generate", model):
            first = await self.send("咖啡呢", "b7-a")
            second = await self.send("咖啡呢", "b7-b", persona=B)
        self.assertIn("我不喝咖啡", requests[0].system)
        self.assertNotIn("我不喝咖啡", requests[1].system)
        self.assertEqual(first["memory_recall"]["used_ids"], [saved["id"]])
        self.assertEqual(second["memory_recall"]["used_ids"], [])
        for response, persona in ((first, A), (second, B)):
            self.assertEqual(response["expression_state"]["persona_id"], persona)
            self.assertEqual(response["relationship"]["persona_id"], persona)
            self.assertEqual(response["expression_state"]["emotion"], "joy")
            rows = chatlog.recent(f"desktop:local-user:persona:{persona}", for_model=False, include_meta=True)
            self.assertEqual(len(rows), 2)
            self.assertEqual(rows[-1]["meta"]["desktop_message_id"], response["message_id"])

    async def test_rename_reload_and_replay_preserve_owner_without_duplicate_growth(self):
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(return_value=ChatResponse(
                "好。[好感变化:+2][信任变化:+1]", "desktop", SCOPE))) as model:
            first = await self.send("你好", "b7-replay")
            personas.update(A, name="改名的小鲸")
            for module in (personas, relation, memory, chatlog):
                module.reload()
            second = await self.send("你好", "b7-replay")
        self.assertEqual(model.await_count, 1)
        self.assertEqual(first["message_id"], second["message_id"])
        self.assertEqual(first["expression_state"], second["expression_state"])
        state = dr.snapshot(dr.capture(SCOPE), "hybrid")
        self.assertEqual(state["persona_name"], "改名的小鲸")
        self.assertEqual(state["affection"], first["relationship"]["affection"])
        self.assertEqual(len(chatlog.recent(SCOPE, for_model=False)), 2)

    async def test_explicit_memory_correct_delete_changes_next_prompt_after_reload(self):
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock()) as unused:
            reply = await self.send("记住：我喜欢咖啡", "b7-remember")
        unused.assert_not_awaited()
        self.assertIn("已保存", reply["text"])
        row = dm.view(self.identity)["facts"][0]
        self.mutate("correct", id=row["id"], text="我不喝咖啡")
        memory.reload()
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(return_value=ChatResponse(
                "换成茶吧。", "desktop", SCOPE))) as model:
            await self.send("咖啡呢", "b7-correct")
            self.assertIn("我不喝咖啡", model.call_args.args[0].system)
            self.assertNotIn("我喜欢咖啡", model.call_args.args[0].system)
            self.mutate("delete", id=row["id"])
            memory.reload()
            await self.send("咖啡呢", "b7-delete")
            self.assertNotIn("我不喝咖啡", model.call_args.args[0].system)
        # Old conversation text remains history; deletion promises no recall,
        # not silent rewriting of earlier messages already visible to the user.
        self.assertEqual(recall.select(self.identity, "咖啡")["items"], [])

    async def test_work_request_has_no_growth_extraction_or_affection_permission(self):
        self.mutate("settings", enabled=True, auto_preferences=False)
        before = copy.deepcopy(relation._load())
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(return_value=ChatResponse(
                "可以。[好感变化:+3][表情:开心]", "desktop", SCOPE))):
            result = await self.send("我喜欢咖啡", "b7-work", mode="work")
        self.assertEqual(result["expression_state"]["emotion"], "calm")
        self.assertEqual(result["relationship"]["affection"], 0)
        self.assertEqual(relation._load()["records"], before["records"])
        self.assertEqual(dm.view(self.identity)["jobs"], [])

    async def test_stage_previews_keep_identity_boundaries_and_do_not_mutate_scores(self):
        profile = stage_profiles.blank()
        profile.update(enabled=True, style_id="tsundere", active_stage="high")
        card = copy.deepcopy(self.identity.card)
        card["stage_profile"] = profile
        before = copy.deepcopy(relation._load())
        outputs = [stage_profiles.render(card, mode="hybrid", stage=stage)
            for stage in ("low", "medium", "high")]
        self.assertEqual(len(set(outputs)), 3)
        for output in outputs:
            self.assertIn("不是替换身份", output)
            self.assertIn("不能授权工具", output)
            self.assertIn("不拒绝", output)
        self.assertEqual(relation._load(), before)

    async def test_slow_extractor_does_not_block_chat_and_shutdown_stops_worker(self):
        self.mutate("settings", enabled=True, auto_preferences=False)
        entered, release = asyncio.Event(), asyncio.Event()
        async def extractor(*args, **kwargs):
            entered.set()
            await release.wait()
            return "[]"
        with patch.object(dm.llm_service, "chat_text", extractor), patch.object(
                self.app._CHAT_SERVICE, "generate", AsyncMock(return_value=ChatResponse("收到。", "desktop", SCOPE))):
            response = await asyncio.wait_for(self.send("我喜欢咖啡", "b7-slow"), 3)
            await asyncio.wait_for(entered.wait(), 3)
            self.assertFalse(release.is_set())
            self.assertTrue(response["ok"])
            for _ in range(25):
                dm.kick()
            self.assertEqual(len(dm._workers), 1)
            await dm.shutdown()
        self.assertEqual(len(dm._workers), 0)
        self.assertEqual(dm.view(self.identity)["jobs"][0]["status"], "cancelled")
        self.assertEqual(dm.view(self.identity)["candidates"], [])

    async def test_full_queue_returns_valid_chat_with_warning_not_duplicate_growth(self):
        self.job()
        with patch.object(dm, "MAX_PENDING", 1), patch.object(dm, "kick"), patch.object(
                self.app._CHAT_SERVICE, "generate", AsyncMock(return_value=ChatResponse(
                    "收到。[好感变化:+1]", "desktop", SCOPE))) as model:
            first = await self.send("我喜欢茶", "b7-full")
            second = await self.send("我喜欢茶", "b7-full")
        self.assertIn("未确认入队", first["memory_warning"])
        self.assertEqual(first["message_id"], second["message_id"])
        self.assertEqual(model.await_count, 1)
        self.assertEqual(len(dm.view(self.identity)["jobs"]), 1)

    async def test_failure_and_cancel_do_not_enqueue_memory_or_grow_relationship(self):
        self.mutate("settings", enabled=True, auto_preferences=False)
        before = copy.deepcopy(relation._load())
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(side_effect=RuntimeError("synthetic failure"))):
            failure = await self.app._send_chat(Request({"persona_id": A, "text": "我喜欢咖啡",
                "request_id": "b7-failed", "mode": "hybrid"}))
        self.assertGreaterEqual(failure.status_code, 500)
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(return_value=ChatResponse(
                "好。[好感变化:+3]", "desktop", SCOPE))):
            cancelled = await self.app._send_chat(Request({"persona_id": A, "text": "我喜欢咖啡",
                "request_id": "b7-cancel", "mode": "hybrid"}, disconnected=True))
        self.assertEqual(cancelled.status_code, 499)
        self.assertEqual(relation._load()["records"], before["records"])
        self.assertEqual(dm.view(self.identity)["jobs"], [])
