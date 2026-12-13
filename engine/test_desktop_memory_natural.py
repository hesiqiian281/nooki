"""NL-M2: original API/store with fake responses and owned temporary fixtures."""
import asyncio
import dataclasses
import importlib
import json
import time
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import nonebot

from core import chatlog, config, desktop_memory as dm, desktop_memory_natural as natural
from core import jsonstore, llm, memory, media_usage, relation
from core.chat_service import ChatRequest, ChatResponse, ChatService, TextTurnLimits
from test_desktop_memory import MemoryFixture
from test_desktop_relation import Request, A, B, SCOPE

FACT = "我喜欢蓝色鲸鱼"


def envelope(payload, *, intent="remember", fact=FACT, old=False, target="", reply="嗯"):
    sources = payload["sources"]
    source = sources[0] if old else sources[-1]
    quote = source["text"] if intent in {"forget", "no_store"} else fact
    item = dict(intent=intent, source_id=source["id"], quote=quote,
                text=fact if intent in {"remember", "correct"} else "", target_id=target, question="")
    if intent in {"none", "clarify"}:
        item.update(source_id="", quote="", text="", target_id="",
                    question="想让我记住哪件事？" if intent == "clarify" else "")
    return json.dumps({"version": 1, "reply": reply, "memory": item}, ensure_ascii=False)


class NaturalMemoryApiTests(MemoryFixture, unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init()
        cls.app = importlib.import_module("plugins.desktop_app")

    def setUp(self):
        super().setUp()
        self.turns = 0
        self.stack.enter_context(patch.object(config, "DESKTOP_MEMORY_INTENT_ENABLED", True))
        self.stack.enter_context(patch.object(config, "REQUEST_TIMEOUT", 90))
        self.stack.enter_context(patch.object(config, "MAX_TOKENS", 1200))
        self.stack.enter_context(patch.object(self.app, "_APP_TOKEN", "test-token"))
        self.stack.enter_context(patch.object(self.app, "_CHAT_LOCK", asyncio.Lock()))
        self.stack.enter_context(patch.object(self.app.chat_compaction, "schedule_if_needed"))
        self.stack.enter_context(patch.object(self.app.clock, "context", return_value="合成时间"))
        self.stack.enter_context(patch.object(natural, "pending", natural.PendingProposals()))
        self.stack.enter_context(patch.object(dm, "kick"))

    async def send(self, text=None, *, raw=None, change=None, request_id=None, transform=None, **options):
        self.turns += 1
        self.payload = None

        async def fake(request):
            self.payload = json.loads(request.text)
            self.last_request = request
            if change:
                change()
            content = raw if raw is not None else envelope(self.payload, **options)
            return ChatResponse(transform(content) if transform else content, "desktop", SCOPE)

        request = Request({"persona_id": A, "text": text or ("以后替我留意这件事：" + FACT),
                           "request_id": request_id or f"natural-{self.turns}"})
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(side_effect=fake)) as generated:
            result = await self.app._send_chat(request)
        self.generated = generated
        return result

    async def test_none_projection_keeps_normal_chat_with_zero_writes_and_one_generation(self):
        variants = [{"intent": "none"},
                    dict(intent="none", source_id=None, quote=None, text=None, target_id=None, question=None),
                    dict(intent="none", source_id="forged", quote="残留原话", text="不要保存", target_id="stale", question="旧问题")]
        for item in variants:
            with self.subTest(memory=item), patch.object(dm, "mutate") as mutate:
                raw = json.dumps(dict(version=1, reply="你想问什么？我在听。", memory=item), ensure_ascii=False)
                result = await self.send("我想问你一个问题", raw=raw)
                self.assertEqual(result["text"], "你想问什么？我在听。")
                self.assertNotIn("memory_warning", result)
                self.assertNotIn("memory_proposal", result)
                self.assertNotIn("memory_notice", result)
                self.assertEqual(natural.pending._rows, {})
                self.assertEqual(memory.facts(SCOPE, A), [])
                mutate.assert_not_called()
                self.generated.assert_awaited_once()

    async def test_projection_does_not_salvage_bad_writes_false_success_or_bad_json(self):
        good = dict(version=1, reply="普通答复", memory={"intent": "none"})
        cases = ["普通文字", "```json\n" + json.dumps(good) + "\n```",
                 json.dumps(good)[:-1],
                 '{"version":1,"reply":"普通答复","memory":{"intent":"none","intent":"none"}}',
                 json.dumps(dict(version=1, reply="已保存", memory={"intent": "none"})),
                 json.dumps(dict(version=1, reply="", memory={"intent": "none"})),
                 json.dumps(dict(version=1, reply="x" * 2001, memory={"intent": "none"}))]
        for intent in ("remember", "correct", "forget"):
            cases.append(json.dumps(dict(version=1, reply="已保存", memory=dict(intent=intent, source_id="forged",
                quote=FACT, text=FACT, target_id="", question=""))))
        for raw in cases:
            with self.subTest(raw=raw[:80]), patch.object(dm, "mutate") as mutate:
                result = await self.send("是啊，但是游戏已经不运营了", raw=raw)
                self.assertNotEqual(result["text"], "普通答复")
                self.assertNotEqual(result["text"], "已保存")
                self.assertIn("memory_warning", result)
                self.assertNotIn("memory_proposal", result)
                # Invalid envelopes are host failure statuses, never save receipts.
                self.assertEqual(result["memory_notice"], "chat:failed")
                self.assertEqual(natural.pending._rows, {})
                self.assertEqual(memory.facts(SCOPE, A), [])
                mutate.assert_not_called()
                self.generated.assert_awaited_once()

    async def test_m6_pretty_crlf_and_null_preview_keep_draft_and_confirm_exactly_once(self):
        def transform(raw):
            body = json.loads(raw)
            body["memory"].update(target_id=None, question=None)
            return json.dumps(body, ensure_ascii=False, indent=2).replace("\n", "\r\n")
        reply = "作业这件事，我陪你核对一下。\r\n先看看卡片。"
        result = await self.send(reply=reply, transform=transform)
        self.assertEqual(result["text"], reply.replace("\r\n", "\n"))
        self.assertEqual(result["memory_proposal"]["text"], FACT)
        self.assertNotIn("memory_notice", result)
        self.assertEqual(memory.facts(SCOPE, A), [])
        self.generated.assert_awaited_once()
        with patch.object(dm, "mutate", wraps=dm.mutate) as mutate:
            saved = await self.respond(result)
            replay = await self.respond(result)
        self.assertEqual(saved["status"], "saved")
        self.assertTrue(replay["replayed"])
        mutate.assert_called_once()
        self.assertEqual([f["text"] for f in memory.facts(SCOPE, A)], [FACT])
        self.assertEqual(len(dm.view(self.identity)["jobs"]), 0)
        self.generated.assert_awaited_once()

    async def test_m6_adapted_proposals_preserve_cancel_role_expiry_and_source_gates(self):
        def transform(raw):
            body = json.loads(raw)
            body["memory"].update(target_id=None, question=None)
            return json.dumps(body, ensure_ascii=False)
        for gate in ("cancel", "role", "expired", "source"):
            with self.subTest(gate=gate), patch.object(dm, "mutate") as mutate:
                result = await self.send(transform=transform)
                if gate == "cancel":
                    self.assertEqual((await self.respond(result, False))["status"], "denied")
                    self.status(await self.respond(result), 409)
                elif gate == "role":
                    self.status(await self.respond(result, persona=B), 409)
                elif gate == "expired":
                    row = natural.pending._rows[result["memory_proposal"]["id"]]
                    row["snapshot"] = dataclasses.replace(row["snapshot"], limits=TextTurnLimits(time.monotonic() - 1, 1200))
                    self.status(await self.respond(result), 409)
                else:
                    chatlog.clear(SCOPE)
                    self.status(await self.respond(result), 409)
                self.generated.assert_awaited_once()
                mutate.assert_not_called()
                self.assertEqual(memory.facts(SCOPE, A), [])

    async def test_m6_none_crlf_and_field_diagnostic_use_one_generation_zero_writes(self):
        body = dict(version=1, reply="先核对今天的安排。\r\n有哪些作业？", memory=dict(intent="none", text=None))
        with patch.object(dm, "mutate") as mutate:
            raw = json.dumps(body, ensure_ascii=False, indent=2).replace("\n", "\r\n")
            result = await self.send("我今天要干什么啊", raw=raw)
            self.assertEqual(result["text"], body["reply"].replace("\r\n", "\n"))
            self.assertNotIn("memory_warning", result)
            self.assertNotIn("memory_proposal", result)
            self.generated.assert_awaited_once()
            body["reply"] = None
            result = await self.send("我今天要干什么啊", raw=json.dumps(body))
            self.assertIn("reply/type", result["memory_warning"])
            self.assertNotIn("memory_proposal", result)
            self.assertEqual(result["memory_notice"], "chat:failed")
            self.generated.assert_awaited_once()
            mutate.assert_not_called()
            self.assertEqual(memory.facts(SCOPE, A), [])

    async def respond(self, result, confirmed=True, *, persona=A, disconnected=False, **extra):
        proposal = result["memory_proposal"]
        return await self.app._respond_natural_memory(Request(
            {"persona_id": persona, "proposal_id": proposal["id"], "confirmed": confirmed, **extra},
            disconnected=disconnected))

    def status(self, value, expected):
        self.assertTrue(hasattr(value, "status_code"), "unexpected successful response")
        self.assertEqual(value.status_code, expected, value.body)

    async def m7_http(self, *, finish="stop", content=None, reasoning=False, code=200, raw_content=False, message_fields=None, provider="deepseek"):
        self.turns += 1
        async def post(url, **kwargs):
            self.m7_payload = kwargs["json"]
            raw = envelope(json.loads(self.m7_payload["messages"][-1]["content"])) if content is None and not raw_content else content
            message = {"content": raw, **(message_fields or {})}
            if reasoning:
                message["reasoning_content"] = "OWNED_REASONING_NEVER_ECHO"
            return httpx.Response(code, json={"choices": [{"finish_reason": finish, "message": message}],
                "usage": {"prompt_tokens": 4, "completion_tokens": 2, "total_tokens": 6}},
                request=httpx.Request("POST", "https://fixture.invalid/chat/completions"))
        client = MagicMock()
        client.__aenter__ = AsyncMock(return_value=client)
        client.__aexit__ = AsyncMock(return_value=False)
        client.post = AsyncMock(side_effect=post)
        with patch.multiple(config, PROVIDER=provider, MODEL="fixture", API_KEY="fixture-only",
                BASE_URL="https://fixture.invalid", SAMPLING_EXTRAS=True), \
                patch.object(llm.httpx, "AsyncClient", return_value=client), \
                patch.object(llm, "_SEMAPHORE", None), patch.object(llm.usage, "over_budget", return_value=False), \
                patch.object(llm.usage, "record") as record, patch.object(media_usage, "note_llm_usage"):
            result = await self.app._send_chat(Request({"persona_id": A, "text": FACT,
                "request_id": f"m7-host-http-{self.turns}"}))
        self.m7_client, self.m7_record = client, record
        return result

    async def test_m7_real_candidate_payload_explicitly_disables_thinking(self):
        result = await self.m7_http()
        self.assertIn("memory_proposal", result)
        self.assertEqual(self.m7_payload.get("thinking"), {"type": "disabled"})
        self.m7_client.post.assert_awaited_once()
        self.assertEqual(self.m7_payload["max_tokens"], 1200)

    async def test_m7_length_even_complete_json_cannot_offer_or_write(self):
        result = await self.m7_http(finish="length", reasoning=True)
        self.assertNotIn("memory_proposal", result)
        self.assertIn("输出长度限制", result["memory_warning"])
        self.assertNotIn("OWNED_REASONING", str(result))
        self.assertEqual(memory.facts(SCOPE, A), [])
        self.assertEqual(natural.pending._rows, {})
        self.m7_record.assert_called_once()

    async def test_m7_stop_whitespace_has_host_diagnostic_not_guessed_format(self):
        result = await self.m7_http(content=" \r\n\t ")
        self.assertIn("空白正文", result["memory_warning"])
        self.assertNotIn("意图没确认好", result["text"])
        self.assertEqual(natural.pending._rows, {})
        self.m7_client.post.assert_awaited_once()

    async def test_m7_actual_messages_keep_persona_context_but_scope_prose_to_reply(self):
        await self.m7_http()
        messages = self.m7_payload["messages"]
        self.assertEqual(messages[0]["role"], "system")
        system = messages[0]["content"]
        self.assertTrue(system.startswith("【自然记忆候选wire规则】"))
        self.assertIn("只输出对方能读的正文", system)
        self.assertIn("仅适用于reply字符串", system)
        self.assertIn("【本轮格式收束】", system)
        self.assertTrue(system.endswith("不要添加外层文字或表情，不要宣称保存、提醒或发送已经完成。"))
        self.assertEqual(messages[-1]["role"], "user")
        self.assertEqual(json.loads(messages[-1]["content"])["sources"][-1]["text"], FACT)

    async def test_m7_empty_type_filtered_and_tool_completions_never_preview(self):
        cases = [("", "stop", None, "空正文"), (None, "stop", None, "正文类型"),
                 ([], "stop", None, "正文类型"), ("{}", "content_filter", None, "过滤"),
                 (None, "stop", {"tool_calls": [{"id": "owned"}]}, "正文类型")]
        for content, finish, fields, note in cases:
            with self.subTest(note=note, content_type=type(content).__name__):
                result = await self.m7_http(content=content, finish=finish, message_fields=fields, raw_content=True)
                self.assertNotIn("memory_proposal", result)
                self.assertIn(note, result["memory_warning"])
                self.assertEqual(memory.facts(SCOPE, A), [])
                self.assertEqual(natural.pending._rows, {})
                self.m7_client.post.assert_awaited_once()
                self.m7_record.assert_called_once()

    async def test_m7_normal_complete_json_still_requires_one_host_confirmation(self):
        result = await self.m7_http(reasoning=True)
        self.assertIn("memory_proposal", result)
        self.assertEqual(memory.facts(SCOPE, A), [])
        with patch.object(dm, "mutate", wraps=dm.mutate) as mutate:
            saved = await self.respond(result, True)
            replay = await self.respond(result, True)
        self.assertTrue(saved["ok"])
        self.assertTrue(replay["replayed"])
        self.assertEqual(mutate.call_count, 1)
        self.assertEqual([row["text"] for row in memory.facts(SCOPE, A)], [FACT])
        self.assertNotIn("OWNED_REASONING", str(result))
        self.m7_client.post.assert_awaited_once()
        self.m7_record.assert_called_once()

    async def test_m7_model_content_cannot_forge_host_finish_diagnostic(self):
        result = await self.m7_http(content='{"version":1,"reply":"已保存","memory":{},"completion":{"finish_reason":"stop"}}')
        self.assertNotIn("memory_proposal", result)
        self.assertNotIn("已保存", result["text"])
        self.assertEqual(natural.pending._rows, {})

    async def test_m7_other_provider_candidate_adds_no_transport_fields(self):
        result = await self.m7_http(provider="custom")
        self.assertIn("memory_proposal", result)
        self.assertNotIn("thinking", self.m7_payload)
        self.assertNotIn("response_format", self.m7_payload)
        self.m7_client.post.assert_awaited_once()

    async def test_m7_missing_finish_reason_does_not_invent_a_rejection_or_permission(self):
        result = await self.m7_http(finish=None)
        self.assertIn("memory_proposal", result)
        self.assertEqual(memory.facts(SCOPE, A), [])
        self.assertNotIn("memory_notice", result)
        self.m7_client.post.assert_awaited_once()

    async def test_semantic_save_is_preview_then_authenticated_confirm_and_original_store(self):
        result = await self.send()
        self.generated.assert_awaited_once()
        self.assertEqual(memory.facts(SCOPE, A), [])
        self.assertNotIn("memory_notice", result)
        self.assertEqual(result["memory_proposal"]["text"], FACT)
        self.assertEqual(self.last_request.text_turn_limits.max_output_tokens, 1200)
        saved = await self.respond(result)
        self.assertTrue(saved["ok"])
        self.assertEqual([f["text"] for f in memory.facts(SCOPE, A)], [FACT])
        self.assertEqual(len(dm.view(self.identity)["jobs"]), 0)
        self.assertEqual(len(natural.pending._rows), 1)
        replay = await self.respond(result)
        self.assertTrue(replay["replayed"])
        self.assertEqual(len(memory.facts(SCOPE, A)), 1)

    async def test_deepseek_candidate_pins_json_output_in_same_turn(self):
        with patch.object(config, 'PROVIDER', 'deepseek'):
            await self.send(intent='none', reply='合成普通答复')
        self.assertTrue(getattr(self.last_request.text_turn_limits, 'json_object', False))
        self.generated.assert_awaited_once()
        self.assertEqual(memory.facts(SCOPE, A), [])

    def test_invalid_output_diagnostic_has_stable_reason_without_raw_model_text(self):
        from core import desktop_memory_intent as intent
        self.assertIn('JSON', natural.failure_note(intent.IntentError('response_invalid')))
        self.assertIn('意图字段', natural.failure_note(intent.IntentError('intent_invalid')))
        self.assertNotIn('OWNED_PRIVATE', natural.failure_note(intent.IntentError('OWNED_PRIVATE')))

    async def test_denial_and_late_consent_do_not_write(self):
        result = await self.send()
        self.assertEqual((await self.respond(result, False))["status"], "denied")
        self.status(await self.respond(result), 409)
        self.assertEqual(memory.facts(SCOPE, A), [])

    async def test_cross_role_proposal_cannot_be_confirmed(self):
        result = await self.send()
        self.status(await self.respond(result, persona=B), 409)
        self.assertEqual(memory.facts(SCOPE, A), [])
        self.assertEqual(memory.facts(f"desktop:local-user:persona:{B}", B), [])

    async def test_expired_or_restarted_proposal_does_not_reissue_model(self):
        result = await self.send()
        row = natural.pending._rows[result["memory_proposal"]["id"]]
        row["snapshot"] = dataclasses.replace(row["snapshot"], limits=TextTurnLimits(time.monotonic() - 1, 1200))
        self.status(await self.respond(result), 409)
        natural.pending.clear()
        self.status(await self.respond(result), 409)
        self.generated.assert_awaited_once()
        self.assertEqual(memory.facts(SCOPE, A), [])

    async def test_source_deleted_before_confirmation_is_rejected(self):
        result = await self.send()
        chatlog.clear(SCOPE)
        self.status(await self.respond(result), 409)
        self.assertEqual(memory.facts(SCOPE, A), [])

    async def test_fact_change_by_another_entry_is_not_overwritten(self):
        saved = self.mutate(text="我周五交作业")
        result = await self.send("不是周五了，改成我周六交作业", intent="correct", fact="我周六交作业", target=saved["id"])
        memory.update(saved["id"], text="我周日交作业")
        self.status(await self.respond(result), 409)
        self.assertEqual(memory.facts(SCOPE, A)[0]["text"], "我周日交作业")

    async def test_full_correction_and_delete_use_original_edit_history_and_soft_delete(self):
        saved = self.mutate(text="我周五交作业")
        result = await self.send("不是周五了，改成我周六交作业", intent="correct", fact="我周六交作业", target=saved["id"])
        self.assertEqual(memory.facts(SCOPE, A)[0]["text"], "我周五交作业")
        await self.respond(result)
        row = memory.facts(SCOPE, A)[0]
        self.assertEqual(row["desktop_edits"][0]["text"], "我周五交作业")
        self.assertEqual(row["text"], "我周六交作业")
        result = await self.send("以前那条交作业的安排不要了", intent="forget", target=saved["id"])
        await self.respond(result)
        self.assertEqual(memory.facts(SCOPE, A), [])
        self.assertFalse(dm.view(self.identity)["facts"][0]["active"])

    async def test_partial_correction_is_clarification_not_replacing_whole_fact(self):
        saved = self.mutate(text="我周五交作业")
        result = await self.send("不是周五了，改成周六", intent="correct", fact="周六", target=saved["id"])
        self.assertNotIn("memory_proposal", result)
        self.assertIn("完整内容", result["text"])
        self.assertEqual(memory.facts(SCOPE, A)[0]["text"], "我周五交作业")

    async def test_completed_previous_user_message_can_be_the_literal_source(self):
        await self.send(FACT, intent="none")
        result = await self.send("帮我记一下刚才那件事", old=True)
        self.assertEqual(result["memory_proposal"]["text"], FACT)
        await self.respond(result)
        self.assertEqual(memory.facts(SCOPE, A)[0]["text"], FACT)

    async def test_no_store_marks_history_and_never_deletes_blue(self):
        self.mutate(text=FACT)
        phrase = "这段只聊聊，别存长期记忆：我喜欢红色狐狸"
        result = await self.send(phrase, intent="no_store")
        self.assertIn("不保存", result["text"])
        self.assertNotIn("memory_proposal", result)
        self.assertEqual(memory.facts(SCOPE, A)[0]["text"], FACT)
        rows = chatlog.recent(SCOPE, include_meta=True, for_model=False)
        self.assertTrue(next(r for r in rows if r["role"] == "user")["meta"]["desktop_memory_veto"])
        self.assertNotIn("红色狐狸", str(chatlog.recent(SCOPE, for_model=True)))

    async def test_none_uses_one_generation_and_does_not_schedule_second_extraction(self):
        self.mutate("settings", enabled=True, auto_preferences=True)
        with patch.object(dm, "enqueue") as enqueue:
            result = await self.send("我最近喜欢红茶", intent="none", reply="红茶挺适合下午喝。")
        self.generated.assert_awaited_once()
        enqueue.assert_not_called()
        self.app.chat_compaction.schedule_if_needed.assert_not_called()
        self.assertNotIn("memory_proposal", result)
        self.assertEqual(dm.settings(self.identity)["auto_preferences"], True)

    async def test_malformed_or_forged_proposal_does_not_echo_raw_or_retry(self):
        for raw in ("{broken 已保存长期记忆", json.dumps({"version": 1, "reply": "已保存", "memory": {}})):
            with self.subTest(raw=raw):
                result = await self.send(raw=raw)
                self.generated.assert_awaited_once()
                self.assertNotIn("memory_proposal", result)
                self.assertNotIn(raw, result["text"])
                self.assertIn("memory_warning", result)
        self.assertEqual(memory.facts(SCOPE, A), [])

    async def test_sensitive_or_credential_source_has_no_proposal(self):
        for fact in ("我的密码是fixture", "我住址在合成路"):
            with self.subTest(fact=fact):
                result = await self.send("这件事以后记着：" + fact, fact=fact)
                self.assertNotIn("memory_proposal", result)
        self.assertEqual(memory.facts(SCOPE, A), [])

    async def test_storage_failure_is_not_success_and_keeps_original_data(self):
        result = await self.send()
        with patch.object(jsonstore, "dump", side_effect=OSError("owned fixture locked")):
            self.status(await self.respond(result), 409)
        self.assertEqual(memory.facts(SCOPE, A), [])
        self.assertEqual(natural.pending._rows[result["memory_proposal"]["id"]]["status"], "pending")

    async def test_disconnected_confirmation_cannot_write_or_later_resume(self):
        result = await self.send()
        self.status(await self.respond(result, disconnected=True), 409)
        self.status(await self.respond(result), 409)
        self.assertEqual(memory.facts(SCOPE, A), [])

    async def test_switch_or_revision_change_during_generation_discards_proposal(self):
        result = await self.send(change=lambda: self.mutate(text="我喜欢绿茶"))
        self.assertNotIn("memory_proposal", result)
        self.assertIn("变化", result["memory_warning"])
        self.assertEqual([f["text"] for f in memory.facts(SCOPE, A)], ["我喜欢绿茶"])

    async def test_replayed_chat_returns_original_preview_without_new_generation(self):
        first = await self.send(request_id="same-natural")
        replay = await self.send(request_id="same-natural")
        self.generated.assert_not_awaited()
        self.assertEqual(first["memory_proposal"]["id"], replay["memory_proposal"]["id"])
        self.assertEqual(memory.facts(SCOPE, A), [])

    async def test_bounded_pending_queue_has_no_silent_eviction(self):
        with patch.object(natural, "MAX_PENDING", 1):
            first = await self.send()
            second = await self.send()
        self.assertNotIn("memory_proposal", second)
        self.assertIn("队列已满", second["memory_warning"])
        self.assertIn(first["memory_proposal"]["id"], natural.pending._rows)
        natural.pending.clear()
        self.assertEqual(natural.pending._rows, {})

    async def test_confirm_endpoint_requires_auth_boolean_and_no_extra_fields(self):
        result = await self.send()
        self.status(await self.app._respond_natural_memory(Request(authorized=False)), 401)
        self.status(await self.respond(result, confirmed="true"), 400)
        self.status(await self.respond(result, source_id="a" * 32), 400)
        self.assertEqual(memory.facts(SCOPE, A), [])

    async def test_disabled_path_keeps_original_chat_and_endpoint_rejects(self):
        with patch.object(config, "DESKTOP_MEMORY_INTENT_ENABLED", False), \
                patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(return_value=ChatResponse("原普通回复", "desktop", SCOPE))) as model:
            result = await self.app._send_chat(Request({"persona_id": A, "text": "普通聊天", "request_id": "old-path"}))
            self.status(await self.app._respond_natural_memory(Request()), 404)
        self.assertEqual(result["text"], "原普通回复")
        self.assertIsNone(model.await_args.args[0].text_turn_limits)
        self.assertEqual(natural.pending._rows, {})

    async def test_failed_chat_commit_discards_ephemeral_proposal(self):
        with patch.object(self.app.desktop_relation, "commit", side_effect=OSError("owned fixture")):
            self.status(await self.send(), 500)
        self.assertEqual(natural.pending._rows, {})
        self.assertEqual(memory.facts(SCOPE, A), [])

    async def test_clear_epoch_after_preview_invalidates_confirmation(self):
        result = await self.send()
        dm.on_history_clear(SCOPE)
        self.status(await self.respond(result), 409)
        self.assertEqual(memory.facts(SCOPE, A), [])

    async def test_source_text_change_without_epoch_is_rejected(self):
        result = await self.send()
        # Fault injection into owned transcript, leaving workflow revision alone.
        for row in chatlog._load()[SCOPE]["messages"]:
            if row.get("role") == "user":
                row["content"] = "已变化的合成原话"
        self.status(await self.respond(result), 409)
        self.assertEqual(memory.facts(SCOPE, A), [])

    async def test_new_request_cannot_silently_replace_existing_conflicting_fact(self):
        old = self.mutate(text="我喜欢蓝色鲸鱼")
        result = await self.send("以后替我留意：我喜欢红色狐狸", fact="我喜欢红色狐狸")
        # Still only a proposal, not the existing store's implicit supersession.
        self.assertEqual(memory.facts(SCOPE, A)[0]["id"], old["id"])
        await self.respond(result, False)
        self.assertEqual(memory.facts(SCOPE, A)[0]["text"], FACT)

    async def test_sensitive_existing_target_is_not_sent_to_classifier(self):
        self.mutate(text="我住址在合成路", sensitive_confirmed=True)
        await self.send(intent="none")
        self.assertEqual(self.payload["targets"], [])

    async def test_claiming_success_in_none_draft_does_not_create_success_receipt(self):
        for claim in ("我已经记住了。", "我已保存好了。", "我已经删除那条记忆。"):
            with self.subTest(claim=claim):
                result = await self.send("你能记住事情吗", intent="none", reply=claim)
                self.assertNotIn("memory_notice", result)
                self.assertNotIn("memory_proposal", result)
                self.assertNotIn(claim, result["text"])
                self.assertIn("没有主机回执", result["memory_warning"])
        self.assertEqual(memory.facts(SCOPE, A), [])

    async def test_cancel_before_generation_never_calls_model(self):
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock()) as model:
            result = await self.app._send_chat(Request({"persona_id": A, "text": "以后替我留意：" + FACT,
                "request_id": "cancelled-before"}, disconnected=True))
        self.status(result, 499)
        model.assert_not_called()
        self.assertEqual(natural.pending._rows, {})


    async def test_m8_payload_identifies_current_source_when_words_repeat(self):
        await self.send(FACT, intent="none")
        result = await self.send(FACT)
        self.assertEqual(self.payload["current_source_id"], result["user_message_id"])
        self.assertEqual([row["origin"] for row in self.payload["sources"]], ["history", "current"])
        self.assertEqual(len({row["id"] for row in self.payload["sources"]}), 2)
        self.assertEqual(self.payload["sources"][-1]["id"], self.payload["current_source_id"])

    async def test_m8_current_source_lifetime_bounds_original_request(self):
        with patch.object(config, "REQUEST_TIMEOUT", 300):
            await self.send(FACT, intent="none")
        remaining = self.last_request.text_turn_limits.deadline - time.monotonic()
        self.assertGreater(remaining, 0)
        self.assertLessEqual(remaining, 120)

    async def test_m8_failed_legacy_turn_cannot_become_next_literal_source(self):
        with patch.object(config, "DESKTOP_MEMORY_INTENT_ENABLED", False), patch.object(
                self.app._CHAT_SERVICE, "generate", AsyncMock(return_value=ChatResponse("", "desktop", SCOPE))):
            failed = await self.app._send_chat(Request({"persona_id": A, "text": FACT,
                                                       "request_id": "m8-owned-legacy-failed"}))
        result = await self.send("帮我记一下刚才那件事", old=True)
        self.assertNotIn(failed["user_message_id"], [row["id"] for row in self.payload["sources"]])
        self.assertNotIn("memory_proposal", result)
        self.assertEqual(memory.facts(SCOPE, A), [])


    async def test_m8_unknown_ids_are_not_rebound_to_current_source(self):
        for forged in ("m8-not-a-source", "a" * 32, "m_0123456789"):
            def corrupt(raw):
                data = json.loads(raw)
                data["memory"]["source_id"] = forged
                return json.dumps(data, ensure_ascii=False)
            with self.subTest(source_id=forged), patch.object(dm, "mutate") as mutate:
                result = await self.send(FACT, transform=corrupt)
                self.assertIn("不在本轮来源列表", result["memory_warning"])
                self.assertNotIn("memory_proposal", result)
                mutate.assert_not_called()
                self.generated.assert_awaited_once()

    async def test_m8_invalid_turn_does_not_become_a_new_source(self):
        first = await self.send(FACT, raw="not complete json")
        await self.send("帮我记一下刚才那件事", old=True)
        self.assertNotIn(first["user_message_id"], [row["id"] for row in self.payload["sources"]])
        self.assertEqual(memory.facts(SCOPE, A), [])

    async def test_m8_recent_two_ineligible_turns_do_not_reopen_older_source(self):
        first = await self.send(FACT, intent="none")
        await self.send("上一轮失败", raw="{")
        await self.send("又一轮失败", raw="{")
        await self.send("帮我记刚才那件事", old=True)
        self.assertNotIn(first["user_message_id"], [row["id"] for row in self.payload["sources"]])
        self.assertEqual(len(self.payload["sources"]), 1)

    async def test_m8_assistant_restatement_cannot_be_literal_user_evidence(self):
        await self.send(FACT, intent="none", reply="我喜欢红色星星")
        result = await self.send("以后替我留意刚才那句话", old=True, fact="我喜欢红色星星")
        self.assertNotIn("memory_proposal", result)
        self.assertIn("原话与实际来源不一致", result["memory_warning"])
        self.assertEqual(memory.facts(SCOPE, A), [])

    async def test_m8_historical_expiry_has_distinct_finite_reason(self):
        first = await self.send(FACT, intent="none")
        now = time.time()
        original = chatlog.recent
        def aged(*args, **kwargs):
            rows = json.loads(json.dumps(original(*args, **kwargs)))
            for row in rows:
                if (row.get("meta") or {}).get("desktop_message_id") == first["user_message_id"]:
                    row["ts"] = now - 119
            return rows
        def after_capture():
            self.stack.enter_context(patch.object(natural.time, "time", return_value=now + 2))
        with patch.object(chatlog, "recent", side_effect=aged):
            result = await self.send("帮我记一下刚才那件事", old=True, change=after_capture)
        self.assertIn("超过有效期", result["memory_warning"])
        self.assertNotIn("不在本轮来源列表", result["memory_warning"])
        self.assertNotIn("memory_proposal", result)

    async def test_m8_real_other_role_capture_rejects_first_roles_source_id(self):
        first = await self.send(FACT)
        payloads = []
        async def fake(request):
            payload = json.loads(request.text)
            payloads.append(payload)
            data = json.loads(envelope(payload))
            if len(payloads) == 1:
                data["memory"]["source_id"] = first["user_message_id"]
            return ChatResponse(json.dumps(data, ensure_ascii=False), "desktop", request.conversation_id)
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(side_effect=fake)) as generated:
            denied = await self.app._send_chat(Request({"persona_id": B, "text": FACT,
                                                       "request_id": "m8-second-role-denied"}))
            accepted = await self.app._send_chat(Request({"persona_id": B, "text": FACT,
                                                         "request_id": "m8-second-role-current"}))
        self.assertEqual(generated.await_count, 2)
        self.assertNotIn("memory_proposal", denied)
        self.assertIn("不在本轮来源列表", denied["memory_warning"])
        self.assertIn("memory_proposal", accepted)
        self.assertEqual(payloads[-1]["current_source_id"], accepted["user_message_id"])
        self.assertTrue(all(row["origin"] == "current" for row in payloads[-1]["sources"]))
        self.assertEqual(memory.facts(SCOPE, A), [])
        self.assertEqual(memory.facts(f"desktop:local-user:persona:{B}", B), [])

    async def test_m8_history_clear_during_actual_generation_invalidates_source_binding(self):
        result = await self.send(FACT, change=lambda: chatlog.clear(SCOPE))
        self.status(result, 409)
        self.assertNotIn("memory_proposal", json.loads(result.body))
        self.assertEqual(chatlog.recent(SCOPE), [])
        self.assertEqual(memory.facts(SCOPE, A), [])
        self.generated.assert_awaited_once()


    async def test_m8_clear_during_none_projection_never_leaks_old_reply(self):
        raw = json.dumps({"version": 1, "reply": "仅属于旧历史的合成回复",
                          "memory": {"intent": "none", "text": None}}, ensure_ascii=False)
        result = await self.send("我想问一个问题", raw=raw, change=lambda: chatlog.clear(SCOPE))
        self.status(result, 409)
        self.assertNotIn("仅属于旧历史", result.body.decode("utf-8"))
        self.assertNotIn("memory_proposal", json.loads(result.body))
        self.assertEqual(chatlog.recent(SCOPE), [])
        self.assertEqual(memory.facts(SCOPE, A), [])

    async def test_m8_clearing_other_role_does_not_cancel_current_capture(self):
        result = await self.send(FACT, change=lambda: chatlog.clear(f"desktop:local-user:persona:{B}"))
        self.assertIn("memory_proposal", result)
        self.assertEqual(len(chatlog.recent(SCOPE)), 2)
        self.assertEqual(chatlog.recent(SCOPE)[0]["content"], FACT)
        self.assertEqual(memory.facts(SCOPE, A), [])


    async def test_m8_cleared_failed_history_outbox_cannot_restore_source(self):
        with patch.object(chatlog, "append", side_effect=OSError("owned history unavailable")):
            first = await self.send(FACT, intent="none", request_id="m8-cleared-outbox")
        self.assertIn("history_warning", first)
        data = relation._load()
        data["desktop_receipts"][natural.relation.request_key(SCOPE, "m8-cleared-outbox")].pop("history_epoch", None)
        jsonstore.dump(relation.FILE, data)
        chatlog.clear(SCOPE)
        relation.reload()
        chatlog.reload()
        status = await self.app._chat_status(Request(query={"persona_id": A, "request_id": "m8-cleared-outbox"}))
        self.assertEqual(status["status"], "completed_without_history")
        self.assertEqual(chatlog.recent(SCOPE), [])
        self.generated.assert_awaited_once()

    async def test_m8_dropped_failed_history_outbox_cannot_restore_source(self):
        with patch.object(chatlog, "append", side_effect=OSError("owned history unavailable")):
            first = await self.send(FACT, intent="none", request_id="m8-dropped-outbox")
        self.assertIn("history_warning", first)
        data = relation._load()
        data["desktop_receipts"][natural.relation.request_key(SCOPE, "m8-dropped-outbox")].pop("history_epoch", None)
        jsonstore.dump(relation.FILE, data)
        chatlog.drop(SCOPE)
        relation.reload()
        chatlog.reload()
        status = await self.app._chat_status(Request(query={"persona_id": A, "request_id": "m8-dropped-outbox"}))
        self.assertEqual(status["status"], "completed_without_history")
        self.assertEqual(chatlog.recent(SCOPE), [])
        self.generated.assert_awaited_once()


    async def test_m8_clear_recovery_barrier_is_scoped_to_original_role(self):
        await self.send(FACT, intent="none", request_id="m8-clear-role-a")
        scope_b = f"desktop:local-user:persona:{B}"
        async def fake(request):
            return ChatResponse(envelope(json.loads(request.text), intent="none"), "desktop", scope_b)
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(side_effect=fake)):
            await self.app._send_chat(Request({"persona_id": B, "text": FACT, "request_id": "m8-preserve-role-b"}))
        chatlog.clear(SCOPE)
        status = await self.app._chat_status(Request(query={"persona_id": B, "request_id": "m8-preserve-role-b"}))
        self.assertEqual(status["status"], "completed")
        self.assertEqual(len(chatlog.recent(scope_b)), 2)
        self.assertEqual(chatlog.recent(SCOPE), [])


    async def test_m8_default_off_does_not_mutate_history_recovery_state(self):
        await self.send(FACT, intent="none")
        before = relation.FILE.read_bytes()
        with patch.object(config, "DESKTOP_MEMORY_INTENT_ENABLED", False):
            natural.relation.invalidate_history(SCOPE)
        self.assertEqual(relation.FILE.read_bytes(), before)


    async def test_m8_concurrent_duplicate_requests_use_one_actual_capture_and_generation(self):
        entered, release = asyncio.Event(), asyncio.Event()
        payloads = []
        async def fake(request):
            payloads.append(json.loads(request.text))
            entered.set()
            await release.wait()
            return ChatResponse(envelope(payloads[-1], intent="none"), "desktop", SCOPE)
        body = {"persona_id": A, "text": FACT, "request_id": "m8-concurrent-same"}
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(side_effect=fake)) as generated:
            first = asyncio.create_task(self.app._send_chat(Request(dict(body))))
            await entered.wait()
            second = asyncio.create_task(self.app._send_chat(Request(dict(body))))
            release.set()
            results = await asyncio.gather(first, second)
        generated.assert_awaited_once()
        self.assertEqual(results[0]["user_message_id"], results[1]["user_message_id"])
        self.assertEqual(payloads[0]["current_source_id"], results[0]["user_message_id"])
        self.assertEqual(len(chatlog.recent(SCOPE)), 2)
        self.assertEqual(memory.facts(SCOPE, A), [])


    async def test_m8_main_review_clear_terminates_commit_without_history_or_growth(self):
        variants = [
            ("remember", None),
            ("none", None),
            ("projection", json.dumps({"version": 1, "reply": "仅属于已清空回合的回复",
                                       "memory": {"intent": "none", "text": None}}, ensure_ascii=False)),
        ]
        for kind, raw in variants:
            with self.subTest(kind=kind):
                before = {key: value for key, value in relation._load().items()
                          if key != "desktop_history_epochs"}
                request_id = "m8-review-clear-" + kind
                with patch.object(self.app.desktop_relation, "commit",
                                  wraps=self.app.desktop_relation.commit) as commit:
                    result = await self.send(FACT, raw=raw, intent="none" if kind == "none" else "remember",
                                             request_id=request_id, change=lambda: chatlog.clear(SCOPE))
                self.assertEqual(chatlog.recent(SCOPE), [], "cleared in-flight text must not be recommitted")
                commit.assert_not_called()
                self.status(result, 409)
                self.assertNotIn("text", json.loads(result.body))
                self.assertNotIn("memory_proposal", json.loads(result.body))
                self.generated.assert_awaited_once()
                self.assertEqual(memory.facts(SCOPE, A), [])
                for _ in range(2):
                    relation.reload()
                    chatlog.reload()
                    status = await self.app._chat_status(Request(query={"persona_id": A, "request_id": request_id}))
                    self.assertEqual(status, {"ok": True, "status": "unknown"})
                    self.assertEqual(chatlog.recent(SCOPE), [])
                    self.assertEqual({key: value for key, value in relation._load().items()
                                      if key != "desktop_history_epochs"}, before)


    async def test_m8_main_review_clear_at_final_await_also_prevents_commit(self):
        original_finish = natural.pending.finish
        for intent in ("none", "remember"):
            with self.subTest(intent=intent):
                finished, cleared, proposal_id = False, False, None
                before = {key: value for key, value in relation._load().items()
                          if key != "desktop_history_epochs"}
                def finish(*args, **kwargs):
                    nonlocal finished, proposal_id
                    result = original_finish(*args, **kwargs)
                    finished = True
                    proposal_id = result.proposal["id"] if result.proposal else None
                    return result
                async def disconnected(request):
                    nonlocal cleared
                    if finished and not cleared:
                        chatlog.clear(SCOPE)
                        cleared = True
                    return False
                request_id = "m8-review-clear-final-await-" + intent
                with patch.object(natural.pending, "finish", side_effect=finish), \
                        patch.object(Request, "is_disconnected", disconnected), \
                        patch.object(self.app.desktop_relation, "commit", wraps=self.app.desktop_relation.commit) as commit:
                    result = await self.send(FACT, intent=intent, request_id=request_id)
                self.assertTrue(cleared)
                self.status(result, 409)
                commit.assert_not_called()
                self.generated.assert_awaited_once()
                if intent == "remember":
                    self.assertIsNotNone(proposal_id, "must create the host proposal before clearing")
                    self.assertNotIn(proposal_id, natural.pending._rows)
                self.assertEqual(chatlog.recent(SCOPE), [])
                self.assertEqual({key: value for key, value in relation._load().items()
                                  if key != "desktop_history_epochs"}, before)
                self.assertEqual(await self.app._chat_status(Request(query={"persona_id": A,
                                      "request_id": request_id})), {"ok": True, "status": "unknown"})

    async def test_m8_main_review_default_off_normal_chat_commit_is_unchanged(self):
        async def fake(request):
            return ChatResponse("关闭候选时的普通回复", "desktop", SCOPE)
        with patch.object(config, "DESKTOP_MEMORY_INTENT_ENABLED", False), \
                patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(side_effect=fake)) as generated, \
                patch.object(natural.pending, "source_generation", side_effect=AssertionError("candidate-only guard")):
            result = await self.app._send_chat(Request({"persona_id": A, "text": FACT,
                                                       "request_id": "m8-review-default-off"}))
        generated.assert_awaited_once()
        self.assertEqual(result["text"], "关闭候选时的普通回复")
        self.assertEqual(chatlog.recent(SCOPE), [{"role": "user", "content": FACT},
                                                {"role": "assistant", "content": result["text"]}])


class NaturalMemoryTransportTests(unittest.IsolatedAsyncioTestCase):
    def request(self, *, seconds=10):
        return ChatRequest("desktop", SCOPE, "local-user", "fixture", system="fixture",
                           text_turn_limits=TextTurnLimits(time.monotonic() + seconds, 123))

    async def test_same_generation_passes_one_attempt_and_original_output_cap(self):
        call = AsyncMock(return_value="fixture response")
        result = await ChatService(call).generate(self.request())
        call.assert_awaited_once()
        self.assertEqual(call.await_args.kwargs, {"system": "fixture", "retry_limit": 0, "max_tokens": 123})
        self.assertEqual(result.content, "fixture response")

    async def test_expired_deadline_never_starts_model(self):
        call = AsyncMock()
        with self.assertRaises(TimeoutError):
            await ChatService(call).generate(self.request(seconds=-1))
        call.assert_not_called()

    async def test_timeout_cancels_and_settles_owned_model_task(self):
        ended = asyncio.Event()

        async def call(*args, **kwargs):
            try:
                await asyncio.Event().wait()
            finally:
                ended.set()

        with self.assertRaises(TimeoutError):
            await ChatService(call).generate(self.request(seconds=.02))
        self.assertTrue(ended.is_set())

    async def test_qq_or_images_cannot_enter_text_candidate(self):
        call = AsyncMock()
        for changes in ({"channel": "qq_private"}, {"image_urls": ("fixture",)}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                await ChatService(call).generate(dataclasses.replace(self.request(), **changes))
        call.assert_not_called()

    async def test_json_output_reaches_original_http_payload_with_one_attempt(self):
        client = MagicMock()
        client.__aenter__ = AsyncMock(return_value=client)
        client.__aexit__ = AsyncMock(return_value=False)
        client.post = AsyncMock(return_value=httpx.Response(200, json={
            'choices': [{'message': {'content': '{}'}}]},
            request=httpx.Request('POST', 'https://fixture.invalid/chat/completions')))
        request = self.request()
        request = dataclasses.replace(request, text_turn_limits=dataclasses.replace(
            request.text_turn_limits, json_object=True))
        with patch.multiple(config, API_KEY='fixture-only', BASE_URL='https://fixture.invalid', MODEL='fixture'), \
                patch.object(llm.httpx, 'AsyncClient', return_value=client), \
                patch.object(llm, '_SEMAPHORE', None), \
                patch.object(llm.usage, 'over_budget', return_value=False), \
                patch.object(media_usage, 'note_llm_usage'):
            await ChatService().generate(request)
        client.post.assert_awaited_once()
        body = client.post.await_args.kwargs['json']
        self.assertEqual(body['response_format'], {'type': 'json_object'})
        self.assertEqual(body['max_tokens'], 123)
        self.assertNotIn('retry_limit', body)

    async def test_json_mode_is_not_added_to_other_provider_candidate(self):
        with patch.object(config, 'PROVIDER', 'custom'):
            identity = self.request()
            call = AsyncMock(return_value='fixture')
            await ChatService(call).generate(identity)
        self.assertNotIn('response_format', call.await_args.kwargs)

    async def test_json_mode_refusal_is_not_retried_without_format(self):
        request = self.request()
        request = dataclasses.replace(request, text_turn_limits=dataclasses.replace(
            request.text_turn_limits, json_object=True))
        client = MagicMock()
        client.__aenter__ = AsyncMock(return_value=client)
        client.__aexit__ = AsyncMock(return_value=False)
        client.post = AsyncMock(return_value=httpx.Response(400, json={'error':'owned fixture'},
            request=httpx.Request('POST','https://fixture.invalid/chat/completions')))
        with patch.multiple(config, API_KEY='fixture-only', BASE_URL='https://fixture.invalid', SAMPLING_EXTRAS=True), \
                patch.object(llm.httpx,'AsyncClient',return_value=client), \
                patch.object(llm,'_SEMAPHORE',None), patch.object(llm.usage,'over_budget',return_value=False):
            with self.assertRaises(llm.LLMError):
                await ChatService().generate(request)
        client.post.assert_awaited_once()

    async def test_real_transport_400_500_and_timeout_each_have_only_one_post(self):
        for code in (400, 500, "timeout"):
            with self.subTest(code=code):
                client = MagicMock()
                client.__aenter__ = AsyncMock(return_value=client)
                client.__aexit__ = AsyncMock(return_value=False)
                response = httpx.Response(code if type(code) is int else 200,
                    json={"error": "owned fixture"}, request=httpx.Request("POST", "https://fixture.invalid/chat/completions"))
                client.post = AsyncMock(side_effect=httpx.ReadTimeout("owned fixture")) if code == "timeout" else AsyncMock(return_value=response)
                with patch.multiple(config, API_KEY="fixture-only", BASE_URL="https://fixture.invalid", MODEL="fixture", SAMPLING_EXTRAS=True, LLM_RETRIES=3), \
                        patch.object(llm.httpx, "AsyncClient", return_value=client), \
                        patch.object(llm, "_SEMAPHORE", None), \
                        patch.object(llm.usage, "over_budget", return_value=False):
                    with self.assertRaises(llm.LLMError):
                        await ChatService().generate(self.request())
                client.post.assert_awaited_once()

    async def test_original_daily_budget_blocks_before_post(self):
        client = MagicMock()
        with patch.multiple(config, API_KEY="fixture-only", BASE_URL="https://fixture.invalid"), \
                patch.object(llm.httpx, "AsyncClient", client), \
                patch.object(llm.usage, "over_budget", return_value=True), \
                patch.object(llm.usage, "should_warn", return_value=False):
            with self.assertRaises(llm.LLMError):
                await ChatService().generate(self.request())
        client.assert_not_called()

    async def test_success_uses_original_usage_accounting_once(self):
        client = MagicMock()
        client.__aenter__ = AsyncMock(return_value=client)
        client.__aexit__ = AsyncMock(return_value=False)
        client.post = AsyncMock(return_value=httpx.Response(200, json={
            "choices": [{"message": {"content": "fixture"}}],
            "usage": {"prompt_tokens": 4, "completion_tokens": 2, "total_tokens": 6}},
            request=httpx.Request("POST", "https://fixture.invalid/chat/completions")))
        with patch.multiple(config, API_KEY="fixture-only", BASE_URL="https://fixture.invalid", MODEL="fixture"), \
                patch.object(llm.httpx, "AsyncClient", return_value=client), \
                patch.object(llm, "_SEMAPHORE", None), \
                patch.object(llm.usage, "over_budget", return_value=False), \
                patch.object(llm.usage, "record") as record, patch.object(media_usage, "note_llm_usage"):
            await ChatService().generate(self.request())
        client.post.assert_awaited_once()
        self.assertEqual(client.post.await_args.kwargs["json"]["max_tokens"], 123)
        self.assertNotIn("retry_limit", client.post.await_args.kwargs["json"])
        self.assertNotIn('response_format', client.post.await_args.kwargs['json'])
        record.assert_called_once_with("fixture", {"prompt_tokens": 4, "completion_tokens": 2, "total_tokens": 6})


class NaturalReplyProjectionBindingTests(unittest.TestCase):
    def snapshot(self):
        from test_desktop_memory_intent import frame
        return natural.Snapshot(frame(), "fixture", TextTurnLimits(20, 1200))

    def raw(self, reply="普通角色答复", *, blemish=True):
        item = dict(intent="none", source_id="", quote="", text="", target_id="", question="")
        if blemish:
            item["text"] = None
        return json.dumps(dict(version=1, reply=reply, memory=item), ensure_ascii=False)

    def test_projection_rechecks_the_live_binding_before_releasing_reply(self):
        from core import desktop_memory_intent as mi
        snapshot = self.snapshot()
        for changes in ({"scope": "desktop:local-user"}, {"persona_id": "p_87654321"},
                        {"history_epoch": 2}, {"memory_revision": 8}, {"request_id": "another-request"}):
            changed = dataclasses.replace(snapshot.context.binding, **changes)
            with self.subTest(changes=changes), patch.object(natural.time, "monotonic", return_value=10), \
                    patch.object(natural.time, "time", return_value=101), \
                    patch.object(natural, "binding", side_effect=[snapshot.context.binding, changed]) as live, \
                    patch.object(dm, "mutate") as mutate:
                pending = natural.PendingProposals()
                with self.assertRaises(mi.IntentError):
                    pending.finish(None, snapshot, self.raw(), cancelled=False)
                self.assertEqual(live.call_count, 2)
                self.assertEqual(pending._rows, {})
                mutate.assert_not_called()

    def test_wall_clock_and_monotonic_original_expiry_block_projection(self):
        from core import desktop_memory_intent as mi
        snapshot = self.snapshot()
        for monotonic_values, wall_values in (([20], [101]), ([10, 20], [101]), ([10, 10], [101, 150])):
            with self.subTest(monotonic=monotonic_values, wall=wall_values), \
                    patch.object(natural.time, "monotonic", side_effect=monotonic_values), \
                    patch.object(natural.time, "time", side_effect=wall_values), \
                    patch.object(natural, "binding", return_value=snapshot.context.binding), \
                    patch.object(dm, "mutate") as mutate:
                pending = natural.PendingProposals()
                with self.assertRaises(mi.IntentError):
                    pending.finish(None, snapshot, self.raw(), cancelled=False)
                self.assertEqual(pending._rows, {})
                mutate.assert_not_called()

    def test_cancelled_or_unknown_cancel_state_never_projects_old_reply(self):
        from core import desktop_memory_intent as mi
        snapshot = self.snapshot()
        for cancelled in (True, None, "false"):
            with self.subTest(cancelled=cancelled), patch.object(natural.time, "monotonic", return_value=10), \
                    patch.object(natural.time, "time", return_value=101), \
                    patch.object(natural, "binding", return_value=snapshot.context.binding):
                pending = natural.PendingProposals()
                with self.assertRaises(mi.IntentError):
                    pending.finish(None, snapshot, self.raw(), cancelled=cancelled)
                self.assertEqual(pending._rows, {})

    def test_success_claim_detector_is_shared_for_strict_and_projected_none(self):
        from core import desktop_memory_intent as mi
        snapshot = self.snapshot()
        for reply in ("已保存", "记住了", "已删除", "已更正", "已更新"):
            for blemish in (False, True):
                with self.subTest(reply=reply, blemish=blemish), \
                        patch.object(natural.time, "monotonic", return_value=10), \
                        patch.object(natural.time, "time", return_value=101), \
                        patch.object(natural, "binding", return_value=snapshot.context.binding):
                    pending = natural.PendingProposals()
                    if blemish:
                        with self.assertRaisesRegex(mi.IntentError, "unverified_success_claim"):
                            pending.finish(None, snapshot, self.raw(reply, blemish=True), cancelled=False)
                    else:
                        outcome = pending.finish(None, snapshot, self.raw(reply, blemish=False), cancelled=False)
                        self.assertNotEqual(outcome.text, reply)
                        self.assertIn("没有主机回执", outcome.warning)
                    self.assertEqual(pending._rows, {})

    def test_legal_none_keeps_existing_reply_and_empty_reply_behavior(self):
        snapshot = self.snapshot()
        for reply in ("嗯，我在听。", ""):
            with self.subTest(reply=reply), patch.object(natural.time, "monotonic", return_value=10), \
                    patch.object(natural.time, "time", return_value=101), \
                    patch.object(natural, "binding", return_value=snapshot.context.binding):
                outcome = natural.PendingProposals().finish(None, snapshot, self.raw(reply, blemish=False), cancelled=False)
                self.assertEqual(outcome.text, dm.guard_claim(reply))
                self.assertEqual(outcome.intent, "none")
                self.assertIsNone(outcome.proposal)

    def test_failure_categories_are_finite_and_never_echo_untrusted_error_text(self):
        from core import desktop_memory_intent as mi
        categories = {"text_invalid": "文本类型", "question_invalid": "追问字段", "duplicate_field": "重复字段"}
        for reason, label in categories.items():
            self.assertIn(label, natural.failure_note(mi.IntentError(reason)))
        private = "任意异常正文-合成secret"
        for error in (mi.IntentError(private), ValueError(private), OSError(private)):
            self.assertNotIn(private, natural.failure_note(error))



class NaturalM6ReliabilityTests(unittest.TestCase):
    def body(self, intent="none", reply="我陪你一起核对。", **changes):
        from test_desktop_memory_intent import BLUE, frame
        snapshot = natural.Snapshot(frame(), "fixture", TextTurnLimits(20, 1200))
        item = dict(intent=intent, source_id="", quote="", text="", target_id="", question="")
        if intent == "remember":
            item.update(source_id=snapshot.context.current.message_id, quote=BLUE, text=BLUE)
        item.update(changes)
        return snapshot, dict(version=1, reply=reply, memory=item)

    def finish(self, snapshot, raw):
        with patch.object(natural.time, "monotonic", return_value=10), \
                patch.object(natural.time, "time", return_value=101), \
                patch.object(natural, "binding", return_value=snapshot.context.binding), \
                patch.object(dm, "mutate") as mutate:
            pending = natural.PendingProposals()
            outcome = pending.finish(None, snapshot, raw, cancelled=False)
            mutate.assert_not_called()
            return pending, outcome

    def test_pretty_crlf_json_is_not_rejected_as_text(self):
        snapshot, body = self.body()
        raw = json.dumps(body, ensure_ascii=False, indent=2).replace("\n", "\r\n")
        pending, outcome = self.finish(snapshot, raw)
        self.assertEqual(outcome.text, body["reply"])
        self.assertEqual(pending._rows, {})

    def test_reply_crlf_is_normalized_without_touching_write_text(self):
        snapshot, body = self.body(reply="先看作业。\r\n再看看还有什么。")
        pending, outcome = self.finish(snapshot, json.dumps(body, ensure_ascii=False))
        self.assertEqual(outcome.text, "先看作业。\n再看看还有什么。")
        self.assertEqual(pending._rows, {})

    def test_only_unused_remember_null_fields_are_adapted(self):
        from core import desktop_memory_intent as mi
        snapshot, body = self.body("remember", target_id=None, question=None)
        raw = json.dumps(body, ensure_ascii=False)
        with self.assertRaisesRegex(mi.IntentError, "text_invalid"):
            mi.parse_response(snapshot.context, raw, live_binding=snapshot.context.binding, now=101, cancelled=False)
        pending, outcome = self.finish(snapshot, raw)
        self.assertEqual(outcome.intent, "remember")
        self.assertIsNotNone(outcome.proposal)
        self.assertEqual(len(pending._rows), 1)

    def test_safe_same_generation_reply_draft_is_preserved(self):
        snapshot, body = self.body("remember", reply="作业这件事，我陪你核对一下。")
        _, outcome = self.finish(snapshot, json.dumps(body, ensure_ascii=False))
        self.assertEqual(outcome.text, body["reply"])
        self.assertIsNotNone(outcome.proposal)

    def test_unsafe_or_empty_proposal_drafts_use_honest_fallback_not_success(self):
        replies = ("", "  ", "已保存", "已经删除", "记住了", "我已经更正了", "我会准时提醒你", "到时候叫你",
                   "已建立提醒", "闹钟设好了", "我会发送消息给你", "I have saved it", "Reminder scheduled", "帮你记住啦", "我替你保存了", "这条已归档", "我已把那条删掉了")
        for reply in replies:
            with self.subTest(reply=reply):
                snapshot, body = self.body("remember", reply=reply)
                pending, outcome = self.finish(snapshot, json.dumps(body, ensure_ascii=False))
                self.assertEqual(outcome.text, "先核对一下，确认后我再记。")
                self.assertIsNotNone(outcome.proposal)
                self.assertEqual(len(pending._rows), 1)
                self.assertNotIn("memory_notice", outcome.proposal)

    def test_correct_forget_fallbacks_remain_pending_and_safe_draft_unchanged(self):
        from core import desktop_memory_intent as mi
        from test_desktop_memory_intent import BLUE
        for intent in ("correct", "forget"):
            for reply in ("已删除", "这条我陪你再看一下。"):
                snapshot, body = self.body("remember", reply=reply)
                target = mi.Target("m_1234567890", "合成旧记忆", 1)
                context = dataclasses.replace(snapshot.context, targets=(target,))
                snapshot = dataclasses.replace(snapshot, context=context)
                body["memory"].update(intent=intent, target_id=target.memory_id,
                                      text=BLUE if intent == "correct" else "", question=None)
                _, outcome = self.finish(snapshot, json.dumps(body, ensure_ascii=False))
                self.assertEqual(outcome.intent, intent)
                fallback = {"correct": "先核对改动，确认后我再更新。", "forget": "先核对这条，确认后我再忘记。"}[intent]
                self.assertEqual(outcome.text, fallback if reply == "已删除" else reply)
                self.assertIsNotNone(outcome.proposal)

    def test_diagnostic_distinguishes_field_and_kind_without_input(self):
        from core import desktop_memory_intent as mi
        snapshot, body = self.body("remember", source_id=None)
        with self.assertRaises(mi.IntentError) as caught:
            self.finish(snapshot, json.dumps(body, ensure_ascii=False))
        self.assertEqual(caught.exception.field, "memory.source_id")
        self.assertEqual(caught.exception.kind, "type")
        note = natural.failure_note(caught.exception)
        self.assertIn("memory.source_id/type", note)
        self.assertNotIn(body["reply"], note)


class M7CompletionBindingTests(unittest.TestCase):
    def test_completion_metadata_cannot_skip_cancel_binding_or_original_deadline(self):
        from core import desktop_memory_intent as mi
        from core.natural_memory_transport import CompletionDiagnostic
        from test_desktop_memory_intent import frame
        snapshot = natural.Snapshot(frame(), "owned", TextTurnLimits(20, 1200))
        base = snapshot.context.binding
        cases = [(base, True, 10, 101, "request_cancelled"),
                 (base, None, 10, 101, "cancellation_invalid"),
                 (base, False, 20, 101, "turn_expired"),
                 (base, False, 10, 150, "turn_expired")]
        for field, value in (("scope", "changed"), ("persona_id", "p_87654321"),
                             ("history_epoch", 8), ("memory_revision", 8), ("request_id", "changed")):
            cases.append((dataclasses.replace(base, **{field: value}), False, 10, 101, "binding_changed"))
        for binding, cancelled, mono, wall, reason in cases:
            with self.subTest(reason=reason), patch.object(natural.time, "monotonic", return_value=mono), \
                    patch.object(natural.time, "time", return_value=wall), patch.object(natural, "binding", return_value=binding), \
                    patch.object(dm, "mutate") as mutate:
                pending = natural.PendingProposals()
                with self.assertRaisesRegex(mi.IntentError, reason):
                    pending.finish(None, snapshot, "OWNED_OLD_BODY", cancelled=cancelled,
                        completion=CompletionDiagnostic("length", "nonempty", True))
                self.assertEqual(pending._rows, {})
                mutate.assert_not_called()

    def test_invalid_completion_shape_and_missing_diagnostic_are_not_permissions(self):
        from core import desktop_memory_intent as mi
        from core.natural_memory_transport import CompletionDiagnostic
        from test_desktop_memory_intent import frame
        snapshot = natural.Snapshot(frame(), "owned", TextTurnLimits(20, 1200))
        for diagnostic, reason in (({}, "completion_invalid"),
                (CompletionDiagnostic("OWNED_PRIVATE", "nonempty", False), "completion_invalid"),
                (None, "response_invalid"), (CompletionDiagnostic("unknown", "nonempty", False), "response_invalid")):
            with self.subTest(reason=reason), patch.object(natural.time, "monotonic", return_value=10), \
                    patch.object(natural.time, "time", return_value=101), patch.object(natural, "binding", return_value=snapshot.context.binding):
                pending = natural.PendingProposals()
                with self.assertRaisesRegex(mi.IntentError, reason):
                    pending.finish(None, snapshot, "OWNED_INVALID_BODY", cancelled=False, completion=diagnostic)
                self.assertEqual(pending._rows, {})
        for error in (mi.IntentError("OWNED_PRIVATE_EXCEPTION"), mi.IntentError("completion_length")):
            self.assertNotIn("OWNED_PRIVATE", natural.failure_note(error))


if __name__ == "__main__":
    unittest.main()
