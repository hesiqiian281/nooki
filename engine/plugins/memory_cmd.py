"""长期记忆指令。

    记住 我习惯晚上写代码          -> 手动存一条（永久，重启不丢）
    你记得我什么 / 看记忆          -> 列出记得的事
    忘记 写代码                    -> 按关键词删
    清空长期记忆                   -> 全删（当前会话的 + 全局的）
    整理记忆                       -> 把一堆零散事实用 AI 合成「日记」（更长、更连贯）
    记忆状态                       -> 看看攒了多少、够不够整理

另外聊天时模型觉得有值得记的，会自己在回复末尾写 [记住: xxx]，插件也会存下来。
「清空记忆」只清最近对话上下文，不动这里的长期记忆。

两种条目：`fact`（一句话的事实）和 `diary`（整理出来的长条目）。
灵感来自 Generative Agents 的 reflection —— 零散经历定期合成更高层的记忆。
"""
import re
import time

from nonebot.log import logger

from core import config, memory, personas, scheduler, persona_memory_link
from core.feature import ORDER_COMMAND, Setting, feature

_REMEMBER = re.compile(r"^(?:记住|记一下|帮我记住|帮我记一下|帮我记下来|记下来)\s*[:：,，]?\s*(.+)$", re.S)
_CORRECT = re.compile(r"^更正记忆\s*[:：]?\s*(.+?)\s*(?:=>|→)\s*(.+)$", re.S)
_SHOW = re.compile(r"^(?:你记得我什么|看记忆|我的记忆|记忆列表|记得什么|看看记忆)$")
_FORGET = re.compile(r"^(?:忘记|忘掉|删除记忆)\s*[:：,，]?\s*(.+)$", re.S)
_CLEAR = re.compile(r"^(?:清空长期记忆|忘掉所有|清空记忆库|清空长期)$")
_TIDY = re.compile(r"^(?:整理记忆|记忆整理|压缩记忆|归档记忆|总结记忆)$")
_STATUS = re.compile(r"^记忆状态$")

FEATURE = feature(
    "memory",
    title="长期记忆",
    order=ORDER_COMMAND,
    help="记住 xxx / 看记忆 / 整理记忆",
    patterns=[_REMEMBER, _CORRECT, _SHOW, _FORGET, _CLEAR, _TIDY, _STATUS],
    markers={"记住": "remember", "更正": "correct", "重要": "important"},
    prompt_order=10,
    prompt=(
        "【长期记忆】\n"
        "- 如果对方告诉了你值得长期记住的事（怎么称呼他、习惯偏好、作息、正在做的项目、重要日期），\n"
        "  在回复末尾单独写一段 [记住: 简明的一句话]，系统会存下来，下次聊天你还能想起来。\n"
        "  ⚠️ 写的时候用**中性的说法**：说「对方」而不是「哥哥/主人/老师」这类称呼，\n"
        "  也不要用你这个角色的口吻 —— 记忆是存给所有角色共用的，换个角色就串味了\n"
        "  （踩过：群会话里存了句「哥哥会问我今日消费…」，后来群换成鲸鱼娘，"
        "她看到记忆里的「哥哥」就照着叫，用户以为是串人设）。\n"
        "- 只记确定、稳定、以后还用得上的信息；别记闲聊、别记一次性的内容、别记隐私敏感的东西。\n"
        "- 一次最多写一条，没有值得记的就不写。\n"
        "- **对方改口、更正了以前说过的某件事时，不要只写新的**，要写：\n"
        "  [更正: 旧内容里的关键词 => 更新后的完整说法]\n"
        "  例：以前记过「他爱喝美式」，现在他说改喝拿铁了 → [更正: 美式 => 他改喝拿铁了]\n"
        "  系统会把旧那条**就地改掉**，而不是又存一条，避免新旧说法打架。\n"
        "- **写更正时，新说法要把旧那条里其他还有效的信息一起带上** ——\n"
        "  因为是整条替换。比如旧的是「他叫鹤肆迁，在做课表项目，爱喝美式」，\n"
        "  只是饮料变了，就写 [更正: 美式 => 他叫鹤肆迁，在做课表项目，现在改喝拿铁了]，\n"
        "  别写成 [更正: 美式 => 他改喝拿铁了]，那样会把「叫什么、在做什么」丢掉。\n"
        "- 如果这条是**地基级**的信息（对方的名字/称呼、身份、绝对不能忘的事），\n"
        "  写成 [重要: 内容] 而不是 [记住: 内容] —— 标了重要的**每次对话都会带上**，\n"
        "  不会因为这次聊的是别的话题就被挤掉。别滥用，通常只有一两条。\n"
        "- 【记忆分层】[记住:] 写进去的是**这个角色自己的**记忆（只属于你这个人设，\n"
        "  别的角色看不到，可以放心记剧情、称呼变化、彼此的小默契，越聊越丰满）。\n"
        "  [重要:] 写进去的是**共享记忆**，所有角色都能看到 —— 所以只有\n"
        "  「关于对方本人的客观事实」（名字、作息、工作学习、偏好、正在做的事）才用它；\n"
        "  **你自己的人设设定、亲密度、剧情事件不要往共享记忆里写**。"
    ),
    settings=[
        Setting("ENABLED", "bool", True, "开启长期记忆", env="MEMORY_ENABLED"),
        Setting("AUTO", "bool", True,
                "允许模型自动写入、纠正或标记重要记忆（关闭后仍可手动记忆）",
                env="MEMORY_AUTO"),
        Setting("MAX_INJECT", "number", 8, "每次注入几条", env="MEMORY_MAX_INJECT"),
        Setting("INJECT_CHARS", "number", 1500, "注入的字符预算（防撑爆提示词）",
                env="MEMORY_INJECT_CHARS"),
        Setting("MAX_FACTS", "number", 500, "单会话最多存几条", env="MEMORY_MAX_FACTS"),
        Setting("GROUP_PER_USER", "bool", False,
                "群聊记忆按人分开（各记各的；关=全群共用）",
                env="GROUP_MEMORY_PER_USER", runtime_key="group_memory_per_user"),
        Setting("MAX_CHARS", "number", 400, "单条事实最长多少字", env="MEMORY_MAX_CHARS"),
        Setting("DIARY_MAX_CHARS", "number", 2000, "日记条目最长多少字",
                env="MEMORY_DIARY_MAX_CHARS"),
        Setting("CONSOLIDATE_AT", "number", 20, "攒够多少条旧事实提示可以整理",
                env="MEMORY_CONSOLIDATE_AT"),
        Setting("CONSOLIDATE_KEEP", "number", 12, "整理时最近几条不动",
                env="MEMORY_CONSOLIDATE_KEEP"),
        Setting("CONSOLIDATE_BATCH", "number", 60, "每次整理最多消耗几条",
                env="MEMORY_CONSOLIDATE_BATCH"),
        Setting("CONSOLIDATE_TIME", "text", "04:30", "每天自动整理的时刻（留空=不自动）",
                env="MEMORY_CONSOLIDATE_TIME"),
    ],
)


@FEATURE.on_state
def snapshot() -> dict:
    """控制台里给个概览 + 一个直跳「记忆内容」的按钮。"""
    facts = memory.facts()
    by_scope = memory.stats()
    rows = [["共记下", str(len(facts)) + " 条"],
            ["涉及", str(len(by_scope)) + " 个会话"]]
    lists = []
    if by_scope:
        lists.append(["按会话", [
            k + "：" + str(v) + " 条" for k, v in sorted(by_scope.items(), key=lambda x: -x[1])
        ]])
    return {"rows": rows, "lists": lists,
            "link": {"tab": "facts", "label": "查看全部记忆（可编辑）→"}}


def _cur_persona(ctx=None) -> str:
    """**这个会话**生效的人设名（空串 = 共享层）。

    人设可以按会话单独绑（见 core.personas），所以必须带 ctx 来取；
    不传 ctx 时回落成全局默认（老调用点还是对的）。
    """
    if ctx is None:
        return personas.current_name()
    return personas.scope_name(ctx.key)


def _linked(ctx):
    if getattr(ctx, 'is_group', False):
        return None
    pid = (getattr(ctx, 'state', {}) or {}).get('chat_persona_id', '')
    return persona_memory_link.for_qq(getattr(ctx, 'key', ''), pid)


def _pool(ctx):
    identity = _linked(ctx)
    if identity:
        from core import desktop_memory
        return [row for row in desktop_memory.view(identity)['facts']
            if row.get('editable') and row.get('scope') != desktop_memory.SHARED and row.get('active', True)]
    return memory.facts(ctx.mem_keys)


def _mem_scope(ctx) -> str:
    """长期记忆**写**进哪个池子（群里可以按人分，见 GROUP_MEMORY_PER_USER）。"""
    return ctx.mem_key


def _mem_scope_read(ctx):
    """长期记忆**读**的范围：自己的池子（+ 群公共池）。"""
    return ctx.mem_keys


def _model_memory_enabled() -> bool:
    """The AUTO setting gates model-emitted markers, not explicit user commands."""
    return bool(FEATURE.setting("AUTO"))


@FEATURE.on_marker("记住")
async def on_remember(arg: str, ctx) -> None:
    """模型在回复里写了 [记住: xxx]。

    默认写进**当前人设的私有层** —— 人设日常聊出来的东西属于它自己，
    越聊越丰满，也不会跟别的人设串味。要进共享层就写 [重要:]。
    """
    if not _model_memory_enabled():
        return
    identity = _linked(ctx)
    if identity:
        persona_memory_link.write(identity, arg, source='auto', qq_user=str(ctx.user_id),
            source_event=ctx.state.get('qq_memory_source'))
        return
    memory.add(_mem_scope(ctx), arg, source="auto", persona=_cur_persona(ctx))


@FEATURE.on_marker("重要")
async def on_important(arg: str, ctx) -> None:
    """模型写了 [重要: xxx] —— 记进**共享层**并标成「每次都注入」。

    这是「从人设私有记忆提升到共享记忆」的正路：关于真实用户本人的事实
    （名字/作息/偏好/在做的事）该让所有人设都知道，剧情类的留在各自私有层。
    """
    if not _model_memory_enabled():
        return
    text = (arg or "").strip()
    if not text:
        return
    identity = _linked(ctx)
    if identity:
        persona_memory_link.write(identity, text, source='auto', important=True, qq_user=str(ctx.user_id),
            source_event=ctx.state.get('qq_memory_source'))
        return
    scope = _mem_scope(ctx)
    hit = memory.similar(scope, text, persona="")
    if hit is not None:
        memory.set_important(hit["id"], True)
        return
    memory.add(scope, text, source="auto", important=True, persona="")


@FEATURE.on_marker("更正")
async def on_correct(arg: str, ctx) -> None:
    """模型写了 [更正: 旧关键词 => 新说法] —— 把旧那条就地改掉。"""
    if not _model_memory_enabled():
        return
    old, sep, new = arg.partition("=>")
    if not sep:
        old, sep, new = arg.partition("→")
    scope = _mem_scope(ctx)
    who = _cur_persona(ctx)
    identity = _linked(ctx)
    if identity:
        persona_memory_link.write(identity, new.strip() if sep else arg, source='auto',
            keyword=old.strip() if sep else None, qq_user=str(ctx.user_id),
            source_event=ctx.state.get('qq_memory_source'))
        return
    if sep and new.strip():
        memory.correct(scope, old.strip(), new.strip(), source="auto", persona=who)
    else:
        # 没按格式写就退回当新事实
        memory.add(scope, arg, source="auto", persona=who)


from core.memory_review import _parse_groups as _parse_groups, consolidate, promote


def _fmt(f: dict) -> str:
    ts = time.strftime("%m-%d", time.localtime(f.get("updated") or f.get("created") or 0))
    tag = "手动" if f.get("source") == "manual" else "自动"
    return "· " + f["text"] + "（" + tag + "，" + ts + "）"


@FEATURE.on_message
async def handle(ctx) -> None:
    text = ctx.text
    scope = ctx.mem_key            # 写进哪个池子（群里可以按人分）
    read_scope = ctx.mem_keys      # 读的时候看哪些池子（自己的 + 群公共的）
    identity = _linked(ctx)

    # 注意：这里不能用 enabled= 让功能不接管。
    # 老行为是「接管了然后告诉用户记忆关着」，改成不接管会被闲聊兜底答掉。
    if not config.MEMORY_ENABLED:
        await ctx.finish("长期记忆现在关着（.env 里 MEMORY_ENABLED=false）。")

    m = _REMEMBER.search(text)
    if m:
        try:
            fact = (persona_memory_link.write(identity, m.group(1), qq_user=str(ctx.user_id)) if identity
                else memory.add(scope, m.group(1), source="manual"))
        except (ValueError, OSError):
            await ctx.finish('这条还没保存，请到当前角色的长期记忆页核对内容与权限。')
        if fact is None:
            await ctx.finish("这条没记下（空的，或者已经记过了）。")
        if identity:
            await ctx.finish('记住了：' + fact['text'] + '。桌面上的这个角色也记得。')
        await ctx.finish("✅ 记住了：" + fact["text"]
                         + "\n（现在是 " + str(memory.count(scope)) + " 条，发「看记忆」能看全部）")

    m = _CORRECT.search(text)
    if m:
        if not identity:
            await ctx.finish('请先在桌面角色的长期记忆页绑定本人 QQ；旧记忆没有改动。')
        try:
            fact = persona_memory_link.write(identity, m.group(2), keyword=m.group(1).strip(), qq_user=str(ctx.user_id))
        except (ValueError, OSError):
            await ctx.finish('这次还没改好，请到本角色记忆页选择具体条目核对；旧记录保留。')
        await ctx.finish('改好了：' + fact['text'] + '。两边都会用这条。')

    if _SHOW.search(text):
        mine = _pool(ctx)
        if not mine:
            await ctx.finish("我这儿还没记着你什么事。\n想让我记就说「记住 xxx」，我会一直记着。")
        mine.sort(key=lambda f: f.get("updated") or f.get("created") or 0, reverse=True)
        lines = ["🧠 我记着这些（共 " + str(len(mine)) + " 条）："]
        lines += [_fmt(f) for f in mine[:30]]
        if len(mine) > 30:
            lines.append("…还有 " + str(len(mine) - 30) + " 条")
        lines.append("")
        lines.append("删掉某条：发「忘记 关键词」")
        await ctx.finish("\n".join(lines))

    m = _FORGET.search(text)
    if m:
        kw = m.group(1).strip()
        n = persona_memory_link.forget(identity, kw, qq_user=str(ctx.user_id)) if identity else memory.forget(scope, kw)
        if n:
            await ctx.finish("✅ 忘了 " + str(n) + " 条（跟「" + kw + "」有关的）。")
        await ctx.finish("没找到跟「" + kw + "」有关的记忆。")

    if _TIDY.search(text):
        if identity:
            await ctx.finish('两端现在共用本角色记忆。整理暂时请在记忆页逐条核对，不会自动提升到其他角色。')
        who = _cur_persona(ctx)
        lines = []
        # 1) 先按人设把零散事实整理成日记（留在该人设自己那层）
        items = memory.pending_consolidation(scope, int(config.MEMORY_CONSOLIDATE_KEEP), 2,
                                             persona=who)
        if items:
            await ctx.send("📚 正在把这 " + str(len(items)) + " 条旧记忆整理成日记，稍等…")
            try:
                r = await consolidate(scope, persona=who)
                if r["added"]:
                    lines.append("· " + str(r["removed"]) + " 条零散记忆 → "
                                 + str(r["added"]) + " 篇日记")
            except Exception as e:  # noqa: BLE001
                logger.warning("记忆整理失败: {}", e)
                lines.append("· 整理失败：" + str(e)[:60])

        # 2) 再用**中立提示词**把「关于真实用户的事实」提升到共享层。
        #    这一步不带人设 —— 否则整理器会跟着演戏，把剧情也当事实塞进共享层。
        if who:
            try:
                p = await promote(scope, who)
                if p["promoted"]:
                    lines.append("· 提升 " + str(p["promoted"])
                                 + " 条事实到共享层（所有人设可见）")
            except Exception as e:  # noqa: BLE001
                logger.warning("记忆提升失败: {}", e)
                lines.append("· 提升失败：" + str(e)[:60])

        if not lines:
            await ctx.finish("现在没什么要整理的（旧事实还不够多，或者已经整过了）。")
        tail = ("\n\n当前人设：「" + who + "」，上面的日记记在它自己名下。") if who else ""
        await ctx.finish("✅ 整理好了：\n" + "\n".join(lines) + tail)

    if _STATUS.search(text):
        if identity:
            await ctx.finish('本角色与本人桌面共用一套记忆，共 ' + str(len(_pool(ctx))) + ' 条；其他角色和群聊保持独立。')
        who = _cur_persona(ctx)
        mine = memory.facts(read_scope, who)     # 按当前人设过滤后的可见记忆
        shared = len(memory.facts(read_scope, ""))
        gcount = 0 if "global" in read_scope else memory.count("global")
        n_fact = len([f for f in mine if f.get("kind", "fact") == "fact"])
        n_diary = len(mine) - n_fact
        pend = len(memory.pending_consolidation(scope,
                                                int(config.MEMORY_CONSOLIDATE_KEEP), 2,
                                                persona=who))
        # 「全群共用 / 按人各记各的」只对群聊有意义（私聊本来就只有一个人）
        if not ctx.is_group:
            pool = ""
        elif scope != ctx.key:
            pool = "（本群按人各记各的）"
        else:
            pool = "（全群共用）"
        await ctx.finish(
            "🧠 记忆状态\n"
            "· 当前人设：" + (who or "（没启用，全走共享层）") + "\n"
            "· 记忆池：" + ctx.key + pool + "\n"
            "· 共享层：" + str(shared) + " 条（本会话里所有人设都看得到）\n"
            "· 本层可见：" + str(len(mine)) + " 条\n"
            "· 全局记忆：" + (str(gcount) + " 条（所有会话都看得到）" if gcount else "没有") + "\n"
            "· 事实：" + str(n_fact) + " 条\n"
            "· 日记：" + str(n_diary) + " 篇\n"
            "· 可整理：" + (str(pend) + " 条" if pend else "暂时没有") + "\n"
            "· 单条上限：事实 " + str(memory.max_chars("fact")) + " 字 / 日记 "
            + str(memory.max_chars("diary")) + " 字\n"
            "· 每次注入：" + str(config.MEMORY_MAX_INJECT) + " 条\n"
            "发「整理记忆」可以现在整理（会把事实提升到共享层）。")

    if _CLEAR.search(text):
        n = persona_memory_link.forget(identity, qq_user=str(ctx.user_id)) if identity else memory.clear(scope) + memory.clear("global")
        await ctx.finish("🧹 长期记忆清空了（" + str(n) + " 条）。以后重新认识～")


# --------------------------- 每天自动整理 ---------------------------
async def auto_tidy() -> None:
    """每天挑个没人聊天的时间，把攒下的零散事实整理成日记。

    每个作用域单独整理；失败不影响别的。
    """
    if not config.MEMORY_ENABLED:
        return
    scopes = sorted(memory.stats().keys())
    for sc in scopes:
        if sc == "global":
            continue                      # global 是机器人自己的设定，别乱动
        if sc.startswith('desktop:'):
            continue  # Desktop/unified facts require the reviewed workflow.
        # 每个作用域里出现的所有人设层，各整理各的；再统一提升一次事实
        layers = sorted({(f.get("persona") or "") for f in memory.facts(sc)})
        for layer in layers:
            if persona_memory_link.for_qq(sc, layer):
                continue  # Never promote the unified persona pool to all roles.
            try:
                items = memory.pending_consolidation(
                    sc, int(config.MEMORY_CONSOLIDATE_KEEP),
                    int(config.MEMORY_CONSOLIDATE_AT), persona=layer)
                if items:
                    r = await consolidate(sc, persona=layer)
                    if r["added"]:
                        logger.info("自动整理 {}[{}]：{} 条 -> {} 篇",
                                    sc, layer or "共享", r["removed"], r["added"])
                if layer:                 # 有人的私有层 -> 顺手提升事实
                    p = await promote(sc, layer)
                    if p["promoted"]:
                        logger.info("自动提升 {}[{}]：+{} 条共享事实",
                                    sc, layer, p["promoted"])
            except Exception as e:  # noqa: BLE001
                logger.warning("自动整理 {}[{}] 失败: {}", sc, layer, e)


def _tidy_time() -> str:
    """自动整理的时刻，每轮现读（控制台改了不用重启）。"""
    return (getattr(config, "MEMORY_CONSOLIDATE_TIME", "") or "").strip() or "00:00"


def _tidy_enabled() -> bool:
    return bool((getattr(config, "MEMORY_CONSOLIDATE_TIME", "") or "").strip())


async def _auto_tidy_if_enabled() -> None:
    if _tidy_enabled():
        await auto_tidy()


scheduler.daily(_tidy_time, _auto_tidy_if_enabled, name="记忆自动整理")


async def _auto_decay() -> None:
    """不依赖「自动整理」开关的每日记忆强度维护。"""
    try:
        n = memory.decay()
        if n:
            logger.info("长期记忆强度维护：更新/隐藏 {} 条", n)
    except Exception as e:  # noqa: BLE001
        logger.warning("长期记忆强度维护失败: {}", e)


scheduler.daily(lambda: "04:10", _auto_decay, name="记忆强度维护")
