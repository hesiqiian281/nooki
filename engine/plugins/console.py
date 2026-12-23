"""网页控制台：在浏览器里设置机器人所有功能。

挂在机器人自己的 FastAPI 上（和 OneBot 同一个端口，端口见 .env 的 PORT），打开：
    http://127.0.0.1:<PORT>/console

因为跑在机器人进程里，所以能直接拿到实时状态（登录号、昵称、会话数、图库、记忆），
也能直接调用 OneBot 接口（改昵称/签名/头像、发测试消息）。

**这个文件不再手写字段表**：功能自己在 plugins/xxx.py 里声明 settings=[Setting(...)]，
控制台就自动多出对应输入框和状态面板（见 core.feature.panels）。
加功能只需要写功能自己的文件，不用回来改这里。

只剩「基础」这一组是手写的 —— 那是机器人本身的设置，不属于任何功能。
"""
import asyncio
import base64
import json
import secrets
import math
import os
import subprocess
import time
from pathlib import Path

from fastapi import HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from nonebot import get_bots, get_driver
from nonebot.log import logger

from core import (
    access, adminauth, backup, behavior, chat_commands, chatlog, config, connectivity, costs, countdown, culture,
    envfile, feature, feed, files, health, life, llm, media_usage, memes, memory, names, napcat, notes, personas, prompt,
    proactive_signal, relation, reminders, reply_metrics, runtime, sticker_vision, tasks, trace, trash, tts, usage,
    weather,
)

# 通过控制台透传的接口只允许读取类操作。发送、删除、修改、重启等动作
# 必须走各自的显式接口，避免一个参数就能调用整套 OneBot 管理 API。
_CONSOLE_READONLY_APIS = frozenset({
    "get_login_info", "get_msg", "get_forward_msg", "get_file", "get_image",
    "get_record", "get_group_list", "get_group_info", "get_group_member_info",
    "get_group_member_list", "get_friend_list", "get_stranger_info", "get_status",
    "get_version_info", "get_online_clients", "get_group_msg_history",
    "get_group_at_all_remain", "get_group_system_msg", "get_group_honor_info",
    "get_group_notice",
    "fetch_ptt_text",
})

PAGE = config.PROJECT_ROOT / "webadmin" / "index.html"
LOG_FILE = Path(os.getenv("BOT_LOG_DIR") or config.PROJECT_ROOT / "logs") / "bot.log"
driver = get_driver()
_MAX_CONSOLE_BODY = 64 * 1024 * 1024
_MAX_RESTORE_BYTES = 48 * 1024 * 1024
_MAX_MEME_BYTES = 8 * 1024 * 1024


async def _json_body(req: Request, limit: int = _MAX_CONSOLE_BODY) -> dict:
    """Read a bounded JSON body; Request.json() alone has no size guard."""
    try:
        declared = int(req.headers.get("content-length") or 0)
    except (TypeError, ValueError):
        declared = 0
    if declared > limit:
        raise HTTPException(status_code=413, detail="请求体过大")
    raw = await req.body()
    if len(raw) > limit:
        raise HTTPException(status_code=413, detail="请求体过大")
    try:
        value = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        raise HTTPException(status_code=400, detail="请求不是有效 JSON") from e
    if not isinstance(value, dict):
        raise HTTPException(status_code=400, detail="请求格式必须是 JSON 对象")
    return value


def _tail_lines(path: Path, count: int, max_bytes: int = 2 * 1024 * 1024) -> tuple[list[str], int]:
    """Read only the tail of a log instead of loading the whole file."""
    with path.open("rb") as fh:
        fh.seek(0, 2)
        total_bytes = fh.tell()
        start = max(0, total_bytes - max_bytes)
        fh.seek(start)
        data = fh.read()
    text = data.decode("utf-8", errors="replace")
    lines = text.splitlines()
    if start:
        lines = lines[1:]
    return lines[-count:], text.count("\n") + (1 if text and not text.endswith("\n") else 0)

# 机器人自身的设置（不属于任何功能），只有这一组是手写的
# LLM_* 四件套对应 core/config.py 的多厂商解析：预设来自 PROVIDERS，
# 页面上显示的是「当前生效值」（见 _state），保存写回 .env 后 config.reload() 立即生效。
CORE_FIELDS = [
    ("LLM_PROVIDER", "select", "厂商（OpenAI 兼容）"),
    ("LLM_API_KEY", "password", "API Key"),
    ("LLM_MODEL", "text", "文字模型"),
    ("LLM_VISION_MODEL", "text", "视觉模型（看图；留空=不支持看图）"),
    ("LLM_BASE_URL", "text", "API 地址（自定义厂商必填，其余按厂商预设）"),
    ("DEEPSEEK_SYSTEM_PROMPT", "text", "人设（最短的那句总纲，在「人设」页编辑）"),
    ("QQ_PLAIN_FORMAT", "bool", "发到 QQ 前把 Markdown 转纯文本"),
    ("BOT_ADMINS", "text", "管理员 QQ 号（逗号分隔）"),
    ("FILE_MAX_BYTES", "number", "转发给 DSH 的单个附件上限（字节）"),
    ("DAILY_TOKEN_BUDGET", "number",
     "每日模型 Token 上限（0=不限；超限后网页摘要和主动功能会暂停）"),
    ("CONSOLE_REFRESH_SECONDS", "number",
     "网页后台同步间隔（秒；只更新状态/速览，不重建正在编辑的页面；0=关闭）。建议：15=实时监控，30=日常使用，60=低占用；范围 0 ~ 300"),
    ("CONNECTIVITY_CACHE_SECONDS", "number",
     "DSH/Agent/Codex 状态缓存（秒；建议 20~60，越大越省资源；范围 5~300）"),
    ("CONNECTIVITY_TIMEOUT_SECONDS", "number",
     "DSH/Agent/Codex 单次探活超时（秒；建议 3~8，范围 1~30）"),
    ("STARTUP_SELF_CHECK_ENABLED", "bool", "启动自检（目录、功能注册、外部通道）"),
    ("STARTUP_SELF_CHECK_NOTIFY", "bool", "启动自检发现问题时私聊管理员"),
]

# 控制台里的 key 不再只有一个“当前值”。每个厂商单独保存，切换回来时
# 可以恢复上次填过的 key；custom 仍使用通用的 LLM_API_KEY。
_LLM_KEY_ENVS = {
    pk: str(pv.get("key_env") or "")
    for pk, pv in config.PROVIDERS.items()
    if str(pv.get("key_env") or "")
}
# 自定义厂商没有 config.PROVIDERS[*].key_env，单独留一个保存槽，
# 这样从 custom 切走后，通用 LLM_API_KEY 被清空也不会丢 key。
_LLM_KEY_ENVS["custom"] = "CUSTOM_LLM_API_KEY"
_DRAW_KEY_ENVS = {
    "siliconflow": "SILICONFLOW_API_KEY",
    "zhipu": "ZHIPU_API_KEY",
    "openai": "OPENAI_API_KEY",
}


def _key_map(raw) -> dict:
    """清理持久化的厂商 key 映射；只在本地控制台响应中使用。"""
    if not isinstance(raw, dict):
        return {}
    return {
        str(k).strip().lower(): str(v or "").strip()
        for k, v in raw.items()
        if str(k).strip() and str(v or "").strip()
    }


def _mask_secret(value) -> str:
    """只给前端返回可识别的掩码，永远不回传完整凭证。"""
    text = str(value or "").strip()
    return "********" + text[-4:] if text else ""


def _is_masked_secret(value) -> bool:
    text = str(value or "").strip()
    return len(text) >= 8 and text.startswith("********")


def _masked_map(values: dict) -> dict:
    return {str(k): _mask_secret(v) for k, v in (values or {}).items() if str(v or "").strip()}


def _llm_saved_keys() -> dict:
    """读取每个文字模型厂商各自的 key，不把 key 写入日志。"""
    env = envfile.values()
    out = {
        provider: str(env.get(env_name, "") or "").strip()
        for provider, env_name in _LLM_KEY_ENVS.items()
        if str(env.get(env_name, "") or "").strip()
    }
    # 当前生效值可能来自 LLM_API_KEY，补回对应厂商，兼容旧配置并支持迁移。
    if str(config.API_KEY or "").strip():
        out[config.PROVIDER] = str(config.API_KEY).strip()
    return out


def _draw_saved_keys() -> dict:
    """读取画图服务商的运行时 key，并兼容旧版单 key 配置。"""
    out = _key_map(runtime.get("draw_keys", {}))
    current = str(runtime.get_setting("draw_provider", "siliconflow")
                  or "siliconflow").strip().lower()
    legacy = str(runtime.get("draw_key", "") or "").strip()
    if legacy and current not in out:
        out[current] = legacy
    env = envfile.values()
    for provider, env_name in _DRAW_KEY_ENVS.items():
        if provider not in out and str(env.get(env_name, "") or "").strip():
            out[provider] = str(env[env_name]).strip()
    return out


def _migrate_draw_runtime_keys() -> None:
    """把旧版 runtime.json 里的画图 key 迁移到被 .gitignore 的 .env。"""
    saved = _key_map(runtime.get("draw_keys", {}))
    current = str(runtime.get_setting("draw_provider", "siliconflow")
                  or "siliconflow").strip().lower()
    legacy = str(runtime.get("draw_key", "") or "").strip()
    if legacy and current in _DRAW_KEY_ENVS and current not in saved:
        saved[current] = legacy
    if not saved:
        return
    updates = {
        env_name: saved[provider]
        for provider, env_name in _DRAW_KEY_ENVS.items()
        if saved.get(provider)
    }
    if not updates:
        return
    envfile.write(updates)
    after = envfile.values()
    if not all(str(after.get(k) or "").strip() == str(v).strip()
               for k, v in updates.items()):
        logger.warning("画图 key 迁移到 .env 失败，保留 runtime.json 原值")
        return
    runtime.reset("draw_keys")
    runtime.reset("draw_key")
    logger.info("已将旧版画图 key 从 runtime.json 迁移到 .env")


_migrate_draw_runtime_keys()


def _bot():
    bots = get_bots()
    return next(iter(bots.values())) if bots else None


def _runtime_keys() -> dict:
    """{env 键: runtime 键}，控制台据此决定保存到 .env 还是 data/runtime.json。"""
    out = {}
    for f in feature.all_features():
        for s in f.settings:
            if s.runtime_key:
                out[s.env_name(f.name)] = s.runtime_key
    return out


_RANGE_RE = None


def _hint_range(hint: str):
    """从设置说明里抠出范围（"0 ~ 1"、"-100 ~ +100"、"0~100"）→ (lo, hi) 或 None。"""
    global _RANGE_RE
    if _RANGE_RE is None:
        import re

        _RANGE_RE = re.compile(r"(-?\d+(?:\.\d+)?)\s*[~～]\s*\+?(\d+(?:\.\d+)?)")
    m = _RANGE_RE.search(str(hint or ""))
    if not m:
        return None
    lo, hi = float(m.group(1)), float(m.group(2))
    return (lo, hi) if hi > lo else None


def _clamp_hint(value, hint: str):
    """按说明里的范围夹住数字。

    前端给了 min/max，但**直接调 API 拦不住** —— 话痨度填 5 或 -3 也能存进去，
    然后在群里表现为"疯狂刷屏"或"彻底闭嘴"，排查起来莫名其妙。这里兜一道。
    """
    rng = _hint_range(hint)
    if not rng or not isinstance(value, (int, float)):
        return value
    lo, hi = rng
    clamped = min(hi, max(lo, value))
    if clamped != value:
        logger.info("设置值 {} 超出范围 {}~{}，已夹到 {}", value, lo, hi, clamped)
    return clamped


def _runtime_types() -> dict:
    """{env 键: 设置类型} —— 保存时**必须按类型转换**。

    ⚠️ 这里踩过一个很重的坑：原来无论什么设置，一行
    `str(v).lower() in ("1","true","yes","on")` 全部转成布尔，
    结果**所有数字/文本类的实时设置，从控制台一保存就变成 False**：
    分数线变 0（群里每条消息都过线、疯狂刷屏）、话痨度变 0（彻底闭嘴）、
    时段规则直接丢掉。控制台是用户唯一的调参入口，这个 bug 等于调参全废。
    """
    out = {}
    for f in feature.all_features():
        for s in f.settings:
            if s.runtime_key:
                out[s.env_name(f.name)] = s.type
    return out


def _runtime_hints() -> dict:
    """{env 键: 说明} —— 说明里写着范围，保存时用来夹住数值。"""
    out = {}
    for f in feature.all_features():
        for s in f.settings:
            if s.runtime_key:
                out[s.env_name(f.name)] = s.hint or ""
    return out


def _feature_secret_envs() -> set[str]:
    """声明为 password 的功能设置；前端回传掩码时不要把掩码写回配置。"""
    return {
        s.env_name(f.name)
        for f in feature.all_features()
        for s in f.settings
        if s.type == "password"
    }


def _coerce_runtime(v, typ: str):
    """按类型转换控制台传来的值（前端统一传字符串）。"""
    if typ == "bool":
        return str(v).strip().lower() in ("1", "true", "yes", "on", "开", "是")
    if typ == "number":
        try:
            f = float(str(v).strip())
            return int(f) if f.is_integer() else f
        except (TypeError, ValueError):
            return 0
    return str(v)


def _state() -> dict:
    env = envfile.values()
    panels = feature.panels()
    llm_saved_keys = _llm_saved_keys()
    draw_saved_keys = _draw_saved_keys()
    st = {}
    try:
        sess, msgs, with_sum = chatlog.overview()
        st["chatlog"] = {"sessions": sess, "messages": msgs, "summaries": with_sum}
    except Exception:  # noqa: BLE001
        st["chatlog"] = {}
    try:
        st["memory"] = memory.count()
    except Exception:  # noqa: BLE001
        st["memory"] = 0
    try:
        st["behavior"] = behavior.snapshot()
    except Exception:  # noqa: BLE001
        st["behavior"] = {"recent": [], "last": None}
    try:
        st["tasks"] = tasks.snapshot()
        st["trace"] = trace.snapshot()
    except Exception:  # noqa: BLE001
        st["tasks"] = {"active": [], "recent": []}
        st["trace"] = []
    try:
        index = memes.load()
        st["memes"] = {"tags": len(index), "total": memes.total()}
    except Exception:  # noqa: BLE001
        st["memes"] = {}
    b = _bot()
    st["online"] = bool(b)
    st["self_id"] = str(getattr(b, "self_id", "")) if b else ""
    st["nickname"] = names._cache.get("self:" + st["self_id"], (0, ""))[1] if b else ""

    # LLM 四件套显示「当前生效值」而不是 .env 原文：没填 LLM_* 时生效的是
    # 厂商预设（或旧 DEEPSEEK_* 变量），页面照实显示，用户才知道现在用的什么
    llm_effective = {
        "LLM_PROVIDER": config.PROVIDER,
        "LLM_API_KEY": _mask_secret(config.API_KEY),
        "LLM_MODEL": config.MODEL,
        "LLM_VISION_MODEL": config.VISION_MODEL,
        "LLM_BASE_URL": config.BASE_URL,
    }
    core_values = {k: env.get(k, "") for k, _, _ in CORE_FIELDS}
    # 配置文件里可以不写这一项，但页面仍要显示当前实际生效的默认值。
    core_values["CONSOLE_REFRESH_SECONDS"] = str(config.CONSOLE_REFRESH_SECONDS)
    core_values["CONNECTIVITY_CACHE_SECONDS"] = str(config.CONNECTIVITY_CACHE_SECONDS)
    core_values["CONNECTIVITY_TIMEOUT_SECONDS"] = str(config.CONNECTIVITY_TIMEOUT_SECONDS)
    try:
        reply_stats = reply_metrics.snapshot()
    except Exception as exc:  # noqa: BLE001
        logger.warning("回复表达统计读取失败: {}", exc)
        reply_stats = {}
    return {
        "ok": True,
        "core": {
            "fields": [
                {"key": k, "type": t, "hint": h,
                 **({"options": [{"value": pk, "label": pv["name"]}
                                 for pk, pv in config.PROVIDERS.items()]}
                    if t == "select" else {})}
                for k, t, h in CORE_FIELDS
            ],
            "values": {**core_values, **llm_effective},
            "keys": _masked_map(llm_saved_keys),
            "providers": [
                {"key": pk, "name": pv["name"], "url": pv["url"], "model": pv["model"],
                 "vision": pv["vision"]}
                for pk, pv in config.PROVIDERS.items()
            ],
        },
        "draw_keys": _masked_map(draw_saved_keys),
        "panels": panels,
        "personas": [
            {"id": i["id"], "name": i["name"], "text": i.get("text") or "",
             "keywords": personas.keywords_of(i),
             # card 是可选的结构化人设卡；rendered 是**实际拼进提示词的正文**
             #（有卡时它是按卡渲染的，没卡就等于 text）—— 前端拿它做预览
             "card": personas.card_of(i), "rendered": personas.render(i),
             "updated": i.get("updated") or i.get("created") or 0}
            for i in sorted(personas.items(), key=lambda x: x.get("updated") or 0, reverse=True)
        ],
        "persona_current": (personas.current() or {}).get("id", ""),
        "persona_names": [i["name"] for i in personas.items()],
        "persona_active": personas.current_name(),
        "status": st,
        "reply_metrics": reply_stats,
        "proactive_signal": proactive_signal.snapshot(enabled=_proactive_signal_enabled()),
        "persona": prompt.persona(),
        "system_prompt": env.get("DEEPSEEK_SYSTEM_PROMPT", ""),
    }


def _proactive_signal_enabled() -> bool:
    try:
        proactive = feature.get("proactive")
        return bool(proactive and proactive.setting("RECEPTION_SIGNAL"))
    except Exception:  # noqa: BLE001
        return False


def _reply_metrics_snapshot() -> dict:
    try:
        return reply_metrics.snapshot()
    except Exception as exc:  # noqa: BLE001
        logger.warning("回复表达统计读取失败: {}", exc)
        return {}


async def api_state():
    try:
        # _state() 会读取多份 JSON、统计缓存并渲染功能面板；不能阻塞
        # asyncio 事件循环，否则控制台刷新会卡住 QQ 收消息和其它 API。
        st = await asyncio.to_thread(_state)
        b = _bot()

        # 这三件事互相独立，**并发**做。串行的话光 DSH 探活(1.5s) + 取音色(2s)
        # 就让接口慢到 8 秒、页面白屏（踩过）
        async def _voice_list():
            try:
                return await asyncio.wait_for(tts.voices(), timeout=3.0)
            except Exception:  # noqa: BLE001
                return []

        async def _nick():
            if b is None:
                return ""
            try:
                info = await b.call_api("get_login_info")
                return str((info or {}).get("nickname") or "")
            except Exception:  # noqa: BLE001
                return ""

        async def _napcat():
            try:
                # NapCat 不在线时不能拖住整个控制台状态页；单次探活最多等 1.2 秒。
                return await asyncio.wait_for(napcat.status(), timeout=1.2)
            except asyncio.TimeoutError:
                return {"up": False, "is_login": False, "error": "NapCat 探活超时"}
            except Exception as e:  # noqa: BLE001
                return {"up": False, "is_login": False, "error": str(e)[:160]}

        connections, st["voices"], nick, napcat_state = await asyncio.gather(
            connectivity.snapshot(), _voice_list(), _nick(), _napcat())
        st["status"]["connections"] = connections
        # 保留旧字段，旧版页面/脚本仍可以直接读取 status.dsh；新页面使用
        # connections 里的 state/detail/latency_ms 显示更完整的状态。
        for _name in ("dsh", "agent", "codex"):
            st["status"][_name] = (connections.get(_name) or {}).get("label", "未检测")
        st["status"]["napcat"] = napcat_state
        if nick:
            st["status"]["nickname"] = nick
        try:
            st["status"]["memes"]["detail"] = [
                {"tag": t, "count": len(v), "samples": [str(p) for p in v[:6]]}
                for t, v in sorted(memes.load().items())
            ]
        except Exception:  # noqa: BLE001
            pass
        st["facts"] = [
            {"id": f["id"], "text": f["text"], "scope": f["scope"],
             "kind": f.get("kind", "fact"), "sources": f.get("sources") or [],
             "persona": f.get("persona") or "",
             "layer": memory.layer_label(f),
             "important": bool(f.get("important")),
             "source": f.get("source"), "tags": f.get("tags") or [],
             "memory_type": f.get("memory_type") or f.get("kind", "fact"),
             "confidence": round(float(f.get("confidence", 0.72)), 3),
             "evidence": f.get("evidence") or "",
             "review_status": f.get("review_status") or "",
             "strength": round(float(f.get("strength", 0.65)), 3),
             "effective_strength": round(memory.effective_strength(f), 3),
             "expires_at": f.get("expires_at"),
             "created": f.get("created") or 0, "updated": f.get("updated") or f.get("created") or 0,
             "hits": f.get("hits") or 0}
            for f in sorted(memory.facts(), key=lambda x: x.get("created") or 0, reverse=True)
        ]
        st["login_url"] = login_url()
        # 记忆页的下拉要带上**已知但没有记忆的**会话 —— 不然用户会问
        # "为什么记忆里没有这个群"（它就是一条都还没记）。带上之后能直接
        # 选中它、手动「+ 记下」一条。
        _mscopes = list(st["facts"])
        try:
            from core import known as _known

            _have = {f.get("scope") for f in _mscopes}
            for _r in _known.items():
                _sc = str(_r.get("scope") or "")
                if _sc and _sc not in _have:
                    _mscopes.append({"scope": _sc, "empty": True})
        except Exception as e:  # noqa: BLE001
            logger.debug("补全记忆页会话列表失败: {}", e)
        st["fact_scopes"] = await _scope_labels(_mscopes)
        # 已知会话（记忆里出现过的 + 配置白名单 + 绑过人设的），「人设绑定」表要用。
        # 绑过人设的一定要列出来，否则绑了就再也看不到、解不掉了（踩过）。
        keys = {s for s in memory.stats() if s != "global"}
        keys |= set(personas.bindings())
        keys |= {"private:" + a for a in config.BOT_ADMINS}
        keys |= {"private:" + u for u in config.PROACTIVE_USERS}
        keys |= {"group:" + g for g in config.PROACTIVE_GROUPS}
        # 「自我识别」登记的会话也并进来 —— 新加的群不用等有记忆/白名单才出现
        try:
            from core import known

            keys |= {r["scope"] for r in known.items() if r.get("scope")}
        except Exception as e:  # noqa: BLE001
            logger.debug("读会话登记表失败: {}", e)
        st["chat_scopes"] = await _scope_labels([{"scope": k} for k in sorted(keys)])
        for row in st["chat_scopes"]:
            row.update(personas.binding_of(row["key"]))
            row.pop("scope", None)
            # ⚠️ 前端要靠 kind 区分"群/私聊"，少了它「按群看人」会一个群都列不出来
            # （踩过：页面上显示"还没有群"）。group:群号:QQ 是**按人分的记忆槽**，
            # 不是会话，标成 member 让前端滤掉，免得看着像多出来一个群。
            parts = str(row.get("key") or "").split(":")
            row["kind"] = ("member" if len(parts) > 2 else
                           ("group" if parts[0] == "group" else "private"))
        st["relation_off"] = relation.off_list()
        st["access"] = access.stats()
        st["trash"] = trash.stats()
        st["access_ids"] = {"groups": access.groups(), "users": access.users()}
        # 健康页不只显示“已经跑过”的功能：把注册表里的功能补齐为 0，
        # 否则一个从未触发的功能看起来像没注册，排查静默失效很容易漏掉。
        health_rows = health.snapshot()
        panels = st.get("panels") or []
        titles = {str(p.get("feature")): str(p.get("title") or p.get("feature"))
                  for p in panels}
        seen = set()
        for row in health_rows:
            key = str(row.get("feature") or "")
            row["title"] = titles.get(key, key)
            seen.add(key)
        for panel in panels:
            key = str(panel.get("feature") or "")
            if not key or key in seen:
                continue
            health_rows.append({
                "feature": key, "title": str(panel.get("title") or key),
                "ok_today": 0, "err_today": 0, "ok_total": 0, "err_total": 0,
                "last_err": "", "recent": [],
            })
        health_rows.sort(key=lambda row: str(row.get("title") or row.get("feature") or ""))
        st["health"] = health_rows
        st["health_summary"] = {
            "features": len(health_rows),
            "active": sum(1 for row in health_rows
                           if (row.get("ok_total", 0) or row.get("err_total", 0))),
            "errors_today": sum(int(row.get("err_today", 0) or 0) for row in health_rows),
        }
        usage_today = usage.today()
        media_today = media_usage.today()
        usage_month = usage.month_to_date()
        media_month = media_usage.month_to_date()
        st["usage"] = {"today": usage_today, "recent": usage.recent(7),
                       "budget": usage.budget(), "media": media_today,
                       "costs": costs.snapshot(usage_today, media_today),
                       "month_costs": costs.snapshot(usage_month, media_month)}
        allf = st["facts"]
        st["memory_stats"] = {
            "fact": len([f for f in allf if f.get("kind", "fact") == "fact"]),
            "diary": len([f for f in allf if f.get("kind") == "diary"]),
            "pending": sum(len(memory.pending_consolidation(s, int(config.MEMORY_CONSOLIDATE_KEEP),
                                                            2, persona=p))
                           for s, p in {(str(f.get("scope") or ""),
                                         str(f.get("persona") or "")) for f in allf}
                           if s and s != "global"),
        }
        st["memory_review_queue"] = [
            {"id": f.get("id"), "text": f.get("text"), "scope": f.get("scope"),
             "persona": f.get("persona") or "", "confidence": f.get("confidence", 0.6),
             "evidence": f.get("evidence") or "reported",
             "updated": f.get("updated") or f.get("created") or 0}
            for f in memory.review_queue(limit=100)
        ]
        # 记忆分层的三个桶：「全局」（哪儿都用）/「共享」（本会话内跨人设）/「人格」（角色私有）
        st["layer_stats"] = {
            "global": len([f for f in allf if f.get("scope") == "global"]),
            "persona": len([f for f in allf if f.get("persona")]),
            "shared": len([f for f in allf
                           if f.get("scope") != "global" and not f.get("persona")]),
        }
        # 倒计时 / 关系 / 速记收藏（三页自定义卡片用）
        st["countdown"] = [
            {"id": i.get("id"), "scope": i.get("scope"), "name": i.get("name"),
             "date": i.get("date"), "kind": i.get("kind"),
             "left": countdown.days_left(i), "desc": countdown.describe(i)}
            for i in countdown.items()
        ]
        st["reminders"] = [
            {"id": i.get("id"), "scope": i.get("scope"), "text": i.get("text"),
             "kind": i.get("kind"), "time": i.get("time"), "days": i.get("days"),
             "at": i.get("at"), "enabled": bool(i.get("enabled", True)),
             "expired": bool(i.get("expired")), "lastFired": i.get("lastFired", 0),
             "created": i.get("created", 0), "desc": reminders.describe(i)}
            for i in reminders.management_items()
        ]
        if reminders.shared_enabled():
            from core import desktop_relation
            st['shared_settings']=[{'persona_id':card['id'],'name':card.get('name',''),
                'settings':desktop_relation.shared_settings(desktop_relation.capture('desktop:local-user:persona:'+card['id']))}
                for card in personas.items() if card.get('id')]
            # One original manager also handles old SQL tasks in place.
            st['reminders']=reminders.management_items()
        st["relation"] = [
            {**v,
             # 「好感 × 信任」组成的相处方式 —— 和 level 并列显示（页面上看得出来
             # 「高好感低信任」这类组合，不然平均值把两种相反的状态抹成一档）
             "quadrant": relation.quadrant_label(
                 relation.quadrant(v["affection"], v["trust"])),
             "history": relation.history(v["conv"], v["persona"], v["user"], 6)}
            for v in sorted((row for row in relation.stats().values()
                             if not str(row.get("conv") or "").startswith("desktop:")),
                            key=lambda x: (x["conv"] or "", -(x["affection"] or 0)))
        ]
        # 「关系养成」页「手动设值 / 新建一条」拿它当默认（省得前端写死 25 这种数）
        st["relation_init"] = relation.init_values()
        st["relation_modes"] = relation.modes()
        st["relation_group_moods"] = relation.group_moods()
        from core import desktop_relation
        desktop_bonds = []
        bond_targets = [("desktop:local-user", "默认会话")] + [
            (f"desktop:local-user:persona:{card['id']}", str(card.get("name") or card["id"]))
            for card in personas.items()
            if isinstance(card, dict) and card.get("id")
        ]
        for b_scope, b_label in bond_targets:
            try:
                snap = desktop_relation.snapshot(desktop_relation.capture(b_scope), "hybrid")
                desktop_bonds.append({
                    "scope": b_scope,
                    "label": b_label,
                    "persona_id": snap.get("persona_id") or "",
                    "persona_name": snap.get("persona_name") or b_label,
                    "enabled": bool(snap.get("enabled")),
                    "tracking_enabled": bool(snap.get("tracking_enabled")),
                    "has_record": bool(snap.get("has_record")),
                    "level": snap.get("level") or "初始关系",
                    "stage_label": snap.get("stage_label") or "",
                    "affection": snap.get("affection", 0),
                    "trust": snap.get("trust", 0),
                    "mood": snap.get("mood", 0),
                    "arousal": snap.get("arousal", 25),
                    "bond_profile": snap.get("bond_profile") or {},
                })
            except Exception:  # noqa: BLE001
                continue
        st["desktop_bonds"] = desktop_bonds
        st["notes"] = [
            {"id": i.get("id"), "scope": i.get("scope"), "kind": i.get("kind"),
             "text": (i.get("text") or "")[:300], "name": i.get("name"),
             "note": i.get("note"), "image": bool(i.get("image")),
             "size": i.get("size") or 0, "created": i.get("created") or 0,
             "path": i.get("path") or ""}
            for i in notes.items()
        ]
        return JSONResponse(st)
    except Exception as e:  # noqa: BLE001
        logger.exception("控制台 state 失败")
        return JSONResponse({"ok": False, "error": str(e)}, status_code=500)


async def api_state_summary():
    """轻量轮询状态，不构建功能面板、完整记忆事实、音色列表或提示词。"""
    try:
        b = _bot()

        def _counts():
            try:
                sess, msgs, summaries = chatlog.overview()
                chat = {"sessions": sess, "messages": msgs, "summaries": summaries}
            except Exception:  # noqa: BLE001
                chat = {}
            try:
                mem_count = memory.count()
            except Exception:  # noqa: BLE001
                mem_count = 0
            try:
                index = memes.load()
                meme_count = {"tags": len(index), "total": memes.total()}
            except Exception:  # noqa: BLE001
                meme_count = {}
            return chat, mem_count, meme_count

        async def _nick():
            if b is None:
                return ""
            try:
                info = await b.call_api("get_login_info")
                return str((info or {}).get("nickname") or "")
            except Exception:  # noqa: BLE001
                return ""

        async def _napcat():
            try:
                return await asyncio.wait_for(napcat.status(), timeout=1.2)
            except asyncio.TimeoutError:
                return {"up": False, "is_login": False, "error": "NapCat 探活超时"}
            except Exception as e:  # noqa: BLE001
                return {"up": False, "is_login": False, "error": str(e)[:160]}

        (chat, mem_count, meme_count), connections, nick, napcat_state = await asyncio.gather(
            asyncio.to_thread(_counts), connectivity.snapshot(), _nick(), _napcat())
        bot_id = str(getattr(b, "self_id", "")) if b else ""
        status = {
            "online": bool(b), "self_id": bot_id,
            "nickname": nick or (names._cache.get("self:" + bot_id, (0, ""))[1] if b else ""),
            "connections": connections, "napcat": napcat_state,
            "memory": mem_count, "memes": meme_count, "chatlog": chat,
        }
        for name in ("dsh", "agent", "codex"):
            status[name] = (connections.get(name) or {}).get("label", "未检测")
        usage_today = usage.today()
        media_today = await asyncio.to_thread(media_usage.today)
        return JSONResponse({"ok": True, "status": status,
                             "usage": {"today": usage_today, "recent": usage.recent(7),
                                       "budget": usage.budget(),
                                       "media": media_today,
                                       "costs": costs.snapshot(usage_today, media_today)},
                             "reply_metrics": await asyncio.to_thread(_reply_metrics_snapshot),
                             "proactive_signal": proactive_signal.snapshot(
                                 enabled=_proactive_signal_enabled())})
    except Exception as e:  # noqa: BLE001
        logger.exception("控制台轻量状态失败")
        return JSONResponse({"ok": False, "error": str(e)}, status_code=500)


async def api_cost_rates(req: Request):
    """Read or save editable rates for an approximate daily cost panel."""
    if req.method == "POST":
        body = await _json_body(req, limit=256 * 1024)
        try:
            saved = await asyncio.to_thread(costs.save_rates, body.get("rates"))
        except ValueError as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
        except OSError as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)
    else:
        saved = await asyncio.to_thread(costs.rates)
    try:
        usage_today, media_today, usage_month, media_month = await asyncio.gather(
            asyncio.to_thread(usage.today), asyncio.to_thread(media_usage.today),
            asyncio.to_thread(usage.month_to_date), asyncio.to_thread(media_usage.month_to_date))
        estimate, month_estimate = await asyncio.gather(
            asyncio.to_thread(costs.snapshot, usage_today, media_today),
            asyncio.to_thread(costs.snapshot, usage_month, media_month))
        return JSONResponse({"ok": True, "rates": saved, "costs": estimate,
                             "month_costs": month_estimate})
    except Exception as exc:  # noqa: BLE001
        logger.exception("费用估算读取失败")
        return JSONResponse({"ok": False, "error": str(exc)[:160]}, status_code=500)


async def api_config(req: Request):
    """保存设置。声明了 runtime_key 的写进 runtime（立刻生效、重启不丢），其余写 .env。"""
    body = await _json_body(req)
    values = {k: v for k, v in (body.get("values") or {}).items() if k}
    if "CONSOLE_REFRESH_SECONDS" in values:
        # 前端有 min/max，但接口也要独立校验，避免直接调用 API 写入 NaN、
        # 空字符串或超大值；合法的越界数按配置层的边界收敛到 0~300。
        try:
            seconds = float(str(values["CONSOLE_REFRESH_SECONDS"]).strip())
            if not math.isfinite(seconds):
                raise ValueError
        except (TypeError, ValueError):
            return JSONResponse({"ok": False,
                                 "error": "网页自动刷新间隔必须是 0 到 300 的数字"},
                                status_code=400)
        seconds = min(300.0, max(0.0, seconds))
        values["CONSOLE_REFRESH_SECONDS"] = (
            str(int(seconds)) if seconds.is_integer() else str(seconds))
    for _key, _low, _high, _label in (
        ("CONNECTIVITY_CACHE_SECONDS", 5.0, 300.0, "通道状态缓存"),
        ("CONNECTIVITY_TIMEOUT_SECONDS", 1.0, 30.0, "通道探活超时"),
    ):
        if _key not in values:
            continue
        try:
            _value = float(str(values[_key]).strip())
            if not math.isfinite(_value):
                raise ValueError
        except (TypeError, ValueError):
            return JSONResponse({"ok": False,
                                 "error": f"{_label}必须是 {_low:g} 到 {_high:g} 的数字"},
                                status_code=400)
        _value = min(_high, max(_low, _value))
        values[_key] = str(int(_value) if _value.is_integer() else _value)
    # ---- 文字模型 key：每个厂商各存一份 ----
    has_llm_values = "LLM_PROVIDER" in values or "LLM_API_KEY" in values
    if has_llm_values:
        old_llm = str(config.PROVIDER or "deepseek").strip().lower()
        next_llm = str(values.get("LLM_PROVIDER") or old_llm).strip().lower()
        if next_llm not in config.PROVIDERS:
            next_llm = old_llm
        saved = _llm_saved_keys()
        incoming_raw = str(values.get("LLM_API_KEY") or "").strip()
        incoming_masked = _is_masked_secret(incoming_raw)
        incoming = "" if incoming_masked else incoming_raw
        if old_llm == "custom" and str(config.API_KEY or "").strip():
            values["CUSTOM_LLM_API_KEY"] = str(config.API_KEY).strip()
        # 切换时，旧页面可能还带着旧厂商的 key；空值也表示“恢复新厂商上次保存的 key”。
        if next_llm != old_llm and (incoming_masked or not incoming):
            incoming = saved.get(next_llm, "")
        elif next_llm == old_llm and incoming_masked:
            incoming = str(config.API_KEY or "").strip()
        if next_llm != "custom":
            key_env = str(config.PROVIDERS.get(next_llm, {}).get("key_env") or "")
            if key_env:
                values[key_env] = incoming
            # 清掉通用槽，避免它覆盖新厂商的专用槽。
            values["LLM_API_KEY"] = ""
        else:
            values["LLM_API_KEY"] = incoming
            values["CUSTOM_LLM_API_KEY"] = incoming

    # ---- 画图 key：按服务商保存在 runtime.draw_keys ----
    draw_key_map = None
    has_draw_values = "DRAW_PROVIDER" in values or "DRAW_SILICONFLOW_API_KEY" in values
    if has_draw_values:
        old_draw_provider = str(runtime.get_setting("draw_provider", "siliconflow")
                                or "siliconflow").strip().lower()
        if old_draw_provider not in _DRAW_KEY_ENVS:
            old_draw_provider = "siliconflow"
        next_draw = str(values.get("DRAW_PROVIDER") or old_draw_provider).strip().lower()
        if next_draw not in _DRAW_KEY_ENVS:
            next_draw = old_draw_provider
        draw_key_map = _draw_saved_keys()
        old_draw_key = str(runtime.get("draw_key", "") or "").strip() or draw_key_map.get(old_draw_provider, "")
        incoming_raw = str(values.get("DRAW_SILICONFLOW_API_KEY") or "").strip()
        incoming_masked = _is_masked_secret(incoming_raw)
        incoming = "" if incoming_masked else incoming_raw
        if next_draw != old_draw_provider and (incoming_masked or not incoming):
            incoming = draw_key_map.get(next_draw, "")
        elif next_draw == old_draw_provider and incoming_masked:
            incoming = old_draw_key
        values["DRAW_PROVIDER"] = next_draw
        values["DRAW_SILICONFLOW_API_KEY"] = incoming
        if old_draw_key:
            draw_key_map[old_draw_provider] = old_draw_key
        if incoming:
            draw_key_map[next_draw] = incoming
        else:
            # 同一厂商手动清空时才会走这里；切换到没保存过的厂商则保持空槽。
            draw_key_map.pop(next_draw, None)
    rt_keys = _runtime_keys()
    rt_types = _runtime_types()
    rt_hints = _runtime_hints()
    feature_secret_envs = _feature_secret_envs()
    to_env, to_rt = {}, {}
    for k, v in values.items():
        # 画图 key 由下面的 provider map 统一写进 .env；不能再落回
        # runtime.draw_key / runtime.draw_keys。
        if has_draw_values and k == "DRAW_SILICONFLOW_API_KEY":
            continue
        # password 字段在 state 接口中是掩码；保存其它设置时，不能把
        # ********xxxx 当成真正的 API key 写回 .env/runtime.json。
        if k in feature_secret_envs and _is_masked_secret(v):
            continue
        if k in rt_keys:
            to_rt[rt_keys[k]] = _clamp_hint(_coerce_runtime(v, rt_types.get(k, "text")),
                                            rt_hints.get(k, ""))
        else:
            to_env[k] = v
    if draw_key_map is not None:
        to_env.update({
            env_name: draw_key_map.get(provider, "")
            for provider, env_name in _DRAW_KEY_ENVS.items()
        })
    # 空字符串表示恢复默认值，不要写成 KEY=：不同配置读取器对空值的
    # 语义不一致（字符串/布尔尤其容易被静默置空或关闭）。
    env_updates = {k: v for k, v in to_env.items()
                   if str(v or "").strip()}
    env_removals = [k for k, v in to_env.items()
                    if not str(v or "").strip()]
    changed = []
    try:
        changed = envfile.write(env_updates, strict=True) if env_updates else []
        changed += envfile.remove(env_removals, strict=True)
    except OSError as e:
        # .env 可能已经写入其中一部分；重载已落盘内容并明确返回失败，
        # 不能把“没有变更”和“写入失败”合并成一次成功保存。
        config.reload()
        logger.exception("控制台配置写入 .env 失败")
        return JSONResponse({"ok": False, "error": "配置文件写入失败，请检查项目目录权限",
                             "detail": str(e)[:200], "saved": changed}, status_code=500)
    runtime_failures = []
    for k, v in to_rt.items():
        # 空的运行时 key 表示清除覆盖层，回到当前厂商自己的环境变量，
        # 不把上一个厂商的 key 留在 data/runtime.json。
        if k == "draw_key" and not str(v or "").strip():
            if not runtime.reset(k):
                runtime_failures.append(k)
            continue
        if not runtime.put(k, v):
            runtime_failures.append(k)
    if draw_key_map is not None:
        # 兼容旧版本残留的 runtime key；写入 .env 成功后再删除，避免
        # 中途写盘失败时把唯一凭证弄丢。
        after = envfile.values()
        expected = {
            env_name: draw_key_map.get(provider, "")
            for provider, env_name in _DRAW_KEY_ENVS.items()
        }
        if all(str(after.get(k) or "").strip() == str(v or "").strip()
               for k, v in expected.items()):
            for key in ("draw_keys", "draw_key"):
                if not runtime.reset(key):
                    runtime_failures.append(key)
        else:
            logger.warning("画图 key 写入 .env 未完成，暂不清除旧 runtime key")
    config.reload()
    # 探活缓存参数改变后，下一次后台同步应立即按新参数生效。
    connectivity.invalidate()
    changed_runtime = list(to_rt)
    if draw_key_map is not None:
        changed_runtime.extend(k for k in _DRAW_KEY_ENVS.values() if k in changed)
    if runtime_failures:
        logger.error("控制台配置部分保存失败: runtime={}", runtime_failures)
        return JSONResponse({"ok": False,
                             "error": "部分运行时设置没有写入磁盘，请重试",
                             "failed_runtime": runtime_failures,
                             "saved": changed}, status_code=500)
    logger.info("控制台改了配置: env={} runtime={}", changed, changed_runtime)
    return JSONResponse({"ok": True, "changed": changed + changed_runtime})


async def api_culture_items(req: Request):
    """控制台读取/编辑一个会话已经学到的黑话和表达。"""
    if req.method == "GET":
        scope = str(req.query_params.get("scope") or "").strip()
        scopes = culture.all_scopes()
        if not scope and scopes:
            scope = scopes[0]
        return JSONResponse({"ok": True, "scopes": scopes,
                             "scope": scope, "items": culture.items(scope) if scope else {}})
    body = await _json_body(req)
    scope = str(body.get("scope") or "").strip()
    if not scope:
        return JSONResponse({"ok": False, "error": "没有指定会话"}, status_code=400)
    try:
        result = culture.replace(scope, slang=body.get("slang"),
                                 expressions=body.get("expressions"))
    except (TypeError, ValueError) as e:
        return JSONResponse({"ok": False, "error": "黑话内容格式不正确: " + str(e)[:100]},
                            status_code=400)
    except (RuntimeError, OSError) as e:
        return JSONResponse({"ok": False, "error": "黑话保存失败: " + str(e)[:100]},
                            status_code=400)
    return JSONResponse({"ok": True, "scope": scope, "items": result})


async def api_weather_defaults(req: Request):
    """控制台维护全局默认城市；天气指令未指定城市时会逐个查询。"""
    if req.method == "GET":
        return JSONResponse({"ok": True, "items": weather.default_places(),
                             "max": weather.MAX_DEFAULT_PLACES})
    body = await _json_body(req)
    action = str(body.get("action") or "").strip().lower()
    if action == "add":
        name = str(body.get("name") or "").strip()
        query = str(body.get("query") or name).strip()
        item = await weather.add_default_place(name, query)
        if not item:
            return JSONResponse({"ok": False, "error": "城市解析失败，请填写完整地名"},
                                status_code=400)
        return JSONResponse({"ok": True, "item": item, "items": weather.default_places()})
    if action in {"delete", "remove"}:
        name = str(body.get("name") or body.get("key") or "").strip()
        if not weather.delete_default_place(name):
            return JSONResponse({"ok": False, "error": "找不到这个默认城市"}, status_code=404)
        return JSONResponse({"ok": True, "items": weather.default_places()})
    return JSONResponse({"ok": False, "error": "不认识的天气城市操作"}, status_code=400)


async def api_feed_items(req: Request):
    """控制台查看和删除订阅明细；间隔等参数仍走通用配置接口。"""
    if req.method == "GET":
        rows = []
        for item in feed.items():
            rows.append({
                "id": item.get("id") or "", "scope": item.get("scope") or "",
                "url": item.get("url") or "", "title": item.get("title") or "",
                "active": bool(item.get("active", True)),
                "fail_count": int(item.get("fail_count") or 0),
                "last_check": item.get("last_check") or 0,
                "last_change": item.get("last_change") or 0,
            })
        return JSONResponse({"ok": True, "items": rows})
    body = await _json_body(req)
    action = str(body.get("action") or "").strip().lower()
    if action == "delete":
        item_id = str(body.get("id") or "").strip()
        if not item_id or not feed.delete(item_id):
            return JSONResponse({"ok": False, "error": "找不到这个订阅"}, status_code=404)
        return JSONResponse({"ok": True})
    return JSONResponse({"ok": False, "error": "不认识的订阅操作"}, status_code=400)


def _life_update_values(body: dict) -> dict:
    """Build a partial-update payload; omitted arrays must not mean clear."""
    def _list(value):
        if isinstance(value, list):
            return value
        return [x.strip() for x in str(value or "").splitlines() if x.strip()]

    events = body.get("events") if "events" in body else None
    if events is not None and not isinstance(events, list):
        raise ValueError("events 必须是列表")
    ate = body.get("ate") if "ate" in body else None
    return {
        "wake": body.get("wake"), "sleep": body.get("sleep"),
        "now": body.get("now"), "mood_note": body.get("mood_note"),
        "ate": _list(ate) if ate is not None else None,
        "events": events,
    }


def _life_persona(req: Request, body: dict | None = None) -> str:
    """控制台要看哪个"她"：显式传的 persona（id 或名字）优先，否则用全局默认人设。

    「她的一天」按人设分档，控制台必须带上这一维，否则会看到"空的今天"。
    """
    raw = ""
    try:
        raw = str(req.query_params.get("persona") or "").strip()
    except Exception:  # noqa: BLE001
        raw = ""
    if not raw and body:
        raw = str(body.get("persona") or "").strip()
    return raw or life.persona_for_scope("")


def _life_settings_values(body: dict) -> dict:
    """从请求体里挑出每人设的生活生成设置（只认白名单键）。"""
    out = {}
    for key in ("morning", "evening"):
        if key in body:
            out[key] = str(body.get(key) or "").strip()
    if "keep_days" in body:
        try:
            out["keep_days"] = int(float(body.get("keep_days")))
        except (TypeError, ValueError):
            pass
    if "auto" in body:
        out["auto"] = bool(body.get("auto"))
    return out


async def api_life(req: Request):
    """控制台查看和编辑「她的一天」（**按人设分档**）；写入前已由鉴权中间件保护。"""
    if req.method == "GET":
        pid = _life_persona(req)
        data = life.view(pid)
        data["personas"] = [{"id": p, "name": life.persona_label(p)}
                            for p in life.persona_ids()]
        data["legacy_days"] = len(life.legacy_days())
        return JSONResponse({"ok": True, **data})
    body = await _json_body(req)
    pid = _life_persona(req, body)
    action = str(body.get("action") or "save").strip().lower()
    if action == "clear":
        life.clear(persona=pid)
        return JSONResponse({"ok": True, **life.view(pid)})
    if action == "delete_event":
        try:
            idx = int(body.get("index"))
        except (TypeError, ValueError):
            return JSONResponse({"ok": False, "error": "事件索引无效"}, status_code=400)
        life.delete_event(idx, persona=pid)
        return JSONResponse({"ok": True, **life.view(pid)})
    if action == "settings":
        try:
            saved = life.set_settings(pid, _life_settings_values(body))
        except (TypeError, ValueError) as e:
            return JSONResponse({"ok": False, "error": "设置保存失败：" + str(e)[:120]},
                                status_code=400)
        return JSONResponse({"ok": True, "settings": saved, **life.view(pid)})
    if action == "generate":
        try:
            from plugins import life_cmd

            row = await life_cmd.generate_today("控制台手动更新", persona=pid)
        except Exception as e:  # noqa: BLE001
            logger.exception("控制台生成生活状态失败")
            return JSONResponse({"ok": False, "error": str(e)[:160]}, status_code=500)
        if row is None:
            return JSONResponse({"ok": False, "error": "自动更新未执行，请检查开关和模型配置"},
                                status_code=400)
        return JSONResponse({"ok": True, **life.view(pid)})
    try:
        life.update(**_life_update_values(body), source="console", persona=pid)
    except (TypeError, ValueError, OSError) as e:
        return JSONResponse({"ok": False, "error": "生活状态保存失败：" + str(e)[:120]},
                            status_code=400)
    return JSONResponse({"ok": True, **life.view(pid)})


async def api_life_neighbor_bonds(req: Request):
    """控制台读取/单条删除小镇邻里羁绊记录（Claude / Qwen / Grok，与主聊天长期记忆分账）。"""
    from core import life_world

    if req.method == "GET":
        pid = _life_persona(req)
        return JSONResponse({"ok": True, "persona": pid, "bonds": life_world.list_neighbor_bonds_view(pid)})
    body = await _json_body(req, limit=32 * 1024)
    pid = _life_persona(req, body)
    action = str(body.get("action") or "").strip().lower()
    if action != "delete":
        return JSONResponse({"ok": False, "error": "不支持的操作类型"}, status_code=400)
    res = life_world.delete_neighbor_bond_memory(
        pid,
        neighbor_id=str(body.get("neighbor_id") or "").strip(),
        memory_id=str(body.get("memory_id") or "").strip(),
        text=str(body.get("text") or ""),
    )
    if not res.get("ok"):
        return JSONResponse({"ok": False, "error": res.get("error") or "删除失败"}, status_code=400)
    return JSONResponse({"ok": True, "persona": pid, "bonds": life_world.list_neighbor_bonds_view(pid)})


async def api_models(req: Request):
    """拉当前厂商 key 可用的模型列表（给「基础」页模型输入框做提示）。

    支持 GET（用已保存配置）与 POST（用表单当前选中的厂商/地址/Key，切换后无需先保存即可拉取）。
    """
    base_url = ""
    api_key = ""
    if req.method == "POST":
        try:
            body = await req.json()
        except Exception:  # noqa: BLE001
            body = {}
        if isinstance(body, dict):
            provider = str(body.get("provider") or config.PROVIDER or "deepseek").strip().lower()
            raw_url = str(body.get("base_url") or "").strip()
            raw_key = str(body.get("api_key") or "").strip()
            if raw_url:
                base_url = raw_url
            elif provider in config.PROVIDERS and config.PROVIDERS[provider].get("url"):
                base_url = str(config.PROVIDERS[provider]["url"])
            if raw_key and not _is_masked_secret(raw_key):
                api_key = raw_key
            else:
                saved = _llm_saved_keys()
                api_key = saved.get(provider, "") or (
                    str(config.API_KEY or "").strip() if provider == str(config.PROVIDER or "").strip().lower() else ""
                )
    try:
        models = await llm.list_models(base_url=base_url, api_key=api_key)
        return JSONResponse({"ok": True, "models": [m for m in models if m]})
    except Exception as e:  # noqa: BLE001
        return JSONResponse({"ok": False, "error": str(e)[:240]})


async def api_models_test(req: Request):
    """一键测试模型连通性（支持未保存的临时表单配置，返回清晰中文诊断）。"""
    try:
        body = await req.json()
    except Exception:  # noqa: BLE001
        body = {}
    if not isinstance(body, dict):
        body = {}
    provider = str(body.get("provider") or config.PROVIDER or "deepseek").strip().lower()
    raw_url = str(body.get("base_url") or "").strip()
    raw_key = str(body.get("api_key") or "").strip()
    raw_model = str(body.get("model") or "").strip()

    if raw_url:
        base_url = raw_url
    elif provider in config.PROVIDERS and config.PROVIDERS[provider].get("url"):
        base_url = str(config.PROVIDERS[provider]["url"])
    else:
        base_url = str(config.BASE_URL or "")

    if raw_key and not _is_masked_secret(raw_key):
        api_key = raw_key
    else:
        saved = _llm_saved_keys()
        api_key = saved.get(provider, "") or (
            str(config.API_KEY or "").strip() if provider == str(config.PROVIDER or "").strip().lower() else ""
        )

    model = raw_model or (
        str(config.PROVIDERS.get(provider, {}).get("model") or "")
        if provider in config.PROVIDERS
        else str(config.MODEL or "")
    )
    result = await llm.test_connection(base_url=base_url, api_key=api_key, model=model)
    return JSONResponse(result)


async def api_backup(req: Request):
    """下载一份数据备份（zip，base64 塞在 JSON 里 —— 免得依赖 python-multipart）。"""
    try:
        raw, desc = backup.make_zip()
    except Exception as e:  # noqa: BLE001
        logger.exception("打包备份失败")
        return JSONResponse({"ok": False, "error": str(e)[:200]}, status_code=500)
    return JSONResponse({"ok": True, "data": backup.to_b64(raw), "desc": desc,
                         "name": "qqbot_backup_" + __import__("time").strftime("%Y%m%d_%H%M") + ".zip"})


async def api_restore(req: Request):
    """从备份 zip 恢复。"""
    try:
        body = await _json_body(req, _MAX_RESTORE_BYTES * 2)
    except HTTPException as e:
        return JSONResponse({"ok": False, "error": str(e.detail)[:120]}, status_code=e.status_code)
    b64 = str(body.get("data") or "")
    if "," in b64[:60]:                      # 容忍 data:...;base64,xxx 形式
        b64 = b64.split(",", 1)[1]
    try:
        if len(b64) > _MAX_RESTORE_BYTES * 2:
            raise ValueError("备份文件过大")
        raw = base64.b64decode(b64, validate=True)
        if len(raw) > _MAX_RESTORE_BYTES:
            raise ValueError("备份文件过大")
    except Exception as e:  # noqa: BLE001
        return JSONResponse({"ok": False, "error": "base64 解不开：" + str(e)[:80]},
                            status_code=400)
    ok, msg = backup.restore_zip(raw)
    return JSONResponse({"ok": ok, "msg": msg, "error": "" if ok else msg})


async def api_logs(req: Request):
    """看最近日志（省得去翻 logs/bot.log）。"""
    n = 200
    try:
        n = max(10, min(1000, int(req.query_params.get("n") or 200)))
    except Exception:  # noqa: BLE001
        pass
    try:
        lines, total = _tail_lines(LOG_FILE, n)
    except OSError:
        return JSONResponse({"ok": True, "lines": ["（还没有日志文件）"]})
    import re
    clean = [re.sub(r"\x1b\[[0-9;]*m", "", line) for line in lines]
    return JSONResponse({"ok": True, "lines": clean, "total": total})


async def api_feature(req: Request):
    """功能总开关（像 DSH 的插件开关）：runtime 里的 feature.<名字>。"""
    body = await _json_body(req)
    name = str(body.get("name") or "")
    f = feature.get(name)
    if f is None:
        return JSONResponse({"ok": False, "error": "没有这个功能"}, status_code=404)
    if not f.set_enabled(bool(body.get("enabled"))):
        return JSONResponse({"ok": False, "error": "设置未能写入磁盘，请检查 data 目录权限"},
                            status_code=500)
    logger.info("控制台{}了功能 {}（{}）", "开启" if body.get("enabled") else "关闭", f.name, f.title)
    return JSONResponse({"ok": True, "enabled": f.is_enabled()})


async def api_countdown(req: Request):
    """倒计时/纪念日：加一条 / 删一条（控制台）。action: add / delete。"""
    body = await _json_body(req)
    action = str(body.get("action") or "add")
    if action == "delete":
        n = countdown.delete(str(body.get("id") or ""))
        return JSONResponse({"ok": bool(n), "error": "" if n else "没找到这条"})
    if action == "add":
        scope = str(body.get("scope") or "").strip()
        if not scope:
            admins = sorted(config.BOT_ADMINS)
            scope = ("private:" + admins[0]) if admins else "global"
        item = countdown.add(scope, str(body.get("name") or ""),
                             str(body.get("date") or ""),
                             kind=(str(body.get("kind") or "") or None))
        if item is None:
            return JSONResponse({"ok": False, "error": "日期没看懂（试试 2026-01-10 或 03-15）"},
                                status_code=400)
        return JSONResponse({"ok": True, "id": item["id"], "desc": countdown.describe(item)})
    return JSONResponse({"ok": False, "error": "未知操作"}, status_code=400)


async def api_reminder(req: Request):
    """控制台提醒管理：编辑、暂停、删除和合并完全重复的提醒。"""
    try:
        body = await _json_body(req, 256 * 1024)
    except HTTPException as e:
        return JSONResponse({"ok": False, "error": str(e.detail)}, status_code=e.status_code)
    action = str(body.get("action") or "list")
    if reminders.shared_enabled() and action in {'list','delete','toggle','update'}:
        try:
            if action=='list':return JSONResponse({'ok':True,'items':reminders.management_items()})
            result=reminders.manage(action,str(body.get('id') or ''),store=body.get('store','reminders'),
                revision=body.get('revision'),text=body.get('text'),when=body.get('when'),enabled=body.get('enabled'))
            if not result or result.get('status') not in {'updated','cancelled','deleted'}:
                return JSONResponse({'ok':False,'error':'提醒已变化或不可修改；请刷新核对，没有自动重试。'},status_code=409)
            return JSONResponse({'ok':True,**result})
        except (ValueError,TypeError,OSError):
            return JSONResponse({'ok':False,'error':'操作结果未确认，请刷新核对；没有自动重试。'},status_code=409)
    if action == "list":
        return JSONResponse({"ok": True, "items": [
            {"id": i.get("id"), "scope": i.get("scope"), "text": i.get("text"),
             "kind": i.get("kind"), "time": i.get("time"), "days": i.get("days"),
             "at": i.get("at"), "enabled": bool(i.get("enabled", True)),
             "expired": bool(i.get("expired")), "desc": reminders.describe(i)}
            for i in reminders.all_items()
        ]})
    if action == "dedupe":
        removed = reminders.deduplicate()
        return JSONResponse({"ok": True, "removed": removed, "count": len(removed)})
    if action == "delete":
        ok = reminders.remove_id(str(body.get("id") or ""))
        return JSONResponse({"ok": ok, "error": "没找到这条提醒" if not ok else ""})
    if action in {"toggle", "update"}:
        item_id = str(body.get("id") or "")
        try:
            if action == "toggle":
                item = reminders.update(item_id, enabled=bool(body.get("enabled")))
            else:
                when = body.get("when")
                if when is None and body.get("when_text"):
                    when = reminders.parse_when(str(body.get("when_text")))
                if when is None:
                    return JSONResponse({"ok": False, "error": "缺少有效时间"}, status_code=400)
                item = reminders.update(item_id, text=body.get("text"), when=when,
                                        enabled=body.get("enabled"))
        except (TypeError, ValueError) as e:
            return JSONResponse({"ok": False, "error": str(e)}, status_code=400)
        if item is None:
            return JSONResponse({"ok": False, "error": "没找到这条提醒"}, status_code=404)
        return JSONResponse({"ok": True, "item": item, "desc": reminders.describe(item)})
    return JSONResponse({"ok": False, "error": "未知操作"}, status_code=400)


async def api_relation(req: Request):
    """关系数值：手动设 / 重置 / 改模式。action: set / reset / mode。"""
    body = await _json_body(req)
    if body.get('action') in {'shared_get','shared_save'}:
        from core import desktop_relation
        if not reminders.shared_enabled():return JSONResponse({'ok':False,'error':'unavailable'},status_code=409)
        try:
            action=body['action'];required={'action','persona_id'}|({'mode','enabled','revision'} if action=='shared_save' else set())
            if set(body)!=required:raise ValueError('invalid fields')
            identity=desktop_relation.capture('desktop:local-user:persona:'+str(body['persona_id']))
            if action=='shared_get':return JSONResponse({'ok':True,'settings':desktop_relation.shared_settings(identity)})
            result=desktop_relation.set_shared_settings(identity,body['mode'],body['enabled'],body['revision'])
            return JSONResponse({'ok':result['status']=='updated',**result})
        except (ValueError,TypeError,KeyError,OSError):
            return JSONResponse({'ok':False,'error':'共同设置未确认；未改绑定或合并数值，请刷新。'},status_code=409)
    conv = str(body.get("conv") or body.get("scope") or "").strip()
    if conv.startswith("desktop:"):
        return JSONResponse({"ok": False, "error": "桌面关系请登记或纠正证据，不能直接覆盖数值。"}, status_code=400)
    # persona **没传**（键不存在）才去解析这个会话实际生效的人设 —— 让前端「新建一条」
    # 不用自己算。传了空字符串是有意义的（= 共享层），不能顺手改成生效人设。
    persona = body.get("persona")
    persona = (str(persona) if persona is not None
               else personas.scope_name(conv))
    user = str(body.get("user") or "")
    if not user and conv.startswith("private:") and ":" in conv:
        # 私聊里 user 就是对面那个人，留空就自动补上。不补的话这条记录（user=""）
        # 对不上任何一次真实消息 —— `_find` 是三键**精确匹配**，没有通配，
        # 结果就是「控制台看着设好了，她永远读不到」。
        user = conv.split(":", 1)[1]
    action = str(body.get("action") or "set")
    if not conv:
        return JSONResponse({"ok": False, "error": "没指定会话"}, status_code=400)

    if action == "group_mood":
        if not conv.startswith("group:"):
            return JSONResponse({"ok": False, "error": "只有群聊有公共心情"}, status_code=400)
        try:
            gm = relation.set_group_mood(
                conv, persona,
                mood=None if body.get("mood") is None else int(body["mood"]),
                arousal=None if body.get("arousal") is None else int(body["arousal"]),
                source="manual", reason=str(body.get("reason") or "控制台手动调整"),
            )
        except (TypeError, ValueError):
            return JSONResponse({"ok": False, "error": "心情效价需为 -100~100，唤醒需为 0~100"},
                                status_code=400)
        return JSONResponse({"ok": True, "group_mood": gm})

    if action == "mode":
        want = str(body.get("mode") or "")
        if want and want not in relation.MODES:
            return JSONResponse({"ok": False, "error": "模式只能是 companion/work/hybrid/off"},
                                status_code=400)
        got = relation.set_mode(conv, persona, want)
        return JSONResponse({"ok": True, "mode": got,
                             "label": relation.MODE_LABELS.get(got, got)})
    if action == "reset":
        relation.reset(conv, persona, user)
        return JSONResponse({"ok": True})
    try:
        v = relation.set_values(
            conv, persona, user,
            affection=None if body.get("affection") is None else int(body["affection"]),
            trust=None if body.get("trust") is None else int(body["trust"]),
            # 群聊心情属于整个群当天的公共状态，只能走 group_mood 操作。
            mood=(None if conv.startswith("group:") or body.get("mood") is None
                  else int(body["mood"])),
            arousal=(None if conv.startswith("group:") or body.get("arousal") is None
                     else int(body["arousal"])),
        )
    except (TypeError, ValueError):
        return JSONResponse({"ok": False, "error": "数值得是 -100~100 的整数"},
                            status_code=400)
    return JSONResponse({"ok": True, "affection": v["affection"], "trust": v["trust"],
                         "mood": v["mood"], "arousal": v.get("arousal"),
                         "level": relation.level(conv, persona, user)})


async def api_note_delete(req: Request):
    """删一条速记 / 一个收藏。"""
    body = await _json_body(req)
    n = notes.delete(str(body.get("id") or ""))
    return JSONResponse({"ok": bool(n), "error": "" if n else "没找到这条"})


async def api_commands(req: Request):
    """「指令」页：这个机器人到底认哪些话（现从注册表生成，不是手写文档）。"""
    items = feature.catalog()
    builtin = {"reset": sorted(chat_commands.RESET_WORDS),
               "help": sorted(chat_commands.HELP_WORDS)}
    return JSONResponse({
        "ok": True,
        "items": items,
        "builtin": builtin,
        "total": len(items),
        "enabled": sum(1 for x in items if x["enabled"]),
        "help_text": "\n".join(feature.help_lines()),
    })


async def api_known(req: Request):
    """「会话」页：她见过哪些群/人（自我识别登记的）。"""
    from core import access, known, memory, personas

    rows = []
    for r in known.items():
        scope = str(r.get("scope") or "")
        try:
            mem = memory.count(scope)
        except Exception:  # noqa: BLE001
            mem = 0
        b = personas.binding_of(scope)
        vision = sticker_vision.scope_setting(scope)
        rows.append({
            "scope": scope, "kind": r.get("kind"), "id": r.get("id"),
            "members": r.get("member_count") or 0,
            "gone": bool(r.get("gone")),
            # 「名单里是否放行」和「当前是否实际能聊天」是两个问题：
            # 管理员私聊即使不在 users 名单里，也会被聊天链路豁免。
            "allowed": access.is_allowed_id(str(r.get("id") or ""),
                                             r.get("kind") == "group"),
            "effective": access.allowed(uid=str(r.get("id") or ""),
                                         is_group=r.get("kind") == "group",
                                         gid=str(r.get("id") or "")),
            "admin_bypass": bool(r.get("kind") == "private"
                                  and access.is_admin(str(r.get("id") or ""))),
            "name": r.get("name") or "", "label": known.label(r),
            "first": r.get("first") or 0, "last": r.get("last") or 0,
            "msgs": r.get("msgs") or 0, "replies": r.get("replies") or 0,
            "memory": mem,
            "persona": b.get("name") or "", "bound": bool(b.get("bound")),
            "sticker_vision_override": vision["override"],
            "sticker_vision_enabled": vision["enabled"],
            "enabled": True,
        })
    return JSONResponse({"ok": True, "scopes": rows, "total": len(rows),
                         "sticker_vision_default": sticker_vision.enabled()})


async def api_sticker_vision_scope(req: Request):
    """设置某个群/私聊的斗图视觉搜索覆盖：inherit / true / false。"""
    try:
        body = await _json_body(req)
    except Exception:
        body = {}
    scope = str(body.get("scope") or "").strip()
    raw = body.get("value", "inherit")
    if raw in (None, "", "inherit", "default", "跟随全局"):
        value = None
    elif isinstance(raw, bool):
        value = raw
    else:
        value = str(raw).strip().lower() in ("1", "true", "yes", "on", "开", "开启")
    try:
        result = sticker_vision.set_scope(scope, value)
    except ValueError as e:
        return JSONResponse({"ok": False, "error": str(e)}, status_code=400)
    logger.info("会话 {} 的斗图视觉搜索改为 {}", scope,
                "跟随全局" if value is None else ("开启" if value else "关闭"))
    return JSONResponse({"ok": True, "scope": scope, **result})


async def api_members(req: Request):
    """某个群的成员，以及**养成系统里每个人的数值** —— 按群调试用。

    养成（好感/信任/心情）是「会话 × 人设 × 人」三键存的，所以看一个群
    就要把成员名单和这三个数值对起来看，不然只能看到聊过的那几个。
    """
    from core import known, personas, relation

    scope = str(req.query_params.get("scope") or "").strip()
    persona = str(req.query_params.get("persona") or "").strip()
    if not scope:
        return JSONResponse({"ok": False, "error": "没指定群"}, status_code=400)
    if not persona:
        persona = personas.scope_name(scope)
    rec = known.get(scope)
    roster = known.members(scope)
    # 私聊**永远拉不到成员名单**（那是群才有的东西），所以这里得从会话 key 里
    # 把对面那个人取出来 —— 否则私聊在「按会话看人」里是空表，一个值都设不了。
    if not roster and str(rec.get("kind") or "") == "private" and ":" in scope:
        peer = scope.split(":", 1)[1].strip()
        if peer:
            roster = [{"id": peer, "name": "", "role": "member"}]
    # 没在成员名单里的（比如名单还没拉到），用养成记录补上
    seen = {str(m.get("id")) for m in roster}
    for r in relation.records(scope):
        if r.get("conv") == scope and r.get("persona") == persona:
            uid = str(r.get("user") or "")
            if uid and uid not in seen:
                roster.append({"id": uid, "name": "", "role": "member"})
                seen.add(uid)
    out = []
    suspected = {str(x.get("id")) for x in known.suspect_bots(scope)}
    for m in roster:
        uid = str(m.get("id"))
        try:
            v = relation.get(scope, persona, uid)
            lv = relation.level_of((v["affection"] + v["trust"]) // 2)
        except Exception:  # noqa: BLE001
            v, lv = {"affection": 0, "trust": 0, "mood": 0, "arousal": 25}, "陌生"
        out.append({
            "id": uid, "name": m.get("name") or "", "label": m.get("label") or "",
            "profile": m.get("profile") or "",
            "auto_stats": known.active_member_stats(scope, uid),
            "role": m.get("role") or "member",
            "suspect_bot": uid in suspected,
            "off": relation.is_off(scope, uid),
            "affection": v["affection"], "trust": v["trust"], "mood": v["mood"],
            "arousal": v.get("arousal", 25), "level": lv,
            "mode": relation.mode_of(scope, persona),
            "mood_word": relation.mood_word2(v["mood"], v.get("arousal", 25)),
        })
    # 有好感的排前面（没聊过的沉底）
    out.sort(key=lambda x: (x["affection"] + x["trust"]), reverse=True)
    # persona_bound = 这个会话是「自己绑的」还是「跟着全局默认」的。
    # 前端要拿它说清「现在是谁在演」—— 只给一个名字的话，
    # 「本会话单独绑的」和「跟随全局默认」看起来一模一样，其实指向两本账。
    return JSONResponse({"ok": True, "scope": scope, "persona": persona,
                         "persona_bound": personas.binding_of(scope).get("bound", False),
                         "profile_enabled": known.profile_enabled(scope),
                         "auto_profile_enabled": known.auto_profile_enabled(scope),
                         "total": len(out),
                         "loaded": bool(rec.get("members")),
                         "scopes": [x for x in out]})


async def api_member_label(req: Request):
    """保存群成员的本地标签，不改变 QQ 资料和养成数值。"""
    from core import known

    try:
        body = await _json_body(req)
    except Exception:
        body = {}
    scope = str(body.get("scope") or "").strip()
    uid = str(body.get("user") or body.get("id") or "").strip()
    if not scope or not uid:
        return JSONResponse({"ok": False, "error": "缺少会话或成员"}, status_code=400)
    row = known.set_member_label(scope, uid, str(body.get("label") or ""))
    if row is None:
        return JSONResponse({"ok": False, "error": "成员还不在名单里"}, status_code=404)
    return JSONResponse({"ok": True, "member": row})


async def api_member_profile(req: Request):
    """Save a bounded local description for one member in one group only."""
    from core import known

    try:
        body = await _json_body(req)
    except Exception:
        body = {}
    scope = str(body.get("scope") or "").strip()
    uid = str(body.get("user") or body.get("id") or "").strip()
    profile = str(body.get("profile") or "")
    if not scope.startswith("group:") or not uid:
        return JSONResponse({"ok": False, "error": "需要指定群和成员"}, status_code=400)
    row = known.set_member_profile(scope, uid, profile)
    if row is None:
        return JSONResponse({"ok": False, "error": "成员还不在名单里"}, status_code=404)
    return JSONResponse({"ok": True, "member": row})


async def api_member_profile_switch(req: Request):
    """Opt in to using manually edited member notes in one group's chat context."""
    from core import known

    body = await _json_body(req)
    scope = str(body.get("scope") or "").strip()
    enabled = body.get("enabled")
    if not scope.startswith("group:") or not isinstance(enabled, bool):
        return JSONResponse({"ok": False, "error": "需指定群与布尔开关"}, status_code=400)
    if not known.set_profile_enabled(scope, enabled):
        return JSONResponse({"ok": False, "error": "画像开关保存失败"}, status_code=500)
    return JSONResponse({"ok": True, "enabled": known.profile_enabled(scope)})


async def api_member_auto_profile(req: Request):
    """Per-group opt-in and explicit erasure of derived interaction metadata."""
    from core import known

    body = await _json_body(req)
    scope = str(body.get("scope") or "").strip()
    if not scope.startswith("group:"):
        return JSONResponse({"ok": False, "error": "需指定群"}, status_code=400)
    action = str(body.get("action") or "")
    if action == "toggle" and isinstance(body.get("enabled"), bool):
        if not known.set_auto_profile_enabled(scope, body["enabled"]):
            return JSONResponse({"ok": False, "error": "保存失败"}, status_code=500)
        return JSONResponse({"ok": True, "enabled": known.auto_profile_enabled(scope)})
    if action == "clear":
        uid = str(body.get("user") or "").strip()
        if uid and not uid.isdigit():
            return JSONResponse({"ok": False, "error": "成员 QQ 无效"}, status_code=400)
        return JSONResponse({"ok": True, "cleared": known.clear_member_auto(scope, uid)})
    return JSONResponse({"ok": False, "error": "操作无效"}, status_code=400)


async def api_trash(req: Request):
    """回收站：列出 / 还原 / 彻底删 / 清空。"""
    from core import trash

    return JSONResponse({"ok": True, "stats": trash.stats(),
                         "items": [{k: v for k, v in x.items() if k != "payload"}
                                   for x in trash.items()]})


async def api_trash_action(req: Request):
    from core import trash

    body = await _json_body(req)
    action = str(body.get("action") or "")
    if action == "empty":
        return JSONResponse({"ok": True, "removed": trash.empty(), "stats": trash.stats()})
    try:
        item_id = int(body.get("id") or 0)
    except (TypeError, ValueError):
        item_id = 0
    if not item_id:
        return JSONResponse({"ok": False, "error": "没指定条目"}, status_code=400)
    if action == "restore":
        ok, msg = trash.restore(item_id)
        return JSONResponse({"ok": ok, "message": msg, "stats": trash.stats()})
    if action == "purge":
        return JSONResponse({"ok": trash.purge(item_id), "stats": trash.stats()})
    return JSONResponse({"ok": False, "error": "不认识的动作用"}, status_code=400)


async def api_known_clean(req: Request):
    """把一个会话的数据全清掉（记忆/养成/对话记录/会话登记）—— 都会进回收站。"""
    from core import known

    body = await _json_body(req)
    scope = str(body.get("scope") or "").strip()
    if not scope:
        return JSONResponse({"ok": False, "error": "没指定会话"}, status_code=400)
    if scope in {"private:" + a for a in config.BOT_ADMINS}:
        return JSONResponse({"ok": False, "error": "不能清理管理员自己的会话"}, status_code=400)
    return JSONResponse({"ok": True, "result": known.clear_scope_data(scope)})


async def api_known_check(req: Request):
    """现在就去问一遍"我还在哪些群"。"""
    from core import known

    b = _bot()
    if b is None:
        return JSONResponse({"ok": False, "error": "机器人还没连上 QQ"}, status_code=503)
    return JSONResponse({"ok": True, "result": await known.sync_groups(b)})


async def api_access(req: Request):
    """放行/隔离一个群或一个人（省 token 的开关）。"""
    from core import access

    body = await _json_body(req)
    action = str(body.get("action") or "toggle")
    tid = str(body.get("id") or "").strip()
    is_group = bool(body.get("is_group"))
    if action == "mode":
        return JSONResponse({"ok": True, "mode": access.set_mode(str(body.get("mode") or ""))})
    if not tid:
        return JSONResponse({"ok": False, "error": "没指定群号/QQ号"}, status_code=400)
    ok = bool(body.get("allow", True))
    now = access.allow_group(tid, ok) if is_group else access.allow_user(tid, ok)
    logger.info("访问名单：{} {} → {}", "群" if is_group else "QQ", tid, "放行" if now else "隔离")
    effective = access.allowed(uid=tid, is_group=is_group, gid=tid if is_group else "")
    return JSONResponse({"ok": True, "allowed": now, "effective": effective,
                         "id": tid, "is_group": is_group, **access.stats()})


async def api_relation_off(req: Request):
    """关掉/开启某个人的养成（"群里有些死人"用这个）。

    关掉之后：不记好感、不注入、从关系列表里隐藏 —— 但成员表里还看得到，能随时开回来。
    """
    from core import known, relation

    body = await _json_body(req)
    conv = str(body.get("conv") or body.get("scope") or "").strip()
    if conv.startswith("desktop:"):
        return JSONResponse({"ok": False, "error": "桌面养成开关请使用桌面角色与关系入口。"}, status_code=400)
    user = str(body.get("user") or "").strip()
    if not conv or not user:
        return JSONResponse({"ok": False, "error": "要指定会话和人"}, status_code=400)
    want = bool(body.get("off", True))
    now = relation.set_off(conv, user, want)
    name = (known.member(conv, user) or {}).get("name") or user
    logger.info("养成开关：{} 在 {} → {}", name, conv, "关掉" if now else "开启")
    return JSONResponse({"ok": True, "off": now, "user": user, "conv": conv, "name": name,
                         "total_off": relation.off_count()})


async def api_known_forget(req: Request):
    """把一个会话从"已知"里删掉（它下次说话还会被登记回来）。"""
    from core import known

    body = await _json_body(req)
    scope = str(body.get("scope") or "").strip()
    if not scope:
        return JSONResponse({"ok": False, "error": "没指定会话"}, status_code=400)
    return JSONResponse({"ok": True, "removed": known.forget(scope)})


async def api_prompts(req: Request):
    """「提示词」页：把发给模型的东西**按顺序摊开**。

    返回的不是文档抄一遍，而是**按这个会话当前模式现算出来的内容**：
    总纲 → 模式能力与风格 → 当前模式开放的功能说明 → 人设及协议 →
    运行时上下文（时间/天气/记忆/说话人/倒计时/关系）。最后给拼好的完整版。
    """
    from core import prompt_context

    scope = str(req.query_params.get("scope") or "").strip()
    if not scope:
        keys = [x for x in memory.stats() if x != "global"]
        keys += [k for k in personas.bindings() if k not in keys]
        keys += ["private:" + a for a in sorted(config.BOT_ADMINS) if ("private:" + a) not in keys]
        scope = keys[0] if keys else ""
    uid = scope.partition(":")[2] or ""
    persona = personas.scope_name(scope)
    is_group = scope.startswith("group:")
    mode = relation.mode_of(scope, persona) if scope else relation.default_mode()

    src = prompt.source_of(scope, mode=mode, is_group=is_group)
    parts = list(src["parts"])
    # 运行时上下文：走聊天那条同样的函数（bot 传 None，跳过取昵称那一步）
    try:
        live = await prompt_context.context_parts(
            _bot(), scope, uid, persona, "", is_group=is_group,
            group_id=scope.partition(":")[2] if is_group else "",
            mem_scope=[scope] if not is_group else None)
    except Exception as e:  # noqa: BLE001
        logger.warning("控制台拼运行时上下文失败: {}", e)
        live = []
    parts.append({"name": "运行时上下文（这个会话会带的）", "src": "live",
                  "text": "\n\n".join(x["text"] for x in live) or "（这个会话现在什么都没有）"})
    for x in live:
        parts.append({"name": "　└ " + x["name"], "src": "live-part", "text": x["text"]})

    full = ""
    try:
        full = prompt.system_prompt(
            next((x["text"] for x in live if x["name"] == "长期记忆"), ""),
            "\n".join(x["text"] for x in live if x["name"] != "长期记忆"),
            scope=scope, mode=mode, is_group=is_group)
    except Exception as e:  # noqa: BLE001
        logger.warning("控制台拼完整提示词失败: {}", e)
        full = "（拼不出来：" + str(e)[:120] + "）"
    return JSONResponse({"ok": True, "scope": scope, "persona": persona,
                         "mode": mode,
                         "persona_bound": personas.binding_of(scope).get("bound", False),
                         "parts": parts, "full": full,
                         "total_chars": len(full)})


async def api_persona(req: Request):
    """人设库的增删改切换。action: add / update / delete / use / clear。

    `card` 是可选的结构化人设卡（identity/traits/voice/verbal_tics/never_say/
    examples/scenario/style_contract/group_style）。**不传 = 不动卡**；传了就整体替换，全空则把卡删掉、
    退回纯自由文本模式（见 core.personas._apply_card）。
    """
    body = await _json_body(req)
    action = str(body.get("action") or "update")
    has_card = "card" in body
    card = body.get("card") if has_card else None
    has_keywords = "keywords" in body
    keywords = body.get("keywords") if has_keywords else None

    if action == "add":
        text = (body.get("text") or "").strip()
        name = (body.get("name") or "").strip() or "未命名"
        # 允许"只填卡不写自由文本" —— 卡本身就是完整的人设
        if not text and not personas.normalize_card(card):
            return JSONResponse({"ok": False, "error": "人设内容不能为空"}, status_code=400)
        item = personas.add(name, text, activate=body.get("activate", True),
                            card=card, keywords=keywords)
        return JSONResponse({"ok": True, "id": item["id"], "name": item["name"]})

    if action == "update":
        it = personas.update(str(body.get("id") or ""),
                             name=(body.get("name") or None),
                             text=(body.get("text") if body.get("text") is not None else None),
                             card=card, keywords=keywords)
        if it is None:
            return JSONResponse({"ok": False, "error": "没有这个人设"}, status_code=404)
        return JSONResponse({"ok": True, "rendered": personas.render(it)})

    if action == "delete":
        ok = personas.delete(str(body.get("id") or ""))
        return JSONResponse({"ok": ok, "error": "" if ok else "没有这个人设"})

    if action == "use":
        pid = str(body.get("id") or "")
        if not pid:
            personas.clear_current()
            return JSONResponse({"ok": True, "name": ""})
        it = personas.set_current(pid)
        if it is None:
            return JSONResponse({"ok": False, "error": "没有这个人设"}, status_code=404)
        return JSONResponse({"ok": True, "name": it["name"]})

    return JSONResponse({"ok": False, "error": "未知操作"}, status_code=400)


async def api_profile(req: Request):
    b = _bot()
    if b is None:
        return JSONResponse({"ok": False, "error": "机器人还没连上 QQ"}, status_code=503)
    body = await _json_body(req)
    nick = (body.get("nickname") or "").strip()
    note = (body.get("personal_note") or "").strip()
    try:
        info = await b.call_api("get_login_info")
        cur = str((info or {}).get("nickname") or "")
        args = {"nickname": nick or cur}
        if note:
            args["personal_note"] = note
        await b.call_api("set_qq_profile", **args)
        return JSONResponse({"ok": True})
    except Exception as e:  # noqa: BLE001
        return JSONResponse({"ok": False, "error": str(e)[:200]}, status_code=500)


_AVATAR = {"key": "", "data": b"", "ts": 0.0}


def login_url() -> str:
    """NapCat 的登录页（兜底用）—— 真正的二维码走 /console/api/qq/qrcode.png。

    地址在 core/napcat.py 里读（端口和 token 都在 napcat/config/webui.json）。
    留着这个入口是因为：二维码拉不出来时（NapCat 没开、接口变了），
    至少还能让用户跳过去手动扫码。
    """
    return napcat.login_url()


async def api_qq_status(req: Request):
    """QQ 登录状态（含二维码地址）。永不 500：出了事就把原因写在 error 里。"""
    try:
        st = await napcat.status()
    except Exception as e:  # noqa: BLE001
        return JSONResponse({"ok": False, "error": str(e)[:200],
                             "webui": napcat.login_url()})
    return JSONResponse(st)


async def api_qq_qrcode(req: Request):
    """登录二维码（PNG 图片）。

    浏览器直接 <img src="..."> 就能显示。拉不到二维码时**不能**返回一张坏图 ——
    返回 JSON + 503，前端据此显示原因（NapCat 没开/已经登录了）。
    """
    from fastapi.responses import Response

    png, err = await napcat.qrcode_png()
    if png is None:
        return JSONResponse({"ok": False, "error": err or "拿不到二维码",
                             "webui": napcat.login_url()}, status_code=503)
    return Response(png, media_type="image/png",
                    headers={"Cache-Control": "no-store"})


async def api_qq_quick(req: Request):
    """用 NapCat 里存过的账号一键登录（免扫码）。"""
    body = await _json_body(req)
    uin = str(body.get("uin") or "")
    ok, err = await napcat.quick_login(uin)
    return JSONResponse({"ok": ok, "error": err}, status_code=200 if ok else 502)


async def api_qq_accounts(req: Request):
    """NapCat 里存着的账号列表（给弹窗做「一键登录」按钮）。"""
    items, err = await napcat.quick_list()
    return JSONResponse({"ok": not err, "items": items, "error": err})


# ---------- 管理员与登录 ----------
# 控制台以前是「打开就能改」，谁连得上 8080 都能动 Key、删记忆。现在：
#   没管理员 → 打开就引导创建（仅此一次）；有管理员 → 必须先登录。
# 只挡 /console/api/ 下的接口；QQ 那边的鉴权（BOT_ADMINS）一行没动。
_AUTH_FREE = ("/console/api/admin/status", "/console/api/admin/setup",
              "/console/api/admin/login", "/console/api/admin/logout")
_CSRF_COOKIE = "console_csrf"


def _is_auth_free(path: str) -> bool:
    """只放行完整的初始化/登录接口，避免前缀误匹配出旁路。"""
    return path in _AUTH_FREE


async def _console_auth(req, call_next):
    """控制台的登录闸门。

    ⚠️ 必须在**进程启动前**挂上（见文件末尾）：Starlette 不许应用 started 之后
    再加中间件 —— 之前写在 `_mount()`（on_startup）里，直接抛异常，
    把后面几十个路由的注册全带崩了（表现是控制台一片 404）。

    只拦 `/console/api/` 下的接口（白名单里的四个除外）；OneBot 的 WS/HTTP 路径、
    静态页一律原样放行 —— 这里多管一点，机器人收不到消息就是大事故。

    ⚠️ 没初始化管理员时只放行 status/setup/login/logout；否则新装窗口会把
    写配置、恢复备份等接口一并暴露出来。
    """
    path = req.url.path or ""
    if path.startswith("/console/api/"):
        body_limit = (14 * 1024 * 1024 if path == "/console/api/tts/clone"
                      else _MAX_CONSOLE_BODY)
        try:
            declared = int(req.headers.get("content-length") or 0)
        except (TypeError, ValueError):
            declared = 0
        if declared > body_limit:
            return JSONResponse({"ok": False, "error": "请求体过大"}, status_code=413)
        # 不能只信 Content-Length：chunked 请求没有这个头。先把请求体读进
        # Starlette 的缓存，再由各 handler 的 req.json() 复用，统一挡住超大体、
        # 非 JSON 和 JSON 数组/null，避免 500 + AttributeError。
        if req.method in {"POST", "PUT", "PATCH", "DELETE"}:
            try:
                raw = await req.body()
            except Exception:
                return JSONResponse({"ok": False, "error": "读取请求体失败"}, status_code=400)
            if len(raw) > body_limit:
                return JSONResponse({"ok": False, "error": "请求体过大"}, status_code=413)
            try:
                parsed = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                return JSONResponse({"ok": False, "error": "请求不是有效 JSON"}, status_code=400)
            if not isinstance(parsed, dict):
                return JSONResponse({"ok": False, "error": "请求格式必须是 JSON 对象"},
                                    status_code=400)
    if path.startswith("/console/api/") and req.method in {"POST", "PUT", "PATCH", "DELETE"}:
        # 普通网页 Cookie 为 SameSite=Lax；桌面 iframe 使用 None+Secure。
        # 两种情况都再校验 Origin/Referer，补上跨站表单/脚本的 CSRF 防线。
        # 没有这两个头的本机脚本请求仍可用登录 Cookie 调接口。
        origin = req.headers.get("origin")
        referer = req.headers.get("referer")
        expected = f"{req.url.scheme}://{req.headers.get('host', '')}".rstrip("/")
        if origin and origin.rstrip("/") != expected:
            return JSONResponse({"ok": False, "error": "跨站请求被拒绝"}, status_code=403)
        if not origin and referer and not referer.startswith(expected + "/"):
            return JSONResponse({"ok": False, "error": "跨站请求被拒绝"}, status_code=403)
        # SameSite cookies and Origin checks stop ordinary cross-site forms, but
        # a few browsers/proxies omit Origin. Require a per-login token for all
        # authenticated mutations as a second, explicit CSRF boundary.
        if (not _is_auth_free(path)
                and adminauth.has_admin()
                and adminauth.check(req.cookies.get(adminauth.COOKIE) or "")):
            csrf_cookie = req.cookies.get(_CSRF_COOKIE) or ""
            csrf_header = req.headers.get("x-console-csrf") or ""
            if not csrf_cookie or not csrf_header or not secrets.compare_digest(
                    csrf_cookie, csrf_header):
                return JSONResponse({"ok": False, "error": "请求校验失败，请刷新后重新登录"},
                                    status_code=403)
    if path.startswith("/console/api/") and not _is_auth_free(path):
        if not adminauth.has_admin():
            # 初始化阶段只允许 status/setup/login/logout；否则把“尚未
            # 创建管理员”误当成“全部接口免鉴权”，写配置和恢复备份都会裸奔。
            return JSONResponse({"ok": False, "need_setup": True,
                                 "error": "请先创建控制台管理员"}, status_code=403)
        if (not adminauth.desktop_authorized(req.headers.get("authorization") or "")
                and not adminauth.check(req.cookies.get(adminauth.COOKIE) or "")):
            return JSONResponse({"ok": False, "need_login": True,
                                 "error": "请先登录（会话可能过期了）"}, status_code=401)
    return await call_next(req)


async def api_admin_status(req: Request):
    """前端一进来先问这个：要不要初始化、现在登录了没。

    ⚠️ 它必须在白名单里 —— 其它接口（含 /state）没登录时会被中间件挡掉，
    前端得先靠这个决定"显示引导页还是登录页"。
    """
    user = adminauth.check(req.cookies.get(adminauth.COOKIE) or "")
    if not user and adminauth.desktop_authorized(req.headers.get("authorization") or ""):
        users = adminauth.names()
        user = users[0] if users else ""
    return JSONResponse({"ok": True, "setup_required": not adminauth.has_admin(),
                         "authed": bool(user), "user": user})


def _session_cookie_options() -> dict:
    """Return cookie policy for the console's hosting context.

    The desktop shell loads its UI from ``file://`` and embeds this console from
    ``http://127.0.0.1``. Keep a ``SameSite=None; Secure`` cookie for Chromium
    versions that allow it, but do not rely on it: third-party-cookie policies
    can still block it. The trusted Electron main process authenticates the
    embedded console API with its per-launch bearer token. The regular browser
    console keeps its stricter Lax default.
    """
    if os.getenv("DESKTOP_APP_TOKEN"):
        # Loopback HTTP is treated as a potentially trustworthy origin by
        # Chromium, which is required for SameSite=None cookies.
        return {"samesite": "none", "secure": True}
    return {"samesite": "lax"}


def _set_cookie(resp: JSONResponse, user: str) -> None:
    # httpOnly：页面 JS 拿不到；桌面 iframe 的 Cookie 只是兼容层，鉴权
    # 另由可信 Electron 主进程的短期 bearer token 提供；浏览器仍走 SameSite=Lax。
    # 写操作继续受 Origin 校验保护；Cookie 会话同时使用双提交 CSRF 校验。
    cookie_options = _session_cookie_options()
    resp.set_cookie(adminauth.COOKIE, adminauth.issue(user), httponly=True,
                    **cookie_options, max_age=12 * 3600, path="/")
    # The CSRF token is intentionally readable by this same-origin page so the
    # fetch wrapper can echo it in a header; it carries no authentication value.
    csrf_options = dict(cookie_options)
    if csrf_options["samesite"] == "lax":
        csrf_options["samesite"] = "strict"
    resp.set_cookie(_CSRF_COOKIE, secrets.token_urlsafe(32), httponly=False,
                    **csrf_options, max_age=12 * 3600, path="/")


async def api_admin_setup(req: Request):
    """创建第一个管理员（**只能成功一次**），建完直接登录。"""
    body = await _json_body(req)
    ok, msg, acc = adminauth.create_admin(
        str(body.get("username") or ""), str(body.get("password") or ""),
        str(body.get("qq") or ""))
    if not ok:
        return JSONResponse({"ok": False, "error": msg}, status_code=400)
    resp = JSONResponse({"ok": True, "msg": msg, "user": acc["user"]})
    _set_cookie(resp, acc["user"])
    return resp


async def api_admin_login(req: Request):
    body = await _json_body(req)
    user = str(body.get("username") or "").strip()
    client_key = getattr(req.client, "host", "unknown")
    allowed, wait = adminauth.login_allowed(client_key)
    if not allowed:
        return JSONResponse({"ok": False, "error": f"尝试次数过多，请 {wait} 秒后再试"},
                            status_code=429,
                            headers={"Retry-After": str(max(1, wait))})
    if not adminauth.verify(user, str(body.get("password") or "")):
        adminauth.record_login_failure(client_key)
        # 不区分"没这个号"和"密码错" —— 别帮人枚举用户名
        return JSONResponse({"ok": False, "error": "用户名或密码不对"}, status_code=401)
    adminauth.clear_login_failures(client_key)
    resp = JSONResponse({"ok": True, "user": user})
    _set_cookie(resp, user)
    return resp


async def api_admin_logout(req: Request):
    resp = JSONResponse({"ok": True})
    resp.delete_cookie(adminauth.COOKIE, path="/")
    resp.delete_cookie(_CSRF_COOKIE, path="/")
    return resp


async def api_avatar_img(req: Request):
    """把机器人的 QQ 头像取回来给控制台显示（左边栏那个头像）。

    qlogo 是公网地址，浏览器直连有时会被拦/慢，所以服务端取一次、缓存一小时。
    拿不到就 404，前端显示字母占位。
    """
    from fastapi.responses import Response

    b = _bot()
    qq = str(getattr(b, "self_id", "") or "") if b is not None else ""
    if not qq:
        return JSONResponse({"ok": False, "error": "还没登录，没有头像"}, status_code=404)
    now = time.time()
    if _AVATAR["key"] != qq or now - _AVATAR["ts"] > 3600 or not _AVATAR["data"]:
        try:
            import httpx

            async with httpx.AsyncClient(timeout=10, follow_redirects=True) as c:
                r = await c.get("https://q1.qlogo.cn/g?b=qq&nk=" + qq + "&s=160")
            if r.status_code != 200 or not r.content:
                raise RuntimeError("avatar http " + str(r.status_code))
            _AVATAR.update(key=qq, data=r.content, ts=now)
        except Exception as e:  # noqa: BLE001
            logger.debug("取 QQ 头像失败: {}", e)
            if not _AVATAR["data"]:
                return JSONResponse({"ok": False, "error": "取不到头像"}, status_code=404)
    return Response(_AVATAR["data"], media_type="image/jpeg",
                    headers={"Cache-Control": "max-age=3600"})


async def api_avatar(req: Request):
    b = _bot()
    if b is None:
        return JSONResponse({"ok": False, "error": "机器人还没连上 QQ"}, status_code=503)
    body = await _json_body(req)
    url = body.get("data") or ""
    try:
        path = files.save_data_url(url, "avatar.jpg")
        if path is None:
            raise RuntimeError("图片数据不对")
        await b.call_api("set_qq_avatar", file=str(path))
        return JSONResponse({"ok": True})
    except Exception as e:  # noqa: BLE001
        return JSONResponse({"ok": False, "error": str(e)[:200]}, status_code=500)


async def api_meme_file(req: Request):
    """把图库里的图片发给浏览器（「图库管理」页的缩略图用）。

    以前前端直接写 `<img src="/dsh-memes/<标签>/<文件名>">` —— 那个路径是 DSH 的图库
    布局，**这个控制台根本没有这个路由**，所以 141 张缩略图全是 404，页面看着像坏了
    （日志里能翻到 1900 多条 404）。现在统一走这里，并且做了路径穿越防护。
    """
    from fastapi.responses import FileResponse

    path = memes.find_file(str(req.query_params.get("tag") or ""),
                           str(req.query_params.get("name") or ""))
    if path is None or not path.is_file():
        return JSONResponse({"ok": False, "error": "图库里没有这张图"}, status_code=404)
    return FileResponse(path)


async def api_meme_upload(req: Request):
    try:
        body = await _json_body(req, _MAX_MEME_BYTES * 2)
    except HTTPException as e:
        return JSONResponse({"ok": False, "error": str(e.detail)[:120]}, status_code=e.status_code)
    tag = "".join(ch for ch in str(body.get("tag") or "happy") if ch.isalnum() or ch in "-_") or "happy"
    url = body.get("data") or ""
    try:
        path = files.save_data_url(url, str(body.get("name") or "meme.jpg"),
                                   max_bytes=_MAX_MEME_BYTES)
        if path is None:
            raise RuntimeError("图片数据不对")
        target_dir = config.STICKER_DIR / tag
        target_dir.mkdir(parents=True, exist_ok=True)
        target = target_dir / Path(path).name
        target.write_bytes(Path(path).read_bytes())
        Path(path).unlink(missing_ok=True)
        memes.load(force=True)
        return JSONResponse({"ok": True, "path": str(target), "tag": tag})
    except Exception as e:  # noqa: BLE001
        return JSONResponse({"ok": False, "error": str(e)[:200]}, status_code=500)


async def api_meme_delete(req: Request):
    try:
        body = await _json_body(req, 64 * 1024)
    except HTTPException as e:
        return JSONResponse({"ok": False, "error": str(e.detail)[:120]}, status_code=e.status_code)
    tag = str(body.get("tag") or "")
    name = str(body.get("name") or "")
    p = memes.find_file(tag, name)
    try:
        if p is None or not p.is_file():
            return JSONResponse({"ok": False, "error": "找不到这张表情图片"}, status_code=404)
        root = config.STICKER_DIR.resolve()
        resolved = p.resolve()
        if root not in resolved.parents:
            return JSONResponse({"ok": False, "error": "图片路径不在表情目录内"}, status_code=400)
        resolved.unlink()
        memes.load(force=True)
        return JSONResponse({"ok": True})
    except Exception as e:  # noqa: BLE001
        return JSONResponse({"ok": False, "error": str(e)[:200]}, status_code=500)


async def _scope_labels(facts: list) -> list:
    """把 private:123 / group:456 换成「好友名 / 群名」，控制台里好认。

    ⚠️ 必须**并发**去问。串行的话每个会话要等一次 QQ 往返，
    4 个会话就能让接口慢到 5.5 秒，页面白屏好几秒（踩过）。
    """
    b = _bot()
    scopes, seen = [], set()
    for f in facts:
        sc = f.get("scope") or "?"
        if sc in seen:
            continue
        seen.add(sc)
        scopes.append(sc)
    if b is None:
        return [{"key": sc, "label": sc} for sc in scopes]

    async def one(sc: str) -> dict:
        if sc == "global":
            return {"key": sc, "label": "🌍 全局（所有会话）"}
        kind, _, rest = sc.partition(":")
        label = sc
        # 群聊里按人分开时 scope 是 group:群号:QQ号，尾巴上还有一个人
        main, _, uid = rest.partition(":")
        if main:
            try:
                if kind == "group":
                    label = "群 · " + await names.group_name(b, main)
                    if uid:
                        label += " 的 " + await names.friend_name(b, uid)
                else:
                    label = "私聊 · " + await names.friend_name(b, main)
            except Exception:  # noqa: BLE001
                label = sc
        return {"key": sc, "label": label}

    return list(await asyncio.gather(*(one(sc) for sc in scopes)))


async def api_memory_scope(req: Request):
    """把一条记忆搬到别的作用域（「提到全局」/「收回本会话」）。

    这是**唯一**能让记忆跨会话的办法，而且只有手动点才会发生 ——
    自动记忆永远只写进「记下这件事的那个会话」，私聊说的话不会自己跑到群里。
    """
    body = await _json_body(req)
    f = memory.set_scope(str(body.get("id") or ""), str(body.get("scope") or ""))
    if f is None:
        return JSONResponse({"ok": False, "error": "没找到这条记忆，或者作用域是空的"},
                            status_code=404)
    return JSONResponse({"ok": True, "scope": f.get("scope")})


async def api_persona_bind(req: Request):
    """把一个会话（群 / 私聊）单独绑到某个人设，或者解除绑定。"""
    body = await _json_body(req)
    scope = str(body.get("scope") or "").strip()
    if not scope:
        return JSONResponse({"ok": False, "error": "没指定会话"}, status_code=400)
    if body.get("unbind"):
        personas.unbind(scope)
        return JSONResponse({"ok": True, "bound": False,
                             "effective": personas.scope_name(scope)})
    pid = str(body.get("id") or "")
    if not pid:
        personas.bind(scope, "")          # 明确「这个会话不要人设」
        return JSONResponse({"ok": True, "bound": True, "name": "",
                             "effective": personas.scope_name(scope)})
    it = personas.bind(scope, pid)
    if it is None:
        return JSONResponse({"ok": False, "error": "没有这个人设"}, status_code=404)
    return JSONResponse({"ok": True, "bound": True, "name": it["name"],
                         "effective": personas.scope_name(scope)})


async def api_memory_layer(req: Request):
    """把一条记忆移到某个人设层（persona="" 就是共享层）。"""
    body = await _json_body(req)
    f = memory.set_persona(str(body.get("id") or ""), str(body.get("persona") or ""))
    if f is None:
        return JSONResponse({"ok": False, "error": "没找到这条记忆"}, status_code=404)
    return JSONResponse({"ok": True, "persona": f.get("persona") or ""})


async def api_memory_promote(req: Request):
    """手动触发：把某个人设私有记忆里的事实提升到共享层（用中立提示词）。"""
    from core import memory_review

    body = await _json_body(req)
    scope = str(body.get("scope") or "")
    who = str(body.get("persona") or "").strip() or personas.current_name()
    if not who:
        return JSONResponse({"ok": False, "msg": "没有指定人设，也没启用任何人设"})
    scopes = [scope] if scope else sorted(s for s in memory.stats() if s != "global")
    total = 0
    for sc in scopes:
        try:
            r = await memory_review.promote(sc, who)
            total += r["promoted"]
        except Exception as e:  # noqa: BLE001
            logger.warning("提升 {}[{}] 失败: {}", sc, who, e)
    if not total:
        return JSONResponse({"ok": False,
                             "msg": "没有可提升的事实（可能已经提升过了，或者私有记忆还不够）"})
    return JSONResponse({"ok": True, "msg": "已把 " + str(total)
                         + " 条关于用户的事实提升到共享层（人设「" + who + "」）"})


async def api_memory_important(req: Request):
    """把一条记忆标成「重要」（每次对话都注入）/ 取消。"""
    body = await _json_body(req)
    f = memory.set_important(str(body.get("id") or ""), bool(body.get("on", True)))
    if f is None:
        return JSONResponse({"ok": False, "error": "没找到这条记忆"}, status_code=404)
    return JSONResponse({"ok": True, "important": bool(f.get("important"))})


async def api_memory_update(req: Request):
    """直接手改一条记忆。"""
    body = await _json_body(req)
    f = memory.update(str(body.get("id") or ""), text=body.get("text"))
    if f is None:
        return JSONResponse({"ok": False, "error": "没找到这条记忆，或者内容为空"}, status_code=404)
    return JSONResponse({"ok": True, "text": f["text"]})


async def api_memory_add(req: Request):
    """手动补一条记忆。"""
    body = await _json_body(req)
    scope = str(body.get("scope") or "").strip()
    text = (body.get("text") or "").strip()
    if not text:
        return JSONResponse({"ok": False, "error": "内容不能为空"}, status_code=400)
    if not scope:
        admins = sorted(config.BOT_ADMINS)
        scope = ("private:" + admins[0]) if admins else "global"
    f = memory.add(scope, text, source="manual", persona=str(body.get("persona") or ""))
    if f is None:
        return JSONResponse({"ok": False, "error": "没记下（可能是内容为空或记忆功能关着）"})
    return JSONResponse({"ok": True, "id": f["id"], "scope": scope})


async def api_memory_delete(req: Request):
    body = await _json_body(req)
    mid = str(body.get("id") or "")
    return JSONResponse({"ok": True, "removed": memory.delete(mid)})


async def api_memory_review(req: Request):
    from core import memory

    body = await _json_body(req)
    try:
        row = memory.review_fact(str(body.get("id") or ""), str(body.get("action") or ""))
    except ValueError as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
    if row is None:
        return JSONResponse({"ok": False, "error": "记忆不存在"}, status_code=404)
    return JSONResponse({"ok": True, "status": row.get("review_status")})


async def api_action(req: Request):
    body = await _json_body(req)
    name = str(body.get("name") or "")
    b = _bot()
    try:
        if name == "reload_memes":
            index = memes.load(force=True)
            return JSONResponse({"ok": True, "msg": "图库重载完成：" + str(len(index)) + " 个标签"})
        if name == "reload_config":
            config.reload()
            connectivity.invalidate()
            return JSONResponse({"ok": True, "msg": "配置已重新读取"})
        if name == "dsh_ping":
            row = await connectivity.probe("dsh", force=True)
            return JSONResponse({"ok": row["state"] == "online", "msg": "DSH " + row["label"],
                                 "health": row})
        if name == "teleagent_ping":
            row = await connectivity.probe("agent", force=True)
            return JSONResponse({"ok": row["state"] == "online", "msg": "Agent " + row["label"],
                                 "health": row})
        if name == "codex_ping":
            row = await connectivity.probe("codex", force=True)
            return JSONResponse({"ok": row["state"] == "online", "msg": "Codex " + row["label"],
                                 "health": row})
        if name == "test_tts":
            return await _action_test_tts(body, b)
        if name == "send_text":
            return await _action_send_text(body, b)
        if name == "consolidate_memory":
            return await _action_consolidate(body)
        if name == "restart":
            return await _action_restart()
        if name == "call_api":
            # 通用透传：给本机控制台/脚本用，例如查合并转发的原始内容
            #   {"name":"call_api","action":"get_forward_msg","params":{"message_id":"xxx"}}
            act = str(body.get("action") or "").strip()
            params = body.get("params") or {}
            if not act:
                return JSONResponse({"ok": False, "msg": "缺少 action"}, status_code=400)
            if act not in _CONSOLE_READONLY_APIS:
                logger.warning("控制台拒绝透传危险 action: {}", act)
                return JSONResponse({"ok": False, "msg": "该 action 不允许从控制台透传"},
                                    status_code=403)
            if b is None:
                return JSONResponse({"ok": False, "msg": "机器人没连上 QQ"}, status_code=503)
            data = await b.call_api(act, **params)
            return JSONResponse({"ok": True, "data": data})
        return JSONResponse({"ok": False, "msg": "未知操作"}, status_code=400)
    except Exception as e:  # noqa: BLE001
        logger.exception("控制台动作失败")
        return JSONResponse({"ok": False, "msg": str(e)[:200]}, status_code=500)


async def api_tts_clone(req: Request):
    """Authenticated local sample management; never return the sample bytes."""
    if req.method == "GET":
        return JSONResponse({"ok": True, **tts.clone_sample_status()})
    try:
        body = await _json_body(req, 14 * 1024 * 1024)
    except HTTPException as e:
        return JSONResponse({"ok": False, "error": str(e.detail)}, status_code=e.status_code)
    action = str(body.get("action") or "upload")
    if action == "delete":
        tts.delete_clone_sample()
        return JSONResponse({"ok": True, **tts.clone_sample_status()})
    if action != "upload":
        return JSONResponse({"ok": False, "error": "未知操作"}, status_code=400)
    try:
        status = tts.save_clone_sample(str(body.get("data") or ""), body.get("consent") is True)
        return JSONResponse({"ok": True, **status})
    except ValueError as e:
        return JSONResponse({"ok": False, "error": str(e)}, status_code=400)
    except OSError as e:
        logger.warning("保存 MiMo 音色样本失败: {}", e)
        return JSONResponse({"ok": False, "error": "保存音色样本失败，请检查磁盘权限"},
                            status_code=500)


async def api_tts_preview(req: Request):
    """试听：用指定音色合成一小段，直接把 mp3 数据返回给浏览器播放。

    不经过 QQ —— 一是快，二是**能区分「mp3 本身有问题」还是「QQ/协议端的问题」**
    （语音在 QQ 里显示不出来时，这一步能直接把范围缩小一半）。
    音色/语速/音量不传就用当前配置里的。
    """
    body = await _json_body(req)
    text = str(body.get("text") or "").strip() or "你好呀，我是大肥鱼，这是我的声音。"
    voice = str(body.get("voice") or "").strip() or None
    rate = str(body.get("rate") or "").strip() or None
    volume = str(body.get("volume") or "").strip() or None
    try:
        path = await tts.synth(text, voice, rate=rate, volume=volume)
    except Exception as e:  # noqa: BLE001
        logger.warning("试听合成失败: {}", e)
        return JSONResponse({"ok": False, "error": "合成失败：" + str(e)[:150]},
                            status_code=500)
    try:
        raw = Path(path).read_bytes()
    except OSError as e:
        return JSONResponse({"ok": False, "error": str(e)[:150]}, status_code=500)
    return JSONResponse({
        "ok": True,
        "voice": ("音频克隆" if config.TTS_PROVIDER == "mimo_clone" and Path(path).suffix == ".wav"
                  else voice or (config.MIMO_TTS_VOICE if config.TTS_PROVIDER == "mimo"
                                 else config.TTS_VOICE)),
        "rate": rate or config.TTS_RATE,
        "volume": volume or config.TTS_VOLUME,
        "mime": "audio/wav" if Path(path).suffix.lower() == ".wav" else "audio/mpeg",
        "engine": "mimo" if Path(path).suffix.lower() == ".wav" else "edge",
        "bytes": len(raw),
        "name": Path(path).name,
        "data": base64.b64encode(raw).decode("ascii"),
    })


async def api_tts_send(req: Request):
    """把一小段语音**真的发到 QQ**，用来验证协议端那条路通不通。

    和试听的区别：这条走完整链路（合成 -> 协议端转 silk -> 发 QQ）。
    两个都跑一遍就能知道问题出在哪一段。
    """
    body = await _json_body(req)
    text = str(body.get("text") or "").strip() or "这是一条语音测试。"
    voice = str(body.get("voice") or "").strip() or None
    target = str(body.get("target") or "").strip()
    if not target:
        return JSONResponse({"ok": False, "error": "要填目标（private:QQ号 或 group:群号）"},
                            status_code=400)
    kind, separator, tid = target.partition(":")
    if (not separator or kind not in {"private", "group"}
            or not tid.isascii() or not tid.isdecimal() or len(tid) > 20
            or int(tid) <= 0):
        return JSONResponse({"ok": False, "error": "目标格式应为 private:QQ号 或 group:群号"},
                            status_code=400)
    b = _bot()
    if b is None:
        return JSONResponse({"ok": False, "error": "机器人没连上 QQ"}, status_code=503)
    try:
        path = await tts.synth(text, voice)
        from core import send as send_mod

        seg = send_mod.record_segment(path)
        if kind == "group":
            resp = await b.call_api("send_group_msg", group_id=int(tid), message=seg)
        else:
            resp = await b.call_api("send_private_msg", user_id=int(tid), message=seg)
        logger.info("语音测试已发送 -> {}（协议端返回: {}）", target, str(resp)[:200])
        return JSONResponse({"ok": True, "msg": "已发送 " + Path(path).name
                             + " ｜协议端返回：" + str(resp)[:100],
                             "bytes": path.stat().st_size})
    except Exception as e:  # noqa: BLE001
        logger.warning("语音测试发送失败: {}", e)
        return JSONResponse({"ok": False, "error": "发送失败：" + str(e)[:200]},
                            status_code=500)


async def _action_test_tts(body: dict, b):
    text = str(body.get("text") or "你好，我是大肥鱼，语音测试成功。")
    path = await tts.synth(text)
    if b is None:
        return JSONResponse({"ok": False, "msg": "机器人没连上 QQ"})
    target = str(body.get("target") or "")
    msg = "语音已生成：" + Path(path).name
    if target:
        from core import send as send_mod

        kind, _, tid = target.partition(":")
        if not tid:
            return JSONResponse({"ok": False, "msg": "目标要写成 private:QQ号 或 group:群号"})
        seg = send_mod.record_segment(path)
        if kind.strip() == "group":
            await b.send_group_msg(group_id=int(tid), message=seg)
        else:
            await b.send_private_msg(user_id=int(tid), message=seg)
        msg += "，已发到 " + target
    return JSONResponse({"ok": True, "msg": msg})


async def _action_send_text(body: dict, b):
    from core import send as send_mod

    text = str(body.get("text") or "").strip()
    target = str(body.get("target") or "")
    if not text or not target or b is None:
        return JSONResponse({"ok": False, "msg": "缺少内容或目标"})
    kind, _, tid = target.partition(":")
    if not tid:
        return JSONResponse({"ok": False, "msg": "目标要写成 private:QQ号 或 group:群号"})
    if kind.strip() == "group":
        await b.send_group_msg(group_id=int(tid), message=send_mod.qq_text(text))
    else:
        await b.send_private_msg(user_id=int(tid), message=send_mod.qq_text(text))
    return JSONResponse({"ok": True, "msg": "已发送"})


async def _action_consolidate(body: dict):
    """逐会话逐人设层整理，私有事实不会被写到共享层。"""
    from core import memory_review

    scope = str(body.get("scope") or "")
    scopes = [scope] if scope else [s for s in memory.stats() if s != "global"]
    total_removed = total_added = 0
    for sc in scopes:
        layers = sorted({str(f.get("persona") or "") for f in memory.facts(sc)
                         if f.get("scope") == sc})
        for layer in layers:
            items = memory.pending_consolidation(
                sc, int(config.MEMORY_CONSOLIDATE_KEEP), 2, persona=layer)
            if not items:
                continue
            r = await memory_review.consolidate(sc, persona=layer)
            total_removed += r["removed"]
            total_added += r["added"]
    if not total_added:
        return JSONResponse({"ok": False,
                             "msg": "没什么可整理的（旧事实还不够多，或者已经整过了）"})
    return JSONResponse({"ok": True, "msg": "整理完成：" + str(total_removed)
                         + " 条零散记忆合成了 " + str(total_added) + " 篇日记"})


async def _action_restart():
    """启动外部延迟重启脚本，避免当前进程杀掉自己后无法执行启动步骤。"""
    if os.getenv("DESKTOP_APP_MODE") == "1":
        return JSONResponse({
            "ok": False,
            "msg": "桌面应用由工作台管理服务进程；请在「应用设置」里点“重启机器人服务”。",
        }, status_code=409)
    script = config.PROJECT_ROOT / "tools" / "restart-bot-delayed.ps1"
    if not script.is_file():
        return JSONResponse({"ok": False, "msg": "缺少延迟重启脚本"}, status_code=500)
    subprocess.Popen(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass",
                      "-File", str(script), "8"], shell=False)
    return JSONResponse({"ok": True, "msg": "正在重启，页面稍后刷新"})


async def _desktop_management_api(req: Request):
    from core import console_desktop
    from plugins import desktop_app
    allowed = adminauth.has_admin() and (
        adminauth.desktop_authorized(req.headers.get("authorization") or "")
        or bool(adminauth.check(req.cookies.get(adminauth.COOKIE) or "")))
    return await console_desktop.dispatch(req, desktop_app, authorized=allowed)


async def _desktop_management_page():
    from fastapi.responses import FileResponse
    return FileResponse(PAGE.parent / "desktop" / "index.html", headers={
        "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self' file:",
    })


async def _desktop_management_asset(name: str):
    from fastapi.responses import FileResponse
    if name not in {"management.css", "api.js", "management.js", "stage-profile-editor.js", "relation-events.js", "tokens.css", "console-theme.css"}:
        raise HTTPException(status_code=404)
    return FileResponse(PAGE.parent / "desktop" / name, headers={"Cache-Control": "no-store"})


def _mount() -> None:
    app = driver.server_app
    app.add_api_route("/", _root, methods=["GET"])          # 光输 IP:端口也能进
    app.add_api_route("/console", _page, methods=["GET"])
    app.add_api_route("/console/desktop", _desktop_management_page, methods=["GET"])
    app.add_api_route("/console/desktop/assets/{name}", _desktop_management_asset, methods=["GET"])
    app.add_api_route("/console/api/desktop/{operation}", _desktop_management_api, methods=["GET", "POST"])
    app.add_api_route("/console/", _page, methods=["GET"])
    app.add_api_route("/console/api/state", api_state, methods=["GET"])
    app.add_api_route("/console/api/state/summary", api_state_summary, methods=["GET"])
    app.add_api_route("/console/api/cost-rates", api_cost_rates, methods=["GET", "POST"])
    app.add_api_route("/console/api/logs", api_logs, methods=["GET"])
    app.add_api_route("/console/api/backup", api_backup, methods=["GET"])
    app.add_api_route("/console/api/restore", api_restore, methods=["POST"])
    app.add_api_route("/console/api/tts/preview", api_tts_preview, methods=["POST"])
    app.add_api_route("/console/api/tts/send", api_tts_send, methods=["POST"])
    app.add_api_route("/console/api/tts/clone", api_tts_clone, methods=["GET", "POST"])
    app.add_api_route("/console/api/config", api_config, methods=["POST"])
    app.add_api_route("/console/api/culture/items", api_culture_items, methods=["GET", "POST"])
    app.add_api_route("/console/api/weather/defaults", api_weather_defaults, methods=["GET", "POST"])
    app.add_api_route("/console/api/feed/items", api_feed_items, methods=["GET", "POST"])
    app.add_api_route("/console/api/life", api_life, methods=["GET", "POST"])
    app.add_api_route("/console/api/life/neighbor-bonds", api_life_neighbor_bonds, methods=["GET", "POST"])
    app.add_api_route("/console/api/models", api_models, methods=["GET", "POST"])
    app.add_api_route("/console/api/models/test", api_models_test, methods=["POST"])
    # 管理员与登录（见上面的「管理员与登录」一节）
    app.add_api_route("/console/api/admin/status", api_admin_status, methods=["GET"])
    app.add_api_route("/console/api/admin/setup", api_admin_setup, methods=["POST"])
    app.add_api_route("/console/api/admin/login", api_admin_login, methods=["POST"])
    app.add_api_route("/console/api/admin/logout", api_admin_logout, methods=["POST"])
    # QQ 扫码登录：未登录时控制台点头像弹二维码（NapCat 的登录状态/二维码代偿）
    app.add_api_route("/console/api/qq/status", api_qq_status, methods=["GET"])
    app.add_api_route("/console/api/qq/qrcode.png", api_qq_qrcode, methods=["GET"])
    app.add_api_route("/console/api/qq/accounts", api_qq_accounts, methods=["GET"])
    app.add_api_route("/console/api/qq/quick", api_qq_quick, methods=["POST"])
    app.add_api_route("/console/api/feature", api_feature, methods=["POST"])
    app.add_api_route("/console/api/known", api_known, methods=["GET"])
    app.add_api_route("/console/api/sticker-vision/scope", api_sticker_vision_scope,
                      methods=["POST"])
    app.add_api_route("/console/api/known/clean", api_known_clean, methods=["POST"])
    app.add_api_route("/console/api/known/check", api_known_check, methods=["POST"])
    app.add_api_route("/console/api/trash", api_trash, methods=["GET"])
    app.add_api_route("/console/api/trash/action", api_trash_action, methods=["POST"])
    app.add_api_route("/console/api/access", api_access, methods=["POST"])
    app.add_api_route("/console/api/members", api_members, methods=["GET"])
    app.add_api_route("/console/api/members/label", api_member_label, methods=["POST"])
    app.add_api_route("/console/api/members/profile", api_member_profile, methods=["POST"])
    app.add_api_route("/console/api/members/profile-switch", api_member_profile_switch, methods=["POST"])
    app.add_api_route("/console/api/members/auto-profile", api_member_auto_profile,
                      methods=["POST"])
    app.add_api_route("/console/api/relation/off", api_relation_off, methods=["POST"])
    app.add_api_route("/console/api/known/forget", api_known_forget, methods=["POST"])
    app.add_api_route("/console/api/commands", api_commands, methods=["GET"])
    app.add_api_route("/console/api/prompts", api_prompts, methods=["GET"])
    app.add_api_route("/console/api/persona", api_persona, methods=["POST"])
    app.add_api_route("/console/api/countdown", api_countdown, methods=["POST"])
    app.add_api_route("/console/api/reminder", api_reminder, methods=["POST"])
    app.add_api_route("/console/api/relation", api_relation, methods=["POST"])
    app.add_api_route("/console/api/note/delete", api_note_delete, methods=["POST"])
    app.add_api_route("/console/api/profile", api_profile, methods=["POST"])
    app.add_api_route("/console/api/avatar", api_avatar, methods=["POST"])
    app.add_api_route("/console/api/avatar/img", api_avatar_img, methods=["GET"])
    app.add_api_route("/console/api/meme/file", api_meme_file, methods=["GET"])
    app.add_api_route("/console/api/meme/upload", api_meme_upload, methods=["POST"])
    app.add_api_route("/console/api/meme/delete", api_meme_delete, methods=["POST"])
    app.add_api_route("/console/api/memory/delete", api_memory_delete, methods=["POST"])
    app.add_api_route("/console/api/memory/review", api_memory_review, methods=["POST"])
    app.add_api_route("/console/api/memory/update", api_memory_update, methods=["POST"])
    app.add_api_route("/console/api/memory/add", api_memory_add, methods=["POST"])
    app.add_api_route("/console/api/memory/important", api_memory_important, methods=["POST"])
    app.add_api_route("/console/api/memory/layer", api_memory_layer, methods=["POST"])
    app.add_api_route("/console/api/memory/scope", api_memory_scope, methods=["POST"])
    app.add_api_route("/console/api/persona/bind", api_persona_bind, methods=["POST"])
    app.add_api_route("/console/api/memory/promote", api_memory_promote, methods=["POST"])
    app.add_api_route("/console/api/action", api_action, methods=["POST"])
    logger.info("控制台已挂载: http://127.0.0.1:{}/console", config._str("PORT", "8080"))


async def _page():
    try:
        html = PAGE.read_text(encoding="utf-8")
    except OSError:
        html = "<h1>缺少 webadmin/index.html</h1>"
    # **禁止缓存**：这个页面改了太多次，浏览器拿着旧版就会「白屏 / 看着像坏了」，
    # 而且普通刷新有时还是旧版（要强刷才行）—— 干脆让浏览器每次都重新取。
    return HTMLResponse(html, headers={
        "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
        "Pragma": "no-cache",
        "Expires": "0",
    })


async def _root():
    """根路径直接跳到控制台。

    以前光输 `http://127.0.0.1:8080`（不带 /console）会返回 **404** ——
    看上去跟"控制台打不开"一模一样，用户就踩了这个。
    """
    return RedirectResponse("/console", status_code=307)


@driver.on_startup
async def _start() -> None:
    try:
        _mount()
    except Exception as e:  # noqa: BLE001
        logger.exception("挂载控制台失败: {}", e)


# 登录闸门在**导入时**挂（不能等 on_startup —— 那时应用已经 started，
# Starlette 会拒绝加中间件，顺带把整个 _mount() 打断，控制台就全 404 了）。
try:
    driver.server_app.middleware("http")(_console_auth)
except Exception as e:  # noqa: BLE001
    # 装不上就明说：宁可控制台打不开，也别"看着能用其实谁都能改"
    logger.warning("登录闸门没装上（控制台将不做登录校验，请检查日志）: {}", e)
