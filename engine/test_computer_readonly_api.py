"""Exercise the actual route body without starting NoneBot, a service or a model."""
import ast
import asyncio
from pathlib import Path
import threading
import time
import types
import unittest
from unittest.mock import AsyncMock

from core import desktop_tool_model, computer_assist_agent


class Response(dict):
    def __init__(self, content, status_code=200):
        super().__init__(content)
        self.status_code = status_code


class ComputerReadonlyRouteTests(unittest.IsolatedAsyncioTestCase):
    async def test_structured_coordination_is_forwarded_and_returned_separately_from_legacy_text(self):
        route, run, lock = self.host({"structured_coordination": True})
        run.return_value = {"version": 1, "goalVerified": False, "outcome": "needs_user"}
        response = await route(object())
        self.assertIs(run.await_args.kwargs["structured_coordination"], True)
        self.assertEqual(response["coordination"], run.return_value)
        self.assertNotIn("text", response)
        self.assertFalse(lock.locked())

    async def test_structured_coordination_rejects_truthy_values_or_readonly_before_agent(self):
        for extra in [{"structured_coordination": value} for value in [1, "true", None, {}]] + [
                {"structured_coordination": True, "observation_only": True}]:
            route, run, lock = self.host(extra)
            self.assertEqual((await route(object())).status_code, 400)
            run.assert_not_awaited()
            self.assertFalse(lock.locked())

    async def test_legacy_default_still_returns_text_without_coordination(self):
        route, run, lock = self.host()
        response = await route(object())
        self.assertIs(run.await_args.kwargs["structured_coordination"], False)
        self.assertEqual(response["text"], "当前可见内容")
        self.assertNotIn("coordination", response)
        self.assertFalse(lock.locked())

    async def test_browser_source_is_forwarded_without_window_lease(self):
        route, run, lock = self.host({"observation_source": "browser", "observation_only": True, "window_lease_refresh": False})
        response = await route(object())
        self.assertTrue(response["ok"])
        self.assertEqual(run.await_args.kwargs["observation_source"], "browser")
        self.assertIs(run.await_args.kwargs["window_lease_refresh"], False)
        self.assertFalse(lock.locked())

    async def test_unknown_or_nonstring_source_is_rejected_before_agent_or_lock(self):
        for source in ("browser-input", None, {}, 1):
            route, run, lock = self.host({"observation_source": source})
            self.assertEqual((await route(object())).status_code, 400)
            run.assert_not_awaited()
            self.assertFalse(lock.locked())

    def host(self, extra=None, authorized=True):
        body = {"screenshot": "data:image/jpeg;base64,fixture", "task": "解释可见文本", "target_title": "已批准文本窗口",
                "session_id": "a" * 48, "max_steps": 7, "max_duration_seconds": 20,
                "window_lease_refresh": True, "configuration_revision": "b" * 64,
                "expires_at_ms": (time.time() + 20) * 1000, **(extra or {})}
        run = AsyncMock(return_value="当前可见内容")
        lock = threading.Lock()
        warnings_seen = []
        self.warnings = warnings_seen
        namespace = {"Request": object, "asyncio": asyncio, "JSONResponse": Response,
                     "_authorized": lambda request: authorized,
                     "_read_json_body": AsyncMock(return_value=(body, None)), "_MAX_COMPUTER_ASSIST_BODY": 900000,
                     "_error": lambda text, status: Response({"ok": False, "error": text}, status),
                     "_SCREEN_ANALYSIS_LOCK": lock, "desktop_tool_model": desktop_tool_model,
                     "logger": types.SimpleNamespace(warning=lambda *args, **kwargs: warnings_seen.append(args)),
                     "computer_assist_agent": types.SimpleNamespace(run_computer_assist=run,
                         _remaining_start_budget=computer_assist_agent._remaining_start_budget,
                     model_budget_diagnostics=computer_assist_agent.model_budget_diagnostics,
                         _safe_session_arguments=lambda session, steps, seconds: session == "a" * 48 and steps == 7 and seconds == 20)}
        file = Path(__file__).parent / "plugins" / "desktop_app.py"
        parsed = ast.parse(file.read_text(encoding="utf-8-sig"))
        route = next(node for node in parsed.body if isinstance(node, ast.AsyncFunctionDef) and node.name == "_start_computer_assist")
        exec(compile(ast.Module(body=[route], type_ignores=[]), str(file), "exec"), namespace)
        return namespace["_start_computer_assist"], run, lock

    async def test_native_host_readonly_flag_is_forwarded_with_original_remaining_budget(self):
        route, run, lock = self.host({"observation_only": True})
        response = await route(object())
        self.assertTrue(response["ok"])
        self.assertIs(run.await_args.kwargs["observation_only"], True)
        self.assertEqual(run.await_args.args[4:], (7, 20))
        self.assertEqual(run.await_args.kwargs["configuration_revision"], "b" * 64)
        self.assertFalse(lock.locked())

    async def test_v2_requires_original_deadline_and_rejects_expired_or_extended_start_before_lock(self):
        for expiry in (None, True, "future", float("inf"), (time.time() - 1) * 1000, (time.time() + 601) * 1000):
            route, run, lock = self.host({"expires_at_ms": expiry})
            self.assertEqual((await route(object())).status_code, 400)
            run.assert_not_awaited()
            self.assertFalse(lock.locked())
        expiry = (time.time() + 5) * 1000
        route, run, lock = self.host({"expires_at_ms": expiry})
        self.assertTrue((await route(object()))["ok"])
        self.assertEqual(run.await_args.kwargs["expires_at_ms"], expiry)

    async def test_truthy_flag_or_unauthorized_request_cannot_call_agent_or_acquire_task_lock(self):
        for flag in ("true", 1, None, {}):
            route, run, lock = self.host({"observation_only": flag})
            self.assertEqual((await route(object())).status_code, 400)
            run.assert_not_awaited()
            self.assertFalse(lock.locked())
        route, run, lock = self.host({"observation_only": True}, authorized=False)
        self.assertEqual((await route(object())).status_code, 401)
        run.assert_not_awaited()
        self.assertFalse(lock.locked())

    async def test_default_remains_operating_and_readonly_failure_releases_exclusive_lock(self):
        route, run, lock = self.host()
        await route(object())
        self.assertIs(run.await_args.kwargs["observation_only"], False)
        run.side_effect = desktop_tool_model.DesktopToolProtocolError("文档变化已停止")
        # Existing route maps protocol errors (a ValueError subclass) to 400.
        self.assertEqual((await route(object())).status_code, 400)
        self.assertTrue(any("400" in str(args[0]) for args in self.warnings),
                        "a run-time 400 must leave one evidence line before it returns")
        self.assertFalse(lock.locked())


if __name__ == "__main__":
    unittest.main()
