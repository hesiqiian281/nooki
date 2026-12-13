"""小镇互动与社交互动服务层：
商店/背包送礼、聊天实景编排、跨屏传讯角、专注花房、南湖漂流瓶、像素拍立得与同游邀请。
"""
from __future__ import annotations

import base64
from pathlib import Path
import re
import time
from typing import Any, Callable

GREENHOUSE_SPECIES: tuple[dict[str, str], ...] = (
    {"species": "bluebell", "name": "晨露蓝铃花", "color": "#60a5fa", "weather": "rain"},
    {"species": "snowdrop", "name": "冰晶雪滴花", "color": "#e0f2fe", "weather": "snow"},
    {"species": "sunflower", "name": "晴空向日葵", "color": "#facc15", "weather": "clear"},
    {"species": "camellia", "name": "暖阳山茶花", "color": "#fb7185", "weather": "cloudy"},
    {"species": "lavender", "name": "星夜薰衣草", "color": "#a78bfa", "weather": "night"},
    {"species": "mint_leaf", "name": "薄荷小灯笼", "color": "#34d399", "weather": "any"},
)

DRIFT_BOTTLE_MESSAGES: tuple[dict[str, str], ...] = (
    {"author": "南湖灯塔守夜人", "text": "潮水涨起来的时候，把还没想明白的事折进纸船里，等天亮风会把答案吹回岸边。", "kind": "traveler"},
    {"author": "路过的小镇画师", "text": "今天在咖啡馆窗边画下了蓝顶小屋的烟囱，如果你也经过那条巷子，记得抬头看一眼晚霞。", "kind": "traveler"},
    {"author": "悄悄塞进来的纸条", "text": "不管今晚是不是又在死磕配置，记得手边留一杯热茶，肩膀松一松，明天还有晴天等着你。", "kind": "companion"},
    {"author": "深海邮差小鲸", "text": "收到一封来自晴空岛的明信片：风速 3 节，浪花很温柔，今天也很适合发十分钟呆。", "kind": "traveler"},
    {"author": "温室植物学家", "text": "听说只要专心陪一株小花苗二十分钟，它就会悄悄记住你的心跳节奏，在阳光房里开花。", "kind": "companion"},
    {"author": "旧书店老板", "text": "翻旧书时掉出来一枚干花书签，放进漂流瓶送给有缘人——愿你手头的事情顺顺利利收尾！", "kind": "traveler"},
)

SHOP_CATALOG: tuple[dict[str, Any], ...] = (
    {"id": "sea_salt_soda", "title": "海盐气泡水", "price": 15, "icon": "soda", "desc": "冰冰凉凉的蓝海盐味汽水，适合写代码间隙提神。"},
    {"id": "strawberry_cake", "title": "街角草莓小蛋糕", "price": 18, "icon": "cake", "desc": "街角咖啡馆刚出炉的奶油草莓切件。"},
    {"id": "succulent_pot", "title": "窗台多肉盆栽", "price": 20, "icon": "plant", "desc": "胖乎乎的小多肉，摆在窗边或置物架都超治愈。"},
    {"id": "latte_beans", "title": "手冲浅烘咖啡豆", "price": 25, "icon": "coffee", "desc": "带着柑橘花香的浅烘豆，放桌上香气满满。"},
    {"id": "scented_candle", "title": "海风香薰蜡烛", "price": 30, "icon": "candle", "desc": "点燃后房间里都是温柔的海盐木质香。"},
    {"id": "plush_whale", "title": "毛绒小鲸鱼", "price": 35, "icon": "whale", "desc": "软乎乎的蓝白迷你鲸鱼玩偶，她一眼就会喜欢。"},
    {"id": "vinyl_record", "title": "深海黑胶唱片", "price": 40, "icon": "vinyl", "desc": "收录雨声与爵士钢琴的复古黑胶。"},
    {"id": "star_globe", "title": "复古地球仪摆件", "price": 45, "icon": "globe", "desc": "书房气氛担当，转一转就能挑下一次云旅行去哪儿。"},
)

_DRINK_SNACK_RULES: tuple[tuple[tuple[str, ...], str, str, bool], ...] = (
    (("大麦茶", "麦茶"), "tea", "热大麦茶", True),
    (("抹茶", "绿茶", "红茶", "花茶", "热茶", "泡茶", "泡了茶", "乌龙茶"), "tea", "暖心热茶", True),
    (("拿铁", "美式", "咖啡", "手冲"), "coffee", "热手冲咖啡", True),
    (("奶茶", "可可", "热牛奶", "牛奶"), "milk_tea", "暖心热奶茶", True),
    (("气泡水", "汽水", "可乐", "冰水", "温水", "白开水"), "soda", "清凉饮品", False),
    (("草莓蛋糕", "蛋糕", "饼干", "点心", "布丁", "小零食", "泡面", "宵夜"), "cake", "手边小点心", True),
)

_DELIVERY_CUES: tuple[str, ...] = (
    "放你手边", "放手边", "放桌边", "放电脑", "放你桌", "放这儿", "放在你",
    "端给你", "给你端", "顺手分你", "递给你", "给你泡", "刚泡了", "给你倒",
    "倒了杯", "别碰翻", "趁热喝", "趁热吃", "帮你放",
)

_SPATIAL_CUES: tuple[tuple[tuple[str, ...], str, str, str, str], ...] = (
    (("窗边", "看窗外", "望了望外", "看看外面", "窗户边"), "home", "home:window", "🪟 望望窗外", "idle"),
    (("沙发", "烤火", "壁炉", "暖炉", "窝着", "歇会儿", "喘口气"), "home", "home:sofa", "🛋️ 沙发歇会儿", "resting"),
    (("被窝", "去睡", "躺床", "钻进被", "困死了", "盖好被"), "home", "home:bed", "💤 准备休息", "resting"),
    (("传讯角", "留给你的", "你电脑", "工作站", "你手边", "改配置", "看你写代码", "凑过来看"), "home", "home:player_desk", "💌 看看传讯角", "chatting"),
    (("书桌", "记个笔记", "翻翻书", "看会书", "翻书稿"), "home", "home:desk", "📖 书桌阅读", "idle"),
    (("置物架", "书架", "摆上去", "看看礼物"), "home", "home:shelf", "🎁 欣赏藏品", "idle"),
    (("咖啡馆", "买杯咖啡", "街角喝"), "town", "town:cafe", "☕ 逛咖啡馆", "idle"),
    (("邮局", "寄信", "明信片"), "town", "town:post_office", "📮 逛时空邮局", "idle"),
    (("唱片", "黑胶", "听歌"), "town", "town:vinyl_kiosk", "💿 听黑胶音乐", "idle"),
    (("灯塔", "看星", "观星", "半岛"), "west_peninsula", "west:stargaze_deck", "🔭 半岛观星", "idle"),
    (("钓鱼", "钓鱼栈桥", "甩竿"), "west_peninsula", "plot:fishing_pier", "🎣 半岛钓鱼", "idle"),
    (("草莓", "菜园", "浇水", "种菜"), "sandbox", "plot:farm_east", "🍓 照料菜园", "idle"),
    (("小羊", "牧场", "喂草"), "sandbox", "plot:ranch_south", "🐑 逛云朵牧场", "idle"),
    (("矿洞", "挖矿", "水晶"), "sandbox", "plot:mine_cave", "⛏️ 探索矿洞", "idle"),
    (("漂流瓶", "沙滩", "湖边走走"), "town", "town:bottle_cove", "🍾 沙滩看漂流瓶", "idle"),
)


def add_shelf_item(
    service: Any,
    actor_id: str,
    title: str,
    *,
    note: str = "",
    icon: str = "",
    tags: list[str] | None = None,
    source: str = "manual",
    artifact_ref: str = "",
    ts: float | None = None,
) -> dict[str, Any]:
    return service.append_event(
        actor_id,
        "shelf_item_added",
        {
            "title": str(title or "")[:60],
            "note": str(note or "")[:140],
            "icon": str(icon or "")[:24],
            "tags": list(tags or []),
            "source": str(source or "manual")[:32],
        },
        artifact_ref=artifact_ref,
        ts=ts,
        broadcast=True,
    )


def get_shop_catalog() -> list[dict[str, Any]]:
    return [dict(item) for item in SHOP_CATALOG]


def buy_shop_item(
    service: Any,
    norm_actor: Callable[[Any], str],
    actor_id: str,
    item_id: str,
    *,
    custom_title: str = "",
    ts: float | None = None,
) -> dict[str, Any]:
    aid = norm_actor(actor_id)
    now = time.time() if ts is None else float(ts)
    catalog_item = next((it for it in SHOP_CATALOG if it["id"] == item_id), None)
    if catalog_item is None:
        return {"ok": False, "error": f"商店里没有找到商品：{item_id}"}
    st = service.get_state(aid, now_ts=now)
    coins = int(st.get("coins") if st.get("coins") is not None else 120)
    price = int(catalog_item["price"])
    if coins < price:
        return {"ok": False, "error": f"贝壳币不够啦（需要 {price}，当前 {coins}），和她多聊两句就能攒够~"}
    title = " ".join(str(custom_title or "").split())[:40] or catalog_item["title"]
    inv_id = f"inv_{int(now * 1000)}_{item_id[:12]}"
    res = service.append_event(
        aid,
        "shop_bought",
        {
            "inv_id": inv_id,
            "item_id": item_id,
            "title": title,
            "icon": catalog_item["icon"],
            "price": price,
        },
        ts=now,
        broadcast=True,
    )
    return {"ok": True, "inv_id": inv_id, "state": res["state"]}


def gift_inventory_item(
    service: Any,
    norm_actor: Callable[[Any], str],
    actor_id: str,
    inv_id: str,
    *,
    note: str = "",
    ts: float | None = None,
) -> dict[str, Any]:
    aid = norm_actor(actor_id)
    now = time.time() if ts is None else float(ts)
    st = service.get_state(aid, now_ts=now)
    inv = st.get("inventory") if isinstance(st.get("inventory"), list) else []
    target = next((row for row in inv if row.get("inv_id") == inv_id), None)
    if target is None:
        return {"ok": False, "error": "背包里找不到这件物品了。"}
    res = service.append_event(
        aid,
        "gift_placed",
        {
            "inv_id": inv_id,
            "item_id": target.get("item_id") or "",
            "title": target.get("title") or "小物件",
            "icon": target.get("icon") or "whale",
            "note": str(note or "")[:140],
        },
        ts=now,
        broadcast=True,
    )
    return {"ok": True, "state": res["state"]}


def on_chat_reply_choreography(
    service: Any,
    norm_actor: Callable[[Any], str],
    actor_id: str,
    user_text: str,
    reply_text: str,
    *,
    ts: float | None = None,
) -> dict[str, Any] | None:
    """将对话中她提到的真实动作（如泡热大麦茶放你电脑手边、去窗边/沙发等）同步映射到像素小屋实景。"""
    aid = norm_actor(actor_id)
    now = time.time() if ts is None else float(ts)
    reply = " ".join(str(reply_text or "").split())
    user = " ".join(str(user_text or "").split())
    if not reply:
        return None
    st = service.get_state(aid, now_ts=now)
    if (st.get("work") or {}).get("active"):
        return None

    combined = f"{reply} {user}"
    if any(cue in reply for cue in _DELIVERY_CUES):
        matched_drink = None
        for kws, kind, label, steam in _DRINK_SNACK_RULES:
            if any(k in combined for k in kws):
                matched_drink = (kind, label, steam)
                break
        if matched_drink is None and any(k in user for k in ("放电脑", "放手边", "放桌", "那杯", "茶", "咖啡", "水")):
            matched_drink = ("tea", "暖心热茶", True)
        if matched_drink is not None:
            kind, label, steam = matched_drink
            short_bubble = f"在小屋传讯角给你摆了杯{label}~"
            return service.append_event(
                aid,
                "chat_choreography",
                {
                    "scene": "home",
                    "location": "home:player_desk",
                    "activity_state": "chatting",
                    "choreography": {
                        "pose": "deliver_drink",
                        "emote": f"🍵 摆好{label}",
                        "target": "home:player_desk",
                        "until_ts": now + 65.0,
                    },
                    "desk_prop": {
                        "kind": kind,
                        "label": label,
                        "steam": steam,
                        "note": reply[:72],
                    },
                    "bubble": short_bubble,
                    "summary": f"泡了杯{label}，轻轻摆在小屋跨屏传讯角给你打气。",
                },
                ts=now,
                broadcast=True,
            )

    for kws, scene, loc, emote, act_state in _SPATIAL_CUES:
        if any(k in reply for k in kws):
            clip = reply[:22] + ("…" if len(reply) > 22 else "")
            return service.append_event(
                aid,
                "chat_choreography",
                {
                    "scene": scene,
                    "location": loc,
                    "activity_state": act_state,
                    "choreography": {
                        "pose": "chat_move",
                        "emote": emote,
                        "target": loc,
                        "until_ts": now + 50.0,
                    },
                    "bubble": clip,
                    "summary": f"边聊着边走到了{emote.split(' ', 1)[-1]}。",
                },
                ts=now,
                broadcast=True,
            )
    return None


def consume_player_desk_item(
    service: Any,
    norm_actor: Callable[[Any], str],
    actor_id: str,
    prop_id: str,
    *,
    ts: float | None = None,
) -> dict[str, Any]:
    aid = norm_actor(actor_id)
    now = time.time() if ts is None else float(ts)
    st = service.get_state(aid, now_ts=now)
    items = st.get("player_desk_items") if isinstance(st.get("player_desk_items"), list) else []
    target = next((it for it in items if it.get("prop_id") == prop_id), None)
    if target is None:
        return {"ok": False, "error": "传讯角桌面上已经没有这件饮品啦。"}
    res = service.append_event(
        aid,
        "desk_prop_consumed",
        {"prop_id": prop_id, "label": target.get("label") or "热饮"},
        ts=now,
        broadcast=True,
    )
    return {"ok": True, "label": target.get("label") or "热饮", "state": res["state"]}


def start_focus_session(
    service: Any,
    norm_actor: Callable[[Any], str],
    actor_id: str,
    *,
    title: str = "专注时光",
    duration_min: int = 25,
    ts: float | None = None,
) -> dict[str, Any]:
    aid = norm_actor(actor_id)
    now = time.time() if ts is None else float(ts)
    dur = max(1, min(180, int(duration_min or 25)))
    st = service.get_state(aid, now_ts=now)
    weather = st.get("weather") or {}
    cond = str(weather.get("condition") or "clear")
    picked = next((sp for sp in GREENHOUSE_SPECIES if sp["weather"] == cond), None)
    if picked is None:
        idx = (len(st.get("greenhouse_flowers") or []) + dur) % len(GREENHOUSE_SPECIES)
        picked = GREENHOUSE_SPECIES[idx]
    clean_title = " ".join(str(title or "专注时光").split())[:48] or "专注时光"
    session_id = f"foc_{int(now * 1000)}"
    res = service.append_event(
        aid,
        "focus_started",
        {
            "session_id": session_id,
            "title": clean_title,
            "duration_min": dur,
            "ends_ts": now + dur * 60.0,
            "species": picked["species"],
            "plant_name": picked["name"],
            "color": picked["color"],
        },
        ts=now,
        broadcast=True,
    )
    return {"ok": True, "session_id": session_id, "state": res["state"]}


def complete_focus_session(
    service: Any,
    norm_actor: Callable[[Any], str],
    actor_id: str,
    *,
    ts: float | None = None,
) -> dict[str, Any]:
    aid = norm_actor(actor_id)
    now = time.time() if ts is None else float(ts)
    st = service.get_state(aid, now_ts=now)
    fs = st.get("focus_session") or {}
    if not fs.get("active"):
        return {"ok": False, "error": "当前没有进行中的专注花房会话。"}
    res = service.append_event(
        aid,
        "focus_completed",
        {
            "species": fs.get("species") or "bluebell",
            "plant_name": fs.get("plant_name") or "晨露蓝铃花",
            "color": fs.get("color") or "#60a5fa",
            "title": fs.get("title") or "专注时光",
            "weather_label": (st.get("weather") or {}).get("label") or "",
        },
        ts=now,
        broadcast=True,
    )
    return {"ok": True, "state": res["state"]}


def cancel_focus_session(
    service: Any,
    norm_actor: Callable[[Any], str],
    actor_id: str,
    *,
    ts: float | None = None,
) -> dict[str, Any]:
    aid = norm_actor(actor_id)
    now = time.time() if ts is None else float(ts)
    res = service.append_event(aid, "focus_cancelled", {}, ts=now, broadcast=True)
    return {"ok": True, "state": res["state"]}


def throw_drift_bottle(
    service: Any,
    norm_actor: Callable[[Any], str],
    actor_id: str,
    text: str,
    *,
    delay_hours: float = 0.0,
    performed_by: str = "player",
    ts: float | None = None,
) -> dict[str, Any]:
    aid = norm_actor(actor_id)
    now = time.time() if ts is None else float(ts)
    clean = " ".join(str(text or "").split())[:200]
    if not clean:
        return {"ok": False, "error": "请先写一句想放进漂流瓶的话~"}
    delay_sec = max(0.0, min(168.0, float(delay_hours or 0.0))) * 3600.0
    bottle_id = f"bt_{int(now * 1000)}"
    res = service.append_event(
        aid,
        "bottle_thrown",
        {
            "bottle_id": bottle_id,
            "text": clean,
            "return_at": now + delay_sec,
            "performed_by": "companion" if performed_by == "companion" else "player",
        },
        ts=now,
        broadcast=True,
    )
    return {"ok": True, "bottle_id": bottle_id, "state": res["state"]}


def pick_drift_bottle(
    service: Any,
    norm_actor: Callable[[Any], str],
    actor_id: str,
    *,
    performed_by: str = "player",
    ts: float | None = None,
) -> dict[str, Any]:
    aid = norm_actor(actor_id)
    now = time.time() if ts is None else float(ts)
    st = service.get_state(aid, now_ts=now)
    db = st.get("drift_bottles") or {}
    thrown = db.get("thrown") if isinstance(db.get("thrown"), list) else []
    collected = db.get("collected") if isinstance(db.get("collected"), list) else []

    matured = next(
        (b for b in thrown if not b.get("returned") and float(b.get("return_at") or 0.0) <= now),
        None,
    )
    if matured is not None:
        payload = {
            "source_bottle_id": matured["bottle_id"],
            "author": "过去的你（漂回的时空瓶）",
            "text": matured["text"],
            "kind": "time_capsule",
            "weather_label": (st.get("weather") or {}).get("label") or "",
            "performed_by": "companion" if performed_by == "companion" else "player",
        }
    else:
        idx = len(collected) % len(DRIFT_BOTTLE_MESSAGES)
        tpl = DRIFT_BOTTLE_MESSAGES[idx]
        payload = {
            "author": tpl["author"],
            "text": tpl["text"],
            "kind": tpl["kind"],
            "weather_label": (st.get("weather") or {}).get("label") or "",
            "performed_by": "companion" if performed_by == "companion" else "player",
        }
    res = service.append_event(aid, "bottle_opened", payload, ts=now, broadcast=True)
    return {"ok": True, "bottle": payload, "state": res["state"]}


def save_polaroid_snapshot(
    service: Any,
    norm_actor: Callable[[Any], str],
    norm_scene: Callable[[Any, str], str],
    polaroids_dir: Path,
    actor_id: str,
    png_data_url: str,
    *,
    caption: str = "",
    scene: str = "home",
    location: str = "",
    performed_by: str = "player",
    ts: float | None = None,
) -> dict[str, Any]:
    aid = norm_actor(actor_id)
    now = time.time() if ts is None else float(ts)
    raw_url = str(png_data_url or "").strip()
    prefix = "data:image/png;base64,"
    if not raw_url.startswith(prefix):
        return {"ok": False, "error": "拍立得图片格式必须是 PNG。"}
    try:
        raw_bytes = base64.b64decode(raw_url[len(prefix):], validate=True)
    except Exception:
        return {"ok": False, "error": "拍立得图片数据损坏。"}
    if len(raw_bytes) < 64 or len(raw_bytes) > 2 * 1024 * 1024 or not raw_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        return {"ok": False, "error": "无效的 PNG 拍立得图像或体积超限（上限 2MB）。"}

    st = service.get_state(aid, now_ts=now)
    photo_id = f"pol_{int(now * 1000)}"
    polaroids_dir.mkdir(parents=True, exist_ok=True)
    (polaroids_dir / f"{photo_id}.png").write_bytes(raw_bytes)

    weather = st.get("weather") or {}
    clean_caption = " ".join(str(caption or "").split())[:64] or "栖隅 · 像素瞬间"
    res = service.append_event(
        aid,
        "polaroid_snapped",
        {
            "photo_id": photo_id,
            "caption": clean_caption,
            "scene": norm_scene(scene, "home"),
            "location": str(location or st.get("location") or "home:sofa")[:48],
            "city": str(weather.get("city") or "")[:48],
            "weather_label": str(weather.get("label") or "")[:24],
            "performed_by": "companion" if performed_by == "companion" else "player",
        },
        ts=now,
        broadcast=True,
    )
    return {"ok": True, "photo_id": photo_id, "state": res["state"]}


def read_polaroid_data_url(polaroids_dir: Path, photo_id: str) -> str | None:
    pid = str(photo_id or "").strip()
    if not re.fullmatch(r"pol_[a-zA-Z0-9_]{4,40}", pid):
        return None
    target = polaroids_dir / f"{pid}.png"
    if not target.is_file():
        return None
    b64 = base64.b64encode(target.read_bytes()).decode("ascii")
    return f"data:image/png;base64,{b64}"


def invite_companion_to(
    service: Any,
    norm_actor: Callable[[Any], str],
    norm_scene: Callable[[Any, str], str],
    actor_id: str,
    scene: str,
    location: str,
    *,
    label: str = "",
    ts: float | None = None,
) -> dict[str, Any]:
    aid = norm_actor(actor_id)
    now = time.time() if ts is None else float(ts)
    st = service.get_state(aid, now_ts=now)
    if (st.get("work") or {}).get("active"):
        return {"ok": False, "error": "TA 正在忙工作任务，稍等忙完再来陪你逛哦~"}
    clean_scene = norm_scene(scene, "town")
    res = service.append_event(
        aid,
        "companion_invited",
        {
            "scene": clean_scene,
            "location": str(location or "town:cafe")[:48],
            "label": str(label or "")[:24],
        },
        ts=now,
        broadcast=True,
    )
    return {"ok": True, "state": res["state"]}
