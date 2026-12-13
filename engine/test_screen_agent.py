import unittest
from unittest.mock import AsyncMock, patch

from core import desktop_media
from core.desktop_tool_model import DesktopToolProtocolError, ToolExecutionUncertain
from core.screen_agent import analyze_screenshot


def _tool_call(name, arguments, call_id):
    import json

    return {
        "role": "assistant",
        "content": None,
        "tool_calls": [{
            "id": call_id,
            "type": "function",
            "function": {"name": name, "arguments": json.dumps(arguments)},
        }],
        "finish_reason": "tool_calls",
    }


class FakeBroker:
    def __init__(self, results=None):
        self.calls = []
        self.results = list(results or [])

    async def request(self, *args, **kwargs):
        self.calls.append((args, kwargs))
        if self.results:
            return self.results.pop(0)
        return {"ok": True}


class ScreenAgentTests(unittest.IsolatedAsyncioTestCase):
    async def test_run_uses_sixty_second_cap_and_binds_tool_expiry_to_remaining_budget(self):
        broker = FakeBroker()
        with (
            patch.object(desktop_media, "prepare_uploads", new=AsyncMock(return_value=[
                {"data_url": "data:image/jpeg;base64,normalised"},
            ])),
            patch("core.screen_agent.desktop_tool_model.run_bounded_tool_turn",
                  new=AsyncMock(return_value="完成。")) as run_turn,
        ):
            reply = await analyze_screenshot(
                "data:image/jpeg;base64,raw", "看看", "safe", "display-1", broker=broker,
            )

        self.assertEqual(reply, "完成。")
        self.assertEqual(run_turn.await_args.kwargs["timeout_seconds"], 60)
        tool_runner = run_turn.await_args.args[3]
        await tool_runner(
            type("Call", (), {"name": "list_windows", "arguments": {}})(),
            7.5,
        )
        self.assertEqual(broker.calls[0][1]["timeout"], 7.5)

    async def test_screenshot_turns_use_capture_display_and_only_one_approved_button_action(self):
        target_token = "a" * 48
        snapshot_token = "b" * 48
        broker = FakeBroker([
            {"ok": True, "windows": [{"target_token": target_token, "name": "Settings"}]},
            {"ok": True, "snapshot_token": snapshot_token, "window": {"title": "Settings"}, "elements": []},
            {"ok": True, "status": "executed_unverified", "message": "已触发查看按钮。"},
        ])
        model_call = AsyncMock(side_effect=[
            _tool_call("list_windows", {}, "call-1"),
            _tool_call("inspect_ui", {"target_token": target_token}, "call-2"),
            _tool_call("invoke_element", {"snapshot_token": snapshot_token, "ref": 2}, "call-3"),
            {"role": "assistant", "content": "按钮已触发，但还不能确认后续页面状态。", "tool_calls": []},
        ])
        prepared = "data:image/jpeg;base64,normalised"
        with patch.object(desktop_media, "prepare_uploads", new=AsyncMock(return_value=[
            {"data_url": prepared},
        ])) as prepare:
            reply = await analyze_screenshot(
                "data:image/jpeg;base64,raw", "打开这个页面", "safe system", "display-2",
                model_call=model_call, broker=broker,
            )

        self.assertIn("不能确认", reply)
        prepare.assert_awaited_once_with([{"data_url": "data:image/jpeg;base64,raw"}])
        self.assertEqual(model_call.await_count, 4)
        first_messages = model_call.await_args_list[0].args[0]
        self.assertEqual(first_messages[0], {"role": "system", "content": "safe system"})
        self.assertEqual(first_messages[1]["content"][1]["image_url"]["url"], prepared)
        self.assertEqual([call[0][2] for call in broker.calls], [
            "list_windows", "inspect_ui", "invoke_element",
        ])
        self.assertEqual(broker.calls[0][0][3], {"display_id": "display-2"})
        self.assertEqual([call[0][1] for call in broker.calls], ["step-1", "step-2", "step-3"])
        self.assertEqual(broker.calls[2][1], {"timeout": 20})

    async def test_text_entry_tool_is_not_exposed_to_screen_agent(self):
        broker = FakeBroker()
        model_call = AsyncMock(return_value=_tool_call(
            "set_text", {"snapshot_token": "a" * 48, "ref": 1, "text": "model text"}, "call-1",
        ))
        with patch.object(desktop_media, "prepare_uploads", new=AsyncMock(return_value=[
            {"data_url": "data:image/jpeg;base64,normalised"},
        ])):
            with self.assertRaises(DesktopToolProtocolError):
                await analyze_screenshot(
                    "data:image/jpeg;base64,raw", "填写", "safe", "display-1",
                    model_call=model_call, broker=broker,
                )
        self.assertEqual(broker.calls, [])

    async def test_uncertain_action_stops_without_a_second_model_turn(self):
        broker = FakeBroker([{
            "ok": False, "status": "uncertain", "uncertain": True, "error": "unknown",
        }])
        model_call = AsyncMock(return_value=_tool_call(
            "invoke_element", {"snapshot_token": "c" * 48, "ref": 3}, "call-1",
        ))
        with patch.object(desktop_media, "prepare_uploads", new=AsyncMock(return_value=[
            {"data_url": "data:image/jpeg;base64,normalised"},
        ])):
            with self.assertRaises(ToolExecutionUncertain):
                await analyze_screenshot(
                    "data:image/jpeg;base64,raw", "帮我打开", "safe", "display-1",
                    model_call=model_call, broker=broker,
                )
        model_call.assert_awaited_once()
        self.assertEqual(len(broker.calls), 1)

    async def test_invalid_display_identity_is_rejected_before_model_or_tools(self):
        broker = FakeBroker()
        model_call = AsyncMock()
        with self.assertRaisesRegex(ValueError, "显示器身份无效"):
            await analyze_screenshot(
                "data:image/jpeg;base64,raw", "看看", "safe", "display-1\nother",
                model_call=model_call, broker=broker,
            )
        model_call.assert_not_awaited()
        self.assertEqual(broker.calls, [])


if __name__ == "__main__":
    unittest.main()
