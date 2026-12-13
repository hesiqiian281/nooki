"""群聊免@ 时，决定要不要接这句话 —— 别每句都回，像个正常群友。

**这里只管群聊**。私聊是"你找我说话"，在 `deepseek_chat` 里直接放行，
不走这套判断（个人 bot 不该在私聊里挑三拣四）。

2026-09-13 重写：以前是**掷骰子**（`random() < 0.18`，问句 ×2.2、长句 ×1.25、
闲聊 ×0.25 —— 系数全是拍脑袋）。掷骰子最大的问题是**说不清**：
用户问"她怎么不回我"，你没法解释，也没法调。现在改成算分（见 `core/attention.py`）：

    强相关 + 内容分 + 压力分 − 存在感惩罚，乘话痨度，过线才接

好处：日志里每一分的来源都打出来、参数能调、边界能离线测。
另外补了**被无视退避**：连续几次插话没人理就把等待拉长
（0→15→30→60→120→240→300 秒），群里攒够 N 条新消息立刻恢复 ——
治的是"要么一直插话、要么一整晚不说话"这两个极端。
"""

import time

from nonebot.log import logger
from nonebot.adapters.onebot.v11 import GroupMessageEvent

from . import attention, behavior, config, runtime

# 机器人名字（启动后从 QQ 拉一次，再加上 .env 里配的），用来判断"是不是在叫它"
_names: set = set()
_names_ready = False

# 每个群最近一次接话时间（留给控制台看，判定本身不用它了）
_recent_reply: dict = {}
_decisions: dict[str, int] = {}


def _note(label: str) -> None:
    _decisions[label] = _decisions.get(label, 0) + 1


def decision_stats() -> dict:
    """当前进程内的接话路径计数；不记录原文、群号或用户号。"""
    return dict(_decisions)


async def ensure_names(bot) -> None:
    """拿一次机器人当前昵称。"""
    global _names_ready
    if _names_ready:
        return
    try:
        info = await bot.call_api("get_login_info")
        nick = str((info or {}).get("nickname") or "").strip()
        if nick:
            _names.add(nick)
    except Exception as e:  # noqa: BLE001
        logger.debug("取机器人昵称失败: {}", e)
    configured = getattr(config, "GROUP_BOT_NAMES", "") or ""
    if isinstance(configured, str):
        configured = configured.split(",")
    for n in configured:
        n = n.strip()
        if n:
            _names.add(n)
    _names_ready = True


def called_by_name(text: str) -> bool:
    t = (text or "").lower()
    return any(n and n.lower() in t for n in _names)


def note_reply(group_id) -> None:
    """记一下「刚在这个群说过话」—— 退避清零，存在感里也要算上自己。"""
    gid = str(group_id)
    # 正常回复的统一收口：清掉这一轮已处理的消息，避免 pending 无限累积。
    attention.FLOW.consume("group:" + gid)
    _recent_reply[gid] = time.time()
    # 兼容旧控制台/测试仍会读取这个字典，但它不再参与判定；只保留近期群，
    # 防止机器人长期加入大量群后形成无界增长。
    if len(_recent_reply) > 1000:
        cutoff = time.time() - 86400
        for old_gid, ts in list(_recent_reply.items()):
            if ts < cutoff:
                _recent_reply.pop(old_gid, None)
        if len(_recent_reply) > 1000:
            for old_gid in list(_recent_reply)[:200]:
                _recent_reply.pop(old_gid, None)
    attention.FLOW.add("group:" + gid, is_self=True, text="")
    attention.FLOW.bo("group:" + gid).note_replying()


def _cfg(key: str, default):
    """读控制台可改的运行时值，没设置就用同名 .env 默认。"""
    return runtime.get_with_env(key, key.upper(), default)


def _num(key: str, default: float, lo: float, hi: float) -> float:
    try:
        return max(lo, min(hi, float(_cfg(key, default))))
    except (TypeError, ValueError):
        return float(default)


async def decide(bot, event, to_me: bool, semantic: bool | None = None) -> bool:
    """返回 True 表示这次接话。**只在群聊里被调用**。

    ``semantic`` 是社交判断器已经给出的确定信号；仍然从这里统一消费
    attention 流并记日志，避免“语义直通”和“频率评分”两套不可观测入口。
    """
    if not isinstance(event, GroupMessageEvent):
        return False
    if not _cfg("group_selective", getattr(config, "GROUP_SELECTIVE", True)):
        _note("selective_off")
        return True

    gid = str(getattr(event, "group_id", ""))
    scope = "group:" + gid
    flow = attention.FLOW

    text = event.get_plaintext().strip()
    has_image = any(seg.type == "image" for seg in event.message)

    # 先记进消息环：压力分（攒了几条）和存在感都靠它
    flow.add(scope, is_self=False, text=text)

    if semantic is not None:
        flow.consume(scope)
        _note("semantic_yes" if semantic else "semantic_no")
        logger.info("群 {} 社交信号{}：统一路由{}",
                    gid, "通过" if semantic else "跳过",
                    "接话" if semantic else "不接")
        return bool(semantic)

    if to_me:
        flow.consume(scope)
        _note("direct_at")
        return True
    await ensure_names(bot)

    if not text and not has_image:
        flow.consume(scope)
        _note("empty")
        return False
    if text and called_by_name(text):
        logger.info("群 {} 有人在叫名字，接话", gid)
        flow.consume(scope)
        _note("name")
        return True
    if attention.is_low_signal(text):
        logger.debug("群 {} 低信息量短反应，不主动接话: {!r}", gid, text)
        flow.consume(scope)
        _note("low_signal")
        return False

    threshold = int(round(_num("group_talk_threshold", attention.DEFAULT_THRESHOLD, 0, 200)))
    base_freq = _num("group_talk_value", 0.7, 0.0, 1.0)
    # 话痨度还要看**时段**和**课表**：晚上该安静，上课时更该安静。
    # 课表排最高优先级 —— 它真知道"你现在在上课"，而且单双周它也算得清，
    # 手写时段规则写不出这个（这是别人没有的一块）。
    busy = False
    if _cfg("group_talk_class", True):
        try:
            from . import schedule

            busy = schedule.is_busy(schedule.for_scope(scope))
        except Exception as e:  # noqa: BLE001
            logger.debug("读课表失败（按不忙处理）: {}", e)
    freq = attention.talk_value_for(
        base_freq,
        rules=str(_cfg("group_talk_rules", "") or ""),
        busy=busy,
        busy_factor=_num("group_talk_class_factor", attention.DEFAULT_BUSY_FACTOR, 0.0, 1.0),
    )
    pending = flow.pending(scope)

    # 被无视退避：连续几次没接上话就把等待拉长；攒够 N 条自动解除
    bypass = int(round(_num("group_backoff_bypass", 6, 0, 50)))
    if _cfg("group_backoff", True):
        flow.bo(scope).bypass = bypass
        left = flow.bo(scope).should_delay(pending)
        if left > 0:
            logger.info("群 {} 退避中，还有 {:.0f} 秒（攒够 {} 条立刻恢复，现在 {} 条）",
                        gid, left, bypass, pending)
            _note("backoff")
            return False

    try:
        pending_gate = int(round(_num("group_pending_threshold", 3, 1, 50)))
    except (TypeError, ValueError):
        pending_gate = 3

    own, total = flow.presence(scope)
    # 接通 attention 里预留的 focus 通道：机器人刚刚明确接住一个话题后，
    # 用户即使 @ 了别人继续追问，也给这条消息一个有限的相关性加成。
    # rule.is_recent_followup 自带 90 秒窗口和轻量词重合判断，不会把所有 @别人
    # 都误当成在叫机器人。
    from . import rule
    focus = rule.is_recent_followup(event, text=text)
    st = attention.score(
        is_group=True,
        texts=flow.pending_texts(scope) or [text or "[图片]"],
        has_at=bool(to_me),
        focus=focus,
        pending=pending,
        threshold=pending_gate,
        own_recent=own if _cfg("group_presence", True) else 0,
        total_recent=total,
        idle=flow.idle_seconds(scope),
        avg_gap=flow.avg_gap(scope),
        freq=freq,
        bot_names=_names,
    )
    # 记忆驱动行为层只提供小幅加成，不能绕过 @ 其他人和前面的硬边界。
    bonus, reason = behavior.group_bonus(scope, text)
    st["behavior_bonus"] = bonus
    st["focus"] = focus
    st["behavior_reason"] = reason
    # 加成必须进入 raw 再经过同一个 multiplier；否则日志里的“最终分”和
    # 实际配置的频率/上课系数不是一套算法，阈值调高后还会出现死锁。
    st["raw"] = float(st.get("raw") or 0) + bonus
    st["final"] = round(st["raw"] * float(st.get("multiplier") or 1.0), 2)
    # 默认阈值若高于当前配置下的可达上限，不应让群聊永久不说话。
    reachable = round(attention.PRESSURE_MAX * float(st.get("multiplier") or 1.0) + bonus)
    if threshold > reachable:
        logger.warning("群 {} 接话阈值 {} 高于当前可达分 {}，本轮按 {} 判定",
                       gid, threshold, reachable, reachable)
        threshold = max(1, reachable)
    take = st["final"] >= threshold
    _note("score_pass" if take else "score_reject")
    logger.info("群 {} {} —— {}（行为层：{} +{}）", gid, "接话" if take else "不接",
                attention.fmt(st, threshold), reason, bonus)

    if take:
        flow.consume(scope)
        return True
    # 没接：记一次"被无视"，退避往后走一格
    if _cfg("group_backoff", True):
        w = flow.bo(scope).note_silence()
        if w:
            logger.info("群 {} 开始退避：下次至少等 {:.0f} 秒", gid, w)
    # 退避期间的消息会在上面的 should_delay 分支中保留，用来触发 bypass；
    # 正常“不接”则必须消费掉，否则旧消息会被下一轮重复计分。
    flow.consume(scope)
    return False
