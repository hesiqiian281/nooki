"""时间和天气指令。

    天气              看默认城市的天气（.env 里 WEATHER_CITY）
    天气 上海         看指定城市
    保存城市 家=上海  保存一个自己的城市别名
    天气城市列表      查看自己保存的城市
    设置默认天气城市 家
    删除天气城市 家
    明天天气          看明天的
    时间 / 现在几点   看当前时间、今天星期几、今天的课
    今天有课吗 / 明天有课吗   查课表

时间和日程也会自动注入系统提示词，所以平时聊天里问「明天有课吗」它也能直接答。
"""
import re
from datetime import datetime, timedelta

from core import clock, config, triggers, weather
from core.feature import ORDER_COMMAND, Setting, feature

_WEATHER = re.compile(r"^(?:(今天|明天|后天)\s*)?天气\s*(.*)$")
_WEATHER_ALT = re.compile(r"^(.+?)\s*(今天|明天|后天)(?:的)?天气$")
_WEATHER_PREFIX_CITY = re.compile(r"^(今天|明天|后天)\s+(.+?)(?:的)?天气$")
_WEATHER_SEND = re.compile(r"^发(?:个)?天气\s*(.*)$")
_SAVE_CITY = re.compile(r"^保存(?:天气)?城市\s+(.+)$")
_LIST_CITY = re.compile(r"^(?:天气城市(?:列表|清单)?|已保存天气城市|保存的天气城市)$")
_DEFAULT_CITY = re.compile(r"^(?:设置|切换|使用)?默认天气城市\s+(.+)$")
_DELETE_CITY = re.compile(r"^(?:删除|移除)(?:天气)?城市\s+(.+)$")
_TIME = re.compile(r"^(?:时间|现在几点|几点了|今天几号|今天星期几|现在时间|日期)$")
_CLASS = re.compile(r"^(今天|明天|后天)\s*(?:有课吗|有课没|的课|课表)$")
_WEATHER_TALK = re.compile(
    r"^(?:(?:今天|明天|后天)\s*)?天气"
    r"(?:不错|真好|很好|挺好|好着呢|好热|好冷|怎么样|如何|咋样|晴了|下雨了).*$"
)
_WEATHER_TAIL = re.compile(
    r"(?:怎么样|咋样|如何|好不好|好吗|行不行|呢|吗|呀|啊|吧)[?？!！。]*$"
)


def _clean_weather_city(value: str) -> str:
    """从自然口语的天气问句里剥掉句尾语气词，避免把「好吗」当城市名。"""
    city = str(value or "").strip()
    previous = None
    while city and previous != city:
        previous = city
        city = _WEATHER_TAIL.sub("", city).strip()
    return city


def _weather_guard(event) -> bool:
    text = (event.get_plaintext() or "").strip()
    # 明确点名的桥接请求必须留给 DSH/Agent/Codex；否则「问 Agent 明天天气」
    # 会先被本地天气插件抢走，后续附件也无法进入桥接等待状态。
    if any(triggers.strip_with(text, aliases)[0] for aliases in (
            config.DSH_TRIGGERS, config.TELEAGENT_TRIGGERS,
            config.CODEX_TRIGGERS)):
        return False
    return not _WEATHER_TALK.match(text)

FEATURE = feature(
    "info",
    title="时间天气",
    order=ORDER_COMMAND,
    help="天气 [城市] / 时间 / 今天有课吗",
    guard=_weather_guard,
    patterns=[_SAVE_CITY, _LIST_CITY, _DEFAULT_CITY, _DELETE_CITY,
              _WEATHER, _WEATHER_ALT, _WEATHER_PREFIX_CITY, _WEATHER_SEND,
              _TIME, _CLASS],
    settings=[
        Setting("WEATHER_ENABLED", "bool", True, "开启天气", env="WEATHER_ENABLED"),
        Setting("WEATHER_CITY", "text", "成都", "默认城市", env="WEATHER_CITY"),
        Setting("WEATHER_LAT", "number", 0, "纬度（区级地名认不出来时直接填）", env="WEATHER_LAT"),
        Setting("WEATHER_LON", "number", 0, "经度", env="WEATHER_LON"),
        Setting("WEATHER_CACHE_MIN", "number", 30, "天气缓存分钟数", env="WEATHER_CACHE_MIN"),
    ],
)


@FEATURE.on_message
async def handle(ctx) -> None:
    text = ctx.text
    uid = ctx.user_id

    m = _SAVE_CITY.search(text)
    if m:
        raw = m.group(1).strip()
        parts = re.split(r"\s*(?:=|：|:)\s*", raw, maxsplit=1)
        label = parts[0].strip()
        query = parts[1].strip() if len(parts) > 1 else label
        saved = await weather.save_place(uid, label, query)
        if not saved:
            await ctx.finish("😵 这个地点解析失败了。可以写完整一点，例如「保存城市 家=眉山市彭山区」。")
        await ctx.finish("📍 已保存「" + saved["name"] + "」= " + saved["resolved"]
                         + "。查询时发「天气 " + saved["name"] + "」。")

    if _LIST_CITY.search(text):
        rows = weather.saved_places(uid)
        default = weather.saved_place(uid)
        if not rows:
            await ctx.finish("📍 你还没有保存城市。例：保存城市 家=眉山市彭山区")
        lines = ["📍 已保存城市："]
        for row in rows:
            mark = "（默认）" if default and row.get("key") == default.get("key") else ""
            lines.append("· " + str(row.get("name") or row.get("resolved"))
                         + " = " + str(row.get("resolved") or "") + mark)
        await ctx.finish("\n".join(lines))

    m = _DEFAULT_CITY.search(text)
    if m:
        saved = weather.set_default_place(uid, m.group(1).strip())
        if not saved:
            await ctx.finish("📍 找不到这个已保存城市。先发「天气城市列表」看看名称。")
        await ctx.finish("📍 已把「" + saved["name"] + "」设为你的默认天气城市。")

    m = _DELETE_CITY.search(text)
    if m:
        if not weather.delete_place(uid, m.group(1).strip()):
            await ctx.finish("📍 找不到这个已保存城市。")
        await ctx.finish("📍 已删除保存的天气城市。")

    day = city = ""
    m = _WEATHER.search(text)
    if m:
        day, city = m.group(1) or "今天", _clean_weather_city(m.group(2) or "")
    else:
        m = _WEATHER_ALT.search(text)
        if m:
            city, day = _clean_weather_city(m.group(1)), m.group(2)
        else:
            m = _WEATHER_PREFIX_CITY.search(text)
            if m:
                day, city = m.group(1), _clean_weather_city(m.group(2))
            else:
                m = _WEATHER_SEND.search(text)
                if m:
                    city = _clean_weather_city(m.group(1) or "")
                    day = "今天"
    if day:
        # 明确指定城市只查一个；没指定时优先使用控制台配置的全局默认城市列表，
        # 没配全局列表才回退到用户自己的默认城市，最后才用 .env 城市。
        if city:
            targets = [(city, weather.saved_place(uid, city))]
        else:
            defaults = weather.default_places()
            if defaults:
                targets = [("", x) for x in defaults]
            else:
                targets = [("", weather.saved_place(uid))] or [("", None)]

        results = []
        for query, location in targets:
            w = await weather.fetch(query, location=location)
            if w:
                results.append(w)
        if not results:
            await ctx.finish("😵 天气查不到。可以发「天气 成都」查询，或先保存："
                             "「保存城市 家=眉山市彭山区」。")

        def num(value) -> str:
            return "?" if value is None else str(round(value))

        def one(w):
            # 群里是插话，不要把命令结果原样播成气象台公告；私聊保留完整
            # 数据，方便用户真的拿它做出行判断。
            if ctx.is_group:
                if day == "今天":
                    rain = int(w.get("rain") or 0)
                    hint = "，可能下雨" if rain >= 40 else ""
                    return ("🌤 " + w["city"] + "今天" + w["text"] + "，"
                            + num(w.get("temp")) + "°C，"
                            + num(w.get("today_min")) + "~" + num(w.get("today_max"))
                            + "°C" + hint)
                if day == "明天":
                    return ("🌤 " + w["city"] + "明天" + (w["tomorrow_text"] or "?")
                            + "，" + num(w.get("tomorrow_min")) + "~"
                            + num(w.get("tomorrow_max")) + "°C")
                return ("🌤 " + w["city"] + "后天" + (w["day_after_text"] or "?")
                        + "，" + num(w.get("day_after_min")) + "~"
                        + num(w.get("day_after_max")) + "°C")
            if day == "今天":
                return ("🌤 " + w["city"] + " " + w["text"] + " " + num(w.get("temp")) + "°C"
                        + "（体感 " + num(w.get("feels")) + "°C）\n"
                        + "今天 " + num(w.get("today_min")) + "~" + num(w.get("today_max")) + "°C "
                        + (w["today_text"] or "") + "，降水概率 " + str(w["rain"] or 0) + "%")
            if day == "明天":
                return ("🌤 " + w["city"] + " 明天 " + (w["tomorrow_text"] or "?")
                        + " " + num(w.get("tomorrow_min")) + "~" + num(w.get("tomorrow_max")) + "°C")
            return ("🌤 " + w["city"] + " 后天 " + (w["day_after_text"] or "?")
                    + " " + num(w.get("day_after_min")) + "~" + num(w.get("day_after_max")) + "°C")

        msg = "\n\n".join(one(w) for w in results)
        if len(results) > 1:
            msg = "📍 默认城市天气（共 " + str(len(results)) + " 个）\n" + msg
        await ctx.finish(msg)

    if _TIME.search(text):
        lines = [clock.now_text()]
        sched = clock.schedule_text(uid)
        if sched:
            lines.append(sched)
        await ctx.finish("🕐 " + "\n".join(lines))

    m = _CLASS.search(text)
    if m:
        day = m.group(1)
        now = datetime.now() + timedelta(days={"今天": 0, "明天": 1, "后天": 2}[day])
        line = clock.day_text(uid, now, day)
        if not line:
            await ctx.finish("📅 " + day + clock.WEEK[now.weekday()] + "：没有安排，可以放心摸鱼～")
        await ctx.finish("📅 " + line)
