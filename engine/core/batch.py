"""攒批：等对方把话说完，再一次回。

**为什么需要**（用户报的两个问题，其实是同一件事的两面）：

1. **霸屏**：很多人喜欢一句一句发（"今天这游戏" / "真垃圾" / "服了"），
   一条一回就是刷屏 —— 她自己把聊天记录顶满了。
2. **误判**：一个人吐槽游戏分了好几句，其中一句**没有主语**（"真垃圾"），
   单独看就像在骂她 → 好感/心情莫名其妙被扣。

两件事的根子是**把半句话当成一整句**在处理。所以：消息先攒着，
等对方**停下来**（默认 3.5 秒没新消息）再合成一段走一遍决策和回复。

设计上的几个点：
- **攒的是同一个发送者会话**（群按群+人、私聊按人），不同人互不干扰。
- **@ 也攒**：被 @ 的人经常是"@你"+"问题"分两条发，分开处理反而更傻。
  真急着回可以把这个开关关掉（`BATCH_WAIT=0` 就是一条一回，回到老行为）。
- **攒够上限立刻发**（默认 6 条）：防止有人一直发个不停、她永远不开口。
- **不落盘**：进程重启时那半句本来就过时了，落盘反而会在重启后突然回一句风马牛不相及的话。
"""
import asyncio
import time

from nonebot.log import logger
from nonebot.exception import FinishedException

from . import health, tasks

# scope -> {"items": [{"ctx", "text", "sender_id", "sender_name", "message_id"}],
#           "ctx": ctx, "task": Task, "at": ts}
_pend = {}
DEFAULT_WAIT = 3.5
DEFAULT_MAX = 6
MAX_CHARS = 1200
_TRUNCATION_NOTE = "\n[连续消息过长，后面的内容已截断]"


def _truncate(text: str) -> str:
    """保留长度上限，同时明确告诉模型发生过截断，避免静默丢语义。"""
    if len(text) <= MAX_CHARS:
        return text
    room = max(0, MAX_CHARS - len(_TRUNCATION_NOTE))
    return text[:room] + _TRUNCATION_NOTE


def enabled() -> bool:
    from . import runtime

    try:
        return float(runtime.get_setting("batch_wait", DEFAULT_WAIT)) > 0
    except (TypeError, ValueError):
        return True


def wait_seconds() -> float:
    from . import runtime

    try:
        w = float(runtime.get_setting("batch_wait", DEFAULT_WAIT))
    except (TypeError, ValueError):
        return DEFAULT_WAIT
    return max(0.0, min(30.0, w))


def max_msgs() -> int:
    from . import runtime

    try:
        return max(1, min(30, int(float(runtime.get_setting("batch_max", DEFAULT_MAX)))))
    except (TypeError, ValueError):
        return DEFAULT_MAX


def merge(texts: list) -> str:
    """把几条合成一段。**纯函数**，好测。

    用换行接：模型读起来就是"他连着说了几句"，比拼成一行更容易理解
    （也保留了"这是分几条发的"这个信息）。
    """
    out = []
    for t in texts or []:
        s = str(t or "").strip()
        if s:
            out.append(s)
    text = "\n".join(out)
    return _truncate(text)


def _sender_id(ctx) -> str:
    return str(getattr(ctx, "user_id", "") or "").strip()


def _sender_name(ctx) -> str:
    """只取已经由上游解析好的名字，不在攒批层发 QQ API 请求。"""
    value = getattr(ctx, "state", None)
    if isinstance(value, dict):
        name = value.get("sender_name")
        if name:
            return str(name).strip()
    return ""


def merge_items(items: list) -> str:
    """合并带上下文的消息；不同发送者时给每行补身份，防止语义焊死。"""
    items = [x for x in (items or []) if str(x.get("text") or "").strip()]
    sender_ids = {str(x.get("sender_id") or "") for x in items}
    sender_ids.discard("")
    if len(sender_ids) <= 1:
        return merge([x.get("text") for x in items])
    lines = []
    for item in items:
        text = str(item.get("text") or "").strip()
        if not text:
            continue
        who = str(item.get("sender_name") or item.get("sender_id") or "群友").strip()
        lines.append(who + "：" + text)
    return _truncate("\n".join(lines))


def should_batch(text: str) -> bool:
    """这条该不该攒着。空消息不攒（没什么可合的）。"""
    return bool(enabled() and str(text or "").strip())


def pending_scopes() -> list:
    """现在正在攒批的会话（控制台显示用）。"""
    return [s for s, rec in _pend.items() if rec.get("items")]


def pending(scope: str) -> int:
    return len(_pend.get(scope, {}).get("items") or [])


def clear(scope: str = "") -> None:
    """清掉待处理的（测试和"立刻停"用）。"""
    for s in ([scope] if scope else list(_pend)):
        rec = _pend.pop(s, None)
        if rec and rec.get("task"):
            rec["task"].cancel()


async def offer(scope: str, ctx, text: str, runner) -> int:
    """攒一条。返回现在攒了几条。

    `runner(ctx)` 是真正干活的（聊天处理器）；到点后用它跑**最后那条** ctx，
    但 text 换成合并后的。原始 ctx 会挂在 `ctx.state["batch_items"]`，由上层
    继续聚合每一条消息自己的引用、图片和文件，避免附件跟着最后一条消息丢失。
    """
    sender_id = _sender_id(ctx)
    rec = _pend.get(scope)
    # 这是防御性保护：正常调用方已经用“群+人”分桶；如果未来有调用方
    # 又传回了全群 key，宁可让这一条走单条，也不能把不同人的消息焊在一起。
    if rec and sender_id:
        old_ids = {str(x.get("sender_id") or "") for x in rec.get("items") or []}
        old_ids.discard("")
        if old_ids and sender_id not in old_ids:
            logger.warning("攒批身份冲突：{} 中已有 {}，当前是 {}，拒绝跨人合并",
                           scope, ",".join(sorted(old_ids)), sender_id)
            raise ValueError("batch sender mismatch")
    if rec is None:
        rec = {"items": [], "ctx": None, "task": None, "at": 0.0}
        _pend[scope] = rec
    event = getattr(ctx, "event", None)
    message_id = (getattr(event, "message_id", "") or
                  getattr(ctx, "message_id", ""))
    item = {
        "ctx": ctx,
        "text": str(text or "").strip(),
        "sender_id": sender_id,
        "sender_name": _sender_name(ctx),
        "message_id": str(message_id or ""),
        "history_scope": str(getattr(ctx, "hist_key", scope)),
        "persona_id": str((getattr(ctx, "state", None) or {}).get("chat_persona_id") or ""),
        "event_time": getattr(event, "time", None),
    }
    rec["items"].append(item)
    # The last ctx.text is replaced by the model batch at replay. Keep the
    # original platform input for history, including early failure exits.
    if isinstance(getattr(ctx, "state", None), dict):
        ctx.state["chat_source_item"] = item
    rec["ctx"] = ctx
    rec["at"] = time.time()
    old_task = rec.get("task")
    if old_task:
        old_task.cancel()
    if len(rec["items"]) >= max_msgs():
        # 如果上一个 sleep 任务尚未真正开始，单纯 cancel 会留下一个“从未
        # await 的 coroutine”警告。等它结束再立刻处理这一批。
        if old_task:
            await asyncio.gather(old_task, return_exceptions=True)
        logger.info("攒批：{} 已经连着发了 {} 条，不等了，现在就处理", scope, len(rec["items"]))
        return await _fire(scope, runner, immediate=True)
    rec["task"] = tasks.spawn(_later(scope, runner), kind="chat.batch",
                               title="等待合并消息", scope=scope)
    return len(rec["items"])


def cancel_recalled(scope: str, message_id) -> bool:
    """从待处理批次里移除一条被撤回的消息。

    只取消对应消息；同一发送者在窗口内的其它消息仍然可以合并，避免
    “撤回一句”误伤整段正常对话。
    """
    wanted = str(message_id or "")
    if not wanted:
        return False
    rec = _pend.get(scope)
    if not rec:
        return False
    items = rec.get("items") or []
    kept = [x for x in items if str(x.get("message_id") or "") != wanted]
    if len(kept) == len(items):
        return False
    if not kept:
        _pend.pop(scope, None)
        task = rec.get("task")
        if task:
            task.cancel()
        return True
    rec["items"] = kept
    rec["ctx"] = kept[-1].get("ctx")
    return True


async def _later(scope: str, runner) -> None:
    try:
        await asyncio.sleep(wait_seconds())
    except asyncio.CancelledError:
        return                      # 又来了一条 → 重新计时
    await _fire(scope, runner)


async def _fire(scope: str, runner, *, immediate: bool = False) -> int:
    rec = _pend.pop(scope, None)
    if not rec:
        return 0
    items = rec.get("items") or []
    ctx = rec.get("ctx")
    if not items or ctx is None:
        return 0
    if len(items) > 1:
        logger.info("攒批：{} 的 {} 条合成一段再回", scope, len(items))
    try:
        ctx.text = merge_items(items)  # 合并后重放，但把每条原始 ctx 留给附件/引用聚合
        # ⚠️ 必须打标记：不然重放会再走一遍上面的"攒批"检查，**又把自己塞回队列**，
        #    永远不回（真机踩到：攒批日志打了，然后什么都没有）。
        if getattr(ctx, "state", None) is not None:
            ctx.state["batch_done"] = True
            ctx.state["batch_items"] = items
    except Exception as e:  # noqa: BLE001
        logger.warning("攒批合并失败: {}", e)
        return 0
    try:
        await runner(ctx)
    except asyncio.CancelledError:
        raise
    except FinishedException:
        # ctx.finish() 是 NoneBot 的正常短路，不应被后台攒批任务记成错误。
        return len(items)
    except Exception as e:  # noqa: BLE001
        # 后台任务里抛异常没人接，会变成"静默不回" —— 必须自己记下来
        eid = health.new_error_id()
        logger.exception("攒批处理出错（{}）[错误号 {}]: {}", scope, eid, e)
        health.record_error("chat", eid, type(e).__name__ + ": " + str(e))
        try:
            await ctx.send("😵 刚才那段没接住，已经记下来了。要是还没回，重新发我一次就行。")
        except Exception as send_error:  # noqa: BLE001
            logger.warning("攒批错误提示也没发出去（{}）: {}", type(send_error).__name__, send_error)
    return len(items)
