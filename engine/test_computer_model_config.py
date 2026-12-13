import unittest
from unittest.mock import AsyncMock, patch
from core import config, computer_model_config, llm
from core.computer_assist_agent import run_computer_assist


class ComputerRecipientTests(unittest.IsolatedAsyncioTestCase):
    def test_public_recipient_has_no_key_query_path_or_user_credentials(self):
        with patch.object(config, "BASE_URL", "https://model.example/v1?token=private"), \
             patch.object(config, "API_KEY", "private-key"), patch.object(config, "VISION_MODEL", "test-vision"):
            value = computer_model_config.summary()
            self.assertEqual(value["recipient"], "https://model.example")
            self.assertNotIn("private", str(value))
            self.assertTrue(value["configured"])
            self.assertEqual(value["vision_tools"], "unverified")
            first = value["revision"]
            with patch.object(config, "API_KEY", "different-key"):
                self.assertNotEqual(first, computer_model_config.revision())

    def test_malformed_or_missing_vision_config_is_not_ready(self):
        for url in ["file:///tmp", "https://user:password@example.com", "https://example.com:bad"]:
            with patch.object(config, "BASE_URL", url):
                self.assertFalse(computer_model_config.summary()["configured"])
        with patch.object(config, "VISION_MODEL", ""):
            self.assertFalse(computer_model_config.summary()["configured"])

    async def test_changed_recipient_stops_before_image_preparation_and_model(self):
        with patch("core.computer_assist_agent.desktop_media.prepare_uploads", new=AsyncMock()) as prepare:
            with self.assertRaisesRegex(ValueError, "接收方"):
                await run_computer_assist("private-image", "test", "title", "a" * 48, 10, 120,
                                         configuration_revision="0" * 64)
            prepare.assert_not_awaited()

    async def test_tool_adapter_forwards_pin_internally_not_as_a_model_tool(self):
        with patch.object(llm, "_post", new=AsyncMock(return_value={"content": "test"})) as post:
            await llm.chat_tool_turn([{"role": "user", "content": "text"}], [{"type": "function"}],
                                     computer_configuration_revision="a" * 64)
            self.assertEqual(post.call_args.kwargs["computer_configuration_revision"], "a" * 64)

    async def test_post_refuses_stale_config_before_network(self):
        with patch.object(llm.httpx, "AsyncClient") as client:
            with self.assertRaisesRegex(llm.LLMError, "接收方"):
                await llm._post("test", [], computer_configuration_revision="0" * 64)
            client.assert_not_called()

    async def test_text_only_followup_keeps_approved_vision_model(self):
        with patch.object(config, "VISION_MODEL", "approved-vision"), \
             patch.object(config, "MODEL", "different-chat"), \
             patch.object(llm, "_post", new=AsyncMock(return_value={"content": "done"})) as post:
            await llm.chat_tool_turn([{"role": "user", "content": "text"}], [{"type": "function"}],
                                    computer_configuration_revision=computer_model_config.revision())
            self.assertEqual(post.call_args.args[0], "approved-vision")

    async def test_recipient_change_while_queued_refuses_network(self):
        class Queue:
            async def __aenter__(self):
                config.API_KEY = "changed-while-queued"
            async def __aexit__(self, *_args):
                return False
        with patch.object(config, "API_KEY", "before-queue"), \
             patch.object(config, "BASE_URL", "https://model.example/v1"), \
             patch.object(config, "VISION_MODEL", "test"), patch.object(llm.usage, "over_budget", return_value=False), \
             patch.object(llm, "_semaphore", return_value=Queue()), patch.object(llm.httpx, "AsyncClient") as factory:
            client = AsyncMock(); factory.return_value.__aenter__.return_value = client
            with self.assertRaisesRegex(llm.LLMError, "接收方"):
                await llm._post("test", [], computer_configuration_revision=computer_model_config.revision())
            client.post.assert_not_awaited()

    async def test_recipient_change_before_sampling_fallback_or_retry_blocks_second_post(self):
        for status in [400, 503]:
            with patch.object(config, "API_KEY", "approved-key"), \
                 patch.object(config, "BASE_URL", "https://model.example/v1"), \
                 patch.object(config, "VISION_MODEL", "test"), patch.object(config, "SAMPLING_EXTRAS", True), \
                 patch.object(config, "LLM_RETRIES", 1), patch.object(llm.usage, "over_budget", return_value=False), \
                 patch.object(llm.asyncio, "sleep", new=AsyncMock()), patch.object(llm.httpx, "AsyncClient") as factory:
                client = AsyncMock(); factory.return_value.__aenter__.return_value = client
                async def changed(*_args, **_kwargs):
                    config.API_KEY = "no-longer-approved"
                    response = unittest.mock.Mock(); response.status_code = status
                    return response
                client.post.side_effect = changed
                with self.assertRaisesRegex(llm.LLMError, "接收方"):
                    await llm._post("test", [], computer_configuration_revision=computer_model_config.revision())
                self.assertEqual(client.post.await_count, 1)
