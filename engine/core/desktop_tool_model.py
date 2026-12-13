"""Bounded Chat Completions tool-call adapter for the desktop-only agent path."""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Sequence

from . import llm
from .computer_plan_diagnostics import PLAN_FAILURE_CODES
from .desktop_tool_errors import DesktopToolProtocolError

MAX_TOOL_CALLS_PER_TURN = 1
MAX_TOOL_ARGUMENT_CHARS = 8_192
MAX_TOOL_RESULT_CHARS = 16_384
MAX_TOOL_NAME_CHARS = 80
MAX_TOOL_ID_CHARS = 128


class AssistantTurnProtocolError(DesktopToolProtocolError):
    """Finite parser reason, never response text or model-supplied labels."""
    def __init__(self, reason):
        if reason not in {"empty", "multiple_calls", "arguments_json"}:
            raise ValueError("invalid assistant diagnostic")
        self.reason = reason
        super().__init__({"empty": "模型没有返回文字或工具请求。",
            "multiple_calls": "一次回复包含多个工具请求；为避免并行误操作，本次已停止。",
            "arguments_json": "模型返回的工具参数不是有效 JSON。"}[reason])


WEB_PROTOCOL_CODES = frozenset({
    "web_model_empty", "web_model_multiple_calls", "web_model_arguments_json",
    "web_model_turn_denied", "web_plan_denied", "web_initial_receipt_denied",
    "web_progress_denied", "web_permission_denied", "web_action_denied",
    "web_tool_receipt_denied", "web_selection_denied", "web_session_protocol_denied",
}) | PLAN_FAILURE_CODES


class WebProtocolError(DesktopToolProtocolError):
    """Code stamped at a local validation boundary; not an authorization."""
    def __init__(self, code):
        if code not in WEB_PROTOCOL_CODES:
            raise ValueError("invalid web diagnostic")
        self.code = code
        super().__init__(code)


class ToolExecutionUncertain(DesktopToolProtocolError):
    """The host may have performed a tool action, but its result was not confirmed."""


@dataclass(frozen=True, slots=True)
class DesktopToolCall:
    call_id: str
    name: str
    arguments: dict[str, Any]


@dataclass(frozen=True, slots=True)
class AssistantTurn:
    text: str
    tool_calls: tuple[DesktopToolCall, ...]
    finish_reason: str


def parse_assistant_turn(message: Any) -> AssistantTurn:
    if not isinstance(message, dict):
        raise DesktopToolProtocolError("模型返回的消息格式无效。")
    content = message.get("content")
    if content is None:
        text = ""
    elif isinstance(content, str):
        text = content[:12_000]
    else:
        raise DesktopToolProtocolError("桌面代理暂不支持非文本 assistant 正文。")

    raw_calls = message.get("tool_calls") or []
    if not isinstance(raw_calls, list):
        raise DesktopToolProtocolError("模型返回的工具调用格式无效。")
    if len(raw_calls) > MAX_TOOL_CALLS_PER_TURN:
        raise AssistantTurnProtocolError("multiple_calls")

    calls = []
    for raw in raw_calls:
        if not isinstance(raw, dict) or raw.get("type") != "function":
            raise DesktopToolProtocolError("模型返回了不支持的工具类型。")
        call_id = raw.get("id")
        function = raw.get("function")
        if (not isinstance(call_id, str) or not call_id or len(call_id) > MAX_TOOL_ID_CHARS
                or not isinstance(function, dict)):
            raise DesktopToolProtocolError("模型返回的工具标识无效。")
        name = function.get("name")
        raw_arguments = function.get("arguments")
        if (not isinstance(name, str) or not name or len(name) > MAX_TOOL_NAME_CHARS
                or not isinstance(raw_arguments, str)
                or len(raw_arguments) > MAX_TOOL_ARGUMENT_CHARS):
            raise DesktopToolProtocolError("模型返回的工具名称或参数超出限制。")
        try:
            arguments = json.loads(raw_arguments)
        except (json.JSONDecodeError, TypeError) as exc:
            raise AssistantTurnProtocolError("arguments_json") from exc
        if not isinstance(arguments, dict):
            raise DesktopToolProtocolError("桌面工具参数必须是 JSON 对象。")
        calls.append(DesktopToolCall(call_id, name, arguments))

    if not text.strip() and not calls:
        raise AssistantTurnProtocolError("empty")
    return AssistantTurn(text, tuple(calls), str(message.get("finish_reason") or ""))


def assistant_tool_message(turn: AssistantTurn) -> dict:
    message = {"role": "assistant", "content": turn.text or None}
    if turn.tool_calls:
        message["tool_calls"] = [
            {
                "id": call.call_id,
                "type": "function",
                "function": {
                    "name": call.name,
                    "arguments": json.dumps(call.arguments, ensure_ascii=False, separators=(",", ":")),
                },
            }
            for call in turn.tool_calls
        ]
    return message


def tool_result_message(call: DesktopToolCall, result: Any) -> dict:
    try:
        encoded = json.dumps(result, ensure_ascii=False, separators=(",", ":"))
    except (TypeError, ValueError) as exc:
        raise DesktopToolProtocolError("桌面工具结果无法安全序列化。") from exc
    if len(encoded) > MAX_TOOL_RESULT_CHARS:
        raise DesktopToolProtocolError("桌面工具结果超过限制，已停止后续模型请求。")
    return {"role": "tool", "tool_call_id": call.call_id, "content": encoded}


ModelCall = Callable[..., Awaitable[dict]]
ToolRunner = Callable[[DesktopToolCall, float], Awaitable[Any]]
MIN_TOOL_DISPATCH_REMAINING_SECONDS = 1.0


async def run_bounded_tool_turn(
    messages: Sequence[dict],
    tool_definitions: list[dict],
    allowed_tool_names: set[str],
    tool_runner: ToolRunner,
    *,
    model_call: ModelCall | None = None,
    model: str | None = None,
    max_turns: int = 2,
    max_tool_calls: int = 1,
    timeout_seconds: float = 60,
) -> str:
    """Run a small protocol loop; execution is delegated to an injected host boundary.

    Production callers must inject an executor that routes every request through
    the Electron main-process broker and native approval UI. Tests use fake tools.
    """
    import asyncio

    if (not isinstance(tool_definitions, list) or not tool_definitions
            or not isinstance(allowed_tool_names, set) or not allowed_tool_names
            or not callable(tool_runner)):
        raise DesktopToolProtocolError("桌面代理没有可用的受限工具。")
    declared_tool_names = {
        item.get("function", {}).get("name")
        for item in tool_definitions
        if isinstance(item, dict) and isinstance(item.get("function"), dict)
    }
    usable_tool_names = allowed_tool_names & declared_tool_names
    if not usable_tool_names:
        raise DesktopToolProtocolError("工具白名单与模型工具定义不匹配。")
    if not isinstance(max_turns, int) or max_turns < 1 or max_turns > 4:
        raise DesktopToolProtocolError("模型轮次上限无效。")
    if not isinstance(max_tool_calls, int) or max_tool_calls < 1 or max_tool_calls > 3:
        raise DesktopToolProtocolError("工具调用上限无效。")
    deadline = asyncio.get_running_loop().time() + max(1.0, min(float(timeout_seconds), 120.0))
    transcript = list(messages)
    total_calls = 0
    call_model = model_call or llm.chat_tool_turn

    for _ in range(max_turns):
        remaining = deadline - asyncio.get_running_loop().time()
        if remaining <= 0:
            raise DesktopToolProtocolError("桌面代理运行超时，已停止。")
        raw_message = await asyncio.wait_for(
            call_model(transcript, tool_definitions, model=model), timeout=remaining,
        )
        turn = parse_assistant_turn(raw_message)
        if not turn.tool_calls:
            return turn.text.strip()

        call = turn.tool_calls[0]
        if call.name not in usable_tool_names:
            raise DesktopToolProtocolError("模型请求了当前会话未开放的工具；没有执行任何操作。")
        if total_calls + len(turn.tool_calls) > max_tool_calls:
            raise DesktopToolProtocolError("本轮桌面代理已达到工具调用上限。")
        transcript.append(assistant_tool_message(turn))
        remaining = deadline - asyncio.get_running_loop().time()
        if remaining <= MIN_TOOL_DISPATCH_REMAINING_SECONDS:
            raise DesktopToolProtocolError("桌面代理剩余时间不足，工具没有执行。")
        try:
            result = await asyncio.wait_for(tool_runner(call, remaining), timeout=remaining)
        except asyncio.TimeoutError as exc:
            raise ToolExecutionUncertain(
                "工具执行超时，结果未知；为避免重复操作，本轮不会重试。"
            ) from exc
        transcript.append(tool_result_message(call, result))
        total_calls += 1

    raise DesktopToolProtocolError("工具结果已返回，但模型仍请求继续操作；已停止后续执行。")
