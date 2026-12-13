"""工作日报 —— 每天固定时间把「今天干了什么」汇总一份，发到登记过的会话。

    工作日报 / 今日总结          现在就要一份（当前会话的数据）
    日报设置                     看当前设置
    日报设置 21:30               改发送时间（留空 = 不自动发）
    日报设置 目标 private:123,group:456
    日报设置 目标 默认            回到「发给管理员私聊」
    日报设置 开 / 关             自动发送的总开关
    日报设置 润色 开 / 关         是否让模型把模板润色成人话

为什么默认用模板拼：数字必须准（模型容易把「3 条」说成「好几条」）；
`POLISH` 打开才让模型润色，而且提示词里明确「数字一个都不能改」。

设置走 runtime 覆盖层（`runtime_key`）：QQ 指令和控制台改的是同一个地方，
**立刻生效、重启不丢**（和 daily 的早报开关一个套路）。
"""
import re

from nonebot import get_bots
from nonebot.log import logger

from core import config, report, scheduler, send
from core.feature import ORDER_COMMAND, Setting, feature

# 「日报」两个字就别吞了：单独写「日报」大概率就是要这份工作日报；
# 「今日早报」有 ^...$ 兜着，daily 那边不受影响（改完跑了 test_routing）
_NOW = re.compile(r"^(?:工作日报|今日总结|今天的总结|工作总结|日报)$")
_SET = re.compile(r"^日报(?:设置|配置|选项)\s*[:：,]?\s*(.*)$", re.S)
_HHMM = re.compile(r"^\d{1,2}:\d{2}$")

_HELP = (
    "📋 工作日报：\n"
    "· 工作日报 / 今日总结（现在就要一份）\n"
    "· 日报设置（看设置）\n"
    "· 日报设置 21:30（改时间；留空=不自动发）\n"
    "· 日报设置 目标 private:QQ,group:群号（默认发给管理员私聊）\n"
    "· 日报设置 开 / 关　日报设置 润色 开 / 关"
)

FEATURE = feature(
    "report",
    title="工作日报",
    order=ORDER_COMMAND,
    help="工作日报 / 今日总结 / 日报设置",
    patterns=[_NOW, _SET],
    settings=[
        Setting("ENABLED", "bool", True, "每天自动发工作日报", runtime_key="report_on"),
        Setting("TIME", "text", "22:00", "每天几点发 HH:MM（留空 = 不自动发）",
                runtime_key="report_time"),
        Setting("TARGETS", "text", "",
                "发给谁：private:QQ / group:群号，逗号分隔（留空=管理员私聊）",
                runtime_key="report_targets"),
        Setting("POLISH", "bool", False, "让模型把模板润色成人话（默认关：数字更稳）",
                runtime_key="report_polish"),
    ],
)


def _on() -> bool:
    return bool(FEATURE.setting("ENABLED"))


def _polish() -> bool:
    return bool(FEATURE.setting("POLISH"))


def _time_raw() -> str:
    return str(FEATURE.setting("TIME") or "").strip()


def _at() -> str:
    """自动发送的时刻，**每轮现读**（控制台改了不用重启）。

    必须回合法 HH:MM：`scheduler.daily` 是在 `_guard` **外面**解析时间的，
    抛异常那个循环就永久死掉了（不是单次失败）。真正的开关在回调里判断。
    """
    raw = _time_raw()
    return raw if _HHMM.match(raw) else "22:00"


def _targets() -> list:
    raw = FEATURE.setting("TARGETS")
    return report.targets(str(raw or ""), admins=config.BOT_ADMINS)


def _show_settings() -> str:
    return (
        "📋 工作日报设置\n"
        "· 自动发送：" + ("开" if _on() else "关") + "\n"
        "· 发送时间：" + (_time_raw() or "（留空 = 不自动发）") + "\n"
        "· 目标：" + ("、".join(_targets()) or "（没有目标，发不出去）")
        + "（留空 = 管理员私聊）\n"
        "· 模型润色：" + ("开" if _polish() else "关（推荐：数字更准）") + "\n"
        "\n改法：日报设置 21:30 / 日报设置 目标 private:123,group:456 / "
        "日报设置 目标 默认 / 日报设置 开|关 / 日报设置 润色 开|关"
    )


@FEATURE.on_state
def snapshot() -> dict:
    last_date, last_text = report.last_sent()
    rows = [
        ["自动发送", ("开｜" + _time_raw()) if _on() and _time_raw() else "关"],
        ["目标", "、".join(_targets()) or "（没目标）"],
        ["模型润色", "开" if _polish() else "关"],
        ["上次发送", last_date or "还没发过"],
    ]
    lists = []
    if last_text:
        # 一份日报十几行，切成一行一个条目，控制台里好读
        lists.append(["上次日报（" + (last_date or "?") + "）",
                      [ln for ln in last_text.splitlines() if ln.strip()]])
    return {"rows": rows, "lists": lists}


def _toggle(value: str) -> bool | None:
    v = (value or "").strip()
    if v in ("开", "开开", "on", "ON", "true", "True", "1", "是"):
        return True
    if v in ("关", "关关", "off", "OFF", "false", "False", "0", "否"):
        return False
    return None


@FEATURE.on_message
async def handle(ctx) -> None:
    from core import runtime

    text = ctx.text

    m = _SET.search(text)
    if m:
        body = (m.group(1) or "").strip()
        if not body:
            await ctx.finish(_show_settings())

        head, _, tail = body.partition(" ")
        head, tail = head.strip(), tail.strip()

        # 1) 总开关
        flag = _toggle(body)
        if flag is not None:
            runtime.put("report_on", flag)
            await ctx.finish("📋 工作日报自动发送已" + ("开启" if flag else "关闭"))

        # 2) 时间：两种写法都认 ——「日报设置 21:30」和「日报设置 时间 21:30」
        hhmm = head if _HHMM.match(head) else (tail if _HHMM.match(tail) else "")
        if hhmm:
            h, _, mi = hhmm.partition(":")
            if not (0 <= int(h) <= 23 and 0 <= int(mi) <= 59):
                await ctx.finish("⏰ 时间看不懂：" + hhmm + "（写成 22:00 这样）")
            runtime.put("report_time", "%02d:%02d" % (int(h), int(mi)))
            await ctx.finish("⏰ 工作日报改成每天 " + "%02d:%02d" % (int(h), int(mi)) + " 发")

        # 时间留空 = 不自动发（留着手动要）
        if head in ("时间", "发送时间") and tail in ("空", "关", "关闭", "无", "不自动"):
            runtime.put("report_time", "")
            await ctx.finish("⏰ 已关掉定时发送（还能发「工作日报」手动要一份）")

        # 3) 目标
        if head in ("目标", "发给", "发到", "收件人"):
            if tail in ("默认", "管理员", "清空", "重置"):
                runtime.reset("report_targets")
                await ctx.finish("📋 目标已恢复默认：" + "、".join(_targets()))
            got = report.targets(tail, admins=config.BOT_ADMINS)
            if not got:
                await ctx.finish("📋 没认出目标（写成 private:QQ 或 group:群号，逗号分隔）")
            runtime.put("report_targets", tail)
            await ctx.finish("📋 工作日报以后发给：" + "、".join(got))

        # 4) 润色开关
        if head in ("润色", "模型润色"):
            v = _toggle(tail)
            if v is None:
                await ctx.finish("📋 润色只有 开 / 关 两种写法")
            runtime.put("report_polish", v)
            await ctx.finish("📋 模型润色已" + ("开启" if v else "关闭")
                             + ("" if v else "（模板数字更稳）"))

        # 5) 时间留空 = 不自动发
        if head in ("时间",) and tail in ("空", "关", "关闭", "无"):
            runtime.put("report_time", "")
            await ctx.finish("⏰ 已关掉定时发送（还能发「工作日报」手动要一份）")

        await ctx.finish("📋 没看懂这条设置。\n" + _show_settings())

    if _NOW.search(text):
        await ctx.send("📋 正在汇总今天的日报…")
        err = ""
        text_out = ""
        try:
            text_out = await report.build(ctx.key, use_polish=_polish())
        except Exception as e:  # noqa: BLE001
            logger.warning("生成日报失败 [{}]: {}", ctx.key, e)
            err = str(e)[:80]
        if err:
            await ctx.finish("😵 日报没生成出来：" + err)
        await ctx.finish(text_out)


# --------------------------- 每天定时发 ---------------------------
async def _push(scope: str, text: str) -> None:
    """发到某个会话。参照 plugins/daily.py 的 _send —— 一个目标失败不影响别的。"""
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
        logger.info("工作日报已发送 [{}]", scope)
    except Exception as e:  # noqa: BLE001
        logger.warning("工作日报发送失败 {}: {}", scope, e)


async def tick() -> None:
    """到点给每个登记过的会话发一份。一个目标失败不影响后面的。

    去重不用做：`scheduler.daily` 每个时刻一天只会触发一次。
    """
    if not _on():
        return
    if not _time_raw():
        return                       # 空 = 明确不要自动发
    scopes = _targets()
    if not scopes:
        logger.info("工作日报：没有目标（日报设置 目标 private:QQ）")
        return
    for scope in scopes:
        try:
            text = await report.build(scope, use_polish=_polish())
            await _push(scope, text)
            report.mark_sent(text)
        except Exception as e:  # noqa: BLE001
            # 一个目标失败不能连累后面的
            logger.warning("工作日报汇总失败 {}: {}", scope, e)


scheduler.daily(_at, tick, name="工作日报定时")
