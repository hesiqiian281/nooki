"""速记 + 收藏夹。

    速记 灵感：把控制台做成插件市场        纯文字，原样躺着
    我的速记 / 删速记 灵感
    收藏 那张报表                          把刚发的 / 引用的图片、文件存下来
    收藏夹 / 发我 报表.xlsx                再发一次

两个东西**故意分开**：
- 速记 = 「我让机器人替我记着的东西」，不进长期记忆（那边是「机器人记住关于你的事」），
  不会被 AI 拿去合成日记、也不会被注入提示词，要的时候原样拿出来。
- 收藏 = 文件本身，复制到 `data/favorites/`，原文件被清理了也不丢。

⚠️ `记一下` 已经被「长期记忆」占了（`memory_cmd._REMEMBER`），这里用
`速记 / 笔记 / 记个 / 存一下`，别再抢回去。
"""
import re
from pathlib import Path

from nonebot.adapters.onebot.v11 import GroupMessageEvent
from nonebot.log import logger

from core import files, notes
from core.feature import ORDER_COMMAND, Setting, feature

_ADD = re.compile(r"^(?:速记|笔记|随手记|记到速记)\s*[:：,]?\s*(.+)$", re.S)
_LIST = re.compile(r"^(?:我的速记|速记列表|看速记|我的笔记|笔记列表|看笔记)$")
_DEL = re.compile(r"^(?:删速记|删除速记|删笔记|删除笔记)\s*[:：,]?\s*(.*)$", re.S)
_FAV = re.compile(r"^(?:收藏|收藏一下|收进收藏夹|存进收藏夹|收藏这个|存一下这个)\s*[:：,]?\s*(.*)$", re.S)
_FAV_LIST = re.compile(r"^(?:收藏夹|我的收藏|看收藏|收藏列表)$")
_FAV_GET = re.compile(r"^(?:发我|再发我|取一下|取|找出)\s*[:：,]?\s*(.+)$", re.S)
_FAV_DEL = re.compile(r"^(?:删收藏|删除收藏|从收藏夹删)\s*[:：,]?\s*(.*)$", re.S)

HELP = (
    "📝 速记 / 收藏夹：\n"
    "· 速记 灵感：把控制台做成插件市场\n"
    "· 我的速记\n"
    "· 收藏 那张报表（先把图片/文件发给我，或者引用那条消息）\n"
    "· 收藏夹 / 发我 报表.xlsx"
)


def _scope(event) -> str:
    if isinstance(event, GroupMessageEvent):
        return "group:" + str(event.group_id)
    return "private:" + str(getattr(event, "user_id", ""))


def _claims(event) -> bool:
    """只有「确实取得到东西」的时候才认领 `发我 xxx`。

    不然会把「发我一条链接」这种正常聊天吃掉 —— 功能一旦认领就
    stop_propagation，闲聊兜底再也接不到（踩过这类坑）。
    """
    t = (event.get_plaintext() or "").strip()
    if _ADD.match(t) or _LIST.match(t) or _DEL.match(t) or _FAV_LIST.match(t) \
            or _FAV_DEL.match(t):
        return True
    if _FAV.match(t):
        return True
    m = _FAV_GET.match(t)
    if m:
        return bool(notes.find(_scope(event), m.group(1), kind="fav"))
    return False


FEATURE = feature(
    "note",
    title="速记收藏",
    order=ORDER_COMMAND,
    help="速记 灵感：xxx / 收藏 名字 / 发我 名字",
    patterns=[_ADD, _LIST, _DEL, _FAV, _FAV_LIST, _FAV_GET, _FAV_DEL],
    guard=_claims,
    settings=[Setting("MAX_SHOW", "number", 20, "列表最多显示几条",
                      runtime_key="note_show")],
    prompt=(
        "【速记 / 收藏夹】\n"
        "- 对方说「速记 xxx」「帮我记着 xxx」时，如果**不是**关于他本人的长期事实，\n"
        "  就提示他发「速记 xxx」；你**不要**自己写 [记住:] 去存这类随手记的东西。\n"
        "  （区别：[记住:] 是「你了解他这个人」，速记是「他让你替他存着」。）\n"
        "- 他问「我的速记」时，系统会把内容给他，你正常回应就行。"
    ),
    prompt_when=("速记", "收藏夹", "我的收藏", "收藏一下", "帮我记着"),
)


@FEATURE.on_state
def snapshot() -> dict:
    st = notes.stats()
    total_note = sum(v.get("note", 0) for v in st.values())
    total_fav = sum(v.get("fav", 0) for v in st.values())
    rows = [["速记", str(total_note) + " 条"], ["收藏", str(total_fav) + " 个"],
            ["涉及", str(len(st)) + " 个会话"]]
    return {"rows": rows, "lists": []}


async def _grab_attachment(ctx):
    """拿到这次要收藏的东西：本条消息的图片/文件 → 引用的消息 → 最近收到的附件。

    图片走 `save_images`（`save_quoted` 只处理 file 段，图片它不认），
    文件走 `save_segments`，都没有就回退到「3 分钟内刚发过来的附件」缓存。
    """
    msg = getattr(ctx.event, "message", []) or []
    kinds = {getattr(seg, "type", "") for seg in msg}
    if "image" in kinds:
        try:
            items = await files.save_images(ctx.event, bot=ctx.bot)
            if items:
                return items
        except Exception as e:  # noqa: BLE001
            logger.warning("收藏：保存本条消息的图片失败: {}", e)
    if "file" in kinds:
        try:
            items, _ = await files.save_segments(ctx.bot, ctx.event, msg)
            if items:
                return items
        except Exception as e:  # noqa: BLE001
            logger.warning("收藏：解析本条消息的附件失败: {}", e)
    if getattr(ctx.event, "reply", None) is not None:
        try:
            items, _ = await files.save_quoted(ctx.bot, ctx.event)
            if items:
                return items
        except Exception as e:  # noqa: BLE001
            logger.warning("收藏：从引用的消息里取附件失败: {}", e)
    recent = files.recent(ctx.key)          # 刚才发过来、还在缓存里的
    return recent[-1:] if recent else []


@FEATURE.on_message
async def handle(ctx) -> None:
    text = ctx.text
    scope = ctx.key

    if _LIST.search(text):
        mine = notes.items(scope, kind="note")
        if not mine:
            await ctx.finish("📝 还没有速记。\n" + HELP)
        lines = ["📝 你有 " + str(len(mine)) + " 条速记："]
        for i in mine[:20]:
            lines.append("· " + (i.get("text") or "")[:120])
        lines.append("")
        lines.append("删掉：发「删速记 关键词」")
        await ctx.finish("\n".join(lines))

    m = _DEL.search(text)
    if m:
        kw = (m.group(1) or "").strip()
        n = notes.remove(scope, kw, kind="note")
        if n:
            await ctx.finish("✅ 删掉 " + str(n) + " 条速记。")
        await ctx.finish("没找到匹配的速记，发「我的速记」看看。")

    if _FAV_LIST.search(text):
        mine = notes.items(scope, kind="fav")
        if not mine:
            await ctx.finish("🗂 收藏夹是空的。\n发图片/文件给我，再说一句「收藏 名字」就进去了。")
        lines = ["🗂 收藏夹里有 " + str(len(mine)) + " 个："]
        for i in mine[:20]:
            lines.append("· " + str(i.get("name")) + "（"
                         + str(round((i.get("size") or 0) / 1024, 1)) + " KB"
                         + ("，图片" if i.get("image") else "") + "）")
        lines.append("")
        lines.append("取出来：发「发我 名字」　删掉：发「删收藏 名字」")
        await ctx.finish("\n".join(lines))

    m = _FAV_DEL.search(text)
    if m:
        kw = (m.group(1) or "").strip()
        n = notes.remove(scope, kw, kind="fav")
        if n:
            await ctx.finish("✅ 从收藏夹删掉 " + str(n) + " 个。")
        await ctx.finish("收藏夹里没找到匹配的，发「收藏夹」看看。")

    m = _FAV_GET.search(text)
    if m:
        hits = notes.find(scope, m.group(1).strip(), kind="fav")
        if not hits:
            await ctx.finish("收藏夹里没找到「" + m.group(1).strip() + "」，发「收藏夹」看看有哪些。")
        item = hits[0]
        path = Path(str(item.get("path") or ""))
        if not path.is_file():
            await ctx.finish("这条收藏的文件不见了（可能被清理了），要重新发我一次吗？")
        if item.get("image"):
            await ctx.send_image(path, "")
            await ctx.finish("")
        sent = False
        if not isinstance(ctx.event, GroupMessageEvent):
            try:
                await ctx.bot.call_api("upload_private_file", user_id=ctx.event.user_id,
                                       file=str(path), name=str(item.get("name") or path.name))
                sent = True
            except Exception as e:  # noqa: BLE001
                logger.warning("发送收藏文件失败: {}", e)
        if sent:
            await ctx.finish("")
        await ctx.finish("📎 这个文件在：" + str(path))

    m = _FAV.search(text)
    if m:
        note = (m.group(1) or "").strip()
        items = await _grab_attachment(ctx)
        if not items:
            await ctx.finish("我没看到要收藏的图片或文件。\n"
                             "先把图片/文件发给我，或者**引用**那条消息再发「收藏 名字」。")
        saved = []
        for it in items[:5]:
            name = note or str(it.get("name") or "")
            item = notes.add_fav(scope, it.get("path"), name=name,
                                 note=("" if note else str(it.get("name") or "")))
            if item:
                saved.append(item)
        if not saved:
            await ctx.finish("没存起来（文件可能已经被清理了），再发我一次试试？")
        names = "、".join(str(s.get("name")) for s in saved)
        await ctx.finish("🗂 收藏好了：" + names + "\n（共 " + str(len(notes.items(scope, "fav")))
                         + " 个，发「收藏夹」看全部）")

    m = _ADD.search(text)
    if m:
        item = notes.add_note(scope, m.group(1))
        if item is None:
            await ctx.finish("要记的内容是空的～")
        await ctx.finish("📝 记下了（第 " + str(len(notes.items(scope, "note"))) + " 条）：\n"
                         + (item.get("text") or "")[:200] + "\n\n发「我的速记」看全部。")
