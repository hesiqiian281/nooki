"""未读补课：我不在的时候，群里聊了啥。

    补课
    我不在的时候聊啥了
    刚才都聊什么了

**为什么做这个**：横向调研里这条被标成"差异化缺口"（真寻、ZeroBot 有零星的群聊总结，
但没人把它做成"我离开一会儿回来补课"这个动作）。成本也低 —— 聊天记录现成，
一次模型调用，不用新数据。

几个取舍：
- **群聊要合并每个人的对话线**：群里的聊天是按人分开存的（`group:群:QQ`），
  只看 `group:群号` 会读到一条空的旧共享槽（冒泡那边踩过一次）。
- **只看最近的**：默认最近 40 条 / 12 小时内。翻太久的既费 token 也没意义。
- **总结要"删掉废话"**：明确要求只留新信息、决定、待办、梗，别写成流水账。
"""
import re
import time

from nonebot.log import logger

from core import chatlog, deepseek, known, runtime
from core.feature import ORDER_COMMAND, Setting, feature

_CMD = re.compile(r"^(?:补课|群聊总结|聊天总结|总结一下|未读|"
                  r"我(?:刚才)?不在(?:的)?(?:时候)?(?:都)?聊(?:了)?(?:什么|啥)(?:了)?|"
                  r"刚才(?:都)?聊(?:了)?(?:什么|啥)(?:了)?|"
                  r"(?:刚才|刚刚)(?:都)?说(?:了)?(?:什么|啥)(?:了)?)$")


def _matches(event, state=None) -> bool:
    # 回复/引用聊天记录时，一律交给 forward；否则「总结一下」会错误地
    # 退化成总结今天群聊。
    if (state or {}).get("forward_ids"):
        return False
    t = (event.get_plaintext() or "").strip()
    return bool(_CMD.match(t))


FEATURE = feature(
    "recap",
    title="补课",
    order=ORDER_COMMAND,
    help="补课（我不在的时候群里聊了啥）",
    patterns=[_CMD],
    guard=_matches,
    settings=[
        Setting("RECAP_MAX", "number", 40, "最多看最近几条消息",
                runtime_key="recap_max"),
        Setting("RECAP_HOURS", "number", 12, "只看几小时以内的（0=不限时间）",
                runtime_key="recap_hours"),
    ],
    prompt=(
        "【补课】\n"
        "- 对方说「补课」「我不在的时候聊了啥」是让系统把最近的聊天总结给他，"
        "系统自己会做，你正常回应就行。"
    ),
    prompt_when=("补课", "不在的时候聊了啥", "聊天总结", "群里聊了啥"),
)

_SYS = """你在帮人"补课"：他没在场的时候，一个 QQ 群/私聊里聊了什么。

要求：
- 只写**他没看到但需要知道**的：谁说了什么事、有什么结论/决定、有没有人找他、
  有没有需要他回应的、新出现的梗或约定
- **别写成流水账**（"A 说了…B 说了…C 说了…"）。合并成几件事说
- 没人说话、或者全是"哈哈/收到"这种 → 直接说"没什么正事，就是闲聊"
- 3~6 条，每条一行，开头用「· 」
- 不要用 Markdown 标题/加粗，不要引号，不要自我介绍
- 涉及具体时间/数字/人名要保留，别含糊"""


def collect(scope: str, *, limit: int = 40, hours: float = 12,
            now: float | None = None) -> list:
    """把最近的消息按时间并起来（群聊要把每个人的线都算上）。"""
    now = now if now is not None else time.time()
    after = 0.0 if hours <= 0 else now - hours * 3600
    rows = []
    for line in chatlog.lines_for(scope):
        rows += chatlog.since(line, after)
    rows.sort(key=lambda m: float(m.get("ts") or 0))
    return rows[-max(1, int(limit)):]


def _fmt(rows: list, is_group: bool) -> str:
    """拍成给模型看的文本。带时间戳 —— 不然它不知道谁先谁后。"""
    out = []
    for m in rows:
        fallback = "群友" if is_group else "对方"
        who, content = chatlog.history_line_parts(m, "我", m.get("name") or fallback)
        when = time.strftime("%H:%M", time.localtime(float(m.get("ts") or 0)))
        if content:
            out.append(when + " " + who + "：" + content[:160])
    return "\n".join(out)


@FEATURE.on_message
async def handle(ctx) -> None:
    try:
        limit = int(float(runtime.get_setting("recap_max", 40) or 40))
        hours = float(runtime.get_setting("recap_hours", 12) or 0)
    except (TypeError, ValueError):
        limit, hours = 40, 12.0
    rows = collect(ctx.key, limit=limit, hours=hours)
    if len(rows) < 3:
        await ctx.finish("📭 最近没什么聊的（" + str(len(rows)) + " 条），不用补课。")
    transcript = _fmt(rows, ctx.is_group)
    await ctx.send("📖 我翻一下最近的记录…")
    try:
        # ⚠️ max_tokens 别给小：这个模型先出 reasoning，给小了正文是空的（踩过好几次）
        said = await deepseek.chat_text([
            {"role": "system", "content": _SYS},
            {"role": "user", "content": "【最近 " + str(len(rows)) + " 条】\n" + transcript},
        ], max_tokens=3000)
    except Exception as e:  # noqa: BLE001
        logger.warning("补课失败: {}", e)
        await ctx.finish("😵 总结不出来：" + str(e)[:80])
    said = (said or "").strip()
    if not said:
        await ctx.finish("😵 模型这次没给出内容，再试一次？")
    await ctx.finish("📖 补课（最近 " + str(len(rows)) + " 条）：\n" + said)


@FEATURE.on_state
def snapshot() -> dict:
    rows = [
        ["最多看几条", str(int(runtime.get_setting("recap_max", 40) or 40))],
        ["只看几小时内", str(runtime.get_setting("recap_hours", 12) or 12) + " 小时（0=不限）"],
    ]
    lists = []
    try:
        # ⚠️ 别写死群号：原来固定拿 group:1101447118 试算，那个群早解散了，
        #    面板永远显示"能取到 0 条"，看不出功能到底通不通。
        #    改成一个**登记过的群**，并把用的是哪个群写在标题里。
        scopes = [str(x.get("scope") or "") for x in known.items()]
        pick = [s for s in scopes if s.startswith("group:")] or [s for s in scopes if s]
        if pick:
            n = len(collect(pick[0], limit=40, hours=12))
            lists.append(["拿 " + pick[0] + " 试算",
                          ["最近 12 小时能取到 " + str(n) + " 条（够 3 条就能补课）"]])
        else:
            lists.append(["试算", ["还没有登记过的会话 —— 群里说一句话就有了"]])
    except Exception:  # noqa: BLE001
        pass
    return {"rows": rows, "lists": lists}
