"""把私聊中的「问Codex」交给本机 Codex app-server。"""
import time
from pathlib import Path

from nonebot.adapters.onebot.v11 import GroupMessageEvent, MessageEvent
from nonebot.log import logger

from core import (codex, codexlog, config, dshlog, files, send as send_mod,
                  state, triggers)
from core.feature import ORDER_DSH, Setting, feature


def _private_only(event: MessageEvent) -> bool:
    return not isinstance(event, GroupMessageEvent)


def _key_of(event: MessageEvent) -> str:
    if isinstance(event, GroupMessageEvent):
        return "group:" + str(event.group_id)
    return "private:" + str(event.user_id)


def _attachment_key(chat_key: str) -> str:
    return files.channel_key(chat_key, "codex")


def _path_exists(path) -> bool:
    try:
        return Path(str(path)).is_file()
    except (OSError, TypeError, ValueError):
        return False


def _join_names(items, limit: int = 3) -> str:
    names = [str(item.get("name") or "附件") for item in items]
    if not names:
        return "附件"
    if len(names) > limit:
        return "、".join(names[:limit]) + " 等 " + str(len(names)) + " 个附件"
    return "、".join(names)


def _user_error(exc: Exception, limit: int = 180) -> str:
    """把 Codex 的失败原因压成可发 QQ 的短提示，避免只回一句空话。"""
    raw = " ".join(str(exc or "").split())
    low = raw.lower()
    if "active writer" in low:
        text = "这条 Codex 会话正被另一个客户端占用"
    elif "responsestreamdisconnected" in low or "reconnecting" in low:
        text = "Codex 上游连接中断（它这次没有重连完成）"
    elif raw:
        text = raw
    else:
        text = "未知错误"
    return text[:limit] + ("…" if len(text) > limit else "")


def _claims(event: MessageEvent) -> bool:
    if not _private_only(event) or not config.CODEX_ENABLED:
        return False
    hit, _ = triggers.strip_with(event.get_plaintext().strip(), config.CODEX_TRIGGERS)
    if hit:
        return True
    if event.get_plaintext().strip():
        return False
    kinds = {getattr(seg, "type", "") for seg in event.message}
    owner = state.attachment_waiting_owner(_key_of(event))
    if owner:
        return owner == "codex"
    # 没有等待者时保留一个“先发附件、后发触发词”的兜底，但只在
    # DSH 和 Agent 都关闭时接管，避免它抢走另一个通道的共享缓存入口。
    return "file" in kinds and not config.DSH_ENABLED and not config.TELEAGENT_ENABLED


FEATURE = feature(
    "codex",
    title="问Codex",
    order=ORDER_DSH,
    help="问codex xxx（仅限私聊；调用本机已登录的 Codex）",
    guard=_claims,
    settings=[
        Setting("ENABLED", "bool", True, "开启「问Codex」转发", env="CODEX_ENABLED"),
        Setting("EXECUTABLE", "text", "", "Codex 程序路径（留空自动寻找）", env="CODEX_EXECUTABLE"),
        Setting("HOME", "text", "", "Codex 数据目录（留空使用本机 ~/.codex）", env="CODEX_HOME"),
        Setting("CWD", "text", "", "Codex 默认工作目录", env="CODEX_CWD"),
        Setting("MODEL", "text", "", "留空使用 Codex 默认模型", env="CODEX_MODEL"),
        Setting("SANDBOX", "select", "read-only", "权限：read-only / workspace-write",
                choices=(("read-only", "只读（推荐）"), ("workspace-write", "允许修改工作区")),
                env="CODEX_SANDBOX"),
        Setting("TRIGGERS", "text", "问codex,叫codex,问问codex,codex,/codex", "触发词（逗号分隔）", env="CODEX_TRIGGERS"),
        Setting("TIMEOUT", "number", 1800, "等待上限（秒）", env="CODEX_TIMEOUT"),
        Setting("ATTACH_WAIT", "number", 10,
                "触发后等附件秒数（建议 8~15，QQ 会拆消息）",
                env="CODEX_ATTACH_WAIT", runtime_key="codex_attach_wait"),
    ],
)


def _attach_wait() -> float:
    try:
        return max(0.0, float(FEATURE.setting("ATTACH_WAIT") or 0))
    except (TypeError, ValueError):
        return max(0.0, float(config.CODEX_ATTACH_WAIT or 0))


@FEATURE.on_state
def snapshot() -> dict:
    exe = codex.executable()
    running = bool(getattr(codex._SERVER, "proc", None)
                   and codex._SERVER.proc.returncode is None)
    rows = [["状态", "通道运行中 ✅" if running else ("程序已找到，首次使用时启动" if exe else "找不到 Codex 程序 ⚠️")],
            ["程序", exe or "请填写 Codex 程序路径"],
            ["触发词", " / ".join(config.CODEX_TRIGGERS) or "（空）"],
            ["工作目录", config.CODEX_CWD],
            ["权限", config.CODEX_SANDBOX]]
    for d in codex.all_diagnostics():
        rows.append(["私聊 " + d["chat_key"], "运行中" if d["busy"] else "空闲"])
    records = codexlog.items()
    rows.append(["工作记录", str(len(records)) + " 条（本地完整留档）"])
    lists = [["最近 Codex 工作", [
        str(item.get("when") or "") + "｜" +
        ("成功" if item.get("ok") else ("执行中" if item.get("status") == "running" else "失败")) +
        "｜" + str(item.get("prompt") or "")[:80]
        for item in records[:8]
    ]]]
    return {"rows": rows, "lists": lists}


@FEATURE.on_message
async def handle(ctx) -> None:
    bot, event = ctx.bot, ctx.event
    triggered, body = triggers.strip_with(event.get_plaintext().strip(), config.CODEX_TRIGGERS)
    if not triggered:
        items, problems = await files.save_segments(bot, event, event.message)
        image_items, image_problems = await files.save_images_with_problems(event, bot=bot)
        items += image_items
        problems += image_problems
        if items:
            owner = state.attachment_waiting_owner(ctx.key)
            files.remember(_attachment_key(ctx.key) if owner == "codex" else ctx.key, items)
        if items and state.attachment_waiting_owner(ctx.key) == "codex":
            logger.info("附件已补上，交给正在等待的 Codex: {}", [i["name"] for i in items])
            return
        if not items and not problems:
            return
        msg = "📎 收到「" + _join_names(items) + "」了"
        if problems:
            msg += "（" + "，".join(problems) + "）"
        if items:
            msg += "\n想让 Codex 处理的话，带上触发词发一次就行：\n问codex 帮我看看这个文件"
        await ctx.finish(msg)

    # 触发消息和附件可能是两条 QQ 事件；当前消息、引用消息和短时缓存
    # 统一合并，等附件的行为与 DSH/Agent 保持一致。
    items, problems = await files.save_segments(bot, event, event.message)
    image_items, image_problems = await files.save_images_with_problems(event, bot=bot)
    items += image_items
    problems += image_problems
    quoted_items, quoted_problems = await files.save_quoted(bot, event)
    problems += quoted_problems
    fresh = items + quoted_items
    if fresh:
        files.remember(_attachment_key(ctx.key), fresh)

    merged, seen = [], set()
    cached = files.recent(_attachment_key(ctx.key)) + files.recent(ctx.key)
    for item in fresh + cached:
        path = str(item.get("path") or "")
        if path and path not in seen and _path_exists(path):
            seen.add(path)
            merged.append(item)

    attach_wait = _attach_wait()
    if not merged and attach_wait > 0:
        waited_items, waited = await files.wait_for_recent(
            ctx.key, state.codex_waiting_attach, attach_wait,
            cache_key=_attachment_key(ctx.key))
        if waited_items:
            merged = [item for item in waited_items if _path_exists(item.get("path"))]
            logger.info("等待 {:.1f} 秒后收到附件，已并入本轮 Codex: {}",
                        waited, [i["name"] for i in merged])
            try:
                await ctx.send("📎 又收到「" + _join_names(merged) + "」，一起带给 Codex")
            except Exception as e:  # noqa: BLE001
                logger.debug("补发 Codex 附件回执失败: {}", e)

    # 公共待认领缓存和本通道缓存都只允许被这一轮消费一次。
    # 成功/失败清理在桥接结束处继续执行，避免旧附件污染下一次请求。

    if not body and not merged:
        await ctx.finish("想让 Codex 做什么？这样发：问codex 帮我看看项目")

    prompt = body
    if not prompt:
        prompt = "看看这些附件"
    if merged:
        prompt += ("\n\n[用户从 QQ 发来的附件，已保存到本地。请先读取这些路径再回答，"
                   "不要说附件缺失]\n")
        prompt += "\n".join("- " + str(item["path"]) for item in merged)
    if problems:
        prompt += "\n\n[以下附件没有成功保存]\n" + "\n".join("- " + str(i) for i in problems)

    if merged:
        await ctx.send("🧠 收到「" + _join_names(merged) + "」，已转给本机 Codex，稍等…")
    else:
        await ctx.send("🧠 已转给本机 Codex 了，稍等…")
    session = codex.session_for(ctx.key)
    t0 = time.time()
    before = session.diagnostics()
    record_id = codexlog.begin(ctx.key, prompt, before.get("thread_id", ""))
    dshlog.mark_running(ctx.key, prompt, kind="codex")
    try:
        answer = await session.ask(prompt)
    except codex.CodexError as e:
        diag = session.diagnostics()
        codexlog.finish(record_id, thread_id=diag.get("thread_id", ""),
                        ok=False, elapsed=time.time() - t0, error=str(e))
        dshlog.record(ctx.key, prompt, ok=False, elapsed=time.time() - t0,
                      error=str(e)[:160], kind="codex")
        logger.warning("Codex 转发失败：{}", e)
        await ctx.finish("😵 Codex 没接上：" + _user_error(e) +
                         "。详细错误已记入工作记录。")
    except Exception as e:  # noqa: BLE001
        diag = session.diagnostics()
        codexlog.finish(record_id, thread_id=diag.get("thread_id", ""),
                        ok=False, elapsed=time.time() - t0,
                        error=type(e).__name__ + ": " + str(e))
        dshlog.record(ctx.key, prompt, ok=False, elapsed=time.time() - t0,
                      error=str(e)[:160], kind="codex")
        logger.exception("Codex 桥接出现未预期错误")
        await ctx.finish("😵 Codex 通道出错了：" + _user_error(e) +
                         "。详细错误已记入工作记录。")
    finally:
        dshlog.clear_running(ctx.key, kind="codex")
        files.forget(_attachment_key(ctx.key))
        files.forget(ctx.key)
    text = answer.text if isinstance(answer, codex.CodexAnswer) else str(answer or "")
    images = answer.images if isinstance(answer, codex.CodexAnswer) else []
    diag = session.diagnostics()
    codexlog.finish(record_id, thread_id=diag.get("thread_id", ""),
                    turn_id=diag.get("turn_id", ""), answer=text, images=images,
                    ok=bool(text or images), elapsed=time.time() - t0)
    dshlog.record(ctx.key, prompt, ok=bool(text or images), elapsed=time.time() - t0,
                  chars=len(text), head=text[:120], kind="codex")
    if text:
        await ctx.send(text)
    for path in images:
        await send_mod.send_image(ctx.bot, ctx.event, path)
    if not text and not images:
        await ctx.send("🤔 Codex 这轮没有给出文字或图片回复。")
    await ctx.finish()


def cancel_for(chat_key: str):
    return codex.session_for(chat_key).cancel()
