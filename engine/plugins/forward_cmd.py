"""看聊天记录：别人转发一段聊天记录过来，机器人能读。

QQ 转发聊天记录时，协议端只给一个 id（`[forward:id=xxx]`），以前不取内容，
所以机器人只会说「我只看到一行字」。现在会把内容取回来喂给模型，
**记录里的图片也会下载下来给视觉模型看**（不然它只能看到占位符 [图片]）。

用法：
    直接转发一段聊天记录过来      -> 机器人总结重点
    转发 + 一句要求（这个重点讲啥）-> 按你的要求答
    回复某条转发记录再说句话        -> 也能读（走聊天的兜底展开）

在控制台「聊天记录」页可以整体关掉，也能改最多读多少条 / 多少字 / 几张图。
"""
import time
from pathlib import Path

from nonebot.log import logger

from core import chatlog, config, deepseek, files, forward, images, names, state
from core.feature import ORDER_SPECIFIC, Setting, feature

def _matches(event, state=None):
    return bool((state or {}).get("forward_ids")
                or forward.find_ids(getattr(event, "message", None)))


FEATURE = feature(
    "forward",
    title="聊天记录",
    # 要压在「聊天」前面：转发记录的正文在协议端是个 id，
    # 让兜底闲聊接了就只会说「我只看到一行字」
    order=ORDER_SPECIFIC,
    help="转发一段聊天记录过来，我读给你听",
    settings=[
        Setting("ENABLED", "bool", True, "开启看聊天记录", env="FORWARD_ENABLED"),
        Setting("MAX_MSGS", "number", 200, "最多读多少条", env="FORWARD_MAX_MSGS"),
        Setting("MAX_CHARS", "number", 6000, "最多读多少字（超了截断）", env="FORWARD_MAX_CHARS"),
        Setting("MAX_IMAGES", "number", 4, "最多看图库里几张图", env="FORWARD_MAX_IMAGES"),
    ],
    guard=_matches,
)


@FEATURE.on_state
def snapshot() -> dict:
    return {"rows": [
        ["单次上限", str(FEATURE.setting("MAX_MSGS")) + " 条 / "
         + str(FEATURE.setting("MAX_CHARS")) + " 字 / "
         + str(FEATURE.setting("MAX_IMAGES")) + " 张图"],
    ]}


_SYSTEM = (
    "下面是用户从 QQ 转发过来的一段聊天记录，格式是「昵称：内容」。\n"
    "如果记录里有图片，图片会一起给你，请结合图片内容回答（不要说你只看到占位符）。\n"
    "回答要短、像 QQ 聊天那样，不要 Markdown 表格。\n"
    "直接回答用户的问题；用户没提要求就概括重点。"
)


@FEATURE.on_message
async def handle(ctx) -> None:
    data = await forward.read_event(
        ctx.bot, ctx.event,
        int(FEATURE.setting("MAX_MSGS") or forward.MAX_MSGS),
        int(FEATURE.setting("MAX_CHARS") or forward.MAX_CHARS),
        ids=ctx.state.get("forward_ids"),
    )
    text = data["text"]
    if not text:
        await ctx.finish("😵 这条聊天记录我没取到内容，可能是转发的太多了或者过期了，再转一次试试？")

    # 记录里的图片：自己下载，交给视觉模型（不然模型只看到 [图片] 三个字）
    limit = int(FEATURE.setting("MAX_IMAGES") or config.VISION_MAX_IMAGES)
    image_urls = []
    for seg in data["images"][:limit]:
        try:
            image_urls.append(await images.segment_to_data_url(seg, bot=ctx.bot))
        except Exception as e:  # noqa: BLE001
            logger.warning("下载聊天记录里的图片失败: {}", e)

    logger.info("聊天记录已展开 {} 字 / {} 张图（共 {} 条）",
                len(text), len(image_urls), data["count"])

    # 记录里的图落盘到 data/inbox/，并放进本会话的附件缓存 ——
    # 这样用户接着说「问DSH 看看这些表情包」时，DSH 能直接读到这些文件。
    saved = await forward.save_images(data["images"])
    if saved:
        try:
            files.remember(ctx.key, [{"path": Path(p), "name": Path(p).name,
                                      "kind": "image", "ts": time.time()} for p in saved])
        except Exception as e:  # noqa: BLE001
            logger.warning("转发图片放进附件缓存失败: {}", e)

    await ctx.send("📜 读到了，正在看…")

    ask = ctx.text or "把这段聊天记录的重点说一下：谁在说、说了什么、有没有需要我做事的地方。"
    prompt = ask + "\n\n【聊天记录】\n" + text
    if data["images"] and not image_urls:
        prompt += "\n（记录里本来有 " + str(len(data["images"])) + " 张图，但我没下下来）"
    try:
        if image_urls:
            answer = await deepseek.chat_vision(prompt, image_urls, system=_SYSTEM, max_tokens=1600)
        else:
            answer = await deepseek.chat_text(
                [{"role": "system", "content": _SYSTEM},
                 {"role": "user", "content": prompt}], max_tokens=1600)
    except deepseek.DeepSeekError as e:
        await ctx.finish("😵 读是读到了，但总结失败：" + str(e)[:100])

    answer = (answer or "").strip()
    if not answer:
        answer = "📜 记录我读到了，但不知道说啥好：\n" + text[:300]

    # 把这一轮写进发送者自己的对话线：不然群聊共享线没有名字，
    # 也会让后续追问和聊天主链路读不到同一份记录。
    history_key = ctx.hist_key
    speaker_name = ""
    try:
        speaker_name = (await names.member_name(ctx.bot, ctx.group_id, ctx.user_id)
                        if ctx.is_group else await names.friend_name(ctx.bot, ctx.user_id))
    except Exception as e:  # noqa: BLE001
        logger.debug("读取转发记录发送者名字失败: {}", e)
    # 把这一轮也写进对话记忆：不然用户紧接着问「看得见吗」，
    # 闲聊那条路径完全不知道刚读过一段记录，会答得驴唇不对马嘴（踩过）
    try:
        chatlog.append(history_key, "user", "[用户转发了一段聊天记录] " + text[:2000],
                       name=speaker_name, kind="forward")
        chatlog.append(history_key, "assistant", answer, kind="forward")
    except Exception as e:  # noqa: BLE001
        logger.warning("聊天记录写入对话日志失败: {}", e)
    # 再留一份短的，给紧接着的追问当上下文用
    state.recent_forward[history_key] = (time.time(), text)

    await ctx.finish(answer)
