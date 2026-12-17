"""Safe background compaction for durable conversation history.

The chat plugin owns message routing and replies; this module owns the
read-summarize-validate-commit lifecycle so persistence rules stay isolated
from event-handler code.
"""
from nonebot.log import logger

from . import chatlog, config, deepseek

_COMPACTING_DIALOGS: set[str] = set()


def schedule_if_needed(key: str) -> bool:
    """Schedule one background summary when this conversation crosses its limit."""
    if not config.CHATLOG_ENABLED or not chatlog.needs_compact(key):
        return False
    from . import tasks

    tasks.spawn(
        compact_dialog(key), kind="chat.compact", scope=key,
        title="压缩对话上下文", swallow=True,
    )
    return True


async def compact_dialog(key: str) -> None:
    """Summarize an old prefix and commit only if its source snapshot is current."""
    if key in _COMPACTING_DIALOGS:
        return
    _COMPACTING_DIALOGS.add(key)
    try:
        snapshot = chatlog.compaction_snapshot(key)
        text = str(snapshot.get("text") or "")
        if not text:
            return
        old = str(snapshot.get("summary") or "")
        payload = (("已有摘要：\n" + old + "\n\n") if old else "") + "新增对话：\n" + text
        payload = payload[-6000:]
        try:
            from . import companion_memory
            chosen_model = companion_memory.utility_model() or config.MODEL
        except Exception:  # noqa: BLE001
            chosen_model = getattr(config, "UTILITY_MODEL", "") or config.MODEL
        new = await deepseek.chat_text([
            {"role": "system", "content":
                "把下面的对话压缩成一段简明摘要：保留事实、对方的偏好习惯、"
                "还没做完的事、已经做出的结论；去掉寒暄和重复。"
                "转发记录处理结果只是在整理别人的材料，不代表我亲身经历过，"
                "也不自动代表用户自己的事实；发送记录只说明发过图片，不要写入工具实现细节。"
                "直接输出摘要正文，不要标题、不要客套。"},
            {"role": "user", "content": payload},
        ], max_tokens=1600, model=chosen_model)
        if (new or "").strip():
            if chatlog.commit_compaction(key, snapshot, new.strip()):
                logger.info("对话摘要已更新 [{}] {} 字", key, len(new))
            else:
                logger.info("对话摘要快照已过期，保留原始消息等待下轮重试 [{}]", key)
    except Exception as e:  # noqa: BLE001
        logger.warning("压缩对话失败: {}", e)
    finally:
        _COMPACTING_DIALOGS.discard(key)
