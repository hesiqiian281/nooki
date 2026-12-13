"""定时 DSH 任务（指令 + 到点执行）。

    每天 9:00 检查项目有没有报错，有问题总结给我
    每周五 18:00 跑一遍测试，把结果发我
    定时任务           看列表
    删定时任务 2 / 关定时任务 2 / 立刻跑定时任务 2
"""

import asyncio
import time
from datetime import datetime

from nonebot import get_bots
from nonebot.log import logger

from core import dsh, dshcron, dshlog, scheduler, send, tasks
from core.feature import ORDER_COMMAND, Setting, feature

_LIST = None


# 这些词一出现就不是定时任务，而是「定时提醒」的活 ——
# 一次踩过：「每天 23:00 提醒我睡觉」被这里抢走，结果它去让 DSH "提醒我睡觉"了。
_REMINDERISH = ("提醒", "闹钟", "叫我", "别忘了", "记得提醒", "喊我")


def _claims(event) -> bool:
    """认领前用**真正的解析器**试一遍 —— 解析不出来就不是我的活。

    ⚠️ 但列表和开关类指令（「定时任务」「删定时任务 2」）本来就解析不出时间，
    不能一起被拒掉（第一版就是这样，结果列表指令没人接，掉给闲聊了）。
    """
    t = (event.get_plaintext() or "").strip()
    if not (2 < len(t) <= 300):
        return False
    pats = _patterns()
    if pats[0].match(t) or pats[2].match(t):
        return True
    if any(w in t for w in _REMINDERISH):
        return False
    plan, _ = dshcron.parse(t)
    return plan is not None


def _patterns():
    global _LIST
    if _LIST is None:
        import re

        _LIST = [
            re.compile(r"^(?:定时任务|我的定时任务|定时DSH|定时任务列表)$", re.I),
            # ⚠️ 必须**带时间**才算定时任务。第一版写成「工作日.+」，
            # 结果「工作日报」也被吃进来了（"工作日" + "报"）。
            re.compile(r"^(?:(?:每天|每日|天天|每(?:周|星期)[一二三四五六日天]+|工作日)\s*)?"
                       r"\d{1,2}\s*[:：点]\s*\d{0,2}\s*\S+"),
            re.compile(r"^(?:删|删除|取消|关掉|关闭|开启|打开|立刻跑|现在跑|马上跑)\s*定时任务\s*(\d+)$"),
        ]
    return _LIST


FEATURE = feature(
    "dsh_cron",
    title="定时DSH",
    order=ORDER_COMMAND,
    help="每天 9:00 检查项目报错 / 定时任务 / 删定时任务 2",
    patterns=_patterns(),
    settings=[
        Setting("DSH_CRON", "bool", True, "开启定时 DSH 任务", runtime_key="dsh_cron_on"),
        Setting("DSH_CRON_MAX_MIN", "number", 25,
                "单个任务最多跑几分钟（超了自动叫停，防止卡死占着会话）",
                runtime_key="dsh_cron_max_min"),
    ],
    guard=_claims,
    prompt=(
        "【定时 DSH 任务】\n"
        "- 对方说「每天 9:00 干点啥」是**登记一个定时任务**：到点系统会让 DSH 自己去干，"
        "结果发回这个会话。你正常回应就行（可以说「记下了」）。\n"
        "- 只有配了 DSH 才有效；没配的话系统会直接告诉他。"
    ),
)


@FEATURE.on_state
def snapshot() -> dict:
    its = dshcron.items()
    rows = [["任务总数", str(len(its)) + " 条"],
            ["开关", "开" if dshcron_on() else "关"]]
    lists = []
    if its:
        lists.append(["已登记的", [
            "#" + str(x["id"]) + " " + ("✅" if x.get("enabled", True) else "⏸")
            + " " + dshcron.describe(x) + "　" + str(x.get("prompt"))[:40]
            + ("（上次" + ("成功" if x.get("last_ok") else "失败") + "）" if x.get("last_ok") is not None else "")
            for x in its[:10]]])
    return {"rows": rows, "lists": lists}


def dshcron_on() -> bool:
    from core import runtime

    v = runtime.get_setting("dsh_cron_on")
    return True if v is None else bool(v)


def max_minutes() -> float:
    from core import runtime

    try:
        return max(1.0, float(runtime.get_setting("dsh_cron_max_min", 25)))
    except (TypeError, ValueError):
        return 25.0


_ACT = _patterns()[2]


@FEATURE.on_message
async def handle(ctx) -> None:
    text = (ctx.text or "").strip()

    # 增
    if _patterns()[1].match(text) and not _ACT.match(text):
        plan, task = dshcron.parse(text)
        if plan is None:
            await ctx.finish("🤔 " + str(task))
        ok, why = await dsh.available()
        if not ok:
            await ctx.finish("😵 现在用不了 DSH：" + str(why) + "\n"
                             "（定时任务要 DSH 在线才能跑，先把它开起来）")
        try:
            it = dshcron.add(ctx.key, plan, task)
        except RuntimeError as e:
            await ctx.finish("🤔 " + str(e))
        await ctx.finish(
            "⏰ 记下了 #" + str(it["id"]) + "：" + dshcron.describe(it) + "\n"
            "· 我会让 DSH 去干：" + task[:60] + "\n"
            "· 结果发到这个会话。发「定时任务」能看列表、「删定时任务 "
            + str(it["id"]) + "」能删。\n"
            "· 机器人没开机错过了也会在 2 小时内补跑一次")

    # 列表
    if _patterns()[0].match(text):
        its = dshcron.items(ctx.key)
        if not its:
            await ctx.finish("⏰ 这个会话还没有定时任务。\n"
                             "登记一个试试：「每天 9:00 检查项目有没有报错」")
        lines = ["⏰ 这个会话的定时任务（" + str(len(its)) + " 条）："]
        for x in its:
            lines.append("#" + str(x["id"]) + "　" + ("✅" if x.get("enabled", True) else "⏸ 已关")
                         + "　" + dshcron.describe(x))
            lines.append("　　" + str(x.get("prompt"))[:60])
            if x.get("last_ok") is not None:
                lines.append("　　上次：" + ("✅ " if x.get("last_ok") else "❌ ")
                             + str(x.get("last_run")) + "　" + str(x.get("last_head"))[:40])
        lines.append("")
        lines.append("删：#删定时任务 编号｜开关：#关定时任务 编号｜现在就跑：#立刻跑定时任务 编号")
        await ctx.finish("\n".join(lines))

    # 操作
    m = _ACT.match(text)
    if m:
        i = int(m.group(1))
        it = dshcron.get(i)
        if it is None or it.get("scope") != ctx.key:
            await ctx.finish("🤔 这个会话里没有 #" + str(i))
        verb = text[0]
        if verb in ("删", "取"):
            dshcron.remove(i)
            await ctx.finish("🗑 删掉了 #" + str(i) + "（" + dshcron.describe(it) + "）")
        if verb in ("关",):
            dshcron.update(i, enabled=False)
            await ctx.finish("⏸ #" + str(i) + " 关了，还想用就发「开定时任务 " + str(i) + "」")
        if verb in ("开",):
            dshcron.update(i, enabled=True)
            await ctx.finish("✅ #" + str(i) + " 开了")
        if verb in ("立", "现", "马"):
            await ctx.send("🏃 现在就跑一次 #" + str(i) + "…")
            ok, said = await run_one(it, late=False, manual=True)
            await ctx.finish(said if not ok else "")


# ---------- 执行 ----------

async def _send_to(scope: str, text: str) -> None:
    """把结果发回登记的会话（这里没有 event，只能直接调 bot API）。"""
    bots = get_bots()
    if not bots:
        raise RuntimeError("机器人没连上 QQ")
    bot = next(iter(bots.values()))
    kind, _, tid = scope.partition(":")
    seg = send.qq_text(text)
    if kind == "group":
        await bot.send_group_msg(group_id=int(tid), message=seg)
    else:
        await bot.send_private_msg(user_id=int(tid), message=seg)


async def run_one(item: dict, *, late: bool = False, manual: bool = False) -> tuple:
    """跑一条定时任务。返回 (成功?, 给人看的话)。"""
    scope = str(item.get("scope") or "")
    prompt = str(item.get("prompt") or "")
    head = "⏰ 定时任务 #" + str(item.get("id")) + "（" + dshcron.describe(item) + "）"
    if late:
        head += "　〔本该 " + str(item.get("time")) + " 跑的，刚才没开机，现在补上〕"

    ok, why = await dsh.available()
    if not ok:
        dshcron.mark_ran(item["id"], ok=False, head="DSH 不可用", mark_day=not manual)
        return False, head + "\n😵 用不了 DSH：" + str(why)

    # 这个会话已经在跑别的任务 → 这轮跳过（不排队，避免堆积）
    for sc, _, _ in dshlog.running():
        if sc == scope:
            return False, ""      # 静默跳过，不打扰用户

    t0 = time.time()
    dshlog.mark_running(scope, prompt)
    try:
        session = dsh.session_for(scope)
        task = tasks.spawn(session.ask(prompt), kind="dsh-cron",
                           title="定时 DSH #" + str(item.get("id")),
                           scope=scope)
        limit = max_minutes() * 60
        done, _ = await asyncio.wait({task}, timeout=limit)
        if task not in done:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
            except Exception as e:  # noqa: BLE001
                logger.debug("定时 DSH 超时后的清理异常: {}", e)
            dshlog.clear_running(scope)
            dshcron.mark_ran(item["id"], ok=False, head="超时", mark_day=not manual)
            await _send_to(scope, head + "\n⏱ 跑了 " + str(int(limit / 60))
                           + " 分钟还没完，先停了（多半是卡住了，你可以手动问问看）")
            return False, ""
        answer = task.result() or ""
    except dsh.DshCancelled as e:
        dshlog.clear_running(scope)
        dshcron.mark_ran(item["id"], ok=False, head="被叫停", mark_day=not manual)
        return False, head + "\n🚫 被叫停了：" + str(e)
    except Exception as e:  # noqa: BLE001
        dshlog.clear_running(scope)
        logger.warning("定时 DSH 任务 #{} 失败: {}", item.get("id"), e)
        dshcron.mark_ran(item["id"], ok=False, head=str(e)[:60], mark_day=not manual)
        await _send_to(scope, head + "\n😵 跑失败了：" + str(e)[:120])
        return False, ""

    dshlog.clear_running(scope)
    took = time.time() - t0
    dshlog.record(scope, prompt, ok=bool(answer), elapsed=took, chars=len(answer),
                  head=answer.replace("\n", " ")[:120], error="" if answer else "没给出文字回复")
    dshcron.mark_ran(item["id"], ok=bool(answer), head=answer.replace("\n", " ")[:80])
    body = answer or "（它这轮没说话）"
    await _send_to(scope, head + "　用时 " + str(int(took)) + " 秒\n\n" + body)
    logger.info("定时 DSH 任务 #{} 跑完：{:.0f}s，{} 字", item.get("id"), took, len(answer))
    return True, ""


async def _tick() -> None:
    """每分钟看一眼有没有到点的。"""
    if not dshcron_on():
        return
    try:
        items = dshcron.due_now()
    except Exception as e:  # noqa: BLE001
        logger.warning("定时任务检查出错: {}", e)
        return
    for it, late_min in items:
        # 先标记"今天跑过了"，避免跑的过程中下一轮 Tick 又抓一次
        dshcron.update(it["id"], last_run=datetime.now().strftime("%Y-%m-%d"))
        try:
            await run_one(it, late=late_min > 2)
        except Exception as e:  # noqa: BLE001
            logger.warning("定时任务 #{} 执行异常: {}", it.get("id"), e)
        await asyncio.sleep(1)


scheduler.every(60, _tick, delay=25, name="定时DSH任务检查")
logger.info("定时 DSH 任务已挂载（每分钟检查一次）")
