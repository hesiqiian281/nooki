"""Task receipts/phase evidence using fake providers; never sends network/input."""
import asyncio
import json
import unittest
from unittest.mock import AsyncMock, Mock, patch

import httpx
from core import computer_assist_agent as agent, llm, media_usage
from core import computer_run_budget as budgets
from test_computer_assist_agent import FakeBroker, tool_call
from test_computer_run_budget import messages


def receipt(p=10, c=5, total=15):
    return {"prompt_tokens": p, "completion_tokens": c, "total_tokens": total}


class ReceiptBudgetTests(unittest.TestCase):
    def test_unknown_receipts_stay_null_and_do_not_store_other_fields(self):
        for raw in (None, [], "fixture", 7, {"secret": "do not retain"}):
            result = budgets.normalize_computer_usage(raw)
            self.assertEqual(result, receipt(None, None, None))
            self.assertNotIn("secret", json.dumps(result))

    def test_only_bounded_real_integers_are_accepted(self):
        for value in (True, False, -1, 1.0, float("inf"), float("nan"), "1", {}, [], 10**100):
            self.assertEqual(budgets.normalize_computer_usage(receipt(value, value, value)), receipt(None, None, None))
        self.assertEqual(budgets.normalize_computer_usage(receipt(0, 0, 0)), receipt(0, 0, 0))

    def test_inconsistent_total_is_unknown_not_authorization(self):
        self.assertEqual(budgets.normalize_computer_usage(receipt(10, 5, 2)), receipt(10, 5, None))
        self.assertEqual(budgets.normalize_computer_usage(receipt(10, 5, 16)), receipt(10, 5, None))

    def test_no_usage_is_distinct_from_reported_zero(self):
        budget = budgets.ComputerRunBudget(1)
        budget.reserve(messages()); budget.complete_request(1)
        self.assertIsNone(budget.snapshot()["reportedTotalTokensLowerBound"])
        self.assertEqual(budget.snapshot()["usageReceiptsMissing"], 1)
        budget.report_usage(1, receipt(0, 0, 0))
        self.assertEqual(budget.snapshot()["reportedTotalTokensLowerBound"], 0)
        self.assertEqual(budget.snapshot()["usageReceiptsMissing"], 0)

    def test_cumulative_reported_limit_stops_without_refunding_reservations(self):
        budget = budgets.ComputerRunBudget(3, reported_total_limit=30)
        budget.reserve(messages()); budget.report_usage(1, receipt()); budget.complete_request(1)
        budget.reserve(messages()); budget.report_usage(2, receipt()); budget.complete_request(2)
        with self.assertRaises(budgets.ComputerBudgetExceeded):
            budget.reserve(messages())
        self.assertEqual(budget.requests, 2)
        self.assertEqual(budget.snapshot()["reportedTotalTokensLowerBound"], 30)
        self.assertEqual(budget.outcome, budgets.BUDGET_STOP)

    def test_partial_or_missing_usage_cannot_continue_with_daily_limit(self):
        for raw in (None, {"total_tokens": 10}, {"prompt_tokens": 10, "completion_tokens": 5}, receipt(10, 5, 4)):
            budget = budgets.ComputerRunBudget(3, reported_total_limit=100)
            budget.reserve(messages()); budget.report_usage(1, raw); budget.complete_request(1)
            with self.assertRaises(budgets.ComputerBudgetExceeded):
                budget.check_tokens()
        missing = budgets.ComputerRunBudget(3, reported_total_limit=100)
        missing.reserve(messages()); missing.require_receipt(1); missing.complete_request(1)
        with self.assertRaises(budgets.ComputerBudgetExceeded):
            missing.check_tokens()

    def test_daily_disabled_keeps_output_reservation_without_fake_usage(self):
        # 这一条刻意不提回执义务（require_receipt 未调用）：日额度不限时仍要判定的是
        # 已经开过回执通道的调用，见 test_missing_receipt_stops_without_any_daily_limit。
        budget = budgets.ComputerRunBudget(1, max_output_tokens=12)
        budget.reserve(messages()); budget.complete_request(1); budget.check_tokens()
        self.assertEqual(budget.snapshot()["outputTokensReserved"], 12)
        # 输出预留按整个 run 的请求上限记：1 步动作 = 1 + 2 + OBSERVATION_REFUNDS(8) = 11 次请求。
        self.assertEqual(budget.snapshot()["maxOutputTokensReserved"], 11 * 12)
        self.assertIsNone(budget.snapshot()["reportedCompletionTokens"])
        self.assertIsNone(budget.snapshot()["reportedTotalTokenLimit"])

    def test_one_call_overspending_output_cannot_hide_behind_another_call(self):
        budget = budgets.ComputerRunBudget(3, max_output_tokens=12)
        budget.reserve(messages()); budget.report_usage(1, receipt(0, 0, 0)); budget.complete_request(1)
        budget.reserve(messages()); budget.report_usage(2, receipt(0, 13, 13)); budget.complete_request(2)
        with self.assertRaises(budgets.ComputerBudgetExceeded):
            budget.check_tokens()

    def test_receipt_replay_unreserved_and_unknown_request_are_rejected(self):
        budget = budgets.ComputerRunBudget(1)
        budget.reserve(messages()); budget.report_usage(1, receipt())
        for number in (1, 0, 3, True, "1"):
            with self.assertRaises(budgets.DesktopToolProtocolError):
                budget.report_usage(number, receipt())
        with self.assertRaises(ValueError):
            budget.complete_request(3)
        self.assertEqual(budget.snapshot()["usageReceiptsReceived"], 1)

    def test_invalid_limits_cannot_initialize_or_send(self):
        for limit in (0, -1, True, 1.0, "12", 32769):
            with self.assertRaises(ValueError):
                budgets.ComputerRunBudget(1, max_output_tokens=limit)
        for total in (-1, True, 1.0, "12"):
            with self.assertRaises(ValueError):
                budgets.ComputerRunBudget(1, reported_total_limit=total)
        exhausted = budgets.ComputerRunBudget(1, reported_total_limit=0)
        with self.assertRaises(budgets.ComputerBudgetExceeded):
            exhausted.reserve(messages())
        self.assertEqual(exhausted.requests, 0)

    def test_measurements_finish_idempotently_with_only_numeric_or_null_snapshot(self):
        now = [5.0]
        budget = budgets.ComputerRunBudget(1, clock=lambda: now[0])
        with budget.measure("prepareMs"):
            now[0] += .25
        with self.assertRaises(RuntimeError):
            with budget.measure("modelWaitMs"):
                now[0] += .5
                raise RuntimeError("private-body")
        budget.finish(budgets.MODEL_FAILED); now[0] += 1000; budget.finish(budgets.COMPLETED)
        snapshot = budget.snapshot()
        self.assertEqual(snapshot["elapsedMs"], 750)
        self.assertEqual(snapshot["prepareMs"], 250); self.assertEqual(snapshot["modelWaitMs"], 500)
        self.assertEqual(snapshot["outcomeCode"], budgets.MODEL_FAILED)
        self.assertTrue(all(type(value) is int or value is None for value in snapshot.values()))
        self.assertNotIn("private", json.dumps(snapshot))

    def test_late_usage_updates_counts_without_reopening_closed_task(self):
        budget = budgets.ComputerRunBudget(1)
        budget.reserve(messages()); budget.finish(budgets.CANCELLED)
        budget.report_usage(1, receipt()); budget.complete_request(1)
        self.assertEqual(budget.snapshot()["reportedTotalTokensLowerBound"], 15)
        self.assertEqual(budget.snapshot()["outcomeCode"], budgets.CANCELLED)
        self.assertEqual(budget.snapshot()["modelCallsOutstanding"], 0)

    def test_long_or_accumulated_measurement_explicitly_reports_clamping(self):
        now = [0.0]
        budget = budgets.ComputerRunBudget(1, clock=lambda: now[0])
        with budget.measure("modelWaitMs"):
            now[0] = 1000
        budget.finish(budgets.MODEL_PENDING)
        self.assertEqual(budget.snapshot()["modelWaitMs"], budgets.MAX_TIMING_MS)
        self.assertEqual(budget.snapshot()["elapsedMs"], budgets.MAX_TIMING_MS)
        self.assertEqual(budget.snapshot()["timingClamped"], 1)


async def passthrough(_kind, operation):
    return await operation()


class ActualModelReceiptTests(unittest.IsolatedAsyncioTestCase):
    async def call_model(self, raw, *, browser=False, malformed=False, opted_in=True):
        client = AsyncMock(); client.__aenter__.return_value = client
        data = {"choices": [] if malformed else [{"message": {"role": "assistant", "content": "fixture"}}], "usage": raw}
        client.post.return_value = httpx.Response(200, request=httpx.Request("POST", "https://fixture.invalid"), json=data)
        callback = Mock(); record = Mock(); media_record = Mock()
        with patch.multiple(llm.config, API_KEY="fixture-only", BASE_URL="https://fixture.invalid", VISION_MODEL="fixture"), \
                patch("core.computer_model_config.revision", return_value="b" * 64), \
                patch.object(llm.usage, "over_budget", return_value=False), \
                patch.object(llm.usage, "record", record), patch.object(media_usage, "note_llm_usage", media_record), \
                patch.object(media_usage, "track", passthrough), patch.object(llm.httpx, "AsyncClient", return_value=client):
            kwargs = {"computer_usage_callback": callback} if opted_in else {}
            try:
                call = llm.chat_readonly_turn if browser else llm.chat_tool_turn
                answer = await call(messages(), [] if browser else [{}], computer_configuration_revision="b" * 64,
                                    retry_limit=0, max_tokens=321, **kwargs)
            except llm.LLMError:
                answer = None
        return client, callback, record, answer

    async def test_actual_window_and_browser_payload_never_contains_callback_or_usage(self):
        for browser in (False, True):
            raw = {**receipt(), "secret": "private-page", "nested": {"text": "private-page"}}
            client, callback, record, answer = await self.call_model(raw, browser=browser)
            callback.assert_called_once_with(receipt())
            record.assert_called_once_with("fixture", receipt())
            client.post.assert_awaited_once()
            payload = client.post.await_args.kwargs["json"]
            self.assertEqual(payload["max_tokens"], 321)
            self.assertNotIn("computer_usage_callback", payload); self.assertNotIn("usage", payload)
            self.assertNotIn("private-page", json.dumps(payload)); self.assertEqual(answer["content"], "fixture")

    async def test_malformed_or_absent_provider_usage_is_nullable_not_coerced(self):
        for raw in (None, "private-body", {"prompt_tokens": True, "completion_tokens": "8"}):
            _, callback, _, _ = await self.call_model(raw)
            callback.assert_called_once_with(receipt(None, None, None))

    async def test_usage_is_observed_even_when_response_has_no_usable_proposal(self):
        _, callback, record, answer = await self.call_model(receipt(), malformed=True)
        callback.assert_called_once_with(receipt()); record.assert_called_once()
        self.assertIsNone(answer)

    async def test_non_computer_ledger_and_return_contract_are_not_changed(self):
        raw = {**receipt(), "extension": 2}
        _, callback, record, answer = await self.call_model(raw, opted_in=False)
        callback.assert_not_called(); record.assert_called_once_with("fixture", raw)
        self.assertEqual(answer, {"role": "assistant", "content": "fixture"})


class AgentReceiptTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        agent._ACTIVE_RUNS.clear(); agent._CANCELLED_STARTS.clear(); agent._CANCEL_OVERFLOW_UNTIL = 0
        self.prepare = AsyncMock(return_value=[{"data_url": "data:image/jpeg;base64,fixture"}])
        self.prepare_patch = patch.object(agent.desktop_media, "prepare_uploads", self.prepare)
        self.prepare_patch.start(); self.addCleanup(self.prepare_patch.stop)
        self.config_patch = patch.multiple(llm.config, MAX_TOKENS=1200, DAILY_TOKEN_BUDGET=0)
        self.config_patch.start(); self.addCleanup(self.config_patch.stop)
        self.broker = FakeBroker()

    async def run_agent(self, model, *, daily=0, used=0, browser=False):
        with patch.object(llm.config, "DAILY_TOKEN_BUDGET", daily), patch.object(llm.usage, "today", return_value={"total": used}), \
                patch.object(llm, "chat_readonly_turn" if browser else "chat_tool_turn", model), \
                patch("core.computer_model_config.revision", return_value="b" * 64):
            return await agent.run_computer_assist("fixture", "fixture-task", "fixture-title", "e" * 48, 2, 60,
                broker=self.broker, configuration_revision="b" * 64,
                **({"observation_only": True, "observation_source": "browser"} if browser else {}))

    async def test_daily_remaining_zero_stops_before_image_preparation_or_model(self):
        model = AsyncMock()
        with self.assertRaises(budgets.ComputerBudgetExceeded):
            await self.run_agent(model, daily=100, used=100)
        self.prepare.assert_not_awaited(); model.assert_not_awaited()
        self.assertEqual(agent.model_budget_diagnostics()["lastBudget"]["outcomeCode"], budgets.BUDGET_STOP)
        self.assertEqual(agent._RUN_BUDGETS, {})

    async def test_receipt_at_remaining_limit_stops_before_first_input(self):
        async def model(*args, **kwargs):
            kwargs["computer_usage_callback"](receipt())
            return tool_call("computer_click", {"x": 1, "y": 1}, "call")
        with self.assertRaises(budgets.ComputerBudgetExceeded):
            await self.run_agent(model, daily=100, used=85)
        self.assertEqual(self.broker.calls, [])
        snapshot = agent.model_budget_diagnostics()["lastBudget"]
        self.assertEqual(snapshot["reportedTotalTokenLimit"], 15)
        self.assertEqual(snapshot["reportedTotalTokensLowerBound"], 15)
        self.assertEqual(snapshot["outcomeCode"], budgets.BUDGET_STOP)

    async def test_missing_usage_under_daily_limit_stops_before_input(self):
        model = AsyncMock(return_value=tool_call("computer_click", {"x": 1, "y": 1}, "call"))
        with self.assertRaises(budgets.ComputerBudgetExceeded):
            await self.run_agent(model, daily=100)
        self.assertEqual(self.broker.calls, [])
        snapshot = agent.model_budget_diagnostics()["lastBudget"]
        self.assertEqual(snapshot["usageReceiptsMissing"], 1)
        self.assertIsNone(snapshot["reportedTotalTokensLowerBound"])

    async def test_missing_usage_with_daily_budget_disabled_still_stops_before_input(self):
        # daily=0 => 不限 => reported_total_limit 为 None；开了回执通道却不回执，
        # 仍然要在下一个动作前停，不能因为"没有每日额度"而继续。
        model = AsyncMock(return_value=tool_call("computer_click", {"x": 1, "y": 1}, "call"))
        with self.assertRaises(budgets.ComputerBudgetExceeded):
            await self.run_agent(model, daily=0)
        self.assertEqual(self.broker.calls, [])
        snapshot = agent.model_budget_diagnostics()["lastBudget"]
        self.assertIsNone(snapshot["reportedTotalTokenLimit"])
        self.assertEqual(snapshot["usageReceiptsMissing"], 1)
        self.assertEqual(snapshot["outcomeCode"], budgets.BUDGET_STOP)

    async def test_success_uses_pinned_output_and_nullable_safe_diagnostics(self):
        state = {"calls": 0}

        async def model(*args, **kwargs):
            self.assertEqual(kwargs["max_tokens"], 1200)
            self.assertEqual(kwargs["retry_limit"], 0)
            # Two text-only nudges make three model turns in total; each
            # turn reports its usage receipt so accounting stays complete.
            kwargs["computer_usage_callback"](receipt())
            state["calls"] += 1
            return {"role": "assistant", "content": "done"}
        self.assertEqual(await self.run_agent(model, daily=5000), "done")
        snapshot = agent.model_budget_diagnostics()["lastBudget"]
        self.assertEqual(snapshot["outcomeCode"], budgets.COMPLETED)
        # Two model turns: the planning text-only reply plus the nudged executing turn.
        self.assertEqual(snapshot["usageReceiptsReceived"], 3)
        self.assertEqual(snapshot["modelCallsOutstanding"], 0)
        self.assertEqual(snapshot["outputTokensReserved"], 3600)
        self.assertNotIn("fixture", json.dumps(snapshot))

    async def test_browser_single_receipt_has_same_budget_without_tools(self):
        async def model(messages, tools, **kwargs):
            self.assertEqual(tools, [])
            kwargs["computer_usage_callback"](receipt())
            return {"role": "assistant", "content": "visible"}
        await self.run_agent(model, browser=True)
        snapshot = agent.model_budget_diagnostics()["lastBudget"]
        self.assertEqual(snapshot["maxModelRequests"], 1)
        self.assertEqual(snapshot["maxOutputTokensReserved"], 1200)
        self.assertEqual(snapshot["reportedTotalTokensLowerBound"], 15)
        self.assertEqual(self.broker.calls, [])

    async def test_prepare_failure_is_classified_and_releases_registry(self):
        self.prepare.side_effect = ValueError("private-body")
        with self.assertRaises(ValueError):
            await self.run_agent(AsyncMock())
        snapshot = agent.model_budget_diagnostics()["lastBudget"]
        self.assertEqual(snapshot["outcomeCode"], budgets.INVALID)
        self.assertEqual(snapshot["modelRequestsReserved"], 0)
        self.assertNotIn("private", json.dumps(snapshot)); self.assertEqual(agent._RUN_BUDGETS, {})

    async def test_model_error_and_uncertain_input_have_different_outcomes(self):
        with self.assertRaises(llm.LLMError):
            await self.run_agent(AsyncMock(side_effect=llm.LLMError("private-body")))
        self.assertEqual(agent.model_budget_diagnostics()["lastBudget"]["outcomeCode"], budgets.MODEL_FAILED)
        self.broker.results = [{"ok": False, "status": "uncertain", "uncertain": True}]

        async def click(*args, **kwargs):
            kwargs["computer_usage_callback"](receipt())
            return tool_call("computer_click", {"x": 1, "y": 1}, "call")
        with self.assertRaises(agent.desktop_tool_model.ToolExecutionUncertain):
            await self.run_agent(click)
        self.assertEqual(agent.model_budget_diagnostics()["lastBudget"]["outcomeCode"], budgets.UNCERTAIN)

    async def test_cancelled_late_usage_is_counted_without_accepting_late_action(self):
        entered = asyncio.Event(); release = asyncio.Event()
        async def model(*args, **kwargs):
            entered.set()
            try:
                await release.wait()
            except asyncio.CancelledError:
                await release.wait()
            kwargs["computer_usage_callback"](receipt())
            return tool_call("computer_click", {"x": 1, "y": 1}, "late")
        task = asyncio.create_task(self.run_agent(model))
        await asyncio.wait_for(entered.wait(), 1)
        try:
            agent.cancel_computer_assist("e" * 48)
            with self.assertRaises(asyncio.CancelledError):
                await asyncio.wait_for(task, 1)
            before = agent.model_budget_diagnostics()["lastBudget"]
            self.assertEqual(before["outcomeCode"], budgets.CANCELLED)
            self.assertEqual(before["modelCallsOutstanding"], 1)
            self.assertIsNone(before["reportedTotalTokensLowerBound"])
        finally:
            release.set(); await asyncio.sleep(0); await asyncio.sleep(0)
        after = agent.model_budget_diagnostics()["lastBudget"]
        self.assertEqual(after["reportedTotalTokensLowerBound"], 15)
        self.assertEqual(after["outcomeCode"], budgets.CANCELLED)
        self.assertEqual(after["modelCallsOutstanding"], 0)
        self.assertEqual(self.broker.calls, []); self.assertEqual(agent._RUN_BUDGETS, {})

    async def test_budget_config_change_stops_before_second_model_request(self):
        async def model(*args, **kwargs):
            kwargs["computer_usage_callback"](receipt())
            return tool_call("computer_inspect_ui", {}, "call")
        async def request(*args, **kwargs):
            self.broker.calls.append((args, kwargs))
            llm.config.MAX_TOKENS = 600
            return {"ok": True}
        self.broker.request = request
        mocked = AsyncMock(side_effect=model)
        with self.assertRaisesRegex(budgets.DesktopToolProtocolError, "预算配置已变化"):
            await self.run_agent(mocked)
        mocked.assert_awaited_once()
        snapshot = agent.model_budget_diagnostics()["lastBudget"]
        self.assertEqual(snapshot["maxOutputTokensPerCall"], 1200)
        self.assertEqual(snapshot["outcomeCode"], budgets.PROTOCOL_STOP)

    async def test_output_overspend_stops_before_input_even_with_daily_disabled(self):
        async def model(*args, **kwargs):
            kwargs["computer_usage_callback"](receipt(0, 1201, 1201))
            return tool_call("computer_click", {"x": 1, "y": 1}, "call")
        with self.assertRaises(budgets.ComputerBudgetExceeded):
            await self.run_agent(model)
        self.assertEqual(self.broker.calls, [])
        self.assertEqual(agent.model_budget_diagnostics()["lastBudget"]["outcomeCode"], budgets.BUDGET_STOP)

    async def test_config_change_during_model_wait_stops_returned_input(self):
        async def model(*args, **kwargs):
            kwargs["computer_usage_callback"](receipt())
            llm.config.MAX_TOKENS = 600
            return tool_call("computer_click", {"x": 1, "y": 1}, "call")
        with self.assertRaisesRegex(budgets.DesktopToolProtocolError, "预算配置已变化"):
            await self.run_agent(model)
        self.assertEqual(self.broker.calls, [])
        self.assertEqual(agent.model_budget_diagnostics()["lastBudget"]["outcomeCode"], budgets.PROTOCOL_STOP)

    async def test_shared_daily_spend_is_rechecked_before_returned_input(self):
        async def model(*args, **kwargs):
            kwargs["computer_usage_callback"](receipt())
            return tool_call("computer_click", {"x": 1, "y": 1}, "call")
        with patch.object(llm.usage, "over_budget", return_value=True):
            with self.assertRaisesRegex(budgets.ComputerBudgetExceeded, "每日已知"):
                await self.run_agent(model, daily=100, used=0)
        self.assertEqual(self.broker.calls, [])
