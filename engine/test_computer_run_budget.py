"""Budget and late-provider fixtures only; no network, capture or input."""
import asyncio
import ast
import json
import os
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from core import computer_assist_agent as agent
from core.computer_run_budget import (
    BUDGET_STOP, ComputerBudgetExceeded, ComputerRunBudget, MAX_OBSERVATION_CHARS, RUNNING,
)
from core.desktop_tool_model import DesktopToolProtocolError
from test_computer_assist_agent import FakeBroker, capture_diagnostics, pause_observed, tool_call


def messages(image="data:image/jpeg;base64,fixture"):
    return [{"role": "user", "content": [{"type": "image_url", "image_url": {"url": image}}]}]


class BudgetTests(unittest.TestCase):
    def test_hard_limits_and_single_frame(self):
        # 40 步动作 + 2 次收尾 + OBSERVATION_REFUNDS(8) 次退还的只读观察轮。
        self.assertEqual(ComputerRunBudget(40).max_requests, 50)
        self.assertEqual(ComputerRunBudget(40, single_frame=True).max_requests, 1)
        for steps in (0, 41, True, 1.0, "1"):
            with self.assertRaises(ValueError):
                ComputerRunBudget(steps)

    def test_structured_result_outcome_maps_to_one_terminal_code(self):
        # 任务态字典只会报 partial/needs_user（goalVerified 恒为 False），
        # 其它取值也不许当成 completed。
        for result, expected in (({"outcome": "partial"}, agent.run_budget.PARTIAL),
                                 ({"outcome": "needs_user"}, agent.run_budget.NEEDS_USER),
                                 ({"outcome": "completed"}, agent.run_budget.NEEDS_USER),
                                 ({"outcome": "unknown"}, agent.run_budget.NEEDS_USER),
                                 ("summary text", agent.run_budget.COMPLETED)):
            self.assertEqual(agent.run_budget.result_outcome_code(result), expected)

    def test_missing_receipt_stops_without_any_daily_limit(self):
        # A3-4：日额度 0 = 不限 => reported_total_limit 为 None。回执缺失这条判据
        # 以前整条挂在这个 None 上，等于"回执缺失即停"被关掉。
        budget = ComputerRunBudget(3)
        budget.reserve(messages()); budget.require_receipt(1); budget.complete_request(1)
        self.assertIsNone(budget.snapshot()["reportedTotalTokenLimit"])
        with self.assertRaises(ComputerBudgetExceeded):
            budget.check_tokens()
        self.assertEqual(budget.outcome, BUDGET_STOP)

    def test_incomplete_receipt_stops_without_any_daily_limit(self):
        budget = ComputerRunBudget(3)
        budget.reserve(messages()); budget.require_receipt(1)
        budget.report_usage(1, {"total_tokens": 10}); budget.complete_request(1)
        self.assertIsNone(budget.snapshot()["reportedTotalTokenLimit"])
        with self.assertRaises(ComputerBudgetExceeded):
            budget.check_tokens()
        self.assertEqual(budget.outcome, BUDGET_STOP)

    def test_received_receipt_keeps_running_without_any_daily_limit(self):
        budget = ComputerRunBudget(3)
        for number in (1, 2):
            budget.reserve(messages()); budget.require_receipt(number)
            budget.report_usage(number, {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15})
            budget.complete_request(number); budget.check_tokens()
        snapshot = budget.snapshot()
        self.assertIsNone(snapshot["reportedTotalTokenLimit"])
        self.assertEqual(snapshot["outcomeCode"], RUNNING)
        self.assertEqual(snapshot["usageReceiptsMissing"], 0)

    def test_repeat_image_is_charged_every_turn_and_no_refund(self):
        # 退还只退观察轮次的请求额度，不退已经占用的图像字节：同一张图每次 reserve 都再记一遍。
        budget = ComputerRunBudget(1)
        for _ in range(budget.max_requests):
            budget.reserve(messages())
        self.assertEqual(budget.image_bytes, budget.max_requests * len("data:image/jpeg;base64,fixture"))
        self.assertEqual(budget.requests, budget.max_requests)
        with self.assertRaises(DesktopToolProtocolError):
            budget.reserve(messages())
        self.assertEqual(budget.requests, budget.max_requests)

    def test_invalid_multiframe_remote_and_oversize_never_reserve(self):
        budget = ComputerRunBudget(3)
        for candidate in ([], messages() * 2, messages("https://fixture.invalid"),
                          messages("data:image/jpeg;base64,"), messages("data:image/jpeg;base64,汉字"),
                          messages("data:image/jpeg;base64," + "a" * MAX_OBSERVATION_CHARS)):
            with self.assertRaises(DesktopToolProtocolError):
                budget.reserve(candidate)
        self.assertEqual(budget.requests, 0); self.assertEqual(budget.image_bytes, 0)

    def test_exact_image_bound_and_cumulative_budget(self):
        budget = ComputerRunBudget(1)
        prefix = "data:image/jpeg;base64,"
        image = prefix + "a" * (MAX_OBSERVATION_CHARS - len(prefix))
        budget.reserve(messages(image))
        budget.max_image_bytes = MAX_OBSERVATION_CHARS
        with self.assertRaisesRegex(DesktopToolProtocolError, "累计"):
            budget.reserve(messages())
        self.assertEqual(budget.requests, 1)

    def test_snapshot_has_only_numeric_counts_and_is_detached(self):
        budget = ComputerRunBudget(10); budget.reserve(messages())
        snapshot = budget.snapshot(); snapshot["maxModelRequests"] = 100
        self.assertEqual(budget.max_requests, 20)
        self.assertTrue(all(type(v) is int or v is None for v in budget.snapshot().values()))
        self.assertNotIn("fixture", json.dumps(budget.snapshot()))


class AgentBudgetTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        agent._ACTIVE_RUNS.clear(); agent._CONTROLS.clear(); agent._CANCELLED_STARTS.clear()
        agent._CANCEL_OVERFLOW_UNTIL = 0
        self.prepare = patch.object(agent.desktop_media, "prepare_uploads", AsyncMock(return_value=[
            {"data_url": "data:image/jpeg;base64,fixture"}]))
        self.prepare.start(); self.addCleanup(self.prepare.stop)
        self.broker = FakeBroker()

    async def run_agent(self, model, **kwargs):
        return await agent.run_computer_assist("fixture", "fixture-task", "fixture-title", "c" * 48,
            1, 60, model_call=model, broker=self.broker, **kwargs)

    async def test_refunded_actions_cannot_reset_model_budget(self):
        async def request(*args, **kwargs):
            generation = kwargs["generation"] + 1
            self.broker.calls.append((args, kwargs))
            agent.control_computer_assist("c" * 48, generation)
            agent.control_computer_assist("c" * 48, generation, "data:image/jpeg;base64,fresh")
            return {"ok": False, "status": "paused", "stepConsumed": False}
        self.broker.request = request
        # 恢复门闩：用户暂停后主机只把 computer_inspect_ui 交给模型，所以第 2 条起必须按
        # 真实可见的工具表选 inspect。否则会先撞"未开放的工具"，测不到本用例要验的
        # "paused/refund 不能让模型预算复位"。
        # 每次请求都拿到一次暂停回执（stepConsumed=False，动作步数被退还），第一轮是动作、
        # 其余都是退回后唯一放开的只读检查。退还只退预算计数、不退请求：请求预算
        # 1 + 2 + OBSERVATION_REFUNDS = 11 次用完之后必须收尾，绝不复位重来。
        proposals = [tool_call("computer_click", {"x": 1, "y": 1}, "call1")]
        proposals += [tool_call("computer_inspect_ui", {}, "observe-%d" % number)
                      for number in range(1, 20)]
        model = AsyncMock(side_effect=proposals)
        # 第 12 次请求拿不到预算：现在带着 summary 收尾，而不是抛出来把 summary 一起丢掉。
        result = await self.run_agent(model)
        self.assertIn("模型请求预算", result)
        self.assertEqual(model.await_count, 11); self.assertEqual(len(self.broker.calls), 11)
        self.assertEqual(agent.model_budget_diagnostics()["lastBudget"]["modelRequestsReserved"], 11)
        self.assertNotIn("c" * 48, agent._CONTROLS)

    async def test_actual_default_entry_disables_retry_without_changing_injected_contract(self):
        async def answer(*args, **kwargs):
            # 默认入口 = 真实 provider 路径：每次调用都要报回执，否则第 2 轮就按缺回执停。
            kwargs["computer_usage_callback"]({"prompt_tokens": 8, "completion_tokens": 4, "total_tokens": 12})
            return {"role": "assistant", "content": "done"}
        model = AsyncMock(side_effect=answer)
        with patch.object(agent.llm, "chat_tool_turn", model):
            await self.run_agent(None)
        self.assertEqual(model.await_args.kwargs["retry_limit"], 0)
        self.assertEqual(model.await_count, 3); self.assertEqual(len(self.broker.calls), 0)

    def termination(self, emitted):
        # 同一终止只该有一处决定：run_end 的 outcome 就是预算账本的 outcomeCode。
        ends = [kwargs["outcome"] for args, kwargs in emitted if args[1] == "run_end"]
        self.assertEqual(len(ends), 1)
        self.assertEqual(ends[0], agent.model_budget_diagnostics()["lastBudget"]["outcomeCode"])
        return ends[0]

    async def test_run_end_and_outcome_code_agree_on_a_text_end(self):
        emitted = []
        model = AsyncMock(return_value={"role": "assistant", "content": "done"})
        with capture_diagnostics(emitted):
            self.assertEqual(await self.run_agent(model), "done")
        self.assertEqual(self.termination(emitted), agent.run_budget.COMPLETED)

    async def test_run_end_and_outcome_code_agree_on_an_uncertain_action(self):
        emitted = []
        self.broker = FakeBroker([{"ok": False, "status": "uncertain", "uncertain": True}])
        model = AsyncMock(return_value=tool_call("computer_click", {"x": 1, "y": 1}, "call1"))
        with capture_diagnostics(emitted):
            with self.assertRaises(agent.desktop_tool_model.ToolExecutionUncertain):
                await self.run_agent(model)
        self.assertEqual(self.termination(emitted), agent.run_budget.UNCERTAIN)

    async def test_run_end_and_outcome_code_agree_on_the_action_step_limit(self):
        emitted = []
        self.broker = FakeBroker([{"ok": True, "observation": "data:image/jpeg;base64,after-action"}])
        model = AsyncMock(return_value=tool_call("computer_click", {"x": 1, "y": 1}, "call1"))
        with capture_diagnostics(emitted):
            result = await self.run_agent(model)
        self.assertIn("动作步数上限", result)
        # 改前：run_end 记 needs_user（13），outcomeCode 记 step_limit（9），两套账。
        self.assertEqual(self.termination(emitted), agent.run_budget.STEP_LIMIT)

    async def test_invalid_prepared_image_never_reaches_model(self):
        model = AsyncMock()
        with patch.object(agent.desktop_media, "prepare_uploads", AsyncMock(return_value=[{"data_url": "remote"}])):
            with self.assertRaises(DesktopToolProtocolError):
                await self.run_agent(model)
        model.assert_not_awaited()

    async def test_model_failure_reservation_is_not_refunded_and_state_released(self):
        with self.assertRaises(RuntimeError):
            await self.run_agent(AsyncMock(side_effect=RuntimeError("fixture")))
        await asyncio.sleep(0)
        snapshot = agent.model_budget_diagnostics()
        self.assertEqual(snapshot["activeRuns"], 0); self.assertEqual(snapshot["pendingModelCalls"], 0)
        self.assertEqual(snapshot["lastBudget"]["modelRequestsReserved"], 1)

    async def late_provider(self, *, cancel=False, fail=False):
        entered = asyncio.Event(); release = asyncio.Event(); cancelled = asyncio.Event()
        retained = []
        async def model(transcript, tools, model=None):
            retained.append(transcript); entered.set()
            try:
                await release.wait()
            except asyncio.CancelledError:
                cancelled.set(); await release.wait()
            if fail:
                raise RuntimeError("late fixture")
            return tool_call("computer_click", {"x": 1, "y": 1}, "late")
        task = asyncio.create_task(self.run_agent(model))
        await asyncio.wait_for(entered.wait(), 1)
        try:
            if cancel:
                agent.cancel_computer_assist("c" * 48)
                with self.assertRaises(asyncio.CancelledError):
                    await asyncio.wait_for(task, 1)
            else:
                agent.control_computer_assist("c" * 48, 1)
                with self.assertRaisesRegex(DesktopToolProtocolError, "尚未结束"):
                    await asyncio.wait_for(task, 1)
            self.assertTrue(cancelled.is_set())
            self.assertEqual(agent.model_budget_diagnostics()["pendingModelCalls"], 1)
            self.assertEqual(agent.model_budget_diagnostics()["activeRuns"], 0)
            self.assertIn("fixture", json.dumps(retained[0]))
            new_model = AsyncMock()
            with self.assertRaisesRegex(ValueError, "上一模型"):
                await agent.run_computer_assist("new", "new", "new", "d" * 48, 1, 60, model_call=new_model)
            new_model.assert_not_awaited(); self.assertEqual(self.broker.calls, [])
        finally:
            release.set()
            await asyncio.sleep(0); await asyncio.sleep(0)
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
        self.assertEqual(agent.model_budget_diagnostics()["pendingModelCalls"], 0)
        self.assertEqual(self.broker.calls, [])
        await agent.run_computer_assist("new", "new", "new", "d" * 48, 1, 60,
            model_call=AsyncMock(return_value={"role": "assistant", "content": "done"}))

    async def test_cancel_resistant_model_blocks_restart_until_actual_return(self):
        await self.late_provider(cancel=True)

    async def test_pause_keeps_the_single_inflight_call_instead_of_a_parallel_one(self):
        entered = asyncio.Event(); release = asyncio.Event(); cancelled = asyncio.Event()
        observed = asyncio.Event()

        async def model(transcript, tools, model=None):
            entered.set()
            try:
                await release.wait()
            except asyncio.CancelledError:
                cancelled.set(); await release.wait()
            return tool_call("computer_click", {"x": 1, "y": 1}, "late")

        task = asyncio.create_task(self.run_agent(model))
        await asyncio.wait_for(entered.wait(), 1)
        try:
            with pause_observed(observed):
                agent.control_computer_assist("c" * 48, 1)
                await asyncio.wait_for(observed.wait(), 1)
                # 暂停不再放弃这次调用：同一时刻仍然只有这一个有效请求，也不会并行发第二个。
                self.assertFalse(task.done()); self.assertFalse(cancelled.is_set())
                self.assertEqual(agent.model_budget_diagnostics()["pendingModelCalls"], 1)
                self.assertEqual(agent.model_budget_diagnostics()["activeRuns"], 1)
                new_model = AsyncMock()
                with self.assertRaisesRegex(ValueError, "上一模型"):
                    await agent.run_computer_assist("new", "new", "new", "d" * 48, 1, 60,
                        model_call=new_model)
                new_model.assert_not_awaited(); self.assertEqual(self.broker.calls, [])
                agent.cancel_computer_assist("c" * 48)
                with self.assertRaises(asyncio.CancelledError):
                    await asyncio.wait_for(task, 1)
        finally:
            release.set()
            await asyncio.sleep(0); await asyncio.sleep(0)
            if not task.done():
                task.cancel(); await asyncio.gather(task, return_exceptions=True)
        self.assertEqual(agent.model_budget_diagnostics()["pendingModelCalls"], 0)
        self.assertEqual(self.broker.calls, [])

    async def test_generation_change_with_cancel_resistant_model_stops_the_run(self):
        entered = asyncio.Event(); release = asyncio.Event(); cancelled = asyncio.Event()
        observed = asyncio.Event()

        async def model(transcript, tools, model=None):
            entered.set()
            try:
                await release.wait()
            except asyncio.CancelledError:
                cancelled.set(); await release.wait()
            return tool_call("computer_click", {"x": 1, "y": 1}, "late")

        task = asyncio.create_task(self.run_agent(model))
        await asyncio.wait_for(entered.wait(), 1)
        try:
            with pause_observed(observed):
                agent.control_computer_assist("c" * 48, 1)
                await asyncio.wait_for(observed.wait(), 1)
                # 暂停期间又加了一代：那一代的观察帧已作废，只许重新开始，不许复用旧答案。
                agent.control_computer_assist("c" * 48, 2)
                agent.control_computer_assist("c" * 48, 2, "data:image/jpeg;base64,fresh")
                # 取消不掉的 provider 仍然挡住"并行继续"：宁可停止也不发第二个请求。
                with self.assertRaisesRegex(DesktopToolProtocolError, "尚未结束"):
                    await asyncio.wait_for(task, 1)
            self.assertTrue(cancelled.is_set())
            self.assertEqual(agent.model_budget_diagnostics()["pendingModelCalls"], 1)
            self.assertEqual(self.broker.calls, [])
        finally:
            release.set()
            await asyncio.sleep(0); await asyncio.sleep(0)
            if not task.done():
                task.cancel(); await asyncio.gather(task, return_exceptions=True)
        self.assertEqual(agent.model_budget_diagnostics()["pendingModelCalls"], 0)
        self.assertEqual(self.broker.calls, [])

    async def test_late_model_failure_is_observed_and_releases_gate(self):
        await self.late_provider(cancel=True, fail=True)

    async def test_successful_reply_keeps_only_detached_numeric_diagnostics(self):
        model = AsyncMock(return_value={"role": "assistant", "content": "done"})
        self.assertEqual(await self.run_agent(model), "done")
        snapshot = agent.model_budget_diagnostics()
        snapshot["lastBudget"]["maxModelRequests"] = 100
        self.assertEqual(agent.model_budget_diagnostics()["lastBudget"]["maxModelRequests"], 11)
        self.assertEqual(agent.model_budget_diagnostics()["activeRuns"], 0)
        self.assertNotIn("fixture", json.dumps(agent.model_budget_diagnostics()))

    async def test_full_forty_step_task_has_only_one_final_model_turn(self):
        proposals = [tool_call("computer_inspect_ui", {}, f"call-{i}") for i in range(41)]
        proposals.append({"role": "assistant", "content": "已达总轮数上限。", "tool_calls": []})
        model = AsyncMock(side_effect=proposals)
        result = await agent.run_computer_assist("fixture", "fixture-task", "fixture-title", "c" * 48,
            40, 600, model_call=model, broker=self.broker)
        self.assertIn("总轮数上限", result)
        self.assertEqual(model.await_count, 42); self.assertEqual(len(self.broker.calls), 41)
        receipt = agent.model_budget_diagnostics()["lastBudget"]
        self.assertEqual(receipt["maxModelRequests"], 50)
        self.assertEqual(receipt["maxEncodedImageBytes"], 40_000_000)
        self.assertEqual(receipt["encodedImageBytesReserved"], 42 * len("data:image/jpeg;base64,fixture"))

    async def test_model_timeout_stops_and_never_retries_or_issues_tool(self):
        model = AsyncMock(side_effect=lambda *a, **kw: None)
        async def wait_forever(*args, **kwargs):
            await asyncio.Event().wait()
        model.side_effect = wait_forever
        with self.assertRaisesRegex(DesktopToolProtocolError, "时长上限"):
            await agent.run_computer_assist("fixture", "fixture-task", "fixture-title", "c" * 48,
                1, 1, model_call=model, broker=self.broker)
        model.assert_awaited_once(); self.assertEqual(self.broker.calls, [])
        self.assertEqual(agent.model_budget_diagnostics()["pendingModelCalls"], 0)

    async def test_browser_budget_is_one_request_even_with_forty_steps(self):
        model = AsyncMock(return_value={"role": "assistant", "content": "visible"})
        with patch("core.computer_model_config.revision", return_value="b" * 64):
            await agent.run_computer_assist("fixture", "fixture-task", "fixture-title", "c" * 48,
                40, 600, model_call=model, broker=self.broker, configuration_revision="b" * 64,
                observation_source="browser", observation_only=True)
        model.assert_awaited_once(); self.assertEqual(self.broker.calls, [])
        self.assertEqual(agent.model_budget_diagnostics()["lastBudget"]["maxModelRequests"], 1)

    async def test_actual_status_endpoint_gates_numeric_budget_with_authentication(self):
        source = Path(__file__).parent / "plugins" / "desktop_app.py"
        tree = ast.parse(source.read_text(encoding="utf-8"))
        definition = next(item for item in tree.body if isinstance(item, ast.AsyncFunctionDef) and item.name == "_status")
        diagnostics = unittest.mock.Mock(return_value={"activeRuns": 0, "pendingModelCalls": 1, "lastBudget": None})
        authorized = unittest.mock.Mock(return_value=False)
        scope = {"Request": object, "_authorized": authorized, "_error": lambda text, code: {"status": code},
                 "chat_channels": __import__("core.chat_channels", fromlist=["summary"]),
                 "prompt": __import__("core.prompt", fromlist=["CHAT_PIPELINE_REVISION"]),
                 "os": os, "config": SimpleNamespace(API_KEY="fixture", MODEL="fixture"), "_CHAT_SCOPE": "fixture",
                 "computer_assist_agent": SimpleNamespace(model_budget_diagnostics=diagnostics)}
        exec(compile(ast.Module(body=[definition], type_ignores=[]), str(source), "exec"), scope)
        self.assertEqual((await scope["_status"](object()))["status"], 401)
        diagnostics.assert_not_called()
        authorized.return_value = True
        with patch("core.computer_model_config.summary", return_value={}):
            result = await scope["_status"](object())
        self.assertEqual(result["computer_budget"]["pendingModelCalls"], 1)
        self.assertEqual(result['chat_pipeline_revision'], scope['prompt'].CHAT_PIPELINE_REVISION)
        diagnostics.assert_called_once_with()

    async def test_refunded_observations_do_not_consume_action_steps_and_the_actions_still_run(self):
        # 退还只抵 step_number，不退动作步数：前 OBSERVATION_REFUNDS 次只读观察之后，
        # max_steps=2 的两次 click 都必须真的到主机（观察要是吃了动作步数，第二次就是动作闸门）。
        frames = ["data:image/jpeg;base64,frame-%d" % number for number in range(8)]
        # 输入类动作的回执必须带同一窗口的新截图（computer_assist_agent.py:1291-1298），
        # 所以 click 的两次回执也是不同的 frame。
        self.broker = FakeBroker([{"ok": True, "observation": frame} for frame in frames]
                                 + [{"ok": True, "status": "input_sent", "observation": "data:image/jpeg;base64,after-1"},
                                    {"ok": True, "status": "input_sent", "observation": "data:image/jpeg;base64,after-2"}])
        proposals = [tool_call("computer_screenshot", {}, "shot-%d" % number) for number in range(8)]
        proposals += [tool_call("computer_click", {"x": 10, "y": 20}, "click-1"),
                      tool_call("computer_click", {"x": 30, "y": 40}, "click-2"),
                      {"role": "assistant", "content": "done", "tool_calls": []}]
        model = AsyncMock(side_effect=proposals)
        result = await agent.run_computer_assist("fixture", "fixture-task", "fixture-title", "c" * 48,
            2, 600, model_call=model, broker=self.broker)
        self.assertEqual(result, "done")
        self.assertEqual([args[2] for args, kwargs in self.broker.calls],
                         ["computer_screenshot"] * 8 + ["computer_click"] * 2)
        self.assertEqual([args[3] for args, kwargs in self.broker.calls][-2:],
                         [{"x": 10, "y": 20}, {"x": 30, "y": 40}])
        self.assertEqual(model.await_count, 8 + 2 + 1)

    async def test_observations_past_the_refund_quota_are_charged_and_stop_at_max_requests(self):
        # 额度只有 OBSERVATION_REFUNDS 次：用完之后的观察照旧递增 step_number 并烧请求，
        # 所以无限只读观察的 run 仍然停在 max_requests 次请求上（退还不封顶就会挂住）。
        async def request(*args, **kwargs):
            self.broker.calls.append((args, kwargs))
            return {"ok": True, "observation": "data:image/jpeg;base64,frame-%d" % len(self.broker.calls)}
        self.broker.request = request
        model = AsyncMock(return_value=tool_call("computer_screenshot", {}, "shot"))
        result = await self.run_agent(model)  # max_steps=1 → 1 + 2 + OBSERVATION_REFUNDS 次请求
        ceiling = 1 + 2 + agent.run_budget.OBSERVATION_REFUNDS
        self.assertEqual(agent.run_budget.OBSERVATION_REFUNDS, 8)
        self.assertEqual(model.await_count, ceiling)
        self.assertEqual(len(self.broker.calls), ceiling)
        self.assertEqual(ceiling - 3, 8)  # 多活的正是退还的那 8 轮，不是每轮都退
        self.assertIn("模型请求预算", result)
        self.assertEqual(agent.model_budget_diagnostics()["lastBudget"]["modelRequestsReserved"], ceiling)

    async def test_an_observation_only_run_still_ends_bounded_on_the_turn_limit(self):
        # 全观察的 run 必须自己结束：请求预算在 reserve 之前带着 summary 收口，reason 是
        # turn_limit（同一闸门的结构化结果断言见 test_computer_assist_agent 的
        # zero_input_refusals 用例），结局码与 :1158 那条 turn_limit 闸门相同。
        emitted = []
        async def request(*args, **kwargs):
            self.broker.calls.append((args, kwargs))
            return {"ok": True, "observation": "data:image/jpeg;base64,frame-%d" % len(self.broker.calls)}
        self.broker.request = request
        model = AsyncMock(return_value=tool_call("computer_screenshot", {}, "shot"))
        with capture_diagnostics(emitted):
            result = await agent.run_computer_assist("fixture", "fixture-task", "fixture-title", "c" * 48,
                3, 600, model_call=model, broker=self.broker)
        self.assertIn("本次授权的模型请求预算已用完", result)
        self.assertIn("请依据已有观察总结进展", result)
        self.assertEqual(model.await_count, 3 + 2 + agent.run_budget.OBSERVATION_REFUNDS)
        self.assertEqual(len(self.broker.calls), model.await_count)
        self.assertGreater(model.await_count, 3 + 2)  # 退还真的多活了 8 轮，但停在硬上限上
        self.assertEqual(self.termination(emitted), agent.run_budget.STEP_LIMIT)
