"""TeleAgent 转发插件：把 QQ 消息交给「星辰超级智能体」（TeleAgent）里的 agent 处理。

和 `plugins/dsh_bridge.py`（问DSH）是一对：同一个形状、同一套用法，只是另一条通道。

触发方式（可在 .env 的 TELEAGENT_TRIGGERS 里改）：
    问agent 帮我看看 D 盘那个项目
    agent: 今天天气
    /agent 写个冒泡排序

附件处理跟问DSH 完全一致（QQ 会把「文字」和「文件」拆成两条独立消息，顺序还不固定）：
1. 附件一到就先落盘到 data/inbox/ 并缓存 15 分钟（不管有没有触发词）；
2. 带触发词的消息会把「本条附件 + 引用消息里的附件 + 最近缓存」一起送给 agent；
3. 图片落盘后**把路径告诉 agent**，让它用文件工具自己读（它本来就是干这个的）。

停止：**共用「停止 / 取消 / 算了」**（在 dsh_bridge 的 `dsh_stop` 里一并叫停这一边），
所以这里不再单独占一套停止词 —— 否则两套词抢同一句话，永远只有一个生效。

这个文件里有三个功能：
    teleagent           —— 转发给 agent（order=ORDER_DSH）
    teleagent_progress  —— 「agent进度」查正在跑的任务（order=ORDER_COMMAND）
"""
import asyncio
import re
import time

from nonebot.adapters.onebot.v11 import GroupMessageEvent, MessageEvent
from nonebot.log import logger

from core import (config, dshlog, files, forward, runtime, scheduler,
                  state, tasks, teleagent, triggers)
from core.feature import ORDER_COMMAND, ORDER_DSH, Setting, feature


def _key_of(event: MessageEvent) -> str:
    if isinstance(event, GroupMessageEvent):
        return "group:" + str(event.group_id)
    return "private:" + str(event.user_id)


def _attachment_key(chat_key: str) -> str:
    return files.channel_key(chat_key, "teleagent")


def _private_only(event: MessageEvent) -> bool:
    """TeleAgent 只允许私聊调用，避免把工作区内容发进群。"""
    return not isinstance(event, GroupMessageEvent)


# ==========================================================================
# 转发
# ==========================================================================
def _claims(event: MessageEvent) -> bool:
    if not _private_only(event) or not config.TELEAGENT_ENABLED:
        return False
    text = event.get_plaintext().strip()
    hit, _ = triggers.strip_with(text, config.TELEAGENT_TRIGGERS)
    if hit:
        return True
    if text:
        return False
    kinds = {seg.type for seg in event.message}
    owner = state.attachment_waiting_owner(_key_of(event))
    if owner:
        return owner == "teleagent"
    if "file" in kinds:
        # 没有等待者时由 DSH 负责做共享缓存；后续触发 Agent 时仍能取到。
        # 若 DSH 被关闭，则 Agent 接管这个兜底入口。
        return not config.DSH_ENABLED
    if "image" in kinds:
        # 图片单独发时交给聊天路径自然回应；只有刚发过触发词、正在等附件时才抢过来
        return False
    return False


FEATURE = feature(
    "teleagent",
    title="问Agent",
    order=ORDER_DSH,
    help="问agent xxx（仅限私聊；TeleAgent 里的 agent，额度多的那条通道）",
    guard=_claims,
    settings=[
        Setting("ENABLED", "bool", True, "开启「问Agent」转发", env="TELEAGENT_ENABLED"),
        Setting("BASE_URL", "text", "http://127.0.0.1:4397",
                "TeleAgent 本地地址（留空 = 自动读它的进程环境）", env="TELEAGENT_BASE_URL"),
        Setting("SESSION_KEY", "password", "",
                "签名密钥（留空 = 自动从 im-service 进程读，它重启会换）",
                env="TELEAGENT_SESSION_KEY"),
        Setting("MODEL", "text", "",
                "模型，写成「厂商/模型」（如 NewApi/chat-pro）；留空用它自己的默认",
                env="TELEAGENT_MODEL"),
        Setting("TRIGGERS", "text", "问agent,叫agent,问问agent,agent,ag,/agent",
                "触发词（逗号分隔）", env="TELEAGENT_TRIGGERS"),
        Setting("TIMEOUT", "number", 1800, "等待上限（秒）", env="TELEAGENT_TIMEOUT"),
        Setting("PROGRESS_INTERVAL", "number", 90,
                "进度提示间隔（秒）—— 长任务每隔这么久发一条「还在做」",
                env="TELEAGENT_PROGRESS_INTERVAL", runtime_key="teleagent_progress_interval"),
        Setting("PROGRESS_MAX", "number", 20, "最多发几条进度（之后只等、不刷屏）",
                env="TELEAGENT_PROGRESS_MAX", runtime_key="teleagent_progress_max"),
        Setting("ATTACH_WAIT", "number", 10,
                "触发后等附件秒数（建议 8~15，QQ 会拆消息）",
                env="TELEAGENT_ATTACH_WAIT", runtime_key="teleagent_attach_wait"),
        Setting("CWD", "text", "",
                "工作空间（留空 = 自动跟你在 TeleAgent 里用的那个一致）"
                "—— ⚠️ 会话必须带工作空间，否则它在 TeleAgent 侧栏里看不见",
                env="TELEAGENT_CWD"),
    ],
)


def _attach_wait() -> float:
    try:
        return max(0.0, float(FEATURE.setting("ATTACH_WAIT") or 0))
    except (TypeError, ValueError):
        return max(0.0, float(config.TELEAGENT_ATTACH_WAIT or 0))


@FEATURE.on_state
def snapshot() -> dict:
    """让控制台一眼看出「是不是空跑 / 密钥拿没拿到 / 用的哪个模型 / 对话看不看得见」。"""
    base, key = teleagent.credentials()
    lm = teleagent.last_model()
    mp = lm.get("model")
    rows = [["地址", base or "(没读到)"],
            ["启用", "是" if config.TELEAGENT_ENABLED else "否"],
            ["签名密钥", "已拿到" if key else "拿不到（TeleAgent 没开？）"],
            ["默认模型", config.TELEAGENT_MODEL or "（留空 → 自动读它的默认）"],
            # ⚠️ 这一行是这次事故加的：留空时它会在几个 provider 之间乱挑，
            #    「实际用的模型」能一眼看出它挑到了谁（挑错了四种报错轮着来）。
            ["实际用的模型", (mp[0] + " / " + mp[1] + "　" + str(lm.get("source") or ""))
             if mp else "还没跑过"],
            # ⚠️ 会话必须带工作空间，否则在 TeleAgent 侧栏里看不见 ——
            #    用户把那个现象描述成「问agent 没有对话留档」。
            ["工作空间", config.TELEAGENT_CWD
             or "自动（跟你在 TeleAgent 里用的那个一致）"],
            ["触发词", " / ".join(config.TELEAGENT_TRIGGERS) or "(空)"]]
    lists = []
    diags = teleagent.all_diagnostics()
    if not diags:
        rows.append(["会话", "还没有（发一条「问agent xxx」才会建）"])
    for d in diags:
        rows.append(["会话 " + d["chat_key"],
                     ("🔵 正在跑" if d["busy"] else "⚪ 空闲")
                     + "｜轮询 " + str(d["polls"]) + " 次"])
        rows.append(["  ↳ TeleAgent 里",
                     ("能看到（" + d["cwd"] + "）") if d.get("cwd")
                     else "⚠️ 看不见：这个会话没有工作空间（下条消息会自动重建）"])
        if d["busy"]:
            lists.append(["在跑的那个会话", [
                "TeleAgent 会话 id：" + (d["session_id"] or "(还没建)"),
                "轮询次数：" + str(d["polls"]) + "（每 20 秒一次）",
                "已经等了一会儿还没回？看日志里的「等 TeleAgent」；"
                "发「停止」可以打断它。",
            ]])
    try:
        sm = dshlog.summary(scope="", kind="teleagent")
        rows.append(["今天跑了", str(sm["runs"]) + " 次（成功 " + str(sm["ok"])
                     + "，失败 " + str(sm["failed"]) + "）"])
    except Exception as e:  # noqa: BLE001
        logger.debug("控制台读 Agent 流水账失败: {}", e)
    try:
        recent = dshlog.items(scope="", kind="teleagent")[:6]
        if recent:
            lists.append(["最近几次", [
                ("✅ " if i.get("ok") else "❌ ") + str(i.get("when")) + "　"
                + str(i.get("prompt"))[:34] + "（" + str(i.get("elapsed")) + "s"
                + ("，" + str(i.get("error"))[:24] if i.get("error") else "") + "）"
                for i in recent]])
    except Exception as e:  # noqa: BLE001
        logger.debug("控制台列 Agent 记录失败: {}", e)
    return {"rows": rows, "lists": lists}


def _join_names(items, limit: int = 3) -> str:
    names = [str(i.get("name") or "附件") for i in items]
    if not names:
        return "附件"
    if len(names) > limit:
        return "、".join(names[:limit]) + " 等 " + str(len(names)) + " 个附件"
    return "、".join(names)


@FEATURE.on_message
async def handle_bridge(ctx) -> None:
    bot, event = ctx.bot, ctx.event
    text = event.get_plaintext().strip()
    triggered, body = triggers.strip_with(text, config.TELEAGENT_TRIGGERS)
    chat_key = ctx.key

    # ---------- 只有附件、没有触发词：落盘 + 缓存 + 提示 ----------
    if not triggered:
        items, problems = await files.save_segments(bot, event, event.message)
        items += await files.save_images(event, bot=bot)
        if items:
            owner = state.attachment_waiting_owner(chat_key)
            files.remember(_attachment_key(chat_key) if owner == "teleagent" else chat_key, items)
        waiting = time.time() - state.agent_waiting_attach.get(chat_key, 0) < 30
        if items and waiting:
            logger.info("附件已补上，交给正在等待的 Agent 转发: {}", [i["name"] for i in items])
            return
        if not items and not problems:
            return
        names = "、".join(i["name"] for i in items) or "附件"
        msg = "📎 收到「" + names + "」了"
        if problems:
            msg += "（" + "，".join(problems) + "）"
        if items:
            msg += "\n想让我交给 agent 处理的话，带上触发词发一次就行：\n问agent 帮我看看这个文件"
        await ctx.finish(msg)

    # ---------- 带触发词：转给 TeleAgent ----------
    items, problems = await files.save_segments(bot, event, event.message)
    items += await files.save_images(event, bot=bot)
    quoted_items, quoted_problems = await files.save_quoted(bot, event)
    problems += quoted_problems
    fresh = items + quoted_items
    if fresh:
        files.remember(_attachment_key(chat_key), fresh)

    if fresh:
        ack = "🤖 收到「" + _join_names(fresh) + "」，转给 agent 了，稍等…"
    else:
        ack = "🤖 转给 agent 了，稍等…"
    if problems:
        ack += "\n（" + "，".join(problems) + "）"
    await ctx.send(ack)

    # 最近缓存（覆盖「先发文字后发文件」的情况）
    merged, seen = [], set()
    cached = files.recent(_attachment_key(chat_key)) + files.recent(chat_key)
    for it in fresh + cached:
        pkey = str(it["path"])
        if pkey not in seen and _path_exists(it["path"]):
            seen.add(pkey)
            merged.append(it)

    # 没有附件时等一小会儿：QQ 常把「文字」和「附件」拆成两条消息
    attach_wait = _attach_wait()
    if not merged and attach_wait > 0:
        waited_items, waited = await files.wait_for_recent(
            chat_key, state.agent_waiting_attach, attach_wait,
            cache_key=_attachment_key(chat_key))
        if waited_items:
            merged = [it for it in waited_items if _path_exists(it["path"])]
            logger.info("等待 {:.1f} 秒后收到附件，已并入本轮: {}",
                        waited, [i["name"] for i in merged])
            try:
                await ctx.send("📎 又收到「" + _join_names(merged) + "」，一起带给它")
            except Exception as e:  # noqa: BLE001
                logger.debug("补发附件回执失败: {}", e)

    # 聊天记录（合并转发）：协议端只给 id，得取回内容再交给 agent
    try:
        fwd = await forward.read_event(bot, event,
                                      ids=ctx.state.get("forward_ids"))
    except Exception as e:  # noqa: BLE001
        logger.warning("展开转发记录失败: {}", e)
        fwd = {"text": "", "saved": []}
    fwd_text = fwd.get("text") or ""

    if not body and not merged and not fwd_text:
        await ctx.finish("想让 agent 做什么？这样发：问agent 帮我看看 xxx")

    # ---------- 组装提示词 ----------
    prompt = body or ("看看这些附件" if merged else "看看这张图")
    if fwd_text:
        prompt += ("\n\n[用户转发了一段 QQ 聊天记录，格式是「昵称：内容」]\n"
                   "【聊天记录】\n" + fwd_text)
    if fwd.get("saved"):
        prompt += ("\n\n[聊天记录里的图片已保存到本地，请直接读取这些路径]\n"
                   + "\n".join("- " + p for p in fwd["saved"]))
    if merged:
        prompt += ("\n\n[用户从 QQ 发来的附件，已保存到本地。"
                   "请务必先用文件工具读取这些路径的内容再回答，"
                   "不要说附件缺失或没收到——路径就在下面]\n")
        prompt += "\n".join("- " + str(i["path"]) for i in merged)
    if problems:
        prompt += "\n\n[以下附件没拿到，如果必须看内容请告诉用户重发]\n"
        prompt += "\n".join("- " + s for s in problems)

    # ---------- 交给 TeleAgent，一边等一边发进度 ----------
    session = teleagent.session_for(chat_key)
    progress: dict = {}
    t0 = time.time()
    _live[chat_key] = {"started": t0, "progress": progress, "preview": prompt[:120]}
    dshlog.mark_running(chat_key, prompt, kind="teleagent")

    async def _on_progress(p):
        progress.clear()
        progress.update(p)

    pending_id = ""
    try:
        sid = await session.ensure()
        pending_id = teleagent.mark_pending(chat_key, sid, prompt)
    except teleagent.TeleAgentError:
        # 会话都建不起来（多半是 TeleAgent 没开）——下面 ask 会给出同一句人话，
        # 这里不重复报错，只是没有 pending 记录可补
        pass

    task = tasks.spawn(session.ask(prompt, on_progress=_on_progress),
                       kind="teleagent", title="Agent 任务", scope=chat_key)
    beats = 0
    try:
        while True:
            done, _ = await asyncio.wait({task}, timeout=_interval())
            if task in done:
                break
            beats += 1
            if beats > _max_beats():
                continue                     # 长任务不再刷屏，但继续等
            try:
                await ctx.send(_progress_text(progress))
            except Exception as e:  # noqa: BLE001
                logger.warning("发进度提示失败: {}", e)
        answer = task.result()
    except teleagent.TeleAgentCancelled as e:
        files.forget(_attachment_key(chat_key))
        files.forget(chat_key)
        if pending_id:
            teleagent.clear_pending(pending_id)
        _live.pop(chat_key, None)
        dshlog.clear_running(chat_key, kind="teleagent")
        dshlog.record(chat_key, prompt, ok=False, elapsed=time.time() - t0,
                      error="被叫停：" + str(e)[:80], kind="teleagent")
        await ctx.finish("⏹️ Agent 已停止。")
    except teleagent.TeleAgentError as e:
        files.forget(_attachment_key(chat_key))
        files.forget(chat_key)
        if pending_id:
            teleagent.clear_pending(pending_id)
        _live.pop(chat_key, None)
        dshlog.clear_running(chat_key, kind="teleagent")
        dshlog.record(chat_key, prompt, ok=False, elapsed=time.time() - t0,
                      error=str(e)[:160], kind="teleagent")
        logger.warning("TeleAgent 转发失败: {}", e)
        await ctx.finish("😵 Agent 通道这次没接上，详细原因已记入工作记录，稍后再试。")
    except asyncio.CancelledError:
        task.cancel()
        raise
    if pending_id:
        teleagent.clear_pending(pending_id)   # 拿到结果了，不用补发
    _live.pop(chat_key, None)
    dshlog.clear_running(chat_key, kind="teleagent")
    elapsed = time.time() - t0
    dshlog.record(chat_key, prompt, ok=bool(answer), elapsed=elapsed,
                  chars=len(answer or ""),
                  head=(answer or "").replace("\n", " ")[:120],
                  error="" if answer else "这轮没给出文字回复", kind="teleagent")
    logger.info("TeleAgent 跑完：{:.0f}s，{} 字", elapsed, len(answer or ""))

    files.forget(_attachment_key(chat_key))  # 用过了就不重复带上
    files.forget(chat_key)                  # 清掉先发附件、后触发的公共缓存
    if not answer:
        await ctx.finish("🤔 agent 这轮没给出文字回复。")
    await ctx.send(answer)


_TOOL_LABEL = {
    "bash": "在跑命令",
    "shell": "在跑命令",
    "read": "在读文件",
    "write": "在写文件",
    "edit": "在改文件",
    "patch": "在改文件",
    "glob": "在找文件",
    "grep": "在搜代码",
    "list": "在看目录",
    "webfetch": "在联网查",
    "web_search": "在联网查",
    "task": "派了个小任务",
    "todowrite": "在列计划",
    "todoread": "在列计划",
}

# 正在跑的任务：chat_key -> {started, progress, preview}
_live: dict = {}


def _interval() -> float:
    """进度提示间隔（秒）—— 实时读运行时设置，控制台改了立刻生效。"""
    try:
        v = float(runtime.get("teleagent_progress_interval",
                              config.TELEAGENT_PROGRESS_INTERVAL) or 0)
    except (TypeError, ValueError):
        v = float(config.TELEAGENT_PROGRESS_INTERVAL)
    return v if v >= 10 else 10.0


def _max_beats() -> int:
    try:
        return int(runtime.get("teleagent_progress_max", config.TELEAGENT_PROGRESS_MAX) or 0)
    except (TypeError, ValueError):
        return int(config.TELEAGENT_PROGRESS_MAX)


def live_progress(chat_key: str) -> dict | None:
    cur = _live.get(chat_key)
    if not cur:
        return None
    out = dict(cur)
    out["elapsed"] = int(time.time() - float(cur.get("started") or time.time()))
    return out


def _fmt_span(sec: int) -> str:
    m, s = divmod(max(0, int(sec)), 60)
    return (str(m) + " 分 " + str(s) + " 秒") if m else (str(s) + " 秒")


# ⚠️ 别把光秃秃的 agent 收进来 —— 那是「问Agent」的触发词
_ASK_PROGRESS = re.compile(
    r"^(?:agent|Agent|AG)\s*(?:进度|状态|在干嘛|干啥呢|怎么样了|跑到哪了|跑哪了)\s*$"
    r"|^(?:看看|看下|查一下|查下)\s*(?:agent|Agent)\s*"
    r"(?:进度|状态|在干嘛|干啥呢|怎么样了|跑到哪了|跑哪了)?\s*$"
    r"|^ag\s*(?:进度|状态)\s*$")

PROGRESS_FEATURE = feature(
    "teleagent_progress",
    title="问Agent进度",
    order=ORDER_COMMAND,
    help="agent进度（仅限私聊；看正在跑的 agent 任务到哪一步了）",
    patterns=[_ASK_PROGRESS],
    guard=_private_only,
)


@PROGRESS_FEATURE.on_message
async def handle_progress(ctx) -> None:
    cur = live_progress(ctx.key)
    if not cur:
        pend = [x for x in teleagent.pending() if str(x.get("chat_key") or "") == ctx.key]
        if pend:
            await ctx.finish("📭 现在没有任务在跑，但有一条**没送达**的结果 —— "
                             "发「问agent …」会触发补发，或者等它自己重试。")
        await ctx.finish("😴 这个会话现在没有 agent 任务在跑。\n"
                         "发「问agent 帮我看看…」让它干活；跑起来之后发「agent进度」看进展。")
    p = cur.get("progress") or {}
    lines = ["📊 agent 正在干活（已 " + _fmt_span(cur.get("elapsed")) + "）"]
    cnt = int(p.get("tool_count") or 0)
    if cnt:
        lines.append("· 已经跑了 " + str(cnt) + " 步")
    tool = str(p.get("tool") or "")
    if tool:
        lines.append("· 现在：" + _TOOL_LABEL.get(tool, "在用 " + tool))
    said = str(p.get("text") or "").strip()
    if said:
        lines.append("· 它刚说：" + said.replace("\n", " ")[:80])
    if not cnt and not tool and not said:
        lines.append("· 刚起步，还没拿到具体进展")
    lines.append("")
    lines.append("每隔 " + str(int(_interval())) + " 秒自动播报一次；发「停止」可以打断它。")
    await ctx.finish("\n".join(lines))


@PROGRESS_FEATURE.on_state
def snapshot_progress() -> dict:
    """控制台这一页显示最近几次 agent 任务（流水账）。"""
    rows = []
    try:
        sm = dshlog.summary(scope="", kind="teleagent")
        rows.append(["今天跑了", str(sm["runs"]) + " 次（成功 " + str(sm["ok"])
                     + "，失败 " + str(sm["failed"]) + "）"])
        live = dshlog.running(kind="teleagent")
        rows.append(["现在在跑", str(len(live)) + " 个" if live else "没有"])
    except Exception as e:  # noqa: BLE001
        logger.debug("控制台读 Agent 流水账失败: {}", e)
    lists = []
    try:
        recent = dshlog.items(scope="", kind="teleagent")[:8]
        if recent:
            lists.append(["最近几次", [
                ("✅ " if i.get("ok") else "❌ ") + str(i.get("when")) + "　"
                + str(i.get("prompt"))[:36] + "（" + str(i.get("elapsed")) + "s"
                + ("，" + str(i.get("error"))[:24] if i.get("error") else "") + "）"
                for i in recent]])
    except Exception as e:  # noqa: BLE001
        logger.debug("控制台列 Agent 记录失败: {}", e)
    return {"rows": rows, "lists": lists}


def _progress_text(p: dict) -> str:
    if not p:
        return ("⏳ 排队中…（上一条还在跑）\n"
                "发「停止」可以打断它。")
    lines = ["⏳ 还在做…（已 " + _fmt_span(int(p.get("elapsed") or 0)) + "）"]
    cnt = int(p.get("tool_count") or 0)
    if cnt:
        lines.append("· 已经跑了 " + str(cnt) + " 步")
    tool = str(p.get("tool") or "")
    if tool:
        lines.append("· " + _TOOL_LABEL.get(tool, "在用 " + tool))
    said = (p.get("text") or "").strip()
    if said:
        lines.append("· 它刚说：" + said.replace("\n", " ")[:60])
    lines.append("做完我把结果发你。")
    return "\n".join(lines)


def _path_exists(p) -> bool:
    from pathlib import Path as _P
    try:
        return _P(p).is_file()
    except Exception:  # noqa: BLE001
        return False


# --------------------------- 重启后补发没送出去的结果 ---------------------------
async def _recover() -> None:
    """启动时扫一遍：上次有没有「它跑完了、但结果没发出去」的。"""
    try:
        items = await teleagent.recover_pending()
    except Exception as e:  # noqa: BLE001
        logger.warning("补发未送达的 TeleAgent 结果失败: {}", e)
        return
    if not items:
        return
    from nonebot import get_bots

    from core import send as send_mod

    bots = list(get_bots().values())
    if not bots:
        logger.warning("想补发 {} 条结果，但机器人还没连上 QQ", len(items))
        return
    for pid, chat_key, text in items:
        if not text:
            teleagent.clear_pending(pid)
            continue
        kind, _, tid = chat_key.partition(":")
        head = "📮 上次那个 agent 任务，你不在的时候它跑完了：\n\n"
        sent = False
        for bot in bots:
            try:
                if kind == "group":
                    await bot.send_group_msg(group_id=int(tid),
                                             message=send_mod.qq_text(head + text))
                else:
                    await bot.send_private_msg(user_id=int(tid),
                                               message=send_mod.qq_text(head + text))
                sent = True
                break
            except Exception as e:  # noqa: BLE001
                logger.debug("用 {} 补发失败: {}", getattr(bot, "self_id", "?"), e)
        if sent:
            teleagent.clear_pending(pid)
            logger.info("已补发结果到 {}", chat_key)
        else:
            logger.warning("补发到 {} 失败，记录留着下次再试", chat_key)


scheduler.once_in(28, _recover, name="补发未送达的 TeleAgent 结果")
