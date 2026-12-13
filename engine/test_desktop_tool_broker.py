import asyncio
import importlib
import unittest
from unittest.mock import patch

import nonebot

from core import desktop_tool_broker
from core.desktop_tool_broker import DesktopToolBroker

DISPLAY = {"display_id": "display-1"}


class DesktopToolBrokerTests(unittest.IsolatedAsyncioTestCase):
    async def test_only_question_wait_has_longer_ceiling_not_input_or_unbounded_wait(self):
        for tool, args, requested, expected in (
            ('computer_ask_user', {'question': '请扫码后继续', 'choices': ['已完成', '取消任务']}, 110, 110),
            ('computer_ask_user', {'question': '选择位置', 'choices': ['标题', '正文']}, 1000, 120),
            ('computer_type_text', {'x': 20, 'y': 30, 'text': 'draft'}, 1000, int(desktop_tool_broker.MAX_COMPUTER_REQUEST_SECONDS)),
        ):
            broker = DesktopToolBroker()
            task = asyncio.create_task(broker.request('computer_run', 'step-1', tool, args, requested, generation=0))
            item = await broker.next_request(timeout=1)
            self.assertIsNotNone(item)
            self.assertEqual(item['expires_at'] - item['created_at'], expected)
            broker.cancel_run('computer_run'); self.assertEqual((await task)['status'], 'cancelled')

    async def test_question_has_exact_finite_choices_and_no_input_or_grant_fields(self):
        broker = DesktopToolBroker()
        valid = {"question": "填写在哪？", "choices": ["标题", "正文"]}
        for value in ({**valid, "approved": True}, {**valid, "choices": ["标题"]},
                      {**valid, "question": "你的密码是什么"}, {**valid, "choices": ["🙂" * 41, "正文"]}):
            self.assertEqual((await broker.request("computer_run", "step-1", "computer_ask_user", value))["status"], "invalid_request")
        task = asyncio.create_task(broker.request("computer_run", "step-1", "computer_ask_user", valid, 2, generation=2))
        item = await broker.next_request(timeout=1)
        self.assertEqual(item["arguments"], valid); self.assertEqual(item["generation"], 2)
        broker.cancel_run("computer_run")
        self.assertEqual((await task)["status"], "cancelled")

    async def test_observation_tools_carry_generation_and_unissued_pause_refunds_step(self):
        broker = DesktopToolBroker()
        task = asyncio.create_task(broker.request("computer_run", "step-1", "computer_wait", {}, 2, generation=3))
        item = await broker.next_request(timeout=1)
        self.assertEqual(item["generation"], 3)
        self.assertTrue(broker.respond(item["request_id"], "computer_run", "step-1",
                                     {"ok": False, "status": "paused", "stepConsumed": False}))
        self.assertEqual((await task)["status"], "paused")
        task = asyncio.create_task(broker.request("computer_run", "step-2", "computer_screenshot", {}, 2, generation=3))
        item = await broker.next_request(timeout=1)
        self.assertTrue(broker.cancel(item["request_id"], "computer_run", "step-2"))
        await task
        for generation in (True, -1, "3"):
            self.assertEqual((await broker.request("computer_run", "bad", "computer_wait", {}, generation=generation))["status"], "invalid_request")

    async def test_request_is_delivered_once_and_result_is_bound_to_run_and_step(self):
        broker = DesktopToolBroker()
        task = asyncio.create_task(broker.request("run_1", "step_1", "list_windows", DISPLAY, 2))
        item = await broker.next_request(timeout=1)
        self.assertEqual(item["tool_name"], "list_windows")
        self.assertIsNone(await broker.next_request(timeout=0.05))
        self.assertFalse(broker.respond(item["request_id"], "run_other", "step_1", {"ok": True}))
        self.assertFalse(broker.respond(item["request_id"], "run_1", "step_other", {"ok": True}))
        self.assertTrue(broker.respond(item["request_id"], "run_1", "step_1", {"ok": True, "windows": []}))
        self.assertEqual(await task, {"ok": True, "windows": []})
        self.assertFalse(broker.respond(item["request_id"], "run_1", "step_1", {"ok": True}))

    async def test_only_one_request_can_be_pending(self):
        broker = DesktopToolBroker()
        first = asyncio.create_task(broker.request("run", "step1", "list_windows", DISPLAY, 2))
        await asyncio.sleep(0)
        second = await broker.request("run", "step2", "list_windows", DISPLAY, 2)
        self.assertEqual(second["status"], "busy")
        item = await broker.next_request(timeout=1)
        broker.cancel(item["request_id"], "run", "step1")
        self.assertEqual((await first)["status"], "cancelled")

    async def test_rejects_unknown_tool_bad_arguments_and_unbounded_values(self):
        broker = DesktopToolBroker()
        cases = [
            ("run", "step", "click", {}),
            ("run", "step", "list_windows", {**DISPLAY, "extra": True}),
            ("run", "step", "list_windows", {"display_id": "display-1\nother"}),
            ("run", "step", "inspect_ui", {"target_token": "not-a-token"}),
            ("run", "step", "invoke_element", {"snapshot_token": "bad", "ref": 1}),
            ("run", "step", "invoke_element", {"snapshot_token": "a" * 48, "ref": True}),
            ("run", "step", "invoke_element", {"snapshot_token": "a" * 48, "ref": 251}),
            ("run", "step", "set_text", {"snapshot_token": "a" * 48, "ref": 1, "text": "x" * 281}),
            ("run", "step", "set_text", {"snapshot_token": "a" * 48, "ref": 1, "text": "🙂" * 141}),
            ("run", "step", "set_text", {"snapshot_token": "a" * 48, "ref": 1, "text": "bad\x01text"}),
            ("bad run", "step", "list_windows", DISPLAY),
            ("run", "step", "inspect_ui", {"target_token": "a" * 48, "extra": 1}),
            ("run", "step", "computer_type_text", {"x": 1, "y": 2, "text": "x", "target_role": "clipboard"}),
            ("run", "step", "computer_type_text", {"x": 1, "y": 2, "text": "x", "target_role": "search", "extra": 1}),
        ]
        for args in cases:
            with self.subTest(args=args):
                self.assertEqual((await broker.request(*args))["status"], "invalid_request")
        self.assertEqual((await broker.request("run", "step", "inspect_ui", {
            "target_token": "a" * 48,
        }, timeout=0.1))["status"], "timeout")

    async def test_a_refused_request_names_the_field_it_got_wrong(self):
        broker = DesktopToolBroker()
        cases = [
            (("run", "step", "computer_click", {"x": 10, "y": 10, "risk": "safe"}),
             "不认识的参数 risk"),
            (("run", "step", "computer_type_text", {"x": 10, "y": 10}), "缺少必需参数 text"),
            (("bad run", "step", "computer_click", {"x": 10, "y": 10}), "运行或步骤标识不合法"),
            (("run", "step", "computer_teleport", {}), "工具名不在本任务可用清单里"),
            (("run", "step", "computer_type_text", {"x": 1, "y": 2, "text": "x", "target_role": "clipboard"}),
             "参数取值不合法（computer_type_text）"),
        ]
        for args, expected in cases:
            with self.subTest(args=args):
                result = await broker.request(*args)
                self.assertEqual(result["status"], "invalid_request")
                self.assertIs(result["stepConsumed"], False)
                self.assertIn(expected, result["error"])
                self.assertIn("没有发出任何输入", result["error"])

    async def test_declared_target_role_is_optional_and_never_free_form(self):
        DesktopToolBroker()  # noqa: F841 —— patch 本身才是断言对象，绑定名这个用例用不到
        for arguments in ({"x": 1, "y": 2, "text": "x"},
                          {"x": 1, "y": 2, "text": "x", "target_role": "search"},
                          {"x": 1, "y": 2, "text": "x", "target_role": "draft"},
                          {"x": 1, "y": 2, "text": "x", "target_role": "any"}):
            with self.subTest(arguments=arguments):
                self.assertTrue(desktop_tool_broker._valid_request_fields("run", "step", "computer_type_text", arguments))

    async def test_ui_actions_are_brokered_as_one_opaque_ref_and_cannot_be_arbitrary_input(self):
        broker = DesktopToolBroker()
        for tool_name, arguments in (
            ("invoke_element", {"snapshot_token": "b" * 48, "ref": 2}),
            ("set_text", {"snapshot_token": "b" * 48, "ref": 2, "text": "safe note"}),
        ):
            with self.subTest(tool_name=tool_name):
                run_id = f"run_{tool_name}"
                task = asyncio.create_task(broker.request(run_id, f"{tool_name}_step", tool_name, arguments, 2))
                item = await broker.next_request(timeout=1)
                self.assertEqual(item["tool_name"], tool_name)
                self.assertEqual(item["arguments"], arguments)
                self.assertTrue(broker.cancel(item["request_id"], run_id, f"{tool_name}_step"))
                self.assertEqual((await task)["status"], "cancelled")
                self.assertEqual(
                    (await broker.request(run_id, "retry", tool_name, arguments, 0.1))["status"],
                    "action_limit",
                )

    async def test_cancel_requires_exact_one_time_identity_and_run_cancel_is_scoped(self):
        broker = DesktopToolBroker()
        task = asyncio.create_task(broker.request("runA", "stepA", "list_windows", DISPLAY, 2))
        item = await broker.next_request(timeout=1)
        self.assertFalse(broker.cancel(item["request_id"], "runB", "stepA"))
        self.assertEqual(broker.cancel_run("runB"), 0)
        self.assertEqual(broker.cancel_run("runA"), 1)
        self.assertEqual((await task)["status"], "cancelled")
        self.assertFalse(broker.cancel(item["request_id"], "runA", "stepA"))

    async def test_expired_pending_request_is_not_delivered_and_timeout_does_not_replay(self):
        broker = DesktopToolBroker()
        task = asyncio.create_task(broker.request("run", "step", "list_windows", DISPLAY, 0.1))
        await asyncio.sleep(0.12)
        self.assertIsNone(await broker.next_request(timeout=0.05))
        self.assertEqual((await task)["status"], "timeout")

    async def test_only_computer_action_confirmations_may_wait_longer_than_legacy_tool_requests(self):
        broker = DesktopToolBroker()
        computer = asyncio.create_task(broker.request(
            "computer_run", "step-1", "computer_click", {"x": 500, "y": 400}, 60,
        ))
        item = await broker.next_request(timeout=1)
        self.assertGreater(item["expires_at"] - item["created_at"], 30)
        self.assertLessEqual(item["expires_at"] - item["created_at"], 65)
        self.assertTrue(broker.cancel(item["request_id"], "computer_run", "step-1"))
        self.assertEqual((await computer)["status"], "cancelled")

        legacy = asyncio.create_task(broker.request("legacy_run", "step-1", "list_windows", DISPLAY, 60))
        legacy_item = await broker.next_request(timeout=1)
        self.assertLessEqual(legacy_item["expires_at"] - legacy_item["created_at"], 30)
        self.assertTrue(broker.cancel(legacy_item["request_id"], "legacy_run", "step-1"))
        self.assertEqual((await legacy)["status"], "cancelled")

    async def test_result_must_be_bounded_json_object_with_boolean_ok(self):
        broker = DesktopToolBroker()
        task = asyncio.create_task(broker.request("run", "step", "list_windows", DISPLAY, 2))
        item = await broker.next_request(timeout=1)
        self.assertFalse(broker.respond(item["request_id"], "run", "step", "ok"))
        self.assertFalse(broker.respond(item["request_id"], "run", "step", {"ok": 1}))
        self.assertFalse(broker.respond(item["request_id"], "run", "step", {"ok": True, "data": "x" * 17_000}))
        self.assertFalse(broker.respond(item["request_id"], "run", "step", {"ok": True, "data": "界" * 6_000}))
        self.assertTrue(broker.respond(item["request_id"], "run", "step", {"ok": False, "status": "denied"}))
        self.assertEqual((await task)["status"], "denied")

    async def test_computer_tools_have_strict_atomic_schemas_and_support_one_bounded_image_result(self):
        broker = DesktopToolBroker()
        invalid = [
            ("computer_wait_for", {"condition": [], "timeout_seconds": 1}),
            ("computer_wait_for", {"condition": "target_ready", "timeout_seconds": True}),
            ("computer_wait_for", {"condition": "target_ready", "timeout_seconds": 61}),
            ("computer_zoom", {"x": 0, "y": 0, "w": 49, "h": 500}),
            ("computer_zoom", {"x": 600, "y": 0, "w": 500, "h": 500}),
            ("computer_zoom", {"x": True, "y": 0, "w": 500, "h": 500}),
            ("computer_click", {"x": -1, "y": 10}),
            ("computer_click", {"x": 1001, "y": 10}),
            ("computer_click", {"x": True, "y": 10}),
            ("computer_scroll", {"x": 5, "y": 5, "direction": "left", "notches": 1}),
            ("computer_scroll", {"x": 5, "y": 5, "direction": "up", "notches": 6}),
            ("computer_drag", {"start_x": 1, "start_y": 1, "end_x": 2, "end_y": 2, "duration_ms": 99}),
            ("computer_type_text", {"x": 1, "y": 1, "text": "x" * 281}),
            ("computer_hotkey", {"combo": "WIN+R"}),
            ("computer_click", {"x": 10, "y": 10, "risk": "safe"}),
            ("computer_inspect_ui", {"any_window": True}),
        ]
        for tool_name, arguments in invalid:
            with self.subTest(tool_name=tool_name, arguments=arguments):
                self.assertEqual((await broker.request("a" * 48, "step", tool_name, arguments))["status"], "invalid_request")

        run_id = "b" * 48
        task = asyncio.create_task(broker.request(run_id, "step-1", "computer_click", {"x": 500, "y": 400}, 2))
        item = await broker.next_request(timeout=1)
        image_result = {"ok": True, "status": "input_sent", "observation": "data:image/jpeg;base64," + "A" * 700_000}
        self.assertTrue(broker.respond(item["request_id"], run_id, "step-1", image_result))
        self.assertEqual(len((await task)["observation"]), 700_023)

    async def test_computer_broker_enforces_forty_actions_not_observations(self):
        broker = DesktopToolBroker()
        run_id = "c" * 48
        for index in range(40):
            step_id = f"step-{index + 1}"
            task = asyncio.create_task(broker.request(run_id, step_id, "computer_click", {"x": 500, "y": 400}, 2))
            item = await broker.next_request(timeout=1)
            self.assertTrue(broker.respond(item["request_id"], run_id, step_id, {"ok": True}))
            self.assertEqual((await task)["ok"], True)
        self.assertEqual(
            (await broker.request(run_id, "step-41", "computer_click", {"x": 500, "y": 400}))["status"],
            "step_limit",
        )

    async def test_observations_do_not_spend_actions_but_have_a_total_round_limit(self):
        broker = DesktopToolBroker()
        run_id = "c" * 48
        tools = (("computer_inspect_ui", {}), ("computer_screenshot", {}), ("computer_wait", {}),
                 ("computer_wait_for", {"condition": "target_ready", "timeout_seconds": 1}),
                 ("computer_zoom", {"x": 0, "y": 0, "w": 500, "h": 500}))
        for index in range(159):
            step_id = f"step-{index + 1}"
            tool, arguments = tools[index % len(tools)]
            task = asyncio.create_task(broker.request(run_id, step_id, tool, arguments, 2))
            item = await broker.next_request(timeout=1)
            self.assertTrue(broker.respond(item["request_id"], run_id, step_id, {"ok": True}))
            self.assertTrue((await task)["ok"])
        self.assertEqual(broker._computer_runs[run_id]["steps"], 0)
        task = asyncio.create_task(broker.request(run_id, "step-160", "computer_click", {"x": 500, "y": 400}, 2))
        item = await broker.next_request(timeout=1)
        broker.respond(item["request_id"], run_id, "step-160", {"ok": True})
        self.assertTrue((await task)["ok"])
        self.assertEqual(broker._computer_runs[run_id]["steps"], 1)
        self.assertEqual((await broker.request(run_id, "step-161", "computer_inspect_ui", {}))["status"], "step_limit")

    async def test_only_input_tools_mark_a_timeout_uncertain_and_keep_their_step(self):
        # The host executes first and reports afterwards, so a timeout can hide input that
        # already landed. Only tools that send input answer uncertain; observations and
        # questions never did, and their timeout semantics stay as they were.
        cases = (
            ("computer_type_text", {"x": 10, "y": 20, "text": "draft"}, True, 1),
            ("computer_click", {"x": 10, "y": 20}, True, 1),
            ("computer_hotkey", {"combo": "ENTER"}, True, 1),
            ("computer_switch_app", {"app_ref": "b" * 48}, True, 1),
            ("computer_screenshot", {}, False, 0),
            ("computer_inspect_ui", {}, False, 0),
            # 提问的超时语义不变：没有输入，也不新增或退还步数之外的任何字段。
            ("computer_ask_user", {"question": "继续吗？", "choices": ["继续", "取消任务"]}, False, 1),
        )
        for tool, arguments, uncertain, steps in cases:
            with self.subTest(tool=tool):
                broker = DesktopToolBroker()
                run_id = "e" * 48
                result = await broker.request(run_id, "step-1", tool, arguments, 0.1)
                self.assertEqual(result["status"], "timeout")
                self.assertIs(result.get("uncertain"), uncertain)
                self.assertIn("不会自动重放", result["error"])
                if uncertain:
                    self.assertIs(result.get("stepConsumed"), True)
                else:
                    self.assertNotIn("stepConsumed", result)
                # 输入工具那一步不退（可能已经落地）；观察工具从不占步数。
                self.assertEqual(broker._computer_runs[run_id]["steps"], steps)

    async def test_a_refunded_action_is_not_charged_again_on_the_host_ledger(self):
        # The agent refunds a step the host says it did not spend. If the broker keeps
        # judging the gross count, forty refunded steps still close the door at 40 with a
        # step_limit receipt instead of the agent's graceful end.
        broker = DesktopToolBroker()
        run_id = "d" * 48
        paused = asyncio.create_task(broker.request(run_id, "step-paused", "computer_click", {"x": 5, "y": 5}, 2))
        item = await broker.next_request(timeout=1)
        self.assertTrue(broker.respond(item["request_id"], run_id, "step-paused",
                                       {"ok": False, "status": "paused", "stepConsumed": False}))
        await paused
        self.assertEqual(broker._computer_runs[run_id]["steps"], 0)
        script = ([{"ok": True}] * 20
                  + [{"ok": False, "status": "denied", "stepConsumed": False}]
                  + [{"ok": True}] * 20)
        for index, result in enumerate(script):
            step_id = f"step-{index + 1}"
            task = asyncio.create_task(broker.request(run_id, step_id, "computer_click", {"x": 500, "y": 400}, 2))
            item = await broker.next_request(timeout=1)
            self.assertTrue(broker.respond(item["request_id"], run_id, step_id, result))
            await task
        self.assertEqual(broker._computer_runs[run_id]["steps"], 40)
        self.assertEqual(
            (await broker.request(run_id, "step-41", "computer_click", {"x": 500, "y": 400}))["status"],
            "step_limit",
        )

    async def test_app_api_routes_require_app_token_and_return_structured_tool_results(self):
        try:
            nonebot.get_driver()
        except ValueError:
            nonebot.init()
        desktop_app = importlib.import_module("plugins.desktop_app")
        broker = DesktopToolBroker()
        with (
            patch.object(desktop_app, "_APP_TOKEN", "local-test-token"),
            patch.object(desktop_app, "desktop_tool_broker", type("BrokerModule", (), {"broker": broker})),
        ):
            denied = await desktop_app._next_desktop_tool_request(type("Request", (), {"headers": {}})())
            self.assertEqual(denied.status_code, 401)

            task = asyncio.create_task(broker.request("run", "step", "list_windows", DISPLAY, 2))
            item = await broker.next_request(timeout=1)

            class Request:
                headers = {"authorization": "Bearer local-test-token"}

                async def json(self):
                    return {
                        "request_id": item["request_id"], "run_id": "run", "step_id": "step",
                        "result": {"ok": True, "windows": []},
                    }

            response = await desktop_app._respond_desktop_tool_request(Request())
            self.assertEqual(response.body, b'{"ok":true}')
            self.assertEqual(await task, {"ok": True, "windows": []})

            cancelled_task = asyncio.create_task(
                broker.request("run_cancel", "step_cancel", "list_windows", DISPLAY, 2),
            )
            cancelled_item = await broker.next_request(timeout=1)

            class CancelRequest:
                headers = {"authorization": "Bearer local-test-token"}

                async def json(self):
                    return {
                        "request_id": cancelled_item["request_id"],
                        "run_id": "run_cancel",
                        "step_id": "step_cancel",
                    }

            cancel_response = await desktop_app._cancel_desktop_tool_request(CancelRequest())
            self.assertEqual(cancel_response.body, b'{"ok":true}')
            self.assertEqual((await cancelled_task)["status"], "cancelled")


if __name__ == "__main__":
    unittest.main()
