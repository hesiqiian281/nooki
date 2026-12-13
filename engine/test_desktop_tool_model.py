import asyncio
import unittest
from unittest.mock import AsyncMock, patch

from core import config, llm
from core.desktop_tool_model import (
    DesktopToolProtocolError,
    ToolExecutionUncertain,
    assistant_tool_message,
    parse_assistant_turn,
    run_bounded_tool_turn,
    tool_result_message,
)


TOOL = {
    "type": "function",
    "function": {
        "name": "inspect_demo_window",
        "description": "Inspect a fake window in tests.",
        "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
    },
}


def _tool_message(name="inspect_demo_window", arguments="{}", call_id="call-1"):
    return {
        "role": "assistant",
        "content": None,
        "tool_calls": [{
            "id": call_id,
            "type": "function",
            "function": {"name": name, "arguments": arguments},
        }],
        "finish_reason": "tool_calls",
    }


class DesktopToolProtocolTests(unittest.IsolatedAsyncioTestCase):
    def test_parses_one_bounded_function_call_and_rebuilds_provider_transcript(self):
        turn = parse_assistant_turn(_tool_message(arguments='{"label":"notes"}'))

        self.assertEqual(turn.tool_calls[0].name, "inspect_demo_window")
        self.assertEqual(turn.tool_calls[0].arguments, {"label": "notes"})
        assistant = assistant_tool_message(turn)
        self.assertEqual(assistant["role"], "assistant")
        self.assertEqual(assistant["tool_calls"][0]["id"], "call-1")
        self.assertEqual(assistant["tool_calls"][0]["function"]["arguments"], '{"label":"notes"}')
        result = tool_result_message(turn.tool_calls[0], {"title": "Test Notepad", "editable": True})
        self.assertEqual(result["role"], "tool")
        self.assertEqual(result["tool_call_id"], "call-1")
        self.assertIn("Test Notepad", result["content"])

    def test_rejects_invalid_json_multiple_calls_and_non_object_arguments(self):
        with self.assertRaises(DesktopToolProtocolError):
            parse_assistant_turn(_tool_message(arguments="not-json"))
        multiple = _tool_message()
        multiple["tool_calls"].append(multiple["tool_calls"][0])
        with self.assertRaises(DesktopToolProtocolError):
            parse_assistant_turn(multiple)
        with self.assertRaises(DesktopToolProtocolError):
            parse_assistant_turn(_tool_message(arguments="[]"))

    def test_rejects_oversized_arguments_and_tool_results(self):
        with self.assertRaises(DesktopToolProtocolError):
            parse_assistant_turn(_tool_message(arguments='{"x":"' + ("a" * 8200) + '"}'))
        call = parse_assistant_turn(_tool_message()).tool_calls[0]
        with self.assertRaises(DesktopToolProtocolError):
            tool_result_message(call, {"text": "x" * 16_500})

    async def test_chat_tool_turn_passes_tools_without_changing_existing_chat_return_type(self):
        with (
            patch.object(config, "MODEL", "desktop-tool-model"),
            patch.object(llm, "_post", new=AsyncMock(return_value=_tool_message())) as post,
        ):
            result = await llm.chat_tool_turn([{"role": "user", "content": "inspect"}], [TOOL])
        self.assertEqual(result["tool_calls"][0]["function"]["name"], "inspect_demo_window")
        post.assert_awaited_once_with(
            "desktop-tool-model",
            [{"role": "user", "content": "inspect"}],
            tools=[TOOL], tool_choice="auto", return_message=True,
        )

    async def test_http_payload_contains_tool_schema_and_chat_text_still_returns_a_string(self):
        class Lock:
            async def __aenter__(self):
                return self

            async def __aexit__(self, *_args):
                return False

        class Response:
            status_code = 200
            text = ""

            def json(self):
                return {"choices": [{"message": _tool_message()}], "usage": {}}

            def raise_for_status(self):
                return None

        class Client:
            payload = None

            def __init__(self, **_kwargs):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *_args):
                return False

            async def post(self, _url, *, json, headers):
                Client.payload = json
                self.headers = headers
                return Response()

        with (
            patch.object(config, "API_KEY", "test-key"),
            patch.object(config, "BASE_URL", "https://example.invalid/v1"),
            patch.object(config, "MODEL", "desktop-tool-model"),
            patch.object(config, "SAMPLING_EXTRAS", False),
            patch.object(config, "REQUEST_TIMEOUT", 1),
            patch.object(llm, "_semaphore", return_value=Lock()),
            patch.object(llm.httpx, "AsyncClient", Client),
            patch.object(llm.usage, "over_budget", return_value=False),
            patch.object(llm.usage, "record"),
        ):
            raw = await llm.chat_tool_turn([{"role": "user", "content": "inspect"}], [TOOL])
            with patch.object(llm, "_post", new=AsyncMock(return_value="plain reply")):
                plain = await llm.chat_text([{"role": "user", "content": "hello"}])

        self.assertEqual(raw["tool_calls"][0]["function"]["name"], "inspect_demo_window")
        self.assertEqual(Client.payload["tools"], [TOOL])
        self.assertEqual(Client.payload["tool_choice"], "auto")
        self.assertEqual(plain, "plain reply")

    async def test_image_tool_turn_requires_configured_vision_model(self):
        image_messages = [{"role": "user", "content": [
            {"type": "text", "text": "inspect"},
            {"type": "image_url", "image_url": {"url": "data:image/png;base64,AA=="}},
        ]}]
        with (
            patch.object(config, "VISION_MODEL", ""),
            patch.object(llm, "_post", new=AsyncMock()) as post,
        ):
            with self.assertRaises(llm.LLMError):
                await llm.chat_tool_turn(image_messages, [TOOL])
        post.assert_not_awaited()

    async def test_fake_tool_call_round_trips_result_then_returns_final_text(self):
        model_call = AsyncMock(side_effect=[
            _tool_message(),
            {"role": "assistant", "content": "测试窗口里是一个空白记事本文档。", "tool_calls": []},
        ])
        runner = AsyncMock(return_value={"window": "Test Notepad", "text": ""})

        result = await run_bounded_tool_turn(
            [{"role": "user", "content": "看看测试窗口"}],
            [TOOL], {"inspect_demo_window"}, runner, model_call=model_call,
        )

        self.assertEqual(result, "测试窗口里是一个空白记事本文档。")
        runner.assert_awaited_once()
        second_messages = model_call.await_args_list[1].args[0]
        self.assertEqual(second_messages[-1]["role"], "tool")
        self.assertEqual(second_messages[-1]["tool_call_id"], "call-1")

    async def test_tool_executor_receives_the_remaining_run_deadline(self):
        model_call = AsyncMock(side_effect=[
            _tool_message(),
            {"role": "assistant", "content": "完成。", "tool_calls": []},
        ])
        runner = AsyncMock(return_value={"ok": True})

        result = await run_bounded_tool_turn(
            [{"role": "user", "content": "inspect"}],
            [TOOL], {"inspect_demo_window"}, runner,
            model_call=model_call, timeout_seconds=3,
        )

        self.assertEqual(result, "完成。")
        runner.assert_awaited_once()
        remaining = runner.await_args.args[1]
        self.assertGreater(remaining, 1.0)
        self.assertLessEqual(remaining, 3.0)

    async def test_unknown_tool_or_provider_parallel_calls_never_reach_executor(self):
        runner = AsyncMock(return_value={"ok": True})
        with self.assertRaises(DesktopToolProtocolError):
            await run_bounded_tool_turn(
                [{"role": "user", "content": "do it"}],
                [TOOL], {"inspect_demo_window"}, runner,
                model_call=AsyncMock(return_value=_tool_message(name="delete_files")),
            )
        runner.assert_not_awaited()

        multiple = _tool_message()
        multiple["tool_calls"].append(multiple["tool_calls"][0])
        with self.assertRaises(DesktopToolProtocolError):
            parse_assistant_turn(multiple)

    async def test_second_tool_request_is_stopped_after_the_configured_call_limit(self):
        model_call = AsyncMock(side_effect=[
            _tool_message(),
            _tool_message(call_id="call-2"),
        ])
        runner = AsyncMock(return_value={"ok": True})
        with self.assertRaises(DesktopToolProtocolError):
            await run_bounded_tool_turn(
                [{"role": "user", "content": "inspect"}],
                [TOOL], {"inspect_demo_window"}, runner,
                model_call=model_call, max_tool_calls=1,
            )
        runner.assert_awaited_once()

    async def test_tool_runner_timeout_does_not_retry_or_repeat_the_action(self):
        async def hanging_runner(_call, _remaining_seconds):
            raise asyncio.TimeoutError

        model_call = AsyncMock(return_value=_tool_message())
        with self.assertRaises(ToolExecutionUncertain):
            await run_bounded_tool_turn(
                [{"role": "user", "content": "inspect"}],
                [TOOL], {"inspect_demo_window"}, hanging_runner,
                model_call=model_call, timeout_seconds=2,
            )
        model_call.assert_awaited_once()

    async def test_oversized_tool_result_stops_before_a_second_model_turn(self):
        model_call = AsyncMock(return_value=_tool_message())
        runner = AsyncMock(return_value={"text": "x" * 16_500})
        with self.assertRaises(DesktopToolProtocolError):
            await run_bounded_tool_turn(
                [{"role": "user", "content": "inspect"}],
                [TOOL], {"inspect_demo_window"}, runner, model_call=model_call,
            )
        model_call.assert_awaited_once()


if __name__ == "__main__":
    unittest.main()
