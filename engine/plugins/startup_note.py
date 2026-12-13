"""启动时看一眼：上次是不是看门狗把我拉起来的？是就告诉一声。

看门狗（tools/watchdog.ps1）会自动拉起挂掉的机器人，但**重启本身看不见** ——
用户可能几天后才发现"它崩过"。这里在启动时读它留下的便条，主动发私聊给管理员。

要点：
- 等 QQ 连上再发（启动那一刻 bot 还没连上，直接发会失败）
- **只报一次**（读完就删），不然每次重启都翻旧账
- 发给 BOT_ADMINS 的私聊；没配管理员就只写日志
- ⚠️ **必须放在后台跑，不能堵住 on_startup**（见下）
"""
import asyncio
from pathlib import Path

from nonebot import get_bots, get_driver
from nonebot.log import logger

from core import config, connectivity, tasks, watchdog

_MAX_WAIT = 90          # 等 QQ 连上最多等这么久（秒）
_CHANNEL_CHECK_DELAY = 30  # 给 TeleAgent/DSH 的 daemon 留出启动时间
_CHANNEL_RETRY_DELAY = 10

# 后台任务要留个引用，不然可能被 GC 掉
_TASKS: set = set()


@get_driver().on_startup
async def _tell_restart() -> None:
    """挂个后台任务就返回 —— **不要在这里 await**。

    2026-09-16 踩过的坑：原来这个钩子会 `await` 最多 90 秒等 QQ 连上。
    而 uvicorn 是**等所有 on_startup 钩子跑完才开始 bind 端口**的，
    于是「控制台已挂载」和「真正监听端口」之间空出 90 秒 ——
    TeleAgent 的调度器 daemon 就是趁这个窗口抢走了 8080，机器人直接绑不上退出。
    放到后台跑，端口立刻就能占住。
    """
    task = tasks.spawn(_notify(), kind="startup-notify", title="启动通知",
                       swallow=True)
    _TASKS.add(task)
    task.add_done_callback(_TASKS.discard)
    check = tasks.spawn(_self_check(), kind="startup-check", title="启动自检",
                        swallow=True)
    _TASKS.add(check)
    check.add_done_callback(_TASKS.discard)


async def _self_check() -> None:
    """启动后做一次轻量体检；正常时不打扰管理员。"""
    if not bool(getattr(config, "STARTUP_SELF_CHECK_ENABLED", True)):
        return
    problems = []
    try:
        data = Path(config.DATA_DIR)
        data.mkdir(parents=True, exist_ok=True)
        probe = data / ".startup-check"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink(missing_ok=True)
    except Exception as e:  # noqa: BLE001
        problems.append("数据目录不可写：" + str(e)[:100])
    try:
        from core.feature import panels

        if not panels():
            problems.append("没有加载到任何功能注册")
    except Exception as e:  # noqa: BLE001
        problems.append("功能注册检查失败：" + str(e)[:100])
    try:
        # TeleAgent 的签名密钥来自它自己的进程环境。机器人启动得比
        # daemon 快时，立刻探活会把“尚未就绪”误报成“通道断开”。
        await asyncio.sleep(_CHANNEL_CHECK_DELAY)
        states = await connectivity.snapshot()
        for name, row in states.items():
            if row.get("state") in {"offline", "timeout"}:
                problems.append(name + "通道" + str(row.get("label") or "不可用") +
                                "（" + str(row.get("detail") or "无详情")[:120] + "）")
        # 只对外部 daemon 再强制重测一次，避免瞬时启动竞态留下假报警。
        if any(name == "agent" and row.get("state") in {"offline", "timeout"}
               for name, row in states.items()):
            await asyncio.sleep(_CHANNEL_RETRY_DELAY)
            agent = await connectivity.probe("agent", force=True)
            problems = [item for item in problems if not item.startswith("agent通道")]
            if agent.get("state") in {"offline", "timeout"}:
                problems.append("agent通道" + str(agent.get("label") or "不可用") +
                                "（" + str(agent.get("detail") or "无详情")[:120] + "）")
    except Exception as e:  # noqa: BLE001
        problems.append("通道状态检查失败：" + str(e)[:100])
    if not problems:
        logger.info("启动自检通过")
        return
    logger.warning("启动自检发现 {} 个问题：{}", len(problems), "；".join(problems))
    if not bool(getattr(config, "STARTUP_SELF_CHECK_NOTIFY", True)):
        return
    bot = None
    for _ in range(int(_MAX_WAIT / 2)):
        bots = get_bots()
        if bots:
            bot = next(iter(bots.values()))
            break
        await asyncio.sleep(2)
    if bot is None:
        logger.warning("启动自检有问题，但 QQ 尚未连上，跳过通知")
        return
    text = "⚠️ 启动自检发现问题：\n" + "\n".join("· " + x for x in problems)
    sent = 0
    for admin in sorted(config.BOT_ADMINS):
        try:
            await bot.send_private_msg(user_id=int(admin), message=text)
            sent += 1
        except Exception as e:  # noqa: BLE001
            logger.warning("启动自检通知发不出去（{}）：{}", admin, e)
    logger.info("启动自检问题已通知 {} 个管理员", sent)


async def _notify() -> None:
    note = watchdog.read_notice()
    if not note:
        return
    logger.info("检测到看门狗便条：{}", note)
    # 等 QQ 连上
    bot = None
    for _ in range(int(_MAX_WAIT / 2)):
        bots = get_bots()
        if bots:
            bot = next(iter(bots.values()))
            break
        await asyncio.sleep(2)
    text = watchdog.notice_text(note)
    if bot is None:
        logger.warning("看门狗便条读到了，但 QQ 一直没连上，先留着下次报")
        return
    sent = 0
    for admin in sorted(config.BOT_ADMINS):
        try:
            await bot.send_private_msg(user_id=int(admin), message=text)
            sent += 1
        except Exception as e:  # noqa: BLE001
            logger.warning("看门狗通知发不出去（{}）: {}", admin, e)
    if sent:
        watchdog.clear_notice()      # 报过了就删，别重复打扰
        logger.info("已把「被看门狗重启过」告诉 {} 个管理员", sent)
    else:
        logger.warning("看门狗便条没能发出去，留着下次再试")
