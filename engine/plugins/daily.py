"""每日早报、睡前提醒、天气预警。

三个定时任务（时间在 .env 改，也能用指令开关）：

    早报   每天早上 DAILY_BRIEF_TIME 推：天气 + 今天几节课 + 没做完的待办
    睡前   每晚 SLEEP_REMIND_TIME 提醒睡觉，并告诉你明天第一节课几点
    预警   降水概率超阈值 / 气温骤降时主动提一句（每天最多一次）

指令：早报 / 睡前提醒 / 天气预警（预览一次），以及 早报 开 / 早报 关。
开关走 core.runtime 覆盖层，改了立刻生效、重启不丢（.env 里是默认值）。
"""
from datetime import datetime, timedelta

from nonebot import get_bots
from nonebot.log import logger

from core import clock, config, jsonstore, reminders, runtime, scheduler, send, todos, weather
from core.feature import ORDER_SPECIFIC, Setting, feature

STATE = config.DATA_DIR / "daily.json"
_state = {}


def _load() -> None:
    global _state
    raw = jsonstore.load(STATE, {})
    _state = raw if isinstance(raw, dict) else {}


def reload() -> None:
    """备份恢复后重新读取早报/睡前提醒状态。"""
    _load()


def _save() -> None:
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(STATE, _state, indent=2)
    except Exception as e:  # noqa: BLE001
        logger.warning("daily 状态保存失败: {}", e)


# 运行时开关：走 Setting（先看 runtime 覆盖，再回落 .env），
# 这样 QQ 指令和控制台改的是同一个地方，不会各写各的。
def brief_on() -> bool:
    return bool(FEATURE.setting("BRIEF_ENABLED"))


def sleep_on() -> bool:
    return bool(FEATURE.setting("SLEEP_ENABLED"))


def alert_on() -> bool:
    return bool(FEATURE.setting("ALERT_ENABLED"))


def _targets() -> list:
    """发给谁。三种写法都要认：

        DAILY_TARGETS=["private:123", "group:456"]   .env 里配的
        回落 PROACTIVE_USERS=["123"]                  → "private:123"
        ("private", "123") 这种**元组**也要认

    ⚠️ 这里踩过一个天天报错的坑：原来写 `t if ":" in t else "private:" + t`，
    而 `":" in ("private", "123")` 是**成员判断**（永远 False），
    于是走 `"private:" + 元组` → TypeError。DAILY_TARGETS 默认是空的，
    所以**早报/睡前提醒/天气预警三个功能全哑**（每 30 秒报一次错，日志里 14 条）。
    """
    raw = list(config.DAILY_TARGETS or [])
    if not raw:
        raw = [("private", str(u)) for u in config.PROACTIVE_USERS]
    out = []
    for t in raw:
        if isinstance(t, (tuple, list)) and len(t) >= 2:
            out.append(str(t[0]) + ":" + str(t[1]))
        else:
            s = str(t).strip()
            if s:
                out.append(s if ":" in s else "private:" + s)
    return out


def _uid_of(scope: str) -> str:
    return scope.partition(":")[2]


async def _send(scope: str, text: str) -> None:
    bots = get_bots()
    if not bots:
        return
    bot = next(iter(bots.values()))
    kind, _, tid = scope.partition(":")
    try:
        if kind == "group":
            await bot.send_group_msg(group_id=int(tid), message=send.qq_text(text))
        else:
            await bot.send_private_msg(user_id=int(tid), message=send.qq_text(text))
    except Exception as e:  # noqa: BLE001
        logger.warning("发消息失败 {}: {}", scope, e)


# --------------------------- 内容 ---------------------------
async def brief_text(uid: str) -> str:
    lines = ["☀️ 早上好！" + clock.now_text()]
    w = await weather.fetch()
    if w:
        lines.append("🌤 " + weather.describe(w))
        if (w.get("rain") or 0) >= 50:
            lines.append("☔ 今天降水概率 " + str(w["rain"]) + "%，记得带伞")
    today = clock.day_text(uid, datetime.now(), "今天")
    lines.append("📚 " + (today if today else "今天没课，可以睡到自然醒"))
    mine = todos.items("private:" + uid)
    if mine:
        lines.append("📝 待办 " + str(len(mine)) + " 条：")
        for i in mine[:5]:
            left = todos.days_left(i)
            lines.append("  · " + i["text"] + (("（" + left + "）") if left else ""))
    rl = reminders.items("private:" + uid)
    if rl:
        lines.append("⏰ 今天有 " + str(len(rl)) + " 条提醒")
    return "\n".join(lines)


async def sleep_text(uid: str) -> str:
    tomorrow = datetime.now() + timedelta(days=1)
    first = clock.first_busy(uid, tomorrow)
    lines = ["🌙 该准备睡觉啦～"]
    if first:
        lines.append("明天" + clock.WEEK[tomorrow.weekday()] + "第一节 " + first + " 开始，倒推一下该睡了")
    else:
        lines.append("明天" + clock.WEEK[tomorrow.weekday()] + "没课，可以稍微晚点")
    w = await weather.fetch()
    if w and w.get("tomorrow_text"):
        lines.append("明天天气：" + w["tomorrow_text"] + " "
                     + str(round(w.get("tomorrow_min") or 0)) + "~" + str(round(w.get("tomorrow_max") or 0)) + "°C")
    mine = todos.items("private:" + uid)
    due_soon = [i for i in mine if todos.days_left(i).startswith(("今天", "明天", "已过期"))]
    if due_soon:
        lines.append("📝 快到期的：" + "、".join(i["text"] for i in due_soon[:3]))
    return "\n".join(lines)


async def alert_text() -> str:
    w = await weather.fetch()
    if not w:
        return ""
    bits = []
    if (w.get("rain") or 0) >= config.WEATHER_ALERT_RAIN:
        bits.append("☔ 今天降水概率 " + str(w["rain"]) + "%（" + (w.get("today_text") or "") + "），记得带伞")
    if (w.get("today_min") is not None and w.get("tomorrow_min") is not None):
        drop = w["today_min"] - w["tomorrow_min"]
        if drop >= config.WEATHER_ALERT_TEMP_DROP:
            bits.append("🥶 明天比今天低 " + str(round(drop)) + "°C，多穿点")
    return "\n".join(bits)


# --------------------------- 定时检查 ---------------------------
def _once_today(key: str) -> bool:
    return _state.get(key) == datetime.now().strftime("%Y-%m-%d")


def _mark_today(key: str) -> None:
    _state[key] = datetime.now().strftime("%Y-%m-%d")
    _save()


async def tick() -> None:
    """每 30 秒看一眼是不是到点了。

    时间每次都重新读 config，所以在控制台改了时间不用重启。
    """
    now = datetime.now()
    hm = now.strftime("%H:%M")
    if brief_on() and hm == config.DAILY_BRIEF_TIME and not _once_today("brief"):
        for scope in _targets():
            await _send(scope, await brief_text(_uid_of(scope)))
        _mark_today("brief")
        logger.info("早报已发送")
    if sleep_on() and hm == config.SLEEP_REMIND_TIME and not _once_today("sleep"):
        for scope in _targets():
            await _send(scope, await sleep_text(_uid_of(scope)))
        _mark_today("sleep")
        logger.info("睡前提醒已发送")
    if alert_on() and now.hour == config.WEATHER_ALERT_HOUR and not _once_today("alert"):
        t = await alert_text()
        if t:
            for scope in _targets():
                await _send(scope, t)
        _mark_today("alert")


_load()
scheduler.every(30, tick, delay=30, name="早报/睡前/预警检查")


# --------------------------- 指令 ---------------------------
_PREVIEW = {"早报": "brief", "今日早报": "brief", "睡前提醒": "sleep", "天气预警": "alert"}

FEATURE = feature(
    "daily",
    title="早报与提醒",
    # 必须排在 info 前面：「天气预警 关」会被 info 的 ^天气(.*)$ 当成「查城市『预警 关』的天气」
    order=ORDER_SPECIFIC,
    help="早报 / 睡前提醒 / 天气预警（预览或开关）",
    patterns=[r"^(?:早报|今日早报|睡前提醒|天气预警"
              r"|早报 [开关]|睡前提醒 [开关]|天气预警 [开关])$"],
    settings=[
        Setting("BRIEF_ENABLED", "bool", True, "开启每日早报",
                env="DAILY_BRIEF_ENABLED", runtime_key="daily_brief"),
        Setting("BRIEF_TIME", "text", "07:30", "早报时间 HH:MM", env="DAILY_BRIEF_TIME"),
        Setting("SLEEP_ENABLED", "bool", True, "开启睡前提醒",
                env="SLEEP_REMIND_ENABLED", runtime_key="daily_sleep"),
        Setting("SLEEP_TIME", "text", "23:00", "睡前提醒时间 HH:MM", env="SLEEP_REMIND_TIME"),
        Setting("TARGETS", "text", "", "发给谁（private:QQ / group:群号，逗号分隔；留空=冒泡名单）",
                env="DAILY_TARGETS"),
        Setting("ALERT_ENABLED", "bool", True, "开启天气预警",
                env="WEATHER_ALERT_ENABLED", runtime_key="daily_alert"),
        Setting("ALERT_HOUR", "number", 7, "预警检查的整点", env="WEATHER_ALERT_HOUR"),
        Setting("ALERT_RAIN", "number", 70, "降水概率阈值 %", env="WEATHER_ALERT_RAIN"),
        Setting("ALERT_TEMP_DROP", "number", 8, "降温阈值 °C", env="WEATHER_ALERT_TEMP_DROP"),
    ],
)

# 指令 -> runtime 覆盖键（和控制台开关是同一个键）
_TOGGLE = {"早报": "daily_brief", "睡前提醒": "daily_sleep", "天气预警": "daily_alert"}


@FEATURE.on_state
def snapshot() -> dict:
    def flag(on: bool) -> str:
        return "开" if on else "关"

    return {"rows": [
        ["早报", flag(brief_on()) + "｜" + config.DAILY_BRIEF_TIME],
        ["睡前提醒", flag(sleep_on()) + "｜" + config.SLEEP_REMIND_TIME],
        ["天气预警", flag(alert_on()) + "｜" + str(config.WEATHER_ALERT_HOUR) + " 点检查"],
        ["今天已发", "早报 " + ("✓" if _once_today("brief") else "—")
         + " / 睡前 " + ("✓" if _once_today("sleep") else "—")
         + " / 预警 " + ("✓" if _once_today("alert") else "—")],
    ]}


@FEATURE.on_message
async def handle(ctx) -> None:
    text = ctx.text
    uid = ctx.user_id

    head, _, tail = text.partition(" ")
    if tail in ("开", "关") and head in _TOGGLE:
        on = tail == "开"
        runtime.put(_TOGGLE[head], on)
        await ctx.finish("☀️ " + head + "已" + ("开启" if on else "关闭") + "（已保存，重启也生效）")

    kind = _PREVIEW.get(text)
    if kind == "brief":
        await ctx.finish(await brief_text(uid))
    if kind == "sleep":
        await ctx.finish(await sleep_text(uid))
    if kind == "alert":
        t = await alert_text()
        await ctx.finish(t or "☀️ 今天天气没什么要提醒的")
