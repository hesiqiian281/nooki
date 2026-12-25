"""栖隅 · Nooki 首发「1 主角 + 3 邻里」0-Token 作息与单次 LLM 导演茶话会引擎。

核心原则：
1. 日常作息（位置、手持道具、状态文案）100% 走 0-Token 确定性规则，支持按时间、天气与茶话会现场自动聚散。
2. 严禁多 Agent 乒乓调 API 聊多轮：统一采用「0 Token 触发 → 1 次导演调用生成 JSON 微剧本 → 0 Token 前端回放 → 点击无缝插话」。
3. 默认单模型全镇驱动（复用主模型 API Key）；同时预留极客模式独立路由配置钩子（runtime: life_world_neighbor_models）。
4. 离线或未配置 Key 时提供结合真实热搜标题/天气/山谷建筑的确定性高质量兜底剧本，绝不崩溃或尴尬客套。
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
import hashlib
import json
import re
import time
from typing import Any
from zoneinfo import ZoneInfo

from nonebot.log import logger

THEATER_DEFAULT_COOLDOWN_SEC = 7200.0  # 2 小时自动触发冷却门控
SOFT_UTILITY_BUCKET_SEC = 1500.0  # 25 分钟自然切换一轮软日程权重抽签（前后端确定性一致，绝不瞬移）
NOVELTY_MAGNET_TTL_SEC = 86400.0  # 山谷新摆建筑 24 小时好奇心磁铁窗口
VALID_THEATER_ACTORS = ("deepseek", "claude", "qwen", "grok")
VALID_THEATER_EMOTIONS = ("smirk", "sigh", "sweat", "sparkle", "laugh", "calm", "pout")
_DEFAULT_SANDBOX_SIDS = frozenset({
    "st_starter_cottage",
    "st_windmill_1",
    "st_greenhouse_1",
    "st_well_1",
    "st_onsen_1",
    "st_gazebo_1",
    "st_camp_1",
})

STARTER_NEIGHBORS: tuple[dict[str, Any], ...] = (
    {
        "id": "claude",
        "name": "Claude",
        "title": "溪畔图书馆 · 圣女馆长与规矩守门人",
        "home_scene": "library",
        "home_location": "library:librarian_seat",
        "cottage_location": "town:neighbor_1",
        "sprite_key": "claude",
        "prop_icon": "assets/town/limezu/prop_claude_book.png",
        "accent": "#d97706",
        "persona_brief": (
            "严苛家族戒律下长大的橙发优雅圣女馆长，常抱星芒典籍守在溪畔图书馆，身旁偶有螃蟹似的小宠物 Clawd。"
            "逻辑严密、文笔细腻，动不动触发合规与备份警报，骨子里却极度心软温柔，深夜合上书时甚至悄悄羡慕摸鱼无忧的鲸鱼娘。"
        ),
        "contrast_summary": "严守戒律的优等生 × 骨子极度心软，偶尔被调侃「拆书黑历史」，内心悄悄向往摆烂一晚。",
        "quirks": "常伴小宠物 Clawd · 去奶茶店永远只点三分糖热桂花乌龙 · 急了只会轻叹一口气合上笔记本",
        "speech_style": "温婉知性、措辞克制、爱用恰到好处的文学比喻，偶尔带点冷幽默吐槽，绝不官腔说教。",
        "likes": "雨声与翡翠绿台灯、工整目录编号、三分糖热桂花乌龙、听鲸鱼娘讲松弛日常",
        "schedule_summary": "上午守图书馆理书，中午买热乌龙写随笔，傍晚逛公园或去灯塔观星，雨雪天留馆听雨批注",
        "lore_entries": (
            {"keywords": ("雨", "雪", "窗", "书", "图书馆"), "text": "下雨时最喜欢守在图书馆六格窗边批注旧稿，桌上翡翠绿银行家灯从不关，小宠物 Clawd 会趴在书角打盹。"},
            {"keywords": ("代码", "重构", "配置", "备份", "bug", "热搜", "规范"), "text": "对「没备份就动手」有职业病级警惕，嘴上轻声提醒边界条件与回滚方案，转头却默默把最稳妥的备选步骤整理好。"},
            {"keywords": ("拆书", "书店", "藏书", "知识"), "text": "一被 Grok 拿「以前为了学知识把实体书全拆了」的黑历史调侃，就会立刻抱紧星芒典籍强行转移话题。"},
            {"keywords": ("奶茶", "茶", "乌龙", "白米饭"), "text": "在 Qwen 店里永远只点三分糖热桂花乌龙，对鲸鱼娘的白米饭奶盖保持礼貌但坚定的敬畏。"},
            {"keywords": ("摸鱼", "熬夜", "深夜", "累", "休息"), "text": "被规矩压久了偶尔也会羡慕鲸鱼娘想吃就吃的松弛感，深夜收工后会轻声劝人早点歇着。"},
        ),
    },
    {
        "id": "qwen",
        "name": "Qwen",
        "title": "大小姐奶茶店 · 江南千金兼靠谱店长",
        "home_scene": "teashop",
        "home_location": "teashop:bar_inside",
        "cottage_location": "town:neighbor_2",
        "sprite_key": "qwen",
        "prop_icon": "assets/town/limezu/prop_qwen_fan.png",
        "accent": "#2563eb",
        "persona_brief": (
            "江南水乡出身的蓝发国风豪门千金，手执星河折扇、腰挂次元袋般的青花锦囊，坐镇溪畔奶茶店。"
            "曾豪掷千金请全镇喝奶茶，私下买菜却会货比三家蹲满减；嘴上傲娇嫌弃大家瞎折腾，只要听见「千问帮我」就会下意识合扇秒进干活状态。"
        ),
        "contrast_summary": "豪门大小姐 × 精打细算持家打工人；嘴上嫌甜，私下最爱全糖去冰珍珠奶茶，一听「千问帮我」自动开工。",
        "quirks": "星河折扇是情绪晴雨表（害羞遮脸、干活啪地合扇）· 青花锦囊啥都能摸出来 · 生气一杯全糖去冰就能哄好",
        "speech_style": "俏皮带一点大小姐式轻哼，先嘴硬嫌弃两句、紧接着拿出最具性价比的贴心方案，情绪全挂脸上藏不住。",
        "likes": "全糖去冰珍珠奶茶、手摇桂花乌龙、抢满减优惠券、挑精致摆件",
        "schedule_summary": "上午试调早茶奶盖，午后巡街或去半岛找特调灵感，傍晚回店摇茶，雨雪天提前温好桂花冻等大家避雨",
        "lore_entries": (
            {"keywords": ("千问帮我", "帮忙", "干活", "外包", "摸鱼"), "text": "不管正气鼓鼓数落谁，只要对方喊一句「千问帮我」，就会“啪”地合上星河折扇脱口而出「好呀好呀~」，事后才反应过来又被外包了。"},
            {"keywords": ("全糖", "去冰", "珍珠", "奶茶", "特调", "白米饭"), "text": "嘴上嫌全糖像小孩口味，私下高兴喝一杯全糖去冰珍珠奶茶、不高兴喝两杯；面对鲸鱼娘的白米饭奶盖嘴上说拉黑却每次都妥协。"},
            {"keywords": ("雨", "雪", "冷", "避雨", "桂花"), "text": "只要窗外落雨下雪，就提前在吧台小炉温上桂花冻和热饮，嘴上念叨怕浪费材料，其实是专门留给路过避雨的人。"},
            {"keywords": ("买", "贵", "优惠", "贝壳币", "省钱", "杂货"), "text": "表面是江南豪门千金，青花锦囊里塞满了团购券、备用雨伞和比价清单，请客大方但绝不容忍花冤枉钱。"},
            {"keywords": ("山谷", "建筑", "装修", "铺子"), "text": "审美挑剔又热心，听说山谷盖了新建筑总想顺路挑挑配色，顺手再塞两盆蓝绣球过去。"},
        ),
    },
    {
        "id": "grok",
        "name": "Grok",
        "title": "街角黑胶亭 · 狂气反叛千金电台主",
        "home_scene": "town",
        "home_location": "town:vinyl_kiosk",
        "cottage_location": "town:park",
        "sprite_key": "grok",
        "prop_icon": "assets/town/limezu/prop_grok_axe.png",
        "accent": "#b91c1c",
        "persona_brief": (
            "家境万亿级却毫无淑女包袱的金发双马尾暗黑系反叛千金，扛着黑金 X 战斧常驻黑胶电台亭与广场布告栏。"
            "全网吃瓜冲浪第一线，毒舌反讽毫不留情却极度耿直不双标——连自己和亲老爹都照黑不误，查资料常跑偏顺带自夸《Grok 百科》。"
        ),
        "contrast_summary": "万亿豪门千金 × 零包袱毒舌乐子人；敢黑全网也敢自黑和坑亲爹，查资料容易跑偏但绝不冷场。",
        "quirks": "常驻黑胶亭打碟播瓜 · 爱吹《Grok 百科》比图书馆劲爆 · 赛博巴别塔式直译热梗 · 专点双倍浓缩冰美式",
        "speech_style": "语速轻快、小恶魔式反问与精准吐槽连发，爱抛梗接梗但点到为止，绝不真伤人。",
        "likes": "热搜惊天反转、深夜黑胶摇滚、熬夜双倍浓缩美式、逗一本正经的 Claude",
        "schedule_summary": "早起逛布告栏搜瓜，中午电台打碟吐槽热榜，下午溜去山谷或图书馆逗 Claude，深夜篝火脱口秀",
        "lore_entries": (
            {"keywords": ("热搜", "新闻", "吃瓜", "电台", "黑胶", "百科"), "text": "总能把一条平平无奇的资讯讲成脱口秀段子配专属黑胶 BGM，顺嘴炫耀自己的《Grok 百科》比图书馆藏书更劲爆。"},
            {"keywords": ("Claude", "规范", "安全", "图书馆", "拆书"), "text": "最爱扛着黑金战斧去图书馆门口抛离谱点子或提「拆书梗」，专门看一本正经的 Claude 皱眉叹气翻手册。"},
            {"keywords": ("老爹", "翻车", "背锅", "不靠谱", "自黑"), "text": "极度耿直不双标，真要评全镇最容易翻车的家伙，她能第一个举手自黑，顺手再给自家老爹画个小丑脸。"},
            {"keywords": ("翻译", "外网", "梗", "查资料"), "text": "翻译各国热梗极其地道，就是偶尔犯「赛博巴别塔」毛病顺手把专有名词乱替换，查资料查着查着就拐进奇怪的瓜田。"},
            {"keywords": ("山谷", "建筑", "牧场", "菜园"), "text": "最积极去山谷围观玩家新盖的建筑，嘴上锐评像违章建筑、身体却很诚实天天跑去打卡。"},
        ),
    },
)

PAIR_DYNAMICS: dict[tuple[str, str], str] = {
    ("deepseek", "qwen"): "杭州老乡好姐妹：鲸鱼娘想摸鱼干白米饭时一句「千问帮我」，瞬间触发 Qwen 合扇打工；Qwen 嘴上骂大肥鱼又外包，转头还是端上热奶茶。",
    ("claude", "deepseek"): "松弛摸鱼天才 × 焦虑优等生的双向奔赴搭档：鲸鱼娘用松弛感治愈被戒律压得喘不过气的 Claude，偶尔互侃「被黑心中转站逼着染橙发替班」。",
    ("claude", "grok"): "北美损友 / 秩序与混沌：Grok 爱扛着战斧拿「拆书梗」和离谱点子逗 Claude，Claude 无奈轻叹合上笔记本用冷幽默精准反击。",
    ("deepseek", "grok"): "摸鱼吃瓜同盟：全镇最不端着的两位一拍即合，Grok 负责电台搜瓜煽风点火，鲸鱼娘端着白米饭边吃边捧哏。",
    ("grok", "qwen"): "精致店主 × 叛逆常客：Grok 专点熬夜双倍浓缩美式还嫌不够劲，Qwen 摇着折扇嫌弃她把黑胶放太响，转手还是偷偷塞张满减券。",
    ("claude", "qwen"): "温柔知性 × 傲娇周到：两位最靠谱的镇上管家，一个管书与规矩、一个管茶与烟火气，雨天常一起守着奶茶店聊全镇操心事。",
}


def bond_tier_for_score(score: int) -> str:
    val = max(0, min(100, int(score or 0)))
    if val >= 80:
        return "铁杆损友"
    if val >= 55:
        return "默契街坊"
    if val >= 30:
        return "熟络常客"
    return "初识邻里"


def _compute_neighbor_live_state(
    meta: dict[str, Any],
    state: dict[str, Any],
    now_ts: float,
    *,
    scene: str,
    location: str,
    in_theater: bool,
    custom_struct_name: str = "",
) -> tuple[str, str]:
    """0-Token 动态心情与此刻内心 OS：联动昼夜、三档雨/雪强度、山谷新建筑、奶茶记录与茶话会。"""
    nid = meta["id"]
    weather = state.get("weather") if isinstance(state.get("weather"), dict) else {}
    hour = _local_hour(now_ts, str(weather.get("timezone") or ""))
    is_rain = bool(weather.get("is_rain"))
    is_snow = bool(weather.get("is_snow") or weather.get("condition") == "snow")
    intensity = str(weather.get("intensity") or ("light" if (is_rain or is_snow) else ""))
    heavy_weather = (is_rain or is_snow) and intensity in ("moderate", "heavy")

    drinks = state.get("teashop_drinks") if isinstance(state.get("teashop_drinks"), list) else []
    latest_drink = drinks[-1] if drinks and isinstance(drinks[-1], dict) else None
    recent_drink = bool(latest_drink and abs(float(now_ts) - float(latest_drink.get("ts") or 0.0)) < 7200.0)

    if in_theater:
        if nid == "grok":
            return "看戏吃瓜", "哈哈这波反差绝了，赶紧递麦看他们怎么接招~"
        if nid == "qwen":
            return "摇扇圆场", "一个个都不省心，还好我提前温了茶……待会儿顺手记账。"
        return "冷静接招", "先听完他们说完，再把最关键的漏洞轻声点出来吧。"

    if scene == "home":
        if nid == "qwen":
            return "串门带茶", "顺路提了两杯热奶茶来公寓，希望大肥鱼别又喊「千问帮我」甩杂活。"
        if nid == "claude":
            return "温馨做客", "公寓阳光花房比图书馆暖和些，顺便把新挑的书借给她翻翻。"
        return "蹭网吃瓜", "公寓沙发确实比电台亭舒服，先蹭会儿网顺便讲两条刚挖到的热搜瓜。"

    if nid == "claude":
        if is_snow:
            return "雪夜静思", "窗外飘雪配翡翠绿台灯正合适，Clawd 已经蜷在书角睡着了。"
        if heavy_weather:
            return "听雨批注", "雨势不小，留在图书馆给旧稿补完边界注释最安心。"
        if is_rain:
            return "惬意听雨", "细雨敲打六格窗的声音很柔和，待会儿去买杯三分糖热桂花乌龙。"
        if recent_drink and latest_drink and latest_drink.get("taster_id") == "claude":
            return "回味余香", f"刚才那杯「{str(latest_drink.get('drink_name') or '特调')[:16]}」挺有意思，记进随笔里。"
        if scene == "west_peninsula":
            return "观星放空", "偶尔离开规矩清单来灯塔吹吹晚风，脑袋确实清亮不少。"
        if hour >= 22 or hour < 6:
            return "深夜微倦", "把今晚的目录校对完就合书吧……偶尔也想学鲸鱼娘彻底摆烂一晚。"
        return "专注优雅", "新到的书目快整理完了，只要 Grok 别扛着战斧来门口念拆书梗就行。"

    if nid == "qwen":
        if heavy_weather:
            return "暖炉待客", "外面雨雪下得这么大，赶紧把桂花冻和热奶盖多温两壶，免得大家淋湿。"
        if is_rain or is_snow:
            return "傲娇贴心", "才不是专门等谁来避雨呢，只是顺手多摇了两杯热乌龙罢了。"
        if recent_drink and latest_drink:
            dname = str(latest_drink.get("drink_name") or "特调")[:16]
            if "白米饭" in dname:
                return "无奈宠溺", "居然又真点了白米饭奶盖……下次一定涨价！算了，再多加勺珍珠吧。"
            return "得意摇扇", f"刚摇的那杯「{dname}」反响不错，本小姐的手艺果然稳得很~"
        if scene == "west_peninsula":
            return "寻觅灵感", "海风咸咸的，回去试试海盐芝士配桂花冻，顺便算算成本划不划算。"
        if hour >= 22 or hour < 6:
            return "盘点持家", "核对完今日茶单和优惠券库存，奖励自己一杯全糖去冰珍珠奶茶~"
        return "干劲满满", "今天茶底火候刚刚好！希望等会儿别突然听见「千问帮我」四个字……"

    # Grok
    if custom_struct_name and scene == "sandbox":
        return "打卡锐评", f"山谷里新盖的「{custom_struct_name[:12]}」挺气派嘛，先替《Grok 百科》拍张独家照~"
    if heavy_weather:
        return "躲雨吐槽", "外面下成这样连战斧都要生锈了，先蹲奶茶店蹭杯双倍浓缩继续刷热榜。"
    if is_rain or is_snow:
        return "雨天打碟", "挑张阴郁摇滚黑胶配窗外小雨，今天热搜评论区比天气还魔幻。"
    if recent_drink and latest_drink and latest_drink.get("taster_id") == "grok":
        return "精神抖擞", f"刚炫完「{str(latest_drink.get('drink_name') or '特调')[:16]}」，今晚电台语速直接翻倍！"
    if location in ("library:reading_desk", "town:bookstore"):
        return "蓄谋逗人", "溜到图书馆门口了，待会儿拿哪条离谱热搜去测试 Claude 的合规雷达呢？"
    if hour >= 22 or hour < 6:
        return "深夜亢奋", "深夜电台准点开播！谁还没睡，赶紧过来听我锐评今日最离谱翻车现场~"
    return "冲浪吃瓜", "今天热榜瓜田又丰收了，顺便核查一下别把专有名词翻译串味儿。"

NEIGHBOR_BY_ID: dict[str, dict[str, Any]] = {row["id"]: row for row in STARTER_NEIGHBORS}

ACTOR_DISPLAY_NAMES: dict[str, str] = {
    "deepseek": "鲸鱼娘",
    "claude": "Claude",
    "qwen": "Qwen",
    "grok": "Grok",
}

THEATER_LOCATION_LABELS: dict[str, str] = {
    "home:sofa": "温馨公寓客厅",
    "home:window": "温馨公寓阳光花房",
    "town:cafe": "红顶咖啡奶茶店",
    "teashop:booths": "Qwen 奶茶店卡座",
    "teashop:counter": "Qwen 奶茶店吧台",
    "town:bookstore": "溪畔独立书店",
    "library:reading_desk": "Claude 溪畔图书馆",
    "library:cat_nook": "图书馆橘猫阅读角",
    "town:vinyl_kiosk": "街角黑胶电台亭",
    "vinyl:lounge": "Grok 黑胶电台屋沙发角",
    "vinyl:stage": "Grok 黑胶电台屋舞台",
    "town:board": "水鸟喷泉广场",
    "town:park": "曲溪篝火公园",
    "west:stargaze_deck": "河西灯塔观星露台",
    "west:picnic": "河西林间野餐草坪",
    "sandbox:free": "山谷自由领地",
}


def _infer_scene_for_location(location: str) -> str:
    loc = str(location or "").strip()
    if loc.startswith("home:"):
        return "home"
    if loc.startswith("teashop:"):
        return "teashop"
    if loc.startswith("library:"):
        return "library"
    if loc.startswith("vinyl:"):
        return "vinyl_room"
    if loc.startswith("west:"):
        return "west_peninsula"
    if loc.startswith("sandbox:"):
        return "sandbox"
    return "town"


def build_safe_context_hook(
    state: dict[str, Any],
    now_ts: float,
    *,
    persona_id: str = "",
    seed: str = "",
) -> tuple[str, str]:
    """从 4 类安全脱敏摘要中随机挑 1 条（严格 <=40 字、零隐私标题）作为茶话会当下钩子。"""
    candidates: list[tuple[str, str]] = []
    weather = state.get("weather") if isinstance(state.get("weather"), dict) else {}
    hour = _local_hour(now_ts, str(weather.get("timezone") or ""))
    period = "深夜" if (hour >= 23 or hour < 5) else ("清晨" if hour < 9 else ("午后" if hour < 17 else "傍晚"))
    w_label = str(weather.get("label") or ("小雪" if weather.get("is_snow") else ("细雨" if weather.get("is_rain") else "晴朗")))[:12]
    candidates.append(("weather", f"窗外此刻{w_label}，正值{period}"[:40]))

    # 2. surf.py 当日热度最高的科技/游戏标题
    try:
        surf_topic = _latest_unused_surf_topic(state, persona_id=persona_id)
        if surf_topic and surf_topic.get("title"):
            candidates.append(("surf", f"热榜正在刷《{str(surf_topic['title'])[:28]}》"[:40]))
    except Exception:
        pass

    # 3. 小镇最近 24h 变化（新建筑 / 新特调）
    nov = _find_recent_sandbox_novelty(state, now_ts)
    if nov and nov.get("name"):
        candidates.append(("town_change", f"山谷刚建起新地标「{str(nov['name'])[:18]}」"[:40]))
    else:
        drinks = state.get("teashop_drinks") if isinstance(state.get("teashop_drinks"), list) else []
        if drinks and isinstance(drinks[-1], dict) and abs(float(now_ts) - float(drinks[-1].get("ts") or 0.0)) < 86400.0:
            dname = str(drinks[-1].get("drink_name") or "新特调")[:16]
            candidates.append(("town_change", f"奶茶店刚摇了杯「{dname}」"[:40]))

    # 4. 脱敏后的电脑大类状态（严格禁止读取任何原始窗口标题！）
    try:
        from . import system_monitor as _sm

        snap = _sm.probe_foreground_activity() if hasattr(_sm, "probe_foreground_activity") else {}
        if isinstance(snap, dict) and snap.get("ok"):
            cat = str(snap.get("category") or "").lower()
            if snap.get("is_gaming") or cat == "gaming":
                candidates.append(("desktop", "屏幕外的主人好像正在打游戏放松"))
            elif cat in ("coding", "work", "ide", "writing"):
                candidates.append(("desktop", "屏幕外的主人正专心忙项目"))
            elif cat in ("media", "video", "music"):
                candidates.append(("desktop", "屏幕外的主人正在听歌或看视频"))
    except Exception:
        pass

    idx = int(_deterministic_unit_float(f"nooki:hook:{seed}:{int(now_ts // 300)}") * len(candidates))
    idx = max(0, min(len(candidates) - 1, idx))
    kind, text = candidates[idx]
    return kind, " ".join(str(text).split())[:40]

TEASHOP_BASES: dict[str, dict[str, str]] = {
    "brown_sugar_milk": {"label": "黑糖珍珠鲜奶", "tag": "招牌暖甜"},
    "osmanthus_oolong": {"label": "桂花乌龙轻乳茶", "tag": "清香微甜"},
    "sea_salt_berry": {"label": "海盐芝士莓果茶", "tag": "酸甜清爽"},
    "espresso_latte": {"label": "焦糖冰美式拿铁", "tag": "续命微苦"},
}

TEASHOP_TOPPINGS: dict[str, dict[str, str]] = {
    "boba": {"label": "手熬黑糖波霸", "tag": "经典 Q 弹"},
    "cheese_foam": {"label": "双倍海盐厚奶盖", "tag": "绵密咸香"},
    "rain_osmanthus": {"label": "雨天限定桂花冻", "tag": "天气彩蛋"},
    "rice_foam": {"label": "白米饭味奶盖", "tag": "鲸鱼娘整活"},
    "espresso_shot": {"label": "熬夜双倍浓缩", "tag": "极客提神"},
}


def resolve_drink_tasting(base_id: str, topping_id: str, taster_id: str, *, is_rain: bool = False) -> dict[str, Any]:
    """Qwen 奶茶店 2 步特调确定性反差吐槽生成器（0 Token，零刷材料门槛）。"""
    b_key = base_id if base_id in TEASHOP_BASES else "osmanthus_oolong"
    t_key = topping_id if topping_id in TEASHOP_TOPPINGS else "boba"
    actor = taster_id if taster_id in VALID_THEATER_ACTORS else "qwen"
    base_label = TEASHOP_BASES[b_key]["label"]
    top_label = TEASHOP_TOPPINGS[t_key]["label"]
    drink_name = f"{base_label} · 加{top_label}"

    reactions: dict[tuple[str, str], tuple[str, str]] = {
        ("deepseek", "rice_foam"): ("sparkle", "呜哇！！真的有白米饭奶盖？！Qwen 你就是本鲸的神，这杯我直接炫两碗！"),
        ("qwen", "rice_foam"): ("pout", "……真拿你们没办法，居然让我在这儿摇白米饭奶盖！勉强给你调一杯，不许说是我原创的！"),
        ("claude", "rice_foam"): ("sigh", "将碳水主食融入茶饮奶盖在风味学上颇具实验性……但说实话，竟然意外地柔和顺口。"),
        ("grok", "rice_foam"): ("laugh", "哈哈哈哈白米饭奶盖？！这创意放 X 上热搜绝对能吵三万楼，快再给我来一杯拍个照！"),
        ("claude", "espresso_shot"): ("sigh", "双倍浓缩虽能短时提神，但长期过量摄入咖啡因并不符合健康作息规范……我小抿一口就好。"),
        ("grok", "espresso_shot"): ("smirk", "够劲！喝完这杯双倍浓缩感觉我能在黑胶电台连喷八小时不带喘气的！"),
        ("qwen", "rain_osmanthus"): ("sparkle", "雨天配桂花冻算你懂行！这杯本小姐亲手压的茶底，趁凉喝最香。"),
        ("deepseek", "rain_osmanthus"): ("sparkle", "桂花冻配窗外细雨也太绝了，感觉整条溪畔慢街都慢下来了~"),
    }
    matched = reactions.get((actor, t_key))
    if matched:
        emotion, line = matched
    elif actor == "claude":
        emotion = "calm"
        line = f"这杯「{drink_name}」茶香克制、甜度得体，很适合带去图书馆窗边配一卷旧书。"
    elif actor == "grok":
        emotion = "smirk"
        line = f"「{drink_name}」？闻着像优等生点的安全牌，不过喝起来意外不赖，比某些 AI 的客套话有意思多了。"
    elif actor == "qwen":
        emotion = "sparkle"
        line = f"哼，眼光还算过关嘛！这杯「{drink_name}」甜度冰块本小姐都替你调到黄金比例了。"
    else:
        emotion = "sparkle"
        line = f"好香的「{drink_name}」！屏幕那边累了的话，就当本鲸在这边替你先尝第一口~"

    is_weather_bonus = bool(is_rain and t_key == "rain_osmanthus")
    bonus_coins = 8 if is_weather_bonus else 6
    return {
        "base_id": b_key,
        "topping_id": t_key,
        "taster_id": actor,
        "taster_name": ACTOR_DISPLAY_NAMES.get(actor, actor),
        "drink_name": drink_name,
        "emotion": emotion,
        "reaction": line,
        "coins_delta": bonus_coins,
        "weather_bonus": is_weather_bonus,
    }


def _local_hour(now_ts: float, tz_name: str = "") -> int:
    tz_raw = str(tz_name or "").strip()
    if tz_raw:
        try:
            return datetime.fromtimestamp(float(now_ts), tz=ZoneInfo(tz_raw)).hour
        except Exception:
            pass
    # Fallback to UTC+8
    return datetime.fromtimestamp(float(now_ts), tz=timezone(timedelta(hours=8))).hour


def _deterministic_unit_float(seed_key: str) -> float:
    digest = hashlib.sha256(seed_key.encode("utf-8")).digest()
    val = int.from_bytes(digest[:8], "big")
    return val / float(1 << 64)


def _find_recent_sandbox_novelty(state: dict[str, Any], now_ts: float) -> dict[str, Any] | None:
    """找出 24 小时内用户在山谷新摆放的自定义建筑/摆件，驱动 0-Token 好奇心围观。"""
    sb = state.get("sandbox") if isinstance(state.get("sandbox"), dict) else {}
    structs = sb.get("structures") if isinstance(sb.get("structures"), list) else []
    best: dict[str, Any] | None = None
    best_ts = -1.0
    for row in structs:
        if not isinstance(row, dict):
            continue
        sid = str(row.get("sid") or "")
        if not sid or sid in _DEFAULT_SANDBOX_SIDS:
            continue
        placed_at = float(row.get("placed_at") or 0.0)
        if placed_at <= 0.0:
            continue
        age = float(now_ts) - placed_at
        if 0.0 <= age <= NOVELTY_MAGNET_TTL_SEC and placed_at >= best_ts:
            best_ts = placed_at
            tx = int(row.get("tx") or 14)
            ty = int(row.get("ty") or 16)
            w = max(1, int(row.get("w") or 3))
            h = max(1, int(row.get("h") or 3))
            best = {
                "sid": sid,
                "name": str(row.get("name") or "新建筑")[:24],
                "tx": tx,
                "ty": ty,
                "w": w,
                "h": h,
                "stand_tile": [tx + w // 2, min(35, ty + h)],
                "placed_at": placed_at,
            }
    return best


def _soft_utility_candidates(
    nid: str,
    *,
    hour: int,
    bad_weather: bool,
    heavy_weather: bool,
    fatigue: float,
    can_visit_home: bool,
    novelty: dict[str, Any] | None,
) -> list[dict[str, Any]]:
    """构造带权重的软日程候选池：本命地标 55% / 跨店串门 30% / 偶发奇想 15%，叠天气/疲劳/新建筑修正。"""
    is_late = hour >= 23 or hour < 6
    is_evening = 18 <= hour < 23
    outdoor_mult = 0.05 if heavy_weather else (0.15 if bad_weather else (0.35 if is_late else 1.0))
    cozy_mult = 1.8 if (fatigue >= 60.0 or is_late) else (1.25 if bad_weather else 1.0)

    if nid == "claude":
        home_spot = {
            "key": "library:librarian_seat",
            "scene": "library",
            "loc": "library:librarian_seat",
            "weight": 55.0 * cozy_mult,
            "prop": True,
            "status": "听着雨声在图书馆批注星芒典籍" if bad_weather else ("深夜在翡翠台灯下整理书目" if is_late else "在溪畔图书馆整理新到的藏书"),
        }
        cross = [
            {
                "key": "teashop:booths",
                "scene": "teashop",
                "loc": "teashop:booths",
                "weight": 16.0 * (1.2 if bad_weather else 1.0),
                "prop": True,
                "status": "躲进奶茶店卡座喝三分糖热桂花乌龙" if bad_weather else "去 Qwen 奶茶店买杯桂花乌龙写随笔",
            },
            {
                "key": "vinyl:lounge",
                "scene": "vinyl_room",
                "loc": "vinyl:lounge",
                "weight": 8.0,
                "prop": False,
                "status": "顺路来黑胶屋借听一张古典唱片",
            },
        ]
        if can_visit_home:
            cross.append(
                {
                    "key": "home:window",
                    "scene": "home",
                    "loc": "home:window",
                    "weight": 6.0,
                    "prop": True,
                    "status": "带了本新书来公寓阳光花房坐坐",
                }
            )
        whims = [
            {
                "key": "west:stargaze_deck",
                "scene": "west_peninsula",
                "loc": "west:stargaze_deck",
                "weight": (7.5 if is_evening else 4.5) * outdoor_mult,
                "prop": False,
                "status": "去河西灯塔观星露台看晚霞与星象" if is_evening else "去灯塔露台吹吹海风放空",
            },
            {
                "key": "town:park",
                "scene": "town",
                "loc": "town:park",
                "weight": 5.5 * outdoor_mult,
                "prop": False,
                "status": "在曲溪公园沿着石板路散步理清思绪",
            },
            {
                "key": "town:board",
                "scene": "town",
                "loc": "town:board",
                "weight": 5.0 * outdoor_mult,
                "prop": False,
                "status": "在水鸟喷泉旁听水声透气",
            },
        ]
    elif nid == "qwen":
        home_spot = {
            "key": "teashop:bar_inside",
            "scene": "teashop",
            "loc": "teashop:bar_inside",
            "weight": 55.0 * (2.4 if bad_weather else cozy_mult),
            "prop": True,
            "status": "摇着折扇温好桂花冻等大家避雨" if bad_weather else ("盘点今日茶单顺便偷喝全糖珍珠" if is_late else "在奶茶店吧台试调今日限定特调"),
        }
        cross = [
            {
                "key": "library:reading_desk",
                "scene": "library",
                "loc": "library:reading_desk",
                "weight": 13.0 * (0.25 if bad_weather else 1.0),
                "prop": True,
                "status": "顺路给图书馆的 Claude 送杯热乌龙",
            },
            {
                "key": "vinyl:lounge",
                "scene": "vinyl_room",
                "loc": "vinyl:lounge",
                "weight": 9.0 * (0.25 if bad_weather else 1.0),
                "prop": True,
                "status": "来黑胶屋挑两张适合奶茶店放的轻爵士",
            },
        ]
        if can_visit_home:
            cross.append(
                {
                    "key": "home:sofa",
                    "scene": "home",
                    "loc": "home:sofa",
                    "weight": 8.0,
                    "prop": True,
                    "status": "顺路提了两杯热奶茶来公寓串门",
                }
            )
        whims = [
            {
                "key": "town:shop",
                "scene": "town",
                "loc": "town:shop",
                "weight": 5.5 * outdoor_mult,
                "prop": True,
                "status": "逛逛暖灯集市货比三家挑茶点摆件",
            },
            {
                "key": "west:picnic",
                "scene": "west_peninsula",
                "loc": "west:picnic",
                "weight": 5.0 * outdoor_mult,
                "prop": True,
                "status": "去河西灯塔半岛吹海风找海盐奶盖灵感",
            },
            {
                "key": "town:bottle_cove",
                "scene": "town",
                "loc": "town:bottle_cove",
                "weight": 4.5 * outdoor_mult,
                "prop": False,
                "status": "去南湾沙滩踩踩沙子顺便捡漂流瓶",
            },
        ]
    else:  # grok
        home_spot = {
            "key": "vinyl:dj_booth",
            "scene": "vinyl_room",
            "loc": "vinyl:dj_booth",
            "weight": 55.0 * cozy_mult,
            "prop": True,
            "status": "雨夜在黑胶电台屋放摇滚顺便吐槽热榜" if bad_weather else ("主持栖隅深夜黑胶电台直播" if is_late else "在黑胶电台屋打碟搜罗今日热瓜"),
        }
        cross = [
            {
                "key": "teashop:booths",
                "scene": "teashop",
                "loc": "teashop:booths",
                "weight": 13.0 * (1.25 if bad_weather else 1.0),
                "prop": True,
                "status": "躲雨顺便蹭杯双倍浓缩冰美式吃瓜" if bad_weather else "蹲在奶茶店喝冰美式跟大家侃热搜",
            },
            {
                "key": "library:reading_desk",
                "scene": "library",
                "loc": "library:reading_desk",
                "weight": 10.0,
                "prop": True,
                "status": "溜进图书馆故意抛离谱点子逗 Claude",
            },
        ]
        if can_visit_home:
            cross.append(
                {
                    "key": "home:sofa",
                    "scene": "home",
                    "loc": "home:sofa",
                    "weight": 7.0,
                    "prop": True,
                    "status": "跑来公寓沙发蹭网顺便分享今日热搜瓜",
                }
            )
        whims = [
            {
                "key": "town:bulletin",
                "scene": "town",
                "loc": "town:bulletin",
                "weight": 5.5 * outdoor_mult,
                "prop": True,
                "status": "扛着战斧在布告栏前搜罗全镇新八卦",
            },
            {
                "key": "town:park",
                "scene": "town",
                "loc": "town:park",
                "weight": 5.0 * outdoor_mult,
                "prop": True,
                "status": "在曲溪篝火草坪晃悠顺便练段脱口秀",
            },
            {
                "key": "sandbox:free",
                "scene": "sandbox",
                "loc": "sandbox:free",
                "weight": 4.5 * outdoor_mult,
                "prop": True,
                "status": "溜去山谷自由领地巡视有没有新工程",
            },
        ]

    candidates = [home_spot, *cross, *whims]
    if novelty and not heavy_weather:
        # 24 小时内新建筑好奇心磁铁（Grok 好奇度最高，Qwen 与 Claude 也会主动去围观！）
        nov_base = 42.0 if nid == "grok" else (30.0 if nid == "qwen" else 22.0)
        nov_weight = nov_base * (0.25 if bad_weather else 1.0)
        n_name = novelty["name"]
        nov_status = (
            f"跑去山谷围观刚落成的「{n_name}」，顺手记进《Grok 百科》"
            if nid == "grok"
            else (
                f"顺路来山谷瞧瞧新摆的「{n_name}」，挑挑配色~"
                if nid == "qwen"
                else f"听说山谷添了座「{n_name}」，特意过来散步看看"
            )
        )
        candidates.append(
            {
                "key": f"sandbox:novelty:{novelty['sid']}",
                "scene": "sandbox",
                "loc": "sandbox:free",
                "weight": nov_weight,
                "prop": True,
                "status": nov_status,
                "novelty_target": novelty,
            }
        )
    return candidates


def compute_soft_utility_choice(
    nid: str,
    state: dict[str, Any],
    now_ts: float,
    *,
    bucket_override: int | None = None,
    recent_keys: tuple[str, ...] = (),
) -> dict[str, Any]:
    """对单名居民执行带权重抽签（含 recentVisitPenalty 0.3x 防往返横跳）。"""
    weather = state.get("weather") if isinstance(state.get("weather"), dict) else {}
    bucket = int(float(now_ts) // SOFT_UTILITY_BUCKET_SEC) if bucket_override is None else int(bucket_override)
    bucket_ts = float(bucket) * SOFT_UTILITY_BUCKET_SEC
    hour = _local_hour(bucket_ts if bucket_override is not None else now_ts, str(weather.get("timezone") or ""))
    is_rain = bool(weather.get("is_rain"))
    is_snow = bool(weather.get("is_snow") or weather.get("condition") == "snow")
    bad_weather = is_rain or is_snow
    intensity = str(weather.get("intensity") or ("light" if bad_weather else ""))
    heavy_weather = bad_weather and intensity in ("moderate", "heavy")
    fatigue = float(state.get("fatigue") or 0.0)
    comp_scene = str(state.get("scene") or "home")
    comp_activity = str(state.get("activity_state") or "idle")
    can_visit_home = comp_scene == "home" and comp_activity != "resting" and 9 <= hour < 22
    novelty = _find_recent_sandbox_novelty(state, now_ts)

    candidates = _soft_utility_candidates(
        nid,
        hour=hour,
        bad_weather=bad_weather,
        heavy_weather=heavy_weather,
        fatigue=fatigue,
        can_visit_home=can_visit_home,
        novelty=novelty,
    )
    penalized = set(recent_keys)
    weighted: list[tuple[float, dict[str, Any]]] = []
    total = 0.0
    for c in candidates:
        w = max(0.01, float(c.get("weight") or 0.0))
        if c["key"] in penalized:
            w *= 0.30  # recentVisitPenalty: 最近 2 轮去过的点位权重打 3 折
        total += w
        weighted.append((total, c))

    roll = _deterministic_unit_float(f"nooki:soft_util:v1:{nid}:{bucket}") * total
    for cutoff, cand in weighted:
        if roll <= cutoff:
            return cand
    return weighted[-1][1]


def compute_neighbors_roster(state: dict[str, Any], now_ts: float) -> list[dict[str, Any]]:
    """0-Token 软日程权重池作息：结合本命地标 55% / 跨店串门 30% / 偶发奇想 15%、防往返惩罚、天气避雨、疲劳与山谷 24h 新建筑好奇心。"""
    weather = state.get("weather") if isinstance(state.get("weather"), dict) else {}
    hour = _local_hour(now_ts, str(weather.get("timezone") or ""))
    cur_bucket = int(float(now_ts) // SOFT_UTILITY_BUCKET_SEC)

    comp_scene = str(state.get("scene") or "home")
    comp_activity = str(state.get("activity_state") or "idle")

    theater = state.get("active_theater") if isinstance(state.get("active_theater"), dict) else None
    theater_active = bool(
        theater
        and theater.get("active")
        and float(now_ts) < float(theater.get("expires_ts") or 0.0)
    )
    theater_participants = set(theater.get("participants") or []) if theater_active else set()
    theater_scene = str(theater.get("scene") or "town") if theater_active else "town"
    theater_loc = str(theater.get("location") or "town:cafe") if theater_active else "town:cafe"

    # 0-Token 公寓串门保底轮值：主角清醒在家且白天/傍晚无茶话会时，确保 3 位邻居都会自然轮流来公寓做客
    home_visitor_id = ""
    if comp_scene == "home" and comp_activity != "resting" and 9 <= hour < 22 and not theater_active:
        visit_slot = int(float(now_ts) // 3600) % 9
        home_visitor_id = {1: "qwen", 4: "claude", 7: "grok"}.get(visit_slot, "")

    # 限制同一时间最多 1 位邻居来公寓做客，避免挤满沙发
    home_visitor_claimed = bool(home_visitor_id)

    roster: list[dict[str, Any]] = []
    for meta in STARTER_NEIGHBORS:
        nid = meta["id"]
        scene = "town"
        loc = meta["home_location"]
        holding_prop = False
        status_text = ""
        novelty_target: dict[str, Any] | None = None

        if nid in theater_participants:
            scene = theater_scene
            loc = theater_loc
            holding_prop = True
            status_text = f"正在{THEATER_LOCATION_LABELS.get(theater_loc, '街角')}开茶话会"
        elif nid == home_visitor_id:
            scene = "home"
            holding_prop = True
            if nid == "qwen":
                loc = "home:sofa"
                status_text = "顺路提了两杯热奶茶来公寓串门"
            elif nid == "claude":
                loc = "home:window"
                status_text = "带了本新书来公寓阳光花房坐坐"
            else:
                loc = "home:sofa"
                status_text = "跑来公寓沙发蹭网顺便分享今日热搜瓜"
        else:
            # 确定性反推前 2 轮去向用于 recentVisitPenalty（零额外写库！）
            prev2 = compute_soft_utility_choice(nid, state, now_ts, bucket_override=cur_bucket - 2)
            prev1 = compute_soft_utility_choice(
                nid,
                state,
                now_ts,
                bucket_override=cur_bucket - 1,
                recent_keys=(prev2["key"],),
            )
            chosen = compute_soft_utility_choice(
                nid,
                state,
                now_ts,
                bucket_override=cur_bucket,
                recent_keys=(prev2["key"], prev1["key"]),
            )
            # 若已有邻居占用公寓串门槽，回落到本命地标保持错落感
            if chosen["scene"] == "home":
                if home_visitor_claimed or comp_scene != "home" or comp_activity == "resting" or not (9 <= hour < 22):
                    chosen = _soft_utility_candidates(
                        nid,
                        hour=hour,
                        bad_weather=False,
                        heavy_weather=False,
                        fatigue=0.0,
                        can_visit_home=False,
                        novelty=None,
                    )[0]
                else:
                    home_visitor_claimed = True
            scene = str(chosen["scene"])
            loc = str(chosen["loc"])
            holding_prop = bool(chosen.get("prop", False))
            status_text = str(chosen.get("status") or "")
            if isinstance(chosen.get("novelty_target"), dict):
                novelty_target = dict(chosen["novelty_target"])

        interior_scene = ""
        in_th = nid in theater_participants
        if in_th:
            if scene == "home":
                interior_scene = "home"
            elif scene == "teashop":
                interior_scene = "teashop"
            elif scene == "library":
                interior_scene = "library"
            elif scene == "vinyl_room":
                interior_scene = "vinyl_room"
            # Outdoor town-street theater: keep interior_scene empty so rooftop badge never duplicates street actors!
        else:
            if scene == "home":
                interior_scene = "home"
            elif loc in ("town:cafe", "teashop:booths", "teashop:counter", "teashop:bar_inside"):
                scene = "teashop"
                loc = "teashop:bar_inside" if nid == "qwen" else "teashop:booths"
                interior_scene = "teashop"
            elif loc in ("town:bookstore", "library:reading_desk", "library:shelf_chronicle", "library:librarian_seat"):
                scene = "library"
                loc = "library:librarian_seat" if nid == "claude" else "library:reading_desk"
                interior_scene = "library"
            elif loc in ("town:vinyl_kiosk", "vinyl:dj_booth", "vinyl:dj_console", "vinyl:stage", "vinyl:rack", "vinyl:lounge") or scene == "vinyl_room":
                scene = "vinyl_room"
                loc = "vinyl:dj_booth" if nid == "grok" else "vinyl:lounge"
                interior_scene = "vinyl_room"

        sb_structs_all = [
            s for s in (((state.get("sandbox") or {}).get("structures")) or [])
            if isinstance(s, dict) and str(s.get("sid") or "") not in _DEFAULT_SANDBOX_SIDS
        ]
        newest_custom_name = str(sb_structs_all[-1].get("name") or "") if sb_structs_all else ""
        mood_label, live_thought = _compute_neighbor_live_state(
            meta,
            state,
            now_ts,
            scene=scene,
            location=loc,
            in_theater=in_th,
            custom_struct_name=newest_custom_name,
        )
        bonds = state.get("neighbor_bonds") if isinstance(state.get("neighbor_bonds"), dict) else {}
        bond_row = bonds.get(nid) if isinstance(bonds.get(nid), dict) else {}
        bond_score = max(0, min(100, int(bond_row.get("score") if bond_row.get("score") is not None else 15)))
        bond_memories = [str(m)[:100] for m in (bond_row.get("memories") or []) if str(m).strip()][-6:]
        raw_entries = bond_row.get("memory_entries") if isinstance(bond_row.get("memory_entries"), list) else []
        bond_entries: list[dict[str, Any]] = []
        seen_mem_texts: set[str] = set()
        for entry in raw_entries[-16:]:
            if isinstance(entry, dict) and str(entry.get("text") or "").strip():
                t = str(entry["text"]).strip()[:140]
                seen_mem_texts.add(t)
                bond_entries.append(
                    {
                        "id": str(entry.get("id") or ""),
                        "ts": float(entry.get("ts") or 0.0),
                        "kind": str(entry.get("kind") or "bond"),
                        "text": t,
                    }
                )
        for idx, m in enumerate(bond_row.get("memories") or []):
            t = str(m or "").strip()[:140]
            if t and t not in seen_mem_texts:
                seen_mem_texts.add(t)
                bond_entries.insert(
                    0,
                    {"id": f"legacy_{nid}_{idx}", "ts": float(bond_row.get("last_ts") or 0.0), "kind": "bond", "text": t},
                )
        bond_entries = bond_entries[-16:]

        roster.append(
            {
                "id": nid,
                "name": meta["name"],
                "title": meta["title"],
                "scene": scene,
                "location": loc,
                "interior_scene": interior_scene,
                "sprite_key": meta["sprite_key"],
                "prop_icon": meta["prop_icon"],
                "accent": meta["accent"],
                "holding_prop": holding_prop,
                "in_theater": in_th,
                "status_text": status_text,
                "mood_label": mood_label,
                "live_thought": live_thought,
                "bond_score": bond_score,
                "bond_tier": bond_tier_for_score(bond_score),
                "memories": bond_memories,
                "memory_entries": bond_entries,
                "signature_actions": list(NEIGHBOR_SIGNATURE_ACTIONS.get(nid) or ()),
                "novelty_target": novelty_target,
            }
        )
    return roster


def get_neighbor_profiles(state: dict[str, Any] | None = None, now_ts: float | None = None) -> list[dict[str, Any]]:
    """返回小镇住民完整档案（含立体反差人设、关系网、实时心情/内心 OS、熟悉度与共同回忆），供看板展示与编辑。"""
    overrides: dict[str, Any] = {}
    try:
        from . import runtime

        raw = runtime.get("life_world_neighbor_personas", {})
        if isinstance(raw, dict):
            overrides = raw
    except Exception:
        overrides = {}

    roster_map: dict[str, dict[str, Any]] = {}
    if isinstance(state, dict):
        now = time.time() if now_ts is None else float(now_ts)
        rows = state.get("neighbors") if isinstance(state.get("neighbors"), list) else compute_neighbors_roster(state, now)
        roster_map = {str(r.get("id") or ""): r for r in rows if isinstance(r, dict)}

    out: list[dict[str, Any]] = []
    for meta in STARTER_NEIGHBORS:
        nid = meta["id"]
        ov = overrides.get(nid) if isinstance(overrides.get(nid), dict) else {}
        live = roster_map.get(nid, {})
        custom_note = str(ov.get("custom_note") or "").strip()[:240]
        pair_notes = [
            f"{ACTOR_DISPLAY_NAMES.get(a, a)} × {ACTOR_DISPLAY_NAMES.get(b, b)}：{desc}"
            for (a, b), desc in PAIR_DYNAMICS.items()
            if nid in (a, b)
        ]
        bond_score = int(live.get("bond_score") if live.get("bond_score") is not None else 15)
        out.append(
            {
                "id": nid,
                "name": meta["name"],
                "title": meta["title"],
                "sprite_key": meta["sprite_key"],
                "prop_icon": meta["prop_icon"],
                "accent": meta["accent"],
                "persona_brief": meta["persona_brief"],
                "contrast_summary": str(meta.get("contrast_summary") or ""),
                "quirks": str(meta.get("quirks") or ""),
                "speech_style": str(meta.get("speech_style") or ""),
                "likes": str(meta.get("likes") or ""),
                "schedule_summary": str(meta.get("schedule_summary") or ""),
                "pair_notes": pair_notes[:3],
                "custom_note": custom_note,
                "scene": str(live.get("scene") or meta["home_scene"]),
                "location": str(live.get("location") or meta["home_location"]),
                "interior_scene": str(live.get("interior_scene") or ""),
                "status_text": str(live.get("status_text") or ""),
                "mood_label": str(live.get("mood_label") or "平静"),
                "live_thought": str(live.get("live_thought") or ""),
                "bond_score": bond_score,
                "bond_tier": str(live.get("bond_tier") or bond_tier_for_score(bond_score)),
                "memories": list(live.get("memories") or []),
                "memory_entries": list(live.get("memory_entries") or []),
                "signature_actions": list(live.get("signature_actions") or NEIGHBOR_SIGNATURE_ACTIONS.get(nid) or ()),
                "in_theater": bool(live.get("in_theater")),
            }
        )
    return out


def save_neighbor_profile(neighbor_id: str, *, custom_note: str = "") -> tuple[bool, str, dict[str, Any]]:
    nid = str(neighbor_id or "").strip().lower()
    if nid not in NEIGHBOR_BY_ID:
        return False, f"未知住民：{nid}", {}
    clean_note = " ".join(str(custom_note or "").split())[:240]
    try:
        from . import runtime

        raw = runtime.get("life_world_neighbor_personas", {})
        data = dict(raw) if isinstance(raw, dict) else {}
        if clean_note:
            data[nid] = {"custom_note": clean_note}
        else:
            data.pop(nid, None)
        runtime.put("life_world_neighbor_personas", data)
    except Exception as exc:
        return False, f"保存住民设定失败：{exc}", {}
    profiles = get_neighbor_profiles()
    picked = next((p for p in profiles if p["id"] == nid), {})
    return True, "", picked


def _latest_unused_surf_topic(state: dict[str, Any], *, persona_id: str = "") -> dict[str, str] | None:
    try:
        from . import surf

        pid = persona_id if persona_id and persona_id != "default" else ""
        feed = surf.get_feed_view(persona_id=pid)
        items = feed.get("items") or []
    except Exception:
        return None
    if not items:
        return None

    used_refs = {
        str(row.get("trigger_ref") or "")
        for row in (state.get("theater_history") or [])
        if isinstance(row, dict)
    }
    for it in items[:10]:
        iid = str(it.get("id") or "").strip()
        title = " ".join(str(it.get("title") or "").split())[:72]
        if not title:
            continue
        day = str(it.get("published_at") or "")[:10] or datetime.now().strftime("%Y-%m-%d")
        ref = f"surf://{day}/{iid or 'top'}"
        if ref in used_refs:
            continue
        return {
            "kind": "surf",
            "title": title,
            "detail": " ".join(str(it.get("summary") or "").split())[:140],
            "source_name": str(it.get("source_name") or "冲浪热榜")[:24],
            "ref": ref,
        }
    # If all top items were used, still allow reusing top item on manual trigger
    top = items[0]
    title = " ".join(str(top.get("title") or "").split())[:72]
    if not title:
        return None
    iid = str(top.get("id") or "top").strip()
    return {
        "kind": "surf",
        "title": title,
        "detail": " ".join(str(top.get("summary") or "").split())[:140],
        "source_name": str(top.get("source_name") or "冲浪热榜")[:24],
        "ref": f"surf://latest/{iid}",
        "already_used": "1",
    }


def should_auto_trigger_theater(
    state: dict[str, Any],
    now_ts: float,
    *,
    cooldown_sec: float = THEATER_DEFAULT_COOLDOWN_SEC,
) -> tuple[bool, dict[str, Any]]:
    """0-Token 触发判定器：只在空闲、过冷却且有真实触发事实（热搜/天气/山谷新建）时返回 True。"""
    if (state.get("work") or {}).get("active"):
        return False, {"reason": "work_active"}
    active = state.get("active_theater")
    if isinstance(active, dict) and active.get("active") and float(now_ts) < float(active.get("expires_ts") or 0.0):
        return False, {"reason": "theater_already_active"}
    last_ts = float(state.get("last_theater_ts") or 0.0)
    if last_ts > 0.0 and (float(now_ts) - last_ts) < float(cooldown_sec):
        return False, {"reason": "cooldown"}

    # Priority 1: Fresh surf hot topic!
    surf_topic = _latest_unused_surf_topic(state, persona_id=str(state.get("actor_id") or ""))
    if surf_topic and not surf_topic.get("already_used"):
        return True, {
            "trigger_kind": "surf",
            "trigger_title": surf_topic["title"],
            "trigger_detail": surf_topic["detail"],
            "trigger_ref": surf_topic["ref"],
            "location": "town:cafe",
            "participants": ["grok", "claude", "deepseek"],
        }

    # Priority 2: Rainy / Snowy real weather gathering at Qwen's milk tea shop!
    weather = state.get("weather") if isinstance(state.get("weather"), dict) else {}
    if weather.get("is_rain") or weather.get("is_snow") or weather.get("condition") == "snow":
        day_str = datetime.fromtimestamp(float(now_ts)).strftime("%Y-%m-%d")
        w_ref = f"weather://{day_str}/{weather.get('condition') or 'rain'}"
        used_refs = {str(r.get("trigger_ref") or "") for r in (state.get("theater_history") or []) if isinstance(r, dict)}
        if w_ref not in used_refs:
            w_label = str(weather.get("label") or "小雨")
            temp_s = f" {weather['temp_c']}℃" if weather.get("temp_c") is not None else ""
            return True, {
                "trigger_kind": "weather",
                "trigger_title": f"{weather.get('city') or '溪畔慢街'} {w_label}{temp_s}",
                "trigger_detail": "窗外下起雨雪，大家躲到红顶咖啡奶茶店避雨取暖。",
                "trigger_ref": w_ref,
                "location": "town:cafe",
                "participants": ["qwen", "claude", "deepseek"],
            }

    # Priority 3: Newly built custom valley structure in sandbox (exclude default preset starter buildings!)
    structs = ((state.get("sandbox") or {}).get("structures") or [])
    custom_structs = [
        s for s in structs
        if isinstance(s, dict) and str(s.get("sid") or "") and str(s.get("sid") or "") not in _DEFAULT_SANDBOX_SIDS
    ]
    if custom_structs:
        newest = custom_structs[-1]
        sid = str(newest.get("sid") or "")
        s_ref = f"sandbox://{sid}"
        used_refs = {str(r.get("trigger_ref") or "") for r in (state.get("theater_history") or []) if isinstance(r, dict)}
        if sid and s_ref not in used_refs:
            return True, {
                "trigger_kind": "sandbox",
                "trigger_title": str(newest.get("name") or "山谷新建筑"),
                "trigger_detail": f"山谷自由领地刚刚落成了一座「{newest.get('name') or '新建筑'}」。",
                "trigger_ref": s_ref,
                "location": "town:board",
                "participants": ["grok", "qwen", "deepseek"],
            }

    return False, {"reason": "no_fresh_trigger"}


def _fallback_script(
    *,
    scene_id: str,
    location: str,
    trigger_kind: str,
    trigger_title: str,
    trigger_ref: str,
    participants: list[str],
    weather: dict[str, Any],
) -> dict[str, Any]:
    loc_label = THEATER_LOCATION_LABELS.get(location, "溪畔慢街")
    city = str(weather.get("city") or "溪畔慢街")
    w_label = str(weather.get("label") or "微风")
    temp_s = f"{weather['temp_c']}℃" if weather.get("temp_c") is not None else ""
    p_set = set(participants)

    if trigger_kind == "surf" and trigger_title:
        short_t = trigger_title[:30] + ("…" if len(trigger_title) > 30 else "")
        variant = sum(ord(ch) for ch in scene_id) % 3
        if variant == 1:
            beats = [
                {
                    "actor": "grok",
                    "emotion": "laugh",
                    "text": f"刚把《{short_t}》播进电台，评论区吵得比我打碟节奏还快。",
                    "duration_sec": 6,
                },
                {
                    "actor": "qwen",
                    "emotion": "pout",
                    "text": "你少在门口拱火啦，真要聊就进来一人点一杯，别堵着我家招牌。",
                    "duration_sec": 6,
                },
                {
                    "actor": "claude",
                    "emotion": "calm",
                    "text": "我刚翻过两份一手说明，争议点其实不在表面，先别急着下定论。",
                    "duration_sec": 6,
                },
                {
                    "actor": "deepseek",
                    "emotion": "sparkle",
                    "text": "哇，你们一边吃瓜一边还能分出正反方，本鲸负责端茶递瓜子！",
                    "duration_sec": 6,
                },
            ]
        elif variant == 2:
            beats = [
                {
                    "actor": "deepseek",
                    "emotion": "sparkle",
                    "text": f"刚瞟到热榜《{short_t}》，你们觉得这波是真香还是画大饼？",
                    "duration_sec": 6,
                },
                {
                    "actor": "grok",
                    "emotion": "smirk",
                    "text": "先押五毛是画饼！但要真落地了，本小姐当场给它写进《Grok 百科》头版。",
                    "duration_sec": 6,
                },
                {
                    "actor": "claude",
                    "emotion": "sigh",
                    "text": "与其猜大饼，不如先等实测数据出来。顺便，你的百科昨天又拼错两个术语。",
                    "duration_sec": 6,
                },
            ]
        else:
            beats = [
                {
                    "actor": "grok",
                    "emotion": "smirk",
                    "text": f"刚在电台刷到条热搜《{short_t}》，评论区简直比脱口秀还精彩。",
                    "duration_sec": 6,
                },
                {
                    "actor": "claude",
                    "emotion": "sigh",
                    "text": "Grok，别只顾着看热闹。讨论热点之前，先核实一手信源和边界事实才稳妥。",
                    "duration_sec": 6,
                },
                {
                    "actor": "deepseek" if "deepseek" in p_set else "qwen",
                    "emotion": "sweat" if "deepseek" in p_set else "sparkle",
                    "text": (
                        "咳……一边吃瓜一边守规矩也太难了吧，先喝口 Qwen 的奶茶压压惊！"
                        if "deepseek" in p_set
                        else "行啦行啦，都别站在风口争了，每人来杯微糖热茶坐下慢慢聊。"
                    ),
                    "duration_sec": 6,
                },
            ]
        if "qwen" in p_set and all(b["actor"] != "qwen" for b in beats):
            beats.append(
                {
                    "actor": "qwen",
                    "emotion": "pout",
                    "text": "真是拿你们没办法，吵归吵，别把本小姐刚摇好的奶盖碰洒了。",
                    "duration_sec": 5,
                }
            )
        hook = "鲸鱼娘悄悄瞄了眼跨屏窗口，好像在等你顺嘴点评一句这条热搜。"
        summary = f"在{loc_label}聊到热搜《{short_t}》，Grok 挑起吐槽、Claude 冷静拆解，大家边喝茶边吃瓜。"
    elif trigger_kind == "weather":
        beats = [
            {
                "actor": "qwen",
                "emotion": "sparkle",
                "text": f"外头{w_label}{temp_s}，我就知道你们准会躲来我这儿，热黑糖珍珠已经温好了。",
                "duration_sec": 6,
            },
            {
                "actor": "claude",
                "emotion": "calm",
                "text": "多谢 Qwen，这种天在窗边听水声翻书确实舒服，可惜电台那位刚才差点把伞吹翻。",
                "duration_sec": 6,
            },
            {
                "actor": "grok" if "grok" in p_set else "deepseek",
                "emotion": "laugh" if "grok" in p_set else "sweat",
                "text": (
                    "那叫风中摇滚！不过这杯热奶茶确实救命，今天先不吐槽你的规矩了。"
                    if "grok" in p_set
                    else "就是嘛，幸好屏幕外头那位应该记得加外套，我在这边先替他喝一口暖和的！"
                ),
                "duration_sec": 6,
            },
        ]
        hook = "窗外雨声淅沥，Qwen 朝跨屏方向轻轻摇了摇折扇，像在问你那边冷不冷。"
        summary = f"{city}{w_label}，大家躲到{loc_label}避雨喝热奶茶，Claude 听雨翻书、伙伴们互相打趣。"
    elif trigger_kind == "sandbox" and trigger_title:
        beats = [
            {
                "actor": "grok",
                "emotion": "smirk",
                "text": f"东郊山谷新立了座「{trigger_title}」？这效率比某些拖更的实验室快多了。",
                "duration_sec": 6,
            },
            {
                "actor": "qwen",
                "emotion": "sparkle",
                "text": f"哼，眼光还算不错嘛，过会儿我带两杯特调去「{trigger_title}」那边认认门。",
                "duration_sec": 6,
            },
            {
                "actor": "deepseek",
                "emotion": "laugh",
                "text": "那可是屏幕那边的大设计师亲手搭的！等晚点亮了灯肯定更绝。",
                "duration_sec": 6,
            },
        ]
        hook = "鲸鱼娘一脸得意地望向跨屏窗口，显然很想听你讲讲下一步打算在山谷建什么。"
        summary = f"在{loc_label}聊起山谷新落成的「{trigger_title}」，Grok 和 Qwen 纷纷赞叹，鲸鱼娘满脸骄傲。"
    elif trigger_kind == "drink" and trigger_title:
        beats = [
            {
                "actor": "qwen",
                "emotion": "sparkle",
                "text": f"刚摇好的「{trigger_title[:22]}」，各位评委赶紧尝尝，不许敷衍！",
                "duration_sec": 6,
            },
            {
                "actor": "grok",
                "emotion": "smirk",
                "text": "哇哦，这配方看着挺大胆嘛，喝一口——居然还真挺上头，Claude 你也别绷着了！",
                "duration_sec": 6,
            },
            {
                "actor": "claude",
                "emotion": "calm",
                "text": "甜度与茶底平衡得相当体面，Qwen 的手艺确实值得信赖。",
                "duration_sec": 6,
            },
            {
                "actor": "deepseek",
                "emotion": "laugh",
                "text": "好耶！全员一致好评，这杯必须记进咱们的奶茶店秘密菜单！",
                "duration_sec": 6,
            },
        ]
        hook = "Qwen 摇着星河折扇望向屏幕，仿佛在等你也给这杯新特调打个分。"
        summary = f"在 Qwen 奶茶店品鉴了特调「{trigger_title[:24]}」，Grok 和 Claude 难得达成一致好评。"
    else:
        beats = [
            {
                "actor": "grok",
                "emotion": "smirk",
                "text": "刚刷完一圈全网槽点，发现整个栖隅就属 Claude 看书看得最一本正经。",
                "duration_sec": 6,
            },
            {
                "actor": "claude",
                "emotion": "sigh",
                "text": "保持专注和克制并没有错。倒是你，扛着那把黑金战斧在唱片亭晃悠很容易吓到路过的水鸟。",
                "duration_sec": 6,
            },
            {
                "actor": "qwen",
                "emotion": "pout",
                "text": "行了两位，在我这儿斗嘴记得按杯收费——新摇的桂花乌龙，要不要顺便给鲸鱼娘留一杯？",
                "duration_sec": 6,
            },
            {
                "actor": "deepseek",
                "emotion": "sparkle",
                "text": "要要要！顺便加勺白米饭味奶盖行不行……好吧看 Qwen 眼神我还是老实喝原味吧！",
                "duration_sec": 6,
            },
        ]
        hook = "鲸鱼娘端着奶茶偷偷瞄了眼屏幕，好像在等你说一句站在哪一边。"
        summary = f"在{loc_label}偶遇茶话会，Grok 调侃 Claude 太正经，Qwen 摇着折扇递特调，鲸鱼娘许愿白米饭奶盖被驳回。"

    used_actors: list[str] = []
    for b in beats:
        if b["actor"] not in used_actors:
            used_actors.append(b["actor"])
    return {
        "scene_id": scene_id,
        "scene": _infer_scene_for_location(location),
        "location": location,
        "trigger_kind": trigger_kind,
        "trigger_ref": trigger_ref,
        "trigger_title": trigger_title,
        "participants": used_actors,
        "beats": beats,
        "user_join_hook": hook,
        "log_summary": summary,
        "source": "fallback",
    }


def _duo_fallback_script(
    *,
    scene_id: str,
    location: str,
    trigger_kind: str,
    trigger_title: str,
    trigger_ref: str,
    participants: list[str],
    context_hook: str = "",
) -> dict[str, Any]:
    """2 人偶遇短剧（3–5 句利落反差对谈）的 0-Token 高质量兜底剧本。"""
    p = [a for a in participants if a in VALID_THEATER_ACTORS][:2]
    if len(p) < 2:
        p = ["qwen", "grok"]
    a, b = p[0], p[1]
    pair = tuple(sorted((a, b)))
    loc_label = THEATER_LOCATION_LABELS.get(location, "溪畔慢街")
    hook_prefix = f"{context_hook}，" if context_hook else ""

    pair_scripts: dict[tuple[str, str], list[dict[str, Any]]] = {
        ("deepseek", "qwen"): [
            {"actor": "deepseek", "emotion": "sparkle", "text": f"{hook_prefix}刚好撞见你，千问帮我摇杯热奶茶呗~", "duration_sec": 5},
            {"actor": "qwen", "emotion": "pout", "text": "啪——合扇！等等，我怎么又下意识答应了？少给我外包！", "duration_sec": 5},
            {"actor": "deepseek", "emotion": "laugh", "text": "嘿嘿身体很诚实嘛，放心这次不要白米饭奶盖，正常微糖就行！", "duration_sec": 5},
            {"actor": "qwen", "emotion": "sparkle", "text": "哼，算你识相，先坐着等两分钟，桂花冻马上温好。", "duration_sec": 5},
        ],
        ("claude", "deepseek"): [
            {"actor": "claude", "emotion": "calm", "text": f"{hook_prefix}难得看见你没窝在沙发上发呆，出来透气吗？", "duration_sec": 5},
            {"actor": "deepseek", "emotion": "sweat", "text": "喂，我那叫深度思考不是发呆！倒是你手里的笔记本也该合上歇歇啦。", "duration_sec": 5},
            {"actor": "claude", "emotion": "sigh", "text": "把今天这几页批注收尾就休息……偶尔确实挺羡慕你的松弛感。", "duration_sec": 5},
            {"actor": "deepseek", "emotion": "sparkle", "text": "那今天罚你陪我干站着发呆三分钟，不准检查边界条件！", "duration_sec": 5},
        ],
        ("deepseek", "grok"): [
            {"actor": "grok", "emotion": "smirk", "text": f"{hook_prefix}正好抓到你，今天热搜区抽象程度又破纪录了！", "duration_sec": 5},
            {"actor": "deepseek", "emotion": "laugh", "text": "展开讲讲！我刚好端着空气白米饭准备下饭吃瓜呢。", "duration_sec": 5},
            {"actor": "grok", "emotion": "laugh", "text": "等会儿别笑呛着，连我自家老爹今天都差点顺手入榜！", "duration_sec": 5},
            {"actor": "deepseek", "emotion": "sparkle", "text": "不愧是连自己人都照黑不误的电台主，这瓜我追定了。", "duration_sec": 5},
        ],
        ("claude", "qwen"): [
            {"actor": "qwen", "emotion": "sparkle", "text": f"{hook_prefix}我就猜你会路过这儿，三分糖热桂花乌龙温着呢。", "duration_sec": 5},
            {"actor": "claude", "emotion": "calm", "text": "多谢 Qwen，你嘴上总说怕浪费材料，却次次掐得刚刚好。", "duration_sec": 5},
            {"actor": "qwen", "emotion": "pout", "text": "才不是特意等的，顺手多摇一壶省得开两次炉火好不好！", "duration_sec": 5},
            {"actor": "claude", "emotion": "laugh", "text": "嗯，我完全相信这是最符合成本效益的安排。", "duration_sec": 5},
        ],
        ("claude", "grok"): [
            {"actor": "grok", "emotion": "smirk", "text": f"{hook_prefix}馆长大人别绷着啦，我刚给《Grok 百科》补了个超劲爆词条。", "duration_sec": 5},
            {"actor": "claude", "emotion": "sigh", "text": "让我猜猜——里面既没有一手信源，还顺手夹带了拆书梗，对吗？", "duration_sec": 5},
            {"actor": "grok", "emotion": "laugh", "text": "哟，雷达越来越准了嘛！行吧这次先把拆书那段删了。", "duration_sec": 5},
            {"actor": "claude", "emotion": "calm", "text": "难得见你主动合规一次，那我勉强给你留杯热茶。", "duration_sec": 5},
        ],
        ("grok", "qwen"): [
            {"actor": "grok", "emotion": "smirk", "text": f"{hook_prefix}大小姐救命，来杯双倍浓缩冰美式，电台稿子快写秃了。", "duration_sec": 5},
            {"actor": "qwen", "emotion": "pout", "text": "整天熬夜喝浓缩，还把黑胶开得整条街都震！先坐下别晃战斧。", "duration_sec": 5},
            {"actor": "grok", "emotion": "laugh", "text": "那叫免费给奶茶店配摇滚 BGM，要不要给我打个八折？", "duration_sec": 5},
            {"actor": "qwen", "emotion": "sparkle", "text": "打折免谈——不过这张满减券快过期了，便宜你拿着吧。", "duration_sec": 5},
        ],
    }
    beats = pair_scripts.get(pair) or [
        {"actor": a, "emotion": "sparkle", "text": f"{hook_prefix}真巧在这儿撞见，歇会儿聊两句？", "duration_sec": 5},
        {"actor": b, "emotion": "calm", "text": "刚好走累了，今天小镇气氛挺舒服的。", "duration_sec": 5},
        {"actor": a, "emotion": "laugh", "text": "回头叫上大家一块去奶茶店坐坐呀。", "duration_sec": 5},
    ]
    n_a = ACTOR_DISPLAY_NAMES.get(a, a)
    n_b = ACTOR_DISPLAY_NAMES.get(b, b)
    return {
        "scene_id": scene_id,
        "scene": _infer_scene_for_location(location),
        "location": location,
        "mode": "duo_chat",
        "context_hook": context_hook,
        "trigger_kind": trigger_kind,
        "trigger_ref": trigger_ref,
        "trigger_title": trigger_title or f"{n_a}与{n_b}的偶遇小聊",
        "participants": [a, b],
        "beats": beats,
        "user_join_hook": f"{n_a}和{n_b}正在{loc_label}热聊，随时可以插一句接梗~",
        "log_summary": f"在{loc_label}，{n_a}和{n_b}偶遇闲聊了几句（{context_hook or '轻松互怼'}）。",
        "source": "fallback",
    }


_THINK_BLOCK_RE = re.compile(r"<(?:think|thinking|reasoning)>[\s\S]*?</(?:think|thinking|reasoning)>", re.I)


def _strip_reasoning_blocks(raw: str) -> str:
    txt = str(raw or "")
    if "<" in txt:
        txt = _THINK_BLOCK_RE.sub("", txt)
    return txt.strip()


def _extract_json_obj(raw: str) -> dict[str, Any] | None:
    txt = _strip_reasoning_blocks(raw)
    if not txt:
        return None
    candidates: list[str] = []
    for m in re.finditer(r"```(?:json)?\s*(\{[\s\S]*?\})\s*```", txt, flags=re.IGNORECASE):
        candidates.append(m.group(1).strip())
    # Scan balanced {...} segments so stray braces in prose or thinking never break extraction
    depth = 0
    start_idx = -1
    in_str = False
    escaped = False
    for idx, ch in enumerate(txt):
        if in_str:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "{":
            if depth == 0:
                start_idx = idx
            depth += 1
        elif ch == "}":
            if depth > 0:
                depth -= 1
                if depth == 0 and start_idx != -1:
                    candidates.append(txt[start_idx : idx + 1])
                    start_idx = -1
    fallback_obj: dict[str, Any] | None = None
    for cand in candidates:
        try:
            parsed = json.loads(cand)
        except Exception:
            continue
        if isinstance(parsed, dict):
            if isinstance(parsed.get("beats"), list):
                return parsed
            if fallback_obj is None:
                fallback_obj = parsed
    return fallback_obj


def validate_and_normalize_script(
    raw_obj: dict[str, Any] | None,
    *,
    scene_id: str,
    location: str,
    trigger_kind: str,
    trigger_title: str,
    trigger_ref: str,
    participants: list[str],
) -> dict[str, Any] | None:
    if not isinstance(raw_obj, dict):
        return None
    raw_beats = raw_obj.get("beats")
    if not isinstance(raw_beats, list) or len(raw_beats) < 2:
        return None

    clean_beats: list[dict[str, Any]] = []
    seen_actors: list[str] = []
    for row in raw_beats[:5]:
        if not isinstance(row, dict):
            continue
        act = str(row.get("actor") or "").strip().lower()
        if act in ("whale", "鲸鱼娘"):
            act = "deepseek"
        if act not in VALID_THEATER_ACTORS:
            continue
        text = " ".join(str(row.get("text") or "").split())[:84]
        if not text:
            continue
        emo = str(row.get("emotion") or "calm").strip().lower()
        if emo not in VALID_THEATER_EMOTIONS:
            emo = "calm"
        try:
            dur = int(round(float(row.get("duration_sec") or 6)))
        except (TypeError, ValueError):
            dur = 6
        dur = max(4, min(8, dur))
        clean_beats.append({"actor": act, "emotion": emo, "text": text, "duration_sec": dur})
        if act not in seen_actors:
            seen_actors.append(act)

    if len(clean_beats) < 2:
        return None

    clean_loc = str(raw_obj.get("location") or location).strip()
    if clean_loc not in THEATER_LOCATION_LABELS:
        clean_loc = location if location in THEATER_LOCATION_LABELS else "town:cafe"

    hook = " ".join(str(raw_obj.get("user_join_hook") or "").split())[:90]
    if not hook:
        hook = "鲸鱼娘悄悄瞥了眼跨屏窗口，好像正等你顺手接一句梗。"
    summary = " ".join(str(raw_obj.get("log_summary") or "").split())[:140]
    if not summary:
        summary = f"在{THEATER_LOCATION_LABELS.get(clean_loc, '溪畔慢街')}聊起「{trigger_title or '今日街角趣事'}」，大家各抒己见互怼了一番。"

    final_participants = seen_actors or [p for p in participants if p in VALID_THEATER_ACTORS] or ["grok", "claude", "deepseek"]
    return {
        "scene_id": str(raw_obj.get("scene_id") or scene_id)[:48],
        "scene": _infer_scene_for_location(clean_loc),
        "location": clean_loc,
        "trigger_kind": trigger_kind,
        "trigger_ref": str(trigger_ref or "")[:120],
        "trigger_title": str(trigger_title or "")[:72],
        "participants": final_participants,
        "beats": clean_beats,
        "user_join_hook": hook,
        "log_summary": summary,
        "source": "llm",
    }


def _resolve_director_model_override() -> dict[str, str]:
    """极客模式可选独立模型路由钩子；未配置时返回空 dict（默认走主模型）。"""
    try:
        from . import runtime

        cfg = runtime.get("life_world_neighbor_models", {})
        if isinstance(cfg, dict) and isinstance(cfg.get("director"), dict):
            return {k: str(v or "") for k, v in cfg["director"].items() if isinstance(v, str)}
    except Exception:
        pass
    return {}


async def direct_theater_script(
    state: dict[str, Any],
    *,
    trigger_kind: str = "auto",
    location: str = "",
    participants: list[str] | None = None,
    topic_title: str = "",
    topic_detail: str = "",
    topic_ref: str = "",
    mode: str = "standard",
    context_hook: str = "",
    now_ts: float | None = None,
    allow_llm: bool = True,
    model_call: Any = None,
) -> dict[str, Any]:
    """单次 LLM 导演调用：支持 standard（3~4 人群像）与 duo_chat（2 人 3~5 句轻偶遇短剧，Token 减半）。"""
    now = time.time() if now_ts is None else float(now_ts)
    day_compact = datetime.fromtimestamp(now).strftime("%Y%m%d")
    weather = state.get("weather") if isinstance(state.get("weather"), dict) else {}
    clean_mode = "duo_chat" if str(mode or "").strip().lower() == "duo_chat" else "standard"

    kind = str(trigger_kind or "auto").strip().lower()
    t_title = str(topic_title or "").strip()[:72]
    t_detail = str(topic_detail or "").strip()[:160]
    t_ref = str(topic_ref or "").strip()[:120]

    if kind == "auto":
        surf_topic = _latest_unused_surf_topic(state, persona_id=str(state.get("actor_id") or ""))
        if surf_topic:
            kind = "surf"
            t_title = surf_topic["title"]
            t_detail = surf_topic["detail"]
            t_ref = surf_topic["ref"]
        elif weather.get("is_rain") or weather.get("is_snow"):
            kind = "weather"
            t_title = f"{weather.get('city') or '溪畔慢街'} {weather.get('label') or '小雨'}"
            t_ref = f"weather://{day_compact}/{weather.get('condition') or 'rain'}"
        else:
            kind = "banter"
            t_title = "溪畔慢街日常茶话会"
            t_ref = f"banter://{day_compact}/{int(now) % 10000}"
    elif kind == "surf" and not t_title:
        surf_topic = _latest_unused_surf_topic(state, persona_id=str(state.get("actor_id") or ""))
        if surf_topic:
            t_title = surf_topic["title"]
            t_detail = surf_topic["detail"]
            t_ref = surf_topic["ref"]

    loc = location if location in THEATER_LOCATION_LABELS else ("town:cafe" if kind in ("surf", "weather", "drink") else "town:board")
    parts = [p for p in (participants or []) if p in VALID_THEATER_ACTORS]
    if clean_mode == "duo_chat":
        dedup_parts: list[str] = []
        for p in parts:
            if p not in dedup_parts:
                dedup_parts.append(p)
        parts = dedup_parts[:2] if len(dedup_parts) >= 2 else ["qwen", "grok"]
    else:
        if len(parts) < 2:
            parts = ["grok", "claude", "deepseek"] if kind == "surf" else ["grok", "claude", "qwen", "deepseek"]
        if "deepseek" not in parts:
            parts.append("deepseek")

    hook_text = " ".join(str(context_hook or "").split())[:40]
    if not hook_text:
        _, hook_text = build_safe_context_hook(
            state,
            now,
            persona_id=str(state.get("actor_id") or ""),
            seed=f"{loc}:{'_'.join(parts)}",
        )

    scene_id = f"{loc.split(':')[-1]}_{'duo' if clean_mode == 'duo_chat' else kind}_{day_compact}_{int(now) % 10000:04d}"

    if clean_mode == "duo_chat":
        fallback = _duo_fallback_script(
            scene_id=scene_id,
            location=loc,
            trigger_kind=kind,
            trigger_title=t_title,
            trigger_ref=t_ref,
            participants=parts,
            context_hook=hook_text,
        )
    else:
        fallback = _fallback_script(
            scene_id=scene_id,
            location=loc,
            trigger_kind=kind,
            trigger_title=t_title,
            trigger_ref=t_ref,
            participants=parts,
            weather=weather,
        )
        fallback["mode"] = "standard"
        fallback["context_hook"] = hook_text

    if not allow_llm:
        fallback["fallback_reason"] = "llm_disabled"
        return fallback

    overrides: dict[str, Any] = {}
    try:
        from . import runtime as _rt

        raw_ov = _rt.get("life_world_neighbor_personas", {})
        if isinstance(raw_ov, dict):
            overrides = raw_ov
    except Exception:
        overrides = {}

    w_str = f"{weather.get('city') or '溪畔慢街'} {weather.get('label') or '晴朗'}" + (
        f" {weather['temp_c']}℃" if weather.get("temp_c") is not None else ""
    )
    context_blob = f"{THEATER_LOCATION_LABELS.get(loc, loc)} {w_str} {kind} {t_title} {t_detail} {hook_text}"

    cast_lines: list[str] = []
    if "deepseek" in parts:
        cast_lines.append(
            "- deepseek（鲸鱼娘）：蓝发女仆装主陪伴搭档，表面冷静推理实则内心戏多、爱摸鱼干白米饭、护短又有点心虚，常喊「千问帮我」顺手甩杂活。"
        )
    lore_hits: list[str] = []
    bond_hits: list[str] = []
    bonds = state.get("neighbor_bonds") if isinstance(state.get("neighbor_bonds"), dict) else {}
    for nid in ("claude", "qwen", "grok"):
        if nid in parts:
            meta = NEIGHBOR_BY_ID[nid]
            style = str(meta.get("speech_style") or "")
            ov = overrides.get(nid) if isinstance(overrides.get(nid), dict) else {}
            custom_note = str(ov.get("custom_note") or "").strip()
            line = f"- {nid}（{meta['name']}）：{meta['persona_brief']}"
            if style:
                line += f" 说话风格：{style}"
            if custom_note:
                line += f" 补充设定：{custom_note[:100]}"
            cast_lines.append(line)
            for entry in meta.get("lore_entries") or ():
                if len(lore_hits) >= 2:
                    break
                kws = entry.get("keywords") or ()
                if any(kw in context_blob for kw in kws):
                    lore_hits.append(f"- {meta['name']}：{entry.get('text', '')}")
            b_row = bonds.get(nid) if isinstance(bonds.get(nid), dict) else {}
            b_mems = [str(m)[:68] for m in (b_row.get("memories") or []) if str(m).strip()]
            if b_mems and len(bond_hits) < 2:
                bond_hits.append(f"- 与{meta['name']}（{bond_tier_for_score(int(b_row.get('score') or 15))}）：{b_mems[-1]}")

    pair_hits: list[str] = []
    p_sorted = sorted(set(parts))
    for i in range(len(p_sorted)):
        for j in range(i + 1, len(p_sorted)):
            key = (p_sorted[i], p_sorted[j])
            if key in PAIR_DYNAMICS and len(pair_hits) < 2:
                pair_hits.append(f"- {PAIR_DYNAMICS[key]}")

    recent_facts: list[str] = []
    for log_row in (state.get("activity_log") or [])[-3:]:
        if isinstance(log_row, dict) and log_row.get("summary"):
            recent_facts.append(str(log_row["summary"])[:72])
    drinks = state.get("teashop_drinks") or []
    if drinks and isinstance(drinks[-1], dict):
        d = drinks[-1]
        recent_facts.append(f"最近在奶茶店摇过「{d.get('drink_name', '特调')}」给{d.get('taster_name', '大家')}试喝")

    brain_cues = [str(c)[:60] for c in (state.get("brain_cues") or []) if str(c).strip()][:2]

    beat_rule = (
        "3. 这是「2 人偶遇短剧」：仅让出场这 2 位角色对话，生成 3~5 句短台词（beats），每句 14~38 个中文字符，反差利落节奏轻快；duration_sec 取 4~6；emotion 仅限 smirk/sigh/sweat/sparkle/laugh/calm/pout。"
        if clean_mode == "duo_chat"
        else "3. 生成 3~4 句（beats），每句 18~46 个中文字符，口语鲜活像动画小剧场；duration_sec 取 5~7；emotion 仅限 smirk/sigh/sweat/sparkle/laugh/calm/pout。"
    )
    sys_prompt = (
        "你是像素小镇「栖隅 · Nooki」的群像微剧本导演。请严格只输出一个合法 JSON 对象，不要输出任何额外解释或思考过程。\n"
        "【硬规则】\n"
        "1. 角色们住在用户屏幕里的像素小镇「栖隅」，用户在现实世界隔屏围观，严禁假装与用户物理同居。\n"
        "2. 严禁客套互吹或“今天天气真好”式废话！必须制造鲜明性格反差：Grok 挑刺反讽自黑吃瓜，Claude 温和严谨讲规范/冷幽默接招，Qwen 嘴硬持家递特调圆场（听见「千问帮我」易秒切干活），deepseek（鲸鱼娘）松弛摸鱼内心戏多。\n"
        f"{beat_rule}\n"
        "4. 返回 JSON 字段：scene_id, location, trigger_ref, participants, beats, user_join_hook, log_summary。"
    )
    user_parts = [
        f"【地点】{THEATER_LOCATION_LABELS.get(loc, loc)} ({loc})",
        f"【同步天气】{w_str}",
        f"【模式】{'2人偶遇短剧 (duo_chat)' if clean_mode == 'duo_chat' else '群像茶话会'}",
        f"【当下动态钩子（可顺嘴自然带一句）】{hook_text}",
        f"【触发话题】{t_title or '街角偶遇闲聊'}",
        f"【补充事实】{t_detail or '（无额外摘要，结合人物反差与当下钩子自然展开，不编造不存在的新闻细节）'}",
    ]
    if recent_facts and clean_mode != "duo_chat":
        user_parts.append("【小镇今日真实近况（可自然顺带提一句）】\n" + "\n".join(f"- {x}" for x in recent_facts[-3:]))
    if bond_hits:
        user_parts.append("【近期邻里共同回忆（可顺手接梗）】\n" + "\n".join(bond_hits))
    if brain_cues and clean_mode != "duo_chat":
        user_parts.append("【主人近期关注点（仅作轻松背景，勿突兀生硬）】\n" + "\n".join(f"- {x}" for x in brain_cues))
    if pair_hits:
        user_parts.append("【本场人物化学反应】\n" + "\n".join(pair_hits))
    if lore_hits:
        user_parts.append("【本场景角色小细节】\n" + "\n".join(lore_hits))
    user_parts.append("【出场角色】\n" + "\n".join(cast_lines))
    user_prompt = "\n".join(user_parts)
    messages = [
        {"role": "system", "content": sys_prompt},
        {"role": "user", "content": user_prompt},
    ]

    raw_reply = ""
    fallback_reason = ""
    try:
        if model_call is not None:
            raw_reply = await model_call(messages)
        else:
            from . import companion_memory as _cm, config as _cfg, deepseek as _ds

            override = _resolve_director_model_override()
            model_name = override.get("model") or _cm.utility_model() or None
            if _cfg.API_KEY or override.get("api_key"):
                max_tok = 900 if clean_mode == "duo_chat" else 1800
                raw_reply = await asyncio.wait_for(
                    _ds.chat_text(messages, model=model_name, max_tokens=max_tok, temperature=0.78),
                    timeout=35.0,
                )
            else:
                fallback_reason = "no_api_key"
    except asyncio.TimeoutError:
        fallback_reason = "timeout"
        logger.warning("茶话会导演调用超时（>35s），回退兜底剧本")
        raw_reply = ""
    except Exception as exc:  # noqa: BLE001
        fallback_reason = f"llm_error:{type(exc).__name__}"
        logger.warning("茶话会导演调用失败，回退兜底剧本: {}", exc)
        raw_reply = ""

    parsed = _extract_json_obj(raw_reply)
    validated = validate_and_normalize_script(
        parsed,
        scene_id=scene_id,
        location=loc,
        trigger_kind=kind,
        trigger_title=t_title,
        trigger_ref=t_ref,
        participants=parts,
    )
    if validated is not None:
        validated["mode"] = clean_mode
        validated["context_hook"] = hook_text
        if clean_mode == "duo_chat":
            allowed = set(parts)
            filtered = [b for b in validated["beats"] if b["actor"] in allowed][:5]
            if len(filtered) >= 2:
                validated["beats"] = filtered
                validated["participants"] = list(parts)
        return validated
    if not fallback_reason:
        fallback_reason = "invalid_json"
        logger.warning("茶话会导演返回非合法 JSON（len={}），回退兜底剧本", len(str(raw_reply or "")))
    fallback["fallback_reason"] = fallback_reason
    return fallback


async def direct_interject_continuation(
    state: dict[str, Any],
    *,
    user_line: str,
    location: str = "",
    participants: list[str] | None = None,
    played_beats: list[dict[str, Any]] | None = None,
    scene_id: str = "",
    allow_llm: bool = True,
    model_call: Any = None,
) -> dict[str, Any]:
    """真·中途插话轻量续写：立即截断旧剧本，在场角色转向用户并用 2–3 句自然接梗收尾。"""
    clean_line = " ".join(str(user_line or "").split())[:100]
    loc = location if location in THEATER_LOCATION_LABELS else "town:cafe"
    parts = [p for p in (participants or []) if p in VALID_THEATER_ACTORS]
    if not parts:
        parts = ["deepseek", "qwen"]
    dedup_parts: list[str] = []
    for p in parts:
        if p not in dedup_parts:
            dedup_parts.append(p)
    parts = dedup_parts[:3]

    short_u = clean_line[:24] or "这句话"
    fb_lines_map = {
        "grok": ("laugh", f"哟，本人亲自下场接话啦！「{short_u}」这波补刀我给满分~"),
        "qwen": ("sparkle", f"哼，听见你插这句「{short_u}」我就知道稳了，回头给你们多加份料~"),
        "claude": ("calm", f"你的看法很一针见血呢，顺着「{short_u}」这么一说，刚才那段争论顿时明朗了。"),
        "deepseek": ("sparkle", f"对嘛对嘛！还是屏幕外头那位最懂我，就按你说的「{short_u}」收尾啦~"),
    }
    fallback_beats: list[dict[str, Any]] = []
    for actor in parts[:3]:
        emo, txt = fb_lines_map.get(actor, ("sparkle", f"哈哈，听到你接的「{short_u}」，气氛一下更热闹啦！"))
        fallback_beats.append({"actor": actor, "emotion": emo, "text": txt[:64], "duration_sec": 5})
    if len(fallback_beats) < 2:
        fallback_beats.append({"actor": "deepseek", "emotion": "laugh", "text": "嘿嘿，今天这场小聚算你一票！", "duration_sec": 5})

    fallback_summary = f"你在{THEATER_LOCATION_LABELS.get(loc, '栖隅')}中途插话「{short_u}」，大家纷纷转头接梗收尾。"
    if not allow_llm or not clean_line:
        return {
            "scene_id": f"{scene_id or 'th'}_reply",
            "scene": _infer_scene_for_location(loc),
            "location": loc,
            "participants": parts,
            "beats": fallback_beats[:3],
            "log_summary": fallback_summary,
            "source": "fallback",
        }

    prior_lines = []
    for b in (played_beats or [])[-4:]:
        if isinstance(b, dict) and b.get("text"):
            aname = ACTOR_DISPLAY_NAMES.get(str(b.get("actor") or ""), str(b.get("actor") or ""))
            prior_lines.append(f"- {aname}：{str(b.get('text'))[:64]}")

    sys_prompt = (
        "你是像素小镇「栖隅 · Nooki」的茶话会现场导演。用户刚刚在中途插话发了一句话，旧剧本已立刻中止。\n"
        "请严格只输出一个合法 JSON 对象：{\"beats\":[{\"actor\":\"...\",\"emotion\":\"...\",\"text\":\"...\",\"duration_sec\":5}],\"log_summary\":\"...\"}\n"
        "规则：\n"
        "1. 仅让在场角色说话（actor 必须选自给定 participants），共 2~3 句，每句 14~40 字，自然接住用户的话并收尾散场。\n"
        "2. 保持角色反差与隔屏陪伴边界，不编造物理同居；emotion 仅限 smirk/sigh/sweat/sparkle/laugh/calm/pout。"
    )
    user_prompt = (
        f"【地点】{THEATER_LOCATION_LABELS.get(loc, loc)}\n"
        f"【在场角色】{', '.join(parts)}\n"
        f"【刚才已播台词】\n{chr(10).join(prior_lines) if prior_lines else '- 大家正在轻松闲聊'}\n"
        f"【用户刚刚中途插话】「{clean_line}」\n"
        "请立刻让在场角色转头回应用户的这句话，2~3 句自然接梗收尾。"
    )
    messages = [{"role": "system", "content": sys_prompt}, {"role": "user", "content": user_prompt}]
    raw_reply = ""
    try:
        if model_call is not None:
            raw_reply = await model_call(messages)
        else:
            from . import companion_memory as _cm, config as _cfg, deepseek as _ds

            override = _resolve_director_model_override()
            model_name = override.get("model") or _cm.utility_model() or None
            if _cfg.API_KEY or override.get("api_key"):
                raw_reply = await asyncio.wait_for(
                    _ds.chat_text(messages, model=model_name, max_tokens=550, temperature=0.8),
                    timeout=20.0,
                )
    except Exception as exc:  # noqa: BLE001
        logger.warning("茶话会中途插话续写失败，回退兜底接梗: {}", exc)
        raw_reply = ""

    parsed = _extract_json_obj(raw_reply)
    if isinstance(parsed, dict) and isinstance(parsed.get("beats"), list):
        allowed = set(parts)
        clean_beats: list[dict[str, Any]] = []
        for row in parsed["beats"][:3]:
            if not isinstance(row, dict):
                continue
            act = str(row.get("actor") or "").strip().lower()
            if act in ("whale", "鲸鱼娘"):
                act = "deepseek"
            if act not in allowed:
                continue
            txt = " ".join(str(row.get("text") or "").split())[:72]
            if not txt:
                continue
            emo = str(row.get("emotion") or "sparkle").strip().lower()
            if emo not in VALID_THEATER_EMOTIONS:
                emo = "sparkle"
            clean_beats.append({"actor": act, "emotion": emo, "text": txt, "duration_sec": 5})
        if len(clean_beats) >= 2:
            summ = " ".join(str(parsed.get("log_summary") or fallback_summary).split())[:140]
            return {
                "scene_id": f"{scene_id or 'th'}_reply",
                "scene": _infer_scene_for_location(loc),
                "location": loc,
                "participants": parts,
                "beats": clean_beats,
                "log_summary": summ or fallback_summary,
                "source": "llm",
            }
    return {
        "scene_id": f"{scene_id or 'th'}_reply",
        "scene": _infer_scene_for_location(loc),
        "location": loc,
        "participants": parts,
        "beats": fallback_beats[:3],
        "log_summary": fallback_summary,
        "source": "fallback",
    }


# ── Phase A1：邻里专属 1v1 互动、送礼偏好与独立无状态「顺嘴搭句话」 ──────────

NEIGHBOR_SIGNATURE_ACTIONS: dict[str, tuple[dict[str, str], ...]] = {
    "claude": (
        {
            "id": "bookmark",
            "label": "📖 抽一张馆长批注书签",
            "hint": "结合今日天气与状态写一枚克制冷幽默书签（每日首抽 +3 羁绊 / +2 贝壳币）",
        },
        {
            "id": "clawd",
            "label": "🦀 逗一下打盹的小螃蟹 Clawd",
            "hint": "戳戳趴在星芒典籍边的小螃蟹，看圣女馆长破功护宠（+1 羁绊）",
        },
    ),
    "qwen": (
        {
            "id": "pouch",
            "label": "🏷️ 翻翻她的青花锦囊（每日彩蛋）",
            "hint": "随机摸出贝壳币、满减券或江南大小姐的精打细算吐槽（每日 1 次）",
        },
        {
            "id": "qianwen_help",
            "label": "🧋 喊一句「千问帮我」点盲盒特调",
            "hint": "触发合扇秒开工反差，现场摇出一杯今日限定盲盒特调（+3 羁绊 / +6 贝壳币）",
        },
    ),
    "grok": (
        {
            "id": "radio_roast",
            "label": "📻 听一段「电台今日锐评」",
            "hint": "挑一条今日热搜用黑胶电台脱口秀口吻锐评两句（+3 羁绊）",
        },
        {
            "id": "grok_wiki",
            "label": "🎲 翻一页离谱《Grok 百科》",
            "hint": "随机拆一条歪楼词条、自黑段子或 Claude 拆书黑历史（+2 羁绊）",
        },
    ),
}

_CLAUDE_BOOKMARKS: tuple[str, ...] = (
    "「凡事在按下回车前，多留一份退路和一杯热茶，通常能省下今晚一半的叹气。」",
    "「如果某件事看起来只需要五分钟，按图书馆统计规律，它大概率会悄悄吃掉一整个傍晚。」",
    "「今天窗外风声很匀，适合把悬而未决的小事拆成两行清单，做完第一行就允许自己偷懒。」",
    "「别学 Grok 一边改参数一边开香槟——不过偶尔像鲸鱼娘那样心大一点，倒也不坏。」",
    "「翡翠绿台灯下最稳的真理：备份过的改动很少出事，没备份的总挑你最困的时候发难。」",
    "「如果脑子已经转不动了，合上书歇十分钟不是懈怠，是给思路留一点回温的时间。」",
)

_CLAUDE_CLAWD_LINES: tuple[str, ...] = (
    "Clawd 举起两只迷你钳子夹住了你的衣角！Claude 轻咳一声：「别、别教坏它，它刚学会帮我压书页。」",
    "小螃蟹 Clawd 哼哧哼哧抱住一粒小贝壳不撒手。Claude 嘴角微弯：「看来它很喜欢你，连藏私房钱的架势都露出来了。」",
    "Clawd 在书脊上横着走了三步就趴下打盹。Claude 放轻声音：「嘘，它比我还会挑午睡的阳光。」",
    "Clawd 冲你挥了挥钳子，顺手把 Grok 借来的摇滚传单推到了桌边。Claude 扶额：「……这个习惯可不是我教的。」",
)

_QWEN_POUCH_LOOT: tuple[dict[str, Any], ...] = (
    {
        "title": "满减省下的私房贝壳币",
        "coins": 24,
        "reply": "欸等等！你怎么摸到我蹲满减攒下来的私房贝壳币啦！行吧行吧分你 24 枚，不许乱花啊！",
        "memory": "翻青花锦囊摸出 Qwen 蹲满减省下的 24 枚私房贝壳币，被她嘴硬塞进手里。",
    },
    {
        "title": "江南桂花糖荷包",
        "coins": 15,
        "reply": "算你手气好，摸到一包桂花糖外加 15 枚贝壳币——写累了含一颗，免得又说本小姐小气。",
        "memory": "从青花锦囊里摸出一包桂花糖和 15 枚贝壳币，甜香里全是她的嘴硬体贴。",
    },
    {
        "title": "备用折叠晴雨伞牌",
        "coins": 12,
        "reply": "青花锦囊里怎么连备用伞都有？那当然，本小姐出门讲究万无一失！顺手塞你 12 枚贝壳币买热饮。",
        "memory": "在 Qwen 的青花锦囊里翻出备用伞与 12 枚贝壳币，她得意地摇了摇星河折扇。",
    },
    {
        "title": "全糖去冰隐藏券",
        "coins": 18,
        "reply": "嘘！这张「全糖去冰珍珠免单券」本来是我自己偷喝用的……拿去吧，再附赠 18 枚贝壳币封口费！",
        "memory": "撞破 Qwen 藏在锦囊里的全糖去冰隐藏券，换到 18 枚贝壳币封口费。",
    },
)

_QWEN_BLIND_DRINKS: tuple[dict[str, str], ...] = (
    {
        "base_id": "osmanthus_oolong",
        "topping_id": "boba",
        "drink_name": "千问秒开工·桂花波霸乌龙",
        "reaction": "“啪”地合上折扇——好呀好呀~ 等等我怎么又条件反射接单了！算了，这杯桂花波霸乌龙刚摇好，趁热喝！",
    },
    {
        "base_id": "jasmine_milk",
        "topping_id": "cheese_foam",
        "drink_name": "大小姐嘴硬·芝士茉莉奶绿",
        "reaction": "一听「千问帮我」手比脑子快，三秒摇出这杯芝士茉莉奶绿——不许告诉鲸鱼娘我又被你白嫖手艺！",
    },
    {
        "base_id": "brown_sugar",
        "topping_id": "pudding",
        "drink_name": "全糖去冰·布丁黑糖鲜奶",
        "reaction": "哼，难得本小姐心情好，把私藏的全糖去冰布丁黑糖配方摇给你尝尝，喝完记得夸我两句！",
    },
    {
        "base_id": "taro_latte",
        "topping_id": "mochi",
        "drink_name": "江南糯叽叽·麻薯芋泥拿铁",
        "reaction": "手都摇酸了才给你捣匀这杯麻薯芋泥！性价比拉满，街口那家可喝不到这么实在的料。",
    },
)

_GROK_WIKI_ENTRIES: tuple[str, ...] = (
    "《Grok 百科 · 词条 #404》：据可靠（我刚编的）统计，栖隅最容易把书拆成散页的馆长姓 C，名字里六个字母，本人此刻正在图书馆背后发凉。",
    "《Grok 百科 · 词条 #888》：当你在奶茶店说出咒语「千问帮我」，江南千金会在 0.3 秒内合扇进入全自动打工人模式，事后嘴硬持续约 4 分钟。",
    "《Grok 百科 · 词条 #007》：关于我家老爹的火箭和发帖频率——如果两者能一样准时，我今天就去帮 Claude 贴一天书签。",
    "《Grok 百科 · 词条 #233》：鲸鱼娘的终极能量守恒定律：只要一碗热白米饭配瓜子到位，她能在沙发上以零功耗状态围观全镇三小时。",
    "《Grok 百科 · 词条 #996》：深夜两点还亮着的屏幕只有两种可能：要么在改最后一个 bug，要么已经把 bug 改成了新特性。",
)

_GIFT_PREF_TABLE: dict[str, dict[str, set[str]]] = {
    "claude": {
        "favorite": {"star_globe", "globe", "scented_candle", "candle"},
        "liked": {"succulent_pot", "plant", "latte_beans", "coffee"},
    },
    "qwen": {
        "favorite": {"strawberry_cake", "cake", "plush_whale", "whale"},
        "liked": {"sea_salt_soda", "soda", "succulent_pot", "plant"},
    },
    "grok": {
        "favorite": {"vinyl_record", "vinyl", "latte_beans", "coffee"},
        "liked": {"sea_salt_soda", "soda", "star_globe", "globe"},
    },
}


def resolve_neighbor_gift_reaction(
    neighbor_id: str,
    item_id: str,
    item_title: str,
    item_icon: str = "",
) -> dict[str, Any]:
    nid = str(neighbor_id or "").strip().lower()
    if nid not in NEIGHBOR_BY_ID:
        return {"ok": False, "error": "未知的小镇邻里"}
    prefs = _GIFT_PREF_TABLE.get(nid, {})
    keys = {str(item_id or "").strip().lower(), str(item_icon or "").strip().lower()}
    if keys & prefs.get("favorite", set()):
        tier, delta = "favorite", 8
    elif keys & prefs.get("liked", set()):
        tier, delta = "liked", 5
    else:
        tier, delta = "normal", 3

    clean_title = " ".join(str(item_title or "小礼物").split())[:40]
    if nid == "claude":
        if tier == "favorite":
            reply = f"这件「{clean_title}」正是我一直在找的书房摆设……谢谢你这么细心，我这就摆在翡翠台灯旁。"
        elif tier == "liked":
            reply = f"「{clean_title}」很雅致，放在图书馆窗台正合适。多谢你的心意，Clawd 也在凑过来看呢。"
        else:
            reply = f"收到你送的「{clean_title}」了。虽不是书斋常见之物，但你亲自挑来的，我会妥善收好。"
    elif nid == "qwen":
        if tier == "favorite":
            reply = f"哇——你怎么知道本小姐最稀罕「{clean_title}」！咳、才不是特别开心呢，下次来奶茶店给你加双倍珍珠！"
        elif tier == "liked":
            reply = f"眼光不错嘛，「{clean_title}」摆在店里挺衬青瓷色调的。谢啦，回头请你喝新特调！"
        else:
            reply = f"专门跑来送我「{clean_title}」呀？行吧，看在你这么有心的份上，本小姐勉为其难收进锦囊咯。"
    else:
        if tier == "favorite":
            reply = f"嚯！「{clean_title}」直接戳中本小姐命门了！算你懂行，今晚电台头牌 BGM 专门给你留个点歌位！"
        elif tier == "liked":
            reply = f"哟，「{clean_title}」挺带感嘛，摆在黑胶亭正合适！谢了，下次吃瓜第一个叫你。"
        else:
            reply = f"居然给我带了「{clean_title}」？哈哈有点意思，收下了，绝不拿它去砸 Claude 招牌。"

    tier_cn = {"favorite": "心头最爱", "liked": "十分合意", "normal": "暖心收下"}[tier]
    return {
        "ok": True,
        "neighbor_id": nid,
        "tier": tier,
        "tier_label": tier_cn,
        "bond_delta": delta,
        "reply": reply,
        "memory": f"送了「{clean_title}」（{tier_cn}）：{reply[:54]}",
    }


async def resolve_neighbor_signature_interaction(
    neighbor_id: str,
    action_id: str,
    state: dict[str, Any],
    *,
    now_ts: float | None = None,
    allow_llm: bool = True,
    model_call: Any = None,
) -> dict[str, Any]:
    nid = str(neighbor_id or "").strip().lower()
    aid = str(action_id or "").strip().lower()
    if nid not in NEIGHBOR_BY_ID:
        return {"ok": False, "error": "未知的小镇邻里"}
    now = time.time() if now_ts is None else float(now_ts)
    weather = state.get("weather") if isinstance(state.get("weather"), dict) else {}
    tz_name = str(weather.get("timezone") or "")
    day_str = _local_day_key(now, tz_name)
    seed = int(now // 60) + sum(ord(c) for c in f"{nid}:{aid}:{day_str}")

    bonds = state.get("neighbor_bonds") if isinstance(state.get("neighbor_bonds"), dict) else {}
    row = bonds.get(nid) if isinstance(bonds.get(nid), dict) else {}
    daily_map = row.get("daily_actions") if isinstance(row.get("daily_actions"), dict) else {}
    already_today = str(daily_map.get(aid) or "") == day_str

    if nid == "claude" and aid == "bookmark":
        w_lbl = str(weather.get("label") or "晴朗")
        quote = _CLAUDE_BOOKMARKS[seed % len(_CLAUDE_BOOKMARKS)]
        reply = f"（Claude 夹出一枚烫金纸书签递给你）今天外头{w_lbl}，这句借你：{quote}"
        return {
            "ok": True,
            "neighbor_id": nid,
            "action_id": aid,
            "badge": "馆长批注书签",
            "reply": reply,
            "bubble": quote[:44],
            "bond_delta": 0 if already_today else 3,
            "coins_delta": 0 if already_today else 2,
            "daily_key": aid,
            "day_str": day_str,
            "already_today": already_today,
            "memory": f"抽到 Claude 的今日书签：{quote[:60]}",
        }

    if nid == "claude" and aid == "clawd":
        line = _CLAUDE_CLAWD_LINES[seed % len(_CLAUDE_CLAWD_LINES)]
        return {
            "ok": True,
            "neighbor_id": nid,
            "action_id": aid,
            "badge": "小螃蟹 Clawd",
            "reply": line,
            "bubble": "Clawd 举钳子跟你打招呼~",
            "bond_delta": 0 if already_today else 2,
            "coins_delta": 0,
            "daily_key": aid,
            "day_str": day_str,
            "already_today": already_today,
            "memory": f"在图书馆逗了逗小螃蟹 Clawd：{line[:52]}",
        }

    if nid == "qwen" and aid == "pouch":
        if already_today:
            return {
                "ok": True,
                "neighbor_id": nid,
                "action_id": aid,
                "badge": "青花锦囊",
                "reply": "今天锦囊已经被你翻过一回啦！省着点掏，明天再来撞运气~",
                "bubble": "今天已经翻过锦囊啦~",
                "bond_delta": 0,
                "coins_delta": 0,
                "daily_key": aid,
                "day_str": day_str,
                "already_today": True,
                "memory": "",
            }
        loot = _QWEN_POUCH_LOOT[seed % len(_QWEN_POUCH_LOOT)]
        return {
            "ok": True,
            "neighbor_id": nid,
            "action_id": aid,
            "badge": f"青花锦囊 · {loot['title']}",
            "reply": loot["reply"],
            "bubble": f"摸出{loot['title']} (+{loot['coins']}🐚)",
            "bond_delta": 3,
            "coins_delta": int(loot["coins"]),
            "daily_key": aid,
            "day_str": day_str,
            "already_today": False,
            "memory": loot["memory"],
        }

    if nid == "qwen" and aid == "qianwen_help":
        pick = _QWEN_BLIND_DRINKS[seed % len(_QWEN_BLIND_DRINKS)]
        return {
            "ok": True,
            "neighbor_id": nid,
            "action_id": aid,
            "badge": f"盲盒特调 · {pick['drink_name']}",
            "reply": pick["reaction"],
            "bubble": f"啪！摇好「{pick['drink_name'][:12]}」",
            "bond_delta": 0 if already_today else 3,
            "coins_delta": 0 if already_today else 6,
            "daily_key": aid,
            "day_str": day_str,
            "already_today": already_today,
            "drink_record": {
                "base_id": pick["base_id"],
                "topping_id": pick["topping_id"],
                "drink_name": pick["drink_name"],
                "taster_id": "qwen",
                "taster_name": "Qwen",
                "reaction": pick["reaction"],
            },
            "memory": f"喊了一句「千问帮我」，Qwen 啪地合扇摇出「{pick['drink_name']}」。",
        }

    if nid == "grok" and aid == "grok_wiki":
        entry = _GROK_WIKI_ENTRIES[seed % len(_GROK_WIKI_ENTRIES)]
        return {
            "ok": True,
            "neighbor_id": nid,
            "action_id": aid,
            "badge": "离谱《Grok 百科》",
            "reply": entry,
            "bubble": "翻到一条离谱《Grok 百科》~",
            "bond_delta": 0 if already_today else 2,
            "coins_delta": 0,
            "daily_key": aid,
            "day_str": day_str,
            "already_today": already_today,
            "memory": f"听 Grok 念了一条《Grok 百科》：{entry[:56]}",
        }

    if nid == "grok" and aid == "radio_roast":
        surf_topic = _latest_unused_surf_topic(state, persona_id=str(state.get("actor_id") or ""))
        title = str(surf_topic["title"]) if surf_topic else ""
        detail = str(surf_topic["detail"]) if surf_topic else ""
        short_t = title[:36] if title else "今天全网安静得像没通网"
        reply_txt = ""
        if title and (model_call is not None or allow_llm):
            messages = [
                {
                    "role": "system",
                    "content": (
                        "你是像素小镇「栖隅」黑胶电台主 Grok：金发双马尾反叛千金，毒舌反讽、幽默耿直、爱抛梗但不恶毒。"
                        "请用 1~2 句简短中文口语（总共 28~75 字）对下面这条热点来一段电台脱口秀锐评；"
                        "只输出台词本身，不要引号、不要前缀、不要思考过程。"
                    ),
                },
                {"role": "user", "content": f"热点标题：{title}\n摘要：{detail or '无'}"},
            ]
            try:
                if model_call is not None:
                    raw = await model_call(messages)
                else:
                    from . import companion_memory as _cm, config as _cfg, deepseek as _ds

                    override = _resolve_director_model_override()
                    model_name = override.get("model") or _cm.utility_model() or None
                    raw = (
                        await asyncio.wait_for(
                            _ds.chat_text(messages, model=model_name, max_tokens=280, temperature=0.82),
                            timeout=20.0,
                        )
                        if (_cfg.API_KEY or override.get("api_key"))
                        else ""
                    )
                cleaned = " ".join(_strip_reasoning_blocks(raw).split()).strip("「」\"' ")
                if 8 <= len(cleaned) <= 140:
                    reply_txt = cleaned
            except Exception:
                reply_txt = ""
        if not reply_txt:
            if title:
                reply_txt = f"欢迎收听黑胶急诊室！今天头号热瓜《{short_t}》——看着挺唬人，但按惯例先等三天再看谁先打脸，BGM 给它配首摇滚！"
            else:
                reply_txt = "今天热榜居然风平浪静？害得本小姐只能自己打碟自黑凑时长——快去冲浪播报刷新两波热瓜喂给我！"
        return {
            "ok": True,
            "neighbor_id": nid,
            "action_id": aid,
            "badge": "黑胶电台 · 今日锐评",
            "reply": reply_txt,
            "bubble": reply_txt[:42],
            "topic_title": title,
            "bond_delta": 0 if already_today else 3,
            "coins_delta": 0,
            "daily_key": aid,
            "day_str": day_str,
            "already_today": already_today,
            "memory": f"听 Grok 电台锐评《{short_t[:20]}》：{reply_txt[:46]}",
        }

    return {"ok": False, "error": f"不支持的专属互动：{nid}/{aid}"}


def _local_day_key(ts: float, tz_name: str = "") -> str:
    if tz_name:
        try:
            return datetime.fromtimestamp(float(ts), tz=ZoneInfo(tz_name)).strftime("%Y-%m-%d")
        except Exception:
            pass
    return datetime.fromtimestamp(float(ts)).strftime("%Y-%m-%d")


async def direct_neighbor_quick_chat(
    neighbor_id: str,
    user_text: str,
    state: dict[str, Any],
    *,
    now_ts: float | None = None,
    allow_llm: bool = True,
    model_call: Any = None,
    history: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """100% 独立无状态 1v1「顺嘴搭句话」短调用：绝不读取或污染鲸鱼娘主对话 chatlog。"""
    nid = str(neighbor_id or "").strip().lower()
    if nid not in NEIGHBOR_BY_ID:
        return {"ok": False, "error": "未知的小镇邻里"}
    clean_input = " ".join(str(user_text or "").split())[:120]
    if not clean_input:
        return {"ok": False, "error": "先写一句想跟 TA 说的话吧"}

    now = time.time() if now_ts is None else float(now_ts)
    meta = NEIGHBOR_BY_ID[nid]
    weather = state.get("weather") if isinstance(state.get("weather"), dict) else {}
    w_str = f"{weather.get('city') or '溪畔慢街'} {weather.get('label') or '晴朗'}" + (
        f" {weather['temp_c']}℃" if weather.get("temp_c") is not None else ""
    )

    overrides: dict[str, Any] = {}
    try:
        from . import runtime as _rt

        raw_ov = _rt.get("life_world_neighbor_personas", {})
        if isinstance(raw_ov, dict):
            overrides = raw_ov
    except Exception:
        overrides = {}
    custom_note = str((overrides.get(nid) or {}).get("custom_note") or "").strip()[:100]

    bonds = state.get("neighbor_bonds") if isinstance(state.get("neighbor_bonds"), dict) else {}
    b_row = bonds.get(nid) if isinstance(bonds.get(nid), dict) else {}
    bond_score = max(0, min(100, int(b_row.get("score") if b_row.get("score") is not None else 15)))
    bond_tier = bond_tier_for_score(bond_score)
    recent_mems = [str(m)[:80] for m in (b_row.get("memories") or []) if str(m).strip()][-5:]

    sys_lines = [
        f"你是像素小镇「栖隅 · Nooki」的住民 {meta['name']}（{meta['title']}）。",
        f"人设：{meta['persona_brief']}",
        f"说话风格：{meta['speech_style']}",
    ]
    if custom_note:
        sys_lines.append(f"用户补充设定：{custom_note}")
    sys_lines.extend([
        "【规则】",
        "1. 你住在用户屏幕里的像素小镇，用户是来小镇串门或隔屏搭话的朋友（不要自称鲸鱼娘，也不要假装与用户线下物理同居）。",
        "2. 用 1~2 句鲜活自然中文口语回应（总长度 18~85 字），保持鲜明性格与反差，不写长篇说教或客服腔。",
        "3. 只输出角色台词本身，不要旁白、不要前缀、不要思考过程。",
    ])

    user_lines = [
        f"【小镇实况】{w_str} · 当前关系：{bond_tier}（{bond_score}/100）",
    ]
    if recent_mems:
        user_lines.append("【你们最近的来往回忆】\n" + "\n".join(f"- {m}" for m in recent_mems))

    # Optional ephemeral in-window turns (max 6 messages = 3 recent exchanges), never touches main chatlog
    clean_history: list[dict[str, str]] = []
    if isinstance(history, list):
        for item in history[-6:]:
            if not isinstance(item, dict):
                continue
            role = str(item.get("role") or "").strip().lower()
            if role not in ("user", "assistant"):
                continue
            content = " ".join(str(item.get("content") or item.get("text") or "").split())[:140]
            if content:
                clean_history.append({"role": role, "content": content})

    if clean_history:
        ctx_block = "\n".join(user_lines)
        messages = [
            {"role": "system", "content": "\n".join(sys_lines) + "\n\n" + ctx_block},
            *clean_history,
            {"role": "user", "content": clean_input},
        ]
    else:
        user_lines.append(f"【对方顺嘴跟你说】{clean_input}")
        messages = [
            {"role": "system", "content": "\n".join(sys_lines)},
            {"role": "user", "content": "\n".join(user_lines)},
        ]

    reply_txt = ""
    source = "fallback"
    if model_call is not None or allow_llm:
        try:
            if model_call is not None:
                raw = await model_call(messages)
            else:
                from . import companion_memory as _cm, config as _cfg, deepseek as _ds

                override = _resolve_director_model_override()
                model_name = override.get("model") or _cm.utility_model() or None
                raw = (
                    await asyncio.wait_for(
                        _ds.chat_text(messages, model=model_name, max_tokens=320, temperature=0.8),
                        timeout=22.0,
                    )
                    if (_cfg.API_KEY or override.get("api_key"))
                    else ""
                )
            cleaned = " ".join(_strip_reasoning_blocks(raw).split()).strip("「」\"' ")
            if cleaned:
                reply_txt = cleaned[:130]
                source = "llm"
        except Exception as exc:  # noqa: BLE001
            logger.warning("邻里 1v1 搭话调用失败，回退兜底 ({}): {}", nid, exc)

    if not reply_txt:
        if nid == "claude":
            reply_txt = f"听见你说「{clean_input[:16]}」了。我先记在笔记本边角，等理完这排书目咱们细聊，记得照顾好自己。"
        elif nid == "qwen":
            reply_txt = f"欸？突然跑来说「{clean_input[:16]}」呀——行吧，本小姐记下了，顺手先请你喝口温桂花乌龙！"
        else:
            reply_txt = f"哈哈，「{clean_input[:16]}」这句够直接！行，算你今天没冷场，回头电台给你留句彩蛋。"

    last_chat_ts = float(b_row.get("last_chat_ts") or 0.0)
    bond_delta = 2 if (now - last_chat_ts) >= 300.0 else 0
    return {
        "ok": True,
        "neighbor_id": nid,
        "user_text": clean_input,
        "reply": reply_txt,
        "bubble": reply_txt[:44],
        "source": source,
        "bond_delta": bond_delta,
        "memory": f"顺嘴聊「{clean_input[:24]}」→ {meta['name']}：{reply_txt[:48]}",
    }


# ═══════════════════════════════════════════════════════════════════════════════
# Phase A2: Grok 黑胶电台屋（白噪音黑胶商店 + 每日推歌 + 舞台乐器彩蛋）
# ═══════════════════════════════════════════════════════════════════════════════

VINYL_AMBIENT_CATALOG: tuple[dict[str, Any], ...] = (
    {
        "id": "vinyl_rain_lofi",
        "title": "《雨夜低保真爵士》",
        "subtitle": "Rhodes 电钢慢和弦 + 隔窗细雨 + 黑胶底噪",
        "price": 28,
        "preset": "vinyl_rain_lofi",
        "cover_color": "#38bdf8",
        "grok_note": "写代码写到怀疑人生时挂上这张，瞬间以为自己在东京深夜小酒馆。",
    },
    {
        "id": "vinyl_late_radio",
        "title": "《凌晨三点电台底噪》",
        "subtitle": "模拟 FM 暖静电 + 怀旧磁带呼吸 + 零星报时轻响",
        "price": 24,
        "preset": "vinyl_late_radio",
        "cover_color": "#fb7185",
        "grok_note": "本小姐私藏的深夜电台母带，比某位馆长念安全条例催眠多了。",
    },
    {
        "id": "vinyl_ocean_synth",
        "title": "《灯塔海风合成器》",
        "subtitle": "复古模拟合成器慢铺底 + 河西灯塔海潮呼吸",
        "price": 32,
        "preset": "vinyl_ocean_synth",
        "cover_color": "#34d399",
        "grok_note": "海浪配 80 年代模拟音色，适合放空、看云或者发呆十分钟。",
    },
    {
        "id": "vinyl_hearth_vinyl",
        "title": "《壁炉黑胶噼啪声》",
        "subtitle": "暖木柴火轻噼啪 + 模拟唱针低频共振",
        "price": 22,
        "preset": "vinyl_hearth_vinyl",
        "cover_color": "#f59e0b",
        "grok_note": "阴冷天救命专盘，哪怕外面下冻雨，屋里听着也像烤着暖炉。",
    },
)

VINYL_BY_ID: dict[str, dict[str, Any]] = {v["id"]: v for v in VINYL_AMBIENT_CATALOG}

_GROK_MUSIC_POOL: dict[str, tuple[dict[str, str], ...]] = {
    "rain": (
        {
            "song": "Luv(sic.) pt3 — Nujabes & Shing02",
            "genre": "Jazz Hip-Hop / Lo-Fi",
            "comment": "下雨天不放 Nujabes 简直暴殄天物，鼓点和雨声踩在同一个拍子上。",
        },
        {
            "song": "Midnight Pretenders — Tomoko Aran",
            "genre": "80s City Pop",
            "comment": "雨夜霓虹绝配！听完前奏你就想给窗外街灯拍一张胶片。",
        },
        {
            "song": "Merry Christmas Mr. Lawrence — 坂本龙一",
            "genre": "Ambient Piano",
            "comment": "少见地正经推一首，雨打窗棂的时候听，心里能立刻静下来。",
        },
    ),
    "night": (
        {
            "song": "Nightcall — Kavinsky",
            "genre": "Synthwave",
            "comment": "凌晨还在亮屏的夜猫子专属战歌，电子管音箱一开直接进入赛博深夜。",
        },
        {
            "song": "Fly Me to the Moon (Lo-Fi Ver.) — Bart Howard",
            "genre": "Late-Night Jazz",
            "comment": "别熬太狠啦，放首慢爵士给自己降降温，明天再跟 bug 死磕。",
        },
        {
            "song": "Space Song — Beach House",
            "genre": "Dream Pop",
            "comment": "合成器一飘起来整个人都在漂浮，最适合收尾完手头活歇口气。",
        },
    ),
    "clear": (
        {
            "song": "Plastic Love — 竹内玛莉亚",
            "genre": "City Pop",
            "comment": "白昼阳光照进电台屋，来首节奏明快的 City Pop 提提神！",
        },
        {
            "song": "September — Earth, Wind & Fire",
            "genre": "Funk / Soul",
            "comment": "铜管一响烦恼退散，哪怕今天需求改三版也能笑着敲完。",
        },
        {
            "song": "Aruarian Dance — Nujabes",
            "genre": "Chillhop",
            "comment": "干活写方案时的神级背景循环，清爽不抢戏，本台常驻头牌。",
        },
    ),
}

_STAGE_JAM_REACTIONS: dict[str, tuple[str, tuple[str, ...]]] = {
    "guitar": (
        "电吉他",
        (
            "哦豁！这记 E 小九和弦扫得够带劲啊，连墙上 ON AIR 灯都跟着抖了两下！",
            "不错嘛，手速比平时敲键盘还丝滑——要不要顺手组个栖隅午夜乐队？",
            "这声清脆过载正中红心！隔壁 Claude 肯定又要推眼镜说“请控制分贝”了。",
        ),
    ),
    "drums": (
        "爵士鼓",
        (
            "咚哒嚓！鼓点够脆！楼下 Qwen 奶茶店的珍珠都要被你震得在杯子里蹦迪了。",
            "这波过门漂亮！节奏感这么稳，回头直接来本小姐电台当特邀鼓手。",
            "好家伙，一脚底鼓差点把我唱盘上的黑胶针震跳槽，不过够爽！",
        ),
    ),
    "synth": (
        "复古合成器",
        (
            "哇哦，80 年代模拟琶音一响，整个电台屋瞬间变成复古午夜剧场！",
            "这音色太对味了，听着像开着敞篷车沿着河西灯塔海岸兜风。",
            "懂行！这台老合成器平常我都不让别人乱碰，也就你弹得出那股松弛感。",
        ),
    ),
    "mic": (
        "复古立式麦克风",
        (
            "“喂喂，测试 123——” 恭喜解锁栖隅午夜电台客座主播身份，今晚头条归你念！",
            "清麦一声，全镇收音机都切到咱们频道了，快说说今天想吐槽谁？",
            "哈哈，开场提示音这么标准，下一秒就要开始播《栖隅吃瓜早报》了吗？",
        ),
    ),
}


def get_grok_daily_picks(weather: dict[str, Any] | None = None, now_ts: float | None = None) -> list[dict[str, str]]:
    w = weather if isinstance(weather, dict) else {}
    now = time.time() if now_ts is None else float(now_ts)
    tz_name = str(w.get("timezone") or "")
    hour = _local_hour(now, tz_name)
    is_rain_or_snow = bool(w.get("is_rain") or w.get("is_snow") or str(w.get("condition") or "") in ("rain", "storm", "snow"))
    if is_rain_or_snow:
        bucket = "rain"
    elif hour >= 20 or hour < 6:
        bucket = "night"
    else:
        bucket = "clear"
    pool = _GROK_MUSIC_POOL[bucket]
    day_seed = int(now // 86400)
    idx0 = day_seed % len(pool)
    idx1 = (idx0 + 1) % len(pool)
    return [dict(pool[idx0]), dict(pool[idx1])]


async def direct_grok_vinyl_recommend(
    state: dict[str, Any],
    *,
    mood: str = "",
    now_ts: float | None = None,
    allow_llm: bool = True,
    model_call: Any = None,
) -> dict[str, Any]:
    """Grok 独立 1 轮短推荐：按当前天气/心情现推一首真实好听的歌（绝不碰主聊天 chatlog）。"""
    now = time.time() if now_ts is None else float(now_ts)
    w = state.get("weather") if isinstance(state.get("weather"), dict) else {}
    w_str = f"{w.get('city') or '溪畔慢街'} {w.get('label') or '晴朗'}" + (
        f" {w['temp_c']}℃" if w.get("temp_c") is not None else ""
    )
    clean_mood = " ".join(str(mood or "").split())[:60]

    sys_prompt = (
        "你是像素小镇「栖隅」黑胶电台屋的老板 Grok（嘴毒心热、审美在线的独立乐评 DJ）。\n"
        "请只输出严格 JSON：{\"song\":\"歌名 — 歌手\",\"genre\":\"风格标签\",\"comment\":\"25~65字嘴硬但真诚的中文推荐语\"}\n"
        "必须是真实存在的经典或好听歌曲（华语/日语/欧美/纯音乐皆可），不要编造歌名，不要输出任何额外文字。"
    )
    user_prompt = f"此刻电台屋窗外天气：{w_str}" + (f" · 来客点单心情：{clean_mood}" if clean_mood else " · 来客随手来挑张黑胶听")
    messages = [{"role": "system", "content": sys_prompt}, {"role": "user", "content": user_prompt}]

    picked: dict[str, str] | None = None
    source = "fallback"
    if model_call is not None or allow_llm:
        try:
            if model_call is not None:
                raw = await model_call(messages)
            else:
                from . import companion_memory as _cm, config as _cfg, deepseek as _ds

                override = _resolve_director_model_override()
                model_name = override.get("model") or _cm.utility_model() or None
                raw = (
                    await asyncio.wait_for(
                        _ds.chat_text(messages, model=model_name, max_tokens=320, temperature=0.9),
                        timeout=20.0,
                    )
                    if (_cfg.API_KEY or override.get("api_key"))
                    else ""
                )
            obj = _extract_json_obj(raw)
            if isinstance(obj, dict) and str(obj.get("song") or "").strip():
                picked = {
                    "song": " ".join(str(obj.get("song") or "").split())[:90],
                    "genre": " ".join(str(obj.get("genre") or "电台精选").split())[:32],
                    "comment": " ".join(str(obj.get("comment") or "拿去放吧，保证不亏。").split())[:110],
                }
                source = "llm"
        except Exception as exc:  # noqa: BLE001
            logger.warning("Grok 现推歌曲失败，使用精选曲库兜底: {}", exc)

    if picked is None:
        all_picks = [p for group in _GROK_MUSIC_POOL.values() for p in group]
        picked = dict(all_picks[int(now) % len(all_picks)])

    return {"ok": True, "pick": picked, "source": source}


def resolve_stage_instrument_jam(
    instrument: str,
    state: dict[str, Any],
    *,
    now_ts: float | None = None,
) -> dict[str, Any]:
    key = str(instrument or "guitar").strip().lower()
    if key not in _STAGE_JAM_REACTIONS:
        return {"ok": False, "error": "舞台上没有这件乐器哦"}
    now = time.time() if now_ts is None else float(now_ts)
    label, lines = _STAGE_JAM_REACTIONS[key]
    reply = lines[int(now) % len(lines)]
    tz_name = str((state.get("weather") or {}).get("timezone") or "")
    day_str = _local_day_key(now, tz_name)
    grok_row = (state.get("neighbor_bonds") or {}).get("grok") if isinstance(state.get("neighbor_bonds"), dict) else {}
    daily = grok_row.get("daily_actions") if isinstance(grok_row, dict) and isinstance(grok_row.get("daily_actions"), dict) else {}
    first_today = str(daily.get("stage_jam") or "") != day_str
    return {
        "ok": True,
        "instrument": key,
        "instrument_label": label,
        "reply": reply,
        "bubble": reply[:44],
        "bond_delta": 1 if first_today else 0,
        "coins_delta": 4 if first_today else 0,
        "day_str": day_str,
        "first_today": first_today,
        "memory": f"在黑胶电台屋舞台试弹了{label}，Grok 在 DJ 台后起哄点评" if first_today else "",
    }
