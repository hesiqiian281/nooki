"""屏幕截图（**只在私聊、只给管理员**）。

    截图 / 看看我的屏幕 / 屏幕截图 / 截个屏

为什么要它：用户前台挂着 DSH 在跑长任务，人在外面（手机上看 QQ）想知道
「现在跑到哪一步了 / 有没有弹窗报错」，让他发一句就能拿到一张桌面截图。

安全约束（很重要，别放宽）：
- **只认私聊**：群里发「截图」相当于把屏幕摊给一屋子人看
- **只认管理员**：`BOT_ADMINS` 里的人才能用
- 图只发给「发指令的那个人」，且不落进聊天记录（`data/tmp/` 是临时目录，会被清理）
- 采不到（锁屏 / 远程会话断开 / 没有桌面会话）时明确报错，不静默失败
"""
import asyncio
import io
import time

from nonebot.log import logger

from core import config
from core.feature import ORDER_ACTION, Setting, feature

_KEYWORDS = ("截图", "屏幕截图", "截个屏", "截屏", "看看我的屏幕", "看看屏幕",
             "看下屏幕", "看我的屏幕", "看下我的屏幕", "屏幕什么样")


def _claims(event) -> bool:
    """只认私聊 + 管理员（群里/别人发的一律不理，交给闲聊兜底）。"""
    from nonebot.adapters.onebot.v11 import GroupMessageEvent

    if isinstance(event, GroupMessageEvent):
        return False
    uid = str(getattr(event, "user_id", ""))
    if uid not in config.BOT_ADMINS:
        return False
    text = (event.get_plaintext() or "").strip()
    return any(k in text for k in _KEYWORDS) and len(text) <= 20


HELP = "📷 私聊里发「截图」（或「看看我的屏幕」）→ 我把当前桌面截一张发给你"


def _grab(all_screens: bool, max_width: int):
    """截一张图，返回 (bytes, 宽, 高)。采不到就抛异常，由调用方告诉用户。"""
    from PIL import ImageGrab

    img = ImageGrab.grab(all_screens=all_screens)
    if max_width and img.width > max_width:
        ratio = max_width / float(img.width)
        img = img.resize((max_width, int(img.height * ratio)))
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue(), img.width, img.height


def _write_capture(path, raw: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(raw)


FEATURE = feature(
    "screen",
    title="屏幕截图",
    order=ORDER_ACTION,
    help=HELP,
    guard=_claims,
    settings=[
        Setting("MAX_WIDTH", "number", 1600,
                "截图最大宽度（0=原图；太长 QQ 会压得看不清）",
                runtime_key="screen_max_width"),
        Setting("ALL_SCREENS", "bool", True, "多显示器时全部一起截（关掉=只截主屏）",
                runtime_key="screen_all"),
    ],
    prompt=(
        "【屏幕截图】\n"
        "- 对方在**私聊**里发「截图」「看看我的屏幕」是让系统截他电脑的桌面，"
        "系统自己会做，你正常回应就行（可以说「等我看看」。）\n"
        "- 群里没人能用这个功能，别在群里提。"
    ),
    prompt_when=("截图", "屏幕", "桌面画面"),
)


@FEATURE.on_state
def snapshot() -> dict:
    return {"rows": [["可用范围", "私聊 + 管理员（" + str(len(config.BOT_ADMINS)) + " 人）"],
                     ["最大宽度", str(FEATURE.settings[0].read("screen")) + " px"]],
            "lists": []}


@FEATURE.on_message
async def handle(ctx) -> None:
    from core import runtime

    max_width = int(runtime.get_setting("screen_max_width", 1600) or 0)
    all_screens = bool(runtime.get_setting("screen_all", True))
    await ctx.send("📷 截一张，稍等…")
    try:
        raw, w, h = await asyncio.to_thread(_grab, all_screens, max_width)
    except Exception as e:  # noqa: BLE001
        logger.warning("屏幕截图失败: {}", e)
        await ctx.finish(
            "😵 截不到屏幕。常见原因：\n"
            "· 电脑锁屏了 / 远程桌面断开了（截屏要有一个活动的桌面会话）\n"
            "· 机器人在没有桌面的环境里跑（比如服务方式启动）\n"
            "原始错误：" + str(e)[:120])
    out = config.TMP_DIR / ("screen_" + time.strftime("%Y%m%d_%H%M%S") + ".png")
    try:
        await asyncio.to_thread(_write_capture, out, raw)
    except OSError as e:
        logger.warning("截图存盘失败: {}", e)
        await ctx.finish("😵 截图存不下来：" + str(e)[:100])
    logger.info("屏幕截图已发送: {}（{}x{}，{} KB）", out.name, w, h, len(raw) // 1024)
    try:
        await ctx.send_image(out, "🖥 " + time.strftime("%H:%M:%S") + " 的屏幕"
                                  + ("（" + str(w) + "x" + str(h) + "）" if w else ""))
    except Exception as e:  # noqa: BLE001
        logger.warning("截图发送失败: {}", e)
        await ctx.finish("😵 图截好了但发不出去：" + str(e)[:120])
    await ctx.finish("")
