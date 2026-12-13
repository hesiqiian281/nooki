"""导出记忆：把机器人记住的东西导成 Markdown，发给你。

    导出记忆        生成 data/export/记忆导出_日期.md 并发给你
    看看导出        只回文件路径

内容包括：长期事实、聊天记录摘要、待办、提醒、作息。
"""
import json
from datetime import datetime
from pathlib import Path

from nonebot.adapters.onebot.v11 import GroupMessageEvent
from nonebot.log import logger

from core import chatlog, config, memory, reminders, schedule, todos
from core.feature import ORDER_COMMAND, feature

FEATURE = feature(
    "export",
    title="导出记忆",
    order=ORDER_COMMAND,
    help="导出记忆（生成 Markdown 发给你）",
    patterns=[r"^(?:导出记忆|备份记忆|导出数据|记忆备份|看看导出|导出路径)$"],
)

_EXPORT = ("导出记忆", "备份记忆", "导出数据", "记忆备份")
_PATH_ONLY = ("看看导出", "导出路径")


def build(scope: str) -> Path:
    now = datetime.now()
    lines = ["# QQ 机器人记忆导出", "", "导出时间：" + now.strftime("%Y-%m-%d %H:%M"), ""]

    lines.append("## 长期事实（" + str(memory.count(scope)) + " 条）")
    facts = memory.facts(scope)
    if facts:
        for f in facts:
            when = datetime.fromtimestamp(f.get("updated") or f.get("created") or 0).strftime("%m-%d")
            lines.append("- " + f.get("text", "") + "　（" + ("手动" if f.get("source") == "manual" else "自动") + "，" + when + "）")
    else:
        lines.append("- （空）")

    lines += ["", "## 对话记录"]
    sess, msgs, with_sum = chatlog.overview()
    lines.append("共 " + str(msgs) + " 条落盘消息，" + str(with_sum) + " 个会话有摘要。")
    s = chatlog.summary(scope)
    if s:
        lines += ["", "### 本会话摘要", "", s]
    recent = chatlog.recent(scope, 40, for_model=False)
    if recent:
        lines += ["", "### 最近对话（最近 40 条）", ""]
        for m in recent:
            who = "我" if m.get("role") == "user" else "机器人"
            lines.append("- **" + who + "**：" + str(m.get("content") or "").replace("\n", " ")[:200])

    lines += ["", "## 待办"]
    mine = todos.items("private:" + scope.partition(":")[2])
    if mine:
        for i in mine:
            lines.append("- " + i.get("text", "") + ("　（" + todos.days_left(i) + "）" if todos.days_left(i) else ""))
    else:
        lines.append("- （空）")

    lines += ["", "## 提醒"]
    rl = reminders.items(scope)
    if rl:
        for i in rl:
            lines.append("- " + reminders.describe(i))
    else:
        lines.append("- （空）")

    lines += ["", "## 作息"]
    try:
        data = json.loads((config.DATA_DIR / "proactive.json").read_text(encoding="utf-8"))
        sched = (data.get("schedules") or {}).get(scope.partition(":")[2]) or {}
        lines.append(schedule.describe(sched) if sched else "（未设置）")
    except Exception:  # noqa: BLE001
        lines.append("（读不到）")

    out_dir = config.DATA_DIR / "export"
    out_dir.mkdir(parents=True, exist_ok=True)
    path = out_dir / ("记忆导出_" + now.strftime("%Y%m%d_%H%M") + ".md")
    path.write_text("\n".join(lines), encoding="utf-8")
    return path


@FEATURE.on_message
async def handle(ctx) -> None:
    path = build(ctx.key)
    logger.info("记忆导出: {}", path)

    if ctx.text in _PATH_ONLY:
        await ctx.finish("📄 已导出：" + str(path))

    size = path.stat().st_size
    # 私聊就试着当文件发过去（注意 finish 内部会抛 FinishedException，
    # 不能放在 try 里，否则会被自己的 except 吞掉再发第二条）
    sent = False
    if not isinstance(ctx.event, GroupMessageEvent):
        try:
            await ctx.bot.call_api("upload_private_file", user_id=ctx.event.user_id,
                                   file=str(path), name=path.name)
            sent = True
        except Exception as e:  # noqa: BLE001
            logger.warning("发送导出文件失败: {}", e)
    if sent:
        await ctx.finish("📄 记忆导出好了（" + str(size) + " 字节），看看收到的文件～")
    await ctx.finish("📄 已导出：" + str(path) + "（" + str(size) + " 字节）")
