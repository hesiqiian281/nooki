import asyncio
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from core.desktop_background_tasks import DesktopBackgroundTaskManager


class FakeDshError(RuntimeError):
    pass


class FakeDshCancelled(FakeDshError):
    pass


class FakeSession:
    def __init__(self):
        self.session_id = "session-test"
        self.started = asyncio.Event()
        self.cancelled = asyncio.Event()
        self.cancel_confirmed = True

    async def ensure(self):
        return None

    async def ask(self, prompt, timeout, on_progress):
        self.started.set()
        await on_progress({"elapsed": 2, "tool": "read_file", "tool_count": 1, "text": "working"})
        await self.cancelled.wait()
        raise FakeDshCancelled("cancelled")

    async def request_cancel(self):
        if self.cancel_confirmed:
            self.cancelled.set()
        return self.cancel_confirmed

    async def cancel(self):
        self.cancelled.set()


class FakeDsh:
    DshError = FakeDshError
    DshCancelled = FakeDshCancelled

    def __init__(self):
        self.session = FakeSession()
        self.released = []
        self.available = AsyncMock(return_value=(True, "在线"))

    @staticmethod
    def _events_mux_url(_base_url):
        return "ws://127.0.0.1/api/events.mux"

    def desktop_session_for(self, _task_id):
        return self.session

    def release_desktop_session(self, task_id):
        self.released.append(task_id)


class DesktopBackgroundTaskTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.path = Path(self.temp_dir.name) / "tasks.json"
        self.dsh = FakeDsh()
        self.manager = DesktopBackgroundTaskManager(self.path, self.dsh)
        self.cwd_patch = patch("core.desktop_background_tasks.config.DSH_CWD", "D:/workspace")
        self.url_patch = patch("core.desktop_background_tasks.config.DSH_BASE_URL", "http://127.0.0.1:3000")
        self.cwd_patch.start()
        self.url_patch.start()

    async def asyncTearDown(self):
        self.cwd_patch.stop()
        self.url_patch.stop()
        self.temp_dir.cleanup()

    async def test_explicit_confirmation_is_required_and_unavailable_dsh_is_not_submitted(self):
        denied = await self.manager.submit("请整理项目", confirmed=False, scope_acknowledged=True)
        self.assertFalse(denied["ok"])
        self.assertFalse(self.manager.tasks)

        self.dsh.available.return_value = (False, "需要鉴权")
        result = await self.manager.submit("请整理项目", confirmed=True, scope_acknowledged=True)
        self.assertFalse(result["ok"])
        self.assertIn("需要鉴权", result["error"])
        self.assertFalse(self.manager.tasks)

    async def test_submit_uses_a_separate_persisted_task_and_cancel_path(self):
        result = await self.manager.submit("整理这个工作目录", confirmed=True, scope_acknowledged=True)
        self.assertTrue(result["ok"])
        task_id = result["task"]["id"]
        await asyncio.wait_for(self.dsh.session.started.wait(), timeout=1)
        self.assertEqual(self.manager.tasks[task_id]["scope"], "D:/workspace")
        self.assertEqual(self.manager.tasks[task_id]["session_id"], "session-test")
        self.assertEqual(self.manager.tasks[task_id]["progress"]["tool"], "read_file")
        self.assertTrue(self.path.exists())

        second = await self.manager.submit("再做一个任务", confirmed=True, scope_acknowledged=True)
        self.assertFalse(second["ok"])
        self.assertIn("已有一个后台任务", second["error"])

        cancelled = await self.manager.cancel(task_id)
        self.assertTrue(cancelled["ok"])
        runner = self.manager.runners.get(task_id)
        if runner:
            await asyncio.wait_for(runner, timeout=1)
        self.assertEqual(self.manager.tasks[task_id]["status"], "cancelled")
        self.assertIn(task_id, self.dsh.released)

    async def test_completed_dsh_turn_is_saved_and_returned_as_a_result(self):
        self.dsh.session.ask = AsyncMock(return_value="已整理并生成任务总结。")
        submitted = await self.manager.submit("整理并总结", confirmed=True, scope_acknowledged=True)
        task_id = submitted["task"]["id"]
        runner = self.manager.runners.get(task_id)
        if runner:
            await asyncio.wait_for(runner, timeout=1)
        status = await self.manager.status()
        task = status["tasks"][0]
        self.assertEqual(task["status"], "completed")
        self.assertEqual(task["result"], "已整理并生成任务总结。")
        self.assertEqual(task["prompt"], "整理并总结")

    async def test_unconfirmed_cancel_stays_active_and_can_be_retried(self):
        submitted = await self.manager.submit("长任务", confirmed=True, scope_acknowledged=True)
        task_id = submitted["task"]["id"]
        await asyncio.wait_for(self.dsh.session.started.wait(), timeout=1)
        self.dsh.session.cancel_confirmed = False

        first = await self.manager.cancel(task_id)
        self.assertTrue(first["ok"])
        self.assertEqual(first["task"]["status"], "cancelling")
        self.assertIn("未确认收到", first["task"]["error"])
        self.assertIn(task_id, self.manager.runners)

        self.dsh.session.cancel_confirmed = True
        second = await self.manager.cancel(task_id)
        self.assertTrue(second["ok"])
        self.assertIn("确认收到", second["task"]["error"])
        runner = self.manager.runners.get(task_id)
        if runner:
            await asyncio.wait_for(runner, timeout=1)
        self.assertEqual(self.manager.tasks[task_id]["status"], "cancelled")

    async def test_restart_marks_active_work_interrupted_without_resuming_it(self):
        seed = DesktopBackgroundTaskManager(self.path, self.dsh)
        result = await seed.submit("长任务", confirmed=True, scope_acknowledged=True)
        task_id = result["task"]["id"]
        await asyncio.wait_for(self.dsh.session.started.wait(), timeout=1)
        await seed.shutdown()

        recovered = DesktopBackgroundTaskManager(self.path, self.dsh)
        await recovered.initialize()
        self.assertEqual(recovered.tasks[task_id]["status"], "interrupted")
        self.assertIn("不会自动续跑", recovered.tasks[task_id]["error"])
        self.assertNotIn(task_id, recovered.runners)
        runner = seed.runners.get(task_id)
        if runner:
            runner.cancel()
            await asyncio.gather(runner, return_exceptions=True)
