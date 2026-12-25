"""桌面端伴侣生活、冲浪播报与栖隅小镇 HTTP 路由模块（从 desktop_app.py 无损拆出）。

所有路由路径、鉴权边界与响应结构 100% 保持向后兼容；通过 host 引用访问
desktop_app 暴露的鉴权与核心模块，确保单测的 patch.object(desktop_app, ...) 全部继续生效。
"""
from __future__ import annotations

import asyncio
import json
import os
import time
import uuid

from fastapi import Request
from fastapi.responses import JSONResponse, StreamingResponse
from nonebot.log import logger

_HOST = None
_LIFE_BG_TASKS: dict[str, asyncio.Task] = {}


def bind_host(host) -> None:
    global _HOST
    _HOST = host


def _h():
    if _HOST is None:
        from plugins import desktop_app
        return desktop_app
    return _HOST


def _maybe_refresh_life_in_background(persona_id: str, state: dict) -> None:
    """如果当前时段仍是离线兜底模板，后台用快模型静默润色成角色专属实时生活流（零阻塞）。"""
    h = _h()
    if not state.get("needs_refresh") or not h.config.API_KEY:
        return
    if str(os.getenv("WHALE_DISABLE_BG_MEMORY") or "").strip().lower() in {"1", "true", "yes"}:
        return
    pid = str(state.get("persona") or persona_id or "")
    existing = _LIFE_BG_TASKS.get(pid)
    if existing is not None and not existing.done():
        return
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return

    async def _run():
        try:
            from plugins import life_cmd
            await life_cmd.generate_today("时段推进实时润色", persona=pid)
        except Exception as exc:  # noqa: BLE001
            logger.debug("后台润色她的一天失败（忽略）: {}", exc)
        finally:
            _LIFE_BG_TASKS.pop(pid, None)

    _LIFE_BG_TASKS[pid] = loop.create_task(_run())


async def _companion_life(request: Request):
    """返回当前桌面角色的动态「她的一天」状态与渐进式生活流（桌面/桌宠共用）。"""
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    persona_id = str(request.query_params.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    state = h.companion_context.desktop_state(persona_id, scope=scope)
    _maybe_refresh_life_in_background(persona_id, state)
    return JSONResponse({"ok": True, **state})


async def _companion_memory_overview(request: Request):
    """返回「她眼中的你」反思卡片、最近日记、自动记忆/快模型设置与统计。"""
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    persona_id = str(request.query_params.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    return JSONResponse({
        "ok": True,
        "persona_id": pid,
        "reflection": h.companion_reflection.get_reflection(pid, scope),
        "diaries": h.companion_reflection.recent_diaries(scope, pid, limit=7),
        "settings": h.companion_memory.get_settings(),
        "stats": h.companion_memory.stats(scope, pid),
    })


async def _companion_memory_action(request: Request):
    """执行 Phase B 记忆/反思/日记/快模型操作：extract | reflect | write_diary | settings。"""
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 64 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip()
    action = str(body.get("action") or "").strip().lower()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)

    if action == "settings":
        saved = h.companion_memory.save_settings(
            auto_memory=body.get("auto_memory") if "auto_memory" in body else None,
            utility_model_name=body.get("utility_model") if "utility_model" in body else None,
        )
        return JSONResponse({"ok": True, "action": "settings", "settings": saved})
    if action == "extract":
        res = await h.companion_memory.extract_recent(scope, pid, force=True)
        return JSONResponse({
            **res,
            "action": "extract",
            "reflection": h.companion_reflection.get_reflection(pid, scope),
            "stats": h.companion_memory.stats(scope, pid),
        })
    if action == "reflect":
        card = await h.companion_reflection.reflect_persona(pid, scope)
        return JSONResponse({
            "ok": True,
            "action": "reflect",
            "reflection": card,
            "stats": h.companion_memory.stats(scope, pid),
        })
    if action == "consolidate":
        res = await h.companion_memory.consolidate_l1_core(scope, pid, force=True)
        return JSONResponse({
            **res,
            "action": "consolidate",
            "stats": h.companion_memory.stats(scope, pid),
        })
    if action == "write_diary":
        res = await h.companion_reflection.compose_desktop_diary(pid, scope)
        return JSONResponse({
            **res,
            "action": "write_diary",
            "diaries": h.companion_reflection.recent_diaries(scope, pid, limit=7),
        })
    return h._error("不支持的操作类型", 400)


async def _companion_memory_sensory_signal(request: Request):
    """Phase 4 零 Token 感官偏好沉淀（累计游戏时长 / 夜间听歌歌手统计）。"""
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 8 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = h.companion_memory.record_sensory_signal(
        scope,
        pid,
        kind=str(body.get("kind") or "").strip(),
        label=str(body.get("label") or "").strip()[:36],
        minutes=float(body.get("minutes") or 0.0),
    )
    return JSONResponse(res)


async def _companion_proactive_status(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    persona_id = str(request.query_params.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    return JSONResponse(h.companion_proactive.status(pid))


async def _companion_proactive_tick(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 32 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    try:
        h.life_world.maybe_trigger_late_night_care(pid, locked=bool(body.get("locked")))
    except Exception:
        pass
    res = await h.companion_proactive.maybe_speak(
        pid,
        trigger=str(body.get("trigger") or "gentle_lull"),
        focus_active=bool(body.get("focus_active")),
        locked=bool(body.get("locked")),
        context_note=str(body.get("context_note") or "")[:120],
        agent_activity=body.get("agent_activity") if isinstance(body.get("agent_activity"), dict) else None,
        scope=scope,
    )
    if res.get("ok") and res.get("action") == "speak" and res.get("text"):
        deliver_to_chat = body.get("deliver_to_chat", True) is not False
        message_id = uuid.uuid4().hex
        created_at = time.time()
        if deliver_to_chat and h.config.CHATLOG_ENABLED:
            try:
                h.chatlog.append(
                    scope,
                    "assistant",
                    res["text"],
                    meta={
                        "desktop_message_id": message_id,
                        "desktop_proactive_event": res["thought_id"],
                        "desktop_proactive_trigger": res["trigger"],
                    },
                    defer=False,
                )
            except Exception:
                logger.debug("写入桌面主动消息记录失败（忽略）")
        res = {
            **res,
            "message_id": message_id,
            "created_at": created_at,
            "persona_id": persona_id,
            "delivered_to_chat": bool(deliver_to_chat),
        }
    return JSONResponse(res)


async def _companion_proactive_feedback(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 16 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = h.companion_proactive.record_feedback(
        pid,
        thought_id=str(body.get("thought_id") or "")[:40],
        outcome=str(body.get("outcome") or "ignored"),
    )
    return JSONResponse(res)


async def _companion_proactive_settings(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 16 * 1024)
    if err is not None:
        return err
    saved = h.companion_proactive.save_settings(
        enabled=body.get("enabled") if "enabled" in body else None,
        focus_mute=body.get("focus_mute") if "focus_mute" in body else None,
        cooldown_min=body.get("cooldown_min") if "cooldown_min" in body else None,
        quiet_hours=body.get("quiet_hours") if "quiet_hours" in body else None,
        persona_id=str(body.get("persona_id") or "").strip(),
        style=body.get("style") if "style" in body else None,
    )
    return JSONResponse({"ok": True, "settings": saved})


async def _desktop_reminders_tick(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    items = await h.desktop_reminders.poll_due_desktop_async()
    return JSONResponse({"ok": True, "items": items})


async def _surf_feed(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    q = request.query_params
    persona_id = str(q.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = h.surf.get_feed_view(
        persona_id=pid,
        day=str(q.get("day") or "all"),
        topic=str(q.get("topic") or ""),
        source=str(q.get("source") or ""),
        query=str(q.get("query") or ""),
    )
    return JSONResponse(res)


async def _surf_refresh(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 16 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = await h.surf.refresh_feed(scope=scope, persona_id=pid)
    return JSONResponse(res)


async def _surf_item(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    q = request.query_params
    item_id = str(q.get("id") or "").strip()
    if not item_id:
        return h._error("缺少热点条目 id", 400)
    persona_id = str(q.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    fetch_detail = str(q.get("fetch_detail") or "").lower() in ("1", "true", "yes")
    res = await h.surf.get_item_detail(item_id, persona_id=pid, fetch_detail=fetch_detail)
    return JSONResponse(res, status_code=200 if res.get("ok") else 404)


async def _surf_comment(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 16 * 1024)
    if err is not None:
        return err
    item_id = str(body.get("item_id") or "").strip()
    if not item_id:
        return h._error("缺少热点条目 id", 400)
    persona_id = str(body.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = await h.surf.comment_item(
        item_id,
        persona_id=pid,
        scope=scope,
        force=bool(body.get("force")),
        origin="manual",
    )
    return JSONResponse(res, status_code=200 if res.get("ok") else 400)


async def _surf_summarize(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 16 * 1024)
    if err is not None:
        return err
    item_id = str(body.get("item_id") or "").strip()
    if not item_id:
        return h._error("缺少热点条目 id", 400)
    persona_id = str(body.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = await h.surf.summarize_item(
        item_id,
        persona_id=pid,
        scope=scope,
        force=bool(body.get("force")),
    )
    return JSONResponse(res, status_code=200 if res.get("ok") else 400)


async def _surf_reply(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 16 * 1024)
    if err is not None:
        return err
    item_id = str(body.get("item_id") or "").strip()
    if not item_id:
        return h._error("缺少热点条目 id", 400)
    persona_id = str(body.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = await h.surf.reply_thread(
        item_id,
        str(body.get("text") or ""),
        persona_id=pid,
        scope=scope,
    )
    return JSONResponse(res, status_code=200 if res.get("ok") else 400)


async def _surf_settings(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 32 * 1024)
    if err is not None:
        return err
    persona_id = str(body.pop("persona_id", "") or "").strip()
    scope = h._persona_scope(persona_id) if persona_id else h._CHAT_SCOPE
    if scope is None:
        scope = h._CHAT_SCOPE
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id) if persona_id else ""
    res = h.surf.update_settings(body, scope=scope, persona_id=pid)
    return JSONResponse(res)


async def _surf_tick(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 16 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = await h.surf.idle_surf_tick(
        persona_id=pid,
        scope=scope,
        force=bool(body.get("force")),
    )
    if res.get("ok") and res.get("action") == "shared" and res.get("text"):
        message_id = uuid.uuid4().hex
        created_at = time.time()
        if h.config.CHATLOG_ENABLED:
            try:
                h.chatlog.append(
                    scope,
                    "assistant",
                    res["text"],
                    meta={
                        "desktop_message_id": message_id,
                        "desktop_surf_card": json.dumps(res.get("surf_card") or {}, ensure_ascii=False),
                        "desktop_proactive_trigger": "surf_share",
                    },
                    defer=False,
                )
            except Exception:
                logger.debug("写入冲浪分享记录失败（忽略）")
        res = {
            **res,
            "message_id": message_id,
            "created_at": created_at,
            "persona_id": persona_id,
        }
    return JSONResponse(res)


async def _life_world_state(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    persona_id = str(request.query_params.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    return JSONResponse({"ok": True, "state": h.life_world.get_state(pid)})


async def _life_world_world_brain_toggle(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 8 * 1024)
    if err is not None:
        return err
    enabled = bool(body.get("enabled", True)) if isinstance(body, dict) else True
    persona_id = str(body.get("persona_id") or "").strip() if isinstance(body, dict) else ""
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    h.life_world.set_world_brain_enabled(enabled)
    state = h.life_world.get_state(pid)
    return JSONResponse({"ok": True, "world_brain": state.get("world_brain"), "state": state})


async def _life_world_stream(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    persona_id = str(request.query_params.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    queue = h.life_world.subscribe(pid)

    async def event_stream():
        try:
            yield h._sse_frame("state", h.life_world.get_state(pid))
            while True:
                if await request.is_disconnected():
                    break
                try:
                    item = await asyncio.wait_for(queue.get(), timeout=25.0)
                    yield h._sse_frame("state", item)
                except asyncio.TimeoutError:
                    yield b": ping\n\n"
        except asyncio.CancelledError:
            pass
        finally:
            h.life_world.unsubscribe(pid, queue)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


async def _life_world_hook(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 16 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    event_type = str(body.get("event_type") or "").strip()
    if event_type not in {"work_started", "work_finished", "mood_signal_updated"}:
        return h._error("不支持的生命周期事件类型", 400)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    payload = body.get("payload") if isinstance(body.get("payload"), dict) else {}
    res = h.life_world.append_event(
        pid,
        event_type,
        payload,
        artifact_ref=str(body.get("artifact_ref") or ""),
    )
    return JSONResponse({"ok": True, "id": res["id"], "state": res["state"]})


async def _life_world_tick(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 16 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = await h.life_world.run_life_tick(pid, force=bool(body.get("force")))
    return JSONResponse(res)


async def _life_world_action(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 16 * 1024)
    if err is not None:
        return err
    object_id = str(body.get("object_id") or "").strip()
    action_id = str(body.get("action_id") or "").strip()
    if not object_id or not action_id:
        return h._error("缺少物件或动作标识", 400)
    persona_id = str(body.get("persona_id") or "").strip()
    performed_by = "player" if str(body.get("performed_by") or "").strip() == "player" else "companion"
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = await h.life_world.execute_object_action(pid, object_id, action_id, performed_by=performed_by)
    return JSONResponse(res, status_code=200 if res.get("ok") else 400)


async def _life_world_objects_list(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    return JSONResponse({"ok": True, **h.life_world_objects.registry_catalog()})


async def _life_world_plugins_validate(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 64 * 1024)
    if err is not None:
        return err
    ok, errors, normalized = h.life_world_plugins.validate_object_spec(body.get("spec") if "spec" in body else body)
    return JSONResponse({"ok": ok, "errors": errors, "normalized": normalized if ok else {}}, status_code=200 if ok else 400)


async def _life_world_plugins_reload(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    catalog = h.life_world_objects.registry_catalog()
    return JSONResponse({"ok": True, **catalog})


async def _life_world_plugins_create(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 768 * 1024)
    if err is not None:
        return err
    spec = body.get("spec") if isinstance(body, dict) and "spec" in body else body
    sprite_data_url = str(body.get("sprite_data_url") or "") if isinstance(body, dict) else ""
    ok, errors, normalized = h.life_world_plugins.create_declarative_mod(
        spec if isinstance(spec, dict) else {},
        sprite_data_url=sprite_data_url,
    )
    if not ok:
        return JSONResponse({"ok": False, "errors": errors}, status_code=400)
    catalog = h.life_world_objects.registry_catalog()
    return JSONResponse({
        "ok": True,
        "created": normalized,
        "templates": h.life_world_plugins.list_starter_templates(),
        **catalog,
    })


async def _life_world_plugins_preview(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 64 * 1024)
    if err is not None:
        return err
    spec = body.get("spec") if isinstance(body, dict) and "spec" in body else body
    persona_id = str(body.get("persona_id") or "").strip() if isinstance(body, dict) else ""
    state = None
    scope = h._persona_scope(persona_id)
    if scope is not None:
        pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
        state = h.life_world.get_state(pid)
    res = await h.life_world_plugins.preview_declarative_mod(spec, state=state, now_ts=time.time())
    return JSONResponse(res, status_code=200 if res.get("ok") else 400)


async def _life_world_plugins_templates(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    return JSONResponse({"ok": True, "templates": h.life_world_plugins.list_starter_templates()})


async def _life_world_plugins_install_template(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 8 * 1024)
    if err is not None:
        return err
    tpl_id = str(body.get("template_id") or "").strip() if isinstance(body, dict) else ""
    ok, errors, normalized = h.life_world_plugins.install_starter_template(tpl_id)
    if not ok:
        return JSONResponse({"ok": False, "errors": errors}, status_code=400)
    catalog = h.life_world_objects.registry_catalog()
    return JSONResponse({
        "ok": True,
        "created": normalized,
        "templates": h.life_world_plugins.list_starter_templates(),
        **catalog,
    })


async def _life_world_plugins_toggle(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 8 * 1024)
    if err is not None:
        return err
    mod_id = str(body.get("mod_id") or "").strip() if isinstance(body, dict) else ""
    enabled = bool(body.get("enabled", True)) if isinstance(body, dict) else True
    ok, err_msg, normalized = h.life_world_plugins.toggle_declarative_mod(mod_id, enabled)
    if not ok:
        return JSONResponse({"ok": False, "error": err_msg}, status_code=400)
    catalog = h.life_world_objects.registry_catalog()
    return JSONResponse({
        "ok": True,
        "updated": normalized,
        "templates": h.life_world_plugins.list_starter_templates(),
        **catalog,
    })


async def _life_world_plugins_delete(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 8 * 1024)
    if err is not None:
        return err
    mod_id = str(body.get("mod_id") or "").strip() if isinstance(body, dict) else ""
    ok, err_msg = h.life_world_plugins.delete_declarative_mod(mod_id)
    if not ok:
        return JSONResponse({"ok": False, "error": err_msg}, status_code=400)
    persona_id = str(body.get("persona_id") or "").strip() if isinstance(body, dict) else ""
    state_out = None
    scope = h._persona_scope(persona_id)
    if scope is not None:
        pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
        rm_res = h.life_world.apply_sandbox_op(pid, "remove_mod", {"mod_id": mod_id})
        if rm_res.get("ok") and rm_res.get("state"):
            state_out = rm_res["state"]
    catalog = h.life_world_objects.registry_catalog()
    return JSONResponse({
        "ok": True,
        "deleted": mod_id,
        "state": state_out,
        "templates": h.life_world_plugins.list_starter_templates(),
        **catalog,
    })


async def _life_world_neighbors_list(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    from core import life_world_theater

    persona_id = str(request.query_params.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    state = None
    if scope is not None:
        pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
        state = h.life_world.get_state(pid)
    return JSONResponse({"ok": True, "neighbors": life_world_theater.get_neighbor_profiles(state)})


async def _life_world_neighbors_persona_save(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    from core import life_world_theater

    body, err = await h._read_json_body(request, 8 * 1024)
    if err is not None:
        return err
    nid = str(body.get("neighbor_id") or "").strip() if isinstance(body, dict) else ""
    note = str(body.get("custom_note") or "") if isinstance(body, dict) else ""
    ok, err_msg, profile = life_world_theater.save_neighbor_profile(nid, custom_note=note)
    if not ok:
        return JSONResponse({"ok": False, "error": err_msg}, status_code=400)
    return JSONResponse({"ok": True, "profile": profile, "neighbors": life_world_theater.get_neighbor_profiles()})


async def _life_world_neighbor_interact(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 12 * 1024)
    if err is not None:
        return err
    data = body if isinstance(body, dict) else {}
    persona_id = str(data.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    raw_hist = data.get("history")
    safe_hist = raw_hist[-6:] if isinstance(raw_hist, list) else None
    res = await h.life_world.interact_with_neighbor(
        pid,
        neighbor_id=str(data.get("neighbor_id") or "").strip(),
        kind=str(data.get("kind") or "signature").strip(),
        action_id=str(data.get("action_id") or "").strip(),
        text=str(data.get("text") or ""),
        inv_id=str(data.get("inv_id") or "").strip(),
        location=str(data.get("location") or "").strip(),
        history=safe_hist,
    )
    return JSONResponse(res, status_code=200 if res.get("ok") else 400)


async def _life_world_neighbor_memory_delete(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 8 * 1024)
    if err is not None:
        return err
    data = body if isinstance(body, dict) else {}
    persona_id = str(data.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = h.life_world.delete_neighbor_bond_memory(
        pid,
        neighbor_id=str(data.get("neighbor_id") or "").strip(),
        memory_id=str(data.get("memory_id") or "").strip(),
        text=str(data.get("text") or ""),
    )
    return JSONResponse(res, status_code=200 if res.get("ok") else 400)


async def _life_world_neighbor_bonds(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    persona_id = str(request.query_params.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id) if scope is not None else ""
    return JSONResponse({"ok": True, "bonds": h.life_world.list_neighbor_bonds_view(pid)})


async def _life_world_vinyl_catalog(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    persona_id = str(request.query_params.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id) if scope is not None else ""
    return JSONResponse(h.life_world.get_vinyl_shop_view(pid))


async def _life_world_vinyl_buy(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 8 * 1024)
    if err is not None:
        return err
    data = body if isinstance(body, dict) else {}
    persona_id = str(data.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = h.life_world.buy_vinyl_record(pid, str(data.get("vinyl_id") or "").strip())
    return JSONResponse(res, status_code=200 if res.get("ok") else 400)


async def _life_world_vinyl_recommend(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 8 * 1024)
    if err is not None:
        return err
    data = body if isinstance(body, dict) else {}
    persona_id = str(data.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id) if scope is not None else ""
    res = await h.life_world.recommend_vinyl_track(pid, mood=str(data.get("mood") or ""))
    return JSONResponse(res, status_code=200 if res.get("ok") else 400)


async def _life_world_vinyl_jam(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 8 * 1024)
    if err is not None:
        return err
    data = body if isinstance(body, dict) else {}
    persona_id = str(data.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = h.life_world.jam_vinyl_stage(pid, str(data.get("instrument") or "guitar").strip())
    return JSONResponse(res, status_code=200 if res.get("ok") else 400)


async def _life_world_desk_prop_consume(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 8 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip() if isinstance(body, dict) else ""
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = h.life_world.consume_player_desk_item(pid, str(body.get("prop_id") or "").strip())
    return JSONResponse(res, status_code=200 if res.get("ok") else 400)


async def _life_world_focus_start(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 8 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip() if isinstance(body, dict) else ""
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = h.life_world.start_focus_session(
        pid,
        title=str(body.get("title") or "专注时光"),
        duration_min=int(body.get("duration_min") or 25),
    )
    return JSONResponse(res, status_code=200 if res.get("ok") else 400)


async def _life_world_focus_complete(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 8 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip() if isinstance(body, dict) else ""
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = h.life_world.complete_focus_session(pid)
    return JSONResponse(res, status_code=200 if res.get("ok") else 400)


async def _life_world_focus_cancel(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 8 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip() if isinstance(body, dict) else ""
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = h.life_world.cancel_focus_session(pid)
    return JSONResponse(res)


async def _life_world_bottles_throw(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 8 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip() if isinstance(body, dict) else ""
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = h.life_world.throw_drift_bottle(
        pid,
        str(body.get("text") or ""),
        delay_hours=float(body.get("delay_hours") or 0.0),
    )
    return JSONResponse(res, status_code=200 if res.get("ok") else 400)


async def _life_world_bottles_pick(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 8 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip() if isinstance(body, dict) else ""
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = h.life_world.pick_drift_bottle(pid)
    return JSONResponse(res)


async def _life_world_polaroids_save(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 3 * 1024 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip() if isinstance(body, dict) else ""
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = h.life_world.save_polaroid_snapshot(
        pid,
        str(body.get("data_url") or ""),
        caption=str(body.get("caption") or ""),
        scene=str(body.get("scene") or "home"),
        location=str(body.get("location") or ""),
    )
    return JSONResponse(res, status_code=200 if res.get("ok") else 400)


async def _life_world_polaroids_get(request: Request, photo_id: str):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    data_url = h.life_world.read_polaroid_data_url(photo_id)
    if not data_url:
        return h._error("未找到该拍立得照片", 404)
    return JSONResponse({"ok": True, "photo_id": photo_id, "data_url": data_url})


async def _life_world_invite(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 8 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip() if isinstance(body, dict) else ""
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = h.life_world.invite_companion_to(
        pid,
        str(body.get("scene") or "town"),
        str(body.get("location") or "town:cafe"),
        label=str(body.get("label") or ""),
    )
    return JSONResponse(res, status_code=200 if res.get("ok") else 400)


async def _life_world_sandbox_op(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 64 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip() if isinstance(body, dict) else ""
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    op = str(body.get("op") or "").strip() if isinstance(body, dict) else ""
    payload = body.get("payload") if isinstance(body, dict) and isinstance(body.get("payload"), dict) else {}
    res = h.life_world.apply_sandbox_op(pid, op, payload)
    return JSONResponse(res, status_code=200 if res.get("ok") else 400)


async def _life_world_shop_list(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    return JSONResponse({"ok": True, "items": h.life_world.get_shop_catalog()})


async def _life_world_shop_buy(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 16 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = h.life_world.buy_shop_item(
        pid,
        str(body.get("item_id") or "").strip(),
        custom_title=str(body.get("custom_title") or ""),
    )
    return JSONResponse(res, status_code=200 if res.get("ok") else 400)


async def _life_world_shop_gift(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 16 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = h.life_world.gift_inventory_item(
        pid,
        str(body.get("inv_id") or "").strip(),
        note=str(body.get("note") or ""),
    )
    return JSONResponse(res, status_code=200 if res.get("ok") else 400)


async def _life_world_weather_location_get(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    return JSONResponse({
        "ok": True,
        "location": h.life_world_objects.get_weather_location(),
        "presets": list(h.life_world_objects.WEATHER_PRESETS),
    })


async def _life_world_weather_location_set(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 16 * 1024)
    if err is not None:
        return err
    saved = h.life_world_objects.save_weather_location(body if isinstance(body, dict) else {})
    persona_id = str(body.get("persona_id") or "").strip() if isinstance(body, dict) else ""
    state_out = None
    if not isinstance(body, dict) or body.get("refresh", True):
        scope = h._persona_scope(persona_id)
        if scope is not None:
            pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
            snap = await h.life_world_objects.WindowWeatherObject().perceive({"actor_id": pid})
            if snap.get("ok") and isinstance(snap.get("weather"), dict):
                ev_res = h.life_world.append_event(pid, "world_snapshot", {"weather": snap["weather"]}, broadcast=True)
                state_out = ev_res.get("state")
    return JSONResponse({"ok": True, "location": saved, **({"state": state_out} if state_out else {})})


async def _life_world_weather_search(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    q = str(request.query_params.get("q") or "").strip()
    rows = await h.life_world_objects.search_weather_cities(q)
    return JSONResponse({"ok": True, "results": rows})


async def _life_world_weather_autodetect(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 8 * 1024)
    if err is not None:
        return err
    sys_tz = str(body.get("system_tz") or "").strip() if isinstance(body, dict) else ""
    res = await h.life_world_objects.auto_detect_weather_location(system_tz=sys_tz)
    return JSONResponse(res, status_code=200 if res.get("ok") else 502)


async def _life_world_shelf_add(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 16 * 1024)
    if err is not None:
        return err
    title = str(body.get("title") or "").strip()
    if not title:
        return h._error("缺少收藏品名称", 400)
    persona_id = str(body.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = h.life_world.add_shelf_item(
        pid,
        title,
        note=str(body.get("note") or ""),
        tags=body.get("tags") if isinstance(body.get("tags"), list) else [],
        source=str(body.get("source") or "manual"),
        artifact_ref=str(body.get("artifact_ref") or ""),
    )
    return JSONResponse({"ok": True, "id": res["id"], "state": res["state"]})


async def _life_world_consolidate(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 16 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip()
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = await h.life_world.run_daily_consolidation(pid, day=str(body.get("day") or ""))
    return JSONResponse(res)


async def _life_world_theater_trigger(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 16 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip() if isinstance(body, dict) else ""
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    participants = body.get("participants") if isinstance(body, dict) and isinstance(body.get("participants"), list) else None
    res = await h.life_world.trigger_theater(
        pid,
        trigger_kind=str(body.get("trigger_kind") or "auto") if isinstance(body, dict) else "auto",
        location=str(body.get("location") or "") if isinstance(body, dict) else "",
        participants=[str(x) for x in participants] if participants else None,
        topic_title=str(body.get("topic_title") or "") if isinstance(body, dict) else "",
        topic_detail=str(body.get("topic_detail") or "") if isinstance(body, dict) else "",
        mode=str(body.get("mode") or "standard") if isinstance(body, dict) else "standard",
        context_hook=str(body.get("context_hook") or "") if isinstance(body, dict) else "",
        force=bool(body.get("force", True)) if isinstance(body, dict) else True,
    )
    return JSONResponse(res)


async def _life_world_theater_interject_reply(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 24 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip() if isinstance(body, dict) else ""
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    played = body.get("played_beats") if isinstance(body, dict) and isinstance(body.get("played_beats"), list) else None
    participants = body.get("participants") if isinstance(body, dict) and isinstance(body.get("participants"), list) else None
    res = await h.life_world.interject_theater_continue(
        pid,
        scene_id=str(body.get("scene_id") or "") if isinstance(body, dict) else "",
        user_line=str(body.get("user_line") or "") if isinstance(body, dict) else "",
        played_beats=played,
        location=str(body.get("location") or "") if isinstance(body, dict) else "",
        participants=[str(x) for x in participants] if participants else None,
    )
    return JSONResponse(res)


async def _life_world_theater_interject(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 24 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip() if isinstance(body, dict) else ""
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    played = body.get("played_beats") if isinstance(body, dict) and isinstance(body.get("played_beats"), list) else None
    res = h.life_world.interject_theater(
        pid,
        scene_id=str(body.get("scene_id") or "") if isinstance(body, dict) else "",
        played_beats=played,
        note=str(body.get("note") or "") if isinstance(body, dict) else "",
    )
    return JSONResponse(res)


async def _life_world_theater_dismiss(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 8 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip() if isinstance(body, dict) else ""
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = h.life_world.dismiss_theater(
        pid,
        scene_id=str(body.get("scene_id") or "") if isinstance(body, dict) else "",
    )
    return JSONResponse(res)


async def _life_world_teashop_mix(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 8 * 1024)
    if err is not None:
        return err
    persona_id = str(body.get("persona_id") or "").strip() if isinstance(body, dict) else ""
    scope = h._persona_scope(persona_id)
    if scope is None:
        return h._error("所选人设不存在，请刷新角色列表", 404)
    pid = h.companion_context.resolve_persona_id(scope, persona_id=persona_id)
    res = h.life_world.mix_teashop_drink(
        pid,
        base_id=str(body.get("base_id") or "osmanthus_oolong") if isinstance(body, dict) else "osmanthus_oolong",
        topping_id=str(body.get("topping_id") or "boba") if isinstance(body, dict) else "boba",
        taster_id=str(body.get("taster_id") or "qwen") if isinstance(body, dict) else "qwen",
    )
    return JSONResponse(res)


async def _life_world_mcp_list(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    return JSONResponse({
        "ok": True,
        "servers": h.life_world_mcp.list_servers(),
        "bindings": h.life_world_mcp.list_landmark_bindings(),
        "cache_stats": h.life_world_mcp.get_cache_stats(),
    })


async def _life_world_mcp_save(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 64 * 1024)
    if err is not None:
        return err
    rows = body.get("servers") if isinstance(body.get("servers"), list) else []
    saved = h.life_world_mcp.save_servers(rows)
    return JSONResponse({
        "ok": True,
        "servers": saved,
        "bindings": h.life_world_mcp.list_landmark_bindings(),
    })


async def _life_world_mcp_binding_save(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 16 * 1024)
    if err is not None:
        return err
    bid = str(body.get("building_id") or "").strip() if isinstance(body, dict) else ""
    ok, err_msg, updated = h.life_world_mcp.save_landmark_binding(bid, body if isinstance(body, dict) else {})
    if not ok:
        return JSONResponse({"ok": False, "error": err_msg}, status_code=400)
    return JSONResponse({
        "ok": True,
        "binding": updated,
        "bindings": h.life_world_mcp.list_landmark_bindings(),
        "cache_stats": h.life_world_mcp.get_cache_stats(),
    })


async def _life_world_mcp_binding_test(request: Request):
    h = _h()
    if not h._authorized(request):
        return h._error("应用会话无效，请重新打开应用", 401)
    body, err = await h._read_json_body(request, 8 * 1024)
    if err is not None:
        return err
    bid = str(body.get("building_id") or "").strip() if isinstance(body, dict) else ""
    force_refresh = bool(body.get("force_refresh", True)) if isinstance(body, dict) else True
    res = await h.life_world_mcp.fetch_landmark_source(bid, force_refresh=force_refresh)
    return JSONResponse({
        "ok": bool(res.get("ok")),
        "result": res,
        "bindings": h.life_world_mcp.list_landmark_bindings(),
        "cache_stats": h.life_world_mcp.get_cache_stats(),
    })


def register_routes(app, host) -> None:
    bind_host(host)
    app.add_api_route("/app/api/companion/life", _companion_life, methods=["GET"])
    app.add_api_route("/app/api/companion/memory/overview", _companion_memory_overview, methods=["GET"])
    app.add_api_route("/app/api/companion/memory/action", _companion_memory_action, methods=["POST"])
    app.add_api_route("/app/api/companion/memory/sensory-signal", _companion_memory_sensory_signal, methods=["POST"])
    app.add_api_route("/app/api/companion/proactive/status", _companion_proactive_status, methods=["GET"])
    app.add_api_route("/app/api/companion/proactive/tick", _companion_proactive_tick, methods=["POST"])
    app.add_api_route("/app/api/companion/proactive/feedback", _companion_proactive_feedback, methods=["POST"])
    app.add_api_route("/app/api/companion/proactive/settings", _companion_proactive_settings, methods=["POST"])
    app.add_api_route("/app/api/reminders/tick", _desktop_reminders_tick, methods=["POST"])
    app.add_api_route("/app/api/surf/feed", _surf_feed, methods=["GET"])
    app.add_api_route("/app/api/surf/refresh", _surf_refresh, methods=["POST"])
    app.add_api_route("/app/api/surf/item", _surf_item, methods=["GET"])
    app.add_api_route("/app/api/surf/comment", _surf_comment, methods=["POST"])
    app.add_api_route("/app/api/surf/summarize", _surf_summarize, methods=["POST"])
    app.add_api_route("/app/api/surf/reply", _surf_reply, methods=["POST"])
    app.add_api_route("/app/api/surf/settings", _surf_settings, methods=["POST"])
    app.add_api_route("/app/api/surf/tick", _surf_tick, methods=["POST"])
    app.add_api_route("/app/api/life-world/state", _life_world_state, methods=["GET"])
    app.add_api_route("/app/api/life-world/world-brain", _life_world_world_brain_toggle, methods=["POST"])
    app.add_api_route("/app/api/life-world/stream", _life_world_stream, methods=["GET"])
    app.add_api_route("/app/api/life-world/hook", _life_world_hook, methods=["POST"])
    app.add_api_route("/app/api/life-world/tick", _life_world_tick, methods=["POST"])
    app.add_api_route("/app/api/life-world/action", _life_world_action, methods=["POST"])
    app.add_api_route("/app/api/life-world/objects", _life_world_objects_list, methods=["GET"])
    app.add_api_route("/app/api/life-world/plugins/validate", _life_world_plugins_validate, methods=["POST"])
    app.add_api_route("/app/api/life-world/plugins/preview", _life_world_plugins_preview, methods=["POST"])
    app.add_api_route("/app/api/life-world/plugins/reload", _life_world_plugins_reload, methods=["POST"])
    app.add_api_route("/app/api/life-world/plugins/create", _life_world_plugins_create, methods=["POST"])
    app.add_api_route("/app/api/life-world/plugins/templates", _life_world_plugins_templates, methods=["GET"])
    app.add_api_route("/app/api/life-world/plugins/install-template", _life_world_plugins_install_template, methods=["POST"])
    app.add_api_route("/app/api/life-world/plugins/toggle", _life_world_plugins_toggle, methods=["POST"])
    app.add_api_route("/app/api/life-world/plugins/delete", _life_world_plugins_delete, methods=["POST"])
    app.add_api_route("/app/api/life-world/neighbors", _life_world_neighbors_list, methods=["GET"])
    app.add_api_route("/app/api/life-world/neighbors/persona", _life_world_neighbors_persona_save, methods=["POST"])
    app.add_api_route("/app/api/life-world/neighbor-interact", _life_world_neighbor_interact, methods=["POST"])
    app.add_api_route("/app/api/life-world/neighbor-memory/delete", _life_world_neighbor_memory_delete, methods=["POST"])
    app.add_api_route("/app/api/life-world/neighbor-bonds", _life_world_neighbor_bonds, methods=["GET"])
    app.add_api_route("/app/api/life-world/vinyl/catalog", _life_world_vinyl_catalog, methods=["GET"])
    app.add_api_route("/app/api/life-world/vinyl/buy", _life_world_vinyl_buy, methods=["POST"])
    app.add_api_route("/app/api/life-world/vinyl/recommend", _life_world_vinyl_recommend, methods=["POST"])
    app.add_api_route("/app/api/life-world/vinyl/jam", _life_world_vinyl_jam, methods=["POST"])
    app.add_api_route("/app/api/life-world/desk-prop/consume", _life_world_desk_prop_consume, methods=["POST"])
    app.add_api_route("/app/api/life-world/focus/start", _life_world_focus_start, methods=["POST"])
    app.add_api_route("/app/api/life-world/focus/complete", _life_world_focus_complete, methods=["POST"])
    app.add_api_route("/app/api/life-world/focus/cancel", _life_world_focus_cancel, methods=["POST"])
    app.add_api_route("/app/api/life-world/bottles/throw", _life_world_bottles_throw, methods=["POST"])
    app.add_api_route("/app/api/life-world/bottles/pick", _life_world_bottles_pick, methods=["POST"])
    app.add_api_route("/app/api/life-world/polaroids/save", _life_world_polaroids_save, methods=["POST"])
    app.add_api_route("/app/api/life-world/polaroids/{photo_id}", _life_world_polaroids_get, methods=["GET"])
    app.add_api_route("/app/api/life-world/invite", _life_world_invite, methods=["POST"])
    app.add_api_route("/app/api/life-world/sandbox/op", _life_world_sandbox_op, methods=["POST"])
    app.add_api_route("/app/api/life-world/theater/trigger", _life_world_theater_trigger, methods=["POST"])
    app.add_api_route("/app/api/life-world/theater/interject", _life_world_theater_interject, methods=["POST"])
    app.add_api_route("/app/api/life-world/theater/interject-reply", _life_world_theater_interject_reply, methods=["POST"])
    app.add_api_route("/app/api/life-world/theater/dismiss", _life_world_theater_dismiss, methods=["POST"])
    app.add_api_route("/app/api/life-world/teashop/mix", _life_world_teashop_mix, methods=["POST"])
    app.add_api_route("/app/api/life-world/shop", _life_world_shop_list, methods=["GET"])
    app.add_api_route("/app/api/life-world/shop/buy", _life_world_shop_buy, methods=["POST"])
    app.add_api_route("/app/api/life-world/shop/gift", _life_world_shop_gift, methods=["POST"])
    app.add_api_route("/app/api/life-world/weather/location", _life_world_weather_location_get, methods=["GET"])
    app.add_api_route("/app/api/life-world/weather/location", _life_world_weather_location_set, methods=["POST"])
    app.add_api_route("/app/api/life-world/weather/search", _life_world_weather_search, methods=["GET"])
    app.add_api_route("/app/api/life-world/weather/autodetect", _life_world_weather_autodetect, methods=["POST"])
    app.add_api_route("/app/api/life-world/shelf/add", _life_world_shelf_add, methods=["POST"])
    app.add_api_route("/app/api/life-world/consolidate", _life_world_consolidate, methods=["POST"])
    app.add_api_route("/app/api/life-world/mcp", _life_world_mcp_list, methods=["GET"])
    app.add_api_route("/app/api/life-world/mcp", _life_world_mcp_save, methods=["POST"])
    app.add_api_route("/app/api/life-world/mcp/binding", _life_world_mcp_binding_save, methods=["POST"])
    app.add_api_route("/app/api/life-world/mcp/test", _life_world_mcp_binding_test, methods=["POST"])
