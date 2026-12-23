"""Tests for M2 chat-to-Agent dispatch protocol, narration helpers, and clear upstream error hints."""
import unittest
from unittest.mock import AsyncMock, patch

import httpx

from core import agent_dispatch, llm


class TestAgentDispatch(unittest.TestCase):
    def test_extract_agent_task_strips_tag_and_parses_fields(self):
        raw = (
            '好，我让后台 Agent 去帮你看一下目录结构～\n'
            '<agent_task>{"prompt": "统计 D:\\\\demo 下的文件数量", "cwd": "D:\\\\demo"}</agent_task>'
        )
        cleaned, task = agent_dispatch.extract_agent_task(raw)
        self.assertEqual(cleaned, "好，我让后台 Agent 去帮你看一下目录结构～")
        self.assertIsNotNone(task)
        self.assertEqual(task["prompt"], "统计 D:\\demo 下的文件数量")
        self.assertEqual(task["cwd"], "D:\\demo")

    def test_extract_agent_task_ignores_tag_inside_code_fence(self):
        raw = '示例格式：\n```xml\n<agent_task>{"prompt":"fake"}</agent_task>\n```'
        cleaned, task = agent_dispatch.extract_agent_task(raw)
        self.assertIsNone(task)
        self.assertEqual(cleaned, raw)

    def test_extract_agent_task_supplies_default_visible_text_when_only_tag_present(self):
        raw = '<agent_task>{"prompt": "检查日志报错", "cwd": ""}</agent_task>'
        cleaned, task = agent_dispatch.extract_agent_task(raw)
        self.assertIsNotNone(task)
        self.assertTrue(len(cleaned) > 0)
        self.assertNotIn("<agent_task>", cleaned)

    def test_multi_project_routing_downgrades_unknown_or_low_confidence_to_clarify(self):
        sessions = [
            {"id": "proj_a", "title": "电商前端", "cwd": "D:\\shop", "lastSummary": "登录页", "isCurrent": True},
            {"id": "proj_b", "title": "课表脚本", "cwd": "D:\\sched", "lastSummary": "抓取课表", "isCurrent": False},
        ]
        inst = agent_dispatch.build_prompt_instruction(sessions)
        self.assertIn("proj_a", inst)
        self.assertIn("proj_b", inst)

        # Hallucinated sessionId must downgrade to clarify
        raw_bad = '好<agent_task>{"action":"resume","sessionId":"proj_ghost","prompt":"改样式","confidence":"high"}</agent_task>'
        _, task_bad = agent_dispatch.extract_agent_task(raw_bad, valid_session_ids={"proj_a", "proj_b"})
        self.assertEqual(task_bad["action"], "clarify")
        self.assertEqual(task_bad["sessionId"], "")

        # Low confidence must downgrade to clarify
        raw_low = '请问要发给哪个项目？<agent_task>{"action":"resume","sessionId":"proj_a","prompt":"改样式","confidence":"low"}</agent_task>'
        _, task_low = agent_dispatch.extract_agent_task(raw_low, valid_session_ids={"proj_a", "proj_b"})
        self.assertEqual(task_low["action"], "clarify")

        # Valid high-confidence resume passes through cleanly
        raw_ok = '交给课表脚本啦<agent_task>{"action":"resume","sessionId":"proj_b","prompt":"提前15分钟提醒","confidence":"high"}</agent_task>'
        _, task_ok = agent_dispatch.extract_agent_task(raw_ok, valid_session_ids={"proj_a", "proj_b"})
        self.assertEqual(task_ok["action"], "resume")
        self.assertEqual(task_ok["sessionId"], "proj_b")

    def test_running_session_hints_and_interject_action(self):
        sessions = [
            {
                "id": "proj_run",
                "title": "结课程序设计",
                "cwd": "D:\\task",
                "lastSummary": "写后端",
                "isCurrent": True,
                "isRunning": True,
                "runningPrompt": "先完成后端再说",
            }
        ]
        inst = agent_dispatch.build_prompt_instruction(sessions)
        self.assertIn("正在执行中", inst)
        self.assertIn("先完成后端再说", inst)

        raw = '<agent_task>{"action":"interject","sessionId":"proj_run","prompt":"不用限制时间，一次做完","confidence":"high"}</agent_task>'
        cleaned, task = agent_dispatch.extract_agent_task(raw, valid_session_ids={"proj_run"})
        self.assertEqual(task["action"], "interject")
        self.assertEqual(task["sessionId"], "proj_run")
        self.assertIn("中途插话", cleaned)

    def test_context_continuity_hint_when_session_has_turns(self):
        sessions = [
            {
                "id": "proj_ctx",
                "title": "APIBox",
                "cwd": "D:\\task\\apibox",
                "lastSummary": "写接口",
                "taskCount": 4,
                "hasContext": True,
                "isCurrent": True,
            }
        ]
        inst = agent_dispatch.build_prompt_instruction(sessions)
        self.assertIn("已连续执行 4 轮", inst)
        self.assertIn("只需写增量需求", inst)

    def test_narration_messages_and_fallback(self):
        msgs = agent_dispatch.build_narration_messages(
            base_system="你是鲸鱼娘",
            user_prompt="帮我看看桌面文件",
            agent_prompt="列出桌面文件",
            status="completed",
            cwd="C:\\Users\\demo\\Desktop",
            steps=[{"kindLabel": "读取文件", "title": "list_dir", "status": "completed", "outputText": "共 5 个文件"}],
            output="共找到 5 个文件。",
            error="",
        )
        self.assertEqual(len(msgs), 2)
        self.assertEqual(msgs[0]["role"], "system")
        self.assertIn("共找到 5 个文件", msgs[1]["content"])

        fb = agent_dispatch.fallback_narration("failed", "", "HTTP 429")
        self.assertIn("HTTP 429", fb)

    def test_llm_friendly_distinguishes_429_and_503(self):
        with patch.object(llm.config, "PROVIDER_NAME", "自定义接口"):
            msg429 = llm._friendly(429, "rate limit exceeded")
            msg503 = llm._friendly(503, "service unavailable")
            msg401 = llm._friendly(401, "invalid api key")
        self.assertIn("429", msg429)
        self.assertIn("限流", msg429)
        self.assertIn("503", msg503)
        self.assertIn("过载", msg503)
        self.assertIn("401", msg401)


class TestAgentNarrationEndpoint(unittest.IsolatedAsyncioTestCase):
    async def test_narrate_agent_endpoint_uses_chat_model_and_returns_natural_text(self):
        import nonebot
        try:
            nonebot.get_driver()
        except ValueError:
            nonebot.init(driver="~fastapi")
        from fastapi import FastAPI
        from plugins import desktop_app

        app = FastAPI()
        app.add_api_route("/app/api/chat/narrate-agent", desktop_app._narrate_agent_result, methods=["POST"])

        with (
            patch.object(desktop_app, "_APP_TOKEN", "test-tok"),
            patch.object(desktop_app.config, "API_KEY", "test-key"),
            patch.object(desktop_app.config, "CHATLOG_ENABLED", False),
            patch.object(
                desktop_app.deepseek,
                "chat_with_history",
                new=AsyncMock(return_value="已经帮你查好啦，桌面上有 3 份发票 PDF，按月份放好了～"),
            ) as mock_chat,
        ):
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
                resp = await client.post(
                    "/app/api/chat/narrate-agent",
                    headers={"authorization": "Bearer test-tok"},
                    json={
                        "persona_id": "",
                        "mode": "hybrid",
                        "user_prompt": "帮我看看桌面上有几份发票",
                        "agent_prompt": "列出桌面上的发票 PDF",
                        "status": "completed",
                        "cwd": "C:\\Users\\demo\\Desktop",
                        "output": "Found 3 invoice PDFs.",
                        "steps": [{"kindLabel": "读取文件", "title": "list_dir", "status": "completed"}],
                    },
                )
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertTrue(body["ok"])
        self.assertTrue(body["narrated_by_model"])
        self.assertIn("3 份发票", body["text"])
        mock_chat.assert_awaited_once()
        call_args = mock_chat.await_args
        self.assertIsInstance(call_args.args[0], list)
        self.assertLessEqual(len(call_args.args[0]), 6)
        self.assertIn("Found 3 invoice PDFs.", call_args.args[1])
        self.assertIn("后台 Agent 结果转述规则", call_args.kwargs.get("system", ""))

    async def test_polish_agent_prompt_and_log_dispatch_endpoints(self):
        import httpx
        from fastapi import FastAPI
        import nonebot

        try:
            nonebot.get_driver()
        except ValueError:
            nonebot.init()

        from plugins import desktop_app

        app = FastAPI()
        app.add_api_route("/app/api/chat/polish-agent-prompt", desktop_app._polish_agent_prompt, methods=["POST"])
        app.add_api_route("/app/api/chat/log-agent-dispatch", desktop_app._log_agent_dispatch, methods=["POST"])

        with (
            patch.object(desktop_app, "_APP_TOKEN", "test-tok"),
            patch.object(desktop_app.config, "API_KEY", "test-key"),
            patch.object(desktop_app.config, "CHATLOG_ENABLED", False),
            patch.object(
                desktop_app.deepseek,
                "chat_with_history",
                new=AsyncMock(return_value="1. 目标：修复 ui/app.js 中的攒批卡死问题\n2. 验收：最小化窗口后自动发送"),
            ) as mock_chat,
        ):
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
                resp = await client.post(
                    "/app/api/chat/polish-agent-prompt",
                    headers={"authorization": "Bearer test-tok"},
                    json={
                        "persona_id": "",
                        "draft": "把刚才聊的那个攒批卡住修一下",
                        "target_label": "qq-deepseek-desktop",
                        "cwd": "D:\\chengku2\\codexxm\\qq-deepseek-desktop",
                    },
                )
                log_resp = await client.post(
                    "/app/api/chat/log-agent-dispatch",
                    headers={"authorization": "Bearer test-tok"},
                    json={
                        "persona_id": "",
                        "text": "@qq-deepseek-desktop 把刚才聊的那个攒批卡住修一下",
                    },
                )
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertTrue(body["ok"])
        self.assertIn("ui/app.js", body["polished"])
        mock_chat.assert_awaited_once()
        self.assertEqual(log_resp.status_code, 200)
        self.assertTrue(log_resp.json()["ok"])
        self.assertTrue(bool(log_resp.json()["message_id"]))

    async def test_translate_thought_endpoint_auth_translation_and_silent_degrade(self):
        import nonebot
        try:
            nonebot.get_driver()
        except ValueError:
            nonebot.init(driver="~fastapi")
        from fastapi import FastAPI
        from plugins import desktop_app

        app = FastAPI()
        app.add_api_route("/app/api/agent/translate-thought", desktop_app._translate_agent_thought, methods=["POST"])

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            with patch.object(desktop_app, "_APP_TOKEN", "test-tok"):
                r401 = await client.post("/app/api/agent/translate-thought", json={"text": "Hello"})
                self.assertEqual(r401.status_code, 401)

                with (
                    patch.object(desktop_app.config, "API_KEY", "test-key"),
                    patch.object(
                        desktop_app.deepseek,
                        "chat_text",
                        new=AsyncMock(return_value="我先检查一下 `manager.js` 的缓存逻辑。"),
                    ) as mock_ct,
                ):
                    r_ok = await client.post(
                        "/app/api/agent/translate-thought",
                        headers={"authorization": "Bearer test-tok"},
                        json={"text": "Let me inspect the cache logic in `manager.js`.", "context_hint": "Nooki"},
                    )
                    self.assertEqual(r_ok.status_code, 200)
                    self.assertEqual(r_ok.json(), {"ok": True, "translated": "我先检查一下 `manager.js` 的缓存逻辑。"})
                    self.assertEqual(mock_ct.call_args.kwargs.get("temperature"), 0.1)
                    self.assertEqual(mock_ct.call_args.kwargs.get("disable_thinking"), True)
                    self.assertEqual(mock_ct.call_args.kwargs.get("retry_limit"), 0)

                with (
                    patch.object(desktop_app.config, "API_KEY", "test-key"),
                    patch.object(
                        desktop_app.deepseek,
                        "chat_text",
                        new=AsyncMock(side_effect=TimeoutError("slow")),
                    ),
                ):
                    r_fail = await client.post(
                        "/app/api/agent/translate-thought",
                        headers={"authorization": "Bearer test-tok"},
                        json={"text": "Checking files..."},
                    )
                    self.assertEqual(r_fail.status_code, 200)
                    self.assertEqual(r_fail.json()["ok"], False)


class TestBuiltInAgentBridgeHook(unittest.IsolatedAsyncioTestCase):
    async def test_reserved_qq_bridge_disabled_by_default_and_routes_when_enabled(self):
        import os
        from core import agent_bridge

        with patch.dict(os.environ, {"BUILTIN_AGENT_QQ_ENABLED": "false"}, clear=False):
            self.assertFalse(agent_bridge.is_enabled())
            res = await agent_bridge.dispatch("qq", "private:123", "整理一下目录")
            self.assertFalse(res["ok"])
            self.assertIn("未开启", res["error"])

        seen = []

        async def fake_dispatch(req):
            seen.append(req)
            return {"ok": True, "task_id": "t-1"}

        agent_bridge.register_dispatcher(fake_dispatch)
        try:
            with patch.dict(
                os.environ,
                {"BUILTIN_AGENT_QQ_ENABLED": "true", "BUILTIN_AGENT_QQ_TRIGGERS": "问agent,帮我做"},
                clear=False,
            ):
                self.assertEqual(agent_bridge.match_prompt("问agent：整理桌面"), "整理桌面")
                self.assertIsNone(agent_bridge.match_prompt("今天天气真好"))
                res = await agent_bridge.dispatch("qq", "private:123", "整理桌面", session_id="proj_1")
                self.assertTrue(res["ok"])
                self.assertEqual(seen[0]["prompt"], "整理桌面")
                self.assertEqual(seen[0]["session_id"], "proj_1")
        finally:
            agent_bridge.register_dispatcher(None)


if __name__ == "__main__":
    unittest.main()
