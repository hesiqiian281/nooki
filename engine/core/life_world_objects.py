"""统一 SmartObject 协议与 P0 内置 4 个同构物件：
- home:desk (DeskWorkObject)：工作 Agent 锚点 + 整理桌面
- home:sofa (SofaRestObject)：休息降疲劳（仅操作唯一 fatigue 轴）
- town:cafe (CafeSurfObject)：复用 core.surf 逛热点，产出真实可验证 URL
- home:window (WindowWeatherObject)：Open-Meteo 免 Key 实时天气（报错拟人化）
"""
from __future__ import annotations

from pathlib import Path
import re
from typing import Any
from urllib.parse import quote

import httpx

from . import config, runtime

HER_DESK_DIR = config.DATA_DIR / "her_desk"
_READ_CHUNK_CHARS = 1600


class SmartObject:
    """统一可供性物件基类（perceive / affordances / artifact）。"""

    object_id: str = ""
    name: str = ""
    scene: str = "home"
    location: str = "home:sofa"
    affordances: tuple[dict[str, Any], ...] = ()

    async def perceive(self, state: dict[str, Any], *, now_ts: float = 0.0, http_get: Any = None) -> dict[str, Any]:
        return {"object_id": self.object_id, "location": self.location}

    async def execute(
        self,
        action_id: str,
        state: dict[str, Any],
        *,
        now_ts: float = 0.0,
        allow_llm: bool = True,
        http_get: Any = None,
    ) -> dict[str, Any]:
        raise NotImplementedError


class DeskWorkObject(SmartObject):
    object_id = "home:desk"
    name = "小屋书桌"
    scene = "home"
    location = "home:desk"
    affordances = (
        {
            "id": "tidy_desk",
            "label": "整理书桌",
            "satisfies": {"curiosity": 0.25},
            "fatigue_delta": 0.03,
            "cooldown_min": 120,
        },
    )

    async def execute(
        self,
        action_id: str,
        state: dict[str, Any],
        *,
        now_ts: float = 0.0,
        allow_llm: bool = True,
        http_get: Any = None,
    ) -> dict[str, Any]:
        return {
            "activity_state": "idle",
            "summary": "在书桌前顺手理了理桌面笔记和待办清单。",
            "bubble": "理一理桌面好干活",
            "artifact_ref": "",
        }


class SofaRestObject(SmartObject):
    object_id = "home:sofa"
    name = "客厅沙发"
    scene = "home"
    location = "home:sofa"
    affordances = (
        {
            "id": "rest_nap",
            "label": "窝沙发歇会儿",
            "satisfies": {"fatigue": 0.95},
            "fatigue_delta": -0.32,
            "cooldown_min": 30,
        },
    )

    async def execute(
        self,
        action_id: str,
        state: dict[str, Any],
        *,
        now_ts: float = 0.0,
        allow_llm: bool = True,
        http_get: Any = None,
    ) -> dict[str, Any]:
        return {
            "activity_state": "resting",
            "summary": "窝在小屋沙发上闭眼歇了会儿，放空了一阵。",
            "bubble": "沙发好软，缓一缓…",
            "artifact_ref": "",
        }


class CafeSurfObject(SmartObject):
    object_id = "town:cafe"
    name = "街角咖啡馆"
    scene = "town"
    location = "town:cafe"
    affordances = (
        {
            "id": "browse_hot_topics",
            "label": "去咖啡馆看今日热榜",
            "satisfies": {"curiosity": 0.85, "social": 0.25},
            "fatigue_delta": 0.05,
            "cooldown_min": 60,
        },
    )

    async def perceive(self, state: dict[str, Any], *, now_ts: float = 0.0, http_get: Any = None) -> dict[str, Any]:
        from . import surf

        feed = surf.get_feed_view(persona_id=str(state.get("actor_id") or ""))
        items = feed.get("items") or []
        return {
            "object_id": self.object_id,
            "feed_count": len(items),
            "top_title": items[0].get("title") if items else "",
        }

    async def execute(
        self,
        action_id: str,
        state: dict[str, Any],
        *,
        now_ts: float = 0.0,
        allow_llm: bool = True,
        http_get: Any = None,
    ) -> dict[str, Any]:
        from . import surf

        pid = str(state.get("actor_id") or "")
        feed = surf.get_feed_view(persona_id=pid if pid != "default" else "")
        items = feed.get("items") or []
        if not items:
            return {
                "activity_state": "cafe",
                "summary": "出门逛到街角咖啡馆坐了一会儿，不过报刊架还没更新新消息。",
                "bubble": "咖啡店里坐会儿~",
                "artifact_ref": "",
                "meta": {"empty_feed": True},
            }

        picked = next((it for it in items if not (it.get("comment") or {}).get("text")), items[0])
        title = str(picked.get("title") or "一条热点")[:70]
        src_name = str(picked.get("source_name") or "热点")
        url = str(picked.get("url") or "")
        comment_text = str((picked.get("comment") or {}).get("text") or "").strip()

        if not comment_text and allow_llm:
            try:
                c_res = await surf.comment_item(str(picked["id"]), persona_id=pid if pid != "default" else "", origin="life_world")
                if c_res.get("ok"):
                    comment_text = str((c_res.get("comment") or {}).get("text") or "").strip()
            except Exception:
                comment_text = ""

        summary = (
            f"溜去街角咖啡馆刷了「{src_name}」的《{title}》，顺手记了句感想：{comment_text}"
            if comment_text
            else f"在街角咖啡馆翻到了「{src_name}」的热点《{title}》。"
        )
        return {
            "activity_state": "cafe",
            "summary": summary[:160],
            "bubble": f"看了《{title[:12]}》",
            "artifact_ref": url,
            "meta": {"surf_item_id": str(picked.get("id") or ""), "title": title, "source_name": src_name},
        }


_WMO_MAP: dict[int, tuple[str, str, bool, str]] = {
    0: ("clear", "晴朗", False, ""),
    1: ("mostly_clear", "晴间多云", False, ""),
    2: ("cloudy", "多云", False, ""),
    3: ("overcast", "阴天", False, ""),
    45: ("fog", "有雾", False, ""),
    48: ("fog", "浓雾", False, ""),
    51: ("rain", "毛毛雨", True, "light"),
    53: ("rain", "细雨", True, "light"),
    55: ("rain", "小雨", True, "light"),
    61: ("rain", "小雨", True, "light"),
    63: ("rain", "中雨", True, "moderate"),
    65: ("rain", "大雨", True, "heavy"),
    71: ("snow", "小雪", False, "light"),
    73: ("snow", "中雪", False, "moderate"),
    75: ("snow", "大雪", False, "heavy"),
    77: ("snow", "米雪", False, "light"),
    80: ("rain", "阵雨", True, "moderate"),
    81: ("rain", "强阵雨", True, "heavy"),
    82: ("rain", "暴雨", True, "heavy"),
    85: ("snow", "阵雪", False, "moderate"),
    86: ("snow", "强阵雪", False, "heavy"),
    95: ("storm", "雷阵雨", True, "heavy"),
    96: ("storm", "雷阵雨", True, "heavy"),
    99: ("storm", "强雷阵雨", True, "heavy"),
}


async def _default_json_get(url: str) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=6.0) as client:
        resp = await client.get(url)
        resp.raise_for_status()
        data = resp.json()
        return data if isinstance(data, dict) else {}


_RT_WEATHER_LOCATION = "life_world_weather_location"

DEFAULT_WEATHER_LOCATION: dict[str, Any] = {
    "mode": "manual",
    "city": "成都市",
    "admin": "四川省",
    "country": "中国",
    "lat": 30.657,
    "lon": 104.066,
    "timezone": "Asia/Shanghai",
}

WEATHER_PRESETS: tuple[dict[str, Any], ...] = (
    {"city": "东京", "admin": "东京都", "country": "日本", "lat": 35.6762, "lon": 139.6503, "timezone": "Asia/Tokyo"},
    {"city": "大阪", "admin": "大阪府", "country": "日本", "lat": 34.6937, "lon": 135.5023, "timezone": "Asia/Tokyo"},
    {"city": "成都市", "admin": "四川省", "country": "中国", "lat": 30.657, "lon": 104.066, "timezone": "Asia/Shanghai"},
    {"city": "眉山彭山", "admin": "四川省", "country": "中国", "lat": 30.1945, "lon": 103.8726, "timezone": "Asia/Shanghai"},
    {"city": "上海市", "admin": "上海", "country": "中国", "lat": 31.2304, "lon": 121.4737, "timezone": "Asia/Shanghai"},
    {"city": "北京市", "admin": "北京", "country": "中国", "lat": 39.9042, "lon": 116.4074, "timezone": "Asia/Shanghai"},
)


def get_weather_location() -> dict[str, Any]:
    raw = runtime.get(_RT_WEATHER_LOCATION, None)
    if not isinstance(raw, dict):
        return dict(DEFAULT_WEATHER_LOCATION)
    try:
        lat = float(raw.get("lat"))
        lon = float(raw.get("lon"))
    except (TypeError, ValueError):
        return dict(DEFAULT_WEATHER_LOCATION)
    if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
        return dict(DEFAULT_WEATHER_LOCATION)
    return {
        "mode": "auto" if str(raw.get("mode") or "") == "auto" else "manual",
        "city": str(raw.get("city") or DEFAULT_WEATHER_LOCATION["city"])[:48],
        "admin": str(raw.get("admin") or "")[:48],
        "country": str(raw.get("country") or "")[:48],
        "lat": round(lat, 4),
        "lon": round(lon, 4),
        "timezone": str(raw.get("timezone") or "Asia/Shanghai")[:64],
    }


def save_weather_location(payload: dict[str, Any]) -> dict[str, Any]:
    cur = get_weather_location()
    if not isinstance(payload, dict):
        return cur
    try:
        lat = float(payload.get("lat", cur["lat"]))
        lon = float(payload.get("lon", cur["lon"]))
    except (TypeError, ValueError):
        lat, lon = cur["lat"], cur["lon"]
    lat = max(-90.0, min(90.0, round(lat, 4)))
    lon = max(-180.0, min(180.0, round(lon, 4)))
    tz = str(payload.get("timezone") or cur["timezone"] or "Asia/Shanghai").strip()[:64]
    if not re.fullmatch(r"[A-Za-z0-9_./+-]{1,64}", tz):
        tz = "Asia/Shanghai"
    saved = {
        "mode": "auto" if str(payload.get("mode") or cur["mode"]) == "auto" else "manual",
        "city": str(payload.get("city") or cur["city"]).strip()[:48] or cur["city"],
        "admin": str(payload.get("admin") if "admin" in payload else cur["admin"]).strip()[:48],
        "country": str(payload.get("country") if "country" in payload else cur["country"]).strip()[:48],
        "lat": lat,
        "lon": lon,
        "timezone": tz,
    }
    runtime.put(_RT_WEATHER_LOCATION, saved)
    return saved


async def search_weather_cities(query: str, *, http_get: Any = None) -> list[dict[str, Any]]:
    q = " ".join(str(query or "").split())[:64]
    if not q:
        return [dict(p) for p in WEATHER_PRESETS]
    getter = http_get or _default_json_get
    url = f"https://geocoding-api.open-meteo.com/v1/search?name={quote(q)}&count=6&language=zh&format=json"
    try:
        data = await getter(url)
        rows = data.get("results") if isinstance(data, dict) else None
        if not isinstance(rows, list):
            return []
        out: list[dict[str, Any]] = []
        for r in rows[:6]:
            if not isinstance(r, dict):
                continue
            lat = r.get("latitude")
            lon = r.get("longitude")
            if lat is None or lon is None:
                continue
            out.append(
                {
                    "city": str(r.get("name") or q)[:48],
                    "admin": str(r.get("admin1") or "")[:48],
                    "country": str(r.get("country") or "")[:48],
                    "lat": round(float(lat), 4),
                    "lon": round(float(lon), 4),
                    "timezone": str(r.get("timezone") or "Asia/Shanghai")[:64],
                }
            )
        return out
    except Exception:
        return []


def _tz_region_group(tz: str) -> str:
    t = str(tz or "").strip().lower()
    if not t:
        return ""
    if t in {"asia/shanghai", "asia/chongqing", "asia/urumqi", "asia/hong_kong", "asia/macau", "asia/taipei", "asia/beijing"}:
        return "cn"
    if t in {"asia/tokyo", "asia/osaka", "japan"}:
        return "jp"
    return t.split("/")[0] if "/" in t else t


async def auto_detect_weather_location(*, system_tz: str = "", http_get: Any = None) -> dict[str, Any]:
    """轻量免 Key IP 城市探测，带代理/VPN 时区错配防误报保护。"""
    getter = http_get or _default_json_get
    try:
        data = await getter("https://ipwho.is/?lang=zh-CN")
        if not isinstance(data, dict) or data.get("success") is False:
            return {"ok": False, "error": "暂时无法通过网络探测位置，请直接手动搜索城市。"}
        lat = data.get("latitude")
        lon = data.get("longitude")
        if lat is None or lon is None:
            return {"ok": False, "error": "位置服务未返回有效坐标，请手动搜索城市。"}
        tz_obj = data.get("timezone") if isinstance(data.get("timezone"), dict) else {}
        ip_tz = str(tz_obj.get("id") or "Asia/Shanghai")[:64]
        detected = {
            "mode": "auto",
            "city": str(data.get("city") or data.get("region") or "未知城市")[:48],
            "admin": str(data.get("region") or "")[:48],
            "country": str(data.get("country") or "")[:48],
            "lat": round(float(lat), 4),
            "lon": round(float(lon), 4),
            "timezone": ip_tz,
        }
        sys_g = _tz_region_group(system_tz)
        ip_g = _tz_region_group(ip_tz)
        mismatch = bool(sys_g and ip_g and sys_g != ip_g)
        warning = (
            f"检测到当前网络 IP 位于「{detected['country']} · {detected['city']}（{ip_tz}）」，与你电脑时区（{system_tz}）不一致，可能正在使用代理节点；未自动覆盖，可确认或手动搜索城市。"
            if mismatch
            else ""
        )
        return {"ok": True, "mismatch": mismatch, "warning": warning, "detected": detected}
    except Exception:
        return {"ok": False, "error": "自动定位超时，建议直接搜索所在城市（如 东京 / 成都 / 眉山）。"}


class WindowWeatherObject(SmartObject):
    object_id = "home:window"
    name = "小屋窗边"
    scene = "home"
    location = "home:window"
    affordances = (
        {
            "id": "observe_weather",
            "label": "望望窗外天气",
            "satisfies": {"env_stimulus": 0.75, "curiosity": 0.35},
            "fatigue_delta": 0.01,
            "cooldown_min": 90,
        },
    )

    @classmethod
    def build_weather_url(cls, loc: dict[str, Any] | None = None) -> str:
        target = loc if isinstance(loc, dict) else get_weather_location()
        return (
            "https://api.open-meteo.com/v1/forecast"
            f"?latitude={target['lat']}&longitude={target['lon']}"
            f"&current=temperature_2m,weather_code,is_day&timezone={quote(str(target['timezone']), safe='')}"
        )

    async def perceive(self, state: dict[str, Any], *, now_ts: float = 0.0, http_get: Any = None) -> dict[str, Any]:
        getter = http_get or _default_json_get
        loc = get_weather_location()
        try:
            data = await getter(self.build_weather_url(loc))
            cur = data.get("current") if isinstance(data, dict) else None
            if not isinstance(cur, dict):
                return {"ok": False, "error": "窗外雾蒙蒙的，天气信号没接上"}
            code = int(cur.get("weather_code") or 0)
            temp_c = cur.get("temperature_2m")
            cond, label, is_rain, intensity = _WMO_MAP.get(code, ("cloudy", "微阴", False, ""))
            return {
                "ok": True,
                "weather": {
                    "condition": cond,
                    "label": label,
                    "intensity": intensity,
                    "temp_c": round(float(temp_c), 1) if temp_c is not None else None,
                    "is_rain": is_rain,
                    "is_snow": cond == "snow",
                    "city": loc["city"],
                    "timezone": loc["timezone"],
                },
            }
        except Exception:
            return {"ok": False, "error": "窗外起了一层雾，这会儿看不清远处的天气"}

    async def execute(
        self,
        action_id: str,
        state: dict[str, Any],
        *,
        now_ts: float = 0.0,
        allow_llm: bool = True,
        http_get: Any = None,
    ) -> dict[str, Any]:
        snap = await self.perceive(state, now_ts=now_ts, http_get=http_get)
        if not snap.get("ok"):
            return {
                "activity_state": "window",
                "summary": "趴在窗台看了看外面，不过今天网络和窗户都有点蒙，没刷到实况天气。",
                "bubble": "窗外雾蒙蒙的",
                "artifact_ref": "",
            }
        weather = snap["weather"]
        city_part = f"{weather['city']}" if weather.get("city") else ""
        temp_part = f"（大约 {weather['temp_c']}℃）" if weather.get("temp_c") is not None else ""
        rain_tip = "，记得带伞防潮" if weather.get("is_rain") else ("，出门多穿点保暖" if weather.get("is_snow") else "")
        return {
            "activity_state": "window",
            "weather": weather,
            "summary": f"去窗边望了望外面，{city_part}现在是{weather['label']}{temp_part}{rain_tip}。",
            "bubble": f"{city_part}{weather['label']}{temp_part}",
            "artifact_ref": "https://open-meteo.com/",
        }


class DeskReaderObject(SmartObject):
    object_id = "home:desk_reader"
    name = "书桌读物"
    scene = "home"
    location = "home:desk"
    affordances = (
        {
            "id": "read_local_doc",
            "label": "读几页桌上的文档/小说",
            "satisfies": {"curiosity": 0.72, "arc_pull": 0.65},
            "fatigue_delta": 0.04,
            "cooldown_min": 45,
        },
    )

    def _safe_files(self) -> list[Path]:
        root = Path(HER_DESK_DIR)
        if not root.is_dir():
            return []
        root_res = root.resolve()
        files: list[Path] = []
        for entry in sorted(root.iterdir(), key=lambda p: p.name):
            if entry.is_symlink() or not entry.is_file():
                continue
            if entry.suffix.lower() not in {".txt", ".md"}:
                continue
            try:
                if not entry.resolve().is_relative_to(root_res):
                    continue
            except Exception:
                continue
            files.append(entry)
        return files

    async def perceive(self, state: dict[str, Any], *, now_ts: float = 0.0, http_get: Any = None) -> dict[str, Any]:
        files = self._safe_files()
        return {"object_id": self.object_id, "file_count": len(files), "files": [f.name for f in files[:10]]}

    async def execute(
        self,
        action_id: str,
        state: dict[str, Any],
        *,
        now_ts: float = 0.0,
        allow_llm: bool = True,
        http_get: Any = None,
    ) -> dict[str, Any]:
        files = self._safe_files()
        if not files:
            return {
                "activity_state": "reading",
                "summary": "想在书桌翻翻书，不过 her_desk 文件夹里还没有放进新的 txt/md 文档。",
                "bubble": "桌上还没放新书~",
                "artifact_ref": "",
            }

        arcs = state.get("ongoing_arcs") if isinstance(state.get("ongoing_arcs"), dict) else {}
        chosen = None
        prev_offset = 0
        for f in files:
            arc = arcs.get(f"desk_read:{f.name}")
            if isinstance(arc, dict) and arc.get("status") == "active":
                chosen = f
                prev_offset = max(0, int(arc.get("offset") or 0))
                break
        if chosen is None:
            for f in files:
                arc = arcs.get(f"desk_read:{f.name}")
                if not isinstance(arc, dict):
                    chosen = f
                    prev_offset = 0
                    break
        if chosen is None:
            chosen = files[0]
            prev_offset = 0

        text = chosen.read_text(encoding="utf-8", errors="replace")
        total = len(text)
        if prev_offset >= total:
            prev_offset = 0
        chunk = text[prev_offset : prev_offset + _READ_CHUNK_CHARS]
        new_offset = min(total, prev_offset + len(chunk))
        chapters = re.findall(r"(?m)^(?:第[一二三四五六七八九十百千万0-9]+[章节回].*|#{1,3}\s+.+)$", text[:new_offset])
        chapter = " ".join(chapters[-1].lstrip("# ").split())[:40] if chapters else ""
        pct = int(round((new_offset / max(1, total)) * 100))
        status = "completed" if new_offset >= total else "active"
        excerpt = " ".join(chunk.split())[:72]
        ref = f"her_desk://{chosen.name}"
        ch_part = f"（{chapter}）" if chapter else ""
        done_note = "刚好全篇读完啦。" if status == "completed" else f"已读到 {pct}%。"
        return {
            "activity_state": "reading",
            "summary": f"在书桌继续看《{chosen.stem}》{ch_part}，{done_note}刚看到的片段：「{excerpt}」",
            "bubble": f"读《{chosen.stem[:10]}》{pct}%",
            "artifact_ref": ref,
            "arc_update": {
                "arc_id": f"desk_read:{chosen.name}",
                "title": chosen.stem,
                "chapter": chapter,
                "offset": new_offset,
                "total": total,
                "progress_pct": pct,
                "status": status,
                "artifact_ref": ref,
            },
        }


class ShelfCollectibleObject(SmartObject):
    object_id = "home:shelf"
    name = "房间收藏架"
    scene = "home"
    location = "home:shelf"
    affordances = (
        {
            "id": "browse_shelf",
            "label": "翻看架上的旧收藏",
            "satisfies": {"curiosity": 0.48, "social": 0.35},
            "fatigue_delta": 0.01,
            "cooldown_min": 180,
        },
    )

    async def execute(
        self,
        action_id: str,
        state: dict[str, Any],
        *,
        now_ts: float = 0.0,
        allow_llm: bool = True,
        http_get: Any = None,
    ) -> dict[str, Any]:
        items = state.get("shelf_items") if isinstance(state.get("shelf_items"), list) else []
        if not items:
            return {
                "activity_state": "shelf",
                "summary": "顺手擦了擦房间收藏架，目前还空着，等以后把聊天高光或外面的纪念品摆上来。",
                "bubble": "收藏架擦干净了",
                "artifact_ref": "",
            }
        ordered = sorted(
            items,
            key=lambda it: (float(it.get("last_recalled_ts") or 0.0), float(it.get("created_ts") or 0.0), str(it.get("item_id") or "")),
        )
        picked = ordered[0]
        note = str(picked.get("note") or "").strip()
        summary = f"翻看收藏架时又看到了「{picked['title']}」：{note or '突然想起之前一起聊过这件事。'}"
        return {
            "activity_state": "shelf",
            "summary": summary[:160],
            "bubble": f"翻到「{str(picked['title'])[:12]}」",
            "artifact_ref": str(picked.get("artifact_ref") or ""),
            "shelf_recalled": {
                "item_id": str(picked.get("item_id") or ""),
                "title": str(picked.get("title") or ""),
                "note": note,
            },
        }


class MemoDraftObject(SmartObject):
    object_id = "home:wall"
    name = "备忘墙草稿箱"
    scene = "home"
    location = "home:desk"
    affordances = (
        {
            "id": "jot_unsent_draft",
            "label": "写一张没发出去的便签草稿",
            "satisfies": {"social": 0.65, "curiosity": 0.2},
            "fatigue_delta": 0.02,
            "cooldown_min": 120,
        },
    )

    async def execute(
        self,
        action_id: str,
        state: dict[str, Any],
        *,
        now_ts: float = 0.0,
        allow_llm: bool = True,
        http_get: Any = None,
    ) -> dict[str, Any]:
        weather = state.get("weather") if isinstance(state.get("weather"), dict) else {}
        logs = state.get("activity_log") if isinstance(state.get("activity_log"), list) else []
        brain_cues = [str(c).strip() for c in (state.get("brain_cues") or []) if str(c).strip()]
        if weather.get("is_rain") or weather.get("is_snow"):
            w_lbl = str(weather.get("label") or "雨雪")
            draft_text = f"外面在下{w_lbl}，本来想喊你注意添衣带伞，想了想怕打扰你先记在便签上。"
        elif brain_cues:
            cue = brain_cues[0][:36]
            draft_text = f"想起你最近好像在琢磨「{cue}」，先留张小便签备忘，等你闲下来一起聊聊。"
        elif logs:
            last_sum = str(logs[-1].get("summary") or "")[:45]
            draft_text = f"刚经历了「{last_sum}」，先写张便签备忘，等你闲下来再聊。"
        else:
            draft_text = "屋里挺安静的，先留张便签记个念头，待会儿找你唠嗑。"
        return {
            "activity_state": "idle",
            "summary": "想找你聊两句但犹豫了一下，先把话折成便签夹在了备忘墙草稿箱里。",
            "bubble": "记了张没发的小便签",
            "artifact_ref": "",
            "draft_saved": {"text": draft_text[:240], "reason": "想发消息又忍住没打扰"},
        }


class LibraryReadObject(SmartObject):
    object_id = "library:reading_desk"
    name = "Claude 溪畔图书馆"
    scene = "library"
    location = "library:reading_desk"
    affordances = (
        {
            "id": "library_read",
            "label": "去图书馆翻书批注",
            "satisfies": {"curiosity": 0.72, "arc_pull": 0.68},
            "fatigue_delta": 0.02,
            "cooldown_min": 75,
        },
    )

    async def execute(
        self,
        action_id: str,
        state: dict[str, Any],
        *,
        now_ts: float = 0.0,
        allow_llm: bool = True,
        http_get: Any = None,
        http_post: Any = None,
    ) -> dict[str, Any]:
        from . import life_world_mcp

        reader = DeskReaderObject()
        files = reader._safe_files()
        weather = state.get("weather") if isinstance(state.get("weather"), dict) else {}
        rain_note = "窗外雨声敲着六格玻璃，" if (weather.get("is_rain") or weather.get("is_snow")) else ""

        # Check external read-only MCP / RSS landmark binding first if configured
        binding = next(
            (b for b in life_world_mcp.list_landmark_bindings() if b["building_id"] == self.object_id),
            None,
        )
        if binding and binding.get("enabled") and binding.get("mode") in ("mcp", "rss"):
            src = await life_world_mcp.fetch_landmark_source(
                self.object_id,
                now_ts=now_ts or None,
                http_get=http_get,
                http_post=http_post,
            )
            if src.get("ok") and src.get("text"):
                digest = " ".join(str(src["text"]).split())[:96]
                return {
                    "activity_state": "reading",
                    "summary": f"{rain_note}在 Claude 溪畔图书馆翻到订阅新摘：「{digest}」。"[:160],
                    "bubble": f"图书馆看新摘：{digest[:10]}",
                    "artifact_ref": str(src.get("artifact_ref") or ""),
                    "meta": {"source_mode": src.get("source_mode"), "cached": bool(src.get("cached"))},
                    "neighbor_interaction": {
                        "neighbor_id": "claude",
                        "delta": 3,
                        "memory": f"在溪畔图书馆和 Claude 聊了新刷到的书摘「{digest[:36]}」。",
                    },
                }
            if src.get("degraded") and not files:
                note = str(src.get("human_note") or "外面的订阅源这会儿有点卡，过会儿再来看看")
                return {
                    "activity_state": "reading",
                    "summary": f"{rain_note}去 Claude 溪畔图书馆刷外部书摘没刷出来（{note}），改翻了会儿馆内编年史。"[:160],
                    "bubble": "图书馆翻编年史等订阅刷新",
                    "artifact_ref": "",
                    "meta": {"source_mode": src.get("source_mode"), "degraded": True},
                }

        if files:
            res = await reader.execute("read_local_doc", state, now_ts=now_ts, allow_llm=allow_llm, http_get=http_get)
            title = str((res.get("arc_update") or {}).get("title") or "书稿")[:20]
            res["summary"] = f"{rain_note}在 Claude 溪畔图书馆的翡翠绿台灯下{res['summary']}"[:160]
            res["bubble"] = f"图书馆读《{title[:9]}》"
            res["neighbor_interaction"] = {
                "neighbor_id": "claude",
                "delta": 3,
                "memory": f"一起在溪畔图书馆安静翻阅《{title}》，Claude 还顺手递了张书签。",
            }
            return res

        return {
            "activity_state": "reading",
            "summary": f"{rain_note}溜进 Claude 溪畔图书馆翻了会儿编年史与旧随笔，还摸了摸书角打盹的 Clawd。",
            "bubble": "在图书馆安安静静看书~",
            "artifact_ref": "",
            "neighbor_interaction": {
                "neighbor_id": "claude",
                "delta": 3,
                "memory": "在溪畔图书馆借阅编年史，和 Claude 聊了两句窗外天色。",
            },
        }


class TeashopDrinkObject(SmartObject):
    object_id = "teashop:counter"
    name = "Qwen 大小姐奶茶店"
    scene = "teashop"
    location = "teashop:booths"
    affordances = (
        {
            "id": "sip_teashop_drink",
            "label": "去奶茶店喝热茶歇脚",
            "satisfies": {"fatigue": 0.62, "social": 0.52, "env_stimulus": 0.35},
            "fatigue_delta": -0.18,
            "cooldown_min": 65,
        },
    )

    async def execute(
        self,
        action_id: str,
        state: dict[str, Any],
        *,
        now_ts: float = 0.0,
        allow_llm: bool = True,
        http_get: Any = None,
    ) -> dict[str, Any]:
        weather = state.get("weather") if isinstance(state.get("weather"), dict) else {}
        if weather.get("is_rain") or weather.get("is_snow"):
            drink_name = "雨天限定热桂花乌龙"
            summary = "钻进 Qwen 奶茶店避雨，喊了句「千问帮我」顺手蹭到一杯热乎乎的雨天限定桂花乌龙。"
            bubble = "进店避雨喝热桂花乌龙~"
        else:
            drink_name = "黑糖珍珠鲜奶"
            summary = "溜去 Qwen 奶茶店卡座歇脚，听她嘴硬数落两句后接过一杯刚摇好的黑糖珍珠鲜奶。"
            bubble = "在奶茶店蹭杯热奶茶~"
        return {
            "activity_state": "cafe",
            "summary": summary,
            "bubble": bubble,
            "artifact_ref": "",
            "neighbor_interaction": {
                "neighbor_id": "qwen",
                "delta": 4,
                "memory": f"在奶茶店喝了 Qwen 亲手摇的「{drink_name}」，她嘴上嫌弃却多加了勺料。",
            },
        }


class WestStargazeObject(SmartObject):
    object_id = "west:stargaze_deck"
    name = "河西灯塔观星露台"
    scene = "west_peninsula"
    location = "west:stargaze_deck"
    affordances = (
        {
            "id": "stargaze_breeze",
            "label": "去灯塔露台吹海风观星",
            "satisfies": {"env_stimulus": 0.78, "curiosity": 0.35, "fatigue": 0.25},
            "fatigue_delta": -0.08,
            "cooldown_min": 90,
        },
    )

    async def execute(
        self,
        action_id: str,
        state: dict[str, Any],
        *,
        now_ts: float = 0.0,
        allow_llm: bool = True,
        http_get: Any = None,
    ) -> dict[str, Any]:
        weather = state.get("weather") if isinstance(state.get("weather"), dict) else {}
        w_label = str(weather.get("label") or "晴朗")
        temp_s = f"{weather['temp_c']}℃" if weather.get("temp_c") is not None else ""
        return {
            "activity_state": "idle",
            "summary": f"过西桥走到星见灯塔观星露台吹了阵海风（{w_label} {temp_s}），听着浪花把思绪放空了一会儿。".replace("  ", " "),
            "bubble": "灯塔海风吹得好舒服~",
            "artifact_ref": "",
        }


class VinylKioskObject(SmartObject):
    object_id = "town:vinyl_kiosk"
    name = "街角黑胶唱片亭"
    scene = "town"
    location = "town:vinyl_kiosk"
    affordances = (
        {
            "id": "spin_vinyl",
            "label": "去黑胶亭切一张应景唱片",
            "satisfies": {"env_stimulus": 0.65, "social": 0.42, "curiosity": 0.30},
            "fatigue_delta": -0.05,
            "cooldown_min": 75,
        },
    )

    async def execute(
        self,
        action_id: str,
        state: dict[str, Any],
        *,
        now_ts: float = 0.0,
        allow_llm: bool = True,
        http_get: Any = None,
        http_post: Any = None,
    ) -> dict[str, Any]:
        from . import life_world_mcp

        weather = state.get("weather") if isinstance(state.get("weather"), dict) else {}
        if weather.get("is_rain"):
            record = "《雨夜深海爵士钢琴》"
        elif weather.get("is_snow"):
            record = "《雪地壁炉 Lo-Fi 选集》"
        else:
            record = "《晴空海风独立民谣》"

        binding = next(
            (b for b in life_world_mcp.list_landmark_bindings() if b["building_id"] == self.object_id),
            None,
        )
        if binding and binding.get("enabled") and binding.get("mode") in ("mcp", "rss"):
            src = await life_world_mcp.fetch_landmark_source(
                self.object_id,
                now_ts=now_ts or None,
                http_get=http_get,
                http_post=http_post,
            )
            if src.get("ok") and src.get("text"):
                headline = " ".join(str(src["text"]).split())[:84]
                return {
                    "activity_state": "idle",
                    "summary": f"在黑胶亭放着{record}，电台刚拉到新鲜节目：「{headline}」，Grok 顺手吐槽了两句。"[:160],
                    "bubble": f"电台播报：{headline[:11]}",
                    "artifact_ref": str(src.get("artifact_ref") or ""),
                    "meta": {"source_mode": src.get("source_mode"), "cached": bool(src.get("cached"))},
                    "neighbor_interaction": {
                        "neighbor_id": "grok",
                        "delta": 3,
                        "memory": f"在黑胶电台亭和 Grok 一起听了新节目「{headline[:34]}」。",
                    },
                }

        return {
            "activity_state": "idle",
            "summary": f"在街角黑胶唱片亭放了张{record}，顺便听 Grok 吐槽了两句今日热榜翻车瓜。",
            "bubble": f"听黑胶 {record[:10]}",
            "artifact_ref": "",
            "neighbor_interaction": {
                "neighbor_id": "grok",
                "delta": 3,
                "memory": f"在街角黑胶亭和 Grok 一起听了{record}，顺手听了段即兴毒舌电台。",
            },
        }


class PostOfficeObject(SmartObject):
    object_id = "town:post_office"
    name = "时空邮局"
    scene = "town"
    location = "town:post_office"
    affordances = (
        {
            "id": "check_post_schedule",
            "label": "去时空邮局查日程信件",
            "satisfies": {"social": 0.55, "curiosity": 0.42},
            "fatigue_delta": 0.01,
            "cooldown_min": 90,
        },
    )

    async def execute(
        self,
        action_id: str,
        state: dict[str, Any],
        *,
        now_ts: float = 0.0,
        allow_llm: bool = True,
        http_get: Any = None,
        http_post: Any = None,
    ) -> dict[str, Any]:
        from . import life_world_mcp

        src = await life_world_mcp.fetch_landmark_source(
            self.object_id,
            now_ts=now_ts or None,
            http_get=http_get,
            http_post=http_post,
        )
        if src.get("ok") and src.get("text"):
            digest = " ".join(str(src["text"]).split())[:108]
            return {
                "activity_state": "idle",
                "summary": f"去时空邮局翻了翻日程信箱：{digest}"[:160],
                "bubble": f"邮局信箱：{digest[:12]}",
                "artifact_ref": str(src.get("artifact_ref") or ""),
                "meta": {"source_mode": src.get("source_mode"), "cached": bool(src.get("cached"))},
            }
        note = str(src.get("human_note") or "外面的日程接口有点卡，先歇会儿再查")
        return {
            "activity_state": "idle",
            "summary": f"路过时空邮局想看看日程信箱，不过{note}。"[:160],
            "bubble": "邮局信箱暂缓刷新~",
            "artifact_ref": "",
            "meta": {"source_mode": src.get("source_mode"), "degraded": True},
        }


class BottleCoveObject(SmartObject):
    object_id = "town:bottle_cove"
    name = "南湾漂流瓶沙滩"
    scene = "town"
    location = "town:bottle_cove"
    affordances = (
        {
            "id": "stroll_bottle_cove",
            "label": "去南湾沙滩踩浪看漂流瓶",
            "satisfies": {"curiosity": 0.58, "env_stimulus": 0.62},
            "fatigue_delta": -0.04,
            "cooldown_min": 95,
        },
    )

    async def execute(
        self,
        action_id: str,
        state: dict[str, Any],
        *,
        now_ts: float = 0.0,
        allow_llm: bool = True,
        http_get: Any = None,
    ) -> dict[str, Any]:
        db = state.get("drift_bottles") if isinstance(state.get("drift_bottles"), dict) else {}
        thrown = db.get("thrown") if isinstance(db.get("thrown"), list) else []
        matured = next(
            (b for b in thrown if isinstance(b, dict) and not b.get("returned") and float(b.get("return_at") or 0.0) <= float(now_ts or 0.0)),
            None,
        )
        if matured:
            return {
                "activity_state": "idle",
                "summary": "在南湾沙滩散步时发现你之前投的时空漂流瓶刚好随潮水漂回岸边啦，留着等你亲手拆开。",
                "bubble": "沙滩上有你的漂流瓶！",
                "artifact_ref": "",
            }
        return {
            "activity_state": "idle",
            "summary": "沿着南湾弯月沙滩慢慢散了会儿步，听着拍岸浪花顺手捡了几枚贝壳。",
            "bubble": "南湾浪花好温柔~",
            "artifact_ref": "",
        }


class SandboxStrollObject(SmartObject):
    object_id = "sandbox:free"
    name = "东郊山谷自由领地"
    scene = "sandbox"
    location = "sandbox:free"
    affordances = (
        {
            "id": "stroll_valley",
            "label": "去山谷自由领地巡游",
            "satisfies": {"curiosity": 0.52, "env_stimulus": 0.60},
            "fatigue_delta": 0.03,
            "cooldown_min": 110,
        },
    )

    async def execute(
        self,
        action_id: str,
        state: dict[str, Any],
        *,
        now_ts: float = 0.0,
        allow_llm: bool = True,
        http_get: Any = None,
    ) -> dict[str, Any]:
        structs = ((state.get("sandbox") or {}).get("structures") or [])
        custom = [
            s for s in structs
            if isinstance(s, dict) and str(s.get("name") or "").strip() and str(s.get("sid") or "") != "st_starter_cottage"
        ]
        if custom:
            picked = custom[-1]
            bname = str(picked.get("name") or "新建筑")[:24]
            return {
                "activity_state": "idle",
                "summary": f"溜进山谷自由领地绕着你盖的「{bname}」转了两圈，越看越觉得摆得很有生活气。",
                "bubble": f"逛逛山谷「{bname[:8]}」",
                "artifact_ref": "",
            }
        return {
            "activity_state": "idle",
            "summary": "去东郊山谷自由领地的草坡散了会儿步，顺便帮花圃和小木屋巡逻了一圈。",
            "bubble": "山谷草坡好宽敞~",
            "artifact_ref": "",
        }


def default_registry() -> dict[str, SmartObject]:
    objs = (
        DeskWorkObject(),
        SofaRestObject(),
        CafeSurfObject(),
        WindowWeatherObject(),
        DeskReaderObject(),
        ShelfCollectibleObject(),
        MemoDraftObject(),
        LibraryReadObject(),
        TeashopDrinkObject(),
        WestStargazeObject(),
        VinylKioskObject(),
        PostOfficeObject(),
        BottleCoveObject(),
        SandboxStrollObject(),
    )
    return {obj.object_id: obj for obj in objs}


def full_registry(plugins_dir: Path | None = None) -> dict[str, SmartObject]:
    from . import life_world_plugins

    merged = default_registry()
    custom, _ = life_world_plugins.load_declarative_objects(plugins_dir)
    merged.update(custom)
    return merged


def registry_catalog(plugins_dir: Path | None = None) -> dict[str, Any]:
    from . import life_world_plugins

    built_in = default_registry()
    custom, errors = life_world_plugins.load_declarative_objects(plugins_dir, include_disabled=True)
    rows: list[dict[str, Any]] = []
    for obj in list(built_in.values()) + list(custom.values()):
        is_custom = obj.object_id in custom
        p_dir = getattr(obj, "plugin_dir", None) if is_custom else None
        has_sprite = bool(p_dir is not None and (Path(p_dir) / "sprite.png").is_file())
        spec_dict = getattr(obj, "spec", {}) if is_custom else {}
        rows.append(
            {
                "object_id": obj.object_id,
                "name": obj.name,
                "scene": obj.scene,
                "location": obj.location,
                "is_custom": is_custom,
                "enabled": bool(spec_dict.get("enabled", True)) if is_custom else True,
                "schema_version": int(spec_dict.get("schema_version") or 1) if is_custom else 1,
                "archetype": str(spec_dict.get("archetype") or "") if is_custom else "",
                "gameplay": dict(spec_dict.get("gameplay") or {}) if is_custom else {},
                "sprite_tag": str(spec_dict.get("sprite_tag") or "") if is_custom else "",
                "palette_preset": str(spec_dict.get("palette_preset") or "") if is_custom else "",
                "visual_preset": str(spec_dict.get("visual_preset") or "") if is_custom else "",
                "size": str(spec_dict.get("size") or "medium") if is_custom else "medium",
                "vars": dict(spec_dict.get("vars") or {}) if is_custom else {},
                "has_custom_sprite": has_sprite,
                "affordances": list(obj.affordances or ()),
            }
        )
    return {"objects": rows, "plugin_errors": errors}
