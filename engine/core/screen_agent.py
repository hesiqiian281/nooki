"""Opt-in screenshot agent with a narrow, confirmation-gated UIA tool set."""

from __future__ import annotations

import uuid
from typing import Any

from . import desktop_media, desktop_tool_broker, desktop_tool_model
from .screen_observation import DEFAULT_QUESTION, MAX_QUESTION_CHARS, ScreenObservationError

_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "list_windows",
            "description": "列出用户截图所在显示器上的可检查应用窗口；不能检查其他显示器。",
            "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "inspect_ui",
            "description": "只读检查一个窗口的可访问控件；文本框内容和密码值不会返回。",
            "parameters": {
                "type": "object",
                "properties": {"target_token": {"type": "string", "minLength": 48, "maxLength": 48}},
                "required": ["target_token"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "invoke_element",
            "description": "只可对明确、低风险的白名单按钮提出一次操作；Electron 会再次弹出本机确认框。",
            "parameters": {
                "type": "object",
                "properties": {
                    "snapshot_token": {"type": "string", "minLength": 48, "maxLength": 48},
                    "ref": {"type": "integer", "minimum": 1, "maximum": 250},
                },
                "required": ["snapshot_token", "ref"],
                "additionalProperties": False,
            },
        },
    },
]
_ALLOWED_TOOLS = {"list_windows", "inspect_ui", "invoke_element"}
MAX_SCREEN_AGENT_RUNTIME_SECONDS = 60


async def analyze_screenshot(
    screenshot: str,
    question: str,
    system: str,
    display_id: str,
    *,
    model_call=None,
    broker=None,
) -> str:
    """Analyze one image and, only when requested, route narrow UIA calls via Electron."""
    if not isinstance(question, str):
        raise ScreenObservationError("分析问题格式无效")
    text = question.strip() or DEFAULT_QUESTION
    if len(text) > MAX_QUESTION_CHARS:
        raise ScreenObservationError("分析问题最多 1000 个字符")
    if (not isinstance(display_id, str) or not 1 <= len(display_id) <= 80
            or any(ord(char) < 33 or ord(char) > 126 for char in display_id)):
        raise ScreenObservationError("所选显示器身份无效；没有检查其他显示器")

    prepared = await desktop_media.prepare_uploads([{"data_url": screenshot}])
    if len(prepared) != 1 or not prepared[0].get("data_url"):
        raise ScreenObservationError("截图无法安全读取，请重新截取")

    messages = [
        {"role": "system", "content": system},
        {"role": "user", "content": [
            {"type": "text", "text": text},
            {"type": "image_url", "image_url": {"url": prepared[0]["data_url"]}},
        ]},
    ]
    run_id = uuid.uuid4().hex
    tool_broker = broker or desktop_tool_broker.broker
    step_number = 0

    async def run_tool(call, remaining_seconds: float):
        nonlocal step_number
        step_number += 1
        arguments: dict[str, Any] = dict(call.arguments)
        if call.name == "list_windows":
            if arguments:
                raise desktop_tool_model.DesktopToolProtocolError("窗口列表请求格式无效；没有检查其他显示器。")
            # The display identity comes from Electron's active capture, never from model output.
            arguments = {"display_id": display_id}
        result = await tool_broker.request(
            run_id,
            f"step-{step_number}",
            call.name,
            arguments,
            timeout=min(20.0, remaining_seconds),
        )
        if not isinstance(result, dict):
            raise desktop_tool_model.DesktopToolProtocolError("本机桌面工具返回了无效结果。")
        if call.name == "invoke_element" and (
            result.get("uncertain") is True
            or result.get("status") in {"timeout", "uncertain"}
        ):
            raise desktop_tool_model.ToolExecutionUncertain(
                "按钮操作结果无法确认；请先检查当前屏幕，不要直接重试。"
            )
        return result

    return await desktop_tool_model.run_bounded_tool_turn(
        messages,
        _TOOLS,
        _ALLOWED_TOOLS,
        run_tool,
        model_call=model_call,
        max_turns=4,
        max_tool_calls=3,
        timeout_seconds=MAX_SCREEN_AGENT_RUNTIME_SECONDS,
    )
