"""回收站 + 群失效自检（整理类功能）。

用户提的两件事：
① 陌生人跟她聊过的记录想清掉
② 「大肥鱼测试」群**已经解散了**，但记忆/好感/对话记录还留着 ——
   希望她能自己检测出来，然后（可选地）删掉

做法：
- **几乎所有删除都先进回收站**（core/trash.py），能原样还原
- **群失效自检**：定时问 QQ"我现在还在哪些群"，不在了的只**标记**（绝不自动删），
  然后私聊告诉管理员；清理由人决定，清了也能还原

指令：
    回收站             看有什么（默认给管理员）
    恢复 3             还原第 3 条
    清空回收站         彻底删掉（不可恢复）
    检查群             现在就去问一遍
    清理 群 123456     清理群会话（进回收站）
    清理 私聊 123456   清理私聊会话（进回收站）
"""

import re

from nonebot import get_bots
from nonebot.log import logger

from core import config, known, runtime, scheduler, trash
from core.feature import ORDER_COMMAND, Setting, feature

_LIST = re.compile(r"^(?:回收站|垃圾箱|回收站里有什么)$")
_RESTORE = re.compile(r"^(?:恢复|还原)\s*[:：,]?\s*(\d+)$")
_EMPTY = re.compile(r"^(?:清空回收站|删光回收站|回收站清空)$")
_CHECK = re.compile(r"^(?:检查群|群还在吗|群自检)$")
_CLEAN = re.compile(
    r"^(?:清理|清空)\s*[:：,]?\s*(?:(群|群聊|私聊|QQ)\s*[:：,]?\s*)?(\d{5,12})$"
)


def _clean_scope(tid: str, target_kind: str = "") -> str | None:
    """Resolve only an explicitly typed target; bare QQ/group IDs can overlap."""
    tid = str(tid or "").strip()
    if not tid:
        return None
    if target_kind in {"群", "群聊"}:
        return "group:" + tid
    if target_kind in {"私聊", "QQ"}:
        return "private:" + tid
    return None


def _is_admin(event) -> bool:
    return str(getattr(event, "user_id", "")) in {str(a) for a in config.BOT_ADMINS}


def _claims(event) -> bool:
    t = (event.get_plaintext() or "").strip()
    if len(t) > 30:
        return False
    if not any(p.match(t) for p in (_LIST, _RESTORE, _EMPTY, _CHECK, _CLEAN)):
        return False
    # ⚠️ guard 只按**形状**认领，权限在 handler 里查（跟 admin.py 一致）。
    #    guard 里查权限的话，路由表认不出这些指令（测试用的假 QQ 号不是管理员），
    #    以后改路由就发现不了冲突。
    return True


FEATURE = feature(
    "housekeep",
    title="回收站",
    order=ORDER_COMMAND,
    help="回收站 / 恢复 3 / 清理 群 群号 / 清理 私聊 QQ号 / 检查群（仅管理员）",
    patterns=[_LIST, _RESTORE, _EMPTY, _CHECK, _CLEAN],
    guard=_claims,
    settings=[
        Setting("TRASH_KEEP_DAYS", "number", 30, "回收站保留多少天 1~365",
                runtime_key="trash_keep_days"),
        Setting("GONE_CHECK_H", "number", 6, "多久自检一次群还在不在 1~72（小时）",
                runtime_key="gone_check_h"),
        Setting("GONE_NOTIFY", "bool", True, "发现群不在了就私聊告诉管理员",
                runtime_key="gone_notify"),
    ],
)


@FEATURE.on_state
def snapshot() -> dict:
    st = trash.stats()
    gone = known.gone_groups()
    rows = [
        ["回收站里", str(st["total"]) + " 条（保留 " + str(st["keep_days"]) + " 天）"],
        ["分类", "　".join(trash.KIND_LABEL.get(k, k) + " " + str(v)
                          for k, v in (st["by_kind"] or {}).items()) or "（空）"],
        ["已失效的群", str(len(gone)) + " 个" + ("（去看看）" if gone else "")],
    ]
    lists = []
    # 明细列表不在这儿重复渲染 —— 它有自己的页面（带「还原 / 彻底删除」按钮），
    # 这里只留"不在了的群"（那个页面没显示）。
    # 之前两处都列，用户在功能页看到清单却没有按钮，以为坏了。
    if gone:
        lists.append(["不在了的群（可能解散/被踢）", [
            str(r.get("name") or r.get("id")) + "（" + str(r.get("id")) + "）"
            + "　→ 发「清理 群 " + str(r.get("id")) + "」清掉它的数据（可还原）"
            for r in gone]])
    return {"rows": rows, "lists": lists}


@FEATURE.on_message
async def handle(ctx) -> None:
    t = (ctx.text or "").strip()
    if not _is_admin(ctx.event):
        await ctx.finish("🔒 回收站是全局的，只有管理员能碰。")

    if _LIST.match(t):
        items = trash.items()
        if not items:
            await ctx.finish("🗑 回收站是空的。\n"
                             "（删记忆、重置好感、清空对话记录都会先放这儿）")
        lines = ["🗑 回收站里有 " + str(len(items)) + " 条（保留 "
                 + str(trash.KEEP_DAYS) + " 天）："]
        for x in items[:15]:
            lines.append("#" + str(x["id"]) + "　" + trash.KIND_LABEL.get(x["kind"], x["kind"])
                         + "　" + str(x.get("note") or "") + "　" + str(x.get("scope"))[:30])
        lines.append("")
        lines.append("还原：#恢复 编号　　彻底删：#清空回收站")
        await ctx.finish("\n".join(lines))

    m = _RESTORE.match(t)
    if m:
        ok, msg = trash.restore(int(m.group(1)))
        await ctx.finish(("✅ " if ok else "😵 ") + msg)

    if _EMPTY.match(t):
        n = trash.empty()
        await ctx.finish("🧹 清空了 " + str(n) + " 条 —— **不可恢复**了。")

    if _CHECK.match(t):
        bots = get_bots()
        if not bots:
            await ctx.finish("😵 机器人还没连上 QQ")
        res = await known.sync_groups(next(iter(bots.values())))
        if not res.get("ok"):
            await ctx.finish("😵 问不到群列表：" + str(res.get("error")))
        await ctx.finish("🔍 查完了：在 " + str(res.get("total")) + " 个群里。\n"
                         + ("新发现不在了的：" + "、".join(res.get("marked") or []) + "\n" if res.get("marked") else "")
                         + ("又回来了的：" + "、".join(res.get("revived") or []) + "\n" if res.get("revived") else "")
                         + ("" if (res.get("marked") or res.get("revived")) else "没有变化。\n")
                         + "要清理某个会话：发「清理 群 群号」或「清理 私聊 QQ号」（会先进回收站）")

    m = _CLEAN.match(t)
    if m:
        target_kind, tid = m.group(1) or "", m.group(2)
        scope = _clean_scope(tid, target_kind)
        if scope is None:
            await ctx.finish("😵 这个号码对应的会话不明确或尚未登记。请写清「清理 群 "
                             + tid + "」或「清理 私聊 " + tid + "」，避免清错对象。")
        out = known.clear_scope_data(scope)
        await ctx.finish("🧹 清掉了 " + scope + " 的数据（**都进了回收站，能还原**）：\n"
                         + "· 记忆 " + str(out.get("memory")) + " 条\n"
                         + "· 养成 " + str(out.get("relation")) + " 组\n"
                         + "· 对话记录 " + str(out.get("chatlog")) + " 个\n"
                         + "· 会话登记 " + str(out.get("known")) + " 个\n"
                         + "反悔了发「回收站」看看，能一条条恢复")


def _interval_h() -> float:
    try:
        return max(1.0, min(72.0, float(runtime.get_setting("gone_check_h", 6))))
    except (TypeError, ValueError):
        return 6.0


async def _tick() -> None:
    """定时问一遍群还在不在；发现不在了就告诉管理员（只标记，不删）。"""
    bots = get_bots()
    if not bots:
        return
    try:
        res = await known.sync_groups(next(iter(bots.values())))
    except Exception as e:  # noqa: BLE001
        logger.warning("群自检出错: {}", e)
        return
    marked = res.get("marked") or []
    if not marked or not bool(runtime.get_setting("gone_notify", True)):
        if marked:
            logger.info("群自检：{} 个群不在了（没开通知）", len(marked))
        return
    from core import send as send_mod

    bot = next(iter(bots.values()))
    lines = ["🚪 有 " + str(len(marked)) + " 个群我不在了（解散了？把我踢了？）："]
    for gid in marked:
        rec = known.get("group:" + gid)
        lines.append("· " + str(rec.get("name") or gid) + "（" + gid + "）")
    lines.append("")
    lines.append("它的记忆/好感/对话记录还留着。要清掉就发「清理 群 " + str(marked[0]) + "」——")
    lines.append("**会先进回收站**，反悔了发「回收站」还能还原。")
    for admin in sorted(config.BOT_ADMINS):
        try:
            await bot.send_private_msg(user_id=int(admin), message=send_mod.qq_text("\n".join(lines)))
        except Exception as e:  # noqa: BLE001
            logger.debug("群失效通知发不出去（{}）: {}", admin, e)


scheduler.every(3600, _tick, delay=180, name="群失效自检")
logger.info("回收站与群自检已挂载")
