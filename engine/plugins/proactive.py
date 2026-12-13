"""主动冒泡：像网友一样，在空闲时间随机搭话。

规则：
- 只对白名单生效（私聊 PROACTIVE_USERS / 群 PROACTIVE_GROUPS，也能用指令现场加）
- 静默时段（默认 00:00-08:00）绝不主动发 —— 正常消息照常回，只是不主动找你
- 随机间隔：私聊默认 90~240 分钟，群默认 180~480 分钟
- 私聊会看用户作息：上班/上课时段不打扰（用「我的作息 9:00-18:00 工作日」告诉它）
- 刚聊完 30 分钟内不冒泡（PROACTIVE_SKIP_AFTER_CHAT_MIN）

指令（私聊）：
    我的作息 9:00-18:00 工作日     记下作息
    看作息 / 清空作息
    冒泡开启 / 冒泡关闭            把自己加进/移出私聊白名单
指令（群里，管理员）：
    冒泡加入 / 冒泡退出            把当前群加进/移出白名单
指令（管理员）：
    冒泡                          立刻冒一条看看效果
    冒泡状态                      看名单、作息、下次时间

定时循环交给 core.scheduler（以前这里自己写了 while True + on_startup + on_shutdown）。
"""
import random
import re
import time
from datetime import datetime

from nonebot import get_bots, on_notice
from nonebot.adapters.onebot.v11 import Bot, GroupIncreaseNoticeEvent, GroupMessageEvent, MessageEvent
from nonebot.log import logger

from core import clock
from core import (activity_hours, chatlog, config, countdown, deepseek, dialog, jsonstore, life, memory_review, memes, memory, names,
                  personas, prompt, proactive_signal, promises, relation, reply_metrics, runtime, schedule, scheduler, send,
                  tasks, usage)
from core import reply as reply_mod
from core.feature import ORDER_ADMIN, Setting, feature

STORE = config.DATA_DIR / "proactive.json"
DISALLOWED_RECHECK_SECONDS = 5 * 60
POST_BLOCK_RESCHEDULE_MIN_SECONDS = 5 * 60
POST_BLOCK_RESCHEDULE_MAX_SECONDS = 30 * 60

_data = {
    "groups": [],
    "users": [],
    "schedules": {},
    "next": {},
    "blocked": [],
}


# --------------------------- 存档 ---------------------------
def _load() -> None:
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    raw = jsonstore.load(STORE, {})
    if not isinstance(raw, dict):
        raw = {}
    _data["groups"] = [str(x) for x in (raw.get("groups") or config.PROACTIVE_GROUPS)]
    _data["users"] = [str(x) for x in (raw.get("users") or config.PROACTIVE_USERS)]
    _data["schedules"] = raw.get("schedules") or {}
    _data["next"] = raw.get("next") or {}
    raw_blocked = raw.get("blocked", [])
    if not isinstance(raw_blocked, (list, tuple, set)):
        raw_blocked = []
    _data["blocked"] = [str(key) for key in raw_blocked if str(key)]
    logger.info("主动冒泡已加载：{} 个私聊 / {} 个群", len(_data["users"]), len(_data["groups"]))


def reload() -> None:
    """备份恢复后重新读取冒泡名单和调度状态。"""
    _load()


def _save() -> None:
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(STORE, _data, indent=2)
    except Exception as e:  # noqa: BLE001
        logger.warning("冒泡存档失败: {}", e)


def _delay(kind: str, tid: str = "") -> float:
    """下一次冒泡间隔（秒）。

    会乘一个「关系加成」：好感高的私聊更主动（间隔缩短），
    好感负的少去烦人家。加成算不出来就按原样来，绝不影响冒泡本身。
    """
    lo, hi = (config.PROACTIVE_GROUP_MIN_MINUTES, config.PROACTIVE_GROUP_MAX_MINUTES) \
        if kind == "group" else (config.PROACTIVE_MIN_MINUTES, config.PROACTIVE_MAX_MINUTES)
    if hi < lo:
        hi = lo
    delay = random.uniform(lo, hi) * 60.0
    if kind == "user" and tid:
        try:
            from core import personas, relation

            conv = "private:" + tid
            delay *= relation.proactive_boost(conv, personas.scope_name(conv), tid)
        except Exception as e:  # noqa: BLE001
            logger.debug("关系加成算失败（按原间隔走）: {}", e)
    try:
        # 有明确日常记录时稍微更容易自然地想起对方；这是小幅加成，
        # 不绕过白名单、静默时段和作息限制。「她的一天」按人设分，所以取这个目标的会话人设。
        delay *= life.share_signal(persona=life.persona_for_scope(
            ("group:" if kind == "group" else "private:") + str(tid or "")))
    except Exception as e:  # noqa: BLE001
        logger.debug("生活状态加成算失败（按原间隔走）: {}", e)
    if tid and FEATURE.setting("ACTIVE_HOURS"):
        try:
            from core import rule as rule_mod

            scope = ("group:" if kind == "group" else "private:") + str(tid)
            raw_scopes = str(FEATURE.setting("ACTIVE_HOURS_SCOPES") or "")
            allowed_scopes = {x.strip() for x in raw_scopes.split(",") if x.strip()}
            if not allowed_scopes or scope in allowed_scopes:
                activity = activity_hours.assess(
                    chatlog.timeline(scope, limit=1000),
                    target_ts=time.time() + delay,
                    bot_qqs=rule_mod.configured_bot_qqs())
                if activity["reason"] == "applied":
                    delay *= activity["factor"]
                    logger.info("冒泡活跃时段择时：样本 {} 条／{} 天，候选 {} 点，间隔系数 {}",
                                activity["samples"], activity["active_days"],
                                activity["target_hour"], activity["factor"])
                else:
                    logger.debug("冒泡活跃时段择时跳过：{}（{} 条／{} 天）",
                                 activity["reason"], activity["samples"], activity["active_days"])
            else:
                logger.debug("冒泡活跃时段试点未包含当前会话：{}", scope)
        except Exception as e:  # noqa: BLE001
            logger.debug("活跃时段估算失败（按原间隔走）: {}", e)
    if kind == "group" and tid and FEATURE.setting("RECEPTION_SIGNAL"):
        try:
            from core import rule as rule_mod

            signal = proactive_signal.assess(
                chatlog.timeline("group:" + str(tid), limit=1000),
                bot_qqs=rule_mod.configured_bot_qqs())
            proactive_signal.record_decision(signal)
            delay = proactive_signal.adjust(
                delay, signal, minimum=lo * 60.0, maximum=hi * 60.0)
            logger.info("群冒泡接力信号：{}（下次间隔 {:.0f} 分钟）",
                        signal["reason"], delay / 60.0)
        except Exception as e:  # noqa: BLE001
            logger.debug("群冒泡接力信号读取失败（按原间隔走）: {}", e)
    # 关系、活跃时段等倍率只用于在区间内择时；不可突破用户设置的硬边界。
    return proactive_signal.clamp_interval(delay, minimum=lo * 60.0, maximum=hi * 60.0)


# --------------------------- 对外（别的插件用，别再摸 _data 私有字典）----------
def is_enabled() -> bool:
    """总开关：能用指令在 QQ 里改（存在 runtime），没设过就跟随 .env。"""
    v = runtime.get("proactive_enabled")
    return bool(config.PROACTIVE_ENABLED if v is None else v)


def roster() -> tuple:
    """(私聊名单, 群名单)。"""
    return list(_data["users"]), list(_data["groups"])


async def roster_lines(bot, *, is_group: bool, gid: str = "",
                       now: float | None = None) -> list:
    """名单的「按场合脱敏」版：**群里只报本群，私聊才给全量**。

    为什么必须这样：这些状态是发到聊天窗口里的，在群里发就等于一屋子人都看到了
    —— 把别的群号和私聊 QQ 号列出来，等于把用户信息摊给陌生人看（用户提的）。
    私聊窗口只有管理员自己看得到，才给全量。

    控制台的「主动冒泡」页不受影响（那是本机页面）。
    """
    now = now or time.time()
    users, groups = roster()
    if is_group:
        if gid and gid in groups:
            nm = await names.group_name(bot, gid)
            return ["· 本群在冒泡名单里：" + nm + "（" + gid + "）｜下次："
                    + _left_minutes(now, next_at("group:" + gid))]
        return ["· 本群不在冒泡名单里（想加就在群里发「冒泡加入」）",
                "· 完整名单（" + str(len(users)) + " 个私聊 / " + str(len(groups))
                + " 个群）只在私聊里显示"]
    lines = []
    if users:
        desc = []
        for uid in users:
            desc.append(await names.friend_name(bot, uid) + "(" + uid + ")")
        lines.append("· 私聊：" + "、".join(desc))
    else:
        lines.append("· 私聊：（空）发「冒泡开启」把自己加进来")
    if groups:
        desc = []
        for g in groups:
            desc.append(await names.group_name(bot, g) + "(" + g + ")")
        lines.append("· 群聊：" + "、".join(desc))
    else:
        lines.append("· 群聊：（空）在目标群发「冒泡加入」")
    return lines


def next_at(key: str):
    return _data["next"].get(key)


# --------------------------- 能不能发 ---------------------------
def _quiet_now() -> bool:
    return schedule.in_range(config.PROACTIVE_QUIET)


def _allowed(kind: str, tid: str) -> bool:
    if _quiet_now():
        logger.debug("冒泡跳过：静默时段 {}", config.PROACTIVE_QUIET)
        return False
    key = kind + ":" + tid
    # 刚聊过就别打扰
    try:
        last = dialog.last_active("private:" + tid if kind == "user" else "group:" + tid)
        if last and time.time() - last < config.PROACTIVE_SKIP_AFTER_CHAT_MIN * 60:
            logger.debug("冒泡跳过：{} 刚聊过（{} 分钟内）", key, int(config.PROACTIVE_SKIP_AFTER_CHAT_MIN))
            return False
    except Exception:  # noqa: BLE001
        pass
    # 私聊还要看作息
    if kind == "user":
        sched = _data["schedules"].get(tid) or {}
        if schedule.is_busy(sched):
            logger.debug("冒泡跳过：{} 正在忙（作息 {}）", key, schedule.describe(_data["schedules"].get(tid) or {}))
            return False
        if life.is_resting_now(persona=life.persona_for_scope("private:" + str(tid or ""))):
            logger.debug("冒泡跳过：{} 当前处于她的一天休息时段", key)
            return False
    return True


# --------------------------- 生成内容 ---------------------------
_PROMPT_PRIVATE = (
    "你要主动给一位 QQ 好友发条消息，就像网友随口搭话，不是客服。\n"
    "要求：\n"
    "- 一到两句话，口语化、自然、有点人味\n"
    "- 可以问候、说此刻的心情、想起之前聊过的事、吐槽一句、问个小问题\n"
    "- 不要自我介绍，不要说「有什么可以帮你」，不要每句都问「在忙吗」\n"
    "- 只输出消息本身，不要引号、不要 Markdown\n"
    "- 现在是 {now}（{weekday}），可以自然带一点时间感，但别每句都提时间\n"
    "- 想发个表情包就在末尾单独写 [表情: 标签]，不想发就不写"
)

_PROMPT_GROUP = (
    "你要在一个 QQ 群里冒个泡，像个普通群友，不是机器人播报。\n"
    "要求：\n"
    "- 一句话就够，轻松随意\n"
    "- 可以是随口感叹、接一句刚聊的话题、吐槽天气\n"
    "- 不要 @全体，不要像发通知，不要自我介绍\n"
    "- 只输出消息本身，不要引号、不要 Markdown\n"
    "- 想发个表情包就写 [表情: 标签]"
)

_WEEK = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]


async def _compose(kind: str, tid: str) -> str:
    now = datetime.now()
    stamp = now.strftime("%H:%M")
    tpl = _PROMPT_PRIVATE if kind == "user" else _PROMPT_GROUP
    hkey = "private:" + tid if kind == "user" else "group:" + tid
    # ⚠️ 冒泡也必须是**这个会话绑定的那个人设**在说话。
    # 以前这里只用一个写死的通用模板：不给现在几点、不给人设、不传 scope ——
    # 于是群里（绑的鲸鱼娘）冒出来一句义妹腔，用户直接说「又串人设了」（踩过）。
    who_persona = personas.scope_name(hkey)

    history, past = [], ""
    try:
        history = dialog.safe_recent(hkey, 6)
        past = chatlog.summary(hkey)
        if kind != "user":
            # 群聊历史是按人分开存的，只读 group:<群号> 会读到旧的共享槽
            # （实测把它当成"刚聊过"，冒出来一句 9 月 10 日的梗）。
            # 这里把各成员的槽按时间并起来，取最近 6 条。
            merge_after = time.time() - 3 * 24 * 3600
            rows = []
            for s in chatlog.scopes():
                if s.startswith("group:" + str(tid) + ":"):
                    rows += chatlog.since(s, merge_after)
                    if not past:
                        past = chatlog.summary(s)
            rows.sort(key=lambda m: float(m.get("ts") or 0))
            if rows:
                history = [chatlog.model_history_message(m, self_name=who_persona or "我")
                           for m in rows[-6:]]
    except Exception as e:  # noqa: BLE001
        logger.debug("冒泡取上下文失败: {}", e)

    # 记忆：带上这个人设能看到的那些（共享层 + 它自己的私有层）
    mem = ""
    try:
        mem = memory.context(hkey, "最近怎么样 在做什么", limit=5, persona=who_persona)
    except Exception as e:  # noqa: BLE001
        logger.debug("冒泡取记忆失败: {}", e)

    # 时间/日程、关系数值、倒计时：和人设一样按会话取
    extra = []
    try:
        extra.append(clock.context(tid if kind == "user" else ""))
    except Exception as e:  # noqa: BLE001
        logger.debug("冒泡取时间失败: {}", e)
    try:
        blk = relation.context(hkey, who_persona, tid if kind == "user" else "")
        if blk:
            extra.append(blk)
    except Exception as e:  # noqa: BLE001
        logger.debug("冒泡取关系失败: {}", e)
    try:
        blk = countdown.context(hkey)
        if blk:
            extra.append(blk)
    except Exception as e:  # noqa: BLE001
        logger.debug("冒泡取倒计时失败: {}", e)
    try:
        blk = life.context(persona=who_persona or life.persona_for_scope(hkey))
        if blk:
            extra.append(blk)
    except Exception as e:  # noqa: BLE001
        logger.debug("冒泡取生活状态失败: {}", e)
    try:
        blk = memory_review.context(hkey, who_persona)
        if blk:
            extra.append(blk)
    except Exception as e:  # noqa: BLE001
        logger.debug("冒泡取记忆复盘失败: {}", e)

    # 主动冒泡也要沿用这个会话的工作/陪伴模式；不传 mode 会落回 work，
    # 模型就会把随口搭话写成“给你汇报下一步”的工作报告。
    try:
        mode = relation.mode_of(hkey, who_persona) or "hybrid"
    except Exception as e:  # noqa: BLE001
        logger.debug("读取冒泡模式失败，使用混合模式: {}", e)
        mode = "hybrid"

    # 先拼「她是谁 + 她记得什么 + 现在几点」，再把「主动搭话」的任务说明压在最下面
    # （越靠后越近，模型注意力更足）
    system = prompt.system_prompt(mem, "\n".join(x for x in extra if x),
                                  scope=hkey, mode=mode, is_group=(kind == "group"))
    system += "\n\n" + tpl.replace("{now}", stamp).replace("{weekday}", _WEEK[now.weekday()])
    if not who_persona:
        logger.debug("冒泡 [{}] 没绑人设，用默认提示词", hkey)

    messages = [{"role": "system", "content": system}]
    if past:
        messages.append({"role": "system", "content": "（更早之前聊过的事，摘要：）\n" + past})
    if history:
        messages.append({"role": "system", "content":
                         "（以下是你们最近聊过的内容，按时间顺序。可以自然接上，也可以完全不提；"
                         "但**不要问已经问过的事、不要跟自己刚说过的话打架**）"})
        messages.extend(history)
    messages.append({"role": "user", "content":
                     "现在，说点什么吧。\n"
                     "（没有明确写进生活状态的自身细节不要编造；可以自然说感受，但不能把猜测说成发生过。）"})
    # 注意：这个模型会先产出 reasoning，max_tokens 给小了正文会被挤成空
    for budget in (1400, 2000):
        text = await deepseek.chat_text(messages, max_tokens=budget, temperature=1.15)
        text = (text or "").strip()
        if text:
            return text
        logger.warning("冒泡生成空文本（max_tokens={}），提高预算重试", budget)
    return ""


async def _deliver(bot: Bot, kind: str, tid: str, raw: str) -> None:
    clean, actions = reply_mod.parse(raw)
    if clean:
        if kind == "user":
            await bot.send_private_msg(user_id=int(tid), message=send.qq_text(clean))
        else:
            await bot.send_group_msg(group_id=int(tid), message=send.qq_text(clean))
        _remember_bubble(kind, tid, clean)
    for act, arg in actions[:2]:
        if act == "sticker":
            path = memes.pick(arg or None)
            if not path:
                continue
            seg = send.image_segment(path)
            if kind == "user":
                await bot.send_private_msg(user_id=int(tid), message=seg)
            else:
                await bot.send_group_msg(group_id=int(tid), message=seg)
            label = "「" + arg + "」" if arg else ""
            _remember_bubble(kind, tid, "（发出了一张" + label + "表情包）",
                             entry_kind="sticker")


async def bubble_now(kind: str, tid: str) -> str:
    """立刻冒一条（手动测试也走这里）。返回发出去的文本。"""
    bots = get_bots()
    if not bots:
        raise RuntimeError("机器人还没连上 QQ")
    bot = next(iter(bots.values()))
    due = None
    if kind == "user" and FEATURE.setting("PROMISE_FOLLOWUP"):
        raw_scopes = str(FEATURE.setting("PROMISE_FOLLOWUP_SCOPES") or "")
        allowed = {item.strip() for item in raw_scopes.replace("，", ",").split(",")
                   if item.strip()}
        scope = "private:" + tid
        # Empty preserves existing opt-in behavior; rollout uses a single QQ.
        if not allowed or "*" in allowed or scope in allowed:
            due = promises.pending_proactive(scope)
    if due:
        raw = "之前记下的事「" + due["text"] + "」今天到日子了。要我陪你一起弄吗？"
    else:
        raw = await _compose(kind, tid)
    if not raw:
        raise RuntimeError("模型没生成内容")
    logger.info("主动冒泡内容 -> {}:{} : {}", kind, tid, raw[:80])
    if due:
        # 承诺正文是用户可控文本，不能经过 reply.parse 的动作标签解析。
        await bot.send_private_msg(user_id=int(tid), message=send.qq_text(raw))
        _remember_bubble(kind, tid, raw)
        promises.mark_proactive("private:" + tid, due["id"])
        return raw
    await _deliver(bot, kind, tid, raw)
    text = reply_mod.parse(raw)[0] or raw
    return text


def _remember_bubble(kind: str, tid: str, text: str, *,
                     entry_kind: str = "proactive") -> None:
    """把自己刚冒的泡写进对话记录。

    ⚠️ 不写的话，紧接着的回复会「看不见自己刚说过什么」：
    实测冒泡说「要不要早点洗头、明天想吃什么」，用户回「那要我帮你洗头吗」，
    机器人却答「上一句还在问厘呢」—— 它眼里上一句是 20 分钟前的问厘。
    """
    text = (text or "").strip()
    if not text:
        return
    scopes = ["private:" + str(tid)]
    if kind != "user":
        scopes = ["group:" + str(tid)]
        # 群聊时间线会读取共享线 group:<群号>。不要再扇出到每个用户线，
        # 否则同一句主动消息会在时间线里重复 6~9 次，机器人会读着自己的回声说话。
    for scope in scopes:
        try:
            chatlog.append(scope, "assistant", text, kind=entry_kind, defer=True)
        except Exception as e:  # noqa: BLE001
            logger.debug("冒泡写 chatlog 失败 [{}]: {}", scope, e)
        if entry_kind == "proactive":
            try:
                active_persona = personas.scope_name(scope)
                active_mode = relation.mode_of(scope, active_persona)
                source_parts = prompt.source_of(
                    scope, mode=active_mode, is_group=(kind != "user")
                ).get("parts") or []
                # 主动/被动属于统计维度，不拆成不同提示词版本桶。
                reply_metrics.record(
                    text, persona=personas.scope_name(scope) or "默认",
                    prompt_version=reply_metrics.fingerprint(source_parts),
                    proactive=True)
            except Exception as e:  # noqa: BLE001
                logger.debug("记录主动回复表达指标失败（不影响冒泡）: {}", e)


# --------------------------- 定时检查 ---------------------------
async def tick() -> None:
    if not is_enabled():
        return
    # 今天额度用完了就先别冒泡 —— 主动搭话是最「可有可无」的调用，
    # 省下的额度留给正经聊天（用户担心过「群人多费额度」）
    if usage.over_budget():
        logger.info("冒泡跳过：今天 token 额度已用完（{}）", usage.today()["total"])
        return
    now = time.time()
    targets = [("user", u) for u in _data["users"]] + [("group", g) for g in _data["groups"]]
    active_keys = {kind + ":" + tid for kind, tid in targets}
    blocked = _data.setdefault("blocked", [])
    blocked[:] = [key for key in blocked if key in active_keys]
    for kind, tid in targets:
        key = kind + ":" + tid
        nxt = _data["next"].get(key)
        if nxt is None:
            _data["next"][key] = now + _delay(kind, tid)  # 重启后重新排期
            continue
        if now < nxt:
            continue
        if not _allowed(kind, tid):
            # Don't consume a whole randomized interval while quiet/busy. Recheck
            # periodically so an expired quiet window becomes eligible soon,
            # without logging and re-evaluating every scheduler tick.
            if key not in blocked:
                blocked.append(key)
            _data["next"][key] = now + DISALLOWED_RECHECK_SECONDS
            continue
        if key in blocked:
            # A quiet/busy window may unblock many targets at once. Give each a
            # persisted random grace period so they resume gradually instead of
            # all bubbling on the first eligible scheduler tick.
            blocked.remove(key)
            _data["next"][key] = now + random.uniform(
                POST_BLOCK_RESCHEDULE_MIN_SECONDS,
                POST_BLOCK_RESCHEDULE_MAX_SECONDS,
            )
            continue
        _data["next"][key] = now + _delay(kind, tid)
        try:
            await bubble_now(kind, tid)
        except Exception as e:  # noqa: BLE001
            logger.warning("冒泡失败 {}: {}", key, e)
    _save()


_load()
scheduler.every(60, tick, delay=90, name="主动冒泡检查")


# --------------------------- 被拉进新群 ---------------------------
def _join_rule(event) -> bool:
    """机器人自己被拉进群时触发。"""
    return (isinstance(event, GroupIncreaseNoticeEvent)
            and str(event.user_id) == str(event.self_id))


joined = on_notice(rule=_join_rule, priority=3, block=False)


@joined.handle()
async def handle_joined(bot: Bot, event: GroupIncreaseNoticeEvent) -> None:
    gid = str(event.group_id)
    try:
        nm = await names.group_name(bot, gid)
    except Exception as e:  # noqa: BLE001
        logger.debug("读取新群名称失败 [{}]: {}", gid, e)
        nm = "未知群"
    # 「自我识别」：**被拉进群的那一刻**就登记，不用等有人说话。
    # 以前只有"收到消息"才登记 —— 于是刚拉进去的群在控制台里看不到，
    # 用户会问"能不能做识别啊"（而他刚拉完，群里还没人发言）。
    try:
        from core import known

        scope = "group:" + gid
        known.touch(scope, count=False)   # 入群不是消息，别计进消息数
        tasks.spawn(known.probe(bot, scope), kind="known.probe", scope=scope,
                    title="入群后探测成员", swallow=True)
    except Exception as e:  # noqa: BLE001
        logger.debug("入群登记失败: {}", e)
    if config.PROACTIVE_AUTO_JOIN:
        if gid not in _data["groups"]:
            _data["groups"].append(gid)
        _data["next"]["group:" + gid] = time.time() + _delay("group", gid)
        _save()
        logger.info("冒泡：新群 {} 已自动加入名单", gid)
        await joined.finish(
            "大家好，我是" + str(await names.bot_name(bot)) + "～\n"
            "（这个群已经开启自动冒泡，我会隔几小时随口说一句。想关掉就发「冒泡退出」。）"
        )
    else:
        logger.info("冒泡：被拉进新群 {}（{}），未自动加入名单", gid, nm)
        await joined.finish(
            "大家好，我是" + str(await names.bot_name(bot)) + "～\n"
            "想让我偶尔在群里冒个泡，发一句「冒泡加入」就行；不想的话忽略这条消息即可。"
        )


# --------------------------- 指令 ---------------------------
_HELP = (
    "🫧 冒泡相关：\n"
    "· 我的作息 9:00-18:00 工作日（告诉我你什么时候忙）\n"
    "· 看作息 / 清空作息\n"
    "· 冒泡开启 / 冒泡关闭（把自己加进/移出私聊名单）\n"
    "· 冒泡加入 / 冒泡退出（把当前群加进/移出名单，管理员）\n"
    "· 自动冒泡 开 / 关（总开关，管理员）\n"
    "· 冒泡（立刻发一条看看，管理员）\n"
    "· 冒泡状态（看名单、作息、下次时间）"
)


def _match(event: MessageEvent):
    t = event.get_plaintext().strip()
    if not t:
        return None
    is_group = isinstance(event, GroupMessageEvent)
    if t in ("看作息", "我的作息", "看作息"):
        return ("show_sched", "")
    if t.startswith(("我的作息", "设置作息", "作息")):
        for pre in ("我的作息", "设置作息", "作息"):
            if t.startswith(pre):
                arg = t[len(pre):].lstrip(" :：,，")
                if arg:
                    return ("set_sched", arg)
        return ("show_sched", "")
    if t == "清空作息":
        return ("clear_sched", "")
    if t in ("冒泡开启", "开启冒泡", "冒泡开"):
        return ("bubble_on", "")
    if t in ("冒泡关闭", "关闭冒泡", "冒泡关"):
        return ("bubble_off", "")
    if t in ("冒泡加入", "加入冒泡") and is_group:
        return ("group_on", "")
    if t in ("冒泡退出", "退出冒泡") and is_group:
        return ("group_off", "")
    m = re.match(r"^(?:自动冒泡|冒泡总开关)\s*(开|开启|打开|on|关|关闭|off|切换)?$", t, re.I)
    if m:
        return ("global", (m.group(1) or "").lower())
    if t in ("冒泡状态", "冒泡情况"):
        return ("status", "")
    if t == "冒泡":
        return ("now", "")
    if t == "冒泡帮助":
        return ("help", "")
    return None


FEATURE = feature(
    "proactive",
    title="主动冒泡",
    order=ORDER_ADMIN,
    help="冒泡状态 / 冒泡开启 / 我的作息 9:00-18:00",
    guard=lambda event: _match(event) is not None,
    settings=[
        Setting("ENABLED", "bool", True, "总开关（也能在 QQ 里改）",
                env="PROACTIVE_ENABLED", runtime_key="proactive_enabled"),
        Setting("USERS", "text", "", "私聊名单（QQ 号，逗号分隔）", env="PROACTIVE_USERS"),
        Setting("GROUPS", "text", "", "群名单（群号，逗号分隔）", env="PROACTIVE_GROUPS"),
        Setting("QUIET", "text", "00:00-08:00", "静默时段", env="PROACTIVE_QUIET"),
        Setting("MIN_MINUTES", "number", 90, "私聊最短间隔（分钟）", env="PROACTIVE_MIN_MINUTES"),
        Setting("MAX_MINUTES", "number", 240, "私聊最长间隔（分钟）", env="PROACTIVE_MAX_MINUTES"),
        Setting("GROUP_MIN_MINUTES", "number", 180, "群最短间隔（分钟）", env="PROACTIVE_GROUP_MIN_MINUTES"),
        Setting("GROUP_MAX_MINUTES", "number", 480, "群最长间隔（分钟）", env="PROACTIVE_GROUP_MAX_MINUTES"),
        Setting("RECEPTION_SIGNAL", "bool", True,
                "群主动冒泡按 5 分钟内明确 @ / 回复动态调整间隔（可关闭）",
                runtime_key="proactive_reception_signal"),
        Setting("ACTIVE_HOURS", "bool", False,
                "按最近 30 天会话活跃时段微调冒泡时间；需至少 24 条/3 天样本，建议先试开",
                runtime_key="proactive_active_hours"),
        Setting("ACTIVE_HOURS_SCOPES", "text", "",
                "活跃时段择时试点会话（逗号分隔，如 group:123,private:456；留空=所有已启用会话）",
                runtime_key="proactive_active_hours_scopes"),
        Setting("PROMISE_FOLLOWUP", "bool", False,
                "私聊冒泡时可跟进明确到期承诺；仅名单内、默认关，每项每天至多一次",
                runtime_key="proactive_promise_followup"),
        Setting("PROMISE_FOLLOWUP_SCOPES", "text", "",
                "承诺主动跟进试点私聊（如 private:123；留空=全部冒泡私聊）",
                runtime_key="proactive_promise_followup_scopes"),
        Setting("SKIP_AFTER_CHAT_MIN", "number", 30, "刚聊完多久内不冒泡（分钟）",
                env="PROACTIVE_SKIP_AFTER_CHAT_MIN"),
        Setting("AUTO_JOIN", "bool", False, "被拉进新群自动加入名单", env="PROACTIVE_AUTO_JOIN"),
        Setting("MEMORY_REVIEW_ENABLED", "bool", True, "每个会话每周最多自然想起一件旧事",
                env="MEMORY_REVIEW_ENABLED"),
        Setting("MEMORY_REVIEW_DAYS", "number", 7, "同一会话复盘间隔（天）",
                env="MEMORY_REVIEW_DAYS"),
        Setting("MEMORY_REVIEW_MIN_AGE_DAYS", "number", 14,
                "只复盘至少沉淀这么多天的旧记忆（建议 7~30）",
                env="MEMORY_REVIEW_MIN_AGE_DAYS"),
    ],
)


def _left_minutes(now: float, ts) -> str:
    if not ts:
        return "还没排期（下一个周期会安排）"
    left = int((ts - now) // 60)
    if left < 0:
        return "马上就到（等下一次检查）"
    return "约 " + str(left) + " 分钟后"


@FEATURE.on_state
def snapshot() -> dict:
    now = time.time()
    users, groups = roster()
    rows = [
        ["总开关", "开" if is_enabled() else "关"],
        ["静默时段", config.PROACTIVE_QUIET + ("（现在静默中）" if _quiet_now() else "")],
        ["私聊间隔", str(int(config.PROACTIVE_MIN_MINUTES)) + "~" + str(int(config.PROACTIVE_MAX_MINUTES)) + " 分钟"],
        ["群间隔", str(int(config.PROACTIVE_GROUP_MIN_MINUTES)) + "~" + str(int(config.PROACTIVE_GROUP_MAX_MINUTES)) + " 分钟"],
        ["记忆复盘", ("开" if bool(getattr(config, "MEMORY_REVIEW_ENABLED", True)) else "关")
         + "／每 " + str(getattr(config, "MEMORY_REVIEW_DAYS", 7)) + " 天"],
    ]
    lists = []
    if users:
        lists.append(["私聊名单", [
            u + "｜" + _left_minutes(now, next_at("user:" + u))
            + ("｜作息 " + schedule.describe(_data["schedules"].get(u) or {}) if _data["schedules"].get(u) else "")
            for u in users
        ]])
    if groups:
        lists.append(["群名单", [g + "｜" + _left_minutes(now, next_at("group:" + g)) for g in groups]])
    return {"rows": rows, "lists": lists}


@FEATURE.on_message
async def handle(ctx) -> None:
    bot, event = ctx.bot, ctx.event
    action, arg = _match(event) or (None, None)
    uid = ctx.user_id
    is_group = ctx.is_group
    gid = ctx.group_id
    is_admin = uid in config.BOT_ADMINS

    if action == "help":
        await ctx.finish(_HELP)

    # ---- 总开关（管理员）----
    if action == "global":
        if not is_admin:
            await ctx.finish("🙅 总开关只有管理员能改。")
        arg = (arg or "").lower()
        if arg in ("开", "开启", "打开", "on"):
            value = True
        elif arg in ("关", "关闭", "off"):
            value = False
        else:
            value = not is_enabled()
        runtime.put("proactive_enabled", value)
        if value:
            tail = await roster_lines(bot, is_group=is_group, gid=gid)
            await ctx.finish(
                "🫧 自动冒泡：已开启\n"
                + "\n".join(tail) + "\n"
                "静默时段 " + config.PROACTIVE_QUIET + " 内不会发。"
            )
        await ctx.finish("🔇 自动冒泡：已关闭（你发消息我还是照常回）。")

    # ---- 作息（私聊，谁都能设自己的）----
    if action == "set_sched":
        sched = schedule.parse(arg)
        if not sched["windows"]:
            await ctx.finish("没认出时间段，换个说法试试，比如：\n我的作息 9:00-18:00 工作日")
        _data["schedules"][uid] = sched
        _save()
        await ctx.finish("✅ 记下了：" + schedule.describe(sched) + "\n这段时间里我不会主动找你，你发消息我还是照常回。")

    if action == "show_sched":
        sched = _data["schedules"].get(uid) or {}
        cur = "现在你在忙" if schedule.is_busy(sched) else "现在你空闲"
        await ctx.finish("🗓 你的作息：" + schedule.describe(sched)
                         + "\n" + schedule.describe_free(sched)
                         + "\n（" + cur + "）")

    if action == "clear_sched":
        _data["schedules"].pop(uid, None)
        _save()
        await ctx.finish("✅ 作息清掉了，之后只按静默时段（" + config.PROACTIVE_QUIET + "）判断。")

    # ---- 私聊白名单 ----
    if action == "bubble_on":
        if uid not in _data["users"]:
            _data["users"].append(uid)
        _data["next"]["user:" + uid] = time.time() + _delay("user", uid)
        _save()
        await ctx.finish("🫧 好，以后我空闲时会随机找你聊两句。嫌烦就发「冒泡关闭」。")

    if action == "bubble_off":
        _data["users"] = [u for u in _data["users"] if u != uid]
        _data["next"].pop("user:" + uid, None)
        _save()
        await ctx.finish("🔇 关了，以后不主动找你了（你发消息我还是照回）。")

    # ---- 群白名单（要管理员）----
    if action in ("group_on", "group_off"):
        if not is_admin:
            await ctx.finish("🙅 这个只有管理员能用。")
        if action == "group_on":
            if gid not in _data["groups"]:
                _data["groups"].append(gid)
            _data["next"]["group:" + gid] = time.time() + _delay("group", gid)
            _save()
            await ctx.finish("🫧 本群加进冒泡名单了，我会隔几小时随口说一句。")
        else:
            _data["groups"] = [g for g in _data["groups"] if g != gid]
            _data["next"].pop("group:" + gid, None)
            _save()
            await ctx.finish("🔇 本群退出冒泡名单了。")

    # ---- 管理员 ----
    if action in ("now", "status") and not is_admin:
        await ctx.finish("🙅 这个只有管理员能用。")

    if action == "now":
        await ctx.send("🫧 现在就冒一条…")
        try:
            kind = "group" if is_group else "user"
            tid = gid if is_group else uid
            await bubble_now(kind, tid)
        except Exception as e:  # noqa: BLE001
            logger.warning("手动冒泡失败: {}", e)
            await ctx.finish("😵 冒泡失败：" + str(e)[:100])
        return

    if action == "status":
        now = time.time()
        lines = [
            "🫧 冒泡状态",
            "· 总开关：" + ("开" if is_enabled() else "关") + "（发「自动冒泡 开/关」可切）",
            "· 静默时段：" + config.PROACTIVE_QUIET + "（现在" + ("在静默中" if _quiet_now() else "可以发") + "）",
            "· 私聊间隔：" + str(int(config.PROACTIVE_MIN_MINUTES)) + "~" + str(int(config.PROACTIVE_MAX_MINUTES)) + " 分钟",
            "· 群间隔：" + str(int(config.PROACTIVE_GROUP_MIN_MINUTES)) + "~" + str(int(config.PROACTIVE_GROUP_MAX_MINUTES)) + " 分钟",
            "",
        ]
        if is_group:
            # 群里只报本群：这个输出是一屋子人都能看到的
            lines += await roster_lines(bot, is_group=True, gid=gid, now=now)
            if gid in _data["groups"]:
                sched = _data["schedules"].get(gid) or {}
                if sched:
                    lines.append("  · 作息：" + schedule.describe(sched))
            lines.append("")
            lines.append("（完整名单只在私聊里显示；控制台「主动冒泡」页也能看）")
            await ctx.finish("\n".join(lines))

        if _data["users"]:
            lines.append("👤 私聊名单（" + str(len(_data["users"])) + "）：")
            for u in _data["users"]:
                nm = await names.friend_name(bot, u)
                sched = _data["schedules"].get(u) or {}
                left = _left_minutes(now, _data["next"].get("user:" + u))
                busy = "｜现在在忙" if schedule.is_busy(sched) else ""
                lines.append("  · " + nm + "（" + u + "）" + busy)
                lines.append("    作息：" + schedule.describe(sched))
                lines.append("    下次：" + left)
        else:
            lines.append("👤 私聊名单：（空）发「冒泡开启」把自己加进来")
        lines.append("")
        if _data["groups"]:
            lines.append("👥 群名单（" + str(len(_data["groups"])) + "）：")
            for g in _data["groups"]:
                nm = await names.group_name(bot, g)
                left = _left_minutes(now, _data["next"].get("group:" + g))
                lines.append("  · " + nm + "（" + g + "）｜下次：" + left)
        else:
            lines.append("👥 群名单：（空）在目标群里发「冒泡加入」就能加")
        await ctx.finish("\n".join(lines))
