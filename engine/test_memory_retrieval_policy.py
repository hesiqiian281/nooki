"""B5 synthetic scope/relevance/budget/usage and actual chat integration tests."""
import asyncio
import copy
import importlib
import json
import time
import unittest
from unittest.mock import AsyncMock, patch

import nonebot
from core import desktop_recall as recall, desktop_memory as dm, desktop_relation as dr
from core import config, memory, jsonstore
from core.chat_service import ChatResponse
from test_desktop_relation import Fixture, Request, A, B, SCOPE

NOW = 1800000000


class RecallFixture(Fixture):
    def fact(self, text="我喜欢咖啡", **kwargs):
        row = {"id": f"m_{len(memory._cache['facts']) + 1:010x}", "scope": SCOPE, "persona": A,
            "text": text, "active": True, "source": "manual", "created": NOW, "updated": NOW,
            "hits": 0, "strength": .65, "confidence": .95, "memory_type": memory.infer_type(text), **kwargs}
        memory._cache["facts"].append(row)
        return row

    def select(self, text="咖啡", recent=(), **kwargs):
        return recall.select(self.identity, text, recent, now=NOW, **kwargs)

    def mutate(self, action, row, **kwargs):
        return dm.mutate(self.identity, {"action": action, "id": row["id"], "confirmed": True,
            "request_id": "a" * 32, "revision": dm.view(self.identity)["revision"], **kwargs})


class RetrievalTests(RecallFixture, unittest.TestCase):
    def test_fresh_strong_confirmed_unrelated_has_no_admission(self):
        self.fact("我喜欢咖啡", strength=1, confidence=1, important=False)
        result = self.select("如何修理打印机")
        self.assertEqual(result["items"], [])
        self.assertEqual(result["report"]["counts"]["irrelevant"], 1)

    def test_generic_preference_words_not_a_topic(self):
        self.fact("我喜欢咖啡")
        self.assertEqual(self.select("你喜欢什么？")["items"], [])

    def test_exact_and_local_synonyms_with_no_embedding(self):
        row = self.fact()
        for text in ("咖啡", "What about coffee?", "推荐咖啡"):
            self.assertEqual(self.select(text)["report"]["injected_ids"], [row["id"]])
        self.fact("我喜欢写代码")
        self.assertIn("编程", recall.tokens("coding"))

    def test_scope_role_and_legacy_alias_filter_before_scoring(self):
        own = self.fact()
        self.fact(persona="小鲸")  # noqa: F841 —— patch 本身才是断言对象，绑定名这个用例用不到
        self.fact(scope=dm.SHARED, persona="")  # noqa: F841 —— patch 本身才是断言对象，绑定名这个用例用不到
        self.fact(scope="global", persona="")  # noqa: F841 —— patch 本身才是断言对象，绑定名这个用例用不到
        self.fact(persona=B)
        self.fact(scope="private:123")
        self.fact(scope="global", persona=B, important=True)
        self.assertEqual(set(self.select()["report"]["injected_ids"]), {own["id"]})  # same text dedup
        self.assertEqual(self.select()["report"]["counts"]["eligible"], 4)
        self.assertNotIn(B, json.dumps(self.select()["report"]))

    def test_active_negative_not_superseded_positive(self):
        self.fact("我喜欢咖啡", active=False)
        row = self.fact("我不喜欢咖啡")
        result = self.select()
        self.assertEqual(result["report"]["injected_ids"], [row["id"]])
        self.assertIn("我不喜欢咖啡", result["related"])

    def test_expired_pending_dismissed_and_bad_expiry_are_excluded(self):
        for kwargs in ({"expires_at": NOW - 1}, {"expires_at": "bad"}, {"review_status": "pending"}, {"review_status": "dismissed"}, {"active": False}):
            self.fact(**kwargs)
        self.assertEqual(self.select()["items"], [])
        # Inactive rows are already excluded by the authoritative scope filter.
        self.assertEqual(self.select()["report"]["counts"]["invalid"], 4)

    def test_nan_metadata_never_creates_nan_scores(self):
        self.fact(confidence=float('nan'), strength="bad", updated=float('inf'))
        self.assertEqual(len(self.select()["items"]), 1)

    def test_short_followup_uses_one_recent_user_topic_only(self):
        row = self.fact()
        self.fact("我喜欢电影")
        recent = [{"role": "user", "content": "聊电影", "ts": NOW - 50},
                  {"role": "user", "content": "聊咖啡", "ts": NOW - 10, "meta": {"desktop_message_id": "b" * 32}},
                  {"role": "assistant", "content": "聊电影", "ts": NOW - 5}]
        result = self.select("那个呢？", recent)
        self.assertEqual(result["report"]["injected_ids"], [row["id"]])
        self.assertEqual(result["report"]["recent_source_ids"], ["b" * 32])
        self.assertEqual(self.select("打印机故障", recent)["items"], [])

    def test_recent_context_expired_future_quote_media_command_disallowed(self):
        self.fact()
        for extra in ({"ts": NOW - 1801}, {"ts": NOW + 1}, {"meta": {"desktop_quote_id": "a"}},
                      {"meta": {"desktop_attachment_ids": "a"}}, {"meta": {"desktop_media_ids": "a"}}, {"meta": {"desktop_memory_command": True}}):
            result = self.select("那个呢", [{"role": "user", "content": "咖啡", "ts": NOW - 1, **extra}])
            self.assertEqual(result["items"], [])
        self.assertEqual(self.select("那个呢", [{"role": "user", "content": "咖啡", "ts": NOW - 1}], allow_recent=False)["items"], [])

    def test_pin_separate_budget_and_explicit_only(self):
        pin = self.fact("我叫小明", desktop_pinned=True)
        self.fact("我喜欢单车", important=True, source="auto")
        rel = self.fact()
        result = self.select()
        self.assertIn("我叫小明", result["pinned"])
        self.assertNotIn("单车", result["pinned"] + result["related"])
        self.assertEqual(set(result["report"]["injected_ids"]), {pin["id"], rel["id"]})

    def test_manual_old_important_pin_and_explicit_unpin(self):
        row = self.fact("我的背景", important=True)
        self.assertIn(row["id"], self.select("打印机")["report"]["injected_ids"])
        self.mutate("unpin", row)
        self.assertEqual(self.select("打印机")["items"], [])

    def test_pin_requires_confirmation_ownership_and_no_scope_widening(self):
        row = self.fact()
        with self.assertRaises(ValueError):
            self.mutate("pin", row, confirmed=False)
        self.mutate("pin", row)
        self.assertEqual(row["scope"], SCOPE)
        self.assertTrue(memory._cache["facts"][0]["desktop_pinned"])
        foreign = self.fact(persona=B)
        with self.assertRaises(ValueError):
            self.mutate("pin", foreign, request_id="b" * 32)

    def test_long_fact_is_not_partially_injected_small_fact_still_fits(self):
        big = self.fact("我喜欢咖啡" + "但不喝加糖的" * 100)
        small = self.fact("我喝咖啡不加糖")
        result = self.select(budgets={"related": 100})
        self.assertEqual(result["report"]["injected_ids"], [small["id"]])
        self.assertEqual(next(row for row in result["report"]["candidates"] if row["id"] == big["id"])["status"], "budget")
        self.assertLessEqual(len(result["related"]), 100)

    def test_actual_list_deduplicates_pinned_and_related(self):
        row = self.fact(desktop_pinned=True)
        self.fact()
        result = self.select()
        self.assertEqual(result["report"]["injected_ids"], [row["id"]])
        self.assertEqual(result["report"]["counts"]["duplicate"], 1)

    def test_read_only_and_report_contains_no_raw_query_or_fact(self):
        self.fact("我喜欢咖啡但不加糖")
        before = copy.deepcopy(memory._cache)
        result = self.select("咖啡用我的私人配方")
        self.assertEqual(memory._cache, before)
        report = json.dumps(result["report"], ensure_ascii=False)
        self.assertNotIn("私人配方", report)
        self.assertNotIn("不加糖", report)

    def test_count_limit_covers_every_injected_id(self):
        for index in range(100):
            self.fact(f"咖啡{index}", desktop_pinned=True)
        result = self.select()
        ids = {row["id"] for row in result["report"]["candidates"] if row["status"] == "injected"}
        self.assertEqual(ids, set(result["report"]["injected_ids"]))
        self.assertEqual(result["report"]["counts"]["rank_limit"], 76)

    def test_total_switch_and_non_desktop_fail_closed(self):
        self.fact(desktop_pinned=True)
        with patch.object(config, "MEMORY_ENABLED", False):
            self.assertEqual(self.select()["items"], [])
        with self.assertRaises(ValueError):
            recall.select(dr.Identity("private:123", A, "", (A,), {}), "咖啡")

    def test_existing_memory_character_and_count_settings_are_respected(self):
        self.fact("置顶背景", desktop_pinned=True)
        for index in range(5):
            self.fact(f"咖啡偏好{index}")
        with patch.object(config, "MEMORY_INJECT_CHARS", 200), patch.object(config, "MEMORY_MAX_INJECT", 1):
            result = self.select()
            self.assertLessEqual(len(result["pinned"]) + len(result["related"]), 200)
            self.assertEqual(sum(row["block"] == "related" and row["status"] == "injected" for row in result["report"]["candidates"]), 1)
            self.assertTrue(any(row["status"] == "item_limit" for row in result["report"]["candidates"]))
        with patch.object(config, "MEMORY_INJECT_CHARS", 0):
            self.assertEqual(self.select()["items"], [])


class BudgetUsageTests(RecallFixture, unittest.TestCase):
    def test_every_block_is_bounded_and_style_gate_remains_last(self):
        result = self.select()
        raw = "长文本" * 10000
        system = recall.assemble(self.identity, "基底" + __import__('core.prompt', fromlist=['_STYLE_GATE'])._STYLE_GATE,
            result, summary=raw, relation_parts={"relation": raw, "stage": raw, "behavior": raw}, examples=raw)
        from core import prompt
        self.assertTrue(system.endswith(prompt._STYLE_GATE))
        for key, block in result["report"]["blocks"].items():
            self.assertLessEqual(block["chars"], recall.BUDGETS[key])
        self.assertLessEqual(len(system), recall.SYSTEM_MAX)
        self.assertEqual(len(recall.clip(raw, 5)), 5)

    def test_large_base_rejected_not_silently_losing_guard(self):
        with self.assertRaises(ValueError):
            recall.assemble(self.identity, "x" * 20001, self.select())

    def test_later_budget_change_does_not_truncate_an_admitted_fact(self):
        row = self.fact("我喜欢咖啡但不加糖")
        result = self.select()
        with patch.object(config, "MEMORY_INJECT_CHARS", 0):
            system = recall.assemble(self.identity, "基底", result)
        self.assertIn(row["text"], system)
        self.assertEqual(result["report"]["injected_ids"], [row["id"]])

    def test_history_clear_removes_latest_diagnostic_without_erasing_replay_receipt(self):
        self.fact(); result = self.select()
        recall.record_used(self.identity, "req", result["report"], now=NOW)
        dm.on_history_clear(SCOPE)
        self.assertIsNone(dm.view(self.identity)["recall"])
        self.assertEqual(len(memory._cache["desktop_memory"]["recall_usage"]), 1)

    def test_identity_read_keeps_core_before_examples_and_no_stored_change(self):
        self.identity.card["card"].update(identity="本体身份", voice="稳定声线", examples=[{"user": "x" * 6000, "her": "y"}])
        before = copy.deepcopy(self.identity.card)
        text = recall.identity_text(self.identity)
        self.assertIn("本体身份", text)
        self.assertIn("稳定声线", text)
        self.assertNotIn("x" * 6000, text)
        self.assertEqual(self.identity.card, before)

    def test_only_injected_success_statistics_and_replay_after_reload(self):
        small = self.fact()
        big = self.fact("咖啡" + "很长" * 500)
        result = self.select(budgets={"related": 100})
        report = recall.record_used(self.identity, "req", result["report"], now=NOW)
        self.assertEqual(report["used_ids"], [small["id"]])
        memory.reload()
        again = recall.record_used(self.identity, "req", result["report"], now=NOW + 1)
        self.assertEqual(again, report)
        rows = {row["id"]: row for row in memory._cache["facts"]}
        self.assertEqual(rows[small["id"]]["hits"], 1)
        self.assertEqual(rows[big["id"]]["hits"], 0)

    def test_failed_save_keeps_counters_cache_and_can_recover(self):
        self.fact()  # noqa: F841 —— patch 本身才是断言对象，绑定名这个用例用不到
        result = self.select()
        before = copy.deepcopy(memory._cache)
        with patch.object(jsonstore, "dump", side_effect=OSError('locked')), self.assertRaises(OSError):
            recall.record_used(self.identity, "req", result["report"], now=NOW)
        self.assertEqual(memory._cache, before)
        recall.record_used(self.identity, "req", result["report"], now=NOW)
        self.assertEqual(memory._cache["facts"][0]["hits"], 1)

    def test_deleted_edited_moved_or_disabled_after_generation_not_strengthened(self):
        for change in ({"active": False}, {"text": "我不喝咖啡"}, {"scope": "private:123"}):
            memory._cache = {"facts": []}
            self.fact(); result = self.select()
            memory._cache["facts"][0].update(change)
            report = recall.record_used(self.identity, "req", result["report"], now=NOW)
            self.assertEqual(report["used_ids"], [])
            self.assertEqual(memory._cache["facts"][0]["hits"], 0)
        memory._cache = {"facts": []}; self.fact(); result = self.select()
        with patch.object(config, "MEMORY_ENABLED", False):
            self.assertEqual(recall.record_used(self.identity, "off", result["report"], now=NOW)["used_ids"], [])

    def test_latest_scoped_and_usage_does_not_reset_qq_recall(self):
        self.fact(); memory._RECALL_STATE["qq"] = {"history": [["old"]]}
        recall.record_used(self.identity, "req", self.select()["report"], now=NOW)
        self.assertIn("qq", memory._RECALL_STATE)
        self.assertIsNotNone(dm.view(self.identity)["recall"])
        other = dr.Identity(SCOPE, B, "", (B,), {})
        self.assertIsNone(recall.latest(other, memory._cache["desktop_memory"]))
        with self.assertRaises(ValueError):
            recall.record_used(other, "wrong", self.select()["report"], now=NOW)

    def test_usage_ttl_and_capacity_no_live_receipt_eviction(self):
        self.fact(); result = self.select()
        recall.record_used(self.identity, "one", result["report"], now=NOW)
        with patch.object(recall, "USAGE_MAX", 1), self.assertRaises(ValueError):
            recall.record_used(self.identity, "two", result["report"], now=NOW + 1)
        with patch.object(recall, "USAGE_MAX", 1):
            recall.record_used(self.identity, "three", result["report"], now=NOW + dr.RECEIPT_TTL + 61)
        self.assertEqual(len(memory._cache["desktop_memory"]["recall_usage"]), 1)


class ChatRecallTests(RecallFixture, unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init(); cls.app = importlib.import_module("plugins.desktop_app")

    def setUp(self):
        super().setUp()
        self.stack.enter_context(patch.object(config, "CHATLOG_ENABLED", True))
        self.stack.enter_context(patch.object(self.app, "_APP_TOKEN", "test-token"))
        self.stack.enter_context(patch.object(self.app, "_CHAT_LOCK", asyncio.Lock()))
        self.stack.enter_context(patch.object(self.app.clock, "context", return_value="时间"))
        self.stack.enter_context(patch.object(self.app.chat_compaction, "schedule_if_needed"))
        self.stack.enter_context(patch.object(dm, "kick"))

    async def send(self, text="咖啡", request="b5-req", disconnected=False):
        return await self.app._send_chat(Request({"persona_id": A, "text": text, "mode": "hybrid", "request_id": request}, disconnected=disconnected))

    async def test_actual_model_request_and_accounting_match_budget_not_search_candidates(self):
        now = time.time(); row = self.fact(updated=now, created=now)
        big = self.fact("咖啡" + "很长" * 1000, updated=now, created=now)
        pin = self.fact("我的名字小明", desktop_pinned=True, updated=now, created=now)
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(return_value=ChatResponse("好的", "desktop", SCOPE))) as model:
            result = await self.send()
            again = await self.send()
        self.assertEqual(model.await_count, 1)
        system = model.call_args.args[0].system
        self.assertIn("我的名字小明", system); self.assertIn("我喜欢咖啡", system)
        self.assertNotIn(big["text"], system)
        self.assertEqual(set(result["memory_recall"]["used_ids"]), {row["id"], pin["id"]})
        self.assertEqual(result["memory_recall"], again["memory_recall"])
        self.assertEqual([row["hits"] for row in memory._cache["facts"]], [1, 0, 1])

    async def test_empty_reply_or_cancel_no_usage(self):
        self.fact(updated=time.time())
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(return_value=ChatResponse("", "desktop", SCOPE))):
            result = await self.send()
        self.assertNotIn("memory_recall", result)
        self.assertEqual(memory._cache["facts"][0]["hits"], 0)
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(return_value=ChatResponse("好", "desktop", SCOPE))):
            self.assertEqual((await self.send(request="cancel", disconnected=True)).status_code, 499)
        self.assertEqual(memory._cache["facts"][0]["hits"], 0)

    async def test_model_error_no_usage(self):
        self.fact(updated=time.time())
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(side_effect=RuntimeError('offline'))):
            result = await self.send()
        self.assertFalse(json.loads(result.body)["ok"])
        self.assertEqual(memory._cache["facts"][0]["hits"], 0)

    async def test_oversized_base_reports_actionable_error_without_model_or_usage(self):
        self.fact(updated=time.time())
        with patch.object(config, "SYSTEM_PROMPT", "过长基础提示" * 4000), patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock()) as model:
            result = await self.send()
        self.assertEqual(result.status_code, 413)
        self.assertIn("20000", json.loads(result.body)["error"])
        model.assert_not_awaited()
        self.assertEqual(memory._cache["facts"][0]["hits"], 0)

    async def test_usage_failure_reply_committed_status_recovers_no_double_model(self):
        self.fact(updated=time.time())
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(return_value=ChatResponse("好", "desktop", SCOPE))) as model:
            with patch.object(recall, "record_used", side_effect=OSError('locked')):
                result = await self.send()
            self.assertTrue(result["ok"])
            self.assertEqual(result["memory_recall"]["usage_status"], "unconfirmed")
            status = await self.app._chat_status(Request(query={"persona_id": A, "request_id": "b5-req"}))
            await self.send()
        self.assertEqual(status["result"]["memory_recall"]["usage_status"], "recorded")
        self.assertEqual(model.await_count, 1)
        self.assertEqual(memory._cache["facts"][0]["hits"], 1)

    async def test_explicit_memory_command_not_counted_as_model_injection(self):
        self.fact(updated=time.time(), desktop_pinned=True)
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock()) as model:
            result = await self.send("记住：我喜欢电影")
        model.assert_not_awaited(); self.assertNotIn("memory_recall", result)
        self.assertEqual(memory._cache["facts"][0]["hits"], 0)


if __name__ == '__main__':
    unittest.main()
