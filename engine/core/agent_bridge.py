"""Unified bridge hook for future external channels (e.g. QQ) into built-in managed DSH Agent.

Replaces legacy external HTTP/CLI bridges (dsh_bridge / teleagent_bridge / codex_bridge / dsh_cron).
Desktop chat uses the in-app Agent drawer and /app/api/chat auto-dispatch directly; this module
reserves a single clean, default-off entry point so a future QQ channel can delegate tasks to the
exact same managed DSH Agent runtime and project workspaces.
"""
from __future__ import annotations

import os
from typing import Awaitable, Callable

_DEFAULT_TRIGGERS = ("问agent", "叫agent", "帮我做")

AgentDispatcher = Callable[[dict], Awaitable[dict]]
_dispatcher: AgentDispatcher | None = None


def is_enabled() -> bool:
    raw = str(os.getenv("BUILTIN_AGENT_QQ_ENABLED", "false")).strip().lower()
    return raw in {"1", "true", "yes", "on"}


def triggers() -> list[str]:
    raw = str(os.getenv("BUILTIN_AGENT_QQ_TRIGGERS", ",".join(_DEFAULT_TRIGGERS)))
    return [item.strip() for item in raw.split(",") if item.strip()]


def match_prompt(text: str) -> str | None:
    """Return the cleaned task prompt if text starts with a configured trigger prefix."""
    clean = str(text or "").strip()
    if not clean:
        return None
    low = clean.lower()
    for prefix in triggers():
        p = prefix.lower()
        if low.startswith(p):
            rest = clean[len(prefix):].lstrip(" ：:，,\t\n")
            if rest:
                return rest
    return None


def register_dispatcher(fn: AgentDispatcher | None) -> None:
    """Register or clear the host-side dispatcher wired to the built-in managed DSH Agent."""
    global _dispatcher
    _dispatcher = fn


def status() -> dict:
    return {
        "enabled": is_enabled(),
        "dispatcher_ready": callable(_dispatcher),
        "triggers": triggers(),
    }


async def dispatch(channel: str, scope: str, prompt: str, *, session_id: str = "") -> dict:
    """Forward a task from an external channel into the built-in managed Agent."""
    if not is_enabled():
        return {"ok": False, "error": "内置 Agent 外部接入通道当前未开启。"}
    if not callable(_dispatcher):
        return {"ok": False, "error": "工作台内置 Agent 宿主桥接尚未挂载。"}
    clean = str(prompt or "").strip()
    if not clean:
        return {"ok": False, "error": "任务内容不能为空。"}
    return await _dispatcher({
        "channel": str(channel or "qq"),
        "scope": str(scope or ""),
        "prompt": clean,
        "session_id": str(session_id or ""),
    })
