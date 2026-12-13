"""Short-lived, single-request bridge between the desktop agent and Electron."""

from __future__ import annotations

import asyncio
import json
import re
import secrets
import time
from typing import Any
from .computer_clarification import valid_clarification

MAX_PENDING = 1
MAX_POLL_SECONDS = 8.0
MAX_REQUEST_SECONDS = 30.0
MAX_COMPUTER_REQUEST_SECONDS = 180.0
MAX_COMPUTER_QUESTION_REQUEST_SECONDS = 120.0
DEFAULT_REQUEST_SECONDS = 20.0
MAX_ARGUMENT_CHARS = 8_192
MAX_RESULT_CHARS = 16_384
MAX_COMPUTER_RESULT_CHARS = 850_000
MAX_TOOL_NAME_CHARS = 40
MAX_ACTION_RUNS = 1_024
ACTION_RUN_TTL_SECONDS = 3_600
_ID_PATTERN = re.compile(r"^[a-f0-9]{48}$")
_RUN_STEP_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,80}$")
_TARGET_PATTERN = re.compile(r"^[a-f0-9]{48}$")
_SNAPSHOT_PATTERN = re.compile(r"^[a-f0-9]{48}$")
_MAX_ACTION_TEXT_CHARS = 280
_TOOL_ARGUMENTS = {
    "list_windows": {"display_id"},
    "inspect_ui": {"target_token"},
    "invoke_element": {"snapshot_token", "ref"},
    "set_text": {"snapshot_token", "ref", "text"},
    "computer_inspect_ui": set(),
    "computer_invoke_element": {"ref"},
    "computer_set_text": {"ref", "text"},
    "computer_click": {"x", "y", "target_text", "ref"},
    "computer_double_click": {"x", "y"},
    "computer_scroll": {"x", "y", "direction", "notches"},
    "computer_drag": {"start_x", "start_y", "end_x", "end_y", "duration_ms"},
    "computer_type_text": {"x", "y", "text", "target_role", "ref"},
    "computer_hotkey": {"combo"},
    "computer_wait": set(),
    "computer_wait_for": {"condition", "timeout_seconds"},
    "computer_zoom": {"x", "y", "w", "h"},
    "computer_screenshot": set(),
    "computer_switch_app": {"app_ref"},
    "computer_transfer_text": {"source_app_ref", "ref", "text"},
    "computer_ask_user": {"question", "choices"},
}
# Arguments a caller may omit entirely; everything else in _TOOL_ARGUMENTS is required.
# A ref names a control rectangle the host itself measured and printed, so click/type_text accept
# it in place of the eyeballed point. Offering both aims at once is not refused here: the main
# process answers element_ref_conflict by name, which costs the model no step, while a bare False
# here could only ever read as "没有通过本机校验".
_OPTIONAL_ARGUMENTS = {"computer_type_text": frozenset({"target_role", "x", "y", "ref"}),
                       "computer_click": frozenset({"target_text", "x", "y", "ref"})}
_COMPUTER_HOTKEYS = {
    "TAB", "SHIFT+TAB", "UP", "DOWN", "LEFT", "RIGHT", "HOME", "END", "PAGEUP", "PAGEDOWN", "ESC",
    "CTRL+A", "CTRL+Z", "CTRL+Y", "CTRL+F", "CTRL+C", "CTRL+V", "ALT+LEFT", "ALT+RIGHT",
    "ENTER", "CTRL+ENTER", "CTRL+S", "DELETE",
}
_COMPUTER_MUTATING_TOOLS = {
    "computer_invoke_element", "computer_set_text", "computer_click", "computer_double_click",
    "computer_scroll", "computer_drag", "computer_type_text", "computer_hotkey", "computer_switch_app", "computer_transfer_text",
}
MAX_COMPUTER_STEPS = 40
COMPUTER_OBSERVATION_TOOLS = frozenset({"computer_inspect_ui", "computer_screenshot", "computer_wait", "computer_wait_for", "computer_zoom"})
MAX_COMPUTER_TOOL_CALLS = MAX_COMPUTER_STEPS * 4


def _json_size(value: Any) -> int | None:
    try:
        encoded = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        return len(encoded.encode("utf-8"))
    except (TypeError, ValueError, RecursionError):
        return None


def _safe_duration(value: Any, maximum: float, default: float) -> float:
    try:
        duration = float(value)
    except (TypeError, ValueError, OverflowError):
        duration = default
    if duration != duration or duration in (float("inf"), float("-inf")):
        duration = default
    return min(max(0.1, duration), maximum)


def _valid_request_fields(run_id: Any, step_id: Any, tool_name: Any, arguments: Any) -> bool:
    if (not isinstance(run_id, str) or not _RUN_STEP_PATTERN.fullmatch(run_id)
            or not isinstance(step_id, str) or not _RUN_STEP_PATTERN.fullmatch(step_id)
            or not isinstance(tool_name, str) or len(tool_name) > MAX_TOOL_NAME_CHARS
            or tool_name not in _TOOL_ARGUMENTS or not isinstance(arguments, dict)):
        return False
    required = _TOOL_ARGUMENTS[tool_name] - _OPTIONAL_ARGUMENTS.get(tool_name, frozenset())
    if not required <= set(arguments) <= _TOOL_ARGUMENTS[tool_name] or _json_size(arguments) is None:
        return False
    if tool_name == "list_windows":
        display_id = arguments.get("display_id")
        if (not isinstance(display_id, str) or not 1 <= len(display_id) <= 80
                or any(ord(char) < 33 or ord(char) > 126 for char in display_id)):
            return False
    if tool_name == "inspect_ui":
        token = arguments.get("target_token")
        if not isinstance(token, str) or not _TARGET_PATTERN.fullmatch(token):
            return False
    if tool_name in {"invoke_element", "set_text"}:
        token = arguments.get("snapshot_token")
        ref = arguments.get("ref")
        if (not isinstance(token, str) or not _SNAPSHOT_PATTERN.fullmatch(token)
                or type(ref) is not int or not 1 <= ref <= 250):
            return False
    if tool_name == "set_text":
        text = arguments.get("text")
        text_length = len(text.encode("utf-16-le", errors="surrogatepass")) // 2 if isinstance(text, str) else 0
        if (not isinstance(text, str) or not text.strip() or text_length > _MAX_ACTION_TEXT_CHARS
                or any(ord(char) < 32 and char not in "\t\n\r" or ord(char) == 127 for char in text)):
            return False
    if tool_name.startswith("computer_"):
        def valid_coordinate(name: str) -> bool:
            value = arguments.get(name)
            return type(value) is int and 0 <= value <= 1000

        def valid_aim() -> bool:
            """One complete aim: a control ref, a full point, or both (the host names that conflict)."""
            if "ref" in arguments and (type(arguments.get("ref")) is not int or not 1 <= arguments["ref"] <= 250):
                return False
            if ("x" in arguments or "y" in arguments) and not (valid_coordinate("x") and valid_coordinate("y")):
                return False
            # target_text is an aim in its own right: the host resolves the name itself, so a
            # click may arrive by name alone. Only computer_click declares that key, so type_text
            # still needs a ref or a point.
            return "ref" in arguments or "x" in arguments or "target_text" in arguments

        if tool_name in {"computer_inspect_ui", "computer_wait", "computer_screenshot"}:
            pass
        elif tool_name == "computer_wait_for":
            condition = arguments.get("condition")
            if (not isinstance(condition, str) or condition not in {"target_ready", "target_foreground"}
                    or type(arguments.get("timeout_seconds")) is not int
                    or not 1 <= arguments["timeout_seconds"] <= 60):
                return False
        elif tool_name == "computer_zoom":
            if (not all(valid_coordinate(key) for key in ("x", "y", "w", "h"))
                    or arguments["w"] < 50 or arguments["h"] < 50
                    or arguments["x"] + arguments["w"] > 1000
                    or arguments["y"] + arguments["h"] > 1000):
                return False
        elif tool_name == "computer_ask_user":
            if not valid_clarification(arguments):
                return False
        elif tool_name == "computer_switch_app":
            if not isinstance(arguments.get("app_ref"), str) or not _TARGET_PATTERN.fullmatch(arguments["app_ref"]):
                return False
        elif tool_name == "computer_invoke_element":
            if type(arguments.get("ref")) is not int or not 1 <= arguments["ref"] <= 250:
                return False
        elif tool_name in {"computer_set_text", "computer_type_text", "computer_transfer_text"}:
            text = arguments.get("text")
            ref = arguments.get("ref")
            if tool_name == "computer_transfer_text" and (not isinstance(arguments.get("source_app_ref"), str)
                    or not _TARGET_PATTERN.fullmatch(arguments["source_app_ref"])):
                return False
            if (not isinstance(text, str) or not text.strip()
                    or len(text.encode("utf-16-le", errors="surrogatepass")) // 2 > _MAX_ACTION_TEXT_CHARS
                    or any(ord(char) < 32 and char not in "\t\n\r" or ord(char) == 127 for char in text)
                    or (tool_name != "computer_type_text" and (type(ref) is not int or not 1 <= ref <= 250))
                    or (tool_name == "computer_type_text" and not valid_aim())
                    or (tool_name == "computer_type_text"
                        and arguments.get("target_role", "any") not in {"any", "search", "draft"})):
                return False
        elif tool_name in {"computer_click", "computer_double_click"}:
            # Only computer_click takes a ref; double_click stays coordinate-only, as its schema says.
            if tool_name == "computer_click":
                if not valid_aim():
                    return False
            elif not (valid_coordinate("x") and valid_coordinate("y")):
                return False
            text = arguments.get("target_text")
            if text is not None and (not isinstance(text, str) or not text.strip() or len(text) > 80
                                     or any(ord(char) < 32 for char in text)):
                return False
        elif tool_name == "computer_scroll":
            if (not (valid_coordinate("x") and valid_coordinate("y"))
                    or arguments.get("direction") not in {"up", "down"}
                    or type(arguments.get("notches")) is not int or not 1 <= arguments["notches"] <= 5):
                return False
        elif tool_name == "computer_drag":
            if (not all(valid_coordinate(key) for key in ("start_x", "start_y", "end_x", "end_y"))
                    or type(arguments.get("duration_ms")) is not int
                    or not 100 <= arguments["duration_ms"] <= 1500):
                return False
        elif tool_name == "computer_hotkey":
            combo = arguments.get("combo")
            if not isinstance(combo, str) or combo.upper() not in _COMPUTER_HOTKEYS:
                return False
        else:
            # A computer_* tool with a key set but no value branch here would sail through on key
            # names alone, so refuse it: adding a tool must also add its validator.
            return False
    return _json_size(arguments) <= MAX_ARGUMENT_CHARS


def _invalid_request_reason(run_id: Any, step_id: Any, tool_name: Any, arguments: Any) -> str | None:
    """Name the field a refused request got wrong, so the model can fix it in one turn."""
    if (not isinstance(run_id, str) or not _RUN_STEP_PATTERN.fullmatch(run_id)
            or not isinstance(step_id, str) or not _RUN_STEP_PATTERN.fullmatch(step_id)):
        return "运行或步骤标识不合法"
    if (not isinstance(tool_name, str) or len(tool_name) > MAX_TOOL_NAME_CHARS
            or tool_name not in _TOOL_ARGUMENTS):
        return "工具名不在本任务可用清单里"
    if not isinstance(arguments, dict):
        return "arguments 必须是一个对象"
    allowed = _TOOL_ARGUMENTS[tool_name]
    unknown = sorted(set(arguments) - allowed)
    if unknown:
        if allowed:
            return ("不认识的参数 " + "、".join(unknown)
                    + "（" + tool_name + " 只接受 " + "、".join(sorted(allowed)) + "）")
        return "不认识的参数 " + "、".join(unknown) + "（" + tool_name + " 不接受任何参数）"
    missing = sorted((allowed - _OPTIONAL_ARGUMENTS.get(tool_name, frozenset())) - set(arguments))
    if missing:
        return "缺少必需参数 " + "、".join(missing)
    size = _json_size(arguments)
    if size is None:
        return "参数无法序列化"
    if size > MAX_ARGUMENT_CHARS:
        return "参数超过 " + str(MAX_ARGUMENT_CHARS) + " 字节上限"
    if not _valid_request_fields(run_id, step_id, tool_name, arguments):
        return "参数取值不合法（" + tool_name + "）"
    return None


class DesktopToolBroker:
    """Single-flight request/result broker; it never treats a result as approval."""

    def __init__(self):
        self._queue: asyncio.Queue[str] = asyncio.Queue(maxsize=MAX_PENDING)
        self._pending: dict[str, dict[str, Any]] = {}
        self._action_runs: dict[str, float] = {}
        self._computer_runs: dict[str, dict[str, float | int]] = {}

    async def request(
        self,
        run_id: str,
        step_id: str,
        tool_name: str,
        arguments: dict[str, Any],
        timeout: float = DEFAULT_REQUEST_SECONDS,
        generation: int | None = None,
        thinking: str | None = None,
    ) -> dict[str, Any]:
        refused = _invalid_request_reason(run_id, step_id, tool_name, arguments)
        if refused:
            return {"ok": False, "status": "invalid_request", "stepConsumed": False,
                    "error": "桌面工具参数无法识别：" + refused + "。没有发出任何输入。"}
        if generation is not None and (type(generation) is not int or generation < 0):
            return {"ok": False, "status": "invalid_request", "error": "会话代际无效。"}
        if self._pending:
            return {"ok": False, "status": "busy", "error": "已有一个桌面工具请求正在处理。"}

        if tool_name in {"invoke_element", "set_text"}:
            now = time.time()
            self._action_runs = {
                active_run: expires_at
                for active_run, expires_at in self._action_runs.items()
                if expires_at > now
            }
            if run_id in self._action_runs:
                return {
                    "ok": False,
                    "status": "action_limit",
                    "error": "本轮单步桌面操作额度已用；请先观察结果并由用户发起新一轮。",
                }
            if len(self._action_runs) >= MAX_ACTION_RUNS:
                return {"ok": False, "status": "busy", "error": "桌面操作安全额度暂不可用，请稍后重试。"}
            self._action_runs[run_id] = now + ACTION_RUN_TTL_SECONDS
        if tool_name.startswith("computer_"):
            now = time.time()
            self._computer_runs = {
                active_run: entry for active_run, entry in self._computer_runs.items()
                if entry["expires_at"] > now
            }
            entry = self._computer_runs.get(run_id)
            if entry and tool_name not in COMPUTER_OBSERVATION_TOOLS and entry["steps"] >= MAX_COMPUTER_STEPS:
                return {"ok": False, "status": "step_limit", "error": "本次电脑协助已达到 40 步上限。"}
            if entry and entry["tool_calls"] >= MAX_COMPUTER_TOOL_CALLS:
                return {"ok": False, "status": "step_limit", "error": "本次电脑协助观察与动作已达到总轮数上限。"}

        loop = asyncio.get_running_loop()
        request_id = secrets.token_hex(24)
        future = loop.create_future()
        max_request_seconds = (MAX_COMPUTER_QUESTION_REQUEST_SECONDS if tool_name == "computer_ask_user"
                               else MAX_COMPUTER_REQUEST_SECONDS if tool_name.startswith("computer_") else MAX_REQUEST_SECONDS)
        duration = _safe_duration(timeout, max_request_seconds, DEFAULT_REQUEST_SECONDS)
        now = time.time()
        item = {
            "request_id": request_id,
            "run_id": run_id,
            "step_id": step_id,
            "tool_name": tool_name,
            "arguments": dict(arguments),
            "created_at": now,
            "expires_at": now + duration,
        }
        if generation is not None:
            item["generation"] = generation
        if isinstance(thinking, str) and thinking.strip():
            item["thinking"] = thinking.strip()[:400]
        self._pending[request_id] = {"item": item, "future": future, "delivered": False}
        try:
            self._queue.put_nowait(request_id)
        except asyncio.QueueFull:
            self._pending.pop(request_id, None)
            if tool_name in {"invoke_element", "set_text"}:
                self._action_runs.pop(run_id, None)
            return {"ok": False, "status": "busy", "error": "桌面工具队列已满。"}
        if tool_name.startswith("computer_"):
            entry = self._computer_runs.setdefault(run_id, {"expires_at": time.time() + ACTION_RUN_TTL_SECONDS, "steps": 0, "tool_calls": 0})
            entry["tool_calls"] += 1
            if tool_name not in COMPUTER_OBSERVATION_TOOLS:
                entry["steps"] += 1

        try:
            return await asyncio.wait_for(asyncio.shield(future), timeout=duration)
        except asyncio.TimeoutError:
            # 主机先执行后上报：超时窗口里输入可能已经落地，只有会发出输入的工具才带
            # uncertain，让上游走既有的「已发出、不自动重试」分支；观察工具没有输入。
            if tool_name in _COMPUTER_MUTATING_TOOLS:
                return {"ok": False, "status": "timeout", "uncertain": True, "stepConsumed": True,
                        "error": "桌面工具请求已超时；已经派发出去的动作不会自动重放，请先核对目标窗口。"}
            return {"ok": False, "status": "timeout", "uncertain": False,
                    "error": "桌面工具请求已超时；不会自动重放。"}
        except asyncio.CancelledError:
            raise
        finally:
            self._pending.pop(request_id, None)
            if not future.done():
                future.cancel()

    async def next_request(self, timeout: float = MAX_POLL_SECONDS) -> dict[str, Any] | None:
        deadline = asyncio.get_running_loop().time() + _safe_duration(
            timeout, MAX_POLL_SECONDS, MAX_POLL_SECONDS,
        )
        while True:
            remaining = deadline - asyncio.get_running_loop().time()
            if remaining <= 0:
                return None
            try:
                request_id = await asyncio.wait_for(self._queue.get(), timeout=remaining)
            except asyncio.TimeoutError:
                return None
            entry = self._pending.get(request_id)
            if not entry or entry["future"].done() or entry["delivered"]:
                continue
            if entry["item"]["expires_at"] <= time.time():
                self.cancel(request_id, entry["item"]["run_id"], entry["item"]["step_id"])
                continue
            entry["delivered"] = True
            return dict(entry["item"])

    def respond(
        self,
        request_id: str,
        run_id: str,
        step_id: str,
        result: Any,
    ) -> bool:
        entry = self._pending.get(str(request_id or ""))
        if (not entry or not entry["delivered"] or entry["future"].done()
                or entry["item"]["run_id"] != run_id
                or entry["item"]["step_id"] != step_id
                or not isinstance(result, dict) or type(result.get("ok")) is not bool):
            return False
        if entry["item"]["expires_at"] <= time.time():
            self.cancel(request_id, run_id, step_id)
            return False
        size = _json_size(result)
        result_limit = MAX_COMPUTER_RESULT_CHARS if entry["item"]["tool_name"].startswith("computer_") else MAX_RESULT_CHARS
        if size is None or size > result_limit:
            return False
        entry["future"].set_result(result)
        # 只有一个账本：主机在回执里说这一步没消耗（暂停、参数级拒绝、截图过期等），
        # 代理侧已经退过款，这里也必须退，否则毛额先撞 40 步上限，优雅收尾变成 502。
        if (entry["item"]["tool_name"].startswith("computer_")
                and entry["item"]["tool_name"] not in COMPUTER_OBSERVATION_TOOLS
                and result.get("stepConsumed") is False and run_id in self._computer_runs):
            self._computer_runs[run_id]["steps"] = max(0, self._computer_runs[run_id]["steps"] - 1)
        return True

    def cancel(self, request_id: str, run_id: str, step_id: str) -> bool:
        entry = self._pending.get(str(request_id or ""))
        if (not entry or entry["future"].done()
                or entry["item"]["run_id"] != run_id
                or entry["item"]["step_id"] != step_id):
            return False
        entry["future"].set_result({
            "ok": False,
            "status": "cancelled",
            "error": "桌面工具请求已取消。",
        })
        return True

    def cancel_run(self, run_id: str) -> int:
        cancelled = 0
        for request_id, entry in list(self._pending.items()):
            item = entry["item"]
            if item["run_id"] == run_id and self.cancel(request_id, run_id, item["step_id"]):
                cancelled += 1
        return cancelled

    def cancel_all(self) -> int:
        cancelled = 0
        for request_id, entry in list(self._pending.items()):
            item = entry["item"]
            if self.cancel(request_id, item["run_id"], item["step_id"]):
                cancelled += 1
        return cancelled


broker = DesktopToolBroker()
