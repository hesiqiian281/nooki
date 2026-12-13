"""天气：open-meteo（免 key），带缓存。

- 城市名先经 geocoding API 换成经纬度并缓存
- 天气结果缓存 WEATHER_CACHE_MIN 分钟，避免每条消息都请求
- 给系统提示词注入一句话摘要，也支持「天气 [城市]」指令
"""
import asyncio
import re
import time

import httpx
from nonebot.log import logger

from . import config, jsonstore

GEO = "https://geocoding-api.open-meteo.com/v1/search"
FORECAST = "https://api.open-meteo.com/v1/forecast"
SAVED_FILE = config.DATA_DIR / "weather_places.json"
DEFAULTS_FILE = config.DATA_DIR / "weather_defaults.json"
GEO_NEGATIVE_CACHE_MIN = 10
MAX_SAVED_PLACES = 20
MAX_DEFAULT_PLACES = 8

# WMO 天气代码 -> 中文
WMO = {
    0: "晴", 1: "大致晴朗", 2: "多云", 3: "阴",
    45: "有雾", 48: "冻雾",
    51: "毛毛雨", 53: "小雨", 55: "中雨",
    56: "冻毛毛雨", 57: "冻雨",
    61: "小雨", 63: "中雨", 65: "大雨",
    66: "冻雨", 67: "强冻雨",
    71: "小雪", 73: "中雪", 75: "大雪", 77: "雪粒",
    80: "阵雨", 81: "强阵雨", 82: "暴雨",
    85: "小阵雪", 86: "大阵雪",
    95: "雷阵雨", 96: "雷阵雨伴冰雹", 99: "强雷暴伴冰雹",
}

_geo_cache: dict = {}
_geo_failed: dict = {}
_wx_cache: dict = {}
_saved_cache: dict | None = None
_defaults_cache: dict | None = None

# Open-Meteo 的中文地理搜索对部分区县名不稳定。这里保留行政区中心点，
# 只作为明确行政区名称的兜底，不会影响普通城市继续走在线解析。
KNOWN_LOCATIONS = {
    "彭山": (30.193278, 103.872852, "彭山区"),
    "彭山区": (30.193278, 103.872852, "彭山区"),
    "眉山彭山": (30.193278, 103.872852, "彭山区"),
    "眉山市彭山区": (30.193278, 103.872852, "彭山区"),
}


def _place_key(name: str) -> str:
    return re.sub(r"[\s,，。.!！、/\\_\-]+", "", str(name or "").strip().casefold())


def _load_saved() -> dict:
    global _saved_cache
    if _saved_cache is not None:
        return _saved_cache
    raw = jsonstore.load(SAVED_FILE, {})
    _saved_cache = raw if isinstance(raw, dict) else {}
    return _saved_cache


def _save_saved() -> None:
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(SAVED_FILE, _saved_cache or {}, indent=2)
    except Exception as e:  # noqa: BLE001
        logger.warning("保存天气城市失败: {}", e)


def _load_defaults() -> dict:
    global _defaults_cache
    if _defaults_cache is not None:
        return _defaults_cache
    raw = jsonstore.load(DEFAULTS_FILE, {})
    _defaults_cache = raw if isinstance(raw, dict) else {}
    places = _defaults_cache.get("places")
    _defaults_cache["places"] = places if isinstance(places, list) else []
    return _defaults_cache


def _save_defaults() -> None:
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(DEFAULTS_FILE, _load_defaults(), indent=2)
    except Exception as e:  # noqa: BLE001
        logger.warning("保存天气默认城市失败: {}", e)


def _user_places(user_id: str) -> dict:
    data = _load_saved()
    key = str(user_id or "").strip()
    if not key:
        return {"default": "", "places": {}}
    state = data.get(key)
    if not isinstance(state, dict):
        state = {"default": "", "places": {}}
        data[key] = state
    places = state.get("places")
    if not isinstance(places, dict):
        state["places"] = {}
    return state


def saved_places(user_id: str) -> list[dict]:
    """返回某个 QQ 用户保存的城市，按保存名排序。"""
    state = _user_places(user_id)
    out = []
    for key, item in state.get("places", {}).items():
        if isinstance(item, dict) and item.get("lat") is not None and item.get("lon") is not None:
            row = dict(item)
            row.setdefault("key", key)
            out.append(row)
    return sorted(out, key=lambda x: str(x.get("name") or x.get("key") or ""))


def saved_place(user_id: str, name: str = "") -> dict | None:
    """取保存的别名；name 为空时取该用户设置的个人默认城市。"""
    state = _user_places(user_id)
    places = state.get("places", {})
    wanted = _place_key(name) if str(name or "").strip() else str(state.get("default") or "")
    if wanted and wanted in places and isinstance(places[wanted], dict):
        return dict(places[wanted])
    if name:
        for key, item in places.items():
            if isinstance(item, dict) and _place_key(item.get("name")) == wanted:
                row = dict(item)
                row.setdefault("key", key)
                return row
    return None


def default_places() -> list[dict]:
    """控制台设置的全局默认城市，按添加顺序返回。"""
    out = []
    for item in _load_defaults().get("places", []):
        if isinstance(item, dict) and item.get("lat") is not None and item.get("lon") is not None:
            out.append(dict(item))
    return out[:MAX_DEFAULT_PLACES]


async def add_default_place(name: str, query: str = "") -> dict | None:
    """解析并加入全局默认城市；同名城市就地更新。"""
    name = str(name or "").strip()[:30]
    query = str(query or name).strip()[:60]
    if not name or not query:
        return None
    loc = await geocode(query)
    if not loc:
        return None
    lat, lon, resolved = loc
    data = _load_defaults()
    places = data.setdefault("places", [])
    key = _place_key(name)
    row = {"key": key, "name": name, "query": query, "resolved": resolved,
           "lat": lat, "lon": lon, "updated": time.time()}
    replaced = False
    for i, old in enumerate(places):
        if isinstance(old, dict) and (old.get("key") == key or
                                       _place_key(old.get("name")) == key):
            places[i] = row
            replaced = True
            break
    if not replaced:
        places.append(row)
    # 默认城市是全局配置，不允许无限增长；超出时淘汰最早更新时间。
    while len(places) > MAX_DEFAULT_PLACES:
        oldest = min(range(len(places)),
                     key=lambda i: float((places[i] or {}).get("updated") or 0))
        places.pop(oldest)
    _save_defaults()
    return dict(row)


def delete_default_place(name: str) -> bool:
    key = _place_key(name)
    if not key:
        return False
    data = _load_defaults()
    before = len(data.get("places") or [])
    data["places"] = [
        x for x in data.get("places", [])
        if not isinstance(x, dict) or x.get("key") != key
    ]
    if len(data["places"]) == before:
        return False
    _save_defaults()
    return True


def set_default_place(user_id: str, name: str) -> dict | None:
    state = _user_places(user_id)
    key = _place_key(name)
    if not key or key not in state.get("places", {}):
        return None
    state["default"] = key
    _save_saved()
    return dict(state["places"][key])


def delete_place(user_id: str, name: str) -> bool:
    state = _user_places(user_id)
    key = _place_key(name)
    if not key or key not in state.get("places", {}):
        return False
    del state["places"][key]
    if state.get("default") == key:
        state["default"] = ""
    _save_saved()
    return True


def _variants(city: str) -> list:
    """「眉山市彭山区」这种地名开放接口认不出来，试几种简化写法。"""
    out = [city]
    # 区县级中文地名经常把省/市/区连在一起，开放接口不一定能拆开。
    if "彭山" in city:
        out.extend(["彭山区", "彭山", "眉山市彭山区"])
    for suffix in ("省", "市", "区", "县", "自治州", "地区"):
        if city.endswith(suffix):
            out.append(city[: -len(suffix)])
    # 逐级砍：眉山市彭山区 -> 眉山市 -> 眉山
    parts = [p for p in city.replace("省", " ").replace("市", " ").replace("区", " ")
             .replace("县", " ").split() if p]
    if parts:
        out.append(parts[-1])
        out.append(parts[0])
    seen, res = set(), []
    for c in out:
        c = c.strip()
        if c and c not in seen:
            seen.add(c)
            res.append(c)
    return res


async def geocode(city: str):
    """城市名 -> (纬度, 经度, 标准名)。认不出来返回 None。"""
    city = (city or "").strip()
    if not city:
        return None
    known = KNOWN_LOCATIONS.get(_place_key(city))
    if known:
        return known
    if city in _geo_cache:
        return _geo_cache[city]
    failed_at = _geo_failed.get(city)
    if failed_at and time.time() - failed_at < GEO_NEGATIVE_CACHE_MIN * 60:
        return None
    last_error = None
    try:
        async with httpx.AsyncClient(timeout=12, follow_redirects=True) as client:
            for name in _variants(city):
                try:
                    r = await client.get(GEO, params={
                        "name": name, "count": 5, "language": "zh", "countryCode": "CN",
                    })
                    r.raise_for_status()
                    items = (r.json() or {}).get("results") or []
                except Exception as e:  # noqa: BLE001
                    last_error = e
                    continue
                if items:
                    it = items[0]
                    out = (it["latitude"], it["longitude"], city)
                    _geo_cache[city] = out
                    _geo_failed.pop(city, None)
                    logger.info("天气城市 {} 解析为 {} ({}, {})", city, it.get("name"),
                                it["latitude"], it["longitude"])
                    return out
    except Exception as e:  # noqa: BLE001
        last_error = e
    _geo_failed[city] = time.time()
    if last_error:
        logger.warning("查城市坐标失败 {}: {}", city, last_error)
    else:
        logger.warning("找不到城市坐标：{}（可以换成更完整的地名）", city)
    return None


async def save_place(user_id: str, label: str, query: str = "") -> dict | None:
    """保存一个用户自己的城市别名；保存时就解析并固定坐标，之后查询更稳定。"""
    label = str(label or "").strip()[:30]
    query = str(query or label).strip()[:60]
    if not label or not query:
        return None
    loc = await geocode(query)
    if not loc:
        return None
    lat, lon, resolved = loc
    state = _user_places(user_id)
    places = state.setdefault("places", {})
    key = _place_key(label)
    places[key] = {
        "key": key, "name": label, "query": query, "resolved": resolved,
        "lat": lat, "lon": lon, "updated": time.time(),
    }
    # 保存城市只保存地点，不偷偷覆盖个人默认；需要时用「设置默认天气城市」。
    while len(places) > MAX_SAVED_PLACES:
        oldest = min(places, key=lambda k: float(places[k].get("updated") or 0))
        if oldest == key and len(places) > 1:
            oldest = next(k for k in places if k != key)
        del places[oldest]
    _save_saved()
    return dict(places[key])


def _location_from_config(city: str) -> tuple | None:
    if config.WEATHER_LAT and config.WEATHER_LON:
        return config.WEATHER_LAT, config.WEATHER_LON, city
    return None


async def fetch(city: str = "", location: dict | None = None) -> dict:
    """取天气（带缓存）。返回 dict，失败返回 {}。"""
    requested_city = str(city or "").strip()
    city = requested_city or config.WEATHER_CITY
    if not config.WEATHER_ENABLED:
        return {}
    cache_key = city
    if location:
        cache_key = "saved:" + str(location.get("key") or location.get("name") or city)
    hit = _wx_cache.get(cache_key)
    if hit and time.time() - hit[0] < config.WEATHER_CACHE_MIN * 60:
        return hit[1]
    # 配了经纬度就直接用，不依赖 geocoding 接口（区级地名它经常认不出来）
    if location and location.get("lat") is not None and location.get("lon") is not None:
        lat, lon = location["lat"], location["lon"]
        name = location.get("resolved") or location.get("name") or city
    else:
        # .env 经纬度只属于默认城市；查询「天气 上海」时不能误用默认坐标。
        configured = (not requested_city
                      or _place_key(city) == _place_key(config.WEATHER_CITY))
        loc = (_location_from_config(city) if configured else None) or await geocode(city)
        if not loc:
            return {}
        lat, lon, name = loc
    last_error = None
    try:
        async with httpx.AsyncClient(timeout=20, follow_redirects=True) as client:
            for attempt in range(2):
                try:
                    r = await client.get(FORECAST, params={
                        "latitude": lat, "longitude": lon,
                        "current": "temperature_2m,weather_code,apparent_temperature",
                        "daily": "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
                        "timezone": "Asia/Shanghai", "forecast_days": 3,
                    })
                    r.raise_for_status()
                    d = r.json()
                    break
                except Exception as e:  # noqa: BLE001
                    last_error = e
                    if attempt == 0:
                        await asyncio.sleep(0.4)
            else:
                raise last_error
    except Exception as e:
        logger.warning("查天气失败 {}: {}", city, e)
        return {}
    cur = d.get("current") or {}
    daily = d.get("daily") or {}
    def _at(key, i):
        arr = daily.get(key) or []
        return arr[i] if len(arr) > i else None
    out = {
        "city": name,
        "temp": cur.get("temperature_2m"),
        "feels": cur.get("apparent_temperature"),
        "code": cur.get("weather_code"),
        "text": WMO.get(cur.get("weather_code"), "未知"),
        "today_max": _at("temperature_2m_max", 0),
        "today_min": _at("temperature_2m_min", 0),
        "today_code": _at("weather_code", 0),
        "today_text": WMO.get(_at("weather_code", 0), ""),
        "rain": _at("precipitation_probability_max", 0),
        "tomorrow_text": WMO.get(_at("weather_code", 1), ""),
        "tomorrow_max": _at("temperature_2m_max", 1),
        "tomorrow_min": _at("temperature_2m_min", 1),
        "day_after_text": WMO.get(_at("weather_code", 2), ""),
        "day_after_max": _at("temperature_2m_max", 2),
        "day_after_min": _at("temperature_2m_min", 2),
    }
    _wx_cache[cache_key] = (time.time(), out)
    return out


def describe(w: dict) -> str:
    """一句话摘要（给提示词注入用）。"""
    if not w:
        return ""
    bits = [w["city"] + "现在 " + w["text"]]
    if w.get("temp") is not None:
        bits.append(str(round(w["temp"])) + "°C")
    if w.get("today_min") is not None and w.get("today_max") is not None:
        bits.append("今天 " + str(round(w["today_min"])) + "~" + str(round(w["today_max"])) + "°C")
    if w.get("today_text") and w.get("today_text") != w.get("text"):
        bits.append("白天" + w["today_text"])
    if w.get("rain"):
        bits.append("降水概率 " + str(w["rain"]) + "%")
    if w.get("tomorrow_text"):
        bits.append("明天 " + w["tomorrow_text"])
    return "，".join(bits)


async def one_line(city: str = "") -> str:
    """给提示词用：缓存内的一句话；失败返回空串。"""
    try:
        if not city and default_places():
            lines = []
            for place in default_places():
                w = await fetch("", location=place)
                if w:
                    lines.append(describe(w))
            return ("【天气】" + "；".join(lines)) if lines else ""
        w = await fetch(city)
        return ("【天气】" + describe(w)) if w else ""
    except Exception:
        return ""


def clear_cache() -> None:
    _geo_cache.clear()
    _geo_failed.clear()
    _wx_cache.clear()


def reload() -> None:
    """恢复备份或改配置后清掉天气和城市缓存。"""
    global _saved_cache, _defaults_cache
    clear_cache()
    _saved_cache = None
    _defaults_cache = None
