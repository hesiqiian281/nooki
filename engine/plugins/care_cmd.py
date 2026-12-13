"""事件驱动关心（规范 G）：命中条件才说话，不随机。

和「主动冒泡」的区别：冒泡是到点随口搭一句，这里是**有一件具体的事**才开口
（明天有早课 / 明天降温下雨 / 倒计时快到了 / 三天没聊）。

判定在 `core/care.py` 的纯函数 `decide()` 里；这个文件只干四件事：
1. 定时（默认每 30 分钟）攒数据：课表（clock.sched_for 读 data/proactive.json）、
   天气（weather.fetch）、倒计时（countdown.items）、上次聊天时间（chatlog）；
2. 让模型**按这个人设**把事实说成一句人话 —— 思路照着 plugins/proactive.py 的
   `_compose()` 抄一份简化版（那是共享文件，不许改，所以这里自己写）；
3. 真的发出去：**只发私聊**（群里主动说话要谨慎）+ 守 PROACTIVE_QUIET 静默时段；
4. 记「今天这条规则发过了」，保证同一条规则同一天只发一次。

模型挂了也有兜底：直接发 core/care.py 里写好的模板句，不会因为接口失败就哑火。
"""
import re
import time
from datetime import datetime

from nonebot import get_bots
from nonebot.log import logger

from core import care, chatlog, clock, config, countdown, deepseek, dialog, jsonstore, memes, memory
from core import personas, prompt, relation, runtime, schedule, scheduler, send, usage, weather
from core import reply as reply_mod
from core.feature import ORDER_COMMAND, Setting, feature

STORE = config.DATA_DIR / "care.json"

# 规则键 -> runtime 里的实时开关键（控制台/QQ 指令改的都是它，立刻生效）
RULE_RUNTIME = {
    "early_class": "care_early_class",
    "weather": "care_weather",
    "countdown": "care_countdown",
    "silent": "care_silent",
}

# "<会话>|<规则>" -> "YYYY-MM-DD"（最后发出去的那天）
_sent: dict = {}
_last_run = 0.0


# --------------------------- 存档 ---------------------------
def _load() -> None:
    global _sent
    raw = jsonstore.load(STORE, {})
    _sent = dict(raw.get("sent") or {}) if isinstance(raw, dict) else {}
    logger.info("事件关心已加载：{} 条发送记录", len(_sent))


def reload() -> None:
    """备份恢复后重新读取事件关心的去重记录。"""
    _load()


def _save() -> None:
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(STORE, {"sent": _sent}, indent=2)
    except Exception as e:  # noqa: BLE001
        logger.warning("事件关心存档失败: {}", e)


def _prune(today: str) -> None:
    """清掉 30 天前的记录：留着没用，还能防止文件无限长。"""
    cut = (datetime.strptime(today, "%Y-%m-%d").date().toordinal() - 30)
    for k, day in list(_sent.items()):
        try:
            if datetime.strptime(str(day), "%Y-%m-%d").date().toordinal() < cut:
                _sent.pop(k, None)
        except ValueError:
            _sent.pop(k, None)


def _sent_today(scope: str, today: str) -> set:
    """这个会话**今天**已经发过的规则键。去重全靠它。"""
    pre = scope + "|"
    return {k[len(pre):] for k, v in _sent.items() if k.startswith(pre) and v == today}


def _mark_sent(scope: str, rule: str, today: str) -> None:
    _sent[scope + "|" + rule] = today


# --------------------------- 设置读取 ---------------------------
def _num(key: str, default):
    """读一个数字设置，坏值一律回落默认（设置写错了不能把定时任务搞崩）。"""
    try:
        v = FEATURE.setting(key)
        f = float(v)
        return int(f) if f.is_integer() else f
    except Exception:  # noqa: BLE001
        return default


def _enabled() -> bool:
    try:
        return bool(FEATURE.setting("ENABLED"))
    except Exception:  # noqa: BLE001
        return False


def _rule_flags() -> dict:
    """{规则键: 开关}。Setting.read() 已经会先看 runtime 再看 .env，这里别再读一遍。"""
    return {k: bool(FEATURE.setting(k.upper())) for k in care.RULE_KEYS}


def _targets() -> list:
    """发给谁 —— 只有私聊。留空就用主动冒泡的私聊名单，再不行用管理员。"""
    raw = str(FEATURE.setting("TARGETS") or "")
    fallback = list(config.PROACTIVE_USERS) or sorted(config.BOT_ADMINS)
    return care.private_targets(raw, fallback)


# --------------------------- 攒数据 ---------------------------
def _last_chat(scope: str) -> float:
    """上次聊天时间戳。

    chatlog 没有公开的「最后时间」接口，这里只**读**它内部那份缓存 ——
    不去改 core/chatlog.py（共享文件，改了容易跟别人撞车）。
    """
    try:
        slot = chatlog._slot(scope)
    except Exception:  # noqa: BLE001
        return 0.0
    ts = float(slot.get("updated") or 0)
    msgs = slot.get("messages") or []
    if msgs and isinstance(msgs[-1], dict):
        ts = max(ts, float(msgs[-1].get("ts") or 0))
    return ts


async def _weather() -> dict:
    try:
        return await weather.fetch()
    except Exception as e:  # noqa: BLE001
        logger.debug("事件关心取天气失败（本轮跳过天气规则）: {}", e)
        return {}


# --------------------------- 生成 + 发送 ---------------------------
_TASK = (
    "你要主动给一位 QQ 好友发一条**关心**的消息。\n"
    "这次要说的事：{brief}\n"
    "要求：\n"
    "- 一到两句话，像真人随手说的，别像系统通知，别罗列\n"
    "- 可以自然带上你记得的事和他那边的作息，但**不许编造**上面没给的事实\n"
    "- 只输出消息本身：不要引号、不要 Markdown、不要解释\n"
    "- 想发个表情包就在末尾单独写 [表情: 标签]，不想发就不写"
)

_WEEK = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]


async def _compose(scope: str, uid: str, hit: dict) -> str:
    """让模型按人设把「事实」说成人话；生成不出来返回空串（调用方用模板兜底）。"""
    now = datetime.now()
    who = personas.scope_name(scope)

    history = []
    try:
        history = dialog.safe_recent(scope, 6)
    except Exception:  # noqa: BLE001
        pass

    extra = []
    try:
        extra.append(clock.context(uid))
    except Exception as e:  # noqa: BLE001
        logger.debug("关心取时间/课表失败: {}", e)
    try:
        blk = relation.context(scope, who, uid)
        if blk:
            extra.append(blk)
    except Exception as e:  # noqa: BLE001
        logger.debug("关心取关系失败: {}", e)
    try:
        blk = countdown.context(scope)
        if blk:
            extra.append(blk)
    except Exception as e:  # noqa: BLE001
        logger.debug("关心取倒计时失败: {}", e)

    mem = ""
    try:
        mem = memory.context(scope, hit.get("brief") or "", limit=5, persona=who)
    except Exception as e:  # noqa: BLE001
        logger.debug("关心取记忆失败: {}", e)

    system = prompt.system_prompt(mem, "\n".join(x for x in extra if x), scope=scope)
    system += ("\n\n现在是 " + now.strftime("%Y-%m-%d %H:%M") + " "
               + _WEEK[now.weekday()] + "。\n"
               + _TASK.replace("{brief}", hit.get("brief") or hit.get("text") or ""))

    messages = [{"role": "system", "content": system}]
    if history:
        messages.append({"role": "system", "content": "（以下是你们最近聊过的内容，可以接上，也可以不提）"})
        messages.extend(history)
    messages.append({"role": "user", "content": "现在，说一句吧。"})
    # 这个模型先出 reasoning，max_tokens 给小了正文会被挤成空串（踩过）
    for budget in (1400, 2000):
        try:
            text = await deepseek.chat_text(messages, max_tokens=budget, temperature=1.0)
        except Exception as e:  # noqa: BLE001
            logger.warning("关心生成失败（会用模板兜底）: {}", e)
            return ""
        text = (text or "").strip()
        if text:
            return text
        logger.warning("关心生成空文本（max_tokens={}），提高预算重试", budget)
    return ""


async def _deliver(bot, scope: str, hit: dict) -> bool:
    """真的发出去。返回是否发成功（失败就不记「今天发过」，下轮还能再试）。"""
    uid = scope.split(":", 1)[1]
    try:
        text = await _compose(scope, uid, hit)
    except Exception as e:  # noqa: BLE001
        logger.warning("关心生成内容出错（用模板兜底）: {}", e)
        text = ""
    raw = text or hit["text"]
    clean, actions = reply_mod.parse(raw)
    delivered = False
    try:
        if not clean and not actions:
            clean = hit["text"]
        if clean:
            await bot.send_private_msg(user_id=int(uid), message=send.qq_text(clean))
            delivered = True
            _remember_delivery(scope, clean, kind="care")
        for act, arg in actions[:1]:
            if act != "sticker":
                continue
            path = memes.pick(arg or None)
            if path:
                await bot.send_private_msg(user_id=int(uid), message=send.image_segment(path))
                delivered = True
                label = "「" + arg + "」" if arg else ""
                _remember_delivery(scope, "（发出了一张" + label + "表情包）",
                                   kind="sticker")
    except Exception as e:  # noqa: BLE001
        logger.warning("关心发送失败 {}: {}", scope, e)
        return delivered
    logger.info("事件关心 -> {} [{}] {}: {}", scope, hit["rule"], hit["title"], clean[:60])
    return delivered


def _remember_delivery(scope: str, text: str, *, kind: str) -> None:
    try:
        chatlog.append(scope, "assistant", text, kind=kind, defer=True)
    except Exception as e:  # noqa: BLE001
        logger.warning("关心消息已发出，但写入对话记录失败 [{}]: {}", scope, e)


# --------------------------- 定时检查 ---------------------------
async def check_all(now: datetime | None = None) -> int:
    """跑一轮检查，返回发出去的条数。

    为什么不用 scheduler.every 的固定间隔：那玩意注册时就把秒数定死了，
    控制台改「检查间隔」得重启才生效。这里用固定 60 秒的心跳 + 自己算间隔，
    改完立刻生效（和 runtime_key 的承诺保持一致）。
    """
    global _last_run
    if not _enabled():
        return 0
    interval = max(5, int(_num("INTERVAL_MIN", 30))) * 60
    now_ts = time.time()
    if _last_run and now_ts - _last_run < interval:
        return 0
    _last_run = now_ts

    now = now or datetime.now()
    # 静默时段绝不主动发（和冒泡共用同一个设置，用户只需要理解一次）
    if schedule.in_range(config.PROACTIVE_QUIET, now):
        logger.debug("事件关心跳过：静默时段 {}", config.PROACTIVE_QUIET)
        return 0
    try:
        if usage.over_budget():
            logger.info("事件关心跳过：今天 token 额度已用完")
            return 0
    except Exception:  # noqa: BLE001
        pass

    targets = _targets()
    if not targets:
        return 0
    bots = get_bots()
    if not bots:
        return 0
    bot = next(iter(bots.values()))

    today = now.date().isoformat()
    wx = await _weather()
    flags = _rule_flags()
    silent_days = int(_num("SILENT_DAYS", 3))
    cd_days = int(_num("COUNTDOWN_DAYS", 3))
    per_tick = max(1, int(_num("PER_TICK", 1)))

    sent_n = 0
    for scope in targets:
        uid = scope.split(":", 1)[1]
        try:
            hits = care.decide(
                now=now,
                sched=clock.sched_for(uid),
                weather=wx,
                countdowns=countdown.items(scope),
                last_chat_ts=_last_chat(scope),
                sent=_sent_today(scope, today),
                enabled=flags,
                silent_days=silent_days,
                countdown_days=cd_days,
            )
        except Exception as e:  # noqa: BLE001
            logger.warning("事件关心判定出错 {}: {}", scope, e)
            continue
        # 一次最多说几件：连着发三条会很像机器人播报，宁可下一轮再说
        for hit in hits[:per_tick]:
            if await _deliver(bot, scope, hit):
                _mark_sent(scope, hit["rule"], today)
                sent_n += 1
        for hit in hits[per_tick:]:
            logger.debug("关心本轮先不说（超过 PER_TICK）: {} {}", scope, hit["rule"])
    _prune(today)
    _save()
    return sent_n


_load()
scheduler.every(60, check_all, delay=180, name="事件关心检查")


# --------------------------- 指令 ---------------------------
def _match(event):
    """认哪些话。只认这几种，别的都让给别人（认了就 stop_propagation，抢错很致命）。"""
    t = (event.get_plaintext() or "").strip()
    if not t:
        return None
    if t in ("关心", "关心状态", "关心规则", "关心设置"):
        return ("status", "")
    if t in ("关心开", "开启关心", "关心总开关 开"):
        return ("on", "")
    if t in ("关心关", "关闭关心", "关心总开关 关"):
        return ("off", "")
    m = re.match(r"^关心\s*(早课|天气|倒计时|好久没聊)\s*(开|关|打开|关闭|on|off)?$", t, re.I)
    if m:
        return ("rule", (m.group(1), (m.group(2) or "切换").lower()))
    return None


RULE_ALIAS = {
    "早课": "early_class", "天气": "weather",
    "倒计时": "countdown", "好久没聊": "silent",
}


HELP = (
    "💗 事件关心（只在私聊发，命中才算，同一条规则一天最多一次）：\n"
    "· 明天有早课 → 今晚提醒早点睡\n"
    "· 明天降温/下雨 → 提醒带伞、加衣\n"
    "· 倒计时 3 天内 → 提一句\n"
    "· 三天没聊 → 主动关心一句\n"
    "· 关心 / 关心状态（看开关）\n"
    "· 关心关 / 关心开（总开关，管理员）\n"
    "· 关心 天气 关（单条规则开关，管理员）"
)


FEATURE = feature(
    "care",
    title="事件关心",
    order=ORDER_COMMAND,
    help="关心状态 / 关心关 / 关心开 / 关心 天气 关",
    guard=lambda event: _match(event) is not None,
    settings=[
        Setting("ENABLED", "bool", True, "总开关（也能在 QQ 里发「关心关」）",
                runtime_key="care_on"),
        Setting("EARLY_CLASS", "bool", True, "明天有早课 → 今晚提醒",
                runtime_key="care_early_class"),
        Setting("WEATHER", "bool", True, "明天降温/下雨 → 提醒带伞加衣",
                runtime_key="care_weather"),
        Setting("COUNTDOWN", "bool", True, "倒计时快到了 → 提一句",
                runtime_key="care_countdown"),
        Setting("SILENT", "bool", True, "好久没聊 → 主动关心一句",
                runtime_key="care_silent"),
        Setting("SILENT_DAYS", "number", 3, "多少天没聊算「好久」（天）",
                runtime_key="care_silent_days"),
        Setting("COUNTDOWN_DAYS", "number", 3, "提前几天提倒计时（天）",
                runtime_key="care_countdown_days"),
        Setting("INTERVAL_MIN", "number", 30, "多久检查一次（分钟）",
                runtime_key="care_interval"),
        Setting("PER_TICK", "number", 1, "一次最多说几件（防刷屏）",
                runtime_key="care_per_tick"),
        Setting("TARGETS", "text", "", "发给谁（private:QQ，逗号分隔；留空=冒泡私聊名单/管理员）",
                runtime_key="care_targets"),
    ],
)


@FEATURE.on_state
def snapshot() -> dict:
    today = datetime.now().date().isoformat()
    flags = _rule_flags()
    rows = [
        ["总开关", "开" if _enabled() else "关"],
        ["检查间隔", str(int(_num("INTERVAL_MIN", 30))) + " 分钟"],
        ["静默时段", config.PROACTIVE_QUIET],
        ["目标", "、".join(_targets()) or "（空，谁都不发）"],
    ]
    for k in care.RULE_KEYS:
        rows.append([care.TITLES[k], "开" if flags.get(k) else "关"])
    lists = []
    today_sent = sorted(k for k, v in _sent.items() if v == today)
    if today_sent:
        lists.append(["今天已发", [
            k.split("|", 1)[0] + " · " + care.TITLES.get(k.split("|", 1)[1], "?")
            for k in today_sent
        ]])
    return {"rows": rows, "lists": lists}


@FEATURE.on_message
async def handle(ctx) -> None:
    action, arg = _match(ctx.event) or (None, None)
    uid = ctx.user_id
    is_admin = uid in config.BOT_ADMINS

    if action == "status":
        lines = ["💗 事件关心", "· 总开关：" + ("开" if _enabled() else "关"),
                 "· 检查间隔：" + str(int(_num("INTERVAL_MIN", 30))) + " 分钟",
                 "· 静默时段：" + config.PROACTIVE_QUIET,
                 "· 规则："]
        flags = _rule_flags()
        for k in care.RULE_KEYS:
            lines.append("  · " + care.TITLES[k] + "：" + ("开" if flags.get(k) else "关")
                         + "（" + care.DESCS[k] + "）")
        # 目标名单是「谁会被主动打扰」，群里发出来等于把别人的 QQ 摊给一屋子人
        if not ctx.is_group:
            lines.append("· 发给：" + ("、".join(_targets()) or "（空）"))
        today = datetime.now().date().isoformat()
        done = sorted(k.split("|", 1)[0] + "·" + care.TITLES.get(k.split("|", 1)[1], "?")
                      for k, v in _sent.items() if v == today)
        lines.append("· 今天已发：" + ("、".join(done) if done else "还没有"))
        lines.append("")
        lines.append(HELP)
        await ctx.finish("\n".join(lines))

    if action in ("on", "off", "rule"):
        if not is_admin:
            await ctx.finish("🙅 这个只有管理员能改。")
        if action == "on":
            runtime.put("care_on", True)
            await ctx.finish("💗 事件关心：已开启（静默时段 " + config.PROACTIVE_QUIET
                             + " 内不会发，只在私聊发）。")
        if action == "off":
            runtime.put("care_on", False)
            await ctx.finish("🔇 事件关心：已关闭。你发消息我还是照常回。")
        name, word = arg
        key = RULE_ALIAS.get(name)
        if key is None:
            await ctx.finish("没认出来这条规则，能改的是：早课 / 天气 / 倒计时 / 好久没聊。")
        cur = bool(_rule_flags().get(key))
        value = (not cur) if word in ("切换", "") else word in ("开", "打开", "on")
        runtime.put(RULE_RUNTIME[key], value)
        await ctx.finish("💗 「" + care.TITLES[key] + "」：" + ("开" if value else "关")
                         + "\n（想知道现在什么样，发「关心状态」）")
