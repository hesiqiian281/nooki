"""待办清单指令。

    记个待办：周五交课表作业
    待办 买菜
    我的待办
    完成 课表
    删除待办 课表
"""
import re

from core import todos
from core.feature import ORDER_COMMAND, feature

_ADD = re.compile(r"^(?:记个?待办|加待办|新增待办|待办|要做的事)\s*[:：,]?\s*(.+)$", re.S)
_SHOW = re.compile(r"^(?:我的待办|待办列表|看待办|有哪些待办|待办事项|待办)$")
_DONE = re.compile(r"^(?:完成|做完|搞定了?|办完)\s*[:：,]?\s*(.*)$", re.S)
_DEL = re.compile(r"^(?:删除待办|删待办|取消待办)\s*[:：,]?\s*(.*)$", re.S)

HELP = ("📝 待办用法：\n"
        "· 记个待办：周五交课表作业\n"
        "· 我的待办\n"
        "· 完成 课表\n"
        "· 删除待办 课表")


def _claims(event) -> bool:
    """规则比纯正则绕：『完成 x』要排除掉『记个待办：完成 xxx』这种。"""
    t = event.get_plaintext().strip()
    if _SHOW.match(t) or _DEL.match(t):
        return True
    if _DONE.match(t) and not _ADD.match(t):
        return True
    m = _ADD.match(t)
    return bool(m and m.group(1).strip() and len(t) <= 200)


FEATURE = feature(
    "todo",
    title="待办清单",
    order=ORDER_COMMAND,
    help="记个待办：周五交作业 / 我的待办 / 完成 xxx",
    guard=_claims,
)


def render(scope: str) -> str:
    mine = todos.items(scope)
    if not mine:
        return "📝 待办是空的，说「记个待办：xxx」加一条。"
    lines = ["📝 还有 " + str(len(mine)) + " 条待办："]
    for i in mine[:25]:
        left = todos.days_left(i)
        lines.append("· " + i["text"] + (("（" + left + "）") if left else ""))
    return "\n".join(lines)


@FEATURE.on_state
def snapshot() -> dict:
    mine = todos.items()
    lists = []
    if mine:
        lists.append(["待办列表", [
            i["text"] + (("（" + todos.days_left(i) + "）") if todos.days_left(i) else "")
            + "　— " + str(i.get("scope") or "")
            for i in mine[:30]
        ]])
    return {"rows": [["未完成", str(len(mine)) + " 条"]], "lists": lists}


@FEATURE.on_message
async def handle(ctx) -> None:
    text = ctx.text
    scope = ctx.key

    if _SHOW.match(text):
        await ctx.finish(render(scope))

    m = _DEL.match(text)
    if m:
        kw = (m.group(1) or "").strip()
        n = todos.remove(scope, kw)
        if n:
            await ctx.finish("🗑 删掉了 " + str(n) + " 条。\n" + render(scope))
        await ctx.finish("没找到匹配的待办。\n" + render(scope))

    m = _DONE.match(text)
    if m and not _ADD.match(text):
        kw = (m.group(1) or "").strip()
        if kw:
            n = todos.finish(scope, kw)
            if n:
                await ctx.finish("✅ 完成了 " + str(n) + " 条。\n" + render(scope))
            await ctx.finish("没找到含「" + kw + "」的待办。\n" + render(scope))
        await ctx.finish(HELP)

    m = _ADD.match(text)
    if m:
        body = m.group(1).strip()
        due = todos.parse_due(body)
        item = todos.add(scope, body, due)
        left = todos.days_left(item)
        await ctx.finish("✅ 记下了：" + item["text"] + (("（" + left + "）") if left else "")
                         + "\n" + render(scope))
