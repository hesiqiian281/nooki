"""Character commitment list: model marker capture plus explicit user management."""
import re

from core import promises
from core.feature import ORDER_COMMAND, Setting, feature

_SHOW = re.compile(r"^(?:我的承诺|承诺列表|看看承诺)$")
_DONE = re.compile(r"^(?:兑现承诺|完成承诺)\s+(p_[a-f0-9]{8})$")
_DEL = re.compile(r"^(?:撤回承诺|删除承诺)\s+(p_[a-f0-9]{8})$")
_DUE = re.compile(r"^承诺设期\s+(p_[a-f0-9]{8})\s+(\d{4}-\d{2}-\d{2})$")

FEATURE = feature(
    "promise", title="承诺清单", order=ORDER_COMMAND,
    nav_group="生活", nav_order=60,
    help="我的承诺 / 承诺设期 p_xxxxxxxx 2026-09-25 / 兑现承诺 p_xxxxxxxx",
    patterns=[_SHOW, _DONE, _DEL, _DUE],
    settings=[Setting("DUE_NUDGE", "bool", False,
                      "到期承诺在本人下次聊天时轻提醒（默认关，不主动群发）",
                      runtime_key="promise_due_nudge")],
    markers={"承诺": "promise"}, prompt_order=25,
    prompt=(
        "【承诺清单】\n"
        "只有你在本轮明确承诺一件具体、将来要做的事（例如下次替对方整理某个内容），"
        "才在回复末尾加 [承诺: 具体事项] 供系统留档。普通的‘我可以帮你’、即时回答、"
        "提醒/待办、已经完成的事都不要登记；不要凭空承诺，也不要把标记展示给对方。"
    ),
)


def _scope(ctx) -> str:
    if ctx.is_group:
        return "group:" + ctx.group_id + ":" + ctx.user_id
    return ctx.key


@FEATURE.on_marker("承诺")
async def on_promise(arg: str, ctx) -> bool:
    row = promises.add(_scope(ctx), arg)
    return row is not None


@FEATURE.on_state
def snapshot() -> dict:
    rows = promises.items()
    return {
        "rows": [["待兑现", str(len(rows)) + " 项"],
                 ["已到期", str(len(promises.due_items(""))) + " 项"]],
        "lists": [["承诺清单", [
            str(x["id"]) + "　" + str(x["text"])
            + ("　约定 " + x["due"] if x.get("due") else "")
            + "　— " + str(x.get("scope") or "")
            for x in rows[:40]
        ]]] if rows else [],
    }


@FEATURE.on_message
async def handle(ctx):
    scope = _scope(ctx)
    if _SHOW.match(ctx.text):
        rows = promises.items(scope)
        if not rows:
            await ctx.finish("目前没有待兑现的承诺。")
        await ctx.finish("我答应你的事：\n" + "\n".join(
            "· " + str(x["id"]) + "　" + str(x["text"])
            + ("　（约定 " + x["due"] + "）" if x.get("due") else "")
            for x in rows[:30]
        ) + "\n可发「承诺设期 编号 YYYY-MM-DD」；完成发「兑现承诺 编号」，不做了发「撤回承诺 编号」。")
    match = _DUE.match(ctx.text)
    if match:
        try:
            row = promises.set_due(scope, match.group(1), match.group(2))
        except ValueError:
            await ctx.finish("日期无效，请用不早于今天的 YYYY-MM-DD。")
        await ctx.finish("记下日期了。" if row else "没找到这条待兑现的承诺。")
    match = _DONE.match(ctx.text)
    if match:
        row = promises.complete(scope, match.group(1))
        await ctx.finish("好，这件已经记成兑现了。" if row else "没找到这条待兑现的承诺。")
    match = _DEL.match(ctx.text)
    if match:
        await ctx.finish("已从清单撤下。" if promises.dismiss(scope, match.group(1))
                         else "没找到这条待兑现的承诺。")
