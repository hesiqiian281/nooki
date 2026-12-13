"""DSH 转发插件：把 QQ 消息交给 DSH 里的 agent 处理，再把回复发回 QQ。

触发方式（可在 .env 的 DSH_TRIGGERS 里改）：
   问DSH 帮我看看 D 盘那个项目
    ds: 今天天气
    /ds 写个冒泡排序

附件处理（重点）：
QQ 会把「文字」和「文件」拆成两条独立消息，顺序还不固定，所以：
1. 附件一到就先落盘到 data/inbox/ 并缓存 15 分钟（不管有没有触发词）；
2. 带触发词的消息会把「本条附件 + 引用消息里的附件 + 最近缓存」一起送给 agent；
3. 图片既作为图片块给模型看，也落盘并把路径告诉 agent。

这个文件里有两个功能：
    dsh       —— 转发给 agent（order=ORDER_DSH，在普通指令之后）
    dsh_stop  —— 「停止/取消/算了」叫停正在跑的任务（order=ORDER_COMMAND，要在转发之前）
"""
import asyncio
import re
import time

from nonebot.adapters.onebot.v11 import GroupMessageEvent, MessageEvent
from nonebot.log import logger

from core import (config, dsh, dshlog, files, forward, images, runtime,
                  scheduler, state, tasks, triggers)
from core.feature import ORDER_COMMAND, ORDER_DSH, Setting, feature


def _key_of(event: MessageEvent) -> str:
    if isinstance(event, GroupMessageEvent):
        return "group:" + str(event.group_id)
    return "private:" + str(event.user_id)


def _attachment_key(chat_key: str) -> str:
    return files.channel_key(chat_key, "dsh")


def _live_attachment_key(chat_key: str) -> str:
    """DSH 已在工作时的附件队列，和普通「待触发」缓存分开。"""
    return files.channel_key(chat_key, "dsh-live")


def _private_only(event: MessageEvent) -> bool:
    """DSH 只允许私聊调用，避免把工作区内容发进群。"""
    return not isinstance(event, GroupMessageEvent)


def _has_attachment(event: MessageEvent) -> bool:
    return any(seg.type in ("image", "file") for seg in event.message)


# ==========================================================================
# 停止（**两条 agent 通道共用**）
# ==========================================================================
# ⚠️ 为什么只做一套停止词：「停止 / 取消 / 算了」这种话用户只会有一种说法，
# 两个功能各注册一套的话，注册表里 order 靠前那个会永远赢，另一套就是死代码
# （dsh_stop 名字排序在前，teleagent_stop 永远轮不到）。
# 所以这里**一次性把两边都叫停** —— 用户说「停止」就是想让它别干了，
# 至于当时跑的是 DSH 还是 TeleAgent，他自己也未必清楚。
_STOP_WORDS = {
    "停止", "停下", "停下来", "停", "取消", "算了", "别做了", "不用了", "停一下",
    "停止dsh", "停止dsh项目", "停dsh", "取消dsh", "dsh停止", "/stop", "stop", "别跑了",
    "停止agent", "停agent", "agent停止", "取消agent", "叫停agent", "/agstop", "别agent了",
}

STOP = feature(
    "dsh_stop",
    title="叫停任务",
    order=ORDER_COMMAND,
    help="停止 / 取消 / 算了（叫停正在跑的任务：问DSH 和 问Agent 都管）",
enabled=lambda: (config.DSH_ENABLED or config.TELEAGENT_ENABLED or config.CODEX_ENABLED),
    guard=lambda event: (_private_only(event)
                         and event.get_plaintext().strip().lower() in _STOP_WORDS),
)


@STOP.on_message
async def handle_stop(ctx) -> None:
    from core import teleagent
    from core import codex

    dsh_sess = dsh.session_for(ctx.key)
    ag_sess = teleagent.session_for(ctx.key)
    codex_sess = codex.session_for(ctx.key)
    was_busy = {
        "DSH": dsh_sess.busy,
        "Agent": ag_sess.busy,
        "Codex": codex_sess.busy,
    }
    if not any(was_busy.values()):
        await ctx.finish("现在没有在跑的任务～")
        return
    await ctx.send("🛑 收到，正在让它停下…")
    stopped = []
    unconfirmed = []
    try:
        if was_busy["DSH"]:
            if await dsh_sess.request_cancel():
                stopped.append("DSH")
            else:
                unconfirmed.append("DSH")
    except Exception as e:  # noqa: BLE001
        logger.debug("叫停 DSH 失败: {}", e)
        if was_busy["DSH"]:
            unconfirmed.append("DSH")
    try:
        if was_busy["Agent"]:
            if await ag_sess.request_cancel():
                stopped.append("Agent")
            else:
                unconfirmed.append("Agent")
    except Exception as e:  # noqa: BLE001
        logger.debug("叫停 TeleAgent 失败: {}", e)
        if was_busy["Agent"]:
            unconfirmed.append("Agent")
    try:
        if was_busy["Codex"]:
            if await codex_sess.cancel():
                stopped.append("Codex")
            else:
                unconfirmed.append("Codex")
    except Exception as e:  # noqa: BLE001
        logger.debug("叫停 Codex 失败: {}", e)
        if was_busy["Codex"]:
            unconfirmed.append("Codex")
    if stopped:
        logger.info("用户 {} 手动停止了 {} 任务", ctx.user_id, "/".join(stopped))
        if unconfirmed:
            await ctx.finish(
                "✅ 已向 " + "/".join(stopped) + " 确认发送停止请求；"
                + "/".join(unconfirmed) + " 没有确认收到，请在对应应用中核对。"
            )
        else:
            await ctx.finish("✅ 已发送停止请求；等任务确认结束后，结果会发给你。")
        return
    if unconfirmed:
        await ctx.finish("⚠️ 找到了 " + "/".join(unconfirmed) + " 任务，但没有收到停止确认；请在对应应用中核对。")
        return
    await ctx.finish("没找到正在跑的任务。")


# ==========================================================================
# 转发
# ==========================================================================
def _claims(event: MessageEvent) -> bool:
    if not _private_only(event) or not config.DSH_ENABLED:
        return False
    text = event.get_plaintext().strip()
    hit, _ = triggers.strip(text)
    if hit:
        return True
    if text:
        return False
    kinds = {seg.type for seg in event.message}
    owner = state.attachment_waiting_owner(_key_of(event))
    if owner:
        # 触发词已经明确属于其它桥接时，不能因为 DSH 排序靠前就把
        # 后到的附件截走；附件缓存是共享的，真正的等待者会接收它。
        return owner == "dsh"
    # DSH 正在工作时，纯图片也必须交给 DSH，不能落到斗图/聊天兜底。
    # 文件本来就由桥接接住；这里补上 image，保证“工作中随时发附件”成立。
    try:
        if dsh.session_for(_key_of(event)).busy and ("file" in kinds or "image" in kinds):
            return True
    except Exception:  # noqa: BLE001
        pass
    if "file" in kinds:
        # 文件必须由桥接接住：聊天路径读不了文件内容
        return True
    if "image" in kinds:
        # 图片单独发时交给聊天路径自然回应；只有刚发过触发词、正在等附件时才抢过来
        return False
    return False


FEATURE = feature(
    "dsh",
    title="问DSH",    order=ORDER_DSH,
    help="问DSH xxx（仅限私聊；带完整工具的 agent，能读文件看图片）",
    guard=_claims,
    settings=[
        Setting("ENABLED", "bool", True, "开启「问DSH」转发", env="DSH_ENABLED"),
        Setting("BASE_URL", "text", "http://127.0.0.1:3080", "DSH 地址", env="DSH_BASE_URL"),
        Setting("TRIGGERS", "text", "问dsh,叫dsh,问问dsh,dsh,ds,/ds", "触发词（逗号分隔）",
                env="DSH_TRIGGERS"),
        Setting("TIMEOUT", "number", 1800, "等待上限（秒）", env="DSH_TIMEOUT"),
        Setting("PROGRESS_INTERVAL", "number", 90,
                "进度提示间隔（秒）—— 长任务每隔这么久发一条「还在做」",
                env="DSH_PROGRESS_INTERVAL", runtime_key="dsh_progress_interval"),
        Setting("PROGRESS_MAX", "number", 20, "最多发几条进度（之后只等、不刷屏）",
                env="DSH_PROGRESS_MAX", runtime_key="dsh_progress_max"),
        Setting("ATTACH_WAIT", "number", 10,
                "触发后等附件秒数（建议 8~15，QQ 会拆消息）",
                env="DSH_ATTACH_WAIT", runtime_key="dsh_attach_wait"),
        Setting("CWD", "text", "", "agent 的工作目录", env="DSH_CWD"),
    ],
)


def _attach_wait() -> float:
    try:
        return max(0.0, float(FEATURE.setting("ATTACH_WAIT") or 0))
    except (TypeError, ValueError):
        return max(0.0, float(config.DSH_ATTACH_WAIT or 0))


@FEATURE.on_state
def snapshot() -> dict:
    """让控制台一眼看出「是不是空跑」。"""
    rows = [["地址", config.DSH_BASE_URL],
            ["启用", "是" if config.DSH_ENABLED else "否"]]
    lists = []
    diags = dsh.all_diagnostics()
    if not diags:
        rows.append(["会话", "还没有（发一条「问DSH xxx」才会建）"])
    for d in diags:
        rows.append(["会话 " + d["chat_key"],
                     ("🔵 正在跑" if d["busy"] else "⚪ 空闲")
                     + "｜轮询 " + str(d["polls"]) + " 次｜最新 seq " + str(d["last_seen_seq"])])
        if d["busy"]:
            lists.append(["在等的那个会话", [
                "本轮用户消息 seq：" + str(d["our_seq"]),
                "轮询次数：" + str(d["polls"]) + "（每 1.5 秒一次）",
                "看到的最新 seq：" + str(d["last_seen_seq"]),
                "如果最新 seq 已经不再增长、而且 DSH 那边显示完成了，"
                "说明是「它跑完了但没认出来」——看日志里的「等 DSH 中」",
            ]])
    return {"rows": rows, "lists": lists}


def _join_names(items, limit: int = 3) -> str:
    """把附件名拼成「a、b、c 等 5 个附件」。"""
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
    triggered, body = triggers.strip(text)
    chat_key = ctx.key

    # ---------- 只有附件、没有触发词：落盘 + 缓存 + 提示 ----------
    if not triggered:
        items, problems = await files.save_segments(bot, event, event.message)
        image_items, image_problems = await files.save_images_with_problems(event, bot=bot)
        items += image_items
        problems += image_problems
        # 当前轮已经在 DSH 里运行：先收进独立队列，当前轮结束后自动续处理。
        # 不把它塞进公共缓存，避免被下一条普通触发词误捡走。
        if items and dsh.session_for(chat_key).busy:
            live_key = _live_attachment_key(chat_key)
            files.remember(live_key, items)
            _schedule_live_followup(ctx, chat_key)
            msg = ("📎 收到「" + _join_names(items)
                   + "」了，DSH 现在还在工作；当前轮完成后会自动接着处理，"
                     "不用重新输入触发词。")
            if problems:
                msg += "\n（" + "，".join(problems) + "）"
            await ctx.finish(msg)
            return
        if items:
            owner = state.attachment_waiting_owner(chat_key)
            files.remember(_attachment_key(chat_key) if owner == "dsh" else chat_key, items)
        waiting = time.time() - state.dsh_waiting_attach.get(chat_key, 0) < 30
        # 刚发过触发词、正在等附件：别再回一句提示，让那一轮直接带上
        if items and waiting:
            logger.info("附件已补上，交给正在等待的 DSH 转发: {}", [i["name"] for i in items])
            return
        if not items and not problems:
            return
        names = "、".join(i["name"] for i in items) or "附件"
        msg = "📎 收到「" + names + "」了"
        if problems:
            msg += "（" + "，".join(problems) + "）"
        if items:
            msg += "\n想让我处理的话，带上触发词发一次就行：\n问DSH 帮我看看这个文件"
        await ctx.finish(msg)

    # ---------- 带触发词：转给 DSH ----------
    # 1) 本条消息里的附件（先落盘，回执里就能把附件名一起带上）
    items, problems = await files.save_segments(bot, event, event.message)
    image_items, image_problems = await files.save_images_with_problems(event, bot=bot)
    items += image_items
    problems += image_problems
    # 2) 引用/回复那条消息里的附件
    quoted_items, quoted_problems = await files.save_quoted(bot, event)
    problems += quoted_problems
    fresh = items + quoted_items
    if fresh:
        files.remember(_attachment_key(chat_key), fresh)

    # 回执放在落盘之后：带上附件名，用户才知道附件真收到了
    # （以前只回「转给 DSH 了」，带图带文件都看不出来）
    if fresh:
        ack = "🧠 收到「" + _join_names(fresh) + "」，转给 DSH 了，稍等…"
    else:
        ack = "🧠 转给 DSH 了，稍等…"
    if problems:
        ack += "\n（" + "，".join(problems) + "）"
    await ctx.send(ack)

    # 3) 最近缓存（覆盖「先发文字后发文件」的情况）
    merged, seen = [], set()
    # dsh-live 也纳入下一次明确触发词：它覆盖机器人重启、后台续处理
    # 超时等场景，保证已收下的附件不会变成“落盘但永远没人读”。
    cached = (files.recent(_attachment_key(chat_key))
              + files.recent(chat_key)
              + files.recent(_live_attachment_key(chat_key)))
    for it in fresh + cached:
        key = str(it["path"])
        if key not in seen and _path_exists(it["path"]):
            seen.add(key)
            merged.append(it)

    # 4) 本条消息里的图片已经在上面 save_images 里落盘并进了 merged，
    #    这里只要准备图片块容器（以前这里又下载、又落盘了一遍：一轮两次 HTTP + 两份 inbox）
    image_urls = []

    # 5) 没有附件时，等一小会儿：QQ 常把「文字」和「附件」拆成两条消息，附件会晚几秒到
    attach_wait = _attach_wait()
    # 有明确任务正文时立即启动 DSH，后到的附件走上面的工作中队列；
    # 只有“问dsh”这种没有正文的消息才等一小会儿，给 QQ 拆分附件机会。
    if not body and not merged and not image_urls and attach_wait > 0:
        waited_items, waited = await files.wait_for_recent(
            chat_key, state.dsh_waiting_attach, attach_wait,
            cache_key=_attachment_key(chat_key))
        if waited_items:
            merged = [it for it in waited_items if _path_exists(it["path"])]
            logger.info("等待 {:.1f} 秒后收到附件，已并入本轮: {}",
                        waited, [i["name"] for i in merged])
            try:
                await ctx.send("📎 又收到「" + _join_names(merged) + "」，一起带给它")
            except Exception as e:  # noqa: BLE001
                logger.debug("补发附件回执失败: {}", e)

    # 6) 汇总里的图片（含刚等到的）都转成图片块，让模型直接看得见
    for it in merged:
        if it.get("kind") != "image" or len(image_urls) >= config.VISION_MAX_IMAGES:
            continue
        try:
            image_urls.append(await images.path_to_data_url(it["path"]))
        except Exception as e:  # noqa: BLE001
            logger.warning("图片转 data URL 失败: {}", e)

    # 聊天记录（合并转发）：协议端只给 id，得取回内容再交给 agent。
    # ⚠️ 必须放在下面那个「什么都没带」的判断**之前** —— 之前放在后面，
    # 光发「问dsh」（没内容）时会 UnboundLocalError；带内容时因为 Python 短路
    # 求值跳过了这个变量，测试反而看不出来（踩过）。
    try:
        fwd = await forward.read_event(bot, event,
                                      ids=ctx.state.get("forward_ids"))
    except Exception as e:  # noqa: BLE001
        logger.warning("展开转发记录失败: {}", e)
        fwd = {"text": "", "saved": []}
    fwd_text = fwd.get("text") or ""

    if not body and not image_urls and not merged and not fwd_text:
        await ctx.finish("想让 DSH 做什么？这样发：问DSH 帮我看看 xxx")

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

    # DSH 可能要跑很久，一边等一边给 QQ 发进度，别让对方干等
    session = dsh.session_for(chat_key)
    progress: dict = {}
    _t0 = time.time()
    _live[chat_key] = {"started": _t0, "progress": progress, "preview": prompt[:120]}
    # 流水账：日报/控制台要能看见「今天跑了几次」。**每跑一次就记一条**，
    # 别拿 dsh.pending()（那是没送达的补发名单，正常发完就空了 —— 日报因此
    # 一直显示「今天没跑任务」，用户发现的）
    dshlog.mark_running(chat_key, prompt)

    async def _on_progress(p):
        progress.clear()
        progress.update(p)

    # 先落一条「还没送达」的记录：万一机器人中途重启，DSH 会把这一轮跑完，
    # 但结果没人发 —— 启动时的 recover_pending() 靠这条记录补发（踩过）
    pending_id = dsh.mark_pending(chat_key, session.session_id, prompt)
    task = tasks.spawn(session.ask(prompt, image_urls or None, on_progress=_on_progress),
                       kind="dsh", title="DSH 任务", scope=chat_key)
    beats = 0
    try:
        while True:
            done, _ = await asyncio.wait(
                {task}, timeout=_interval())   # 控制台改了立刻生效，不用重启
            if task in done:
                break
            beats += 1
            if beats > _max_beats():
                continue  # 长任务不再刷屏，但继续等
            try:
                await ctx.send(_progress_text(progress))
            except Exception as e:  # noqa: BLE001
                logger.warning("发进度提示失败: {}", e)
        answer = task.result()
    except dsh.DshCancelled as e:
        files.forget(_attachment_key(chat_key))
        files.forget(chat_key)
        files.forget(_live_attachment_key(chat_key))
        dsh.clear_pending(pending_id)
        _live.pop(chat_key, None)
        dshlog.clear_running(chat_key)
        dshlog.record(chat_key, prompt, ok=False, elapsed=time.time() - _t0,
                      error="被叫停：" + str(e)[:80])
        await ctx.finish("⏹️ DSH 已停止。")
    except dsh.DshError as e:
        files.forget(_attachment_key(chat_key))
        files.forget(chat_key)
        files.forget(_live_attachment_key(chat_key))
        dsh.clear_pending(pending_id)
        _live.pop(chat_key, None)
        dshlog.clear_running(chat_key)
        dshlog.record(chat_key, prompt, ok=False, elapsed=time.time() - _t0,
                      error=str(e)[:160])
        logger.warning("DSH 转发失败: {}", e)
        # 发给用户的那句要过一遍翻译（比如 session/conflict 这种英文报错）
        await ctx.finish("😵 " + dsh.explain_error(str(e)))
    except asyncio.CancelledError:
        task.cancel()
        raise
    dsh.clear_pending(pending_id)        # 拿到结果了，不用补发
    _live.pop(chat_key, None)            # 跑完了，进度查询那里也要清掉
    dshlog.clear_running(chat_key)
    _elapsed = time.time() - _t0
    dshlog.record(chat_key, prompt, ok=bool(answer), elapsed=_elapsed,
                  chars=len(answer or ""),
                  head=(answer or "").replace("\n", " ")[:120],
                  error="" if answer else "这轮没给出文字回复")
    logger.info("DSH 跑完：{:.0f}s，{} 字", _elapsed, len(answer or ""))

    files.forget(_attachment_key(chat_key))  # 用过了就不重复带上
    files.forget(chat_key)                  # 清掉先发附件、后触发的公共缓存
    if not answer:
        await ctx.finish("🤔 DSH 这轮没给出文字回复。")
    await ctx.send(answer)


_TOOL_LABEL = {
    "bash": "在跑命令",
    "run_code": "在跑代码",
    "read_image": "在看图",
    "pwsh": "在跑命令",
    "terminal": "在跑命令",
    "read": "在读文件",
    "write": "在写文件",
    "edit": "在改文件",
    "glob": "在找文件",
    "grep": "在搜代码",
    "web_search": "在联网查",
    "read_page": "在读网页",
    "modlens_read_image": "在看图",
    "subagent": "派了个小任务",
    "subagent_fork": "派了个小任务",
    "todowrite": "在列计划",
    "todo_write": "在列计划",
}


# 正在跑的任务：chat_key -> {started, progress, preview}
# 「dsh进度」指令靠它回答「现在跑到哪了」，跑完/出错都会 pop 掉
_live: dict = {}
_live_followups: dict[str, asyncio.Task] = {}
_live_followup_failures: dict[str, int] = {}


async def _drain_live_attachments(ctx, chat_key: str) -> None:
    """等待当前 DSH 轮次结束，并把工作中收到的附件自动续交给同一会话。"""
    session = dsh.session_for(chat_key)
    key = _live_attachment_key(chat_key)
    current_queued = []
    reschedule = True
    try:
        while True:
            # DshSession 的锁会把并发 prompt 排队；这里显式等空闲，用户能
            # 先收到上一轮结果，随后看到“继续处理”的结果，顺序更清楚。
            wait_limit = max(60.0, float(config.DSH_TIMEOUT or 0) + 60.0)
            wait_started = time.time()
            while session.busy:
                if time.time() - wait_started >= wait_limit:
                    raise dsh.DshError("等待上一轮 DSH 任务结束超时，附件已保留")
                await asyncio.sleep(0.5)
            await asyncio.sleep(0.2)  # 合并同一批连续上传的附件
            queued = [i for i in files.recent(key) if _path_exists(i.get("path"))]
            if not queued:
                # 给同一时刻到达的附件一次机会；否则当前 task 还没 done，
                # 事件处理器不会重复 schedule。
                await asyncio.sleep(0.2)
                queued = [i for i in files.recent(key) if _path_exists(i.get("path"))]
            if not queued:
                _live_followup_failures.pop(chat_key, None)
                reschedule = False
                return
            current_queued = queued
            names = _join_names(queued)
            try:
                await ctx.send("📎 上一轮已结束，开始继续处理「" + names + "」…")
            except Exception as e:  # noqa: BLE001
                logger.debug("自动续处理回执失败: {}", e)
            # 先摘掉本批；续处理期间新到的附件会进入同一个 key，下一轮
            # while 会继续消费，不能在成功后用 forget 把新附件误删。
            files.forget(key)
            prompt = (
                "用户在你上一轮工作期间补发了附件。请继续处理这些附件，"
                "先用文件工具读取路径内容，再给出结果，不要要求用户重新发送。\n"
                + "\n".join("- " + str(i["path"]) for i in queued)
            )
            image_urls = []
            for item in queued:
                if item.get("kind") != "image" or len(image_urls) >= config.VISION_MAX_IMAGES:
                    continue
                try:
                    image_urls.append(await images.path_to_data_url(item["path"]))
                except Exception as e:  # noqa: BLE001
                    logger.warning("工作中补收的图片转 data URL 失败: {}", e)
            try:
                answer = await session.ask(prompt, image_urls or None,
                                           timeout=config.DSH_TIMEOUT)
            except dsh.DshCancelled:
                _live_followup_failures.pop(chat_key, None)
                reschedule = False
                # 这批附件是用户在工作期间主动补发、且已经摘出准备处理的；
                # 取消当前轮不等于撤回附件，保留给下一次明确触发词重试。
                files.remember(key, queued)
                await ctx.send("⏹️ DSH 已停止，补收到的附件已保留；带触发词可继续处理。")
                return
            except dsh.DshError as e:
                _live_followup_failures.pop(chat_key, None)
                reschedule = False
                # 失败不静默丢附件；保留到下一次明确触发词，或用户重试。
                files.remember(key, queued)
                await ctx.send("😵 " + dsh.explain_error(str(e)))
                return
            current_queued = []
            _live_followup_failures.pop(chat_key, None)
            if answer:
                await ctx.send(answer)
            else:
                await ctx.send("🤔 DSH 继续处理后没有给出文字回复。")
    except asyncio.CancelledError:
        raise
    except Exception as e:  # noqa: BLE001
        # 续处理的非业务异常也不能把当前批次留成无人消费的孤儿队列。
        # 保留附件并让 finally 重新调度一次；若仍失败，下一次明确触发词
        # 还能通过 handle_bridge 的 dsh-live 兜底接回，不静默丢失。
        failures = _live_followup_failures.get(chat_key, 0) + 1
        _live_followup_failures[chat_key] = failures
        reschedule = failures < 3
        if current_queued:
            files.remember(key, current_queued)
        logger.exception("自动续处理 DSH 附件失败: {}", e)
        if reschedule:
            await asyncio.sleep(min(5.0, 2 ** (failures - 1)))
        else:
            _live_followup_failures.pop(chat_key, None)
            try:
                await ctx.send("⚠️ 自动续处理连续失败，附件已保留；带触发词可稍后重试。")
            except Exception as send_error:  # noqa: BLE001
                logger.debug("自动续处理失败提示发送失败: {}", send_error)
    finally:
        current = asyncio.current_task()
        if _live_followups.get(chat_key) is current:
            _live_followups.pop(chat_key, None)
            # 处理结束前后若刚好又进了一批附件，补起下一次 drain，避免
            # “任务已 done、消息进队列、但没人再 schedule”的窄时序窗口。
            if reschedule and files.recent(key):
                _schedule_live_followup(ctx, chat_key)


def _schedule_live_followup(ctx, chat_key: str) -> None:
    current = _live_followups.get(chat_key)
    if current is not None and not current.done():
        return
    _live_followups[chat_key] = tasks.spawn(
        _drain_live_attachments(ctx, chat_key),
        kind="dsh-attachments", title="DSH 补收附件", scope=chat_key,
        swallow=True,
    )


def _interval() -> float:
    """进度提示间隔（秒）—— 实时读运行时设置，控制台改了立刻生效。"""
    try:
        v = float(runtime.get("dsh_progress_interval", config.DSH_PROGRESS_INTERVAL) or 0)
    except (TypeError, ValueError):
        v = float(config.DSH_PROGRESS_INTERVAL)
    return v if v >= 10 else 10.0        # 太快会刷屏，兜个底


def _max_beats() -> int:
    try:
        return int(runtime.get("dsh_progress_max", config.DSH_PROGRESS_MAX) or 0)
    except (TypeError, ValueError):
        return int(config.DSH_PROGRESS_MAX)


def live_progress(chat_key: str) -> dict | None:
    """这个会话现在有没有任务在跑；有就返回 {elapsed, progress, preview}。"""
    cur = _live.get(chat_key)
    if not cur:
        return None
    out = dict(cur)
    out["elapsed"] = int(time.time() - float(cur.get("started") or time.time()))
    return out


# ⚠️ 别把光秃秃的 "dsh" 也收进来 —— 那是「问DSH」的触发词（DSH_TRIGGERS 里有 dsh），
# 这里只认「dsh + 进度类词」或「看看/看下 + dsh (+ 进度类词)」
_ASK_PROGRESS = re.compile(
    r"^(?:dsh|DSH)\s*(?:进度|状态|在干嘛|干啥呢|怎么样了|跑到哪了|跑哪了)\s*$"
    r"|^(?:看看|看下|查一下|查下)\s*(?:dsh|DSH)\s*"
    r"(?:进度|状态|在干嘛|干啥呢|怎么样了|跑到哪了|跑哪了)?\s*$"
    r"|^进度$")


def _fmt_span(sec: int) -> str:
    m, s = divmod(max(0, int(sec)), 60)
    return (str(m) + " 分 " + str(s) + " 秒") if m else (str(s) + " 秒")


PROGRESS_FEATURE = feature(
    "dsh_progress",
    title="问DSH进度",
    order=ORDER_COMMAND,
    help="dsh进度（仅限私聊；看正在跑的任务到哪一步了）",
    patterns=[_ASK_PROGRESS],
    guard=_private_only,
)


@PROGRESS_FEATURE.on_message
async def handle_progress(ctx) -> None:
    cur = live_progress(ctx.key)
    if not cur:
        pend = [x for x in dsh.pending() if str(x.get("chat_key") or "") == ctx.key]
        if pend:
            await ctx.finish("📭 现在没有任务在跑，但有一条**没送达**的结果 —— "
                             "发「问dsh …」会触发补发，或者等它自己重试。")
        await ctx.finish("😴 这个会话现在没有 DSH 任务在跑。\n"
                         "发「问DSH 帮我看看…」让它干活；跑起来之后随时发「dsh进度」看进展。")
    p = cur.get("progress") or {}
    lines = ["📊 DSH 正在干活（已 " + _fmt_span(cur.get("elapsed")) + "）"]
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
    lines.append("每隔 " + str(int(_interval())) + " 秒自动播报一次；"
                 "发「停止」可以打断它。")
    await ctx.finish("\n".join(lines))



@PROGRESS_FEATURE.on_state
def snapshot_progress() -> dict:
    """控制台里这页显示最近几次 DSH 任务（流水账）。"""
    rows = []
    try:
        sm = dshlog.summary()
        rows.append(["今天跑了", str(sm["runs"]) + " 次（成功 " + str(sm["ok"])
                     + "，失败 " + str(sm["failed"]) + "）"])
        live = dshlog.running()
        rows.append(["现在在跑", str(len(live)) + " 个" if live else "没有"])
        rows.append(["累计记录", str(sm["total"]) + " 次"])
    except Exception as e:  # noqa: BLE001
        logger.debug("控制台读 DSH 流水账失败: {}", e)
    lists = []
    try:
        recent = dshlog.items()[:8]
        if recent:
            lists.append(["最近几次", [
                ("✅ " if i.get("ok") else "❌ ") + str(i.get("when")) + "　"
                + str(i.get("prompt"))[:36] + "（" + str(i.get("elapsed")) + "s"
                + ("，" + str(i.get("error"))[:24] if i.get("error") else "") + "）"
                for i in recent]])
    except Exception as e:  # noqa: BLE001
        logger.debug("控制台列 DSH 记录失败: {}", e)
    return {"rows": rows, "lists": lists}


def _progress_text(p: dict) -> str:
    """把进度变成一条 QQ 消息。"""
    if not p:
        return ("⏳ 排队中…（上一条还在跑）\n"
                "发「停止」可以打断它。")
    el = int(p.get("elapsed") or 0)
    mins, secs = divmod(el, 60)
    span = (str(mins) + " 分 " + str(secs) + " 秒") if mins else (str(secs) + " 秒")
    lines = ["⏳ 还在做…（已 " + span + "）"]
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
    """启动时扫一遍：上次有没有「DSH 跑完了、但结果没发出去」的。

    机器人重启不会让 DSH 停下，它会继续把那一轮跑完 —— 但结果没人发给用户。
    靠 core.dsh 落盘的 dsh_pending 记录把它们补上。
    **发成功了才删记录**，失败了留着下次启动再试。
    """
    try:
        items = await dsh.recover_pending()
    except Exception as e:  # noqa: BLE001
        logger.warning("补发未送达的 DSH 结果失败: {}", e)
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
            dsh.clear_pending(pid)
            continue
        kind, _, tid = chat_key.partition(":")
        head = "📮 上次那个任务，你不在的时候它跑完了：\n\n"
        sent = False
        for bot in bots:                 # 多个连接时挨个试，谁能发出去算谁的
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
            dsh.clear_pending(pid)       # 发出去了才删
            logger.info("已补发结果到 {}", chat_key)
        else:
            logger.warning("补发到 {} 失败，记录留着下次再试", chat_key)


scheduler.once_in(25, _recover, name="补发未送达的 DSH 结果")
