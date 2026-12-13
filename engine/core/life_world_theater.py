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
import json
import re
import time
from typing import Any
from zoneinfo import ZoneInfo

from nonebot.log import logger

THEATER_DEFAULT_COOLDOWN_SEC = 7200.0  # 2 小时自动触发冷却门控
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
    "teashop:booths": "Qwen 奶茶店室内卡座",
    "town:bookstore": "溪畔独立书店",
    "library:reading_desk": "Claude 溪畔图书馆室内",
    "town:vinyl_kiosk": "街角黑胶电台亭",
    "town:board": "水鸟喷泉广场",
    "town:park": "曲溪篝火公园",
    "west:stargaze_deck": "河西灯塔观星露台",
    "west:picnic": "河西林间野餐草坪",
    "sandbox:free": "山谷自由领地",
}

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


def compute_neighbors_roster(state: dict[str, Any], now_ts: float) -> list[dict[str, Any]]:
    """0-Token 确定性邻里作息表：按时间、实时天气、公寓串门与茶话会现场决定 3 位首发邻里的去向。"""
    weather = state.get("weather") if isinstance(state.get("weather"), dict) else {}
    hour = _local_hour(now_ts, str(weather.get("timezone") or ""))
    is_rain = bool(weather.get("is_rain"))
    is_snow = bool(weather.get("is_snow") or weather.get("condition") == "snow")
    bad_weather = is_rain or is_snow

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

    # 0-Token 公寓串门轮值：主角清醒在家且白天/傍晚无茶话会时，每 3 小时最多 1 位邻居顺路来公寓做客
    home_visitor_id = ""
    if comp_scene == "home" and comp_activity != "resting" and 9 <= hour < 22 and not theater_active:
        visit_slot = int(float(now_ts) // 3600) % 9
        home_visitor_id = {1: "qwen", 4: "claude", 7: "grok"}.get(visit_slot, "")

    roster: list[dict[str, Any]] = []
    for meta in STARTER_NEIGHBORS:
        nid = meta["id"]
        scene = "town"
        loc = meta["home_location"]
        holding_prop = False
        status_text = ""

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
        elif nid == "claude":
            if bad_weather:
                loc = "town:bookstore" if hour < 16 else "town:cafe"
                holding_prop = True
                status_text = "听着雨声翻阅星芒典籍" if loc == "town:bookstore" else "躲进奶茶店卡座喝热茶看书"
            elif 7 <= hour < 11:
                loc = "town:bookstore"
                holding_prop = True
                status_text = "在溪畔图书馆整理新到的书目"
            elif 11 <= hour < 14:
                loc = "town:cafe"
                holding_prop = True
                status_text = "去 Qwen 奶茶店买杯桂花乌龙写随笔"
            elif 14 <= hour < 17:
                loc = "town:board" if hour % 2 == 0 else "town:bookstore"
                holding_prop = loc == "town:bookstore"
                status_text = "在水鸟喷泉旁散步透气" if loc == "town:board" else "在图书馆观雨窗边批注旧稿"
            elif 17 <= hour < 21:
                if hour >= 19:
                    scene = "west_peninsula"
                    loc = "west:stargaze_deck"
                    holding_prop = False
                    status_text = "去河西灯塔观星露台看晚霞与星象"
                else:
                    loc = "town:park"
                    holding_prop = False
                    status_text = "在曲溪公园散步理清思绪"
            else:
                loc = "town:neighbor_1"
                holding_prop = True
                status_text = "在青苔小屋廊灯下夜读"
        elif nid == "qwen":
            if bad_weather:
                loc = "town:cafe"
                holding_prop = True
                status_text = "摇着折扇备好热奶茶等大家避雨"
            elif 7 <= hour < 11:
                loc = "town:cafe"
                holding_prop = True
                status_text = "在奶茶店试调早茶奶盖"
            elif 11 <= hour < 14:
                loc = "town:shop" if hour % 2 == 0 else "town:board"
                holding_prop = True
                status_text = "巡街挑新茶点摆件" if loc == "town:shop" else "在水鸟广场摇扇散步"
            elif 14 <= hour < 17:
                if hour % 2 == 1:
                    scene = "west_peninsula"
                    loc = "west:picnic"
                    holding_prop = True
                    status_text = "去河西灯塔半岛吹海风找特调灵感"
                else:
                    loc = "town:cafe"
                    holding_prop = True
                    status_text = "在奶茶店研发午后限定特调"
            elif 17 <= hour < 21:
                loc = "town:cafe" if hour % 2 == 0 else "town:board"
                holding_prop = True
                status_text = "趁晚风在奶茶店摇几杯特调" if loc == "town:cafe" else "在水鸟广场摇扇乘凉"
            else:
                loc = "town:neighbor_2"
                holding_prop = False
                status_text = "回暖蜜小屋盘点今日茶单"
        elif nid == "grok":
            if bad_weather:
                loc = "town:cafe" if 11 <= hour < 21 else "town:vinyl_kiosk"
                holding_prop = True
                status_text = "躲雨顺便蹭杯奶茶吃热搜瓜" if loc == "town:cafe" else "雨夜在电台亭放摇滚黑胶"
            elif 7 <= hour < 11:
                loc = "town:bulletin"
                holding_prop = True
                status_text = "扛着 X 战斧在布告栏搜罗早间瓜"
            elif 11 <= hour < 14:
                loc = "town:vinyl_kiosk"
                holding_prop = True
                status_text = "在黑胶电台亭打碟顺便吐槽热榜"
            elif 14 <= hour < 17:
                if hour % 2 == 0:
                    scene = "sandbox"
                    loc = "sandbox:free"
                    holding_prop = True
                    sb_structs = [
                        s for s in (((state.get("sandbox") or {}).get("structures")) or [])
                        if isinstance(s, dict) and str(s.get("sid") or "") not in _DEFAULT_SANDBOX_SIDS
                    ]
                    newest_name = str(sb_structs[-1].get("name") or "") if sb_structs else ""
                    status_text = f"溜去山谷领地围观刚落成的「{newest_name}」" if newest_name else "溜去山谷领地围观新盖的建筑"
                else:
                    loc = "town:bookstore"
                    holding_prop = True
                    status_text = "溜去图书馆门口专逗 Claude"
            elif 17 <= hour < 21:
                loc = "town:cafe" if hour % 2 == 0 else "town:board"
                holding_prop = True
                status_text = "蹲在奶茶店吃瓜吐槽" if loc == "town:cafe" else "在喷泉广场边晃悠边刷热榜"
            else:
                loc = "town:park" if hour % 2 == 0 else "town:vinyl_kiosk"
                holding_prop = True
                status_text = "深夜篝火旁开毒舌脱口秀" if loc == "town:park" else "主持栖隅深夜黑胶电台"

        interior_scene = ""
        in_th = nid in theater_participants
        if in_th:
            if scene == "home":
                interior_scene = "home"
            elif scene == "teashop":
                interior_scene = "teashop"
            elif scene == "library":
                interior_scene = "library"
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
        bond_memories = [str(m)[:100] for m in (bond_row.get("memories") or []) if str(m).strip()][-4:]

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
        summary = f"在{loc_label}聊到热搜《{short_t}》，Grok 挑起吐槽被 Claude 认真提醒核实信源，鲸鱼娘在旁喝奶茶吃瓜。"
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
        "scene": "town",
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


def _extract_json_obj(raw: str) -> dict[str, Any] | None:
    txt = str(raw or "").strip()
    if not txt:
        return None
    fenced = re.search(r"```(?:json)?\s*(\{[\s\S]*?\})\s*```", txt, flags=re.IGNORECASE)
    if fenced:
        txt = fenced.group(1).strip()
    else:
        start = txt.find("{")
        end = txt.rfind("}")
        if start != -1 and end > start:
            txt = txt[start : end + 1]
    try:
        parsed = json.loads(txt)
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None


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
        "scene": "town",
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
    now_ts: float | None = None,
    allow_llm: bool = True,
    model_call: Any = None,
) -> dict[str, Any]:
    """单次 LLM 导演调用：1 次请求演完 3~4 句高反差群像微剧本（严禁多轮乒乓调用）。"""
    now = time.time() if now_ts is None else float(now_ts)
    day_compact = datetime.fromtimestamp(now).strftime("%Y%m%d")
    weather = state.get("weather") if isinstance(state.get("weather"), dict) else {}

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
    if len(parts) < 2:
        parts = ["grok", "claude", "deepseek"] if kind == "surf" else ["grok", "claude", "qwen", "deepseek"]
    if "deepseek" not in parts:
        parts.append("deepseek")

    scene_id = f"{loc.split(':')[-1]}_{kind}_{day_compact}_{int(now) % 10000:04d}"

    fallback = _fallback_script(
        scene_id=scene_id,
        location=loc,
        trigger_kind=kind,
        trigger_title=t_title,
        trigger_ref=t_ref,
        participants=parts,
        weather=weather,
    )

    if not allow_llm:
        fallback["fallback_reason"] = "llm_disabled"
        return fallback

    # Layered persona injection: concise core card + optional user custom note + max 2 conditional mini-lore snippets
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
    context_blob = f"{THEATER_LOCATION_LABELS.get(loc, loc)} {w_str} {kind} {t_title} {t_detail}"

    cast_lines = [
        "- deepseek（鲸鱼娘）：蓝发女仆装主陪伴搭档，表面冷静推理实则内心戏多、爱摸鱼干白米饭、护短又有点心虚，常喊「千问帮我」顺手甩杂活。"
    ]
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

    sys_prompt = (
        "你是像素小镇「栖隅 · Nooki」的群像微剧本导演。请严格只输出一个合法 JSON 对象，不要输出任何额外解释或思考过程。\n"
        "【硬规则】\n"
        "1. 角色们住在用户屏幕里的像素小镇「栖隅」，用户在现实世界隔屏围观，严禁假装与用户物理同居。\n"
        "2. 严禁客套互吹或“今天天气真好”式废话！必须制造鲜明性格反差：Grok 挑刺反讽自黑吃瓜，Claude 温和严谨讲规范/冷幽默接招，Qwen 嘴硬持家递特调圆场（听见「千问帮我」易秒切干活），deepseek（鲸鱼娘）松弛摸鱼内心戏多。\n"
        "3. 生成 3~4 句（beats），每句 18~46 个中文字符，口语鲜活像动画小剧场；duration_sec 取 5~7；emotion 仅限 smirk/sigh/sweat/sparkle/laugh/calm/pout。\n"
        "4. 返回 JSON 字段：scene_id, location, trigger_ref, participants, beats, user_join_hook, log_summary。"
    )
    user_parts = [
        f"【地点】{THEATER_LOCATION_LABELS.get(loc, loc)} ({loc})",
        f"【同步天气】{w_str}",
        f"【触发类型】{kind}",
        f"【触发话题】{t_title or '街角闲聊'}",
        f"【补充事实】{t_detail or '（无额外摘要，结合人物反差与近况自然展开，不编造不存在的新闻细节）'}",
    ]
    if recent_facts:
        user_parts.append("【小镇今日真实近况（可自然顺带提一句）】\n" + "\n".join(f"- {x}" for x in recent_facts[-3:]))
    if bond_hits:
        user_parts.append("【近期邻里共同回忆（可顺手接梗）】\n" + "\n".join(bond_hits))
    if brain_cues:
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
                raw_reply = await asyncio.wait_for(
                    _ds.chat_text(messages, model=model_name, max_tokens=900, temperature=0.78),
                    timeout=25.0,
                )
            else:
                fallback_reason = "no_api_key"
    except asyncio.TimeoutError:
        fallback_reason = "timeout"
        logger.warning("茶话会导演调用超时（>25s），回退兜底剧本")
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
        return validated
    if not fallback_reason:
        fallback_reason = "invalid_json"
        logger.warning("茶话会导演返回非合法 JSON（len={}），回退兜底剧本", len(str(raw_reply or "")))
    fallback["fallback_reason"] = fallback_reason
    return fallback
