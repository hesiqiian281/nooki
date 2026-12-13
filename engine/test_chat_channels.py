"""Direct desktop transport tests; no real models, NapCat, or user data."""
import ast
import asyncio
import importlib
import os
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

import nonebot
from core import chat_channels, chatlog, napcat
from core.chat_service import ChatResponse
from test_desktop_memory import MemoryFixture
from test_desktop_relation import Request, A, SCOPE


class ChannelPolicyTests(unittest.TestCase):
    def test_desktop_defaults_off_and_qq_is_explicit_opt_in(self):
        self.assertFalse(chat_channels.qq_channel_enabled({"DESKTOP_APP_MODE": "1"}))
        for value in ("0", "true", "yes", "", "2"):
            self.assertFalse(chat_channels.qq_channel_enabled(
                {"DESKTOP_APP_MODE": "1", "DESKTOP_QQ_ENABLED": value}))
        self.assertTrue(chat_channels.qq_channel_enabled(
            {"DESKTOP_APP_MODE": "1", "DESKTOP_QQ_ENABLED": "1"}))
        self.assertTrue(chat_channels.qq_channel_enabled({}))
        self.assertTrue(chat_channels.qq_channel_enabled({"DESKTOP_QQ_ENABLED": "0"}))

    def test_actual_entry_registers_adapter_only_in_qq_mode(self):
        # Execute the actual startup policy statements with fake NoneBot,
        # not a listening server or scheduled tasks.
        tree = ast.parse((Path(__file__).parent / "bot.py").read_text(encoding="utf-8"))
        statements = [node for node in tree.body if
            isinstance(node, ast.FunctionDef) and node.name == "_configure_onebot"
            or isinstance(node, ast.If) and ast.unparse(node.test) == "qq_channel_enabled()"]
        self.assertEqual(len(statements), 3)
        for env, expected in (({"DESKTOP_APP_MODE": "1"}, False),
                              ({"DESKTOP_APP_MODE": "1", "DESKTOP_QQ_ENABLED": "1"}, True),
                              ({}, True)):
            driver = SimpleNamespace(register_adapter=Mock())
            validate = Mock()
            resolve = Mock(return_value="test-only-token")
            with patch.dict(os.environ, env, clear=True):
                exec(compile(ast.Module(body=statements, type_ignores=[]), "bot-policy", "exec"),
                     {"qq_channel_enabled": chat_channels.qq_channel_enabled,
                      "os": os, "logger": Mock(), "driver": driver,
                      "OneBotV11Adapter": "fake-adapter",
                      "resolve_onebot_access_token": resolve, "validate_onebot_bind": validate})
            self.assertEqual(driver.register_adapter.call_count, int(expected))
            self.assertEqual(resolve.call_count, int(expected))
            validate.assert_called_once_with("127.0.0.1", "test-only-token" if expected else "")

    def test_disabled_mode_never_constructs_napcat_http_client(self):
        with patch.dict(os.environ, {"DESKTOP_APP_MODE": "1", "DESKTOP_QQ_ENABLED": "0"}), \
                patch.object(napcat.httpx, "AsyncClient") as client:
            with self.assertRaises(napcat.NapCatError):
                napcat._client()
            client.assert_not_called()


class DesktopDirectChatTests(MemoryFixture, unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init()
        cls.app = importlib.import_module("plugins.desktop_app")

    def setUp(self):
        super().setUp()
        self.stack.enter_context(patch.dict(os.environ,
            {"DESKTOP_APP_MODE": "1", "DESKTOP_QQ_ENABLED": "0"}))
        self.stack.enter_context(patch.object(self.app, "_APP_TOKEN", "test-token"))
        self.stack.enter_context(patch.object(self.app, "_CHAT_LOCK", asyncio.Lock()))
        self.stack.enter_context(patch.object(self.app.chat_compaction, "schedule_if_needed"))
        self.stack.enter_context(patch.object(self.app.clock, "context", return_value="合成时间"))

    async def test_napcat_status_and_qr_do_not_probe_or_read_configuration(self):
        with patch.object(self.app, "_napcat_config_summary") as read, \
                patch.object(self.app, "_onebot_status", AsyncMock()) as bots, \
                patch.object(napcat, "_call", AsyncMock()) as network:
            result = await self.app._napcat_status(Request({}))
            self.assertFalse(result["enabled"])
            self.assertFalse(result["onebot_connected"])
            self.assertEqual((await self.app._napcat_qrcode(Request({}))).status_code, 409)
            self.assertFalse((await napcat.status())["enabled"])
            read.assert_not_called()
            bots.assert_not_awaited()
            network.assert_not_awaited()

    async def test_persona_chat_and_memory_work_without_qq_and_never_send_to_bot(self):
        self.mutate(text="我不喝咖啡")
        with patch.object(self.app, "get_bots", side_effect=AssertionError("No QQ access")), \
                patch.object(napcat, "_client", side_effect=AssertionError("No NapCat access")), \
                patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(
                    return_value=ChatResponse("在呢。", "desktop", SCOPE))) as model:
            result = await self.app._send_chat(Request({"text": "咖啡呢", "persona_id": A,
                "request_id": "direct-channel-1", "mode": "hybrid"}))
            self.assertTrue(result["ok"])
            request = model.await_args.args[0]
            self.assertEqual(request.channel, "desktop")
            self.assertEqual(request.conversation_id, SCOPE)
            self.assertIn("我不喝咖啡", request.system)
            self.assertTrue(chatlog.recent(SCOPE, for_model=False))
            self.assertEqual(chatlog.recent("private:12345", for_model=False), [])

    async def test_authentication_still_required_with_qq_disabled(self):
        request = Request({"text": "你好"})
        request.headers.clear()
        with patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock()) as model:
            self.assertEqual((await self.app._send_chat(request)).status_code, 401)
            self.assertEqual((await self.app._napcat_status(request)).status_code, 401)
            model.assert_not_awaited()
