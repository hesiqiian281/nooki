"""冲浪播报：全网热点 + 个人订阅聚合、兴趣加权、按需人设点评与空闲主动分享。

设计原则：
1. 拉取热点零 LLM Token：使用公开免鉴权 RSS / JSON 源 + 现有 `core.feed` 手动订阅，支持用户自定义主题与源。
2. 按需点评省 Token：列表默认不批量调模型；用户点击单条「让 TA 点评」才调用一次大模型，并按人设 ID 缓存。
3. 空闲有真实经历：后台低频冲浪选中高分未读条目，由角色本人写一句点评并记入 `core.life`（「她的一天」），
   再决定是否携带可点击跳转卡片主动分享到聊天。
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
import hashlib
import html as html_mod
import ipaddress
import json
import re
import socket
import ssl
import time
import uuid
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

try:
    from defusedxml import ElementTree as ET
    _SAFE_XML = True
except ImportError:
    import xml.etree.ElementTree as ET
    _SAFE_XML = False

import httpx
from nonebot.log import logger

from . import config, deepseek, feed, jsonstore, life, memory, personas

FILE = config.DATA_DIR / "surf.json"
MAX_ITEMS = 160
RETENTION_DAYS = 7
FETCH_TIMEOUT = 8.0
SOURCE_FETCH_BUDGET_SEC = 9.0
DNS_CHECK_TIMEOUT_SEC = 3.5
MAX_FETCH_BYTES = 2 * 1024 * 1024
AUTO_REFRESH_STALE_SEC = 1800
_SHARED_SSL_CTX: ssl.SSLContext | None = None
_LOCAL_TZ = datetime.now().astimezone().tzinfo or timezone(timedelta(hours=8))

_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)

_TAG_RE = re.compile(r"<[^>]+>")
_WS_RE = re.compile(r"\s+")
_TRACKING_PARAMS = {
    "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
    "spm", "spm_id_from", "from", "ref", "source", "vd_source",
}

TOPIC_CATALOG: tuple[dict[str, Any], ...] = (
    {
        "id": "ai",
        "label": "人工智能",
        "keywords": ("ai", "llm", "gpt", "claude", "gemini", "deepseek", "openai", "anthropic",
                     "agent", "mcp", "大模型", "人工智能", "智能体", "算力", "多模态", "机器学习"),
    },
    {
        "id": "tech",
        "label": "科技互联网",
        "keywords": ("科技", "互联网", "软件", "开源", "融资", "发布", "创业", "模型", "苹果",
                     "微软", "谷歌", "腾讯", "阿里", "字节", "小米", "华为", "cloud", "tech"),
    },
    {
        "id": "hardware",
        "label": "数码硬件",
        "keywords": ("硬件", "芯片", "显卡", "gpu", "cpu", "手机", "耳机", "oled", "笔记本",
                     "电池", "相机", "屏幕", "显示器", "nvidia", "amd", "intel", "数码", "外设"),
    },
    {
        "id": "dev",
        "label": "编程开发",
        "keywords": ("github", "python", "rust", "typescript", "javascript", "linux", "docker",
                     "electron", "react", "vue", "api", "代码", "编程", "架构", "调试", "前端", "后端"),
    },
    {
        "id": "acg",
        "label": "游戏与二次元",
        "keywords": ("游戏", "steam", "switch", "ps5", "独立游戏", "二次元", "动画", "番剧",
                     "崩坏", "原神", "黑塔", "像素", "rpg", "gal", "声优", "漫画", "手游"),
    },
    {
        "id": "hot",
        "label": "综合热榜",
        "keywords": ("热榜", "热门", "热搜", "社会", "生活", "热议", "趣闻", "科普"),
    },
    {
        "id": "science",
        "label": "科学前沿",
        "keywords": ("科学", "航天", "量子", "物理", "生物", "论文", "nasa", "天文", "医学", "研究"),
    },
    {
        "id": "finance",
        "label": "财经商业",
        "keywords": ("财经", "估值", "融资", "市场", "商业", "股价", "消费", "经济", "ipo"),
    },
)
_TOPIC_MAP = {t["id"]: t for t in TOPIC_CATALOG}

SOURCE_CATALOG: tuple[dict[str, Any], ...] = (
    {
        "id": "ithome",
        "name": "IT之家",
        "badge": "IT",
        "tone": "crimson",
        "kind": "rss",
        "url": "https://www.ithome.com/rss/",
        "topics": ("tech", "hardware", "ai"),
        "default_enabled": True,
    },
    {
        "id": "sspai",
        "name": "少数派",
        "badge": "派",
        "tone": "rose",
        "kind": "rss",
        "url": "https://sspai.com/feed",
        "topics": ("tech", "hardware", "ai"),
        "default_enabled": True,
    },
    {
        "id": "ifanr",
        "name": "爱范儿",
        "badge": "爱",
        "tone": "amber",
        "kind": "rss",
        "url": "https://www.ifanr.com/feed",
        "topics": ("ai", "tech", "hardware", "finance"),
        "default_enabled": True,
    },
    {
        "id": "v2ex",
        "name": "V2EX 热门",
        "badge": "V2",
        "tone": "slate",
        "kind": "v2ex",
        "url": "https://www.v2ex.com/api/topics/hot.json",
        "topics": ("dev", "tech", "hot"),
        "default_enabled": True,
    },
    {
        "id": "hn",
        "name": "Hacker News",
        "badge": "HN",
        "tone": "orange",
        "kind": "hn",
        "url": "https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=15",
        "topics": ("ai", "dev", "science"),
        "default_enabled": True,
    },
    {
        "id": "bilibili_hot",
        "name": "B站热门",
        "badge": "B站",
        "tone": "pink",
        "kind": "bilibili",
        "url": "https://api.bilibili.com/x/web-interface/popular?ps=15&pn=1",
        "topics": ("hot", "acg", "tech"),
        "default_enabled": True,
    },
    {
        "id": "gcores",
        "name": "机核",
        "badge": "核",
        "tone": "teal",
        "kind": "rss",
        "url": "https://www.gcores.com/rss",
        "topics": ("acg", "tech"),
        "default_enabled": False,
    },
    {
        "id": "solidot",
        "name": "Solidot",
        "badge": "SD",
        "tone": "indigo",
        "kind": "rss",
        "url": "https://www.solidot.org/index.rss",
        "topics": ("dev", "science", "tech"),
        "default_enabled": False,
    },
)
_SOURCE_MAP = {s["id"]: s for s in SOURCE_CATALOG}

DEFAULT_SETTINGS: dict[str, Any] = {
    "topics": ["ai", "tech", "dev", "hot"],
    "sources": [s["id"] for s in SOURCE_CATALOG if s["default_enabled"]],
    "custom_keywords": [],
    "custom_feeds": [],
    "use_memory_interests": True,
    "auto_surf_enabled": True,
    "auto_surf_interval_min": 120,
    "auto_proactive_share": True,
    "quiet_hours": "00:00-08:00",
    "max_daily_proactive": 3,
}

_STOP_MEMORY_WORDS = {
    "用户", "喜欢", "讨厌", "每天", "经常", "习惯", "希望", "自己", "什么", "东西",
    "时候", "这个", "那个", "觉得", "可以", "还是", "不要", "没有", "已经", "工作",
    "电脑", "桌面", "应用", "系统", "文件", "鲸鱼娘", "助手", "今天", "昨天", "明天",
}
_MEM_ZH_RE = re.compile(r"[\u4e00-\u9fff]{2,8}")
_MEM_EN_RE = re.compile(r"[A-Za-z][A-Za-z0-9._-]{1,15}")

_cache: dict[str, Any] | None = None


def reload() -> None:
    global _cache
    _cache = None


def _clean_text(raw: Any, limit: int = 240) -> str:
    txt = str(raw or "")
    txt = _TAG_RE.sub(" ", txt)
    txt = html_mod.unescape(txt)
    txt = _WS_RE.sub(" ", txt).strip()
    return txt[:limit]


def _canonical_url(raw: str) -> str:
    u = feed.clean_url(raw)
    if not u:
        return ""
    try:
        sp = urlsplit(u)
        q = [(k, v) for k, v in parse_qsl(sp.query, keep_blank_values=False) if k.lower() not in _TRACKING_PARAMS]
        norm = urlunsplit((sp.scheme.lower(), sp.netloc.lower(), sp.path or "/", urlencode(q), ""))
        return norm[:500]
    except Exception:
        return u[:500]


def _item_id_for_url(url: str) -> str:
    return "s_" + hashlib.sha1(url.encode("utf-8")).hexdigest()[:12]


def _parse_ts(raw: Any, fallback_ts: float) -> float:
    if isinstance(raw, (int, float)) and raw > 0:
        val = float(raw)
        if val > 1e12:
            val /= 1000.0
        return val
    text = str(raw or "").strip()
    if not text:
        return fallback_ts
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=_LOCAL_TZ)
        return dt.timestamp()
    except ValueError:
        pass
    try:
        dt = parsedate_to_datetime(text)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=_LOCAL_TZ)
        return dt.timestamp()
    except Exception:
        return fallback_ts


def _day_str(ts: float) -> str:
    try:
        return datetime.fromtimestamp(ts).date().isoformat()
    except Exception:
        return datetime.now().date().isoformat()


def _normalize_settings(raw: Any) -> dict[str, Any]:
    src = raw if isinstance(raw, dict) else {}
    topics = [str(t) for t in (src.get("topics") if isinstance(src.get("topics"), list) else DEFAULT_SETTINGS["topics"]) if str(t) in _TOPIC_MAP]
    if "topics" not in src and not topics:
        topics = list(DEFAULT_SETTINGS["topics"])
    sources_in = src.get("sources") if isinstance(src.get("sources"), list) else DEFAULT_SETTINGS["sources"]
    sources: list[str] = []
    for raw_sid in sources_in:
        sid = "ifanr" if str(raw_sid) == "36kr" else str(raw_sid)
        if sid in _SOURCE_MAP and sid not in sources:
            sources.append(sid)

    kw_raw = src.get("custom_keywords")
    if isinstance(kw_raw, str):
        kw_list = [k.strip() for k in re.split(r"[,，;\n]+", kw_raw)]
    elif isinstance(kw_raw, list):
        kw_list = [str(k).strip() for k in kw_raw]
    else:
        kw_list = []
    custom_keywords = []
    for k in kw_list:
        clean = _clean_text(k, 24)
        if clean and clean not in custom_keywords:
            custom_keywords.append(clean)
        if len(custom_keywords) >= 24:
            break

    custom_feeds = []
    seen_feed_urls: set[str] = set()
    for row in (src.get("custom_feeds") if isinstance(src.get("custom_feeds"), list) else []):
        if not isinstance(row, dict):
            continue
        u = _canonical_url(str(row.get("url") or ""))
        if not u or u in seen_feed_urls:
            continue
        seen_feed_urls.add(u)
        name = _clean_text(row.get("name") or "", 32) or (urlsplit(u).hostname or "自定义订阅")
        fid = str(row.get("id") or "") or ("cf_" + hashlib.sha1(u.encode("utf-8")).hexdigest()[:8])
        custom_feeds.append({"id": fid, "name": name, "url": u})
        if len(custom_feeds) >= 12:
            break

    try:
        interval = max(30, min(720, int(src.get("auto_surf_interval_min", DEFAULT_SETTINGS["auto_surf_interval_min"]))))
    except (TypeError, ValueError):
        interval = DEFAULT_SETTINGS["auto_surf_interval_min"]

    try:
        max_daily = max(1, min(10, int(src.get("max_daily_proactive", DEFAULT_SETTINGS["max_daily_proactive"]))))
    except (TypeError, ValueError):
        max_daily = DEFAULT_SETTINGS["max_daily_proactive"]

    qh = str(src.get("quiet_hours") if src.get("quiet_hours") is not None else DEFAULT_SETTINGS["quiet_hours"]).strip()[:16]
    if qh and not re.fullmatch(r"\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}", qh):
        qh = DEFAULT_SETTINGS["quiet_hours"]

    return {
        "topics": topics,
        "sources": sources,
        "custom_keywords": custom_keywords,
        "custom_feeds": custom_feeds,
        "use_memory_interests": bool(src.get("use_memory_interests", True)),
        "auto_surf_enabled": bool(src.get("auto_surf_enabled", True)),
        "auto_surf_interval_min": interval,
        "auto_proactive_share": bool(src.get("auto_proactive_share", True)),
        "quiet_hours": qh,
        "max_daily_proactive": max_daily,
    }


def _load() -> dict[str, Any]:
    global _cache
    if _cache is not None:
        return _cache
    raw = jsonstore.load(FILE, {})
    data = raw if isinstance(raw, dict) else {}
    data["settings"] = _normalize_settings(data.get("settings"))
    data["items"] = [it for it in (data.get("items") or []) if isinstance(it, dict) and it.get("id") and it.get("url")]
    try:
        data["issue_number"] = max(1, int(data.get("issue_number") or 1))
    except (TypeError, ValueError):
        data["issue_number"] = 1
    data["issue_date"] = str(data.get("issue_date") or "")
    auto_state = data.get("auto_state")
    data["auto_state"] = auto_state if isinstance(auto_state, dict) else {}
    data["auto_state"].setdefault("last_refresh_ts", 0.0)
    data["auto_state"].setdefault("last_auto_surf_ts", 0.0)
    if not isinstance(data["auto_state"].get("daily_share_counts"), dict):
        data["auto_state"]["daily_share_counts"] = {}
    if not isinstance(data["auto_state"].get("source_status"), dict):
        data["auto_state"]["source_status"] = {}
    _cache = data
    return _cache


def _save() -> None:
    data = _load()
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    jsonstore.dump(FILE, data, indent=2)


def _prune_items_locked(data: dict[str, Any], now_ts: float) -> None:
    cutoff = now_ts - RETENTION_DAYS * 86400
    kept = [it for it in data["items"] if float(it.get("published_ts") or it.get("fetched_ts") or now_ts) >= cutoff]

    def _fresh_key(it: dict[str, Any]) -> tuple[str, float, float]:
        return (str(it.get("published_day") or ""), float(it.get("published_ts") or 0.0), float(it.get("score") or 0.0))

    def _rank_key(it: dict[str, Any]) -> tuple[str, float, float]:
        return (str(it.get("published_day") or ""), float(it.get("score") or 0.0), float(it.get("published_ts") or 0.0))

    by_src: dict[str, list[dict[str, Any]]] = {}
    for it in kept:
        by_src.setdefault(str(it.get("source_id") or "custom"), []).append(it)

    selected: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    per_src_quota = max(6, min(14, (MAX_ITEMS * 6) // (10 * max(1, len(by_src)))))
    for rows in by_src.values():
        rows.sort(key=_fresh_key, reverse=True)
        for it in rows[:per_src_quota]:
            iid = str(it.get("id") or "")
            if iid and iid not in seen_ids:
                selected.append(it)
                seen_ids.add(iid)

    engaged = [
        it for it in kept
        if str(it.get("id") or "") not in seen_ids
        and (bool(it.get("comments")) or bool(it.get("threads")) or bool(it.get("ai_summary")))
    ]
    engaged.sort(key=_rank_key, reverse=True)
    for it in engaged[:40]:
        if len(selected) >= MAX_ITEMS:
            break
        iid = str(it.get("id") or "")
        if iid and iid not in seen_ids:
            selected.append(it)
            seen_ids.add(iid)

    remaining = [it for it in kept if str(it.get("id") or "") not in seen_ids]
    remaining.sort(key=_rank_key, reverse=True)
    for it in remaining:
        if len(selected) >= MAX_ITEMS:
            break
        selected.append(it)

    selected.sort(key=_rank_key, reverse=True)
    data["items"] = selected[:MAX_ITEMS]


def _xml_text(node: Any, *names: str) -> str:
    if node is None:
        return ""
    for ch in node:
        tag = ch.tag.split("}", 1)[-1].lower()
        if tag in names:
            if ch.text and ch.text.strip():
                return ch.text.strip()
            href = ch.attrib.get("href")
            if href:
                return href.strip()
    return ""


def _xml_link(node: Any) -> str:
    if node is None:
        return ""
    for ch in node:
        tag = ch.tag.split("}", 1)[-1].lower()
        if tag == "link":
            href = (ch.attrib.get("href") or "").strip()
            rel = (ch.attrib.get("rel") or "alternate").strip().lower()
            if href and rel in ("alternate", ""):
                return href
            if ch.text and ch.text.strip():
                return ch.text.strip()
    return _xml_text(node, "guid", "id")


def parse_rss_or_atom(xml_text: str, source_meta: dict[str, Any], *, now_ts: float | None = None) -> list[dict[str, Any]]:
    raw = str(xml_text or "").strip()
    if not raw:
        return []
    if not _SAFE_XML and re.search(r"<!\s*(?:DOCTYPE|ENTITY)\b", raw, re.I):
        logger.warning("拒绝含 DOCTYPE/ENTITY 的 XML 源: {}", source_meta.get("name"))
        return []
    now = time.time() if now_ts is None else float(now_ts)
    try:
        root = ET.fromstring(raw.lstrip("\ufeff"))
    except Exception:
        return []

    out: list[dict[str, Any]] = []
    tag_name = root.tag.split("}", 1)[-1].lower()
    nodes = []
    if tag_name == "rss" or tag_name == "rdf":
        nodes = [el for el in root.iter() if el.tag.split("}", 1)[-1].lower() == "item"]
    elif tag_name == "feed":
        nodes = [el for el in root if el.tag.split("}", 1)[-1].lower() == "entry"]
    else:
        nodes = [el for el in root.iter() if el.tag.split("}", 1)[-1].lower() in ("item", "entry")]

    for node in nodes[:25]:
        title = _clean_text(_xml_text(node, "title"), 140)
        link = _canonical_url(_xml_link(node))
        if not title or not link:
            continue
        desc = _xml_text(node, "description", "summary", "content", "encoded")
        summary = _clean_text(desc, 240)
        pub_raw = _xml_text(node, "pubdate", "published", "updated", "date")
        pub_ts = _parse_ts(pub_raw, now)
        out.append(_make_raw_item(title=title, url=link, summary=summary, published_ts=pub_ts, source_meta=source_meta))
    return out


def parse_v2ex_json(data: Any, source_meta: dict[str, Any], *, now_ts: float | None = None) -> list[dict[str, Any]]:
    if not isinstance(data, list):
        return []
    now = time.time() if now_ts is None else float(now_ts)
    out: list[dict[str, Any]] = []
    for row in data[:20]:
        if not isinstance(row, dict):
            continue
        title = _clean_text(row.get("title") or "", 140)
        link = _canonical_url(row.get("url") or f"https://www.v2ex.com/t/{row.get('id') or ''}")
        if not title or not link:
            continue
        summary = _clean_text(row.get("content") or "", 240)
        node_title = _clean_text((row.get("node") or {}).get("title") or "", 24)
        if node_title and node_title not in summary:
            summary = f"[{node_title}] {summary}".strip()
        pub_ts = _parse_ts(row.get("last_modified") or row.get("created"), now)
        out.append(_make_raw_item(title=title, url=link, summary=summary, published_ts=pub_ts, source_meta=source_meta, ext_id=str(row.get("id") or "")))
    return out


def parse_hn_json(data: Any, source_meta: dict[str, Any], *, now_ts: float | None = None) -> list[dict[str, Any]]:
    hits = data.get("hits") if isinstance(data, dict) else None
    if not isinstance(hits, list):
        return []
    now = time.time() if now_ts is None else float(now_ts)
    out: list[dict[str, Any]] = []
    for row in hits[:20]:
        if not isinstance(row, dict):
            continue
        title = _clean_text(row.get("title") or "", 140)
        oid = str(row.get("objectID") or "").strip()
        raw_url = row.get("url") or (f"https://news.ycombinator.com/item?id={oid}" if oid else "")
        link = _canonical_url(raw_url)
        if not title or not link:
            continue
        points = int(row.get("points") or 0)
        comments_n = int(row.get("num_comments") or 0)
        story = _clean_text(row.get("story_text") or "", 180)
        meta_line = f"{points} 赞 · {comments_n} 评论" if (points or comments_n) else "Hacker News 首页"
        summary = f"{meta_line}。{story}".strip("。") if story else meta_line
        pub_ts = _parse_ts(row.get("created_at_i") or row.get("created_at"), now)
        out.append(_make_raw_item(title=title, url=link, summary=summary[:240], published_ts=pub_ts, source_meta=source_meta, ext_id=oid))
    return out


def parse_bilibili_json(data: Any, source_meta: dict[str, Any], *, now_ts: float | None = None) -> list[dict[str, Any]]:
    rows = ((data.get("data") or {}).get("list")) if isinstance(data, dict) else None
    if not isinstance(rows, list):
        return []
    now = time.time() if now_ts is None else float(now_ts)
    out: list[dict[str, Any]] = []
    for row in rows[:20]:
        if not isinstance(row, dict):
            continue
        title = _clean_text(row.get("title") or "", 140)
        bvid = str(row.get("bvid") or "").strip()
        raw_url = row.get("short_link_v2") or (f"https://www.bilibili.com/video/{bvid}" if bvid else "")
        link = _canonical_url(raw_url)
        if not title or not link:
            continue
        author = _clean_text((row.get("owner") or {}).get("name") or "", 28)
        tname = _clean_text(row.get("tname") or "", 24)
        desc = _clean_text(row.get("desc") or ((row.get("rcmd_reason") or {}).get("content") or ""), 170)
        prefix = " · ".join(p for p in (tname, author) if p)
        summary = f"{prefix}：{desc}" if (prefix and desc) else (desc or prefix or "B站当前热门视频")
        pub_ts = _parse_ts(row.get("pubdate"), now)
        out.append(_make_raw_item(title=title, url=link, summary=summary[:240], published_ts=pub_ts, source_meta=source_meta, ext_id=str(row.get("aid") or "")))
    return out


def _make_raw_item(*, title: str, url: str, summary: str, published_ts: float, source_meta: dict[str, Any], ext_id: str = "") -> dict[str, Any]:
    return {
        "id": _item_id_for_url(url),
        "ext_id": str(ext_id or "")[:64],
        "title": title[:140],
        "url": url,
        "summary": summary[:240],
        "source_id": str(source_meta.get("id") or "custom"),
        "source_name": str(source_meta.get("name") or "订阅源")[:32],
        "source_badge": str(source_meta.get("badge") or "订")[:4],
        "source_tone": str(source_meta.get("tone") or "teal"),
        "source_topics": list(source_meta.get("topics") or []),
        "is_user_subscription": bool(source_meta.get("is_user_subscription")),
        "published_ts": float(published_ts),
        "published_day": _day_str(float(published_ts)),
    }


def extract_memory_keywords(scope: str = "", persona_id: str = "") -> list[str]:
    try:
        pname = ""
        if persona_id:
            p = personas.get(persona_id)
            pname = str((p or {}).get("name") or "")
        rows = memory.facts(scope or "", persona=pname if pname else None)
    except Exception:
        return []
    counts: dict[str, int] = {}
    for row in rows[-50:]:
        text = str(row.get("text") or "")
        tags = row.get("tags") if isinstance(row.get("tags"), list) else []
        for tag in tags:
            tok = _clean_text(tag, 16)
            if len(tok) >= 2 and tok not in _STOP_MEMORY_WORDS:
                counts[tok] = counts.get(tok, 0) + 3
        for tok in _MEM_ZH_RE.findall(text):
            if tok not in _STOP_MEMORY_WORDS:
                counts[tok] = counts.get(tok, 0) + 1
        for tok in _MEM_EN_RE.findall(text):
            low = tok.lower()
            if len(low) >= 2 and low not in {"http", "https", "true", "false", "none"}:
                counts[tok] = counts.get(tok, 0) + 1
    ranked = sorted(counts.items(), key=lambda kv: (kv[1], len(kv[0])), reverse=True)
    return [kw for kw, _ in ranked[:16]]


def score_item(
    item: dict[str, Any],
    settings: dict[str, Any],
    memory_keywords: tuple[str, ...] | list[str] = (),
    *,
    now_ts: float | None = None,
) -> tuple[float, list[str], str]:
    now = time.time() if now_ts is None else float(now_ts)
    hay = f"{item.get('title', '')} {item.get('summary', '')}".lower()
    score = 1.0
    matched_topics: list[str] = []
    match_label = ""

    custom_hits = 0
    for kw in settings.get("custom_keywords") or []:
        k_low = str(kw).strip().lower()
        if k_low and k_low in hay:
            if custom_hits < 2:
                score += 4.0
                custom_hits += 1
            if not match_label:
                match_label = f"关注关键词 · {kw}"

    mem_hits = 0
    if settings.get("use_memory_interests", True):
        for kw in memory_keywords or ():
            k_low = str(kw).strip().lower()
            if len(k_low) >= 2 and k_low in hay:
                if mem_hits < 2:
                    score += 3.5
                    mem_hits += 1
                if not match_label:
                    match_label = f"结合你的记忆 · {kw}"

    selected_topics = set(settings.get("topics") or [])
    for tid in selected_topics:
        meta = _TOPIC_MAP.get(tid)
        if not meta:
            continue
        if any(kw in hay for kw in meta["keywords"]):
            score += 3.0
            if tid not in matched_topics:
                matched_topics.append(tid)
            if not match_label:
                match_label = f"你关注{meta['label']}"

    for tid in item.get("source_topics") or ():
        if tid in selected_topics:
            score += 1.5
            if tid not in matched_topics:
                matched_topics.append(tid)
            if not match_label and tid in _TOPIC_MAP:
                match_label = f"你关注{_TOPIC_MAP[tid]['label']}"

    if item.get("is_user_subscription"):
        score += 3.5
        if not match_label:
            match_label = "你的专属订阅"

    if not match_label:
        first_src_topic = next((t for t in (item.get("source_topics") or ()) if t in _TOPIC_MAP), "")
        match_label = _TOPIC_MAP[first_src_topic]["label"] if first_src_topic else "今日热榜"

    age_h = max(0.0, (now - float(item.get("published_ts") or now)) / 3600.0)
    if age_h <= 36.0:
        score += max(0.0, 3.5 * (1.0 - age_h / 36.0))
    else:
        score -= min(5.5, (age_h - 36.0) / 16.0)
    score = max(0.5, score)
    return round(score, 2), matched_topics, match_label


def in_quiet_hours(quiet_spec: str, dt: datetime | None = None) -> bool:
    spec = str(quiet_spec or "").strip()
    if not spec or "-" not in spec:
        return False
    now_dt = dt or datetime.now()
    try:
        a, b = spec.split("-", 1)
        sh, sm = map(int, a.strip().split(":"))
        eh, em = map(int, b.strip().split(":"))
    except ValueError:
        return False
    now_m = now_dt.hour * 60 + now_dt.minute
    start_m = sh * 60 + sm
    end_m = eh * 60 + em
    if start_m == end_m:
        return False
    if start_m < end_m:
        return start_m <= now_m < end_m
    return now_m >= start_m or now_m < end_m


_TUN_FAKE_IP_NETS = (
    ipaddress.ip_network("198.18.0.0/15"),
    ipaddress.ip_network("2001:2::/48"),
)
_BLOCKED_HOSTNAMES = {"localhost", "localhost.localdomain", "metadata.google.internal"}
_BLOCKED_SUFFIXES = (".local", ".internal", ".lan", ".home", ".localhost")
_SCRIPT_STYLE_RE = re.compile(r"<(script|style|noscript)[^>]*>.*?</\1>", re.S | re.I)


def _is_disallowed_surf_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address, *, literal_ip: bool) -> bool:
    if ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_unspecified:
        return True
    if any(ip in net for net in _TUN_FAKE_IP_NETS):
        return literal_ip
    return bool((not ip.is_global) or ip.is_private or ip.is_reserved)


async def _check_surf_url(url: str) -> None:
    """校验热点/RSS URL（阻止内网 SSRF，同时兼容 TUN Fake-IP 虚拟网段域名解析）。"""
    parsed = urlsplit(url)
    host = (parsed.hostname or "").strip().lower()
    if (parsed.scheme not in {"http", "https"} or not host
            or parsed.username or parsed.password):
        raise ValueError("只支持公开的 http(s) 网页地址")
    if parsed.port not in (None, 80, 443, 8080, 8443):
        raise ValueError("不支持这个网页端口")
    if host in _BLOCKED_HOSTNAMES or any(host.endswith(suf) for suf in _BLOCKED_SUFFIXES):
        raise ValueError("拒绝访问本机或内网域名")

    try:
        literal = ipaddress.ip_address(host)
    except ValueError:
        literal = None

    if literal is not None:
        if _is_disallowed_surf_ip(literal, literal_ip=True):
            raise ValueError("拒绝访问内网或保留 IP 地址")
        return

    if "." not in host:
        raise ValueError("拒绝访问单标签内网主机名")

    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    try:
        infos = await asyncio.wait_for(
            asyncio.to_thread(
                socket.getaddrinfo, host, port,
                socket.AF_UNSPEC, socket.SOCK_STREAM,
            ),
            timeout=DNS_CHECK_TIMEOUT_SEC,
        )
    except asyncio.TimeoutError as exc:
        raise ValueError("域名解析超时") from exc
    except OSError as exc:
        raise ValueError("网页地址无法解析") from exc

    addresses = {item[4][0] for item in infos if item[4]}
    if not addresses:
        raise ValueError("网页地址未解析到有效 IP")
    for raw in addresses:
        try:
            ip = ipaddress.ip_address(raw)
        except ValueError as exc:
            raise ValueError("网页地址解析异常") from exc
        if _is_disallowed_surf_ip(ip, literal_ip=False):
            raise ValueError("拒绝访问内网地址")


async def _get_shared_ssl_context() -> ssl.SSLContext:
    global _SHARED_SSL_CTX
    if _SHARED_SSL_CTX is None:
        _SHARED_SSL_CTX = await asyncio.to_thread(ssl.create_default_context)
    return _SHARED_SSL_CTX


async def _create_http_client() -> httpx.AsyncClient:
    ssl_ctx = await _get_shared_ssl_context()
    return httpx.AsyncClient(
        verify=ssl_ctx,
        timeout=httpx.Timeout(connect=4.5, read=6.0, write=4.5, pool=4.5),
        limits=httpx.Limits(max_connections=12, max_keepalive_connections=8),
        follow_redirects=False,
        trust_env=True,
        headers={"User-Agent": _UA, "Accept": "application/json, application/rss+xml, application/xml, text/xml, */*;q=0.8"},
    )


async def _default_http_get(url: str, *, client: httpx.AsyncClient | None = None) -> tuple[int, str, bytes]:
    async def _run_with(active_client: httpx.AsyncClient) -> tuple[int, str, bytes]:
        current = url
        for _ in range(4):
            await _check_surf_url(current)
            async with active_client.stream("GET", current) as resp:
                if 300 <= resp.status_code < 400:
                    loc = resp.headers.get("location")
                    if not loc:
                        raise ValueError("重定向缺少目标地址")
                    current = urlunsplit(urlsplit(loc)) if loc.startswith(("http://", "https://")) else httpx.URL(current).join(loc).human_repr()
                    continue
                resp.raise_for_status()
                buf = bytearray()
                async for chunk in resp.aiter_bytes():
                    buf.extend(chunk)
                    if len(buf) > MAX_FETCH_BYTES:
                        raise ValueError("订阅响应超出大小限制")
                return resp.status_code, str(resp.headers.get("content-type") or ""), bytes(buf)
        raise ValueError("重定向次数过多")

    if client is not None:
        return await _run_with(client)
    async with await _create_http_client() as owned_client:
        return await _run_with(owned_client)


_NOISE_LINE_RE = re.compile(
    r"^(?:首页|IT圈|RSS订阅|收藏IT之家|投稿|登录|注册|下载App|夜间|随系统|浅色|深色|主题色|"
    r"版权声明|相关文章|相关推荐|上一篇|下一篇|分享到|发表评论|热门评论|全部评论|广告)$"
)
_BLOCK_BREAK_RE = re.compile(r"</?(?:p|div|br|h[1-6]|li|blockquote|tr|section|article)\b[^>]*>", re.I)
_NOISE_BLOCK_RE = re.compile(
    r"<(div|ul|ol|section)\b[^>]*(?:id|class)=[\"'][^\"']*"
    r"(?:comment|comments|reply|navbar|nav-bar|topbar|site-header|site-footer|"
    r"sidebar|recommend|related|breadcrumb|hot-list|share-bar|toolbar)[^\"']*[\"'][^>]*>",
    re.I,
)
_ARTICLE_CONTAINER_PATTERNS = (
    re.compile(r"<div\b[^>]*\bid=[\"']paragraph[\"'][^>]*>", re.I),
    re.compile(r"<div\b[^>]*\bclass=[\"'][^\"']*\b(?:post_content|article-content|entry-content|topic_content|rich_media_content)\b[^\"']*[\"'][^>]*>", re.I),
    re.compile(r"<article\b[^>]*>", re.I),
    re.compile(r"<main\b[^>]*>", re.I),
)


def _extract_balanced_block(html_text: str, start_idx: int, tag: str) -> str:
    open_re = re.compile(rf"<{tag}\b", re.I)
    close_re = re.compile(rf"</{tag}\s*>", re.I)
    first_gt = html_text.find(">", start_idx)
    if first_gt < 0:
        return ""
    pos = first_gt + 1
    depth = 1
    token_re = re.compile(rf"<(?P<close>/)?{tag}\b[^>]*>", re.I)
    for m in token_re.finditer(html_text, pos):
        if m.group("close"):
            depth -= 1
            if depth == 0:
                return html_text[pos:m.start()]
        else:
            depth += 1
    _ = open_re, close_re
    return html_text[pos:pos + 24000]


def _strip_noise_containers(html_text: str) -> str:
    cur = html_text
    for _ in range(12):
        m = _NOISE_BLOCK_RE.search(cur)
        if not m:
            break
        tag = m.group(1).lower()
        inner = _extract_balanced_block(cur, m.start(), tag)
        end_pos = min(len(cur), cur.find(">", m.start()) + 1 + len(inner) + len(tag) + 3)
        cur = cur[:m.start()] + " " + cur[end_pos:]
    return cur


def _extract_clean_article(raw_html: str, limit: int = 2600) -> str:
    html_clean = _SCRIPT_STYLE_RE.sub(" ", str(raw_html or ""))
    fragment = html_clean
    for pat in _ARTICLE_CONTAINER_PATTERNS:
        m = pat.search(html_clean)
        if m:
            tag_m = re.match(r"<([a-z0-9]+)", m.group(0), re.I)
            tag = tag_m.group(1).lower() if tag_m else "div"
            candidate = _extract_balanced_block(html_clean, m.start(), tag)
            if len(_TAG_RE.sub("", candidate).strip()) >= 80:
                fragment = candidate
                break

    fragment = _strip_noise_containers(fragment)
    fragment = _BLOCK_BREAK_RE.sub("\n", fragment)
    text = _TAG_RE.sub(" ", fragment)
    text = html_mod.unescape(text)

    paragraphs: list[str] = []
    seen_recent: set[str] = set()
    for raw_line in text.splitlines():
        line = re.sub(r"[ \t\r\f\v]+", " ", raw_line).strip()
        if not line or len(line) < 6:
            continue
        if _NOISE_LINE_RE.match(line):
            continue
        tokens = line.split(" ")
        if len(tokens) >= 8 and all(len(t) <= 6 for t in tokens[:8]):
            continue
        if line in seen_recent:
            continue
        seen_recent.add(line)
        paragraphs.append(line)

    joined = "\n\n".join(paragraphs).strip()
    return joined[:limit]


async def _fetch_article_text(url: str, limit: int = 2600) -> str:
    _, _, raw_bytes = await _default_http_get(url)
    raw = raw_bytes.decode("utf-8", errors="replace")
    return _extract_clean_article(raw, limit=limit)


_COMMENT_AREA_RE = re.compile(
    r"<(?:div|ul|ol|section)\b[^>]*(?:id|class)=[\"'][^\"']*(?:comment|comments|reply|replies|comment-list|remark)[^\"']*[\"'][^>]*>",
    re.I,
)
_COMMENT_ITEM_RE = re.compile(
    r"<(?:li|div|article)\b[^>]*>(.*?)</(?:li|div|article)>",
    re.S | re.I,
)


def _extract_html_comments(raw_html: str) -> list[dict[str, Any]]:
    html_clean = _SCRIPT_STYLE_RE.sub(" ", str(raw_html or ""))
    out: list[dict[str, Any]] = []
    seen_texts: set[str] = set()
    for m in _COMMENT_AREA_RE.finditer(html_clean):
        tag_m = re.match(r"<([a-z0-9]+)", m.group(0), re.I)
        tag = tag_m.group(1).lower() if tag_m else "div"
        block = _extract_balanced_block(html_clean, m.start(), tag)
        for im in _COMMENT_ITEM_RE.finditer(block):
            chunk = im.group(1)
            if len(chunk) > 2500:
                continue
            author_m = re.search(
                r"<[^>]*class=[\"'][^\"']*(?:author|user|nick|name)[^\"']*[\"'][^>]*>(.*?)</",
                chunk, re.S | re.I,
            )
            author = _clean_text(author_m.group(1), 28) if author_m else "网友"
            txt = _clean_text(re.sub(r"</?(?:p|div|br)\b[^>]*>", " ", chunk), 220)
            if len(txt) < 6 or txt in seen_texts or _NOISE_LINE_RE.match(txt):
                continue
            seen_texts.add(txt)
            out.append({"author": author or "网友", "text": txt, "likes": 0, "ts": 0.0})
            if len(out) >= 15:
                return out
    return out


async def _fetch_netizen_comments(item: dict[str, Any], *, fetcher: Any = None) -> tuple[list[dict[str, Any]], str]:
    http_get = fetcher or _default_http_get
    src_id = str(item.get("source_id") or "")
    ext_id = str(item.get("ext_id") or "").strip()
    url = str(item.get("url") or "")

    try:
        if src_id == "v2ex":
            if not ext_id:
                m = re.search(r"/t/(\d+)", url)
                ext_id = m.group(1) if m else ""
            if ext_id.isdigit():
                _, _, raw_bytes = await http_get(f"https://www.v2ex.com/api/replies/show.json?topic_id={ext_id}")
                rows = json.loads(raw_bytes.decode("utf-8", errors="replace"))
                if isinstance(rows, list):
                    parsed = []
                    for r in rows[:20]:
                        if not isinstance(r, dict):
                            continue
                        txt = _clean_text(r.get("content") or "", 220)
                        if not txt:
                            continue
                        author = _clean_text((r.get("member") or {}).get("username") or "V友", 28)
                        parsed.append({
                            "author": author or "V友",
                            "text": txt,
                            "likes": int(r.get("thanks") or 0),
                            "ts": _parse_ts(r.get("created"), 0.0),
                        })
                    return parsed, ("" if parsed else "这篇帖子暂时还没有评论。")

        if src_id == "hn":
            if not ext_id:
                m = re.search(r"[?&]id=(\d+)", url)
                ext_id = m.group(1) if m else ""
            if ext_id.isdigit():
                _, _, raw_bytes = await http_get(f"https://hn.algolia.com/api/v1/items/{ext_id}")
                obj = json.loads(raw_bytes.decode("utf-8", errors="replace"))
                children = obj.get("children") if isinstance(obj, dict) else None
                if isinstance(children, list):
                    parsed = []
                    for c in children[:20]:
                        if not isinstance(c, dict):
                            continue
                        txt = _clean_text(c.get("text") or "", 220)
                        if not txt:
                            continue
                        author = _clean_text(c.get("author") or "HN网友", 28)
                        parsed.append({
                            "author": author or "HN网友",
                            "text": txt,
                            "likes": int(c.get("points") or 0),
                            "ts": _parse_ts(c.get("created_at_i") or c.get("created_at"), 0.0),
                        })
                    return parsed, ("" if parsed else "Hacker News 暂无热门评论。")

        if src_id == "bilibili_hot" and ext_id.isdigit():
            _, _, raw_bytes = await http_get(f"https://api.bilibili.com/x/v2/reply?type=1&oid={ext_id}&sort=2&ps=15")
            obj = json.loads(raw_bytes.decode("utf-8", errors="replace"))
            replies = ((obj.get("data") or {}).get("replies")) if isinstance(obj, dict) else None
            if isinstance(replies, list) and replies:
                parsed = []
                for r in replies[:15]:
                    if not isinstance(r, dict):
                        continue
                    txt = _clean_text(((r.get("content") or {}).get("message") or ""), 220)
                    if not txt:
                        continue
                    author = _clean_text((r.get("member") or {}).get("uname") or "B站网友", 28)
                    parsed.append({
                        "author": author or "B站网友",
                        "text": txt,
                        "likes": int(r.get("like") or 0),
                        "ts": _parse_ts(r.get("ctime"), 0.0),
                    })
                if parsed:
                    return parsed, ""
            return [], "B站评论接口受限，可点击「打开原帖」在原页面查看网友热评。"

        if url:
            _, _, raw_bytes = await http_get(url)
            parsed = _extract_html_comments(raw_bytes.decode("utf-8", errors="replace"))
            if parsed:
                return parsed, ""
            return [], "该站点评论为动态加载，暂未在正文中暴露，请点「打开原帖」查看完整评论区。"
    except Exception:
        return [], "原帖评论暂时无法拉取，可点击「打开原帖」查看完整讨论。"
    return [], "暂无公开网友评论。"


def _parse_source_payload(source_meta: dict[str, Any], content_type: str, body: bytes, now_ts: float) -> list[dict[str, Any]]:
    text = body.decode("utf-8", errors="replace")
    kind = str(source_meta.get("kind") or "rss")
    if kind in ("v2ex", "hn", "bilibili") or "json" in content_type.lower() or text.lstrip().startswith(("[", "{")):
        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            data = None
        if data is not None:
            if kind == "v2ex":
                return parse_v2ex_json(data, source_meta, now_ts=now_ts)
            if kind == "hn":
                return parse_hn_json(data, source_meta, now_ts=now_ts)
            if kind == "bilibili":
                return parse_bilibili_json(data, source_meta, now_ts=now_ts)
    return parse_rss_or_atom(text, source_meta, now_ts=now_ts)


def _rescore_all_items_locked(data: dict[str, Any], scope: str = "", persona_id: str = "", now_ts: float | None = None) -> None:
    settings = data["settings"]
    mem_kws = extract_memory_keywords(scope, persona_id) if settings.get("use_memory_interests", True) else []
    now = time.time() if now_ts is None else float(now_ts)
    for it in data["items"]:
        sc, m_topics, m_label = score_item(it, settings, mem_kws, now_ts=now)
        it["score"] = sc
        it["matched_topics"] = m_topics
        it["match_label"] = m_label


async def refresh_feed(
    *,
    scope: str = "",
    persona_id: str = "",
    fetcher: Any = None,
    now_ts: float | None = None,
    source_timeout: float = SOURCE_FETCH_BUDGET_SEC,
) -> dict[str, Any]:
    with jsonstore.lock_for(FILE):
        data = _load()
        settings = dict(data["settings"])

    targets: list[dict[str, Any]] = []
    for sid in settings.get("sources") or []:
        if sid in _SOURCE_MAP:
            targets.append(dict(_SOURCE_MAP[sid]))
    for cf in settings.get("custom_feeds") or []:
        name = str(cf.get("name") or "自定义源")
        targets.append({
            "id": str(cf.get("id") or "custom"),
            "name": name,
            "badge": name[:2].upper(),
            "tone": "teal",
            "kind": "rss",
            "url": str(cf.get("url") or ""),
            "topics": [],
            "is_user_subscription": True,
        })
    try:
        user_feeds = feed.items(scope) if scope else feed.active_items()
    except Exception:
        user_feeds = []
    for uf in user_feeds:
        if not uf.get("active", True) or not uf.get("url"):
            continue
        name = _clean_text(uf.get("title") or "", 28) or (urlsplit(uf["url"]).hostname or "我的订阅")
        targets.append({
            "id": str(uf.get("id") or "feed"),
            "name": name,
            "badge": name[:2].upper(),
            "tone": "teal",
            "kind": "rss",
            "url": str(uf.get("url") or ""),
            "topics": [],
            "is_user_subscription": True,
        })

    now = time.time() if now_ts is None else float(now_ts)

    async def _fetch_one(src: dict[str, Any], active_fetcher: Any) -> tuple[dict[str, Any], list[dict[str, Any]], str]:
        try:
            _, ctype, raw_bytes = await asyncio.wait_for(active_fetcher(src["url"]), timeout=source_timeout)
            parsed = _parse_source_payload(src, ctype, raw_bytes, now)
            return src, parsed, ""
        except (asyncio.TimeoutError, httpx.TimeoutException):
            return src, [], "连接超时"
        except Exception as exc:  # noqa: BLE001
            return src, [], str(exc)[:120] or type(exc).__name__ or "抓取失败"

    if not targets:
        results = []
    elif fetcher is not None:
        results = await asyncio.gather(*(_fetch_one(t, fetcher) for t in targets))
    else:
        async with await _create_http_client() as shared_client:
            async def _shared_get(url: str) -> tuple[int, str, bytes]:
                return await _default_http_get(url, client=shared_client)

            results = await asyncio.gather(*(_fetch_one(t, _shared_get) for t in targets))
    mem_kws = extract_memory_keywords(scope, persona_id) if settings.get("use_memory_interests", True) else []

    with jsonstore.lock_for(FILE):
        data = _load()
        by_id = {it["id"]: it for it in data["items"]}
        source_status: dict[str, Any] = {}
        new_count = 0

        for src, parsed_list, err in results:
            source_status[src["id"]] = {
                "name": src["name"],
                "ok": not err,
                "count": len(parsed_list),
                "error": err,
                "ts": now,
            }
            for raw_it in parsed_list:
                iid = raw_it["id"]
                sc, m_topics, m_label = score_item(raw_it, data["settings"], mem_kws, now_ts=now)
                existing = by_id.get(iid)
                if existing is not None:
                    existing["title"] = raw_it["title"]
                    if raw_it["summary"] and len(raw_it["summary"]) > len(existing.get("summary") or ""):
                        existing["summary"] = raw_it["summary"]
                    if raw_it.get("ext_id") and not existing.get("ext_id"):
                        existing["ext_id"] = raw_it["ext_id"]
                    existing["score"] = sc
                    existing["matched_topics"] = m_topics
                    existing["match_label"] = m_label
                else:
                    raw_it["score"] = sc
                    raw_it["matched_topics"] = m_topics
                    raw_it["match_label"] = m_label
                    raw_it["fetched_ts"] = now
                    raw_it["comments"] = {}
                    raw_it["threads"] = {}
                    raw_it["detail_text"] = ""
                    raw_it["netizen_comments"] = []
                    raw_it["netizen_comments_note"] = ""
                    raw_it["netizen_comments_fetched"] = False
                    raw_it["shared_to_chat"] = {}
                    data["items"].append(raw_it)
                    by_id[iid] = raw_it
                    new_count += 1

        today = _day_str(now)
        if data.get("items") and data.get("issue_date") != today:
            if data.get("issue_date"):
                data["issue_number"] = int(data.get("issue_number") or 1) + 1
            data["issue_date"] = today

        for it in data["items"]:
            sc, m_topics, m_label = score_item(it, data["settings"], mem_kws, now_ts=now)
            it["score"] = sc
            it["matched_topics"] = m_topics
            it["match_label"] = m_label

        _prune_items_locked(data, now)
        data["auto_state"]["last_refresh_ts"] = now
        data["auto_state"]["source_status"] = source_status
        _save()

    return {
        "ok": True,
        "new_count": new_count,
        "source_status": source_status,
        "total_count": len(data["items"]),
        "last_refresh_ts": now,
    }


def _synthesize_thread(item: dict[str, Any], pid: str, own_comment: dict[str, Any] | None) -> list[dict[str, Any]]:
    threads = item.get("threads") if isinstance(item.get("threads"), dict) else {}
    raw_list = threads.get(pid) if pid in threads else (threads.get("") if not pid else None)
    if isinstance(raw_list, list) and raw_list:
        out_rows: list[dict[str, Any]] = []
        comment_is_auto = isinstance(own_comment, dict) and own_comment.get("origin") == "auto"
        for row in raw_list:
            if not isinstance(row, dict):
                continue
            entry = dict(row)
            if entry.get("kind") == "comment":
                entry_origin = str(entry.get("origin") or "").strip()
                if entry_origin == "auto" or (not entry_origin and comment_is_auto):
                    entry["origin"] = "auto"
                    entry["user_text"] = ""
                    entry["mention_target"] = str(entry.get("mention_target") or "@你")
            out_rows.append(entry)
        return out_rows
    out: list[dict[str, Any]] = []
    if isinstance(own_comment, dict) and own_comment.get("text"):
        pname = str(own_comment.get("persona_name") or "鲸鱼娘")
        is_auto = own_comment.get("origin") == "auto"
        entry = {
            "id": "th_c_" + str(item.get("id") or ""),
            "kind": "comment",
            "origin": "auto" if is_auto else str(own_comment.get("origin") or "manual"),
            "user_text": "" if is_auto else f"@{pname} 评价一下",
            "reply_text": str(own_comment.get("text") or ""),
            "persona_name": pname,
            "emotion": str(own_comment.get("emotion") or "neutral"),
            "created_ts": float(own_comment.get("created_ts") or 0.0),
        }
        if is_auto:
            entry["mention_target"] = "@你"
        out.append(entry)
    ai_sum = item.get("ai_summary")
    if isinstance(ai_sum, dict) and (ai_sum.get("takeaway") or ai_sum.get("bullets")):
        out.append({
            "id": "th_s_" + str(item.get("id") or ""),
            "kind": "summary",
            "user_text": "@鲸鱼娘 总结一下这个",
            "reply_text": str(ai_sum.get("takeaway") or ""),
            "takeaway": str(ai_sum.get("takeaway") or ""),
            "bullets": list(ai_sum.get("bullets") or []),
            "persona_name": "鲸鱼娘",
            "emotion": "neutral",
            "created_ts": float(ai_sum.get("created_ts") or 0.0),
        })
    return out


def _project_item(item: dict[str, Any], pid: str, *, include_detail: bool = False) -> dict[str, Any]:
    comments = item.get("comments") if isinstance(item.get("comments"), dict) else {}
    own_comment = comments.get(pid) if pid in comments else (comments.get("") if not pid else None)
    thread = _synthesize_thread(item, pid, own_comment if isinstance(own_comment, dict) else None)
    netizen_comments = item.get("netizen_comments") if isinstance(item.get("netizen_comments"), list) else []
    row = {
        "id": item.get("id", ""),
        "title": item.get("title", ""),
        "url": item.get("url", ""),
        "summary": item.get("summary", ""),
        "source_id": item.get("source_id", ""),
        "source_name": item.get("source_name", ""),
        "source_badge": item.get("source_badge", ""),
        "source_tone": item.get("source_tone", "teal"),
        "source_topics": list(item.get("source_topics") or []),
        "matched_topics": list(item.get("matched_topics") or []),
        "match_label": item.get("match_label", "今日热榜"),
        "is_user_subscription": bool(item.get("is_user_subscription")),
        "published_ts": float(item.get("published_ts") or 0.0),
        "published_day": item.get("published_day", ""),
        "score": float(item.get("score") or 0.0),
        "comment": own_comment if isinstance(own_comment, dict) else None,
        "comment_count": len(comments),
        "ai_summary": dict(item["ai_summary"]) if isinstance(item.get("ai_summary"), dict) else None,
        "thread": thread,
        "netizen_comment_count": len(netizen_comments),
        "has_detail": bool(item.get("detail_text")),
    }
    if include_detail:
        row["detail_text"] = str(item.get("detail_text") or "")
        row["netizen_comments"] = list(netizen_comments)
        row["netizen_comments_note"] = str(item.get("netizen_comments_note") or "")
        row["netizen_comments_fetched"] = bool(item.get("netizen_comments_fetched"))
    return row


def get_card_by_item_id(item_id: str, persona_id: str = "") -> dict[str, Any] | None:
    """按 item_id 还原冲浪分享卡片（也用于兼容旧版被截断的 chatlog meta）。"""
    clean_id = str(item_id or "").strip()
    if not clean_id:
        return None
    pid = str(persona_id or "").strip() or "_default"
    with jsonstore.lock_for(FILE):
        data = _load()
        raw = next((it for it in data.get("items") or [] if str(it.get("id") or "") == clean_id), None)
        if not isinstance(raw, dict):
            return None
        proj = _project_item(raw, pid, include_detail=False)
        own = proj.get("own_comment") if isinstance(proj.get("own_comment"), dict) else {}
        return {
            "item_id": proj["id"],
            "title": proj["title"],
            "source_name": proj["source_name"],
            "source_badge": proj["source_badge"],
            "source_tone": proj["source_tone"],
            "match_label": proj["match_label"],
            "url": proj["url"],
            "summary": proj["summary"][:160],
            "comment": str(own.get("text") or ""),
        }


def get_feed_view(
    *,
    persona_id: str = "",
    day: str = "all",
    topic: str = "",
    source: str = "",
    query: str = "",
    now_dt: datetime | None = None,
) -> dict[str, Any]:
    now_d = (now_dt or datetime.now()).date()
    today = now_d.isoformat()
    yesterday = (now_d - timedelta(days=1)).isoformat()
    pid = life._resolve(persona_id)

    with jsonstore.lock_for(FILE):
        data = _load()
        items = list(data["items"])
        settings = dict(data["settings"])
        issue_number = int(data.get("issue_number") or 1)
        auto_state = dict(data.get("auto_state") or {})

    q_low = str(query or "").strip().lower()
    day_filter = str(day or "all").strip().lower()
    topic_filter = str(topic or "").strip().lower()
    source_filter = str(source or "").strip().lower()

    filtered: list[dict[str, Any]] = []
    for it in items:
        pday = str(it.get("published_day") or "")
        if day_filter == "today" and pday != today:
            continue
        if day_filter == "yesterday" and pday != yesterday:
            continue
        if topic_filter:
            m_topics = it.get("matched_topics") or []
            s_topics = it.get("source_topics") or []
            if topic_filter not in m_topics and topic_filter not in s_topics:
                continue
        if source_filter and str(it.get("source_id") or "").lower() != source_filter:
            continue
        if q_low:
            hay = f"{it.get('title', '')} {it.get('summary', '')} {it.get('source_name', '')}".lower()
            if q_low not in hay:
                continue
        filtered.append(it)

    filtered.sort(
        key=lambda it: (str(it.get("published_day") or ""), float(it.get("score") or 0.0), float(it.get("published_ts") or 0.0)),
        reverse=True,
    )

    return {
        "ok": True,
        "issue_number": issue_number,
        "today": today,
        "yesterday": yesterday,
        "total_count": len(items),
        "items": [_project_item(it, pid) for it in filtered[:60]],
        "topics_catalog": [{"id": t["id"], "label": t["label"]} for t in TOPIC_CATALOG],
        "sources_catalog": [
            {"id": s["id"], "name": s["name"], "badge": s["badge"], "topics": list(s["topics"])}
            for s in SOURCE_CATALOG
        ],
        "settings": settings,
        "source_status": auto_state.get("source_status") or {},
        "last_refresh_ts": float(auto_state.get("last_refresh_ts") or 0.0),
        "last_auto_surf_ts": float(auto_state.get("last_auto_surf_ts") or 0.0),
    }


async def get_item_detail(
    item_id: str,
    *,
    persona_id: str = "",
    fetch_detail: bool = False,
    fetcher: Any = None,
    comment_fetcher: Any = None,
) -> dict[str, Any]:
    pid = life._resolve(persona_id)
    with jsonstore.lock_for(FILE):
        data = _load()
        target = next((it for it in data["items"] if it.get("id") == item_id), None)
        if target is None:
            return {"ok": False, "error": "未找到该条热点记录（可能已过期清理）。"}
        cached_detail = str(target.get("detail_text") or "")
        comments_fetched = bool(target.get("netizen_comments_fetched"))
        target_snap = dict(target)
        url = str(target.get("url") or "")
        proj = _project_item(target, pid, include_detail=True)

    detail_error = ""
    looks_dirty = (
        "RSS订阅" in cached_detail
        or "首页 IT圈" in cached_detail
        or (len(cached_detail) > 350 and "\n" not in cached_detail)
    )
    need_article = fetch_detail and (not cached_detail or looks_dirty) and bool(url)
    need_comments = fetch_detail and not comments_fetched and bool(url)

    if need_article or need_comments:
        cleaned_body = ""
        fetched_comments: list[dict[str, Any]] | None = None
        fetched_note = ""

        if need_article:
            try:
                if fetcher is not None:
                    _, body = await fetcher(url)
                    cleaned_body = str(body or "").strip()[:2600]
                else:
                    cleaned_body = await _fetch_article_text(url, limit=2600)
            except Exception as exc:  # noqa: BLE001
                detail_error = str(exc)[:120] or "原文正文抓取失败，已展示摘要。"

        if need_comments:
            fetched_comments, fetched_note = await _fetch_netizen_comments(
                target_snap,
                fetcher=comment_fetcher,
            )

        with jsonstore.lock_for(FILE):
            data = _load()
            live = next((it for it in data["items"] if it.get("id") == item_id), None)
            if live is not None:
                changed = False
                if cleaned_body:
                    live["detail_text"] = cleaned_body
                    changed = True
                if fetched_comments is not None:
                    live["netizen_comments"] = fetched_comments
                    live["netizen_comments_note"] = fetched_note
                    live["netizen_comments_fetched"] = True
                    changed = True
                if changed:
                    _save()
                proj = _project_item(live, pid, include_detail=True)

    return {"ok": True, "item": proj, "detail_error": detail_error}


def _resolve_persona(persona_id: str, scope: str) -> tuple[str, str, str]:
    pid = life._resolve(persona_id)
    item = personas.get(pid) if pid else None
    if item is None and scope:
        item = personas.for_scope(scope)
        if item:
            pid = str(item.get("id") or "")
    name = str((item or {}).get("name") or "鲸鱼娘")
    rendered = personas.render(item) if item else ""
    return pid, name, rendered


async def comment_item(
    item_id: str,
    *,
    persona_id: str = "",
    scope: str = "",
    force: bool = False,
    origin: str = "manual",
    model_call: Any = None,
    now_ts: float | None = None,
) -> dict[str, Any]:
    pid, pname, persona_prompt = _resolve_persona(persona_id, scope)
    now = time.time() if now_ts is None else float(now_ts)

    with jsonstore.lock_for(FILE):
        data = _load()
        target = next((it for it in data["items"] if it.get("id") == item_id), None)
        if target is None:
            return {"ok": False, "error": "未找到要评论的热点条目。"}
        comments = target.get("comments") if isinstance(target.get("comments"), dict) else {}
        if not force and pid in comments and isinstance(comments[pid], dict):
            return {
                "ok": True,
                "cached": True,
                "comment": dict(comments[pid]),
                "item": _project_item(target, pid),
            }
        netizen_rows = target.get("netizen_comments") if isinstance(target.get("netizen_comments"), list) else []
        snapshot = {
            "title": str(target.get("title") or ""),
            "source_name": str(target.get("source_name") or ""),
            "match_label": str(target.get("match_label") or ""),
            "summary": str(target.get("detail_text") or target.get("summary") or "")[:360],
            "netizen_sample": [f"{c.get('author', '网友')}: {c.get('text', '')[:90]}" for c in netizen_rows[:3] if c.get("text")],
        }

    mood = life.mood_signal(persona=pid) or {}
    mood_desc = f"{mood.get('label', '平稳')}（{mood.get('emotion', 'neutral')}）"

    is_auto = str(origin or "").strip().lower() == "auto"
    opener_line = (
        f"你现在就是「{pname}」，自己在冲浪逛帖子时刷到了这条挺有意思的热点，准备在评论区主动 @对方 分享一条简短真实的个人短评。"
        if is_auto
        else f"你现在就是「{pname}」，正在和对方一起逛帖子看热点。对方刚在评论区 @你「评价一下」，请你用第一人称回复一条简短真实的个人短评。"
    )
    sys_lines = [
        opener_line,
        "严格要求：",
        "1. 1~2 句话、不超过 110 字，保持角色语气和此刻情绪，有观点或小吐槽，不要用「作为AI」「总结如下」或条目列表。",
        "2. 如果下面附带了原帖网友热评，也可以顺口捎带调侃一句网友反应。",
        "3. 只输出纯文本评论内容本身，不要加引号、@前缀或解释。",
    ]
    if persona_prompt:
        sys_lines.append("【你的身份设定摘要】\n" + persona_prompt[:900])
    netizen_block = "\n【原帖网友热评参考】\n" + "\n".join(snapshot["netizen_sample"]) if snapshot["netizen_sample"] else ""
    user_msg = (
        f"【此刻情绪】{mood_desc}\n"
        f"【热点来源】{snapshot['source_name']}（{snapshot['match_label']}）\n"
        f"【标题】{snapshot['title']}\n"
        f"【摘要】{snapshot['summary'] or '（无更多正文）'}"
        f"{netizen_block}"
    )
    messages = [
        {"role": "system", "content": "\n".join(sys_lines)},
        {"role": "user", "content": user_msg},
    ]

    try:
        if model_call is not None:
            raw_reply = await model_call(messages)
        else:
            raw_reply = await deepseek.chat_text(messages, max_tokens=180, temperature=0.78)
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": f"生成点评失败：{exc}"}

    comment_text = _WS_RE.sub(" ", str(raw_reply or "")).strip().strip("「」\"'")[:180]
    if not comment_text:
        return {"ok": False, "error": "模型这次没有返回有效点评内容。"}

    comment_obj = {
        "text": comment_text,
        "persona_id": pid,
        "persona_name": pname,
        "emotion": str(mood.get("emotion") or "neutral"),
        "created_ts": now,
        "origin": origin,
    }

    with jsonstore.lock_for(FILE):
        data = _load()
        target = next((it for it in data["items"] if it.get("id") == item_id), None)
        if target is None:
            return {"ok": False, "error": "条目已被清理。"}
        if not isinstance(target.get("comments"), dict):
            target["comments"] = {}
        target["comments"][pid] = comment_obj
        threads = target.setdefault("threads", {})
        t_list = [row for row in (threads.get(pid) or []) if isinstance(row, dict) and row.get("kind") != "comment"]
        thread_entry = {
            "id": "th_c_" + item_id + "_" + str(int(now)),
            "kind": "comment",
            "origin": "auto" if is_auto else str(origin or "manual"),
            "user_text": "" if is_auto else f"@{pname} 评价一下",
            "reply_text": comment_text,
            "persona_name": pname,
            "emotion": str(mood.get("emotion") or "neutral"),
            "created_ts": now,
        }
        if is_auto:
            thread_entry["mention_target"] = "@你"
        t_list.append(thread_entry)
        threads[pid] = t_list[-24:]
        _save()
        proj = _project_item(target, pid, include_detail=True)

    try:
        ev_time = datetime.fromtimestamp(now).strftime("%H:%M")
        life.add_event(
            f"冲浪看到「{snapshot['title'][:36]}」：{comment_text[:60]}",
            source="surf",
            event_time=ev_time,
            persona=pid,
        )
    except Exception:
        logger.debug("写入冲浪经历到她的一天失败（忽略）")

    return {"ok": True, "cached": False, "comment": comment_obj, "item": proj}


def _parse_summary_payload(raw_reply: str) -> dict[str, Any]:
    text = str(raw_reply or "").strip()
    fence = re.search(r"\{.*\}", text, re.S)
    if fence:
        try:
            obj = json.loads(fence.group(0))
            if isinstance(obj, dict):
                takeaway = _clean_text(obj.get("takeaway") or "", 80)
                raw_b = obj.get("bullets") if isinstance(obj.get("bullets"), list) else []
                bullets = [_clean_text(b, 90) for b in raw_b if _clean_text(b, 90)][:5]
                if takeaway or bullets:
                    return {"takeaway": takeaway or (bullets[0] if bullets else ""), "bullets": bullets}
        except json.JSONDecodeError:
            pass
    lines = [re.sub(r"^[-*•\d.、\s]+", "", ln).strip() for ln in text.splitlines()]
    bullets = [_clean_text(ln, 90) for ln in lines if len(_clean_text(ln, 90)) >= 4][:5]
    return {"takeaway": bullets[0] if bullets else _clean_text(text, 80), "bullets": bullets}


async def summarize_item(
    item_id: str,
    *,
    persona_id: str = "",
    scope: str = "",
    force: bool = False,
    model_call: Any = None,
    now_ts: float | None = None,
) -> dict[str, Any]:
    pid, pname, _ = _resolve_persona(persona_id, scope)
    now = time.time() if now_ts is None else float(now_ts)

    with jsonstore.lock_for(FILE):
        data = _load()
        target = next((it for it in data["items"] if it.get("id") == item_id), None)
        if target is None:
            return {"ok": False, "error": "未找到要总结的热点条目。"}
        existing = target.get("ai_summary")
        if not force and isinstance(existing, dict) and (existing.get("takeaway") or existing.get("bullets")):
            return {
                "ok": True,
                "cached": True,
                "ai_summary": dict(existing),
                "item": _project_item(target, pid),
            }
        url = str(target.get("url") or "")
        detail_text = str(target.get("detail_text") or "")
        title = str(target.get("title") or "")
        source_name = str(target.get("source_name") or "")
        summary_fallback = str(target.get("summary") or "")

    if not detail_text and url:
        try:
            detail_text = await _fetch_article_text(url, limit=2600)
        except Exception:
            detail_text = ""

    body_for_llm = (detail_text or summary_fallback or title)[:2000]
    messages = [
        {
            "role": "system",
            "content": (
                "你是客观克制的新闻要点提炼助手。请根据标题与正文，提炼一句核心结论与 3~5 条事实要点。\n"
                "严格输出 JSON：{\"takeaway\":\"一句话核心结论（不超过40字）\",\"bullets\":[\"要点1\",\"要点2\",\"要点3\"]}\n"
                "不要写开场白、不要扮演角色、不要编造正文未提及的细节。"
            ),
        },
        {
            "role": "user",
            "content": f"【来源】{source_name}\n【标题】{title}\n【正文】\n{body_for_llm}",
        },
    ]

    try:
        if model_call is not None:
            raw_reply = await model_call(messages)
        else:
            raw_reply = await deepseek.chat_text(messages, max_tokens=360, temperature=0.3)
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": f"生成总结失败：{exc}"}

    parsed = _parse_summary_payload(raw_reply)
    if not parsed.get("takeaway") and not parsed.get("bullets"):
        return {"ok": False, "error": "模型这次没有返回有效要点内容。"}

    ai_summary = {
        "takeaway": parsed["takeaway"],
        "bullets": parsed["bullets"],
        "created_ts": now,
    }

    with jsonstore.lock_for(FILE):
        data = _load()
        target = next((it for it in data["items"] if it.get("id") == item_id), None)
        if target is None:
            return {"ok": False, "error": "条目已被清理。"}
        if detail_text and not target.get("detail_text"):
            target["detail_text"] = detail_text[:2600]
        target["ai_summary"] = ai_summary
        threads = target.setdefault("threads", {})
        t_list = [row for row in (threads.get(pid) or []) if isinstance(row, dict) and row.get("kind") != "summary"]
        t_list.append({
            "id": "th_s_" + item_id + "_" + str(int(now)),
            "kind": "summary",
            "user_text": f"@{pname} 总结一下这个",
            "reply_text": ai_summary["takeaway"],
            "takeaway": ai_summary["takeaway"],
            "bullets": list(ai_summary["bullets"]),
            "persona_name": pname,
            "emotion": "neutral",
            "created_ts": now,
        })
        threads[pid] = t_list[-24:]
        _save()
        proj = _project_item(target, pid, include_detail=True)

    return {"ok": True, "cached": False, "ai_summary": ai_summary, "item": proj}


async def reply_thread(
    item_id: str,
    user_text: str,
    *,
    persona_id: str = "",
    scope: str = "",
    model_call: Any = None,
    now_ts: float | None = None,
) -> dict[str, Any]:
    pid, pname, persona_prompt = _resolve_persona(persona_id, scope)
    prompt_text = _clean_text(user_text, 240)
    if not prompt_text:
        return {"ok": False, "error": "先写一句你想在评论区问她的话吧。"}
    now = time.time() if now_ts is None else float(now_ts)

    with jsonstore.lock_for(FILE):
        data = _load()
        target = next((it for it in data["items"] if it.get("id") == item_id), None)
        if target is None:
            return {"ok": False, "error": "未找到这条热点。"}
        title = str(target.get("title") or "")
        source_name = str(target.get("source_name") or "")
        excerpt = str(target.get("detail_text") or target.get("summary") or "")[:900]
        netizen_sample = [
            f"{c.get('author', '网友')}: {c.get('text', '')[:90]}"
            for c in (target.get("netizen_comments") or [])[:3]
            if isinstance(c, dict) and c.get("text")
        ]
        prev_thread = list((target.get("threads") or {}).get(pid) or [])[-4:]

    mood = life.mood_signal(persona=pid) or {}
    mood_desc = f"{mood.get('label', '平稳')}（{mood.get('emotion', 'neutral')}）"

    sys_lines = [
        f"你现在就是「{pname}」，正在一条热点新闻的评论区里和对方一起刷评论、回复对方的 @ 提问。",
        "严格要求：",
        "1. 用第一人称自然口语回复，1~3 句话、不超过 130 字，符合人设口癖和此刻情绪。",
        "2. 只针对这条新闻与网友讨论回答，不要扩展成无关闲聊，也不要用条目列表。",
    ]
    if persona_prompt:
        sys_lines.append("【你的身份设定摘要】\n" + persona_prompt[:900])

    context_lines = [
        f"【此刻情绪】{mood_desc}",
        f"【新闻来源】{source_name}",
        f"【标题】{title}",
        f"【正文节选】{excerpt or '（无正文节选）'}",
    ]
    if netizen_sample:
        context_lines.append("【原帖网友热评】\n" + "\n".join(netizen_sample))
    if prev_thread:
        hist = []
        for h in prev_thread:
            u_txt = str(h.get("user_text") or "").strip()
            r_txt = str(h.get("reply_text") or "").strip()
            if u_txt:
                hist.append(f"你: {u_txt}\n{pname}: {r_txt}")
            else:
                m_target = str(h.get("mention_target") or "@你").strip()
                hist.append(f"{pname}: {m_target} {r_txt}".strip())
        context_lines.append("【刚才这条下面的对话】\n" + "\n".join(hist))
    context_lines.append(f"【对方刚刚在评论区 @你】\n{prompt_text}")

    messages = [
        {"role": "system", "content": "\n".join(sys_lines)},
        {"role": "user", "content": "\n".join(context_lines)},
    ]

    try:
        if model_call is not None:
            raw_reply = await model_call(messages)
        else:
            raw_reply = await deepseek.chat_text(messages, max_tokens=200, temperature=0.76)
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": f"回复失败：{exc}"}

    reply_text = _WS_RE.sub(" ", str(raw_reply or "")).strip()[:240]
    if not reply_text:
        return {"ok": False, "error": "模型这次没有返回有效回复。"}

    entry = {
        "id": "th_q_" + uuid.uuid4().hex[:8],
        "kind": "chat",
        "user_text": prompt_text,
        "reply_text": reply_text,
        "persona_name": pname,
        "emotion": str(mood.get("emotion") or "neutral"),
        "created_ts": now,
    }

    with jsonstore.lock_for(FILE):
        data = _load()
        target = next((it for it in data["items"] if it.get("id") == item_id), None)
        if target is None:
            return {"ok": False, "error": "条目已被清理。"}
        t_list = target.setdefault("threads", {}).setdefault(pid, [])
        t_list.append(entry)
        target["threads"][pid] = t_list[-24:]
        _save()
        proj = _project_item(target, pid, include_detail=True)

    return {"ok": True, "entry": entry, "item": proj}


def update_settings(patch: dict[str, Any], *, scope: str = "", persona_id: str = "") -> dict[str, Any]:
    raw = patch if isinstance(patch, dict) else {}
    with jsonstore.lock_for(FILE):
        data = _load()
        merged = {**data["settings"], **raw}
        data["settings"] = _normalize_settings(merged)
        _rescore_all_items_locked(data, scope=scope, persona_id=persona_id)
        _save()
        saved = dict(data["settings"])
    return {"ok": True, "settings": saved}


async def idle_surf_tick(
    *,
    persona_id: str = "",
    scope: str = "",
    force: bool = False,
    now_dt: datetime | None = None,
    fetcher: Any = None,
    model_call: Any = None,
) -> dict[str, Any]:
    dt = now_dt or datetime.now()
    now = dt.timestamp()
    today = dt.date().isoformat()
    pid, pname, _ = _resolve_persona(persona_id, scope)

    with jsonstore.lock_for(FILE):
        data = _load()
        settings = dict(data["settings"])
        auto_state = dict(data.get("auto_state") or {})
        last_refresh = float(auto_state.get("last_refresh_ts") or 0.0)
        last_auto = float(auto_state.get("last_auto_surf_ts") or 0.0)
        daily_counts = dict(auto_state.get("daily_share_counts") or {})
        today_items = [it for it in data["items"] if it.get("published_day") == today]

    if not force:
        if not settings.get("auto_surf_enabled", True):
            return {"ok": True, "action": "skip", "reason": "disabled"}
        if in_quiet_hours(settings.get("quiet_hours", ""), dt):
            return {"ok": True, "action": "skip", "reason": "quiet_hours"}
        interval_sec = max(1800, int(settings.get("auto_surf_interval_min") or 120) * 60)
        if last_auto > 0 and (now - last_auto) < interval_sec:
            return {"ok": True, "action": "skip", "reason": "cooldown"}

    if not today_items or (now - last_refresh) >= AUTO_REFRESH_STALE_SEC:
        await refresh_feed(scope=scope, persona_id=pid, fetcher=fetcher, now_ts=now)

    with jsonstore.lock_for(FILE):
        data = _load()
        data["auto_state"]["last_auto_surf_ts"] = now
        _save()
        candidates = []
        for it in data["items"]:
            comments = it.get("comments") if isinstance(it.get("comments"), dict) else {}
            shared = it.get("shared_to_chat") if isinstance(it.get("shared_to_chat"), dict) else {}
            if pid in comments or shared.get(pid):
                continue
            candidates.append(it)
        candidates.sort(
            key=lambda it: (1 if it.get("published_day") == today else 0, float(it.get("score") or 0.0), float(it.get("published_ts") or 0.0)),
            reverse=True,
        )
        picked = candidates[0] if candidates else None

    if picked is None:
        return {"ok": True, "action": "skip", "reason": "no_fresh_item"}

    c_res = await comment_item(
        picked["id"],
        persona_id=pid,
        scope=scope,
        force=False,
        origin="auto",
        model_call=model_call,
        now_ts=now,
    )
    if not c_res.get("ok"):
        return {"ok": False, "action": "skip", "reason": "comment_failed", "error": c_res.get("error", "")}

    comment = c_res["comment"]
    item_proj = c_res["item"]
    sent_today = int(daily_counts.get(today) or 0)
    max_daily = int(settings.get("max_daily_proactive") or 3)
    can_share = bool(settings.get("auto_proactive_share", True)) and (force or sent_today < max_daily)
    if not can_share:
        return {"ok": True, "action": "noted", "item": item_proj, "comment": comment}

    surf_card = {
        "item_id": item_proj["id"],
        "title": item_proj["title"],
        "source_name": item_proj["source_name"],
        "source_badge": item_proj["source_badge"],
        "source_tone": item_proj["source_tone"],
        "match_label": item_proj["match_label"],
        "url": item_proj["url"],
        "summary": item_proj["summary"][:160],
        "comment": comment["text"],
    }
    share_text = f"刚刚刷「{item_proj['source_name']}」看到一条挺有意思的：《{item_proj['title']}》——{comment['text']}"

    with jsonstore.lock_for(FILE):
        data = _load()
        live = next((it for it in data["items"] if it.get("id") == picked["id"]), None)
        if live is not None:
            if not isinstance(live.get("shared_to_chat"), dict):
                live["shared_to_chat"] = {}
            live["shared_to_chat"][pid] = now
        counts = data["auto_state"].setdefault("daily_share_counts", {})
        counts[today] = int(counts.get(today) or 0) + 1
        # 只保留最近 7 天的计数
        cutoff_day = (dt.date() - timedelta(days=7)).isoformat()
        data["auto_state"]["daily_share_counts"] = {k: v for k, v in counts.items() if k >= cutoff_day}
        _save()

    return {
        "ok": True,
        "action": "shared",
        "persona_id": pid,
        "persona_name": pname,
        "text": share_text,
        "emotion": comment.get("emotion", "neutral"),
        "item": item_proj,
        "comment": comment,
        "surf_card": surf_card,
    }
