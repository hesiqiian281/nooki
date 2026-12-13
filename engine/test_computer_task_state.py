import copy
import json
import time
import unittest
from unittest.mock import AsyncMock, patch

from core import computer_assist_agent as agent, desktop_media, desktop_tool_model
from core.computer_task_state import ComputerTaskState, PLAN_TOOL, plan_tool, PlanValidationError
from core.computer_plan_diagnostics import PLAN_FAILURE_CODES

GOAL = "输入无害文字"
TOOLS = {"computer_inspect_ui", "computer_click"}


def plan(revision=1):
    return {"goal": GOAL, "route": "native-app", "planRevision": revision,
        "nextDecision": "observe", "missingInformation": [], "subgoals": [
            {"id": "inspect", "title": "检查控件", "tool": "computer_inspect_ui", "successCriteria": "observation_available"},
            {"id": "click", "title": "定位目标", "tool": "computer_click", "successCriteria": "goal_verified"}]}


def fact(tool="computer_inspect_ui", kind="observation_available", ref="b", generation=0):
    now = time.time() * 1000
    return {"version": 1, "source": "electron-main", "ref": ref * 48, "tool": tool, "kind": kind,
        "generation": generation, "capturedAtMs": now - 10, "expiresAtMs": now + 10000}


def call(name, args, ident="t1"):
    return {"role": "assistant", "content": "模型宣称已发送", "tool_calls": [
        {"id": ident, "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}]}


class StateTests(unittest.TestCase):
    def test_each_invalid_plan_category_is_finite_and_does_not_install_a_partial_plan(self):
        cases = [
            ('shape_denied', lambda p: p.update(extra='PRIVATE')),
            ('goal_mismatch', lambda p: p.update(goal='PRIVATE')),
            ('route_mismatch', lambda p: p.update(route='PRIVATE')),
            ('revision_denied', lambda p: p.update(planRevision=True)),
            ('decision_denied', lambda p: p.update(nextDecision=[])),
            ('information_denied', lambda p: p.update(missingInformation=['PRIVATE' * 100])),
            ('subgoals_denied', lambda p: p.update(subgoals=[])),
            ('subgoal_shape_denied', lambda p: p['subgoals'][0].update(extra='PRIVATE')),
            ('subgoal_id_denied', lambda p: p['subgoals'][0].update(id=[])),
            ('subgoal_title_denied', lambda p: p['subgoals'][0].update(title='PRIVATE' * 100)),
            ('tool_denied', lambda p: p['subgoals'][0].update(tool='PRIVATE')),
            ('criterion_denied', lambda p: p['subgoals'][0].update(successCriteria='PRIVATE')),
        ]
        for reason, mutate in cases:
            with self.subTest(reason=reason):
                state = ComputerTaskState(GOAL, TOOLS); value = plan(); mutate(value)
                with self.assertRaises(PlanValidationError) as raised: state.update(value)
                self.assertEqual(raised.exception.code, 'web_plan_' + reason)
                self.assertIn(raised.exception.code, PLAN_FAILURE_CODES)
                self.assertNotIn('PRIVATE', str(raised.exception)); self.assertIsNone(state.plan)
                self.assertEqual(state.facts, [])
        state = ComputerTaskState(GOAL, TOOLS); state.update(plan())
        value = plan(2); value['subgoals'][0]['title'] = 'PRIVATE'
        with self.assertRaises(PlanValidationError) as raised: state.update(value)
        self.assertEqual(raised.exception.code, 'web_plan_rewrite_denied'); self.assertEqual(state.plan, plan())
        for code in ['PRIVATE', [], None]:
            with self.assertRaises(ValueError): PlanValidationError(code)

    def test_model_plan_schema_pins_known_identity_and_revision_without_mutating_catalogue(self):
        state = ComputerTaskState(GOAL, TOOLS)
        catalogue = [plan_tool(TOOLS)]
        original = copy.deepcopy(catalogue)
        first = state.bind_plan_tools(catalogue)
        properties = first[0]['function']['parameters']['properties']
        self.assertEqual(properties['goal']['enum'], [GOAL]); self.assertEqual(properties['route']['enum'], ['native-app'])
        self.assertEqual(properties['planRevision']['enum'], [1])
        state.update(plan()); second = state.bind_plan_tools(catalogue)
        self.assertEqual(second[0]['function']['parameters']['properties']['planRevision']['enum'], [2])
        self.assertEqual(properties['planRevision']['enum'], [1]); self.assertEqual(catalogue, original)
        first[0]['function']['parameters']['properties']['goal']['enum'][0] = 'PRIVATE'
        self.assertEqual(state.goal, GOAL); self.assertEqual(catalogue, original)

    def test_plan_is_public_bounded_and_tools_are_from_actual_route(self):
        state = ComputerTaskState(GOAL, TOOLS)
        self.assertFalse(state.update(plan())["goalVerified"])
        self.assertIn("检查控件", state.summary())
        schema = plan_tool(TOOLS)["function"]["parameters"]
        self.assertEqual(schema["properties"]["subgoals"]["items"]["properties"]["tool"]["enum"], sorted(TOOLS))
        self.assertFalse(schema["additionalProperties"])

    def test_invalid_plan_fields_tools_limits_and_goal_never_accept(self):
        values = [{**plan(), "goal": "改成别的任务"}, {**plan(), "route": "browser"}, {**plan(), "approved": True},
            {**plan(), "planRevision": True}, {**plan(), "missingInformation": ["x" * 121]}, {**plan(), "nextDecision": []}]
        for field, value in [("tool", "shell"), ("id", "../file"), ("title", "x" * 121), ("successCriteria", "model_says_ok")]:
            row = plan(); row["subgoals"][0][field] = value; values.append(row)
        row = plan(); row["subgoals"] *= 4; values.append(row)
        for value in values:
            with self.assertRaises(desktop_tool_model.DesktopToolProtocolError): ComputerTaskState(GOAL, TOOLS).update(value)

    def test_two_revisions_cannot_erase_or_redefine_old_goals(self):
        state = ComputerTaskState(GOAL, TOOLS); state.update(plan())
        erased = plan(2); erased["subgoals"] = erased["subgoals"][:1]
        with self.assertRaises(desktop_tool_model.DesktopToolProtocolError): state.update(erased)
        state.update(plan(2)); state.update(plan(3))
        with self.assertRaises(desktop_tool_model.DesktopToolProtocolError): state.update(plan(4))

    def test_receipts_expiry_replay_wrong_generation_and_model_forgery_rejected(self):
        for mutate in [lambda r: r.update(source="model"), lambda r: r.update(generation=1),
            lambda r: r.update(expiresAtMs=0), lambda r: r.update(kind="goal_verified"), lambda r: r.update(approved=True)]:
            state = ComputerTaskState(GOAL, TOOLS); state.update(plan()); receipt = fact(); mutate(receipt)
            with self.assertRaises(desktop_tool_model.DesktopToolProtocolError): state.record("computer_inspect_ui", {"hostReceipt": receipt}, 0)
        state = ComputerTaskState(GOAL, TOOLS); state.update(plan()); result = {"hostReceipt": fact()}
        state.record("computer_inspect_ui", result, 0)
        with self.assertRaises(desktop_tool_model.DesktopToolProtocolError): state.record("computer_inspect_ui", result, 0)
        with self.assertRaises(desktop_tool_model.DesktopToolProtocolError): state.record("computer_click", {"ok": True}, 0)

    def test_input_receipt_is_not_goal_verified_and_export_is_detached(self):
        state = ComputerTaskState(GOAL, TOOLS); state.update(plan())
        state.record("computer_click", {"hostReceipt": fact("computer_click", "input_delivered")}, 0)
        result = state.finish("已发送成功")
        self.assertEqual(result["outcome"], "partial"); self.assertFalse(result["goalVerified"])
        self.assertEqual(result["subgoals"][0]["status"], "pending")
        self.assertEqual(result["subgoals"][1]["status"], "input_delivered")
        result["facts"].clear(); self.assertEqual(len(state.facts), 1)

    def test_three_identical_reads_stop_but_new_generation_resets_no_progress(self):
        state = ComputerTaskState(GOAL, TOOLS); state.update(plan())
        for index, expected in enumerate([True, True, False]):
            self.assertEqual(state.record("computer_inspect_ui", {"elements": [], "hostReceipt": fact(ref=chr(98 + index))}, 0), expected)
        self.assertTrue(state.record("computer_inspect_ui", {"elements": [], "hostReceipt": fact(ref="e", generation=1)}, 1))

    def test_identical_reads_without_a_refusal_still_hit_the_wall(self):
        # 旧墙必须还在：连续三次同键只读观察一律判死，第四次的结论也不翻案。
        state = ComputerTaskState(GOAL, TOOLS); state.update(plan())
        for index, expected in enumerate([True, True, False, False]):
            result = state.record("computer_inspect_ui", {"elements": [], "hostReceipt": fact(ref=chr(98 + index))}, 0)
            self.assertEqual(result, expected)

    def test_a_zero_input_refusal_restarts_the_identical_read_streak(self):
        # 真机 run 54843844ae8e：零输入退还（element_ref_offscreen 被主机退回）之后模型只剩补观察，
        # 帧没变就把「同一代次连续三次相同只读观察」的墙填满，一轮什么都没发出去的运行被判死。
        # 退还本身是状态变化，所以连击从头算；墙的宽度一点没放宽（上面那条用例钉住）。
        # 什么都没送出去，因此回执和公开计划一个字都不许动。
        state = ComputerTaskState(GOAL, TOOLS); state.update(plan())
        self.assertTrue(state.record("computer_inspect_ui", {"elements": [], "hostReceipt": fact(ref="b")}, 0))
        self.assertTrue(state.record("computer_inspect_ui", {"elements": [], "hostReceipt": fact(ref="c")}, 0))
        before = (copy.deepcopy(state.facts), json.dumps(state.plan, sort_keys=True, ensure_ascii=False))
        state.refused()
        self.assertEqual((state.facts, json.dumps(state.plan, sort_keys=True, ensure_ascii=False)), before)
        for index, expected in enumerate([True, True, False]):
            result = state.record("computer_inspect_ui", {"elements": [], "hostReceipt": fact(ref=chr(100 + index))}, 0)
            self.assertEqual(result, expected)

class LoopTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        agent._CANCELLED_STARTS.clear(); agent._CANCEL_OVERFLOW_UNTIL = 0
        self.prepare = patch.object(desktop_media, "prepare_uploads", AsyncMock(return_value=[{"data_url": "data:image/jpeg;base64,initial"}]))
        self.prepare.start(); self.addCleanup(self.prepare.stop)
        self.results = []; self.calls = []
        self.broker = type("Broker", (), {"request": self.request, "cancel_run": lambda _self, _run: 1})()

    async def request(self, *args, **kwargs):
        self.calls.append((args, kwargs)); return self.results.pop(0)

    async def run_agent(self, messages, **extra):
        model = AsyncMock(side_effect=messages)
        result = await agent.run_computer_assist("image", GOAL, "Fixture", "a" * 48, 8, 60,
            structured_coordination=True, model_call=model, broker=self.broker, **extra)
        return result, model

    async def test_text_only_model_claims_zero_actions_need_user_not_completed(self):
        result, model = await self.run_agent([{"content": "完成"}, {"content": "成功"}, {"content": "还是没动手"}])
        self.assertEqual(result["outcome"], "needs_user"); self.assertFalse(result["goalVerified"])
        self.assertEqual(self.calls, []); self.assertEqual(model.await_count, 3)

    async def test_plan_is_local_one_call_then_action_with_host_receipt_partial(self):
        self.results = [{"ok": True, "observation": "data:image/jpeg;base64,after", "hostReceipt": fact("computer_click", "input_delivered")}]
        result, model = await self.run_agent([call(PLAN_TOOL, plan()), call("computer_click", {"x": 500, "y": 500}, "t2"), {"content": "成功了"}])
        self.assertEqual(result["outcome"], "partial"); self.assertEqual(len(self.calls), 1)
        self.assertEqual(self.calls[0][0][2], "computer_click")
        self.assertTrue(self.calls[0][1]["thinking"].startswith("计划："))
        self.assertNotIn("模型宣称", self.calls[0][1]["thinking"])

        self.assertFalse(result["goalVerified"]); self.assertEqual(model.await_count, 3)
    async def test_native_plan_contract_forbids_unprovable_check_subgoals_and_draft_questions(self):
        # Run 2 asked the user whether to clear the old draft (11 s) and then pressed Ctrl+A twice, because the
        # prompt only said "never overwrite a draft". computer_type_text writes the whole value, so the task text
        # itself authorizes the replacement; a "verify the draft characters" subgoal can never be receipted.
        _result, model = await self.run_agent([call(PLAN_TOOL, plan()), {"content": "完成"}])
        first = model.await_args_list[0].args[0]
        system = first[0]["content"]
        self.assertIn("覆盖是被授权的：直接用computer_type_text整体替换", system)
        self.assertIn("不要为此用computer_ask_user问用户", system)
        plan_contract = first[1]["content"][0]["text"]
        self.assertIn("本机不读回字段值", plan_contract)
        self.assertIn("这类子目标只会永远显示「未取得证据」", plan_contract)
        self.assertIn("才用computer_ask_user", plan_contract)
        description = next(row["function"]["description"] for row in agent._TOOLS
                           if row["function"]["name"] == "computer_type_text")
        self.assertIn("它是整体写值", description)


    async def test_native_session_lookup_forbids_one_way_scrolling_and_pane_switching(self):
        # Run 3 scrolled the session list one way three times while the row sat above the viewport,
        # then opened the contacts pane and gave up. The host now sweeps up and down by itself; the
        # prompt must stop the model from repeating a one-way guess or switching panes.
        _result, model = await self.run_agent([call(PLAN_TOOL, plan()), {"content": "完成"}])
        system = model.await_args_list[0].args[0][0]["content"]
        self.assertIn("目标行没出现在屏幕上也先按名字点一次", system)
        self.assertIn("它已经这样扫过一遍了", system)
        self.assertIn("你还要自己找就上下两个方向都试", system)
        self.assertIn("别只朝一个方向连滚同一个点", system)
        self.assertIn("找已经聊过的会话时不要点左侧导航", system)
        # 2026-10-19: the host now has a second, deterministic path - the window own search box.
        # The model must know it is host-only (it may not type into the box or press ENTER) and
        # that a miss after it means both paths were already tried.
        self.assertIn("扫不到就自动在窗口自己的搜索框里写一次这个名字", system)
        self.assertIn("named_target_missing 表示扫列表和搜索框两条路都试过了", system)


    async def test_missing_plan_or_invalid_plan_never_reaches_input(self):
        for message in [call("computer_click", {"x": 1, "y": 1}), call(PLAN_TOOL, {**plan(), "route": "browser"})]:
            with self.assertRaises(desktop_tool_model.DesktopToolProtocolError): await self.run_agent([message])
            self.assertEqual(self.calls, [])

    async def test_missing_receipt_after_input_stops_with_no_retry(self):
        self.results = [{"ok": True, "observation": "data:image/jpeg;base64,after"}]
        with self.assertRaises(desktop_tool_model.DesktopToolProtocolError):
            await self.run_agent([call(PLAN_TOOL, plan()), call("computer_click", {"x": 1, "y": 1})])
        self.assertEqual(len(self.calls), 1)

    async def test_structured_observation_recovery_needs_fresh_host_receipt_and_does_not_inflate_success(self):
        image = "data:image/jpeg;base64,recovered"
        self.results = [{"ok": False, "status": "failed", "error": "observer unavailable"},
                        {"ok": True, "observation": image, "hostReceipt": fact("computer_screenshot", ref="c")}]
        result, model = await self.run_agent([call(PLAN_TOOL, plan()), call("computer_inspect_ui", {}, "r1"),
                                             call("computer_screenshot", {}, "r2"), {"content": "已恢复观察"}])
        self.assertFalse(result["goalVerified"])
        self.assertEqual([x[0][2] for x in self.calls], ["computer_inspect_ui", "computer_screenshot"])
        self.assertIn("recovered", json.dumps(model.await_args_list[-1].args[0]))
        self.results = [{"ok": False, "status": "blocked", "error": "policy denied"}]
        self.calls.clear()
        with self.assertRaises(desktop_tool_model.DesktopToolProtocolError):
            await self.run_agent([call(PLAN_TOOL, plan()), call("computer_screenshot", {}, "denied"),
                                  call("computer_screenshot", {}, "must-not-retry")])
        self.assertEqual(len(self.calls), 1)

    async def test_structured_zoom_and_wait_for_accept_read_receipts_and_forward_the_new_frame(self):
        for tool, args in [("computer_zoom", {"x": 250, "y": 250, "w": 500, "h": 500}),
                           ("computer_wait_for", {"condition": "target_ready", "timeout_seconds": 1})]:
            self.calls.clear()
            self.results = [{"ok": True, "observation": "data:image/jpeg;base64,current-view", "hostReceipt": fact(tool)}]
            result, model = await self.run_agent([call(PLAN_TOOL, plan()), call(tool, args), {"content": "已观察"}])
            self.assertFalse(result["goalVerified"])
            self.assertEqual(result["facts"][0]["kind"], "observation_available")
            self.assertIn("current-view", json.dumps(model.await_args_list[-1].args[0]))

    async def test_uncertain_result_never_calls_following_model_or_input(self):
        self.results = [{"ok": False, "uncertain": True}]
        with self.assertRaises(desktop_tool_model.ToolExecutionUncertain):
            await self.run_agent([call(PLAN_TOOL, plan()), call("computer_click", {"x": 1, "y": 1}), {"content": "再来一次"}])
        self.assertEqual(len(self.calls), 1)

    async def test_identical_read_loop_ends_no_progress_under_original_budget(self):
        self.results = [{"ok": True, "elements": [], "hostReceipt": fact(ref=chr(98 + index))} for index in range(3)]
        result, model = await self.run_agent([call(PLAN_TOOL, plan())] + [call("computer_inspect_ui", {}, f"t{index}") for index in range(3)])
        self.assertEqual(result["reason"], "no_progress"); self.assertEqual(len(self.calls), 3)
        self.assertEqual(model.await_count, 4); self.assertEqual(result["outcome"], "needs_user")

    async def test_readonly_or_nonboolean_modes_are_rejected_before_image_or_model(self):
        for value in [1, "true"]:
            with self.assertRaises(ValueError): await agent.run_computer_assist("image", GOAL, "Fixture", "a" * 48, 8, 60, structured_coordination=value)
        with self.assertRaises(ValueError):
            await self.run_agent([], observation_only=True)
