"""M1 tests: httpx.AsyncClient connection pooling, SSE streaming, and reply code-block protection."""
import json
import unittest
from unittest.mock import patch

import httpx

from core import chat_service, config, llm, reply


class _FakeStreamResponse:
    def __init__(self, status_code=200, headers=None, lines=None, raw_body=b""):
        self.status_code = status_code
        self.headers = headers or {"content-type": "text/event-stream; charset=utf-8"}
        self._lines = list(lines or [])
        self._raw_body = raw_body
        self.text = raw_body.decode("utf-8", errors="replace")

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def aread(self):
        return self._raw_body

    def raise_for_status(self):
        if self.status_code >= 400:
            req = httpx.Request("POST", "https://example.invalid/v1/chat/completions")
            resp = httpx.Response(self.status_code, request=req, content=self._raw_body)
            raise httpx.HTTPStatusError("err", request=req, response=resp)

    async def aiter_lines(self):
        for item in self._lines:
            if isinstance(item, Exception):
                raise item
            yield item


class LlmPoolAndStreamTests(unittest.IsolatedAsyncioTestCase):
    async def asyncTearDown(self):
        await llm.close_shared_clients()

    async def test_pooled_client_reused_within_loop_and_closed_cleanly(self):
        c1 = llm._get_pooled_client()
        c2 = llm._get_pooled_client()
        self.assertIs(c1, c2)
        self.assertFalse(c1.is_closed)
        await llm.close_shared_clients()
        self.assertTrue(c1.is_closed)
        c3 = llm._get_pooled_client()
        self.assertIsNot(c1, c3)

    async def test_post_stream_emits_deltas_and_assembles_reply(self):
        deltas = []

        sse_lines = [
            'data: {"choices":[{"delta":{"content":"你好，"}}]}',
            "",
            'data: {"choices":[{"delta":{"content":"我是鲸鱼娘！"}}],"usage":{"prompt_tokens":10,"completion_tokens":6,"total_tokens":16}}',
            "data: [DONE]",
        ]

        class _FakeClient:
            def __init__(self, **_kw):
                self.stream_calls = 0

            async def __aenter__(self):
                return self

            async def __aexit__(self, exc_type, exc, tb):
                return False

            def stream(self, method, url, **_kw):
                self.stream_calls += 1
                return _FakeStreamResponse(lines=sse_lines)

        fake_client = _FakeClient()
        with (
            patch.object(config, "API_KEY", "test-key"),
            patch.object(config, "BASE_URL", "https://example.invalid/v1"),
            patch.object(config, "MODEL", "deepseek-chat"),
            patch.object(llm.httpx, "AsyncClient", return_value=fake_client),
            patch.object(llm.usage, "over_budget", return_value=False),
            patch.object(llm.usage, "record") as mock_record,
        ):
            out = await llm.chat_with_history_stream(
                [],
                "打个招呼",
                system="你是鲸鱼娘",
                on_delta=lambda piece: deltas.append(piece),
            )
        self.assertEqual(out, "你好，我是鲸鱼娘！")
        self.assertEqual(deltas, ["你好，", "我是鲸鱼娘！"])
        self.assertEqual(fake_client.stream_calls, 1)
        mock_record.assert_called_once()

    async def test_post_stream_handles_json_fallback_response(self):
        deltas = []
        raw = json.dumps(
            {"choices": [{"message": {"role": "assistant", "content": "整段返回"}}]}
        ).encode("utf-8")

        class _FakeClient:
            async def __aenter__(self):
                return self

            async def __aexit__(self, exc_type, exc, tb):
                return False

            def stream(self, method, url, **_kw):
                return _FakeStreamResponse(
                    headers={"content-type": "application/json"},
                    raw_body=raw,
                )

        with (
            patch.object(config, "API_KEY", "test-key"),
            patch.object(config, "BASE_URL", "https://example.invalid/v1"),
            patch.object(config, "MODEL", "deepseek-chat"),
            patch.object(llm.httpx, "AsyncClient", return_value=_FakeClient()),
            patch.object(llm.usage, "over_budget", return_value=False),
            patch.object(llm.usage, "record"),
        ):
            out = await llm.chat_with_history_stream(
                [],
                "测试",
                system="sys",
                on_delta=lambda piece: deltas.append(piece),
            )
        self.assertEqual(out, "整段返回")
        self.assertEqual(deltas, ["整段返回"])

    async def test_post_stream_does_not_retry_after_first_token(self):
        attempts = 0
        deltas = []

        class _FakeClient:
            async def __aenter__(self):
                return self

            async def __aexit__(self, exc_type, exc, tb):
                return False

            def stream(self, method, url, **_kw):
                nonlocal attempts
                attempts += 1
                return _FakeStreamResponse(
                    lines=[
                        'data: {"choices":[{"delta":{"content":"半截"}}]}',
                        httpx.ReadError("boom"),
                    ]
                )

        with (
            patch.object(config, "API_KEY", "test-key"),
            patch.object(config, "BASE_URL", "https://example.invalid/v1"),
            patch.object(config, "MODEL", "deepseek-chat"),
            patch.object(llm.httpx, "AsyncClient", return_value=_FakeClient()),
            patch.object(llm.usage, "over_budget", return_value=False),
        ):
            with self.assertRaises(llm.LLMError):
                await llm.chat_with_history_stream(
                    [],
                    "测试中断",
                    system="sys",
                    retry_limit=2,
                    on_delta=lambda piece: deltas.append(piece),
                )
        self.assertEqual(attempts, 1)
        self.assertEqual(deltas, ["半截"])

    async def test_chat_service_uses_stream_only_when_unconstrained(self):
        received = []

        async def fake_stream(history, text, image_urls=None, *, on_delta=None, **_kw):
            if callable(on_delta):
                on_delta("流式")
                on_delta("回复")
            return "流式回复"

        svc = chat_service.ChatService()
        req = chat_service.ChatRequest(
            channel="desktop",
            conversation_id="desktop:local-user",
            actor_id="local-user",
            text="hi",
            system="sys",
        )
        with patch("core.deepseek.chat_with_history_stream", side_effect=fake_stream):
            resp = await svc.generate(req, on_delta=received.append)
        self.assertEqual(resp.content, "流式回复")
        self.assertEqual(received, ["流式", "回复"])

    async def test_gemini_thinking_model_raises_max_tokens_and_omits_sampling_extras(self):
        captured_payloads = []
        deltas = []

        class _FakeClient:
            async def __aenter__(self):
                return self

            async def __aexit__(self, exc_type, exc, tb):
                return False

            def stream(self, method, url, **kw):
                captured_payloads.append(kw.get("json"))
                return _FakeStreamResponse(
                    lines=[
                        'data: {"choices":[{"delta":{"reasoning_content":"先想一下"}}]}',
                        'data: {"choices":[{"delta":{"content":[{"type":"text","text":"想好了！"}]}}]}',
                        "data: [DONE]",
                    ]
                )

        with (
            patch.object(config, "API_KEY", "test-key"),
            patch.object(config, "BASE_URL", "https://generativelanguage.googleapis.com/v1beta/openai"),
            patch.object(config, "MODEL", "models/gemini-4-hydrogen"),
            patch.object(config, "MAX_TOKENS", 1200),
            patch.object(config, "SAMPLING_EXTRAS", True),
            patch.object(llm.httpx, "AsyncClient", return_value=_FakeClient()),
            patch.object(llm.usage, "over_budget", return_value=False),
            patch.object(llm.usage, "record"),
        ):
            out = await llm.chat_with_history_stream(
                [],
                "测试",
                system="sys",
                on_delta=deltas.append,
            )
        self.assertEqual(out, "想好了！")
        self.assertEqual(deltas, ["想好了！"])
        self.assertEqual(len(captured_payloads), 1)
        self.assertNotIn("max_tokens", captured_payloads[0])
        self.assertNotIn("frequency_penalty", captured_payloads[0])
        self.assertNotIn("presence_penalty", captured_payloads[0])

    def test_is_loopback_url_classification(self):
        for url in (
            "http://127.0.0.1:3425/v1",
            "http://localhost:3425/v1",
            "http://[::1]:3425/v1",
            "http://127.0.1.1:8080/v1",
        ):
            self.assertTrue(llm._is_loopback_url(url), url)
        for url in ("https://api.deepseek.com/v1", ""):
            self.assertFalse(llm._is_loopback_url(url), url)

    async def test_loopback_bypasses_system_proxy_while_remote_uses_proxy(self):
        proxy_map = {"http": "http://127.0.0.1:7897", "https": "http://127.0.0.1:7897"}
        with (
            patch.object(llm.urllib.request, "getproxies", return_value=proxy_map),
            patch("httpx._utils.getproxies", return_value=proxy_map),
        ):
            direct_client = llm._get_pooled_client("http://127.0.0.1:3425/v1")
            remote_client = llm._get_pooled_client("https://api.deepseek.com/v1")
        self.assertEqual(direct_client._mounts, {})
        self.assertFalse(direct_client._trust_env)
        self.assertTrue(remote_client._mounts)
        self.assertTrue(remote_client._trust_env)

    async def test_pooled_client_rotates_when_proxy_changes(self):
        proxy_map = {"http": "http://127.0.0.1:7897", "https": "http://127.0.0.1:7897"}
        with (
            patch.object(llm.urllib.request, "getproxies", return_value=proxy_map),
            patch("httpx._utils.getproxies", return_value=proxy_map),
        ):
            proxied = llm._get_pooled_client("https://api.deepseek.com/v1")
        self.assertTrue(proxied._mounts)

        with (
            patch.object(llm.urllib.request, "getproxies", return_value={}),
            patch("httpx._utils.getproxies", return_value={}),
        ):
            direct = llm._get_pooled_client("https://api.deepseek.com/v1")
        self.assertIsNot(proxied, direct)
        self.assertEqual(direct._mounts, {})

    async def test_list_models_translates_connect_error(self):
        class _FailingClient:
            async def __aenter__(self):
                return self

            async def __aexit__(self, exc_type, exc, tb):
                return False

            async def get(self, url, **_kw):
                raise httpx.ConnectError("All connection attempts failed")

        with patch.object(llm.httpx, "AsyncClient", return_value=_FailingClient()):
            with self.assertRaises(llm.LLMError) as ctx:
                await llm.list_models(base_url="http://127.0.0.1:3425/v1", api_key="test-key")
        self.assertIn("http://127.0.0.1:3425/v1/models", str(ctx.exception))


class ReplyCodeProtectionTests(unittest.TestCase):
    def test_code_blocks_and_json_preserve_literal_markers(self):
        sample = "示例：\n```text\n[表情: 开心]\n```\n实际回复 [表情: 开心]"
        visible = reply.strip_for_display(sample)
        self.assertIn("```text\n[表情: 开心]\n```", visible)
        self.assertTrue(visible.endswith("实际回复"))

        raw_json = '{"example": "[表情: 开心]", "voice": "[语音: 你好]"}'
        self.assertEqual(reply.strip_for_display(raw_json), raw_json)


class DesktopChatStreamAsgiTests(unittest.IsolatedAsyncioTestCase):
    async def test_fastapi_stream_endpoint_does_not_deadlock_on_request_body(self):
        import asyncio
        import uuid
        from fastapi import FastAPI
        import nonebot
        from nonebot.adapters.onebot.v11 import Adapter

        try:
            nonebot.get_driver()
        except ValueError:
            nonebot.init(driver="~fastapi")
            nonebot.get_driver().register_adapter(Adapter)

        from plugins import desktop_app

        app = FastAPI()
        app.add_api_route("/app/api/chat/stream", desktop_app._send_chat_stream, methods=["POST"])

        async def fake_stream(history, text, image_urls=None, *, on_delta=None, **_kw):
            if callable(on_delta):
                await on_delta("流式")
                await on_delta("直出")
            return "流式直出"

        events = []
        with (
            patch.object(desktop_app, "_APP_TOKEN", "asgi-test-tok"),
            patch.object(desktop_app.desktop_relation, "completed", return_value=None),
            patch("core.deepseek.chat_with_history_stream", side_effect=fake_stream),
        ):
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                async with asyncio.timeout(5):
                    async with client.stream(
                        "POST",
                        "/app/api/chat/stream",
                        headers={"Authorization": "Bearer asgi-test-tok"},
                        json={"text": "测试不卡死", "mode": "hybrid", "persona_id": "", "request_id": f"asgi-req-{uuid.uuid4().hex}"},
                    ) as resp:
                        self.assertEqual(resp.status_code, 200)
                        self.assertIn("text/event-stream", resp.headers.get("content-type", ""))
                        cur_evt = None
                        async for line in resp.aiter_lines():
                            if line.startswith("event:"):
                                cur_evt = line[6:].strip()
                            elif line.startswith("data:"):
                                events.append((cur_evt, json.loads(line[5:].strip())))
        deltas = [d["text"] for e, d in events if e == "delta"]
        dones = [d for e, d in events if e == "done"]
        self.assertEqual(deltas, ["流式", "直出"])
        self.assertEqual(len(dones), 1)
        self.assertTrue(dones[0]["ok"])
        self.assertEqual(dones[0]["text"], "流式直出")

    async def test_post_raises_explicit_small_max_tokens_floor_for_thinking_models(self):
        captured_payloads = []

        class _FakeResp:
            def __init__(self):
                self.status_code = 200
                self.text = "{}"

            def raise_for_status(self):
                return None

            def json(self):
                return {
                    "choices": [
                        {
                            "finish_reason": "stop",
                            "message": {"role": "assistant", "content": "完整的句子"},
                        }
                    ]
                }

        class _FakeClient:
            async def __aenter__(self):
                return self

            async def __aexit__(self, exc_type, exc, tb):
                return False

            async def post(self, url, json=None, **_kw):
                captured_payloads.append(dict(json or {}))
                return _FakeResp()

        with (
            patch.object(config, "API_KEY", "test-key"),
            patch.object(config, "BASE_URL", "https://example.invalid/v1"),
            patch.object(llm.httpx, "AsyncClient", return_value=_FakeClient()),
            patch.object(llm.usage, "over_budget", return_value=False),
            patch.object(llm.usage, "record"),
        ):
            out1 = await llm._post("gemini-3.8-flash", [{"role": "user", "content": "hi"}], max_tokens=180)
            out2 = await llm._post("deepseek-chat", [{"role": "user", "content": "hi"}], max_tokens=180)

        self.assertEqual(out1, "完整的句子")
        self.assertEqual(out2, "完整的句子")
        self.assertEqual(captured_payloads[0]["max_tokens"], 2048)
        self.assertEqual(captured_payloads[1]["max_tokens"], 180)


if __name__ == "__main__":
    unittest.main()
