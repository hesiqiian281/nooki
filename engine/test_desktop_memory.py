"""B4 isolated workflow tests; every model call and data location is synthetic."""
import asyncio
import copy
import importlib
import json
import unittest
from unittest.mock import AsyncMock, patch

import nonebot
from core import desktop_memory as dm, memory, config, chatlog, personas, jsonstore
from core import desktop_relation as dr
from core.chat_service import ChatResponse
from test_desktop_relation import Fixture, Request, A, B, SCOPE


class MemoryFixture(Fixture):
    def setUp(self):
        super().setUp()
        self.stack.enter_context(patch.object(config, "CHATLOG_ENABLED", True))
        self.stack.enter_context(patch.object(dm, "_workers", set()))
        self.stack.enter_context(patch.object(dm, "_runner", None))
        self.stack.enter_context(patch.object(dm, "_stopping", False))
        self.number = 0
        personas.bind(f"desktop:local-user:persona:{B}", B, drop_history=False)

    def mutate(self, action="remember", identity=None, **kwargs):
        identity = identity or self.identity
        self.number += 1
        return dm.mutate(identity, {"action": action, "revision": dm.view(identity)["revision"],
            "request_id": f"{self.number:032x}", "confirmed": True, **kwargs})

    def source(self, text="我喜欢咖啡", scope=SCOPE, meta=None, assistant=True):
        self.number += 1
        source, reply = f"{self.number + 100:032x}", f"{self.number + 200:032x}"
        chatlog.append(scope, "user", text, meta={"desktop_message_id": source, **(meta or {})})
        if assistant:
            chatlog.append(scope, "assistant", "收到", meta={"desktop_message_id": reply})
        chatlog.flush()
        return source, reply

    def job(self, text="我喜欢咖啡"):
        self.mutate("settings", enabled=True, auto_preferences=False)
        source, reply = self.source(text)
        self.assertTrue(dm.enqueue(self.identity, source, reply))
        return memory._cache["desktop_memory"]["jobs"][-1]

    def candidates(self, job, **change):
        return json.dumps([{"text": job["text"], "quote": job["text"], "source_id": job["source_id"], "category": memory.infer_type(job["text"]), "confidence": 0.95, **change}], ensure_ascii=False)


class MemoryVetoBoundaryTests(unittest.TestCase):
    def test_unrelated_no_file_or_logging_actions_are_not_memory_vetoes(self):
        for text in ("不要保存文件", "别记录日志", "不要保存这张图片", "不要保存然后帮我打开文件"):
            with self.subTest(text=text):
                self.assertFalse(dm.is_memory_veto(text))
        for text in ("不要保存到长期记忆：我喜欢红茶", "别保存这句话：测试暗号是红色狐狸。", "先别记住这个"):
            with self.subTest(text=text):
                self.assertTrue(dm.is_memory_veto(text))


class MemoryStoreTests(MemoryFixture, unittest.TestCase):
    def test_read_is_pure_and_defaults_off(self):
        before = copy.deepcopy(memory._cache)
        result = dm.view(self.identity)
        self.assertEqual(result["settings"], {"enabled": False, "auto_preferences": False})
        self.assertEqual(memory._cache, before)
        self.assertFalse(memory.FILE.exists())

    def test_save_reload_and_original_source(self):
        result = self.mutate(text="我不喝咖啡")
        memory.reload()
        row = dm.view(self.identity)["facts"][0]
        self.assertEqual(row["id"], result["id"])
        self.assertEqual(row["persona"], A)
        self.assertEqual(row["desktop_provenance"]["origin"], "explicit_user")
        self.assertEqual(row["text"], "我不喝咖啡")

    def test_storage_failure_no_cache_or_success_receipt(self):
        before = copy.deepcopy(memory._cache)
        with patch.object(jsonstore, "dump", side_effect=OSError("locked")), self.assertRaises(OSError):
            self.mutate(text="我喜欢咖啡")
        self.assertEqual(memory._cache, before)

    def test_operation_replay_no_duplicate_and_digest_conflict(self):
        body = {"action": "remember", "revision": 0, "request_id": "a" * 32, "confirmed": True, "text": "我喜欢咖啡"}
        one = dm.mutate(self.identity, body)
        memory.reload()
        two = dm.mutate(self.identity, body)
        self.assertTrue(two["replayed"])
        self.assertEqual(one["id"], two["id"])
        self.assertEqual(len(memory._load()["facts"]), 1)
        with self.assertRaises(dm.Conflict):
            dm.mutate(self.identity, {**body, "text": "我喜欢拿铁"})

    def test_stale_revision_cannot_overwrite(self):
        self.mutate(text="我喜欢咖啡")
        with self.assertRaises(dm.Conflict):
            dm.mutate(self.identity, {"action": "remember", "text": "我喜欢拿铁", "request_id": "f" * 32, "revision": 0, "confirmed": True})

    def test_other_entry_fact_change_detected_even_without_workflow_revision_change(self):
        saved = self.mutate(text="我喜欢咖啡")
        view = dm.view(self.identity)
        memory.update(saved["id"], text="我喜欢茶")
        with self.assertRaises(dm.Conflict):
            dm.mutate(self.identity, {"action": "correct", "id": saved["id"], "text": "我不喝咖啡", "confirmed": True,
                "request_id": "f" * 32, "revision": view["revision"], "facts_revision": view["facts_revision"]})
        self.assertEqual(memory.facts(SCOPE, A)[0]["text"], "我喜欢茶")

    def test_soft_delete_and_replayed_save_do_not_resurrect(self):
        body = {"action": "remember", "revision": 0, "request_id": "a" * 32, "confirmed": True, "text": "我喜欢咖啡"}
        row = dm.mutate(self.identity, body)
        self.mutate("delete", id=row["id"])
        dm.mutate(self.identity, body)
        self.assertEqual(memory.facts(SCOPE, self.identity.memory_keys), [])
        self.assertFalse(dm.view(self.identity)["facts"][0]["active"])

    def test_correct_preserves_revision_and_invalidates_old_preference(self):
        row = self.mutate(text="我喜欢咖啡")
        self.mutate("correct", id=row["id"], text="我不喝咖啡")
        saved = dm.view(self.identity)["facts"][0]
        self.assertEqual(saved["desktop_edits"][0]["text"], "我喜欢咖啡")
        self.assertEqual(saved["text"], "我不喝咖啡")
        self.assertEqual(saved["desktop_revision"], 2)

    def test_cross_role_and_qq_scope_private_isolation(self):
        self.mutate(text="我喜欢咖啡")
        other = dr.capture(f"desktop:local-user:persona:{B}")
        self.assertEqual(dm.view(other)["facts"], [])
        self.assertEqual(memory.facts("private:123", A), [])
        with self.assertRaises(ValueError):
            self.mutate("delete", identity=other, id=dm.view(self.identity)["facts"][0]["id"])

    def test_explicit_share_revoke_and_other_role_read_only(self):
        row = self.mutate(text="我喜欢咖啡")
        with self.assertRaises(ValueError):
            self.mutate("share", id=row["id"])
        self.mutate("share", id=row["id"], share_confirmed=True)
        other = dr.capture(f"desktop:local-user:persona:{B}")
        shared = dm.view(other)["facts"][0]
        self.assertFalse(shared["editable"])
        self.assertEqual(memory.facts(other.scope, other.memory_keys)[0]["id"], row["id"])
        self.assertEqual(memory.facts("private:123", A), [])
        self.mutate("unshare", id=row["id"])
        self.assertEqual(dm.view(other)["facts"], [])

    def test_secret_never_stored_sensitive_requires_separate_private_confirmation(self):
        for text in ("我的密码abc", "我的身份证123456789", "验证码12345"):
            with self.assertRaises(ValueError):
                self.mutate(text=text, sensitive_confirmed=True)
        with self.assertRaises(ValueError):
            self.mutate(text="我的医疗情况需要复查")
        result = self.mutate(text="我的医疗情况需要复查", sensitive_confirmed=True)
        with self.assertRaises(ValueError):
            self.mutate("share", id=result["id"], share_confirmed=True)

    def test_invalid_types_unknown_fields_and_unconfirmed(self):
        for changes in ({"confirmed": False}, {"confirmed": "true"}, {"category": []}, {"action": []}, {"text": "x"}, {"scope": "global"}, {"text": "我喜欢\ud800"}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.mutate(text="我喜欢咖啡", **changes) if "text" not in changes else self.mutate(**changes)

    def test_old_global_and_foreign_private_only_read_not_edit(self):
        memory._cache["facts"] = [{"id": "old", "scope": "global", "persona": A, "text": "旧全局事实"}, {"id": "other", "scope": "global", "persona": B, "text": "其他角色隐私"}]
        view = dm.view(self.identity)
        self.assertEqual(len(view["facts"]), 1)
        self.assertFalse(view["facts"][0]["editable"])
        with self.assertRaises(ValueError):
            self.mutate("correct", id="old", text="不可更改")

    def test_rename_and_deleted_role_preserve_owner(self):
        self.mutate(text="我喜欢咖啡")
        personas.update(A, name="新鲸")
        self.assertEqual(dm.view(dr.capture(SCOPE))["facts"][0]["persona"], A)
        personas.delete(A)
        with self.assertRaises(ValueError):
            dm.view(self.identity)

    def test_command_parser_and_idempotent_replay_after_edit(self):
        self.assertIsNone(dm.parse_command("你说‘记住：内容’是什么意思"))
        self.assertEqual(dm.parse_command("请记住我不喝咖啡"), ("remember", ("我不喝咖啡",)))
        self.assertIsNone(dm.parse_command("记住我喜欢咖啡吗？"))
        one = dm.command(self.identity, "记住：我喜欢咖啡", "cmd1", "a" * 32)
        self.assertEqual(dm.command(self.identity, "记住：我喜欢咖啡", "cmd1", "b" * 32)["id"], one["id"])
        dm.command(self.identity, "纠正：咖啡 => 我不喝咖啡", "cmd2", "c" * 32)
        dm.command(self.identity, "忘记：咖啡", "cmd3", "d" * 32)
        self.assertEqual(memory.facts(SCOPE, self.identity.memory_keys), [])
        self.assertTrue(dm.command(self.identity, "纠正：咖啡 => 我不喝咖啡", "cmd2", "c" * 32)["replayed"])
        with self.assertRaises(dm.Conflict):
            dm.command(self.identity, "记住：我喜欢茶", "cmd1", "a" * 32)

    def test_ambiguous_command_no_mass_delete(self):
        self.mutate(text="我喜欢咖啡")
        self.mutate(text="我喜欢咖啡杯")
        with self.assertRaises(ValueError):
            dm.command(self.identity, "忘记：咖啡", "cmd", "e" * 32)
        self.assertEqual(len(memory.facts(SCOPE, A)), 2)

    def test_capacity_future_format_and_memory_switch(self):
        with patch.object(config, "MEMORY_ENABLED", False), self.assertRaises(ValueError):
            self.mutate(text="我喜欢咖啡")
        with patch.object(config, "MEMORY_MAX_FACTS", 0), self.assertRaises(ValueError):
            self.mutate(text="我喜欢咖啡")
        self.mutate("settings", enabled=True, auto_preferences=False)
        state = memory._cache["desktop_memory"]
        state["receipts"] = {f"full/{index}": {} for index in range(dm.MAX_RECEIPTS)}
        state["jobs"] = [{"id": "f" * 32, "scope": SCOPE, "persona_id": A, "status": "queued"}]
        with self.assertRaises(ValueError):
            self.mutate(text="我喜欢咖啡")
        self.mutate("cancel", id="f" * 32)
        self.assertEqual(memory._cache["desktop_memory"]["jobs"][0]["status"], "cancelled")
        self.mutate("settings", enabled=False, auto_preferences=False)
        self.assertFalse(dm.view(self.identity)["settings"]["enabled"])
        self.assertEqual(len(memory._cache["desktop_memory"]["receipts"]), dm.MAX_RECEIPTS)
        memory._cache["desktop_memory"] = {"version": 99}
        with self.assertRaises(ValueError):
            dm.view(self.identity)
        self.assertEqual(memory._cache["desktop_memory"], {"version": 99})


class NaturalMemoryContentTests(unittest.TestCase):
    def test_clear_content_does_not_require_the_word_i_or_a_colon(self):
        for text, fact in (
            ("帮我记一下明天三点开会", "明天三点开会"),
            ("请你帮我记一下，周五交作业", "周五交作业"),
            ("麻烦你记下来我不喝咖啡", "我不喝咖啡"),
        ):
            with self.subTest(text=text):
                self.assertEqual(dm.parse_command(text), ("remember", (fact,)))
                self.assertFalse(dm.needs_memory_content(text))

    def test_empty_reference_never_borrows_a_fact_from_old_history(self):
        for text in ("帮我记一下", "帮我记一下。", "帮我记一下这个", "帮我记一下我", "帮我记一下刚才那件事"):
            with self.subTest(text=text):
                self.assertIsNone(dm.parse_command(text))
                self.assertTrue(dm.needs_memory_content(text))

    def test_quoted_negated_and_uncertain_requests_are_not_empty_request_authority(self):
        for text in ("他说‘帮我记一下’", "别帮我记一下", "你能帮我记一下吗", "帮我记一下如果明天下雨就不去"):
            with self.subTest(text=text):
                self.assertIsNone(dm.parse_command(text))
                self.assertFalse(dm.needs_memory_content(text))


class MemoryQueueTests(MemoryFixture, unittest.IsolatedAsyncioTestCase):
    async def asyncTearDown(self):
        await dm.shutdown()

    async def test_candidates_not_recalled_until_approved(self):
        job = self.job()
        with patch.object(dm.llm_service, "chat_text", AsyncMock(return_value=self.candidates(job))) as model:
            await dm.run_one(job["id"])
        self.assertEqual(model.await_count, 1)
        self.assertEqual(memory.facts(SCOPE, A), [])
        pending = dm.view(self.identity)["candidates"][0]
        self.mutate("approve", id=pending["id"])
        self.assertEqual(memory.facts(SCOPE, A)[0]["text"], "我喜欢咖啡")

    async def test_default_off_and_non_chat_source_rejected(self):
        source, reply = self.source()
        self.assertFalse(dm.enqueue(self.identity, source, reply))
        self.mutate("settings", enabled=True, auto_preferences=False)
        for meta in ({"desktop_quote_id": "x"}, {"desktop_media_ids": "x"}, {"desktop_attachment_ids": "x"}, {"desktop_memory_command": True}):
            source, reply = self.source(meta=meta)
            self.assertFalse(dm.enqueue(self.identity, source, reply))
        for text in ("如果我喜欢咖啡", "他对我说我喜欢咖啡", "我喜欢咖啡是个例子", "我的密码1234", "我的健康不太好"):
            source, reply = self.source(text)
            self.assertFalse(dm.enqueue(self.identity, source, reply))
        source, reply = self.source(assistant=False)
        self.assertFalse(dm.enqueue(self.identity, source, reply))

    async def test_literal_schema_confidence_scope_and_roleplay_validation(self):
        job = self.job()
        for change in ({"text": "他喜欢拿铁"}, {"quote": "另一个片段"}, {"source_id": "f" * 32}, {"category": []}, {"category": "fact"}, {"confidence": True}, {"confidence": float('nan')}, {"scope": "global"}):
            with self.subTest(change=change), self.assertRaises((ValueError, TypeError)):
                dm.parse_candidates(self.candidates(job, **change), job)
        with self.assertRaises(ValueError):
            dm.parse_candidates('```json\n[]\n```', job)
        with self.assertRaises(ValueError):
            dm.parse_candidates('[' + ','.join(['{}'] * 4) + ']', job)

    async def test_cancel_while_model_running_no_publish_or_later_writeback(self):
        job = self.job()
        entered = asyncio.Event(); release = asyncio.Event()
        async def model(*args, **kwargs):
            entered.set(); await release.wait(); return self.candidates(job)
        with patch.object(dm.llm_service, "chat_text", model):
            task = asyncio.create_task(dm.run_one(job["id"]))
            await entered.wait()
            self.mutate("cancel", id=job["id"])
            release.set(); await task
        self.assertEqual(dm.view(self.identity)["candidates"], [])
        self.assertEqual(memory.facts(SCOPE, A), [])

    async def test_source_clear_invalidates_running_pending_shared_and_summary(self):
        job = self.job()
        with patch.object(dm.llm_service, "chat_text", AsyncMock(return_value=self.candidates(job))):
            await dm.run_one(job["id"])
        pending = dm.view(self.identity)["candidates"][0]
        saved = self.mutate("approve", id=pending["id"])
        self.mutate("share", id=saved["id"], share_confirmed=True)
        chatlog.set_summary(SCOPE, "旧偏好摘要")
        chatlog.clear(SCOPE)
        self.assertEqual(chatlog.summary(SCOPE), "")
        self.assertEqual(memory.facts(SCOPE, A), [])
        with self.assertRaises(ValueError):
            self.mutate("approve", id=pending["id"])
        self.assertFalse(dm.enqueue(self.identity, job["source_id"], job["assistant_id"]))

    async def test_delete_or_correct_cancels_same_source_candidates(self):
        job = self.job()
        with patch.object(dm.llm_service, "chat_text", AsyncMock(return_value=self.candidates(job))):
            await dm.run_one(job["id"])
        pending = dm.view(self.identity)["candidates"][0]
        saved = self.mutate("approve", id=pending["id"])
        self.mutate("delete", id=saved["id"])
        self.assertEqual(dm.view(self.identity)["candidates"][0]["status"], "dismissed")
        self.assertEqual(dm.view(self.identity)["jobs"][0]["status"], "cancelled")

    async def test_auto_preferences_independent_setting_and_shared_never_inferred(self):
        job = self.job()
        self.mutate("settings", enabled=True, auto_preferences=True)
        with patch.object(dm.llm_service, "chat_text", AsyncMock(return_value=self.candidates(job))):
            await dm.run_one(job["id"])
        self.assertEqual(memory.facts(SCOPE, A)[0]["scope"], SCOPE)
        self.assertEqual(memory.facts(SCOPE, A)[0]["persona"], A)

    async def test_failure_manual_retry_limit_and_timeout(self):
        job = self.job()
        with patch.object(dm.llm_service, "chat_text", AsyncMock(side_effect=RuntimeError('offline'))):
            await dm.run_one(job["id"])
            self.mutate("retry", id=job["id"])
            await dm.run_one(job["id"])
        self.assertEqual(dm.view(self.identity)["jobs"][0]["attempts"], 2)
        with self.assertRaises(ValueError):
            self.mutate("retry", id=job["id"])
        other = self.job("我喜欢茶")
        async def blocked(*args, **kwargs):
            await asyncio.Event().wait()
        with patch.object(dm, "TIMEOUT", 0.01), patch.object(dm.llm_service, "chat_text", blocked):
            await dm.run_one(other["id"])
        self.assertEqual(dm.view(self.identity)["jobs"][0]["status"], "failed")

    async def test_concurrent_claim_duplicate_enqueue_and_capacity(self):
        job = self.job()
        self.assertFalse(dm.enqueue(self.identity, job["source_id"], job["assistant_id"]))
        with patch.object(dm.llm_service, "chat_text", AsyncMock(return_value='[]')) as model:
            await asyncio.gather(dm.run_one(job["id"]), dm.run_one(job["id"]))
        self.assertEqual(model.await_count, 1)
        with patch.object(dm, "MAX_JOBS", 1), self.assertRaises(ValueError):
            source, reply = self.source("我喜欢茶")
            dm.enqueue(self.identity, source, reply)

    async def test_disabled_setting_deleted_persona_and_history_off_invalidate(self):
        job = self.job()
        self.mutate("settings", enabled=False, auto_preferences=False)
        with patch.object(dm.llm_service, "chat_text", AsyncMock()) as model:
            await dm.run_one(job["id"])
        model.assert_not_awaited()
        job = self.job("我喜欢茶")
        with patch.object(config, "CHATLOG_ENABLED", False), patch.object(dm.llm_service, "chat_text", AsyncMock()) as model:
            await dm.run_one(job["id"])
        model.assert_not_awaited()
        job = self.job("我喜欢果汁")
        personas.delete(A)
        with patch.object(dm.llm_service, "chat_text", AsyncMock()) as model:
            await dm.run_one(job["id"])
        model.assert_not_awaited()

    async def test_recovery_attempts_bounded_and_shutdown_stops(self):
        job = self.job()
        job.update(status="running", attempts=2)
        with patch.object(dm, "kick"):
            dm.recover()
        self.assertEqual(dm.view(self.identity)["jobs"][0]["status"], "failed")
        dm.kick()
        await dm.shutdown()
        self.assertEqual(len(dm._workers), 0)

    async def test_publish_failure_never_accepts_candidate_or_updates_cache(self):
        job = self.job()
        real = jsonstore.dump
        calls = 0
        def fail_publish(*args, **kwargs):
            nonlocal calls
            calls += 1
            if calls == 2:
                raise OSError('locked')
            return real(*args, **kwargs)
        with patch.object(dm.llm_service, "chat_text", AsyncMock(return_value=self.candidates(job))), patch.object(jsonstore, "dump", fail_publish):
            await dm.run_one(job["id"])
        self.assertEqual(dm.view(self.identity)["candidates"], [])
        self.assertEqual(memory.facts(SCOPE, A), [])
        self.assertEqual(dm.view(self.identity)["jobs"][0]["status"], "failed")

    async def test_question_uncertainty_and_truncated_preference_not_facts(self):
        for text, chosen in (("我喜欢咖啡吗？", "我喜欢咖啡"), ("我喜欢咖啡杯", "我喜欢咖啡"), ("我以前喜欢咖啡", "我以前喜欢咖啡")):
            job = self.job(text)
            with self.assertRaises(ValueError):
                dm.parse_candidates(self.candidates(job, text=chosen, quote=chosen), job)

    async def test_source_cleared_during_model_call_cannot_publish(self):
        job = self.job()
        entered = asyncio.Event(); release = asyncio.Event()
        async def model(*args, **kwargs):
            entered.set(); await release.wait(); return self.candidates(job)
        with patch.object(dm.llm_service, "chat_text", model):
            task = asyncio.create_task(dm.run_one(job["id"]))
            await entered.wait(); chatlog.clear(SCOPE); release.set(); await task
        self.assertEqual(dm.view(self.identity)["candidates"], [])
        self.assertEqual(memory.facts(SCOPE, A), [])

    async def test_clear_failure_keeps_source(self):
        self.job()
        before = chatlog.recent(SCOPE, for_model=False)
        with patch.object(jsonstore, "dump", side_effect=OSError('locked')), self.assertRaises(OSError):
            chatlog.clear(SCOPE)
        self.assertEqual(chatlog.recent(SCOPE, for_model=False), before)

    async def test_expired_job_and_pending_limit_do_not_call_model(self):
        job = self.job()
        job["created"] -= 86401
        with patch.object(dm.llm_service, "chat_text", AsyncMock()) as model:
            await dm.run_one(job["id"])
        model.assert_not_awaited()
        job = self.job("我喜欢茶")
        source, reply = self.source("我喜欢白开水")
        with patch.object(dm, "MAX_PENDING", 1), self.assertRaises(ValueError):
            dm.enqueue(self.identity, source, reply)

    async def test_consolidation_and_model_promotion_cannot_widen_desktop_facts(self):
        saved = self.mutate(text="我喜欢咖啡")
        self.assertEqual(memory.pending_consolidation(SCOPE, keep_recent=0, min_items=1, persona=A), [])
        self.assertEqual(memory.consolidate(SCOPE, [{"from": [saved["id"]], "text": "未审核摘要"}], persona=A), 0)
        with self.assertRaises(ValueError):
            memory.set_scope(saved["id"], "global")
        from core import memory_review
        with patch.object(memory_review.deepseek, "chat_text", AsyncMock()) as model:
            result = await memory_review.promote(SCOPE, A, min_items=1)
        model.assert_not_awaited(); self.assertEqual(result["promoted"], 0)


class MemoryApiTests(MemoryFixture, unittest.IsolatedAsyncioTestCase):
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

    async def test_auth_invalid_fields_and_body_limit(self):
        for handler in (self.app._memory_view, self.app._memory_mutate):
            self.assertEqual((await handler(Request(authorized=False))).status_code, 401)
        self.assertEqual((await self.app._memory_mutate(Request({"persona_id": []}))).status_code, 400)
        req = Request(); req.headers['content-length'] = '8193'
        self.assertEqual((await self.app._memory_mutate(req)).status_code, 413)

    async def test_api_durable_save_disk_failure_and_conflict(self):
        body = {"persona_id": A, "action": "remember", "revision": 0, "facts_revision": dm.view(self.identity)["facts_revision"], "request_id": "a" * 32, "text": "我喜欢咖啡", "confirmed": True}
        with patch.object(jsonstore, "dump", side_effect=OSError('locked')):
            self.assertEqual((await self.app._memory_mutate(Request(body))).status_code, 500)
        saved = await self.app._memory_mutate(Request(body))
        self.assertTrue(saved["ok"])
        conflict = await self.app._memory_mutate(Request({**body, "request_id": "b" * 32}))
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual(len((await self.app._memory_view(Request(query={"persona_id": A})))["facts"]), 1)

    async def test_chat_explicit_command_no_model_false_success_or_duplicate(self):
        body = {"persona_id": A, "text": "记住：我不喝咖啡", "mode": "hybrid", "request_id": "cmd-api"}
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock()) as model:
            first = await self.app._send_chat(Request(body))
            second = await self.app._send_chat(Request(body))
        model.assert_not_awaited()
        self.assertIn("已保存", first["text"])
        self.assertEqual(first["message_id"], second["message_id"])
        self.assertEqual(len(memory.facts(SCOPE, A)), 1)

    async def test_memory_notice_survives_history_and_replay_without_model(self):
        body = {"persona_id": A, "text": "记住：我喜欢茶", "request_id": "notice-save"}
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock()) as model:
            first = await self.app._send_chat(Request(body))
            replay = await self.app._send_chat(Request(body))
        model.assert_not_awaited()
        self.assertEqual(first["memory_notice"], "remember:ok")
        self.assertEqual(replay["memory_notice"], first["memory_notice"])
        history = self.app._history_messages(SCOPE)
        self.assertEqual(history[-1]["memory_notice"], "remember:ok")
        self.assertEqual(history[-2]["content"], body["text"])
        failure = await self.app._send_chat(Request({"persona_id": A, "text": "忘记：没有唯一匹配", "request_id": "notice-fail"}))
        self.assertEqual(failure["memory_notice"], "delete:failed")
        self.assertIn("未执行", failure["text"])

    async def test_same_role_default_and_explicit_conversations_do_not_share_private_memory(self):
        personas.set_current(B)
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock()) as model:
            default = await self.app._send_chat(Request({"text": "记住：我喜欢红茶", "request_id": "default-tea"}))
            explicit = await self.app._send_chat(Request({"persona_id": B, "text": "记住：我喜欢绿茶", "request_id": "explicit-tea"}))
        model.assert_not_awaited()
        default_identity = dr.capture("desktop:local-user")
        explicit_identity = dr.capture(f"desktop:local-user:persona:{B}")
        self.assertEqual(default["relationship"]["persona_id"], B)
        self.assertEqual(explicit["relationship"]["persona_id"], B)
        self.assertEqual([row["text"] for row in memory.facts(default_identity.scope, default_identity.memory_keys)], ["我喜欢红茶"])
        self.assertEqual([row["text"] for row in memory.facts(explicit_identity.scope, explicit_identity.memory_keys)], ["我喜欢绿茶"])
        self.assertEqual([row["content"] for row in self.app._history_messages(default_identity.scope) if row["role"] == "user"], ["记住：我喜欢红茶"])
        self.assertEqual([row["content"] for row in self.app._history_messages(explicit_identity.scope) if row["role"] == "user"], ["记住：我喜欢绿茶"])

    async def test_legacy_host_command_is_a_notice_but_model_text_is_not(self):
        chatlog.append(SCOPE, "user", "记住：我喜欢茶", meta={"desktop_memory_command": True})
        chatlog.append(SCOPE, "assistant", "已保存长期记忆。")
        chatlog.append(SCOPE, "assistant", "已保存长期记忆。")
        messages = self.app._history_messages(SCOPE)
        self.assertEqual(messages[1]["memory_notice"], "legacy")
        self.assertNotIn("memory_notice", messages[2])

    async def test_ordinary_prompt_does_not_teach_command_syntax_unasked(self):
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(return_value=ChatResponse("在呢", "desktop", SCOPE))) as model:
            await self.app._send_chat(Request({"persona_id": A, "text": "你好", "request_id": "quiet-prompt"}))
        system = model.await_args.args[0].system
        self.assertNotIn("记住：内容", system)
        self.assertIn("不要声称", system)

    async def test_natural_command_disk_failure_has_no_success_receipt_or_model_call(self):
        body = {"persona_id": A, "text": "帮我记一下我周五要交作业", "request_id": "natural-disk"}
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock()) as model:
            with patch.object(jsonstore, "dump", side_effect=OSError("synthetic locked")):
                result = await self.app._send_chat(Request(body))
        model.assert_not_awaited()
        self.assertFalse(json.loads(result.body)["ok"])
        self.assertNotIn("memory_notice", json.loads(result.body))
        self.assertEqual(memory._cache["facts"], [])

    async def test_empty_request_with_extraction_optin_does_not_enqueue_or_record_recall(self):
        self.mutate("settings", enabled=True, auto_preferences=False)
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock()) as model:
            result = await self.app._send_chat(Request({"persona_id": A, "text": "帮我记一下这个", "request_id": "natural-clarify"}))
        model.assert_not_awaited()
        self.assertIn("具体内容", result["text"])
        self.assertNotIn("memory_notice", result)
        self.assertNotIn("memory_recall", result)
        self.assertEqual(dm.view(self.identity)["jobs"], [])
        self.assertEqual(memory._cache["facts"], [])

    async def test_cancel_before_command_commit_and_disk_failure(self):
        body = {"persona_id": A, "text": "记住：我喜欢咖啡", "mode": "hybrid", "request_id": "cancel-api"}
        self.assertEqual((await self.app._send_chat(Request(body, disconnected=True))).status_code, 499)
        self.assertEqual(memory._cache["facts"], [])
        with patch.object(jsonstore, "dump", side_effect=OSError('locked')):
            result = await self.app._send_chat(Request(body))
        self.assertFalse(json.loads(result.body)["ok"])
        self.assertNotIn("memory_notice", json.loads(result.body))
        self.assertEqual(memory._cache["facts"], [])

    async def test_chat_queue_optin_post_commit_and_guard_unverified_claim(self):
        self.mutate("settings", enabled=True, auto_preferences=False)
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(return_value=ChatResponse("我记住了", "desktop", SCOPE))):
            result = await self.app._send_chat(Request({"persona_id": A, "text": "我喜欢咖啡", "mode": "hybrid", "request_id": "normal-api"}))
        self.assertIn("没有执行长期记忆", result["text"])
        self.assertEqual(len(dm.view(self.identity)["jobs"]), 1)
        self.assertEqual(memory._cache["facts"], [])


if __name__ == '__main__':
    unittest.main()
