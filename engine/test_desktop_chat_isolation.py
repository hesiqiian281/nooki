"""桌面聊天通道的并发与会话隔离：不同会话不互相堵，同一会话照旧排队，断开即取消。"""
import asyncio
import importlib
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import nonebot
from core.chat_service import ChatResponse
from test_desktop_memory import MemoryFixture
from test_desktop_relation import Request, A, B


class ConcurrencyProbe:
    """记录同时在跑的生成数，用来分辨「排队」和「并行」。"""

    def __init__(self, seconds=0.05):
        self.seconds = seconds
        self.active = 0
        self.max_active = 0
        self.calls = 0
        self.cancelled = 0

    async def __call__(self, chat_request):
        self.calls += 1
        self.active += 1
        self.max_active = max(self.max_active, self.active)
        try:
            await asyncio.sleep(self.seconds)
        except asyncio.CancelledError:
            self.cancelled += 1
            raise
        finally:
            self.active -= 1
        return ChatResponse(content="好的", channel="desktop",
                            conversation_id=chat_request.conversation_id)


class ChatIsolationTests(MemoryFixture, unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init()
        cls.app = importlib.import_module("plugins.desktop_app")

    def setUp(self):
        super().setUp()
        self.stack.enter_context(patch.object(self.app, "_APP_TOKEN", "test-token"))
        self.stack.enter_context(patch.object(self.app.clock, "context", return_value="时间上下文"))
        self.stack.enter_context(patch.object(self.app.chat_compaction, "schedule_if_needed"))

    def service(self, probe):
        return self.stack.enter_context(
            patch.object(self.app, "_CHAT_SERVICE", SimpleNamespace(generate=probe)))

    def send(self, persona, request_id, *, disconnected=False):
        return self.app._send_chat(
            Request({"text": "咖啡", "persona_id": persona, "request_id": request_id},
                    disconnected=disconnected))

    async def test_two_conversations_run_at_the_same_time(self):
        probe = ConcurrencyProbe()
        self.service(probe)
        results = await asyncio.gather(self.send(A, "iso-a-1"), self.send(B, "iso-b-1"))
        self.assertEqual([result["ok"] for result in results], [True, True])
        self.assertEqual(probe.calls, 2)
        self.assertEqual(probe.max_active, 2, "两个不同会话应该同时在跑，而不是排队")

    async def test_the_same_conversation_still_queues(self):
        probe = ConcurrencyProbe()
        self.service(probe)
        results = await asyncio.gather(self.send(A, "iso-a-2"), self.send(A, "iso-a-3"))
        self.assertEqual([result["ok"] for result in results], [True, True])
        self.assertEqual(probe.max_active, 1, "同一个会话必须排队，别把两次回复写串")

    async def test_a_disconnected_client_cancels_the_generation(self):
        probe = ConcurrencyProbe(seconds=5)
        self.service(probe)
        self.stack.enter_context(patch.object(self.app, "_DISCONNECT_POLL_SECONDS", 0.01))
        with self.assertRaises(asyncio.CancelledError):
            await asyncio.wait_for(self.send(A, "iso-a-4", disconnected=True), timeout=2)
        self.assertEqual(probe.calls, 1)
        self.assertEqual(probe.cancelled, 1, "生成必须被真的取消，而不是留着在后台跑完")
        self.assertEqual(probe.active, 0)

    async def test_a_finished_generation_is_not_cancelled_after_the_fact(self):
        probe = ConcurrencyProbe(seconds=0)
        self.service(probe)
        self.stack.enter_context(patch.object(self.app, "_DISCONNECT_POLL_SECONDS", 0.01))
        result = await self.send(A, "iso-a-5", disconnected=True)
        # 生成已经跑完了就不再取消它；但既然客户端走了，回复照旧不落库、关系不更新。
        self.assertEqual(result.status_code, 499)
        self.assertEqual(probe.cancelled, 0)

