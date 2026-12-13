"""Isolated B0/B1 regressions: desktop identity, whitelist and durable growth."""
import asyncio
import copy
import importlib
import json
import tempfile
import unittest
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import AsyncMock, patch

import nonebot

from core import chatlog, config, desktop_relation as dr, expression_state, jsonstore
from core import memory, personas, relation, runtime
from core.chat_service import ChatResponse

A = "p_12345678"
B = "p_87654321"
SCOPE = f"desktop:local-user:persona:{A}"


class Request:
    def __init__(self, body=None, *, authorized=True, disconnected=False, query=None):
        self.headers = {"authorization": "Bearer test-token"} if authorized else {}
        self.body = body or {}
        self.query_params = query or {}
        self.disconnected = disconnected

    async def json(self):
        return self.body

    async def is_disconnected(self):
        return self.disconnected


class Fixture:
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.directory = Path(self.stack.enter_context(tempfile.TemporaryDirectory()))
        for module, filename in ((personas, "personas.json"), (relation, "relation.json"),
                                 (memory, "memory.json"), (runtime, "runtime.json"),
                                 (chatlog, "chatlog.json")):
            self.stack.enter_context(patch.object(module, "FILE", self.directory / filename))
            self.stack.enter_context(patch.object(module, "_cache", None))
        self.stack.enter_context(patch.object(config, "DATA_DIR", self.directory))
        self.stack.enter_context(patch.object(config, "MEMORY_ENABLED", True))
        self.stack.enter_context(patch.object(personas, "LEGACY", self.directory / "persona.txt"))
        self.stack.enter_context(patch.object(relation, "_record_index", {}))
        self.stack.enter_context(patch.object(relation, "_record_index_source", None))
        self.stack.enter_context(patch.object(relation, "_record_index_size", -1))
        self.stack.enter_context(patch.object(memory, "_RECALL_STATE", {}))
        self.stack.enter_context(patch.object(chatlog, "_SAVE_TIMER", None))
        self.stack.enter_context(patch.object(chatlog, "_SAVE_PENDING", False))
        self.addCleanup(chatlog.prepare_restore)
        personas._cache = {"current": A, "bindings": {SCOPE: A}, "items": [
            {"id": A, "name": "小鲸", "text": "稳定身份A", "card": {
                "examples": [{"user": "你好", "her": "在呢"}]}},
            {"id": B, "name": "小猫", "text": "稳定身份B"}]}
        runtime._cache = {"relation_default_mode": "companion", "relation_init_a": 0,
                          "relation_init_t": 0, "relation_init_m": 0,
                          "relation_daily_gain": 6, "relation_daily_trust_gain": 6,
                          "relation_max_delta": 3, "relation_inject": True}
        relation._cache = {"records": [], "modes": {}, "group_moods": {}}
        memory._cache = {"facts": []}
        self.identity = dr.capture(SCOPE)

    def commit(self, content="好呀。<好感变化:+1>", mode="hybrid", req="request-1", valid=True):
        return dr.commit(self.identity, mode, content, req, "digest", {
            "ok": True, "text": "好呀。", "mode": mode}, valid_reply=valid)

    def legacy(self, *, name="小鲸", affection=40, trust=20, scope=SCOPE):
        row = {"conv": scope, "persona": name, "user": dr.USER,
               "affection": affection, "trust": trust, "mood": 0,
               "arousal": 25, "history": []}
        relation._cache["records"].append(row)
        return row


class DesktopIdentityTests(Fixture, unittest.TestCase):
    def test_reply_expression_uses_committed_mood_not_generation_start(self):
        runtime._cache["relation_init_m"] = 34
        result = self.commit("好。[心情变化:+3]", req="b6-reply")
        state = result["expression_state"]
        self.assertEqual(state["persona_id"], A)
        self.assertEqual(state["request_id"], "b6-reply")
        self.assertEqual(state["emotion"], "joy")
        self.assertEqual(result["emotion"], state["emotion"])
        self.assertEqual(self.commit(req="b6-reply")["expression_state"], state)

    def test_expression_does_not_update_growth_and_distress_suppresses_happy_face(self):
        result = dr.commit(self.identity, "hybrid", "在呢。[表情: happy]", "b6-sad", "digest",
            {"ok": True, "text": "在呢。", "mode": "hybrid"}, valid_reply=True, user_text="我很难过")
        self.assertEqual(result["expression_state"]["expression"], "sad")
        self.assertEqual(result["relationship"]["affection"], 0)

    def test_capture_freezes_identity_and_rejects_non_desktop_scope(self):
        personas.update(A, name="新名字", text="新正文")
        self.assertEqual(self.identity.name, "小鲸")
        self.assertEqual(self.identity.card["text"], "稳定身份A")
        with self.assertRaises(ValueError):
            dr.capture("group:123")

    def test_memory_filters_role_before_search_and_includes_shared(self):
        memory._cache["facts"] = [
            {"id": "own", "scope": "global", "persona": A, "text": "喜欢咖啡"},
            {"id": "legacy", "scope": "global", "persona": "小鲸", "text": "喜欢咖啡"},
            {"id": "shared", "scope": "global", "persona": "", "text": "喜欢咖啡"},
            {"id": "foreign", "scope": "global", "persona": B, "text": "喜欢咖啡"},
            {"id": "qq", "scope": "group:123", "persona": A, "text": "喜欢咖啡"},
        ]
        hits = memory.search(SCOPE, "咖啡", persona=self.identity.memory_keys)
        self.assertEqual({row["id"] for row in hits}, {"own", "legacy", "shared"})
        self.assertEqual(len(memory.facts(SCOPE, persona=None)), 4)
        self.assertEqual([row["id"] for row in memory.facts(SCOPE, persona=())], ["shared"])

    def test_important_foreign_memory_is_also_excluded(self):
        memory._cache["facts"] = [
            {"id": "foreign", "scope": "global", "persona": B,
             "important": True, "text": "其他角色秘密"},
            {"id": "own", "scope": "global", "persona": A,
             "important": True, "text": "当前角色边界"},
        ]
        block = memory.context(SCOPE, "你好", persona=self.identity.memory_keys)
        self.assertNotIn("其他角色秘密", block)
        self.assertIn("当前角色边界", block)

    def test_rename_preserves_legacy_alias_and_reload(self):
        personas.update(A, name="鲸鲸")
        personas.reload()
        identity = dr.capture(SCOPE)
        self.assertEqual(identity.memory_keys, (A, "鲸鲸", "小鲸"))
        self.assertEqual(identity.persona_id, A)

    def test_name_reuse_or_collision_never_reads_ambiguous_legacy_memory(self):
        personas.update(A, name="鲸鲸")
        personas.update(B, name="小鲸")
        self.assertNotIn("小鲸", dr.capture(SCOPE).memory_keys)
        self.assertNotIn("小鲸", personas.memory_keys(personas.get(B)))

    def test_deleted_name_reuse_cannot_inherit_private_legacy_memory_after_restart(self):
        personas.delete(A)
        personas.update(B, name="小鲸")
        personas.reload()
        keys = personas.memory_keys(personas.get(B))
        self.assertNotIn("小鲸", keys)
        memory._cache["facts"] = [
            {"id": "legacy", "scope": "global", "persona": "小鲸", "text": "旧角色秘密"}]
        self.assertEqual(memory.facts("global", persona=keys), [])

    def test_legacy_name_cannot_alias_another_role_stable_id(self):
        personas.update(A, name=B)
        self.assertNotIn(B, dr.capture(SCOPE).memory_keys)

    def test_malformed_alias_lists_are_ignored_not_guessed(self):
        personas.get(A)["previous_names"] = None
        personas.get(B)["previous_names"] = "小鲸"
        self.assertEqual(dr.capture(SCOPE).memory_keys, (A, "小鲸"))
        personas.update(A, name="鲸鲸")
        self.assertEqual(dr.capture(SCOPE).memory_keys, (A, "鲸鲸", "小鲸"))

    def test_legacy_relation_migrates_with_archive_and_no_qq_change(self):
        original = copy.deepcopy(self.legacy())
        qq = copy.deepcopy(self.legacy(scope="private:123"))
        self.assertEqual(dr.snapshot(self.identity, "hybrid")["migration"], "legacy")
        self.assertFalse(relation.FILE.exists())
        result = self.commit()
        data = json.loads(relation.FILE.read_text(encoding="utf-8"))
        self.assertEqual(result["relationship"]["migration"], "stable")
        self.assertEqual(data["records"][0]["persona"], A)
        self.assertEqual(data["desktop_legacy_records"][0]["record"], original)
        self.assertEqual(data["records"][1], qq)
        relation.reload()
        self.assertEqual(dr.snapshot(dr.capture(SCOPE), "hybrid")["affection"], 41)

    def test_conflicting_legacy_relations_are_not_merged(self):
        self.legacy()
        self.legacy(name="旧鲸")
        personas.get(A)["previous_names"] = ["旧鲸"]
        self.identity = dr.capture(SCOPE)
        original = copy.deepcopy(relation._cache["records"])
        result = self.commit()
        self.assertFalse(result["relationship"]["enabled"])
        self.assertEqual(result["relationship"]["migration"], "ambiguous")
        self.assertEqual(relation._cache["records"], original)

    def test_deleted_selected_role_is_not_silently_replaced_in_frozen_reply(self):
        personas.delete(A)
        result = self.commit()
        self.assertEqual(result["relationship"]["persona_id"], A)
        self.assertEqual(result["relationship"]["persona_name"], "小鲸")
        self.assertNotEqual(result["relationship"]["persona_id"], B)

    def test_default_channel_pins_first_completed_identity_even_in_work_mode(self):
        identity = dr.capture("desktop:local-user")
        dr.commit(identity, "work", "回复", "default-1", "digest",
                  {"ok": True, "text": "回复"}, valid_reply=True)
        personas.set_current(B)
        relation.reload()
        self.assertEqual(dr.capture("desktop:local-user").persona_id, A)
        self.assertEqual(relation._load()["records"], [])

    def test_deleted_default_owner_is_not_replaced_with_another_role(self):
        identity = dr.capture("desktop:local-user")
        dr.commit(identity, "hybrid", "回复", "default-1", "digest",
                  {"ok": True, "text": "回复"}, valid_reply=True)
        personas.delete(A)
        personas.set_current(B)
        with self.assertRaises(ValueError):
            dr.capture("desktop:local-user")


class DesktopGrowthTests(Fixture, unittest.TestCase):
    def test_whitelist_suffix_only_and_duplicate_axis_not_added(self):
        self.assertEqual(dr.parse_deltas("例子<好感变化:+2>不是提议"), {})
        self.assertEqual(dr.parse_deltas("正文。[提醒: x]<好感变化:+99><好感变化:+3>"
                                        "【信任变化：-2】＜心情变化：+1＞"),
                         {"affection": 3, "trust": -2, "mood": 1})
        self.assertEqual(dr.parse_deltas("正文<好感变化:NaN><信任变化:1.5>"), {})

    def test_daily_caps_single_step_and_nonlinear_affection(self):
        for index in range(4):
            self.commit("正文<好感变化:+99><信任变化:+99>", req=f"r{index}")
        state = dr.snapshot(self.identity, "hybrid")
        self.assertEqual((state["affection"], state["trust"]), (6, 6))
        row = relation._cache["records"][0]
        row["affection"] = 90
        row["gain_today"] = 0
        result = self.commit("正文<好感变化:+3>", req="high")
        self.assertEqual(result["relationship"]["affection"], 91)

    def test_modes_and_off_switch_preserve_values(self):
        for mode in ("work", "companion", "hybrid"):
            dr.set_tracking(self.identity, False)
            self.commit(mode=mode, req=mode)
        self.assertEqual(relation._cache["records"], [])
        dr.set_tracking(self.identity, True)
        result = self.commit(mode="work", req="work-again")
        self.assertFalse(result["relationship"]["enabled"])
        self.assertEqual(result["emotion"], "calm")
        self.assertEqual(relation._cache["records"], [])

    def test_global_off_and_configured_role_mode_cannot_be_bypassed(self):
        runtime._cache["feature.relation"] = False
        self.commit(req="off")
        runtime._cache["feature.relation"] = True
        relation._cache["modes"][relation.key_of("*", A, "")] = "work"
        self.commit(req="work")
        self.assertEqual(relation._cache["records"], [])

    def test_injection_disabled_can_track_without_mood_presentation(self):
        runtime._cache["relation_inject"] = False
        result = self.commit("正文<心情变化:+3><好感变化:+1>")
        self.assertEqual(result["relationship"]["mood"], 3)
        self.assertFalse(result["relationship"]["injected"])
        self.assertEqual(result["emotion"], "neutral")
        self.assertNotIn("【当前桌面关系", dr.context(self.identity, "hybrid", "你好", []))

    def test_empty_reply_cannot_grow_and_no_marker_does_not_add_affection(self):
        self.commit("<好感变化:+3>", valid=False)
        self.assertEqual(relation._cache["records"], [])
        self.commit("普通回复", req="plain")
        self.assertEqual(dr.snapshot(self.identity, "hybrid")["affection"], 0)

    def test_snapshot_context_are_read_only_and_share_frozen_identity(self):
        before = copy.deepcopy(relation._cache)
        text = dr.context(self.identity, "hybrid", "你好", [])
        self.assertIn("仅本角色、本会话", text)
        self.assertIn("关系提议白名单", text)
        self.assertEqual(relation._cache, before)
        self.assertFalse(relation.FILE.exists())

    def test_pending_history_survives_receipt_expiry_and_new_commit(self):
        self.commit()
        key = dr.request_key(SCOPE, "request-1")
        row = relation._cache["desktop_receipts"][key]
        row.update(expires=0, history_done=False,
                   history_turn=[{"role": "user", "content": "未落地的历史", "meta": {}}])
        self.commit(req="request-2")
        self.assertIn(key, relation._cache["desktop_receipts"])

    def test_full_pending_history_journal_rejects_without_losing_old_turns(self):
        relation._cache["desktop_receipts"] = {str(i): {
            "expires": 0, "history_done": False, "history_turn": [{"content": "pending"}]
        } for i in range(dr.MAX_RECEIPTS)}
        original = copy.deepcopy(relation._cache)
        with self.assertRaises(RuntimeError):
            self.commit()
        self.assertEqual(relation._cache, original)

    def test_retry_after_reload_returns_original_without_second_growth(self):
        first = self.commit()
        relation.reload()
        second = self.commit(content="另一回复<好感变化:+3>")
        self.assertEqual(first, second)
        self.assertEqual(dr.snapshot(self.identity, "hybrid")["affection"], 1)
        self.assertEqual(len(relation.history(SCOPE, A, dr.USER)), 1)

    def test_request_fingerprint_conflict_and_expiry_do_not_apply(self):
        self.commit()
        with self.assertRaises(dr.RequestConflict):
            dr.completed(SCOPE, "request-1", "changed")
        with patch.object(dr.time, "time", return_value=time_after_receipt()):
            with self.assertRaises(dr.RequestConflict):
                dr.completed(SCOPE, "request-1", "digest")
        self.assertEqual(dr.snapshot(self.identity, "hybrid")["affection"], 1)

    def test_storage_failure_rolls_back_cache_and_legacy_migration(self):
        self.legacy()
        before = copy.deepcopy(relation._cache)
        with patch.object(jsonstore, "dump", side_effect=OSError("locked")):
            with self.assertRaises(OSError):
                self.commit()
        self.assertEqual(relation._cache, before)
        self.assertIsNone(dr.completed(SCOPE, "request-1", "digest"))

    def test_tracking_failure_is_not_reported_as_saved(self):
        with patch.object(jsonstore, "dump", side_effect=OSError("locked")):
            with self.assertRaises(OSError):
                dr.set_tracking(self.identity, False)
        self.assertTrue(dr.snapshot(self.identity, "hybrid")["tracking_enabled"])

    def test_immediate_mood_read_does_not_lose_a_point_or_move_decay_anchor(self):
        row = {"mood": 3, "arousal": 25, "mood_ts": 1000.0}
        self.assertFalse(relation._decay_mood(row, 1000.001))
        self.assertEqual(row["mood"], 3)
        self.assertEqual(row["mood_ts"], 1000.0)
        self.assertTrue(relation._decay_mood(row, 1000.0 + 10800))
        self.assertEqual(row["mood"], 1)

    def test_disabled_chat_history_does_not_persist_reply_body(self):
        with patch.object(config, "CHATLOG_ENABLED", False):
            self.commit(content="非常私密的回复<好感变化:+1>")
        stored = relation.FILE.read_text(encoding="utf-8")
        self.assertNotIn("好呀", stored)
        with self.assertRaises(dr.RequestConflict):
            dr.completed(SCOPE, "request-1", "digest")

    def test_same_request_id_different_role_is_separate(self):
        self.commit()
        other_scope = f"desktop:local-user:persona:{B}"
        personas.bind(other_scope, B, drop_history=False)
        other = dr.capture(other_scope)
        dr.commit(other, "hybrid", "正文<好感变化:+2>", "request-1", "digest",
                  {"ok": True, "text": "猫回复"}, valid_reply=True)
        self.assertEqual(dr.snapshot(self.identity, "hybrid")["affection"], 1)
        self.assertEqual(dr.snapshot(other, "hybrid")["affection"], 2)


def time_after_receipt():
    return max(row["expires"] for row in relation._cache["desktop_receipts"].values()) + 1


class DesktopRelationApiTests(Fixture, unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init()
        cls.app = importlib.import_module("plugins.desktop_app")

    def setUp(self):
        super().setUp()
        self.stack.enter_context(patch.object(self.app, "_APP_TOKEN", "test-token"))
        self.stack.enter_context(patch.object(self.app.clock, "context", return_value="时间上下文"))
        self.stack.enter_context(patch.object(self.app.chat_compaction, "schedule_if_needed"))
        self.stack.enter_context(patch.object(self.app, "_CHAT_LOCK", asyncio.Lock()))
        self.stack.enter_context(patch.object(config, "CHATLOG_ENABLED", True))
        self.service = self.stack.enter_context(patch.object(self.app, "_CHAT_SERVICE"))
        self.service.generate = AsyncMock(return_value=ChatResponse(
            "在呢。<好感变化:+1><信任变化:+1>[记住: 不应保存][提醒: 不应执行]",
            "desktop", SCOPE))
        self.body = {"text": "你好", "persona_id": A, "mode": "hybrid", "request_id": "api-1"}

    async def send(self, **overrides):
        return await self.app._send_chat(Request({**self.body, **overrides}))

    async def test_chat_injects_relation_and_only_commits_whitelist(self):
        # Put forbidden feature markers before the allowed suffix, as instructed.
        self.service.generate.return_value = ChatResponse(
            "在呢。[记住: 禁止保存][提醒: 禁止执行]<好感变化:+1><信任变化:+1>", "desktop", SCOPE)
        with patch.object(memory, "add") as add:
            result = await self.send()
        self.assertTrue(result["ok"])
        self.assertEqual(result["text"], "在呢。")
        self.assertEqual(result["relationship"]["affection"], 1)
        self.assertEqual(result["relationship"]["trust"], 1)
        add.assert_not_called()
        request = self.service.generate.await_args.args[0]
        self.assertIn("稳定身份A", request.system)
        self.assertIn("桌面关系提议白名单", request.system)
        self.assertIn("单独授权", request.system)
        self.assertTrue(request.system.endswith(self.app.prompt._STYLE_GATE))

    async def test_failure_empty_and_disconnect_do_not_grow(self):
        self.service.generate.side_effect = RuntimeError("network")
        self.assertEqual((await self.send()).status_code, 500)
        self.assertEqual(relation._cache["records"], [])
        self.service.generate.side_effect = None
        self.service.generate.return_value = ChatResponse("<好感变化:+3>", "desktop", SCOPE)
        result = await self.send(request_id="empty")
        self.assertTrue(result["ok"])
        self.assertEqual(relation._cache["records"], [])
        self.service.generate.return_value = ChatResponse("回复<好感变化:+3>", "desktop", SCOPE)
        result = await self.app._send_chat(Request({**self.body, "request_id": "cancel"}, disconnected=True))
        self.assertEqual(result.status_code, 499)
        self.assertEqual(relation._cache["records"], [])

    async def test_task_cancellation_no_receipt_or_growth(self):
        self.service.generate.side_effect = asyncio.CancelledError()
        with self.assertRaises(asyncio.CancelledError):
            await self.send()
        self.assertEqual(relation._cache["records"], [])
        self.assertIsNone(dr.completed(SCOPE, "api-1", dr.fingerprint(self.body)))

    async def test_concurrent_retry_restart_and_conflict(self):
        self.service.generate.return_value = ChatResponse("回复<好感变化:+1>", "desktop", SCOPE)
        first, second = await asyncio.gather(self.send(), self.send())
        self.assertEqual(first, second)
        self.service.generate.assert_awaited_once()
        relation.reload()
        third = await self.send()
        self.assertEqual(first, third)
        self.assertEqual((await self.send(text="另一个消息")).status_code, 409)
        self.assertEqual(dr.snapshot(self.identity, "hybrid")["affection"], 1)

    async def test_identity_frozen_when_default_and_name_change_during_generation(self):
        async def generate(request):
            personas.set_current(B)
            personas.update(A, name="新鲸")
            return ChatResponse("回复<好感变化:+1>", "desktop", request.conversation_id)
        self.service.generate.side_effect = generate
        result = await self.send()
        self.assertEqual(result["relationship"]["persona_id"], A)
        self.assertEqual(result["relationship"]["persona_name"], "小鲸")
        self.assertEqual(relation._cache["records"][0]["persona"], A)

    async def test_own_and_shared_memories_only_in_model_prompt(self):
        memory._cache["facts"] = [
            {"id": "a", "scope": "global", "persona": A, "text": "咖啡自己的线索"},
            {"id": "shared", "scope": "global", "persona": "", "text": "咖啡共享资料"},
            {"id": "b", "scope": "global", "persona": B, "text": "咖啡另一角色秘密", "important": True},
        ]
        # B5 requires a real topic match; greetings no longer recall every fact.
        await self.send(text="咖啡")
        system = self.service.generate.await_args.args[0].system
        self.assertIn("自己的线索", system)
        self.assertIn("共享资料", system)
        self.assertNotIn("另一角色秘密", system)

    async def test_toggle_auth_validation_failure_and_restart(self):
        body = {"persona_id": A, "enabled": False, "mode": "hybrid"}
        self.assertEqual((await self.app._set_relation(Request(body, authorized=False))).status_code, 401)
        self.assertEqual((await self.app._set_relation(Request({**body, "enabled": "false"}))).status_code, 400)
        with patch.object(jsonstore, "dump", side_effect=OSError("locked")):
            self.assertEqual((await self.app._set_relation(Request(body))).status_code, 500)
        self.assertTrue(dr.snapshot(self.identity, "hybrid")["tracking_enabled"])
        self.assertTrue((await self.app._set_relation(Request(body)))["ok"])
        relation.reload()
        self.assertFalse(dr.snapshot(self.identity, "hybrid")["tracking_enabled"])

    async def test_history_relation_is_read_only_and_work_mode_is_respected(self):
        result = await self.app._history(Request(query={"persona_id": A, "mode": "work"}))
        self.assertFalse(result["relationship"]["enabled"])
        self.assertFalse(relation.FILE.exists())

    async def test_request_status_is_authenticated_validated_and_scoped(self):
        query = {"persona_id": A, "request_id": "api-1"}
        self.assertEqual((await self.app._chat_status(Request(query=query, authorized=False))).status_code, 401)
        self.assertEqual((await self.app._chat_status(Request(query={**query, "request_id": "bad&value"}))).status_code, 400)
        self.assertEqual((await self.app._chat_status(Request(query=query)))["status"], "unknown")
        await self.send()
        result = await self.app._chat_status(Request(query=query))
        self.assertEqual(result["status"], "completed")
        self.assertEqual((await self.app._chat_status(Request(query={**query, "persona_id": B})))["status"], "unknown")
        self.service.generate.assert_awaited_once()

    async def test_status_query_repairs_history_without_new_growth(self):
        self.service.generate.return_value = ChatResponse("回复<好感变化:+1>", "desktop", SCOPE)
        with patch.object(chatlog, "append", side_effect=OSError("history locked")):
            await self.send()
        relation.reload()
        chatlog.reload()
        status = await self.app._chat_status(Request(query={"persona_id": A, "request_id": "api-1"}))
        self.assertEqual(status["status"], "completed")
        self.assertEqual(len(chatlog.recent(SCOPE)), 2)
        self.assertEqual(dr.snapshot(self.identity, "hybrid")["affection"], 1)
        self.service.generate.assert_awaited_once()

    async def test_status_query_with_history_disabled_does_not_return_reply_body(self):
        with patch.object(config, "CHATLOG_ENABLED", False):
            await self.send()
            status = await self.app._chat_status(Request(query={"persona_id": A, "request_id": "api-1"}))
        self.assertEqual(status, {"ok": True, "status": "completed_without_history"})

    async def test_presentation_reads_same_stable_role(self):
        row = self.legacy(name=A)
        row["mood"] = -40
        row["arousal"] = 20
        self.assertEqual(expression_state.for_scope(SCOPE, "hybrid"), "sad")
        personas.update(A, name="改名")
        self.assertEqual(expression_state.for_scope(SCOPE, "hybrid"), "sad")

    async def test_history_failure_has_recoverable_outbox_without_second_growth(self):
        self.service.generate.return_value = ChatResponse("回复<好感变化:+1>", "desktop", SCOPE)
        with patch.object(chatlog, "append", side_effect=OSError("history locked")):
            first = await self.send()
        self.assertTrue(first["ok"])
        self.assertIn("history_warning", first)
        relation.reload()
        chatlog.reload()
        second = await self.send()
        self.assertTrue(second["ok"])
        self.service.generate.assert_awaited_once()
        rows = chatlog.recent(SCOPE, for_model=False, include_meta=True)
        self.assertEqual(len(rows), 2)
        self.assertEqual(dr.snapshot(self.identity, "hybrid")["affection"], 1)
        await self.send()
        self.assertEqual(len(chatlog.recent(SCOPE)), 2)

    async def test_failure_between_history_write_and_ack_repairs_without_duplicate(self):
        self.service.generate.return_value = ChatResponse("回复<好感变化:+1>", "desktop", SCOPE)
        real_dump = jsonstore.dump
        relation_writes = 0
        def dump(path, value, **kwargs):
            nonlocal relation_writes
            if path == relation.FILE:
                relation_writes += 1
                if relation_writes == 2:
                    raise OSError("ack failed")
            return real_dump(path, value, **kwargs)
        with patch.object(jsonstore, "dump", side_effect=dump):
            first = await self.send()
        self.assertTrue(first["ok"])
        relation.reload()
        chatlog.reload()
        await self.send()
        self.assertEqual(len(chatlog.recent(SCOPE)), 2)
        self.assertEqual(dr.snapshot(self.identity, "hybrid")["affection"], 1)

    async def test_default_desktop_identity_does_not_switch_by_message_keyword(self):
        personas.get(B)["keywords"] = ["你好"]
        identity = dr.capture("desktop:local-user", "你好")
        self.assertEqual(identity.persona_id, A)
