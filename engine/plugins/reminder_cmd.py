"""定时提醒。

    提醒 明早7:20 上早课        一次性
    提醒 每天 7:30 起床          每天
    提醒 每周三下午3点 交作业     每周
    我的提醒 / 删除提醒 早课 / 清空提醒

模型也会在回复里写 [提醒: 明早7:20 上早课]，插件解析后自动登记。
到点由共享调度器发出（每 20 秒检查一次），发完一次性提醒自动停用。

**一句话拆成两轮说也算数**：「下午2点10分提醒我」（只给了时间）→ 先把时间存进
`state.reminder_pending`，回问一句要做什么；下一句「提醒我去开会」拿存下的时间
合成一条。这两句是**分开**的两次分发，插件自己一次只看得到一句，所以必须落状态。
"""
import asyncio
import re
import time

from nonebot import get_bots
from nonebot.adapters.onebot.v11 import GroupMessageEvent
from nonebot.log import logger

from core import reminders, scheduler, send, state
from core.feature import ORDER_COMMAND, Setting, feature

# ⚠️ 负向预查别少：「定时**任务**」是「定时DSH」的指令，不是提醒。
# 少了它，提醒会抢走"定时任务"，然后拿"任务"当提醒内容去解析（踩过）。
# 不要把「提醒你一下/提醒她一下」这类叙述误认成提醒命令；
# 尤其存在待补时间槽位时，误认会把闲聊强行拼成一条提醒。
_ADD = re.compile(
    r"^(?:提醒我(?!一下)|提醒(?!我一下|你|他|她|一下)|叫我|定时)"
    r"\s*[:：,]?\s*(?!(?:任务|DSH|dsh))(.+)$", re.S)


def _guard(event) -> bool:
    """提醒的新增、查询、修改和删除都必须由本插件认领。"""
    text = (event.get_plaintext() or "").strip()
    if _SHOW.match(text) or _DEL.match(text) or _CLEAR.match(text) or _EDIT.match(text):
        return True
    if _ADD_TAIL.match(text):
        return True
    m = _ADD.match(text)
    if not m:
        return False
    if text.startswith(("叫我", "定时")):
        return reminders.parse_when(m.group(1)) is not None
    return True

# 「时间说在前面」的自然语序：下午2点10分提醒我 / 明早7:20叫我。
#
# ⚠️ 这里**故意要求句首整段都是时间**（复用 core 的 TIME_PHRASE），不是随手
# `^(.+?)提醒我$`。因为：
#   · 松着写，「妈妈叫我」「我提醒你一下」都会被吞成提醒指令；
#   · 而「你能不能下午2点10分提醒我」这种带语气前缀的，本来就该交给兜底闲聊
#     —— 那边有完整上下文，比正则硬拆靠谱。
# 也就因为这个约束，这条 pattern 命中即等于「带了可解析的时间」，不用再补 guard。
_ADD_TAIL = re.compile(
    r"^(" + reminders.TIME_PHRASE + r")\s*(?:提醒我|叫我)\s*[。.!！~～]?\s*$", re.S
)

_SHOW = re.compile(r"^(?:我的提醒|看提醒|提醒列表|有哪些提醒)$")
_DEL = re.compile(r"^(?:删除提醒|取消提醒|删提醒)\s*[:：,]?\s*(.*)$", re.S)
_CLEAR = re.compile(r"^(?:清空提醒|删除所有提醒)$")
_EDIT = re.compile(r"^修改提醒\s+([^\s]+)\s+(.+)$", re.S)

# 「只说了时间、还没说干什么」能等多久（秒）。别设太长 —— 十分钟以后的一句
# 「提醒我关灯」跟前面那个时间没关系，硬凑会凭空多出一条莫名其妙的提醒。
PENDING_TTL = 120


def _continuation(event) -> bool:
    """仅已留时间槽位的同一人，能免 @ 补充提醒事项。"""
    user = str(getattr(event, "user_id", ""))
    if isinstance(event, GroupMessageEvent):
        group = str(getattr(event, "group_id", "") or "")
        scope = "group:" + group + ":" + user
    else:
        # QQ 临时会话是 private event，即使它带 group_id 也必须跟 _scope(ctx)
        # 一样按私聊归属，否则前一句留下的时间槽位会被错误地查到 group scope。
        scope = "private:" + user
    rec = state.reminder_pending.get(scope)
    text = (event.get_plaintext() or "").strip()
    return bool(rec and _ADD.match(text) and _guard(event)
                and 0 <= time.time() - float(rec[0]) <= PENDING_TTL)

HELP = (
    "⏰ 提醒用法：\n"
    "· 提醒 明早7:20 上早课\n"
    "· 提醒 每天 7:30 起床\n"
    "· 提醒 每周三下午3点 交作业\n"
    "· 时间说前面也行：下午2:10提醒我\n"
    "· 我的提醒 / 删除提醒 早课 / 清空提醒"
)

FEATURE = feature(
    "reminder",
    title="定时提醒",
    order=ORDER_COMMAND,
    help="提醒 明早7:20 上早课 / 我的提醒",
    guard=_guard,
    trigger_bypass=_continuation,
    # 查询/删除/修改命令以及“只说时间”的补全入口由 guard 统一判断，
    # 不再被 patterns 的第二道门挡掉。
    catch_all=True,
    patterns=[_ADD, _ADD_TAIL, _SHOW, _DEL, _CLEAR, _EDIT],
    settings=[Setting("TICK", "number", 20, "到点检查间隔（秒）")],
    markers={"提醒": "remind"},
    prompt_order=20,
    prompt=(
        "【定时提醒】\n"
        "- 对方让你提醒他做某事时，在回复末尾写 [提醒: 时间 事项]，例如：\n"
        "  [提醒: 明早7:20 上早课]、[提醒: 每天 7:30 起床]、[提醒: 每周三下午3点 交作业]\n"
        "- 时间必须写清楚（今天/明天/后天/每天/每周几 + 几点），系统会登记并在到点主动发消息。\n"
        "- ⚠️ **没写 [提醒: …] 标记时，绝对不许说「记下了」「好的记下了」**。\n"
        "  系统只认这个标记 —— 没写标记却说记下了，就是骗他：到点一声不响（踩过）。\n"
        "  缺时间就问他几点，缺事项就问他做什么，等他说全了再写标记。\n"
        "- ⚠️ **事项文字里不要写「明天/今晚/后天」这种相对说法** —— 提醒是以后才念出来的，\n"
        "  到时候「明天」就变成错的了（踩过：前一天写的「今晚10:30 明天8:30体检」，\n"
        "  第二天 10:30 响的时候看起来像还没体检，跟刚说过的「体检回来了」自相矛盾）。\n"
        "  时间给系统看、事项写清楚事就行：`[提醒: 明天 07:20 起床去体检]`、\n"
        "  `[提醒: 09-12 08:30 体检]`。\n"
        "- 已经在【时间】【日程】里给了当前时间和课表，别反问对方今天周几。"
    ),
)


# --------------------------------------------------------------------------
# 「时间」和「事项」分开说的两个人话小工具
# --------------------------------------------------------------------------
def _body(text: str) -> str:
    """取出这段话里「该被解析的时间 + 事项」那部分；不是提醒指令就返回空串。

    动词在前（提醒 明早7:20 上早课）取动词**之后**的；
    时间在前（下午2点10分提醒我）取动词**之前**的。
    两种都接不住 → 调用方据此判定「这句跟提醒无关」，回一句用法说明。
    """
    m = _ADD.search(text)
    if m:
        return m.group(1).strip()
    m = _ADD_TAIL.search(text)
    if m:
        return m.group(1).strip()
    return ""


def _remember(scope: str, when: dict) -> None:
    state.reminder_pending[scope] = (time.time(), when)


def _pending(scope: str) -> dict:
    """取「只说了时间、还没说干什么」的那半条；过期就顺手丢掉。"""
    rec = state.reminder_pending.get(scope)
    if not rec:
        return {}
    if time.time() - float(rec[0]) > PENDING_TTL:
        state.reminder_pending.pop(scope, None)
        return {}
    return rec[1] or {}


def _scope(ctx) -> str:
    """新提醒按「群 + 发言人」隔离，私聊保持原 key。"""
    return ("group:" + ctx.group_id + ":" + ctx.user_id) if ctx.is_group else ctx.key


def _scopes(ctx) -> list[str]:
    """读取时兼容旧版按群保存的提醒，避免升级后看起来像丢数据。"""
    primary = _scope(ctx)
    legacy = ctx.key
    return [primary, legacy] if primary != legacy else [primary]


@FEATURE.on_message
async def handle(ctx) -> None:
    text = ctx.text
    scope = _scope(ctx)
    scopes = _scopes(ctx)

    if _SHOW.search(text):
        mine = []
        seen = set()
        for sc in scopes:
            for item in reminders.items(sc):
                if item.get("id") not in seen:
                    seen.add(item.get("id"))
                    mine.append(item)
        if not mine:
            await ctx.finish("⏰ 现在没有提醒。\n" + HELP)
        mine.sort(key=lambda i: i.get("at") or i.get("time") or "")
        lines = ["⏰ 你有 " + str(len(mine)) + " 条提醒："]
        lines += ["· " + reminders.describe(i) for i in mine[:20]]
        lines.append("")
        lines.append("删掉：发「删除提醒 关键词」")
        await ctx.finish("\n".join(lines))

    m = _DEL.search(text)
    if m:
        keyword = (m.group(1) or "").strip()
        n = sum(reminders.remove(sc, keyword) for sc in scopes)
        if n:
            await ctx.finish("✅ 删掉 " + str(n) + " 条提醒。")
        await ctx.finish("没找到匹配的提醒，发「我的提醒」看看有哪些。")

    if _CLEAR.search(text):
        for sc in scopes:
            state.reminder_pending.pop(sc, None)
        n = sum(reminders.remove(sc, "") for sc in scopes)
        await ctx.finish("🧹 清掉了 " + str(n) + " 条提醒。")

    m = _EDIT.search(text)
    if m:
        item = reminders.get(m.group(1))
        if item is None or item.get("scope") not in scopes:
            await ctx.finish("没找到这条提醒。先发「我的提醒」查看编号。")
        body = m.group(2).strip()
        when = reminders.parse_when(body)
        if not when:
            await ctx.finish("没看懂新的时间。例：修改提醒 编号 每天23:30 关灯")
        content = reminders.strip_time(body)
        try:
            updated = reminders.update(item["id"], text=content or item.get("text"), when=when)
        except ValueError as e:
            await ctx.finish("修改失败：" + str(e))
        await ctx.finish("✅ 已修改：" + reminders.describe(updated or item))

    body = _body(text)
    if not body:
        await ctx.finish("没认出时间，换个说法试试：\n" + HELP)

    when = reminders.parse_when(body)
    content = reminders.strip_time(body)

    if when and content:
        state.reminder_pending.pop(scope, None)
        item = reminders.add(scope, content, when)
        await ctx.finish("✅ 记下了：" + reminders.describe(item))

    if when:
        # 只说了时间、没说干什么。**这里绝不能回「记下了」** —— 那一刻其实什么
        # 都没建（用户踩过：机器人说「记是记下了」，到点一声不响，去查
        # data/reminders.json 是空的）。先把时间存住，如实回问。
        _remember(scope, when)
        await ctx.finish("⏰ " + (reminders.describe_when(when) or "那个点")
                         + " 要提醒你做什么？说一句，我就补上。")

    # 这句没给时间。那它可能是**上一轮的补全**（「下午2点10分提醒我」→「提醒我去开会」）：
    # 拿存着的时间合成一条。自己就能定，不用赌模型会不会写 [提醒:] 标记。
    pend = _pending(scope)
    if pend and content:
        state.reminder_pending.pop(scope, None)
        item = reminders.add(scope, content, pend)
        await ctx.finish("✅ 记下了：" + reminders.describe(item))

    await ctx.finish("没认出时间，换个说法试试：\n" + HELP)


@FEATURE.on_state
def snapshot() -> dict:
    # 控制台打开时顺手迁移历史重复项，避免旧数据一直显示成两条。
    reminders.deduplicate()
    mine = reminders.items()
    mine.sort(key=lambda i: i.get("at") or i.get("time") or "")
    lists = []
    if mine:
        lists.append(["提醒列表", [
            reminders.describe(i) + "　— " + str(i.get("scope") or "") for i in mine[:30]
        ]])
    rows = [["待触发", str(len(mine)) + " 条"]]
    if state.reminder_pending:
        rows.append(["等补事项", str(len(state.reminder_pending)) + " 个会话"])
    return {"rows": rows, "lists": lists}


# --------------------------- 到点触发 ---------------------------
@FEATURE.on_marker("提醒")
async def on_remind(arg: str, ctx) -> bool:
    """模型在回复里写了 [提醒: 明早7:20 上早课] 时走这里。"""
    when = reminders.parse_when(arg)
    if not when:
        logger.warning("模型提醒标记无法解析时间，不登记: {}", (arg or "")[:120])
        return False
    scope = _scope(ctx)
    item = reminders.add(scope, reminders.strip_time(arg) or "该做点什么了", when)
    # 模型已经把这条登记掉了，那半条等着补事项的时间就作废了，别留着凑出第二条
    state.reminder_pending.pop(scope, None)
    logger.info("模型登记提醒: {}", reminders.describe(item))
    return True


_CHECK_DUE_LOCK = asyncio.Lock()


async def check_due() -> None:
    if reminders.shared_enabled() and not reminders.enabled():return
    async with _CHECK_DUE_LOCK:
        await _check_due_unlocked()


async def _check_due_unlocked() -> None:
    # 兼容旧版本已经写入的重复提醒；下一次巡检前自动合并，避免重复发送。
    reminders.deduplicate()
    for it in reminders.due():
        if reminders.shared_enabled() and not reminders.enabled():return
        # Canonical service contains both channels. Only the local adapter may
        # present desktop items; a binding is never authority to send them QQ.
        if it.get('delivery_channel')=='desktop' or str(it.get('scope','')).startswith('desktop:'):
            continue
        bots = get_bots()
        if not bots:
            continue
        bot = next(iter(bots.values()))
        scope = str(it.get("scope") or "")
        # ⚠️ 提醒文字是**当时**写的，可能带「明天/今晚」这种相对说法，
        # 到点才念出来就会自相矛盾（用户撞上过：早上刚说「体检回来了」，
        # 10:30 的提醒却说「明天8:30体检」）。这里三件事：
        # ① 迟到的说明本该几点提醒 ② 不是今天写的就标出是哪天写的
        text = "⏰ 提醒：" + (it.get("text") or "")
        when = str(it.get("at") or "") or str(it.get("time") or "")
        if it.get("late") and when:
            hhmm = when.split("T")[-1][:5] or when[:5]
            text = "⏰ 提醒（本该 " + hhmm + " 提醒你，刚才没发出去）：" + (it.get("text") or "")
        created = float(it.get("created") or 0)
        if created:
            c = time.strftime("%m-%d", time.localtime(created))
            if c != time.strftime("%m-%d"):
                text += "\n（这条是 " + c + " 记下的，里面的「今天/明天」按那天算）"
        try:
            kind, _, rest = scope.partition(":")
            if reminders.shared_enabled() and not reminders.claim_occurrence(str(it.get('id') or ''),str(it.get('occurrence') or '')):
                continue
            if kind == "group":
                # 新格式是 group:<群号>:<QQ>，旧格式仍是 group:<群号>。
                gid = rest.split(":", 1)[0]
                receipt=await bot.send_group_msg(group_id=int(gid), message=send.qq_text(text))
            else:
                receipt=await bot.send_private_msg(user_id=int(rest), message=send.qq_text(text))
            if reminders.shared_enabled():
                mid=receipt.get('message_id') if type(receipt)is dict else None
                if type(mid) not in (str,int) or not str(mid).isdigit() or not 0<int(mid)<2**63:
                    raise ValueError('QQ delivery receipt unconfirmed; not automatically retried')
            reminders.mark_fired(str(it.get("id") or ""), str(it.get("occurrence") or ""))
            logger.info("提醒已发出 [{}] {}{}", scope, it.get("text"),
                        "（迟到补发）" if it.get("late") else "")
        except Exception as e:  # noqa: BLE001
            logger.warning("发提醒失败 {}: {}", scope, e)


scheduler.every(20, check_due, delay=20, name="提醒到点检查")
