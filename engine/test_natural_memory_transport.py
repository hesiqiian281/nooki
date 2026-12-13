"""NL-M7: owned HTTP fixtures only; no real provider, data or credentials."""
import asyncio
import dataclasses
import time
import unittest
from contextlib import ExitStack
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
from core import computer_model_config, config, llm, media_usage
from core.chat_service import ChatRequest, ChatService, TextTurnLimits
from core.natural_memory_transport import (
    CompletionDiagnostic, NaturalMemoryPolicy, completion_diagnostic, valid_completion,
)


class NaturalTransportTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.stack.enter_context(patch.multiple(config, PROVIDER="deepseek", MODEL="fixture",
            BASE_URL="https://fixture.invalid", API_KEY="fixture-only", SAMPLING_EXTRAS=False,
            LLM_RETRIES=3, REQUEST_TIMEOUT=90))
        self.stack.enter_context(patch.object(llm, "_SEMAPHORE", None))
        self.stack.enter_context(patch.object(llm.usage, "over_budget", return_value=False))
        self.record = self.stack.enter_context(patch.object(llm.usage, "record"))
        self.stack.enter_context(patch.object(media_usage, "note_llm_usage"))
        self.client = MagicMock()
        self.client.__aenter__ = AsyncMock(return_value=self.client)
        self.client.__aexit__ = AsyncMock(return_value=False)
        self.client.post = AsyncMock(return_value=self.response())
        self.stack.enter_context(patch.object(llm.httpx, "AsyncClient", return_value=self.client))

    def policy(self):
        return NaturalMemoryPolicy("deepseek", "fixture", "https://fixture.invalid")

    def request(self, *, owned=True, json_mode=True):
        limits = TextTurnLimits(time.monotonic() + 10, 1200, json_mode,
                                self.policy() if owned else None)
        return ChatRequest("desktop", "fixture-scope", "local-user", "fixture-envelope",
                           history=({"role": "assistant", "content": "owned-history"},),
                           system="owned-system", text_turn_limits=limits)

    def response(self, content=" \r\n{\"version\":1}\r\n ", reason="stop", **message):
        return httpx.Response(200, json={"choices": [{"finish_reason": reason,
            "message": {"content": content, **message}}],
            "usage": {"prompt_tokens": 4, "completion_tokens": 2, "total_tokens": 6}},
            request=httpx.Request("POST", "https://fixture.invalid/chat/completions"))

    async def test_owned_policy_only_adds_two_wire_fields_and_preserves_content(self):
        result = await ChatService().generate(self.request())
        payload = self.client.post.await_args.kwargs["json"]
        self.assertEqual(set(payload), {"model", "messages", "temperature", "max_tokens", "stream", "response_format", "thinking"})
        self.assertEqual(payload["thinking"], {"type": "disabled"})
        self.assertEqual(payload["response_format"], {"type": "json_object"})
        self.assertEqual(payload["max_tokens"], 1200)
        self.assertEqual(result.content, ' \r\n{"version":1}\r\n ')
        self.assertEqual(result.completion, CompletionDiagnostic("stop", "nonempty", False))
        self.assertEqual(payload["messages"], [{"role": "system", "content": "owned-system"},
            {"role": "assistant", "content": "owned-history"}, {"role": "user", "content": "fixture-envelope"}])
        self.client.post.assert_awaited_once()
        self.record.assert_called_once_with("fixture", {"prompt_tokens": 4, "completion_tokens": 2, "total_tokens": 6})

    async def test_json_object_alone_is_not_candidate_ownership(self):
        result = await ChatService().generate(self.request(owned=False))
        self.assertNotIn("thinking", self.client.post.await_args.kwargs["json"])
        self.assertEqual(result.content, '{"version":1}')
        self.assertIsNone(result.completion)

    async def test_ordinary_chat_retains_explicit_sampling_configuration(self):
        with patch.object(config, "SAMPLING_EXTRAS", True):
            await ChatService().generate(dataclasses.replace(self.request(owned=False), text_turn_limits=None))
        payload = self.client.post.await_args.kwargs["json"]
        self.assertEqual(payload["frequency_penalty"], config.FREQUENCY_PENALTY)
        self.assertEqual(payload["presence_penalty"], config.PRESENCE_PENALTY)
        self.assertEqual(payload["top_p"], config.TOP_P)
        self.assertNotIn("response_format", payload)
        self.client.post.assert_awaited_once()

    async def test_ordinary_qq_desktop_and_other_provider_omit_all_new_fields(self):
        for provider, channel in (("deepseek", "qq_private"), ("deepseek", "desktop"), ("custom", "desktop")):
            with self.subTest(provider=provider, channel=channel), patch.object(config, "PROVIDER", provider):
                request = dataclasses.replace(self.request(owned=False), channel=channel, text_turn_limits=None)
                result = await ChatService().generate(request)
                payload = self.client.post.await_args.kwargs["json"]
                self.assertEqual(set(payload), {"model", "messages", "temperature", "max_tokens", "stream"})
                self.assertIsNone(result.completion)
                self.assertEqual(result.content, '{"version":1}')

    async def test_policy_types_provider_channel_images_and_json_mode_fail_before_model(self):
        bad = [True, {}, "deepseek", dataclasses.replace(self.policy(), provider="custom"),
               dataclasses.replace(self.policy(), model=1), dataclasses.replace(self.policy(), base_url=None)]
        request = self.request()
        for policy in bad:
            with self.subTest(policy=type(policy).__name__), self.assertRaises(ValueError):
                await ChatService().generate(dataclasses.replace(request,
                    text_turn_limits=dataclasses.replace(request.text_turn_limits, natural_memory=policy)))
        for changed in (dataclasses.replace(request, channel="qq_private"),
                        dataclasses.replace(request, actor_id="other"),
                        dataclasses.replace(request, image_urls=("fixture",)),
                        self.request(json_mode=False)):
            with self.assertRaises(ValueError):
                await ChatService().generate(changed)
        self.client.post.assert_not_called()

    async def test_frozen_provider_model_and_base_url_changes_never_post(self):
        request = self.request()
        for key, value in (("PROVIDER", "custom"), ("MODEL", "changed"), ("BASE_URL", "https://changed.invalid")):
            with self.subTest(key=key), patch.object(config, key, value), self.assertRaises(ValueError):
                await ChatService().generate(request)
        self.client.post.assert_not_called()

    async def test_configuration_change_while_waiting_for_transport_fails_closed(self):
        for key in ("PROVIDER", "MODEL", "BASE_URL"):
            class ChangedGate:
                async def __aenter__(gate):
                    self.stack.enter_context(patch.object(config, key, "changed"))
                async def __aexit__(gate, *args):
                    return False
            with self.subTest(key=key), patch.multiple(config, PROVIDER="deepseek", MODEL="fixture", BASE_URL="https://fixture.invalid"), \
                    patch.object(llm, "_semaphore", return_value=ChangedGate()), self.assertRaises(llm.LLMError):
                await ChatService().generate(self.request())
        self.client.post.assert_not_called()

    async def test_400_500_timeout_each_one_post_no_fallback_no_exception_body(self):
        for code in (400, 500, "timeout"):
            self.client.post.reset_mock()
            self.client.post.side_effect = httpx.ReadTimeout("OWNED_PRIVATE_EXCEPTION") if code == "timeout" else None
            self.client.post.return_value = httpx.Response(code if type(code) is int else 200,
                text="OWNED_PRIVATE_BODY", request=httpx.Request("POST", "https://fixture.invalid"))
            with self.subTest(code=code), patch.object(config, "SAMPLING_EXTRAS", True), self.assertRaises(llm.LLMError) as raised:
                await ChatService().generate(self.request())
            self.assertNotIn("OWNED_PRIVATE", str(raised.exception))
            self.client.post.assert_awaited_once()
        self.record.assert_not_called()

    async def test_completion_states_are_real_and_finite_without_reasoning_text(self):
        for raw, state in (("", "empty"), (" \r\n\t", "whitespace"), (None, "type"), ([], "type"), ("json", "nonempty")):
            self.client.post.return_value = self.response(raw, "length", reasoning_content="OWNED_REASONING")
            result = await ChatService().generate(self.request())
            self.assertEqual(result.completion, CompletionDiagnostic("length", state, True))
            self.assertNotIn("OWNED_REASONING", repr(result.completion))
        for reason, expected in (("content_filter", "filter"), ("forged-finish", "unknown"), (None, "unknown")):
            self.client.post.return_value = self.response(reason=reason)
            result = await ChatService().generate(self.request())
            self.assertEqual(result.completion.finish_reason, expected)

    async def test_tool_payload_or_raw_message_cannot_enter_owned_text_policy(self):
        options = dict(natural_memory_policy=self.policy(), natural_memory_observer=lambda x: None,
            response_format={"type": "json_object"}, retry_limit=0, max_tokens=1200)
        for extra in ({"tools": []}, {"return_message": True}, {"computer_configuration_revision": "fixture"}, {"retry_limit": False}, {"thinking": {"type": "enabled"}}, {"unknown": "private"}):
            with self.subTest(extra=list(extra)), self.assertRaises(llm.LLMError):
                await llm._post("fixture", [], **{**options, **extra})
        for call in (lambda: llm.chat_vision("fixture", [], **options),
                     lambda: llm.chat_with_history([], "fixture", ["fixture"], **options)):
            with self.assertRaises(llm.LLMError):
                await call()
        self.client.post.assert_not_called()

    async def test_tool_call_content_is_not_allowed_as_a_text_proposal(self):
        self.client.post.return_value = self.response(tool_calls=[{"id": "owned-tool"}])
        result = await ChatService().generate(self.request())
        self.assertEqual(result.completion.content_state, "type")

    async def test_original_deadline_cancel_and_daily_budget_remain_in_force(self):
        request = self.request()
        with self.assertRaises(TimeoutError):
            await ChatService().generate(dataclasses.replace(request,
                text_turn_limits=dataclasses.replace(request.text_turn_limits, deadline=time.monotonic()-1)))
        with patch.object(llm.usage, "over_budget", return_value=True), patch.object(llm.usage, "should_warn", return_value=False), self.assertRaises(llm.LLMError):
            await ChatService().generate(request)
        self.client.post.assert_not_called()
        ended = asyncio.Event()
        async def blocked(*args, **kwargs):
            try:
                await asyncio.Event().wait()
            finally:
                ended.set()
        self.client.post.side_effect = blocked
        with self.assertRaises(TimeoutError):
            await ChatService().generate(dataclasses.replace(request,
                text_turn_limits=dataclasses.replace(request.text_turn_limits, deadline=time.monotonic()+.03)))
        self.assertTrue(ended.is_set())
        self.client.post.assert_awaited_once()

    def test_diagnostic_reasons_and_shapes_never_retain_arbitrary_data(self):
        class DoNotRead:
            def __bool__(self):
                raise AssertionError("reasoning was read")
            def __str__(self):
                raise AssertionError("reasoning was read")
        result = completion_diagnostic({}, {"content": "ok", "reasoning_content": DoNotRead()})
        self.assertEqual(result, CompletionDiagnostic("unknown", "nonempty", True))
        for forged in ({}, True, CompletionDiagnostic("OWNED_PRIVATE", "nonempty", False),
                       CompletionDiagnostic("stop", "OWNED_PRIVATE", False), CompletionDiagnostic("stop", "nonempty", 1)):
            self.assertFalse(valid_completion(forged))

    async def test_malformed_http_json_and_transport_error_never_log_arbitrary_exception(self):
        for value in (httpx.Response(200, text="OWNED_PRIVATE_BODY", request=httpx.Request("POST", "https://fixture.invalid")),
                      httpx.ConnectError("OWNED_PRIVATE_EXCEPTION")):
            self.client.post.reset_mock()
            self.client.post.side_effect = value if isinstance(value, Exception) else None
            if not isinstance(value, Exception):
                self.client.post.return_value = value
            with patch.object(llm.logger, "exception") as unsafe_log, self.assertRaises(llm.LLMError) as raised:
                await ChatService().generate(self.request())
            self.assertNotIn("OWNED_PRIVATE", str(raised.exception))
            unsafe_log.assert_not_called()
            self.client.post.assert_awaited_once()

    async def test_legacy_tool_readonly_and_vision_payloads_gain_no_candidate_fields(self):
        async def track(kind, call):
            return await call()
        tools = [{"type": "function", "function": {"name": "owned", "parameters": {"type": "object"}}}]
        with patch.object(llm, "_guard_vision"), patch.object(media_usage, "track", side_effect=track):
            for call in (lambda: llm.chat_tool_turn([{"role": "user", "content": "owned"}], tools, retry_limit=0),
                         lambda: llm.chat_readonly_turn([{"role": "user", "content": "owned"}], [],
                             computer_configuration_revision=computer_model_config.revision()),
                         lambda: llm.chat_vision("owned", ["https://owned.invalid/image"], retry_limit=0)):
                await call()
                payload = self.client.post.await_args.kwargs["json"]
                self.assertNotIn("thinking", payload)
                self.assertNotIn("response_format", payload)
                self.assertFalse(any(k.startswith("natural_memory") for k in payload))
