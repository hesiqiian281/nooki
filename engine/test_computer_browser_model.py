"""Real model entry/payload, with a fake HTTP client; never sends a real request."""
import unittest
from unittest.mock import AsyncMock, patch
import httpx
from core import llm


class BrowserModelTests(unittest.IsolatedAsyncioTestCase):
    async def call(self, status=200):
        messages = [{"role": "user", "content": "fixture"}]
        response = httpx.Response(status, request=httpx.Request("POST", "https://fixture.invalid/chat/completions"),
                                  json={"choices": [{"message": {"role": "assistant", "content": "visible only"}}]})
        client = AsyncMock()
        client.__aenter__.return_value = client
        client.post.return_value = response
        with patch.multiple(llm.config, API_KEY="fixture-only", BASE_URL="https://fixture.invalid",
                            VISION_MODEL="fixture", SAMPLING_EXTRAS=True, LLM_RETRIES=3), \
                patch("core.computer_model_config.revision", return_value="b" * 64), \
                patch.object(llm.usage, "over_budget", return_value=False), \
                patch.object(llm.httpx, "AsyncClient", return_value=client):
            try:
                result = await llm.chat_readonly_turn(messages, [], computer_configuration_revision="b" * 64)
                return client, result
            except llm.LLMError:
                return client, None

    async def test_actual_http_payload_omits_tools_and_tool_choice(self):
        client, result = await self.call()
        client.post.assert_awaited_once()
        body = client.post.await_args.kwargs["json"]
        self.assertNotIn("tools", body)
        self.assertNotIn("tool_choice", body)
        self.assertEqual(body["model"], "fixture")
        self.assertEqual(result["content"], "visible only")

    async def test_no_retry_or_sampling_fallback_on_400_429_500(self):
        for status in (400, 429, 500):
            client, result = await self.call(status)
            client.post.assert_awaited_once()
            self.assertIsNone(result)

    async def test_tools_or_unpinned_configuration_never_reach_http(self):
        with patch.object(llm, "_post", AsyncMock()) as post:
            for tools, revision in (([{}], "b" * 64), (None, "b" * 64), ([], None)):
                with self.assertRaises(llm.LLMError):
                    await llm.chat_readonly_turn([], tools, computer_configuration_revision=revision)
            post.assert_not_awaited()

    async def test_operating_entry_forwards_zero_retry_for_errors_and_timeout(self):
        tool = {"type": "function", "function": {"name": "computer_screenshot", "parameters": {"type": "object"}}}
        for outcome in (400, 429, 500, "timeout"):
            client = AsyncMock(); client.__aenter__.return_value = client
            if outcome == "timeout":
                client.post.side_effect = httpx.ReadTimeout("fixture")
            else:
                client.post.return_value = httpx.Response(outcome,
                    request=httpx.Request("POST", "https://fixture.invalid/chat/completions"), json={})
            with patch.multiple(llm.config, API_KEY="fixture-only", BASE_URL="https://fixture.invalid",
                                VISION_MODEL="fixture", SAMPLING_EXTRAS=True, LLM_RETRIES=3), \
                    patch("core.computer_model_config.revision", return_value="b" * 64), \
                    patch.object(llm.usage, "over_budget", return_value=False), \
                    patch.object(llm.httpx, "AsyncClient", return_value=client):
                with self.assertRaises(llm.LLMError):
                    await llm.chat_tool_turn([{"role": "user", "content": "fixture"}], [tool],
                        computer_configuration_revision="b" * 64, retry_limit=0)
            client.post.assert_awaited_once()

    async def test_unspecified_retry_behavior_is_preserved_for_other_tool_users(self):
        post = AsyncMock(return_value={"role": "assistant", "content": "fixture"})
        with patch.object(llm, "_post", post):
            await llm.chat_tool_turn([{"role": "user", "content": "fixture"}], [{}])
        self.assertNotIn("retry_limit", post.await_args.kwargs)
