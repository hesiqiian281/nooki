"""控制台里的「她眼中的你」：优先展示反思卡片，兼顾已确认的高质量记忆。"""
from core import companion_reflection, life, memory
from core.feature import ORDER_COMMAND, feature


FEATURE = feature(
    "self_view",
    title="她眼中的你",
    order=ORDER_COMMAND,
    help="控制台查看她目前通过反思与长期记忆形成的关于你的印象",
)


@FEATURE.on_state
def snapshot() -> dict:
    pid = life.persona_for_scope("")
    scope = ("desktop:local-user:persona:" + pid) if pid else ""
    card = companion_reflection.get_reflection(pid, scope)
    rows = []
    try:
        facts = [x for x in memory.facts() if x.get("active", True)
                 and (x.get("important") or float(x.get("confidence") or 0) >= 0.80)]
        facts.sort(key=lambda x: (bool(x.get("important")), float(x.get("updated") or 0)),
                   reverse=True)
        for item in facts[:15]:
            rows.append(str(item.get("text") or "")[:180])
    except Exception:
        rows = []
    traits = list(card.get("traits") or [])
    moments = list(card.get("shared_moments") or [])
    lists = [["印象关键词", traits or ["正常聊天或点击提炼记忆后自动形成"]]]
    if moments:
        lists.append(["最近一起经历的事", moments])
    lists.append(["已记住的高置信度事实", rows or ["还没有足够确定的内容；正常聊天一段时间后会慢慢形成。"]])
    return {
        "rows": [
            ["当前角色", str(card.get("persona_name") or "鲸鱼娘")],
            ["她眼中的你", str(card.get("summary") or "—")],
            ["已确认事实", str(len(rows)) + " 条"],
            ["最近反思", str(card.get("updated_at") or "尚未触发模型反思（当前为兜底展示）")],
        ],
        "lists": lists,
    }
