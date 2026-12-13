"""关系养成：好感 / 信任 / 心情 / 激动，按（会话 × 人设 × 对方）各记一份。

    好感度              看现在什么状态（四个轴 + 档位 + 最近变化）
    好感度说明          这套数值怎么涨怎么掉
    好感排行            群里她对每个人的态度（按好感排序）
    模式                看当前是陪伴、干活还是工作+陪伴
    模式 干活 / 陪伴 / 工作+陪伴 / 关闭      给**这个组合**（本会话 + 当前人设）设
    人设模式 鲸鱼娘 干活         给某个**人设**统一设（它出现在哪儿都算）
    设置好感/信任/心情 70        手动改一格（-100~+100；只认这几个词，别写成「设置亲密度」）
    设置激动 80                 唤醒轴单独一条指令（0~100，25 左右算平静）
                                —— 四个轴（含激动）控制台的「关系养成」页都能改

⚠️ **别把"骂别人"当成"骂你"**（踩过）：对方吐槽游戏/天气/同事/自己，哪怕话很难听、
甚至没有主语（"真垃圾"、"服了"），那也**不是针对你**，不要写负向变化。
只有**明确在说你**（骂你、让你滚、说你笨/烦/别说话了）才调低。
拿不准就**什么都不写** —— 少记一次不亏，冤枉一次很伤。
数值由模型在回复末尾写 `<好感变化:+1><信任变化:+1><心情变化:-1><激动变化:+1>` 推动
（心情=效价好受/难受，激动=唤醒平静/兴奋；两轴分开写才分得清生气和低落）
（方括号也认）。范围 **-100 ~ +100**：好感为负她会冷淡、嫌弃、甚至罢工，
高好感会主动、黏人、说心里话 —— 具体语气由**人设**决定，档位只决定"态度"。

「干活模式」= 工具人：不注入关系、不记数值、不撒娇，专心办事。
「工作+陪伴」= 工作能力和陪伴互动同时开启，图片/表情包照常识别。
适合那种专门整理资料、查东西的人设。
"""
import asyncio
import re

from core import config, personas, relation, runtime, scheduler
from core.feature import ORDER_COMMAND, Setting, feature

_SHOW = re.compile(r"^(?:好感度|关系状态|亲密度|我们什么关系|关系怎么样)$")
_HELP = re.compile(r"^(?:好感度说明|关系说明|好感怎么算)$")
_RANK = re.compile(r"^(?:好感排行|关系排行|她对大家|好感榜)$")
_MODE_SHOW = re.compile(r"^(?:模式|关系模式)$")
_MODE_WORDS = r"陪伴|干活|关闭|工具人|工作\+陪伴|工作陪伴|混合(?:模式)?|工作|开|关"
_MODE_SET = re.compile(r"^模式\s*[:：,]?\s*(" + _MODE_WORDS + r")\s*$")
_MODE_PERSONA = re.compile(
    r"^人设模式\s*[:：,]?\s*(\S{1,20})\s*(" + _MODE_WORDS + r")\s*$")
_SET = re.compile(r"^(?:设置好感|设置信任|设置心情|设置激动)\s*[:：,]?\s*(-?\d{1,3})$")

_MODE_ALIAS = {"陪伴": "companion", "干活": "work", "工具人": "work", "工作": "work",
               "工作+陪伴": "hybrid", "工作陪伴": "hybrid", "混合": "hybrid",
               "混合模式": "hybrid", "关闭": "off", "开": "companion", "关": "off"}


def _who(ctx) -> tuple:
    """当前这套数值是记在谁头上的：(会话, 人设, 对方QQ)。"""
    return ctx.key, personas.scope_name(ctx.key), ctx.user_id


_OFF_CMD = None


def _off_pattern_list() -> list:
    """给 feature(patterns=...) 用的列表版（那边只吃 list，不吃 dict）。"""
    return list(_off_patterns().values())




def _off_patterns():
    global _OFF_CMD
    if _OFF_CMD is None:
        import re

        _OFF_CMD = {
            "off": re.compile(r"^(?:关掉养成|关养成|养成拉黑|不给养成)\s*[:：,]?\s*(\d{5,12})$"),
            "on": re.compile(r"^(?:开启养成|开养成|恢复养成|解除拉黑)\s*[:：,]?\s*(\d{5,12})$"),
            "list": re.compile(r"^(?:养成黑名单|拉黑名单|谁被关了养成)$"),
        }
    return _OFF_CMD


FEATURE = feature(
    "relation",
    title="关系养成",
    order=ORDER_COMMAND,
    help="好感度 / 好感排行 / 模式 工作+陪伴",
    patterns=([_SHOW, _HELP, _RANK, _MODE_SHOW, _MODE_SET, _MODE_PERSONA, _SET]
              + _off_pattern_list()),
    settings=[
        Setting("INIT_AFFECTION", "number", 0, "新关系的初始好感（-100~100）",
                runtime_key="relation_init_a"),
        Setting("INIT_TRUST", "number", 0, "新关系的初始信任（-100~100）",
                runtime_key="relation_init_t"),
        Setting("INIT_MOOD", "number", 0, "初始心情（-100 糟糕 ~ +100 高涨）",
                runtime_key="relation_init_m"),
        # 唤醒轴是 0~100（不是 -100~100）。默认值直接取 AROUSAL_BASE，
        # 别手写 25 —— 两边写死同一个数，改一处漏一处。
        Setting("INIT_AROUSAL", "number", relation.AROUSAL_BASE,
                "初始激动（0 死水 ~ 100 上头；" + str(relation.AROUSAL_BASE) + " 左右算平静）",
                runtime_key="relation_init_ar"),
        Setting("MAX_DELTA", "number", 3, "模型单次最多能改几点（防手滑刷满）",
                runtime_key="relation_max_delta"),
        Setting("DAILY_GAIN", "number", 6, "每天好感最多涨几点（0=不自动涨，防刷）",
                runtime_key="relation_daily_gain"),
        Setting("DAILY_TRUST_GAIN", "number", 6, "每天信任最多涨几点（0=不自动涨）",
                runtime_key="relation_daily_trust_gain"),
        Setting("SIGNAL_GATE", "bool", False,
                "群聊正向涨好感/信任需明确@、引用她或叫她（默认关，先观察再开启）",
                runtime_key="relation_signal_gate"),
        Setting("REPLY_SIGNAL_ENABLED", "bool", False,
                "群聊明确@且成功回复后可加1好感（默认关；仅陪伴/混合模式）",
                runtime_key="relation_reply_signal_enabled"),
        Setting("REPLY_SIGNAL_GROUPS", "text", "",
                "直接@回复奖励试点群号（逗号分隔；留空=不生效；填 *=所有群）",
                runtime_key="relation_reply_signal_groups"),
        Setting("REPLY_SIGNAL_DAILY", "number", 2,
                "直接@回复奖励每天最多几次（建议2；仍受总好感日上限约束）",
                runtime_key="relation_reply_signal_daily"),
        Setting("REPLY_SIGNAL_GAP_MIN", "number", 60,
                "同一群友两次奖励至少间隔几分钟（建议60）",
                runtime_key="relation_reply_signal_gap_min"),
        Setting("NOTICE", "bool", True, "跨档位时给用户一句「关系告急」提示",
                runtime_key="relation_notice"),
        Setting("FOOTER", "text", "off",
                "每条回复末尾那行：always 每次都显示 / changed 只在有变化时 / off 关",
                runtime_key="relation_footer"),
        Setting("FOOTER_DETAIL", "bool", False, "末尾那行要不要带上信任和心情",
                runtime_key="relation_footer_detail"),
        Setting("FOOTER_GROUP", "bool", False, "群里也显示末尾那行（关掉=只在私聊显示）",
                runtime_key="relation_footer_group"),
        Setting("INJECT", "bool", True, "把关系数值注入提示词（关掉=只记录不影响说话）",
                runtime_key="relation_inject"),
        Setting("NEGATIVE", "bool", True, "允许负好感的表现（冷淡/嫌弃/罢工）",
                runtime_key="relation_negative"),
        Setting("DEFAULT_MODE", "text", "companion",
                "默认模式：companion 陪伴 / work 干活 / hybrid 工作+陪伴 / off 关闭",
                runtime_key="relation_default_mode"),
        Setting("PROACTIVE", "bool", True, "高好感更主动、低好感更少打扰",
                runtime_key="relation_proactive"),
        Setting("DECAY", "bool", True, "心情每天回落到平静；14 天没聊好感缓慢回落",
                runtime_key="relation_decay"),
    ],
    guard=lambda event: True,
    markers={"好感变化": "affection", "信任变化": "trust", "心情变化": "mood",
             "激动变化": "arousal"},
    prompt_order=24,
    prompt=(
        "【关系数值】\n"
        "- 你和**每个会话里的每个人**关系是分开记的（群里 A 和 B 在你眼里不一样），\n"
        "  系统提示词里给你的数值只代表「正在跟你说话的这个人」。\n"
        "- 这轮如果关系有变化，就在回复末尾写标记：\n"
        "  <好感变化:+1>　<信任变化:+1>　<心情变化:-1>\n"
        "  幅度一般 ±1，特别暖/特别糟的事才 ±2；**没有变化就别写**。\n"
        "- 数值范围 -100 ~ +100。负好感时该冷淡就冷淡、该嫌弃就嫌弃、\n"
        "  不情愿可以罢工（但**不许**辱骂、歧视、攻击对方的隐私或痛处）。\n"
        "- 别凭空刷数值，也别把数值念出来（对方能在「好感度」指令和控制台看到）。\n"
        "- **别把「骂别人」当成「骂你」**：他吐槽游戏/天气/同事/自己，哪怕话说得很难听、\n"
        "  甚至没有主语（「真垃圾」「服了」），那都不是针对你 —— **不要写负向变化**。\n"
        "  只有明确在说你（骂你、让你滚、嫌你烦/笨）才调低。拿不准就什么都别写：\n"
        "  少记一次不亏，冤枉一次很伤。"
    ),
)


async def _status_text(ctx) -> str:
    conv, persona, user = _who(ctx)
    rec = relation.records(conv, persona)
    mine = [r for r in rec if (r.get("user") or "") == (user or "")]
    if not mine:
        return ("💗 我们还没聊过几句，关系还是空白的一片～\n"
                "（多聊几次，「关系养成」页就会开始有数了）")
    v = relation.get(conv, persona, user)
    lv = relation.level(conv, persona, user)
    lines = ["💗 她对你的态度：" + lv,
             "· 好感：" + str(v["affection"]) + "/100",
             "· 信任：" + str(v["trust"]) + "/100",
             "· 心情：" + relation.mood_word2(v["mood"], v.get("arousal", 25))
             + "（效价 " + str(v["mood"]) + "/100，唤醒 "
             + str(v.get("arousal", 25)) + "/100" + "）",
             "· 人设：" + (persona or "（没启用，记在共享层）"),
             "· 模式：" + relation.MODE_LABELS.get(relation.mode_of(conv, persona), "?")]
    hist = relation.history(conv, persona, user, 5)
    if hist:
        lines.append("")
        lines.append("最近的变化：")
        for h in hist:
            bits = []
            if h.get("a"):
                bits.append("好感 " + ("+" if h["a"] > 0 else "") + str(h["a"]))
            if h.get("t"):
                bits.append("信任 " + ("+" if h["t"] > 0 else "") + str(h["t"]))
            if h.get("m"):
                bits.append("心情 " + ("+" if h["m"] > 0 else "") + str(h["m"]))
            if bits:
                lines.append("· " + "，".join(bits))
    return "\n".join(lines)


def _delta(arg: str) -> int:
    """把标记参数变成整数（认 +1 / 1 / -2）。"""
    m = re.search(r"([+-]?\d+)", arg or "")
    if not m:
        return 0
    try:
        v = int(m.group(1))
    except ValueError:
        return 0
    return max(-3, min(3, v))          # 硬上限，真正的上限还有 MAX_DELTA


def _push(ctx, **kw) -> None:
    """把模型提议的变化落到「这个会话 × 这个人设 × 这个人」那条记录上。

    干活/关闭模式直接不记；正向增益还有每日封顶（防刷），
    跨档位时把一句提示塞进 ctx.state，等正文发出去之后再告诉用户。
    """
    conv, persona, user = _who(ctx)
    if relation.mode_of(conv, persona) not in ("companion", "hybrid"):
        return
    if ctx.is_group and bool(runtime.get_setting("relation_signal_gate", False)):
        from core import rule
        if not (rule.is_to_me(ctx.event) or rule.is_self_relevant(ctx.event)):
            kw["affection"] = min(0, int(kw.get("affection") or 0))
            kw["trust"] = min(0, int(kw.get("trust") or 0))
            if not any(kw.values()):
                return
    relation.apply_model_delta(conv, persona, user, **kw)
    txt = relation.take_notice(conv, persona, user)
    if txt:
        ctx.state.setdefault("relation_notices", []).append(txt)


def _off_claims(event) -> bool:
    t = (event.get_plaintext() or "").strip()
    if len(t) > 40:
        return False
    return any(p.match(t) for p in _off_patterns().values())


async def handle_off(ctx) -> None:
    """养成黑名单：关掉某些人的养成（"群里有些死人"）。

    只有管理员能用 —— 这是全局设置，不该被群里任何人改。
    """
    if str(ctx.user_id) not in {str(a) for a in config.BOT_ADMINS}:
        await ctx.finish("🔒 这个只有管理员能改。")
    pats = _off_patterns()
    t = (ctx.text or "").strip()
    m = pats["off"].match(t)
    if m:
        uid = m.group(1)
        relation.set_off(ctx.key, uid, True)
        name = ""
        try:
            from core import known

            name = (known.member(ctx.key, uid) or {}).get("name") or ""
        except Exception:  # noqa: BLE001
            pass
        await ctx.finish("🚫 关掉了" + (name or uid) + "的养成。\n"
                         "· 她不会再给他记好感，这个人也从关系列表里隐藏了\n"
                         "· 想开回来：发「开启养成 " + uid + "」")
    m = pats["on"].match(t)
    if m:
        uid = m.group(1)
        relation.set_off(ctx.key, uid, False)
        await ctx.finish("✅ " + uid + " 的养成开回来了。")
    if pats["list"].match(t):
        rows = relation.off_list(ctx.key)
        if not rows:
            await ctx.finish("📋 这个会话没有被关掉养成的人。\n"
                             "（群里有人从不互动/是广告号，可以发「关掉养成 QQ号」）")
        await ctx.finish("🚫 这个会话里被关掉养成的：\n"
                         + "\n".join("· " + r["user"] for r in rows[:20]))


@FEATURE.on_marker("好感变化")
async def on_affection(arg: str, ctx) -> None:
    v = _delta(arg)
    if v:
        _push(ctx, affection=v)


@FEATURE.on_marker("信任变化")
async def on_trust(arg: str, ctx) -> None:
    v = _delta(arg)
    if v:
        _push(ctx, trust=v)


@FEATURE.on_marker("心情变化")
async def on_mood(arg: str, ctx) -> None:
    v = _delta(arg)
    if v:
        _push(ctx, mood=v)


@FEATURE.on_marker("激动变化")
async def on_arousal(arg: str, ctx) -> None:
    """唤醒轴：生气/兴奋往上加，平静下来往下减。"""
    v = _delta(arg)
    if v:
        _push(ctx, arousal=v)


@FEATURE.on_state
def snapshot() -> dict:
    st = relation.stats()
    companion = sum(1 for v in st.values() if v["mode"] == "companion")
    hybrid = sum(1 for v in st.values() if v["mode"] == "hybrid")
    rows = [["记录中", str(len(st)) + " 组（会话 × 人设 × 人）"],
            ["陪伴模式", str(companion) + " 组"],
            ["工作+陪伴", str(hybrid) + " 组"],
            ["单独设过模式", str(len(relation.modes())) + " 项"]]
    lists = []
    if st:
        lists.append(["最好/最差", [
            v["conv"] + ("／" + v["persona"] if v["persona"] else "") + "／" + (v["user"] or "-")
            + "：" + str(v["affection"]) + "（" + v["level"] + "）"
            for v in sorted(st.values(), key=lambda x: -x["affection"])[:8]
        ]])
    return {"rows": rows, "lists": lists}


@FEATURE.on_message
async def handle(ctx) -> None:
    # ⚠️ 一个 feature 只能有一个 on_message（`self.handler = fn` 会互相覆盖），
    # 所以黑名单这几条指令**必须并进这里**，不能再写第二个装饰器（踩过：
    # 第二个装饰器不仅自己没生效，还把主处理器覆盖了，好感变化立刻全丢）。
    if _off_claims(ctx.event):
        return await handle_off(ctx)

    text = ctx.text
    conv, persona, user = _who(ctx)

    if _HELP.search(text):
        await ctx.finish(
            "💗 关系数值怎么算：\n"
            "· 范围 **-100 ~ +100**，每个「会话 × 人设 × 人」单独一套\n"
            "  （同一个群里她对每个人不一样；换个人设又是另一套）\n"
            "· 好感：聊天、被夸、一起玩会慢慢涨；冷淡、吵架、被无视会掉\n"
            "· 信任：说到做到、认真回答会涨；敷衍、撒谎、骗她掉得更快\n"
            "· 心情：短期状态，每天会往「平静」回落\n"
            "· 激动：0~100 的**唤醒**轴（0 死水、25 平静、越高越上头）。它和心情\n"
            "  合起来才分得清「生气」和「低落」—— 两轴都难受，激动高才是生气\n"
            "· 掉到 -30 以下她会明显冷淡甚至罢工；+65 以上会主动、黏人、说心里话\n"
            "  （具体怎么表现由人设决定：傲娇的会嘴硬，腹黑的会阴阳你）\n"
            "· 模型每轮一般只能 ±1~2，不会一步刷满\n"
            "· 「模式 干活」= 工具人模式，不记感情专心办事；「模式 工作+陪伴」= 两边都保留\n"
            "· 想直接调：发「设置好感 70」「设置信任 70」「设置心情 -20」「设置激动 80」\n"
            "  （好感/信任/心情 -100~+100，激动 0~100）")

    m = _SET.search(text)
    if m:
        n = int(m.group(1))
        if text.startswith("设置激动"):
            # ⚠️ 唤醒轴是 0~100，**不是** -100~100 —— 别跟另外三轴共用范围校验，
            # 否则「设置激动 -50」会被当成合法值、再被 _clamp_ar 悄悄夹成 0。
            if not (0 <= n <= 100):
                await ctx.finish("激动要在 0 ~ 100 之间（" + str(relation.AROUSAL_BASE)
                                 + " 左右算平静，越高越上头）。")
            relation.set_values(conv, persona, user, arousal=n)
        else:
            if not (-100 <= n <= 100):
                await ctx.finish("数值要在 -100 ~ +100 之间。")
            if text.startswith("设置好感"):
                relation.set_values(conv, persona, user, affection=n)
            elif text.startswith("设置信任"):
                relation.set_values(conv, persona, user, trust=n)
            else:
                relation.set_values(conv, persona, user, mood=n)
        v = relation.get(conv, persona, user)
        await ctx.finish("✅ 改好了：好感 " + str(v["affection"]) + " / 信任 "
                         + str(v["trust"]) + " / 心情 " + str(v["mood"]) + " / 激动 "
                         + str(v.get("arousal", relation.AROUSAL_BASE))
                         + "（" + relation.level(conv, persona, user) + "）")

    if _MODE_SHOW.search(text):
        cur = relation.mode_of(conv, persona)
        overrides = relation.modes()
        lines = ["⚙️ 现在的模式：" + relation.MODE_LABELS.get(cur, cur),
                 "· 人设：" + (persona or "（没启用）"),
                 "· 本组合单独设过：" + ("是" if relation.key_of(conv, persona, "")
                                        in overrides else "否（跟随默认）"),
                 "· 默认模式：" + relation.MODE_LABELS.get(relation.default_mode(), "?")]
        lines.append("")
        lines.append("改：发「模式 干活」「模式 陪伴」「模式 工作+陪伴」「模式 关闭」")
        lines.append("按人设统一改：发「人设模式 鲸鱼娘 干活」")
        await ctx.finish("\n".join(lines))

    m = _MODE_PERSONA.search(text)
    if m:
        it = personas.get(m.group(1))
        if it is None:
            names = "、".join(i["name"] for i in personas.items()) or "（还没有人设）"
            await ctx.finish("没有叫「" + m.group(1) + "」的人设。\n现有：" + names)
        want = _MODE_ALIAS.get(m.group(2), "companion")
        relation.set_mode("*", it["name"], want)
        await ctx.finish("✅ 人设「" + it["name"] + "」的模式 → "
                         + relation.MODE_LABELS[want] + "。\n"
                         "它出现在哪个群/私聊都按这个来（想给某个会话单独改，在那里发「模式 …」）。")

    m = _MODE_SET.search(text)
    if m:
        want = _MODE_ALIAS.get(m.group(1), "companion")
        relation.set_mode(conv, persona, want)
        tail = {
            "companion": "以后按关系数值决定语气（会撒娇、也会闹脾气）。",
            "work": "以后是工具人模式：专心办事，不记感情、不撒娇。",
            "hybrid": "以后既能处理项目、工具、图片，也会保留自然的陪伴语气。",
            "off": "以后这个组合完全不记关系了。",
        }[want]
        await ctx.finish("✅ 模式 → " + relation.MODE_LABELS[want] + "。\n" + tail
                         + "\n（只影响「" + (persona or "当前人设") + " × 本会话」这个组合）")

    if _RANK.search(text):
        rec = relation.records(conv, persona)
        if not rec:
            await ctx.finish("还没有记录 —— 聊几句就有了。")
        rec.sort(key=lambda r: -(r.get("affection") or 0))

        async def _label(uid: str) -> str:
            """把 QQ 号换成昵称（群里看得懂一点）；拿不到就退回号码。"""
            if not uid:
                return "?"
            try:
                from core import names

                return await names.friend_name(ctx.bot, uid) or uid
            except Exception:  # noqa: BLE001
                return uid

        top = rec[:15]
        labels = await asyncio.gather(*(_label(str(r.get("user") or "")) for r in top))
        lines = ["💗 她对大家的态度（人设：" + (persona or "无") + "）："]
        for r, lab in zip(top, labels):
            v = relation.clamp(r.get("affection"))
            lines.append("· " + str(lab) + "　好感 " + str(v)
                         + "（" + relation.level_of((v + relation.clamp(r.get("trust"))) // 2) + "）")
        await ctx.finish("\n".join(lines))

    if _SHOW.search(text):
        await ctx.finish(await _status_text(ctx))


# 每天凌晨把心情往「平静」拉、久不联系的好感缓慢回落
async def _daily_decay() -> None:
    relation.decay()


scheduler.daily("05:10", _daily_decay, name="关系衰减")
