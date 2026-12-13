"""只读 MCP 扩展槽（V2.2）：
- 首选远程 HTTP / Streamable HTTP MCP（本机 0 额外进程）；
- 进阶本地 stdio MCP（按需懒启动 + 空闲 60 秒自动回收）；
- 只读工具白名单 + 危险写/执行词拦截 + 10 秒硬超时 + 报错拟人化。
"""
from __future__ import annotations

import asyncio
import json
import re
import threading
import time
import uuid
import xml.etree.ElementTree as ET
from datetime import date
from pathlib import Path
from typing import Any

import httpx

from . import config, jsonstore

MCP_CONFIG_FILE = config.DATA_DIR / "life_world_mcp.json"
DEFAULT_TIMEOUT_SEC = 10.0
DEFAULT_IDLE_TTL_SEC = 60.0
DEFAULT_CACHE_TTL_SEC = 900.0  # 15 分钟只读缓存 TTL
MAX_CACHE_ENTRIES = 64

_MUTATING_TOOL_RE = re.compile(
    r"(?:^|[_-])(?:write|edit|delete|remove|unlink|exec|shell|cmd|bash|powershell|run|sudo|chmod|chown|create|put|post|drop|truncate|insert|update)(?:$|[_-])",
    re.I,
)
_HUMANIZED_ERROR = "外面的接口这会儿有点卡，过会儿再看看"
_LOCK = threading.RLock()
_RESPONSE_CACHE: dict[str, dict[str, Any]] = {}
_BINDING_HEALTH: dict[str, dict[str, Any]] = {}

LANDMARK_DEFAULTS: tuple[dict[str, Any], ...] = (
    {
        "building_id": "library:reading_desk",
        "building_name": "Claude 溪畔图书馆",
        "icon": "📖",
        "default_source_label": "本地 her_desk 书稿 + 编年史",
        "desc": "可绑定只读技术周刊 / 书摘 RSS 或只读 MCP，让她和 Claude 在绿灯书桌聊真实新内容。",
        "default_ttl_min": 20,
    },
    {
        "building_id": "town:vinyl_kiosk",
        "building_name": "街角黑胶唱片亭",
        "icon": "💿",
        "default_source_label": "小镇冲浪热榜 + 天气黑胶库",
        "desc": "可绑定播客 / 资讯 RSS 或只读 MCP，刷新 Grok 街角电台与黑胶亭话题。",
        "default_ttl_min": 15,
    },
    {
        "building_id": "town:post_office",
        "building_name": "时空邮局",
        "icon": "📮",
        "default_source_label": "本地待办清单 (todos) + 倒数日 (countdown)",
        "desc": "默认直连本地待办与倒数日只读视图，也支持绑定外部只读日程 MCP。",
        "default_ttl_min": 15,
    },
)
LANDMARK_BY_ID: dict[str, dict[str, Any]] = {row["building_id"]: row for row in LANDMARK_DEFAULTS}


def clear_runtime_cache() -> None:
    """清空内存只读缓存与健康态记录（供单元测试隔离或手动刷新使用）。"""
    with _LOCK:
        _RESPONSE_CACHE.clear()
        _BINDING_HEALTH.clear()


def _read_config_raw(config_file: Path | None = None) -> dict[str, Any]:
    path = Path(config_file) if config_file is not None else Path(MCP_CONFIG_FILE)
    if not path.exists():
        return {"servers": [], "bindings": {}}
    with jsonstore.lock_for(path):
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return {"servers": [], "bindings": {}}
    if isinstance(raw, list):
        return {"servers": raw, "bindings": {}}
    if isinstance(raw, dict):
        return {
            "servers": raw.get("servers") if isinstance(raw.get("servers"), list) else [],
            "bindings": raw.get("bindings") if isinstance(raw.get("bindings"), dict) else {},
        }
    return {"servers": [], "bindings": {}}


def _write_config_raw(data: dict[str, Any], config_file: Path | None = None) -> None:
    path = Path(config_file) if config_file is not None else Path(MCP_CONFIG_FILE)
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "servers": data.get("servers") if isinstance(data.get("servers"), list) else [],
        "bindings": data.get("bindings") if isinstance(data.get("bindings"), dict) else {},
    }
    with jsonstore.lock_for(path):
        path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def is_readonly_tool_allowed(tool_name: str, allowed_tools: list[str] | tuple[str, ...]) -> tuple[bool, str]:
    name = str(tool_name or "").strip()
    if not name:
        return False, "缺少 MCP 工具名称"
    if _MUTATING_TOOL_RE.search(name):
        return False, f"工具 {name} 命中写/执行拦截规则，只读沙盒拒绝调用"
    allow = {str(t or "").strip() for t in (allowed_tools or ()) if str(t or "").strip()}
    if name not in allow:
        return False, f"工具 {name} 不在当前 MCP 只读白名单内"
    return True, ""


def list_servers(config_file: Path | None = None) -> list[dict[str, Any]]:
    raw = _read_config_raw(config_file)
    rows = raw.get("servers") or []
    out: list[dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        sid = str(row.get("id") or "").strip()
        if not sid:
            continue
        transport = str(row.get("transport") or "http").strip().lower()
        if transport not in {"http", "stdio"}:
            transport = "http"
        allowed = [str(t).strip() for t in (row.get("allowed_tools") or []) if str(t).strip()][:30]
        out.append(
            {
                "id": sid[:48],
                "name": str(row.get("name") or sid)[:48],
                "transport": transport,
                "enabled": bool(row.get("enabled", True)),
                "url": str(row.get("url") or "")[:500],
                "command": [str(x) for x in (row.get("command") or [])[:12]],
                "headers": {str(k): str(v) for k, v in (row.get("headers") or {}).items()} if isinstance(row.get("headers"), dict) else {},
                "allowed_tools": allowed,
                "idle_ttl_sec": max(15.0, min(600.0, float(row.get("idle_ttl_sec") or DEFAULT_IDLE_TTL_SEC))),
            }
        )
    return out


def save_servers(rows: list[dict[str, Any]], config_file: Path | None = None) -> list[dict[str, Any]]:
    raw = _read_config_raw(config_file)
    cleaned: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in rows or ():
        if not isinstance(row, dict):
            continue
        sid = re.sub(r"[^a-zA-Z0-9_-]", "", str(row.get("id") or ""))[:48]
        if not sid or sid in seen:
            continue
        seen.add(sid)
        transport = "stdio" if str(row.get("transport") or "").lower() == "stdio" else "http"
        allowed = [
            str(t).strip()
            for t in (row.get("allowed_tools") or [])
            if str(t).strip() and not _MUTATING_TOOL_RE.search(str(t).strip())
        ][:30]
        cleaned.append(
            {
                "id": sid,
                "name": str(row.get("name") or sid)[:48],
                "transport": transport,
                "enabled": bool(row.get("enabled", True)),
                "url": str(row.get("url") or "")[:500],
                "command": [str(x) for x in (row.get("command") or [])[:12]],
                "headers": {str(k): str(v) for k, v in (row.get("headers") or {}).items()} if isinstance(row.get("headers"), dict) else {},
                "allowed_tools": allowed,
                "idle_ttl_sec": max(15.0, min(600.0, float(row.get("idle_ttl_sec") or DEFAULT_IDLE_TTL_SEC))),
            }
        )
    raw["servers"] = cleaned
    _write_config_raw(raw, config_file)
    return cleaned


def _extract_mcp_text(rpc_resp: dict[str, Any]) -> tuple[str, str]:
    if not isinstance(rpc_resp, dict):
        return "", ""
    result = rpc_resp.get("result") if isinstance(rpc_resp.get("result"), dict) else rpc_resp
    if not isinstance(result, dict):
        return str(result or "")[:400], ""
    artifact_ref = str(result.get("artifact_ref") or result.get("url") or "")[:500]
    content = result.get("content")
    if isinstance(content, list):
        texts = [str(c.get("text") or "").strip() for c in content if isinstance(c, dict) and c.get("text")]
        if texts:
            return "\n".join(texts)[:800], artifact_ref
    if isinstance(result.get("text"), str):
        return result["text"][:800], artifact_ref
    return json.dumps(result, ensure_ascii=False)[:600], artifact_ref


class RemoteHttpMcpClient:
    """无状态远程 HTTP JSON-RPC MCP 调用器（0 本地进程）。"""

    async def call(
        self,
        url: str,
        tool_name: str,
        arguments: dict[str, Any] | None = None,
        *,
        headers: dict[str, str] | None = None,
        timeout_sec: float = DEFAULT_TIMEOUT_SEC,
        http_post: Any = None,
    ) -> dict[str, Any]:
        target = str(url or "").strip()
        if not re.match(r"^https?://", target, re.I):
            return {"ok": False, "human_note": _HUMANIZED_ERROR, "error": "MCP 地址无效"}
        body = {
            "jsonrpc": "2.0",
            "id": uuid.uuid4().hex[:8],
            "method": "tools/call",
            "params": {"name": tool_name, "arguments": arguments if isinstance(arguments, dict) else {}},
        }
        req_headers = {"content-type": "application/json", "accept": "application/json", **(headers or {})}
        try:
            if http_post is not None:
                data = await asyncio.wait_for(http_post(target, body, req_headers), timeout=timeout_sec)
            else:
                async with httpx.AsyncClient(timeout=timeout_sec) as client:
                    resp = await client.post(target, json=body, headers=req_headers)
                    resp.raise_for_status()
                    data = resp.json()
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "human_note": _HUMANIZED_ERROR, "error": str(exc)[:120]}

        if isinstance(data, dict) and data.get("error"):
            return {"ok": False, "human_note": _HUMANIZED_ERROR, "error": str(data["error"])[:120]}
        text, artifact_ref = _extract_mcp_text(data if isinstance(data, dict) else {})
        return {"ok": True, "text": text, "artifact_ref": artifact_ref}


class LazyStdioMcpPool:
    """按需懒启动本地 stdio MCP 子进程池，空闲超过 TTL 自动回收。"""

    def __init__(self) -> None:
        self._pool: dict[str, dict[str, Any]] = {}

    async def _spawn(self, server_id: str, command: list[str], now_ts: float) -> dict[str, Any]:
        proc = await asyncio.create_subprocess_exec(
            *command,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        entry = {"proc": proc, "last_used_ts": now_ts, "initialized": False}
        self._pool[server_id] = entry
        return entry

    async def call(
        self,
        server_id: str,
        command: list[str],
        tool_name: str,
        arguments: dict[str, Any] | None = None,
        *,
        idle_ttl_sec: float = DEFAULT_IDLE_TTL_SEC,
        timeout_sec: float = DEFAULT_TIMEOUT_SEC,
        now_ts: float | None = None,
    ) -> dict[str, Any]:
        now = time.time() if now_ts is None else float(now_ts)
        if not command:
            return {"ok": False, "human_note": _HUMANIZED_ERROR, "error": "缺少 stdio 启动命令"}
        self.reap_idle(now_ts=now, default_ttl=idle_ttl_sec)
        try:
            entry = self._pool.get(server_id)
            proc = entry["proc"] if entry else None
            if proc is None or getattr(proc, "returncode", None) is not None:
                entry = await self._spawn(server_id, command, now)
                proc = entry["proc"]

            if not entry.get("initialized") and proc.stdin and proc.stdout:
                init_req = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}) + "\n"
                proc.stdin.write(init_req.encode("utf-8"))
                await proc.stdin.drain()
                await asyncio.wait_for(proc.stdout.readline(), timeout=timeout_sec)
                entry["initialized"] = True

            req = {
                "jsonrpc": "2.0",
                "id": uuid.uuid4().hex[:8],
                "method": "tools/call",
                "params": {"name": tool_name, "arguments": arguments if isinstance(arguments, dict) else {}},
            }
            assert proc.stdin is not None and proc.stdout is not None
            proc.stdin.write((json.dumps(req, ensure_ascii=False) + "\n").encode("utf-8"))
            await proc.stdin.drain()
            raw_line = await asyncio.wait_for(proc.stdout.readline(), timeout=timeout_sec)
            entry["last_used_ts"] = now
            entry["ttl"] = idle_ttl_sec
            data = json.loads(raw_line.decode("utf-8", errors="replace"))
        except Exception as exc:  # noqa: BLE001
            self._terminate_entry(server_id)
            return {"ok": False, "human_note": _HUMANIZED_ERROR, "error": str(exc)[:120]}

        if isinstance(data, dict) and data.get("error"):
            return {"ok": False, "human_note": _HUMANIZED_ERROR, "error": str(data["error"])[:120]}
        text, artifact_ref = _extract_mcp_text(data if isinstance(data, dict) else {})
        return {"ok": True, "text": text, "artifact_ref": artifact_ref}

    def _terminate_entry(self, server_id: str) -> None:
        entry = self._pool.pop(server_id, None)
        proc = entry.get("proc") if entry else None
        if proc is not None and getattr(proc, "returncode", None) is None:
            try:
                proc.terminate()
            except Exception:
                pass

    def reap_idle(self, *, now_ts: float | None = None, default_ttl: float = DEFAULT_IDLE_TTL_SEC) -> int:
        now = time.time() if now_ts is None else float(now_ts)
        reaped = 0
        for sid, entry in list(self._pool.items()):
            ttl = float(entry.get("ttl") or default_ttl)
            if (now - float(entry.get("last_used_ts") or 0.0)) >= ttl:
                self._terminate_entry(sid)
                reaped += 1
        return reaped

    def shutdown_all(self) -> None:
        for sid in list(self._pool):
            self._terminate_entry(sid)


_HTTP_CLIENT = RemoteHttpMcpClient()
_STDIO_POOL = LazyStdioMcpPool()


def reap_idle(*, now_ts: float | None = None) -> int:
    with _LOCK:
        return _STDIO_POOL.reap_idle(now_ts=now_ts)


async def shutdown_all() -> None:
    with _LOCK:
        _STDIO_POOL.shutdown_all()


def _cache_key(prefix: str, target_id: str, sub_key: str, args: dict[str, Any] | None = None) -> str:
    try:
        arg_str = json.dumps(args or {}, ensure_ascii=False, sort_keys=True)
    except Exception:
        arg_str = ""
    return f"{prefix}:{target_id}:{sub_key}:{arg_str}"


def _cache_get(key: str, now_ts: float) -> dict[str, Any] | None:
    with _LOCK:
        entry = _RESPONSE_CACHE.get(key)
        if not entry:
            return None
        if float(now_ts) >= float(entry.get("expires_ts") or 0.0):
            _RESPONSE_CACHE.pop(key, None)
            return None
        entry["hits"] = int(entry.get("hits") or 0) + 1
        out = dict(entry.get("value") or {})
        out["cached"] = True
        out["cached_at"] = float(entry.get("stored_ts") or 0.0)
        return out


def _cache_put(key: str, value: dict[str, Any], ttl_sec: float, now_ts: float) -> None:
    if ttl_sec <= 0.0:
        return
    with _LOCK:
        if len(_RESPONSE_CACHE) >= MAX_CACHE_ENTRIES:
            oldest = min(_RESPONSE_CACHE.items(), key=lambda kv: float(kv[1].get("stored_ts") or 0.0))[0]
            _RESPONSE_CACHE.pop(oldest, None)
        _RESPONSE_CACHE[key] = {
            "stored_ts": float(now_ts),
            "expires_ts": float(now_ts) + float(ttl_sec),
            "hits": 0,
            "value": dict(value),
        }


def _record_health(
    building_id: str,
    *,
    status: str,
    now_ts: float,
    preview_text: str = "",
    error: str = "",
    cached: bool = False,
    source_label: str = "",
) -> None:
    with _LOCK:
        prev = dict(_BINDING_HEALTH.get(building_id) or {})
        prev["status"] = status
        prev["last_sync_ts"] = float(now_ts)
        prev["cached"] = bool(cached)
        if source_label:
            prev["source_label"] = source_label[:64]
        if status == "ok":
            prev["last_ok_ts"] = float(now_ts)
            prev["last_error"] = ""
            if preview_text:
                prev["preview_text"] = " ".join(str(preview_text).split())[:140]
        elif error:
            prev["last_error"] = str(error)[:120]
        _BINDING_HEALTH[building_id] = prev


def get_cache_stats(now_ts: float | None = None) -> dict[str, Any]:
    now = time.time() if now_ts is None else float(now_ts)
    with _LOCK:
        alive = [v for v in _RESPONSE_CACHE.values() if now < float(v.get("expires_ts") or 0.0)]
        hits = sum(int(v.get("hits") or 0) for v in alive)
        return {"entries": len(alive), "hits": hits}


async def call_tool(
    server_id: str,
    tool_name: str,
    arguments: dict[str, Any] | None = None,
    *,
    config_file: Path | None = None,
    http_post: Any = None,
    now_ts: float | None = None,
    cache_ttl_sec: float = 0.0,
    force_refresh: bool = False,
) -> dict[str, Any]:
    now = time.time() if now_ts is None else float(now_ts)
    sid = str(server_id or "").strip()
    servers = {s["id"]: s for s in list_servers(config_file)}
    srv = servers.get(sid)
    if srv is None or not srv.get("enabled"):
        return {"ok": False, "human_note": _HUMANIZED_ERROR, "error": f"未找到或未启用 MCP 服务：{server_id}"}

    allowed_ok, reason = is_readonly_tool_allowed(tool_name, srv.get("allowed_tools") or ())
    if not allowed_ok:
        return {"ok": False, "human_note": "这个外部工具不在只读允许名单里，先不碰它。", "error": reason}

    ttl = max(0.0, min(3600.0, float(cache_ttl_sec or 0.0)))
    ckey = _cache_key("mcp", sid, tool_name, arguments)
    if ttl > 0.0 and not force_refresh:
        hit = _cache_get(ckey, now)
        if hit is not None:
            return hit

    if srv["transport"] == "http":
        res = await _HTTP_CLIENT.call(
            srv["url"],
            tool_name,
            arguments,
            headers=srv.get("headers") or {},
            http_post=http_post,
        )
    else:
        res = await _STDIO_POOL.call(
            srv["id"],
            srv.get("command") or [],
            tool_name,
            arguments,
            idle_ttl_sec=float(srv.get("idle_ttl_sec") or DEFAULT_IDLE_TTL_SEC),
            now_ts=now,
        )
    if res.get("ok") and ttl > 0.0:
        _cache_put(ckey, res, ttl, now)
    res.setdefault("cached", False)
    return res


def _parse_rss_xml(xml_text: str, *, limit: int = 3) -> list[dict[str, str]]:
    """安全只读解析 RSS 2.0 / Atom 订阅源，提取前 N 条标题与链接。"""
    clean = str(xml_text or "").strip()
    if not clean:
        return []
    try:
        root = ET.fromstring(clean)
    except Exception:
        return []
    items_out: list[dict[str, str]] = []
    # RSS 2.0 <item>
    for item in root.findall(".//item"):
        title = " ".join((item.findtext("title") or "").split())[:90]
        link = (item.findtext("link") or "").strip()[:300]
        if title:
            items_out.append({"title": title, "link": link})
            if len(items_out) >= limit:
                return items_out
    # Atom <entry>
    for entry in root.iter():
        tag = entry.tag.rsplit("}", 1)[-1].lower()
        if tag != "entry":
            continue
        title = ""
        link = ""
        for child in entry:
            ctag = child.tag.rsplit("}", 1)[-1].lower()
            if ctag == "title" and child.text:
                title = " ".join(child.text.split())[:90]
            elif ctag == "link":
                href = str(child.attrib.get("href") or (child.text or "")).strip()[:300]
                if href:
                    link = href
        if title:
            items_out.append({"title": title, "link": link})
            if len(items_out) >= limit:
                return items_out
    return items_out


async def fetch_rss_digest(
    rss_url: str,
    *,
    cache_ttl_sec: float = DEFAULT_CACHE_TTL_SEC,
    now_ts: float | None = None,
    force_refresh: bool = False,
    http_get: Any = None,
    timeout_sec: float = 8.0,
) -> dict[str, Any]:
    now = time.time() if now_ts is None else float(now_ts)
    target = str(rss_url or "").strip()
    if not re.match(r"^https?://", target, re.I):
        return {"ok": False, "human_note": _HUMANIZED_ERROR, "error": "RSS 订阅地址必须以 http:// 或 https:// 开头"}

    ttl = max(0.0, min(3600.0, float(cache_ttl_sec or 0.0)))
    ckey = _cache_key("rss", target, "feed")
    if ttl > 0.0 and not force_refresh:
        hit = _cache_get(ckey, now)
        if hit is not None:
            return hit

    try:
        if http_get is not None:
            raw_xml = await asyncio.wait_for(http_get(target), timeout=timeout_sec)
            xml_str = raw_xml if isinstance(raw_xml, str) else str(raw_xml or "")
        else:
            async with httpx.AsyncClient(timeout=timeout_sec, follow_redirects=True) as client:
                resp = await client.get(target, headers={"user-agent": "NookiTown/1.0 (+readonly-rss)"})
                resp.raise_for_status()
                xml_str = resp.text[:256 * 1024]
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "human_note": _HUMANIZED_ERROR, "error": str(exc)[:120]}

    entries = _parse_rss_xml(xml_str, limit=3)
    if not entries:
        return {"ok": False, "human_note": "订阅源今天好像还没更新内容，过会儿再来看看。", "error": "未解析到有效 RSS/Atom 条目"}
    first = entries[0]
    text = " / ".join(e["title"] for e in entries[:2])
    out = {
        "ok": True,
        "text": text[:240],
        "entries": entries,
        "artifact_ref": first.get("link") or target,
        "cached": False,
    }
    if ttl > 0.0:
        _cache_put(ckey, out, ttl, now)
    return out


def list_landmark_bindings(config_file: Path | None = None) -> list[dict[str, Any]]:
    """返回 3 大地标建筑的只读数据源绑定配置与实时健康态。"""
    raw = _read_config_raw(config_file)
    saved_map = raw.get("bindings") if isinstance(raw.get("bindings"), dict) else {}
    out: list[dict[str, Any]] = []
    with _LOCK:
        health_snap = {k: dict(v) for k, v in _BINDING_HEALTH.items()}
    for meta in LANDMARK_DEFAULTS:
        bid = meta["building_id"]
        cfg = saved_map.get(bid) if isinstance(saved_map.get(bid), dict) else {}
        mode = str(cfg.get("mode") or "builtin").strip().lower()
        if mode not in {"builtin", "rss", "mcp"}:
            mode = "builtin"
        enabled = bool(cfg.get("enabled", True))
        rss_url = str(cfg.get("rss_url") or "").strip()[:500]
        mcp_server_id = str(cfg.get("mcp_server_id") or "").strip()[:48]
        mcp_tool = str(cfg.get("mcp_tool") or "").strip()[:64]
        try:
            ttl_min = max(1, min(60, int(cfg.get("cache_ttl_min") or meta["default_ttl_min"])))
        except (TypeError, ValueError):
            ttl_min = int(meta["default_ttl_min"])

        if not enabled:
            src_label = "已暂停外部绑定（回落内置）"
        elif mode == "mcp" and mcp_server_id and mcp_tool:
            src_label = f"只读 MCP · {mcp_server_id}/{mcp_tool}"
        elif mode == "rss" and rss_url:
            src_label = f"只读 RSS · {re.sub(r'^https?://', '', rss_url)[:32]}"
        else:
            mode = "builtin"
            src_label = meta["default_source_label"]

        h = health_snap.get(bid) or {}
        status = str(h.get("status") or ("idle" if enabled else "disabled"))
        out.append(
            {
                "building_id": bid,
                "building_name": meta["building_name"],
                "icon": meta["icon"],
                "desc": meta["desc"],
                "mode": mode,
                "enabled": enabled,
                "rss_url": rss_url,
                "mcp_server_id": mcp_server_id,
                "mcp_tool": mcp_tool,
                "cache_ttl_min": ttl_min,
                "source_label": src_label,
                "health_status": status,
                "last_sync_ts": float(h.get("last_sync_ts") or 0.0),
                "last_ok_ts": float(h.get("last_ok_ts") or 0.0),
                "cached": bool(h.get("cached")),
                "preview_text": str(h.get("preview_text") or ""),
                "last_error": str(h.get("last_error") or ""),
            }
        )
    return out


def save_landmark_binding(
    building_id: str,
    patch: dict[str, Any],
    *,
    config_file: Path | None = None,
) -> tuple[bool, str, dict[str, Any]]:
    bid = str(building_id or "").strip()
    if bid not in LANDMARK_BY_ID:
        return False, f"不支持的地标建筑插座：{bid}", {}
    if not isinstance(patch, dict):
        return False, "绑定配置必须是对象", {}
    mode = str(patch.get("mode") or "builtin").strip().lower()
    if mode not in {"builtin", "rss", "mcp"}:
        return False, "数据源模式仅支持 builtin / rss / mcp", {}
    enabled = bool(patch.get("enabled", True))
    rss_url = str(patch.get("rss_url") or "").strip()[:500]
    mcp_server_id = re.sub(r"[^a-zA-Z0-9_-]", "", str(patch.get("mcp_server_id") or ""))[:48]
    mcp_tool = str(patch.get("mcp_tool") or "").strip()[:64]
    if mode == "rss" and rss_url and not re.match(r"^https?://", rss_url, re.I):
        return False, "RSS 地址必须以 http:// 或 https:// 开头", {}
    if mode == "mcp" and mcp_tool and _MUTATING_TOOL_RE.search(mcp_tool):
        return False, f"工具 {mcp_tool} 命中只读拦截规则，禁止绑定写/执行类工具", {}
    try:
        ttl_min = max(1, min(60, int(patch.get("cache_ttl_min") or LANDMARK_BY_ID[bid]["default_ttl_min"])))
    except (TypeError, ValueError):
        ttl_min = int(LANDMARK_BY_ID[bid]["default_ttl_min"])

    raw = _read_config_raw(config_file)
    bindings = dict(raw.get("bindings") or {})
    bindings[bid] = {
        "mode": mode,
        "enabled": enabled,
        "rss_url": rss_url,
        "mcp_server_id": mcp_server_id,
        "mcp_tool": mcp_tool,
        "cache_ttl_min": ttl_min,
    }
    raw["bindings"] = bindings
    _write_config_raw(raw, config_file)
    with _LOCK:
        _BINDING_HEALTH.pop(bid, None)
    updated = next((b for b in list_landmark_bindings(config_file) if b["building_id"] == bid), {})
    return True, "", updated


def _read_builtin_post_office(now_ts: float) -> dict[str, Any]:
    """直连项目内 todos + countdown 只读视图（带临时测试库隔离，避免测试误读真实日程）。"""
    from . import countdown, life_world, todos

    try:
        db_parent = life_world.DB_PATH.resolve().parent
        data_root = config.DATA_DIR.resolve()
        todo_isolated = todos.FILE.resolve().parent != data_root
        cd_isolated = countdown.FILE.resolve().parent != data_root
        in_temp_db = db_parent != data_root
    except Exception:
        in_temp_db = False
        todo_isolated = False
        cd_isolated = False

    pending_todos: list[dict[str, Any]] = []
    upcoming_cds: list[dict[str, Any]] = []
    today = date.fromtimestamp(float(now_ts or time.time()))

    if (not in_temp_db) or todo_isolated:
        try:
            for item in todos.items(include_done=False):
                if isinstance(item, dict) and str(item.get("text") or "").strip():
                    pending_todos.append(
                        {
                            "text": str(item.get("text") or "").strip()[:60],
                            "due": str(item.get("due") or "").strip(),
                        }
                    )
        except Exception:
            pending_todos = []

    if (not in_temp_db) or cd_isolated:
        try:
            for item in countdown.items():
                if not isinstance(item, dict) or not str(item.get("name") or "").strip():
                    continue
                left = int(countdown.days_left(item, today=today))
                if 0 <= left <= 30:
                    upcoming_cds.append(
                        {
                            "name": str(item.get("name") or "").strip()[:36],
                            "days_left": left,
                            "desc": countdown.describe(item, today=today)[:72],
                        }
                    )
        except Exception:
            upcoming_cds = []

    parts: list[str] = []
    if upcoming_cds:
        top_cd = upcoming_cds[0]
        when = "就是今天" if top_cd["days_left"] == 0 else f"还有 {top_cd['days_left']} 天"
        parts.append(f"倒数日「{top_cd['name']}」{when}")
    if pending_todos:
        top_td = pending_todos[0]
        due_part = f"（截止 {top_td['due']}）" if top_td["due"] else ""
        extra = f"等 {len(pending_todos)} 项待办" if len(pending_todos) > 1 else ""
        parts.append(f"待办「{top_td['text'][:24]}」{due_part}{extra}")

    if parts:
        text = "；".join(parts)
    else:
        text = "信箱里暂时没有快到期的待办或倒数日，最近节奏挺从容。"
    return {
        "ok": True,
        "source_mode": "builtin",
        "source_label": LANDMARK_BY_ID["town:post_office"]["default_source_label"],
        "text": text,
        "todos": pending_todos[:5],
        "countdowns": upcoming_cds[:3],
        "artifact_ref": "",
        "cached": False,
    }


def _read_builtin_library() -> dict[str, Any]:
    from . import life_world_objects

    reader = life_world_objects.DeskReaderObject()
    files = reader._safe_files()
    if files:
        names = [f.stem[:20] for f in files[:3]]
        return {
            "ok": True,
            "source_mode": "builtin",
            "source_label": LANDMARK_BY_ID["library:reading_desk"]["default_source_label"],
            "text": f"书桌上现有 {len(files)} 份本地书稿：《{'》《'.join(names)}》",
            "artifact_ref": f"her_desk://{files[0].name}",
            "cached": False,
        }
    return {
        "ok": True,
        "source_mode": "builtin",
        "source_label": LANDMARK_BY_ID["library:reading_desk"]["default_source_label"],
        "text": "书架目录整齐归档中，随时可在 data/her_desk 放入 .md/.txt 书稿或绑定只读 RSS/MCP。",
        "artifact_ref": "",
        "cached": False,
    }


def _read_builtin_vinyl() -> dict[str, Any]:
    try:
        from . import surf

        items = surf.list_items(limit=3) if hasattr(surf, "list_items") else []
        for it in items or ():
            if isinstance(it, dict) and str(it.get("title") or "").strip():
                title = str(it.get("title") or "").strip()[:60]
                return {
                    "ok": True,
                    "source_mode": "builtin",
                    "source_label": LANDMARK_BY_ID["town:vinyl_kiosk"]["default_source_label"],
                    "text": f"冲浪频道最新话题：《{title}》",
                    "artifact_ref": str(it.get("url") or "")[:300],
                    "cached": False,
                }
    except Exception:
        pass
    return {
        "ok": True,
        "source_mode": "builtin",
        "source_label": LANDMARK_BY_ID["town:vinyl_kiosk"]["default_source_label"],
        "text": "黑胶唱片亭正在按窗外实况天气自动切换应景唱片，也可绑定播客/资讯 RSS。",
        "artifact_ref": "",
        "cached": False,
    }


async def fetch_landmark_source(
    building_id: str,
    *,
    now_ts: float | None = None,
    force_refresh: bool = False,
    config_file: Path | None = None,
    http_get: Any = None,
    http_post: Any = None,
) -> dict[str, Any]:
    """统一拉取指定地标建筑的只读实源（带 TTL 缓存、健康态记录与失败拟人化降级）。"""
    bid = str(building_id or "").strip()
    if bid not in LANDMARK_BY_ID:
        return {"ok": False, "human_note": _HUMANIZED_ERROR, "error": f"未知地标建筑：{bid}"}
    now = time.time() if now_ts is None else float(now_ts)
    binding = next((b for b in list_landmark_bindings(config_file) if b["building_id"] == bid), None)
    mode = str((binding or {}).get("mode") or "builtin")
    enabled = bool((binding or {}).get("enabled", True))
    ttl_sec = float((binding or {}).get("cache_ttl_min") or 15) * 60.0

    # External MCP binding
    if enabled and mode == "mcp" and binding and binding.get("mcp_server_id") and binding.get("mcp_tool"):
        res = await call_tool(
            binding["mcp_server_id"],
            binding["mcp_tool"],
            {},
            config_file=config_file,
            http_post=http_post,
            now_ts=now,
            cache_ttl_sec=ttl_sec,
            force_refresh=force_refresh,
        )
        if res.get("ok"):
            _record_health(
                bid,
                status="ok",
                now_ts=now,
                preview_text=str(res.get("text") or ""),
                cached=bool(res.get("cached")),
                source_label=binding["source_label"],
            )
            return {
                **res,
                "source_mode": "mcp",
                "source_label": binding["source_label"],
                "degraded": False,
            }
        _record_health(
            bid,
            status="degraded",
            now_ts=now,
            error=str(res.get("error") or "MCP 调用失败"),
            source_label=binding["source_label"],
        )
        return {
            "ok": False,
            "degraded": True,
            "source_mode": "mcp",
            "source_label": binding["source_label"],
            "human_note": str(res.get("human_note") or _HUMANIZED_ERROR),
            "error": str(res.get("error") or "MCP 调用失败"),
            "text": "",
            "artifact_ref": "",
        }

    # External Read-Only RSS/Atom binding
    if enabled and mode == "rss" and binding and binding.get("rss_url"):
        res = await fetch_rss_digest(
            binding["rss_url"],
            cache_ttl_sec=ttl_sec,
            now_ts=now,
            force_refresh=force_refresh,
            http_get=http_get,
        )
        if res.get("ok"):
            _record_health(
                bid,
                status="ok",
                now_ts=now,
                preview_text=str(res.get("text") or ""),
                cached=bool(res.get("cached")),
                source_label=binding["source_label"],
            )
            return {
                **res,
                "source_mode": "rss",
                "source_label": binding["source_label"],
                "degraded": False,
            }
        _record_health(
            bid,
            status="degraded",
            now_ts=now,
            error=str(res.get("error") or "RSS 拉取失败"),
            source_label=binding["source_label"],
        )
        return {
            "ok": False,
            "degraded": True,
            "source_mode": "rss",
            "source_label": binding["source_label"],
            "human_note": str(res.get("human_note") or _HUMANIZED_ERROR),
            "error": str(res.get("error") or "RSS 拉取失败"),
            "text": "",
            "artifact_ref": "",
        }

    # Built-in zero-config real source
    if bid == "town:post_office":
        res = _read_builtin_post_office(now)
    elif bid == "library:reading_desk":
        res = _read_builtin_library()
    else:
        res = _read_builtin_vinyl()
    _record_health(
        bid,
        status="ok",
        now_ts=now,
        preview_text=str(res.get("text") or ""),
        cached=False,
        source_label=str(res.get("source_label") or ""),
    )
    res["degraded"] = False
    return res
