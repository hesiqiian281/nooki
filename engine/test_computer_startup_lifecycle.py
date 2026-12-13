"""Isolated startup/cancel ordering tests; no real image, broker or model IO."""
import asyncio
import unittest
from unittest.mock import AsyncMock, patch

from core import computer_assist_agent as agent
from core import computer_model_config


class StartupLifecycleTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        agent._ACTIVE_RUNS.clear()
        agent._CONTROLS.clear()
        agent._CANCELLED_STARTS.clear()
        agent._CANCEL_OVERFLOW_UNTIL = 0.0
        self.model = AsyncMock(return_value={"role": "assistant", "content": "fixture only", "tool_calls": []})
        self.prepare = AsyncMock(return_value=[{"data_url": "data:image/jpeg;base64,fixture"}])
        self.patcher = patch.object(agent.desktop_media, "prepare_uploads", self.prepare)
        self.patcher.start()
        self.addCleanup(self.patcher.stop)
        self.addCleanup(agent._CANCELLED_STARTS.clear)
        self.addCleanup(setattr, agent, "_CANCEL_OVERFLOW_UNTIL", 0.0)

    async def run_fixture(self, session_id="a" * 48, **kwargs):
        return await agent.run_computer_assist("fixture", "查看无害标靶", "fixture window",
                                              session_id, 1, 60, model_call=self.model, **kwargs)

    async def test_cancel_before_start_rejects_before_image_and_model(self):
        self.assertTrue(agent.cancel_computer_assist("a" * 48))
        with self.assertRaisesRegex(ValueError, "撤销"):
            await self.run_fixture()
        self.prepare.assert_not_awaited()
        self.model.assert_not_awaited()
        self.assertEqual(agent._ACTIVE_RUNS, {})

    async def test_expired_absolute_grant_stays_rejected_after_tombstone_expiry(self):
        with patch.object(agent, "_cancel_clock", return_value=100.0):
            agent.cancel_computer_assist("a" * 48)
        with patch.object(agent, "_cancel_clock", return_value=721.0), patch.object(agent.time, "time", return_value=1000.0):
            for expiry in (999000, True, "future", float("nan"), 1601000, 10 ** 1000):
                with self.assertRaises(ValueError):
                    await self.run_fixture(expires_at_ms=expiry)
                self.assertEqual(agent._ACTIVE_RUNS, {})
        self.prepare.assert_not_awaited()
        self.model.assert_not_awaited()

    async def test_cancel_during_initial_image_preparation_is_registered_and_cleaned(self):
        entered = asyncio.Event()
        async def pending(*_args):
            entered.set()
            await asyncio.Event().wait()
        self.prepare.side_effect = pending
        running = asyncio.create_task(self.run_fixture())
        await asyncio.wait_for(entered.wait(), 1)
        self.assertIs(agent._ACTIVE_RUNS["a" * 48], running)
        self.assertTrue(agent.cancel_computer_assist("a" * 48))
        with self.assertRaises(asyncio.CancelledError):
            await asyncio.wait_for(running, 1)
        self.model.assert_not_awaited()
        self.assertEqual(agent._ACTIVE_RUNS, {})
        self.assertEqual(agent._CONTROLS, {})

    async def test_image_provider_ignoring_cancel_cannot_start_model_late(self):
        entered, release = asyncio.Event(), asyncio.Event()
        async def late(*_args):
            entered.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                await release.wait()
                return [{"data_url": "data:image/jpeg;base64,late"}]
        self.prepare.side_effect = late
        running = asyncio.create_task(self.run_fixture())
        await asyncio.wait_for(entered.wait(), 1)
        agent.cancel_computer_assist("a" * 48)
        await asyncio.sleep(0)
        release.set()
        with self.assertRaises(asyncio.CancelledError):
            await asyncio.wait_for(running, 1)
        self.model.assert_not_awaited()
        self.assertEqual(agent._ACTIVE_RUNS, {})

    async def test_preparation_failure_cleans_early_registration(self):
        for output in ([], [{}]):
            self.prepare.return_value = output
            with self.assertRaises(ValueError):
                await self.run_fixture()
            self.assertEqual(agent._ACTIVE_RUNS, {})
        self.prepare.side_effect = RuntimeError("fixture preparation failed")
        with self.assertRaises(RuntimeError):
            await self.run_fixture()
        self.assertEqual(agent._ACTIVE_RUNS, {})
        self.model.assert_not_awaited()

    async def test_duplicate_start_cannot_replace_preparing_owner(self):
        entered = asyncio.Event()
        async def pending(*_args):
            entered.set()
            await asyncio.Event().wait()
        self.prepare.side_effect = pending
        owner = asyncio.create_task(self.run_fixture())
        await asyncio.wait_for(entered.wait(), 1)
        with self.assertRaisesRegex(ValueError, "已在运行"):
            await self.run_fixture()
        self.assertIs(agent._ACTIVE_RUNS["a" * 48], owner)
        agent.cancel_computer_assist("a" * 48)
        with self.assertRaises(asyncio.CancelledError):
            await owner
        self.model.assert_not_awaited()

    async def test_cancel_tombstone_is_bounded_and_saturation_fails_closed(self):
        with patch.object(agent, "_cancel_clock", return_value=100.0):
            for number in range(agent._MAX_CANCELLED_STARTS + 1):
                self.assertTrue(agent.cancel_computer_assist(f"{number:048x}"))
            self.assertEqual(len(agent._CANCELLED_STARTS), agent._MAX_CANCELLED_STARTS)
            with self.assertRaisesRegex(ValueError, "暂满"):
                await self.run_fixture("f" * 48)
            # Filling the store must not evict the first still-live revocation.
            self.assertIn("0" * 48, agent._CANCELLED_STARTS)
        self.prepare.assert_not_awaited()
        self.model.assert_not_awaited()
        with patch.object(agent, "_cancel_clock", return_value=721.0):
            self.assertEqual(await self.run_fixture("f" * 48), "fixture only")
            self.assertEqual(agent._CANCELLED_STARTS, {})

    async def test_repeated_cancel_does_not_refresh_retention_or_block_a_different_session(self):
        with patch.object(agent, "_cancel_clock", return_value=100.0):
            agent.cancel_computer_assist("a" * 48)
        expiry = agent._CANCELLED_STARTS["a" * 48]
        with patch.object(agent, "_cancel_clock", return_value=200.0):
            agent.cancel_computer_assist("a" * 48)
            self.assertEqual(agent._CANCELLED_STARTS["a" * 48], expiry)
            self.assertEqual(await self.run_fixture("b" * 48), "fixture only")
        self.assertFalse(agent.cancel_computer_assist("not-an-id"))

    async def test_recipient_changed_during_preparation_has_zero_model_calls(self):
        entered, release = asyncio.Event(), asyncio.Event()
        async def pending(*_args):
            entered.set()
            await release.wait()
            return [{"data_url": "data:image/jpeg;base64,fixture"}]
        self.prepare.side_effect = pending
        revision = "c" * 64
        with patch.object(computer_model_config, "revision", side_effect=lambda: revision):
            running = asyncio.create_task(self.run_fixture(configuration_revision=revision))
            await entered.wait()
            revision = "d" * 64
            release.set()
            with self.assertRaisesRegex(ValueError, "接收方"):
                await running
        self.model.assert_not_awaited()
        self.assertEqual(agent._ACTIVE_RUNS, {})

    async def test_image_preparation_consumes_original_budget_without_renewal(self):
        entered, release = asyncio.Event(), asyncio.Event()
        async def pending(*_args):
            entered.set()
            await release.wait()
            return [{"data_url": "data:image/jpeg;base64,fixture"}]
        self.prepare.side_effect = pending
        loop = asyncio.get_running_loop()
        offset = 0.0
        real_time = loop.time
        with patch.object(agent, "_run_clock", side_effect=lambda: real_time() + offset):
            running = asyncio.create_task(self.run_fixture())
            await entered.wait()
            offset = 61.0
            release.set()
            with self.assertRaises((asyncio.TimeoutError, agent.desktop_tool_model.DesktopToolProtocolError)):
                await running
        self.model.assert_not_awaited()
        self.assertEqual(agent._ACTIVE_RUNS, {})
