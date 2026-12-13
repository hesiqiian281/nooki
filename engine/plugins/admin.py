"""管理员指令插件。

只有 .env 里 BOT_ADMINS 列出的 QQ 号能用，私聊直接发就行（群里需要 @ 机器人）。

    改昵称 小深            改机器人 QQ 昵称
    改签名 随时找我玩       改个性签名
    换头像                 配一张图发送，直接换头像
    重载图库               重新扫描 stickers/ 和 DSH 图库
    群聊免@ / 群聊要@      切换「群里是否必须 @ 才回复」（立刻生效，重启不丢）
    状态                   查看运行状态 + 全部可用指令

非管理员发这些指令会被明确拒绝，而不是静默忽略。

注意：人设指令（改人设/看人设…）**不在这里**了，已经搬到 plugins/persona_cmd.py
（人设库，可以建很多个随时切换）。别在这里再加回来 —— admin 的 order 更靠前，
会把新的那套抢走。
"""
import asyncio
import re

from nonebot.log import logger

from core import config, dsh, dshlog, images, memes, napcat, runtime, teleagent
from core.feature import ORDER_ADMIN, Setting, feature

_NICK_RE = re.compile(r"^(?:改|设置|修改)\s*昵称\s*[:：]?\s*(.+)$", re.S)
_SIGN_RE = re.compile(r"^(?:改|设置|修改)\s*签名\s*[:：]?\s*(.+)$", re.S)
_AVATAR_RE = re.compile(r"^(?:换|改|设置)?头像$")
_RELOAD_RE = re.compile(r"^重载图库$")
_STATUS_RE = re.compile(r"^状态$|^运行状态$")
_HELP_RE = re.compile(r"^管理帮助$|^管理$")

# 「群里要不要 @」的开关：允许各种顺手写法
_AT_ON = {"群聊要@", "群聊需要@", "要@", "需要@", "群聊@开", "开启群聊@", "群聊要at", "要at", "开启群聊at"}
_AT_OFF = {"群聊免@", "群聊不需要@", "免@", "群聊@关", "关闭群聊@", "群聊免at", "免at", "群聊不要@", "关闭群聊at"}
_AT_TOGGLE = {"切换群聊@", "群聊@切换", "切换群聊at"}
_AT_RESET = {"重置群聊@", "恢复群聊@", "群聊@恢复默认", "群聊@默认"}


def _norm_cmd(text: str) -> str:
    """统一全角符号和空格，方便匹配。"""
    t = (text or "").strip()
    for a, b in (("＠", "@"), ("：", ":"), ("，", ","), ("　", "")):
        t = t.replace(a, b)
    return t.replace(" ", "").lower() if "@" in t or "at" in t.lower() else t.replace(" ", "")


HELP = (
    "🛠 管理员指令（仅限 BOT_ADMINS 里的 QQ）：\n"
    "· 改昵称 小深\n"
    "· 改签名 随时找我玩\n"
    "· 换头像（配一张图一起发）\n"
    "· 重载图库\n"
    "· 群聊免@ / 群聊要@（切换群里是否必须 @，重启不丢）\n"
    "· 重置群聊@（恢复 .env 默认）\n"
    "· 状态"
)


def _looks_like_admin_cmd(event) -> bool:
    text = event.get_plaintext().strip()
    n = _norm_cmd(text)
    return bool(
        _NICK_RE.match(text) or _SIGN_RE.match(text) or _AVATAR_RE.match(text)
        or _RELOAD_RE.match(text)
        or _STATUS_RE.match(text) or _HELP_RE.match(text)
        or n in _AT_ON or n in _AT_OFF or n in _AT_TOGGLE or n in _AT_RESET
    )


# 「群聊开关」的两种说法都收：允许/放行 ≈ 开启群，隔离/拉黑 ≈ 关闭群
_ACCESS_RE = re.compile(r"^(?:允许|放行|解禁|开启群|开群|打开群|群聊开)\s*[:：,]?\s*(\d{5,12})$")
_ISOLATE_RE = re.compile(r"^(?:隔离|禁止|拉黑|关闭群|关群|群聊关)\s*[:：,]?\s*(\d{5,12})$")
_ACCESS_LIST = re.compile(r"^(?:白名单|访问名单|谁能用我|隔离名单|群列表|群开关|哪些群开着)$")


def _looks_like_access(event) -> bool:
    t = (event.get_plaintext() or "").strip()
    return bool(len(t) <= 30 and (_ACCESS_RE.match(t) or _ISOLATE_RE.match(t)
                                  or _ACCESS_LIST.match(t)))


FEATURE = feature(
    "admin",
    title="管理员",
    order=ORDER_ADMIN,
    help="状态 / 改昵称 / 改人设 / 群聊免@ / 允许 123456 / 隔离 123456（仅管理员）",
    guard=lambda event: _looks_like_admin_cmd(event) or _looks_like_access(event),
    settings=[
        Setting("ACCESS_ENFORCE", "bool", True,
                "访问隔离总开关。默认只隔离**私聊**（群聊照旧谁都能聊）；想群里也隔离就把下面的群规则改成 person",
                runtime_key="access_enforce"),
        Setting("ACCESS_MODE", "text", "whitelist",
                "隔离模式：admin_only 只有管理员 / whitelist 白名单（默认）/ public 谁都能用",
                runtime_key="access_mode"),
        Setting("ACCESS_GROUP_POLICY", "text", "group",
                "群里的规则：group 群放行了就群里谁都能用（默认，群聊不隔离）"
                " / person 群里也只认名单里的人（更省）",
                runtime_key="access_group_policy"),
        Setting("ACCESS_STRANGER_REPLY", "bool", False,
                "被隔离的人私聊时回一句写死的话（不花钱；默认关=完全不理，群里永远不说话）",
                runtime_key="access_stranger_reply"),
    ],
)


@FEATURE.on_state
def snapshot() -> dict:
    """控制台里这页显示什么。

    用户提过「管理员加一个具体是谁吧」—— 原来这页只有一句「用法」，
    看不出哪几个号是管理员（得去翻 .env 的 BOT_ADMINS）。
    控制台是本地私密的，这里就把号码直接列出来。
    """
    admins = sorted(str(x) for x in config.BOT_ADMINS)
    changed = not runtime.is_default("group_need_at")
    return {"rows": [
        ["管理员人数", str(len(admins))],
        ["管理员 QQ", "、".join(admins) if admins else "⚠️ 还没配置（.env 的 BOT_ADMINS）"],
        ["群里要不要 @", "不用 @（指令改过）" if not runtime.group_need_at() else "要 @（默认）"],
        ["群聊@ 是否被改过", "改过，重启也保留" if changed else "没改（跟 .env 一致）"],
    ], "lists": []}




@FEATURE.on_message
async def handle_admin(ctx) -> None:
    bot, event = ctx.bot, ctx.event
    text = ctx.text

    if not config.BOT_ADMINS:
        await ctx.finish("⚠️ 还没配置管理员，先在 .env 里加 BOT_ADMINS=你的QQ号 再重启。")
    if str(event.user_id) not in config.BOT_ADMINS:
        logger.info("非管理员 {} 尝试管理指令: {}", event.user_id, text[:40])
        await ctx.finish("🙅 这是管理员指令，你没有权限。")

    # 访问名单：允许 / 隔离（省 token 的关键开关）
    from core import access

    m = _ACCESS_RE.search(text)
    if m:
        tid = m.group(1)
        # 10 位以内当群号（QQ 群号 6~10 位，个人号 5~11 位，按长度猜）
        is_group = len(tid) <= 10
        if is_group:
            access.allow_group(tid, True)
        else:
            access.allow_user(tid, True)
        # ⚠️ **必须核实后再报**：原来是无条件打印"已放行/已隔离"，
        #    哪怕实际没生效也说自己做了（真机踩到：关群之后她照样回话，
        #    而回复说"已经隔离"）。
        real = access.is_allowed_id(tid, is_group)
        if is_group:
            await ctx.finish(("💬 这个群的聊天开了" if real else "😵 没开成功，再试一次")
                             + "（" + tid + "）" + "\n"
                             + ("她会正常在群里说话了。" if real else "")
                             + "想关就发「关闭群 " + tid + "」")
        await ctx.finish(("✅ 放行了 " + tid if real else "😵 没放行成功，再试一次")
                         + "，这个人私聊她能用了。" + "\n" + "（控制台「会话」页也能改）")
    m = _ISOLATE_RE.search(text)
    if m:
        tid = m.group(1)
        is_group = len(tid) <= 10
        if is_group:
            access.allow_group(tid, False)
        else:
            access.allow_user(tid, False)
        real = access.is_allowed_id(tid, is_group)
        if is_group:
            await ctx.finish(("💬 这个群的聊天关了" if not real else "😵 没关成功，再试一次")
                             + "（" + tid + "）：她一个字都不会说，也不花你的 token。"
                             + "\n" + "想开回来发「开启群 " + tid + "」")
        await ctx.finish(("🚫 隔离了 " + tid if not real else "😵 没隔离成功，再试一次")
                         + "：这个人私聊用不了她了。" + "\n" + "想放行发「允许 " + tid + "」")
    if _ACCESS_LIST.match(text):
        await ctx.finish("💬 群聊开关（" + access.describe_mode() + "）\n"
                         + "· **开着的群**（" + str(len(access.groups())) + "）："
                         + ("、".join(access.groups()[:10]) or "（一个都没有）") + "\n"
                         + "· 放行的人（" + str(len(access.users())) + "）："
                         + ("、".join(access.users()[:10]) or "（无）") + "\n"
                         + "开关：发「开启群 群号」/「关闭群 群号」，"
                         + "或者控制台「会话」页点那个群的按钮。"
                         + "**新拉我进的群默认是关的。**")

    # 改昵称
    m = _NICK_RE.search(text)
    if m:
        name = m.group(1).strip()[:32]
        try:
            await bot.call_api("set_qq_profile", nickname=name)
            err = ""
        except Exception as e:  # noqa: BLE001
            logger.warning("改昵称失败: {}", e)
            err = str(e)[:100]
        if err:
            await ctx.finish("😵 改昵称失败：" + err)
        await ctx.finish("✅ 昵称改成「" + name + "」了，生效可能要几秒。")

    # 改签名
    m = _SIGN_RE.search(text)
    if m:
        note = m.group(1).strip()[:80]
        err = ""
        nick = ""
        try:
            info = await bot.call_api("get_login_info")
            nick = str((info or {}).get("nickname") or "")
            if nick:
                # NapCat 的 nickname 是必填，改签名时得把原昵称带上
                await bot.call_api("set_qq_profile", nickname=nick, personal_note=note)
        except Exception as e:  # noqa: BLE001
            logger.warning("改签名失败: {}", e)
            err = str(e)[:100]
        if err:
            await ctx.finish("😵 改签名失败：" + err)
        if not nick:
            await ctx.finish("😵 拿不到当前昵称，先试试「改昵称」再改签名。")
        await ctx.finish("✅ 个性签名改成「" + note + "」了。")

    # 换头像
    if _AVATAR_RE.search(text):
        urls = await images.segments_to_data_urls(event.message, limit=1, bot=bot)
        if not urls:
            await ctx.finish("把想换的图一起发过来，配上「换头像」两个字。")
        try:
            path = await asyncio.to_thread(images.data_url_to_file, urls[0], "avatar")
            await bot.call_api("set_qq_avatar", file=str(path))
            err = ""
        except Exception as e:  # noqa: BLE001
            logger.warning("换头像失败: {}", e)
            err = str(e)[:100]
        if err:
            await ctx.finish("😵 换头像失败：" + err)
        await ctx.finish("✅ 头像换好啦，刷新一下 QQ 看看。")

    # 人设不在这里了 —— 见 plugins/persona_cmd.py（人设库）

    # 群聊要不要 @（运行时可改，重启不丢）
    n = _norm_cmd(text)
    if n in _AT_RESET:
        runtime.reset("group_need_at")
        await ctx.finish("✅ 已恢复成 .env 里的默认值：" + ("必须 @" if runtime.group_need_at() else "不用 @"))
    if n in _AT_ON or n in _AT_OFF or n in _AT_TOGGLE:
        if n in _AT_TOGGLE:
            value = not runtime.group_need_at()
        else:
            value = n in _AT_ON
        runtime.put("group_need_at", value)
        if value:
            tip = ("✅ 已切换：群里必须 @ 我才回复。\n"
                   "只在被点名时出现，比较安静。改回来发「群聊免@」。")
        else:
            tip = ("✅ 已切换：群里不用 @ 我也会回复。\n"
                   "⚠️ 它会把群里所有消息都当对话接（每条都调一次模型），"
                   "群人多的话会比较吵也比较费额度。改回来发「群聊要@」。")
        await ctx.finish(tip)

    # 重载图库
    if _RELOAD_RE.search(text):
        index = memes.load(force=True)
        await ctx.finish("✅ 图库重载完成：" + str(len(index)) + " 个标签 / " + str(memes.total()) + " 张图。")

    # 状态
    if _STATUS_RE.search(text):
        dsh_ok = "未启用"
        if config.DSH_ENABLED:
            ok, why = await dsh.available()
            dsh_ok = (why + " ✅") if ok else (why + " ❌")

        # 这条命令能收到，说明 OneBot 连接至少是活的；再问一次协议端，
        # 可以区分「机器人进程在线」和「QQ 本身掉线」。
        qq_ok = "在线 ✅（已收到本条指令）"
        try:
            ob = await bot.call_api("get_status")
            if isinstance(ob, dict) and ob.get("online") is False:
                qq_ok = "连接在线，但 QQ 离线 ⚠️"
        except Exception as e:  # noqa: BLE001
            logger.debug("状态里探测 OneBot 失败: {}", e)

        napcat_ok = "未探测"
        try:
            ns = await napcat.status()
            if ns.get("error"):
                napcat_ok = str(ns["error"])[:80] + " ❌"
            elif not ns.get("up"):
                napcat_ok = "WebUI 不可达 ❌"
            elif ns.get("is_login"):
                napcat_ok = "WebUI 在线，QQ 已登录 ✅"
            else:
                napcat_ok = "WebUI 在线，QQ 未登录 ⚠️"
        except Exception as e:  # noqa: BLE001
            napcat_ok = "探测失败：" + str(e)[:60] + " ❌"

        agent_ok = "未启用"
        if config.TELEAGENT_ENABLED:
            try:
                ok, why = await teleagent.available()
                agent_ok = (why or ("在线" if ok else "不可用")) + (" ✅" if ok else " ❌")
            except Exception as e:  # noqa: BLE001
                agent_ok = "探测失败：" + str(e)[:60] + " ❌"

        try:
            dsh_running = len(dshlog.running(kind="dsh"))
            agent_running = len(dshlog.running(kind="teleagent"))
        except Exception as e:  # noqa: BLE001
            logger.debug("状态里读运行任务失败: {}", e)
            dsh_running = agent_running = 0

        lines = [
            "📊 运行状态",
            "· 机器人 QQ：" + str(event.self_id),
            "· QQ/OneBot：" + qq_ok,
            "· NapCat：" + napcat_ok,
            "· 文字模型：" + config.MODEL,
            "· 视觉模型：" + config.VISION_MODEL,
            "· 图库：" + str(len(memes.load())) + " 个标签 / " + str(memes.total()) + " 张图",
            "· 语音音色：" + config.TTS_VOICE,
            "· 群聊需 @：" + ("是" if runtime.group_need_at() else "否")
            + ("" if runtime.is_default("group_need_at") else "（指令改过，重启也保留）")
            + "；" + ("发「群聊免@」改成不用 @"
                      if runtime.group_need_at() else "发「群聊要@」改回必须 @"),
            "· 群聊接话判断：" + ("已开启（先识别是不是在和我说话）"
                                  if bool(runtime.get_setting("social_judge", True))
                                  else "关闭（仅按旧评分）"),
            "· DSH：" + dsh_ok,
            "· Agent（问agent）：" + agent_ok,
            "· 当前任务：DSH " + str(dsh_running) + " 个 / Agent " + str(agent_running) + " 个",
            # 管理员 QQ 号同理：群里发的时候一屋子人都看得到，只报个数
            "· 管理员：" + (", ".join(sorted(config.BOT_ADMINS)) if not ctx.is_group
                          else (str(len(config.BOT_ADMINS)) + " 人（群里不显示号码，"
                                "私聊里发「状态」能看）" if config.BOT_ADMINS else "未配置")),
        ]

        # 「我是谁 / 我们什么关系」—— 按会话取的：这个群的人设、这个群对我的好感
        try:
            from core import countdown as _cd
            from core import notes as _nt
            from core import personas as _pe
            from core import relation as _re

            b = _pe.binding_of(ctx.key)
            who = _pe.scope_name(ctx.key)
            if b["bound"]:
                src = ("本会话单独设的「" + b["name"] + "」") if b["name"] else "本会话设成不用人设"
            else:
                src = "跟随全局默认（" + (_pe.current_name() or "无人设") + "）"
            lines.insert(1, "· 当前人设：" + (who or "（没启用人设，用默认提示词）") + "　—　" + src)

            persona = who
            mode = _re.mode_of(ctx.key, persona)
            mine = [r for r in _re.records(ctx.key, persona)
                    if (r.get("user") or "") == (ctx.user_id or "")]
            if not _re.is_social_mode(mode):
                lines.insert(2, "· 关系：这个组合是「" + _re.MODE_LABELS.get(mode, mode)
                             + "」模式，不记好感（发「模式 陪伴」或「模式 工作+陪伴」改回来）")
            elif mine:
                v = _re.get(ctx.key, persona, ctx.user_id)
                lines.insert(2, "· 好感：" + str(v["affection"]) + "/100　信任："
                             + str(v["trust"]) + "/100　心情："
                             + _re.mood_word2(v["mood"], v.get("arousal", 25))
                             + "（效价 " + str(v["mood"]) + "，唤醒 "
                             + str(v.get("arousal", 25)) + "）"
                             + "　—　关系：" + _re.level(ctx.key, persona, ctx.user_id))
                lines.insert(3, "· 关系详情：发「好感度」；群里看所有人发「好感排行」")
            else:
                lines.insert(2, "· 好感：还没记（多聊几句就有了），发「好感度说明」看规则")

            extra = []
            up = _cd.upcoming(ctx.key, 2)
            if up:
                extra.append("倒计时：" + _cd.describe(up[0]))
            n_note = len(_nt.items(ctx.key, "note"))
            n_fav = len(_nt.items(ctx.key, "fav"))
            if n_note or n_fav:
                extra.append("速记 " + str(n_note) + " 条 / 收藏 " + str(n_fav) + " 个")
            if extra:
                lines.insert(4, "· " + "　·　".join(extra))
        except Exception as e:  # noqa: BLE001
            logger.warning("状态里拼人设/关系失败: {}", e)

        # 主动冒泡的名单。
        # ⚠️ 用 pa.roster_lines() 而不是自己拼：**群里只报本群** ——
        # 这段是发在聊天窗口里的，在群里列一堆别的群号和私聊 QQ 号等于泄露用户信息。
        try:
            from plugins import proactive as pa

            lines.append("")
            lines.append("🫧 自动冒泡：" + ("开" if pa.is_enabled() else "关")
                         + "（静默 " + config.PROACTIVE_QUIET + "）")
            lines += await pa.roster_lines(bot, is_group=ctx.is_group, gid=ctx.group_id)
        except Exception as e:  # noqa: BLE001
            logger.warning("读冒泡名单失败: {}", e)

        try:
            from core import memory as _mem
            lines.append("· 长期记忆：" + str(_mem.count("global")) + " 条全局 / "
                         + str(len(_mem.facts()) - _mem.count("global")) + " 条会话")
        except Exception as e:  # noqa: BLE001
            logger.warning("读长期记忆失败: {}", e)

        try:
            from core import chatlog as _cl
            sess, msgs, with_sum = _cl.overview()
            lines.append("· 对话日志：" + str(sess) + " 个会话 / " + str(msgs)
                         + " 条落盘 / " + str(with_sum) + " 个已压缩成摘要")
        except Exception as e:  # noqa: BLE001
            logger.warning("读对话日志失败: {}", e)

        lines += [
            "",
            "──────── 可用管理指令 ────────",
            HELP,
            "",
            "──────── 智能体快捷用法 ────────",
            "· 问DSH xxx　/　问agent xxx",
            "· dsh进度　/　agent进度（查看当前任务）",
            "· 停止（同时停止 DSH 和 Agent 当前任务）",
        ]
        await ctx.finish("\n".join(lines))

    await ctx.finish(HELP)
