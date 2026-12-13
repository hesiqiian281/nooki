"""人设库：可以建很多个人设，随时切换。

**人设是按会话生效的**（2026-09-11 起）：在哪个群说话，切的就是哪个群的人设；
私聊切的是你自己的。没单独设过的会话跟着「全局默认」走。

QQ 指令：
    新建人设 猫娘 你是一只黏人的猫娘，说话带「喵」
    新建人设 猫娘=你是一只黏人的猫娘      （= 或 ： 都行）
    人设列表                              看有哪些、本会话用的是哪个
    切换人设 猫娘 / 用人设 猫娘            **本会话**换一个（只影响这里）
    全局人设 猫娘                          所有没单独设过的会话都用它
    看人设                                看本会话人设的全文
    改人设 你说话再简短点                  改**本会话**人设的内容
    删除人设 猫娘
    恢复默认人设                           本会话不再用人设（回落到全局默认）
    全局恢复默认                           清掉全局默认

人设是**附加**在系统提示词上的，优先级最高。控制台「人设」页可以直接
新建/编辑/删除/启用，还能一张表看/改每个群和私聊分别绑了谁。
"""
import re

from core import personas
from core.feature import ORDER_SPECIFIC, feature

# 「新建人设 名字 内容」/「新建人设 名字=内容」/「新建人设 名字：内容」
_NEW = re.compile(r"^(?:新建|添加|新增|创建)人设\s*[:：]?\s*(.+)$", re.S)
_SEP = re.compile(r"^(.{1,20}?)\s*[=＝:：]\s*(.+)$", re.S)
_SPLIT = re.compile(r"^(\S{1,20})\s+(.+)$", re.S)
_SWITCH = re.compile(r"^(?:切换人设|用人设|换人设|切换到人设|换成人设)\s*[:：]?\s*(.+)$", re.S)
_EDIT = re.compile(r"^(?:改|设置|修改)人设\s*[:：]?\s*(.+)$", re.S)
_SHOW = re.compile(r"^(?:看|查看|当前|显示)人设$")
_LIST = re.compile(r"^(?:人设列表|人设|有哪些人设|所有人设|人设清单)$")
_DEL = re.compile(r"^(?:删除人设|删人设|移除人设)\s*[:：]?\s*(.+)$", re.S)
_CLEAR = re.compile(r"^(?:恢复人设|恢复默认人设|清空人设|不用人设)$")
# 全局默认（所有没单独绑过的会话都跟着它）
_GLOBAL = re.compile(r"^(?:全局|默认)人设\s*[:：]?\s*(.+)$", re.S)
_GLOBAL_CLEAR = re.compile(r"^全局(?:恢复默认|清空人设|不用人设|默认清空)$")


def _parse_new(arg: str):
    """从「名字 内容」里拆出 (名字, 内容)，拆不出来就返回 (None, None)。"""
    arg = (arg or "").strip()
    if not arg:
        return None, None
    m = _SEP.match(arg)
    if m:
        return m.group(1).strip(), m.group(2).strip()
    m = _SPLIT.match(arg)
    if m:
        return m.group(1).strip(), m.group(2).strip()
    return None, None


def _claims(event) -> bool:
    t = event.get_plaintext().strip()
    return bool(_NEW.match(t) or _GLOBAL_CLEAR.match(t) or _GLOBAL.match(t)
                or _SWITCH.match(t) or _EDIT.match(t) or _SHOW.match(t)
                or _LIST.match(t) or _DEL.match(t) or _CLEAR.match(t))


def _where(ctx) -> str:
    """给用户看的「这里」是哪儿。"""
    if ctx.is_group:
        return "本群"
    return "咱们这个私聊"


FEATURE = feature(
    "persona",
    title="人设",
    order=ORDER_SPECIFIC,          # 要在「管理员」前面，别被 admin 抢走
    help="新建人设 猫娘=… / 人设列表 / 切换人设 猫娘（本会话）",
    guard=_claims,
)


@FEATURE.on_state
def snapshot() -> dict:
    items = personas.items()
    cur = personas.current()
    binds = personas.bindings()
    rows = [["人设数量", str(len(items)) + " 个"],
            ["全局默认", (cur or {}).get("name", "（没有，用默认提示词）")],
            ["单独绑定", str(len(binds)) + " 个会话"]]
    lists = []
    if items:
        lists.append(["人设列表", [
            ("★ " if cur and i["id"] == cur["id"] else "　 ") + i["name"]
            + "（" + str(len(i.get("text") or "")) + " 字）"
            for i in sorted(items, key=lambda x: x.get("updated") or 0, reverse=True)
        ]])
    return {"rows": rows, "lists": lists}


@FEATURE.on_message
async def handle(ctx) -> None:
    t = ctx.text

    # ---- 全局默认（所有没单独设过的会话跟着它）----
    if _GLOBAL_CLEAR.match(t):
        personas.clear_current()
        n = len(personas.bindings())
        await ctx.finish("✅ 全局默认已清空（没单独设过的会话不再附加人设）。"
                         + ("\n已经单独绑过的那 " + str(n) + " 个会话不受影响。" if n else ""))

    m = _GLOBAL.search(t)
    if m:
        it = personas.set_current(m.group(1).strip())
        if it is None:
            names = "、".join(i["name"] for i in personas.items()) or "（还没有人设）"
            await ctx.finish("没有叫「" + m.group(1).strip() + "」的人设。\n现有：" + names)
        await ctx.finish("✅ 全局默认人设 → 「" + it["name"] + "」。\n"
                         "所有**没单独设过**的群和私聊都用它；单独绑过的会话不受影响。")

    # ---- 新建（建完顺手绑到本会话）----
    m = _NEW.search(t)
    if m:
        name, text = _parse_new(m.group(1))
        if not name or not text:
            await ctx.finish(
                "新建人设要写成「名字 内容」，比如：\n"
                "新建人设 猫娘 你是一只黏人的猫娘，说话带「喵」\n"
                "（名字和内容之间用空格、= 或 ： 隔开都行）")
        item = personas.add(name, text, activate=False)
        personas.bind(ctx.key, item["id"])
        await ctx.finish("✅ 人设「" + item["name"] + "」已建好并绑到" + _where(ctx)
                         + "（共 " + str(len(personas.items())) + " 个）。\n"
                         "别的群 / 私聊不受影响；想让所有会话都用它，发「全局人设 "
                         + item["name"] + "」。")

    # ---- 切换（只改本会话）----
    m = _SWITCH.search(t)
    if m:
        want = m.group(1).strip()
        it = personas.bind(ctx.key, want)
        if it is None:
            names = "、".join(i["name"] for i in personas.items()) or "（还没有人设）"
            await ctx.finish("没有叫「" + want + "」的人设。\n现有：" + names)
        await ctx.finish("✅ " + _where(ctx) + "的人设 → 「" + it["name"]
                         + "」，下一条消息就生效。\n"
                         "只影响这里；想改全局默认发「全局人设 名字」。")

    # ---- 改本会话人设的内容 ----
    m = _EDIT.search(t)
    if m:
        cur = personas.for_scope(ctx.key)
        if cur is None:
            item = personas.add("自定义", m.group(1).strip(), activate=False)
            personas.bind(ctx.key, item["id"])
            await ctx.finish("✅ " + _where(ctx) + "还没有人设，已新建「自定义」并绑上。")
        personas.update(cur["id"], text=m.group(1).strip())
        await ctx.finish("✅ 人设「" + cur["name"] + "」的内容已更新。")

    # ---- 列表 ----
    if _LIST.search(t):
        items = personas.items()
        if not items:
            await ctx.finish("还没有人设。发「新建人设 猫娘 你是一只猫娘…」建一个。")
        gcur = personas.current()                 # 全局默认
        here = personas.for_scope(ctx.key)        # 本会话生效的
        lines = ["🎭 人设有 " + str(len(items)) + " 个："]
        for i in items:
            mark = "★ " if here and i["id"] == here["id"] else "· "
            lines.append(mark + i["name"] + "（" + str(len(i.get("text") or "")) + " 字）")
        lines.append("")
        lines.append("★ = " + _where(ctx) + "现在用的：" + ((here or {}).get("name") or "（没人设）"))
        lines.append("全局默认：" + ((gcur or {}).get("name") or "（没有）")
                     + "　·　单独设过的会话：" + str(len(personas.bindings())) + " 个")
        lines.append("")
        lines.append("换" + _where(ctx) + "的人设：发「切换人设 名字」")
        lines.append("改全局默认：发「全局人设 名字」")
        await ctx.finish("\n".join(lines))

    # ---- 看本会话人设 ----
    if _SHOW.search(t):
        here = personas.for_scope(ctx.key)
        if here is None:
            await ctx.finish(_where(ctx) + "现在没用人设，用的是默认提示词。\n"
                             "发「人设列表」看看有哪些，或「新建人设 名字 内容」建一个。")
        await ctx.finish("🎭 " + _where(ctx) + "的人设「" + here["name"] + "」：\n" + here["text"])

    # ---- 删除 ----
    m = _DEL.search(t)
    if m:
        name = m.group(1).strip()
        it = personas.get(name)
        if it is None:
            await ctx.finish("没有叫「" + name + "」的人设。")
        personas.delete(it["id"])
        left = len(personas.items())
        here = personas.for_scope(ctx.key)
        tail = (_where(ctx) + "现在用「" + here["name"] + "」。") if here else \
               (_where(ctx) + "现在没人设，用默认提示词。")
        await ctx.finish("🗑 已删除人设「" + it["name"] + "」（还剩 " + str(left) + " 个）。\n" + tail)

    # ---- 恢复本会话默认 ----
    if _CLEAR.search(t):
        had = personas.unbind(ctx.key)
        gname = personas.current_name()
        if had and gname:
            await ctx.finish("✅ " + _where(ctx) + "已恢复默认，回落到全局默认人设「"
                             + gname + "」。\n人设本身还留着，发「人设列表」能看。")
        if had:
            await ctx.finish("✅ " + _where(ctx) + "已恢复默认（不再附加任何人设）。\n"
                             "人设本身还留着，发「人设列表」能看。")
        await ctx.finish(_where(ctx) + "本来就没单独设人设，现在用的是"
                         + ("全局默认「" + gname + "」。" if gname else "默认提示词。"))
