"""桌面与 QQ 共用的轻量化陪伴上下文底座（统一按 persona_id 索引）。

设计目标：
1. 告别“桌面和 QQ 各写一套、每个角色还要手工绑定”的割裂感：
   「她的一天」、情绪稳态机、昨日日记衔接、以及聊天/Agent 真实协作事件，
   统一按规范化的 ``persona_id`` 读写。
2. 零热路径阻塞：聊天与 Agent 事件只做轻量状态推进与响应式重排，
   不额外阻塞主对话请求。
3. 兼容旧测试与未来 QQ 接入：默认保持严格隔离，可选通过 runtime 开关
   ``single_owner_sync`` 开启单主人跨端无感同步。
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Any

from nonebot.log import logger

from . import diary, life, personas, runtime

_DESKTOP_PERSONA_PREFIX = "desktop:local-user:persona:"


def resolve_persona_id(scope: str = "", *, persona_id: Any = "", text: str = "") -> str:
    """从显式 persona_id 或会话 scope 中解析规范人设 ID（桌面/QQ 通用）。"""
    raw_pid = str(persona_id or "").strip()
    if raw_pid:
        return life._resolve(raw_pid)
    raw_scope = str(scope or "").strip()
    if raw_scope.startswith(_DESKTOP_PERSONA_PREFIX):
        suffix = raw_scope[len(_DESKTOP_PERSONA_PREFIX):].strip()
        if suffix:
            return life._resolve(suffix)
    return life.persona_for_scope(raw_scope, text)


def single_owner_sync_enabled() -> bool:
    """是否开启单主人跨端同步（未来接回 QQ 时一键共享同一套陪伴状态）。"""
    try:
        return bool(runtime.get("single_owner_sync"))
    except Exception:  # noqa: BLE001
        return False


def yesterday_diary_hint(persona_id: str = "", *, scope: str = "",
                         today: date | None = None) -> str:
    """读取昨天的一句日记摘要，用来把昨天自然衔接到今天的「她的一天」。"""
    pid = life._resolve(persona_id)
    label = life.persona_label(pid) if pid else ""
    target_day = ((today or date.today()) - timedelta(days=1)).isoformat()
    try:
        rows = diary._load()
    except Exception as exc:  # noqa: BLE001
        logger.debug("读取昨日日记失败（忽略）: {}", exc)
        return ""
    matched = None
    for item in reversed(rows or []):
        if not isinstance(item, dict) or item.get("date") != target_day:
            continue
        item_scope = str(item.get("scope") or "")
        item_persona = str(item.get("persona") or "")
        if scope and item_scope == scope:
            matched = item
            break
        if pid and (item_persona in {pid, label} or item_scope == _DESKTOP_PERSONA_PREFIX + pid):
            matched = item
            break
    if not matched:
        return ""
    snippet = " ".join(str(matched.get("text") or "").split())[:90]
    return snippet


def build_prompt_block(persona_id: str = "", *, mode: str = "hybrid",
                       ask: str = "", scope: str = "",
                       compact: bool = True,
                       dt: datetime | None = None) -> str:
    """为桌面/QQ 聊天组装预算受控的「她的一天 + 情绪基调 + 昨日衔接」上下文块。"""
    pid = resolve_persona_id(scope, persona_id=persona_id, text=ask)
    explicitly_asked = life.relevant(ask)
    normalized_mode = str(mode or "hybrid").strip().lower()
    # 纯工作模式下，除非用户明确问起她的日常，否则不额外塞日常块，避免抢占工作上下文。
    if normalized_mode == "work" and not explicitly_asked:
        return ""

    now_dt = dt or datetime.now()
    row = life.get(persona=pid)
    if not row.get("schedule") and not row.get("now") and not row.get("events"):
        life.seed_default_schedule(pid, dt=now_dt)

    if explicitly_asked or not compact:
        block = life.context(persona=pid, dt=now_dt)
        limit = 460
    else:
        block = life.compact_context(limit=240, persona=pid, dt=now_dt)
        limit = 260

    if not block:
        return ""

    if explicitly_asked:
        prev = yesterday_diary_hint(pid, scope=scope, today=now_dt.date())
        if prev and len(block) + len(prev) + 20 <= limit:
            block = block + "\n昨天日记片段：" + prev
    return block[:limit]


def desktop_state(persona_id: str = "", *, scope: str = "",
                  dt: datetime | None = None, auto_seed: bool = True) -> dict:
    """桌面聊天状态条、Live2D 桌宠悬浮气泡、控制台共用的轻快照。"""
    pid = resolve_persona_id(scope, persona_id=persona_id)
    badge = life.status_badge(pid, dt=dt, auto_seed=auto_seed)
    prev_diary = yesterday_diary_hint(pid, scope=scope, today=(dt or datetime.now()).date())
    persona_obj = personas.get(pid) if pid else None
    badge["persona_name"] = str((persona_obj or {}).get("name") or badge.get("persona_name") or "鲸鱼娘")
    badge["yesterday_diary"] = prev_diary
    badge["single_owner_sync"] = single_owner_sync_enabled()
    return badge


def on_chat_turn(persona_id: str = "", *, scope: str = "",
                 user_text: str = "", emotion: str = "",
                 channel: str = "desktop", dt: datetime | None = None) -> dict | None:
    """聊天完成后的轻量状态同步（不调模型、不抛异常阻塞主链）。"""
    try:
        pid = resolve_persona_id(scope, persona_id=persona_id, text=user_text)
        return life.record_chat_turn(
            pid,
            user_text=user_text,
            assistant_emotion=emotion,
            channel=channel,
            dt=dt,
        )
    except Exception as exc:  # noqa: BLE001
        logger.debug("陪伴状态聊天推进失败（非致命）: {}", exc)
        return None


def on_agent_task(persona_id: str = "", *, scope: str = "",
                  title: str = "", status: str = "completed",
                  summary: str = "", cwd: str = "",
                  step_count: int | None = None,
                  dt: datetime | None = None) -> dict | None:
    """内置 Agent 完成任务后的响应式日程重排（让「她的一天」记住你们刚一起做过的事）。"""
    try:
        pid = resolve_persona_id(scope, persona_id=persona_id)
        return life.record_agent_milestone(
            pid,
            title=title,
            status=status,
            summary=summary,
            cwd=cwd,
            step_count=step_count,
            dt=dt,
        )
    except Exception as exc:  # noqa: BLE001
        logger.debug("陪伴状态 Agent 里程碑写入失败（非致命）: {}", exc)
        return None
