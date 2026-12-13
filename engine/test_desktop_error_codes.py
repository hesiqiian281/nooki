"""后端错误体统一带 code：界面按 code 分支，不去匹配中文文案。"""
import importlib
import json
import unittest
from unittest.mock import patch

import nonebot

from test_desktop_memory import MemoryFixture
from test_desktop_relation import Request


def body_of(response):
    return json.loads(response.body.decode("utf-8"))


class ErrorShapeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init()
        cls.app = importlib.import_module("plugins.desktop_app")

    def test_known_status_maps_to_a_stable_code(self):
        expected = {400: "bad_request", 401: "unauthorized", 403: "forbidden",
                    404: "not_found", 409: "conflict", 413: "payload_too_large",
                    429: "too_many_requests", 499: "client_closed", 500: "internal_error"}
        for status, code in expected.items():
            response = self.app._error("出错了", status)
            payload = body_of(response)
            self.assertEqual(response.status_code, status)
            self.assertIs(payload["ok"], False)
            self.assertEqual(payload["code"], code, status)
            self.assertEqual(payload["message"], "出错了")
            self.assertEqual(payload["error"], "出错了")

    def test_unknown_status_still_gets_a_code(self):
        payload = body_of(self.app._error("坏了", 503))
        self.assertEqual(payload["code"], "http_503")

    def test_caller_can_name_a_more_specific_code(self):
        payload = body_of(self.app._error("角色不存在", 400, "persona_missing"))
        self.assertEqual(payload["code"], "persona_missing")
        self.assertEqual(payload["message"], "角色不存在")


class RouteErrorCodeTests(MemoryFixture, unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init()
        cls.app = importlib.import_module("plugins.desktop_app")

    def setUp(self):
        super().setUp()
        self.stack.enter_context(patch.object(self.app, "_APP_TOKEN", "test-token"))

    async def test_missing_token_answers_401_with_code_unauthorized(self):
        response = await self.app._memory_mutate(Request({}, authorized=False))
        payload = body_of(response)
        self.assertEqual(response.status_code, 401)
        self.assertEqual(payload["code"], "unauthorized")
        self.assertEqual(payload["message"], payload["error"])

    async def test_unknown_persona_answers_400_with_code_bad_request(self):
        response = await self.app._memory_mutate(
            Request({"persona_id": "p_missing", "facts_revision": "a" * 64}))
        payload = body_of(response)
        self.assertEqual(response.status_code, 400)
        self.assertEqual(payload["code"], "bad_request")
        self.assertEqual(payload["message"], "角色不存在")

