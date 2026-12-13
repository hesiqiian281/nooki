"""功能注册表 —— 一个功能 = 一个文件，自带全部声明。

对标 DSH 的插件模型：core 只提供通用能力，功能自己在文件里声明

    · 我认哪些话        patterns
    · 我有哪些设置项     settings      -> 自动进控制台、自动读 .env/运行时
    · 我要往系统提示词里加什么   prompt
    · 我能被模型用哪个标记触发   markers
    · 我要多久跑一次      core.scheduler 的 every()/daily()
    · 我怎么回话          ctx.finish()/ctx.send()

加功能只需要往 plugins/ 丢一个文件，**不用再改 core**。

为什么要有这个：以前加一个功能要动
    core/config.py + core/prompt.py + core/reply.py + plugins/console.py
四处硬编码，还得到处猜 priority 数字。现在这些都从注册表自动生成。

优先级说明（order 越小越先接管，**越具体的功能要排越前面**）：
    ORDER_ADMIN     40   管理员指令
    ORDER_SPECIFIC  42   比普通指令更具体的，必须压在宽泛功能前面
                         （例：「天气预警」要被 daily 接住，不能被 info 的 ^天气(.*)$ 吞掉）
    ORDER_COMMAND   45   普通指令（天气/待办/提醒/记忆/导出）
    ORDER_ACTION    50   动作类（表情/搜图/语音/网页）
    ORDER_DSH       60   问DSH（要在普通指令之后）
    ORDER_CHAT    1000   兜底闲聊（必须最后）
"""
from __future__ import annotations

import asyncio
import inspect
import os
import re
from dataclasses import dataclass
from typing import Any, Callable

from nonebot.adapters.onebot.v11 import GroupMessageEvent, MessageEvent
from nonebot.exception import FinishedException
from nonebot.log import logger

from . import config, health, tasks, trace

ORDER_ADMIN = 40
ORDER_SPECIFIC = 42
ORDER_COMMAND = 45
ORDER_ACTION = 50
ORDER_DSH = 60
ORDER_CHAT = 1000

# 控制台导航元数据。功能本身仍只需注册一次；没有显式传 nav_group/nav_order
# 时按这里的兼容映射归类。元数据由后端随 panels 下发，前端不再决定新功能
# 应该出现在哪一组，避免“功能已注册但导航找不到”的问题。
NAV_GROUP_ORDER = ("总览", "聊天", "她", "生活", "主动", "媒体", "智能体", "设置", "其它")
DEFAULT_NAV_META = {
    "chat": ("聊天", 10), "recap": ("聊天", 20), "culture": ("聊天", 30),
    "life": ("她", 20), "self_view": ("她", 30), "relation": ("她", 40),
    "achieve": ("她", 50), "diary": ("她", 60), "fortune": ("她", 70),
    "reminder": ("生活", 10), "todo": ("生活", 20), "countdown": ("生活", 30),
    "note": ("生活", 40), "srs": ("生活", 50),
    "proactive": ("主动", 10), "daily": ("主动", 20), "info": ("主动", 30),
    "care": ("主动", 40), "feed": ("主动", 50), "report": ("主动", 60),
    "sticker": ("媒体", 10), "draw": ("媒体", 20), "meme": ("媒体", 30),
    "pic": ("媒体", 40), "voice": ("媒体", 50), "screen": ("媒体", 60),
    "memefind": ("媒体", 70), "ocr": ("媒体", 80),
    "builtin_agent_qq": ("智能体", 5),
    "dsh": ("智能体", 10), "teleagent": ("智能体", 20), "codex": ("智能体", 30),
    "dsh_progress": ("智能体", 40), "teleagent_progress": ("智能体", 50),
    "dsh_cron": ("智能体", 60), "dsh_stop": ("智能体", 70),
    "forward": ("智能体", 80), "web": ("智能体", 90), "web_search": ("智能体", 100),
    "export": ("智能体", 110), "backup_email": ("智能体", 120),
    "admin": ("设置", 50),
}


# --------------------------------------------------------------------------
# 设置项
# --------------------------------------------------------------------------
_SETTING_DEFAULT = object()


@dataclass
class Setting:
    """一个可调设置。

    env 名默认 = {功能名大写}_{key}（例如 reminder 的 TICK -> REMINDER_TICK）；
    老配置想沿用原来的名字就显式给 env="原名字"。
    """

    key: str
    type: str = "text"          # text / number / bool / password / voice / time
    default: Any = ""
    hint: str = ""
    choices: tuple = ()
    env: str = ""
    # 给了 runtime_key 就表示「实时开关」：控制台/QQ 指令改的是 data/runtime.json 的覆盖值，
    # 立刻生效、重启不丢；.env 里的值退化成默认值。没给就是普通 .env 设置。
    runtime_key: str = ""

    def env_name(self, feature_name: str) -> str:
        return self.env or f"{feature_name.upper()}_{self.key}"

    def read(self, feature_name: str, *, default=_SETTING_DEFAULT) -> Any:
        """实时取值：先看 runtime 覆盖，再看 .env，最后回落默认值。

        旧版项目常用 runtime_key 的大写形式作为环境变量名（如 ``BATCH_WAIT``），
        而控制台按 ``{功能}_{设置}`` 生成新名字（如 ``CHAT_BATCH_WAIT``）。
        两种都读，控制台显示的名字优先，避免升级后旧 .env 配置失效。
        """
        fallback = self.default if default is _SETTING_DEFAULT else default
        if self.runtime_key:
            from . import runtime

            v = runtime.get(self.runtime_key)
            if v is not None:
                return v
        env_names = [self.env_name(feature_name)]
        legacy_env = self.runtime_key.upper() if self.runtime_key else ""
        if legacy_env and legacy_env not in env_names:
            env_names.append(legacy_env)
        raw = None
        for env_name in env_names:
            raw = os.getenv(env_name)
            if raw is not None:
                break
        if raw is None:
            return fallback
        raw = raw.strip()
        if self.type == "bool":
            # 和 core.config._bool 保持一致：没写 = 默认值，写了空 = 关
            return raw.lower() in ("1", "true", "yes", "on", "开", "是")
        if raw == "":
            return fallback
        if self.type == "number":
            try:
                f = float(raw)
                return int(f) if f.is_integer() else f
            except ValueError:
                return fallback
        return raw


# --------------------------------------------------------------------------
# 处理上下文
# --------------------------------------------------------------------------
class Ctx:
    """交给功能处理函数的东西，屏蔽掉 NoneBot 的样板。"""

    __slots__ = ("bot", "event", "feature", "match", "text", "state", "envelope")

    def __init__(self, bot, event: MessageEvent, feature: "Feature", match, state=None):
        self.bot = bot
        self.event = event
        self.feature = feature
        self.match = match
        self.text = event.get_plaintext().strip()
        self.state = state if state is not None else {}
        # 所有功能共享同一份轻量消息视图；需要读取引用原文时由具体功能
        # 显式 await envelope.load_quote(bot)，避免每条普通消息都调用 get_msg。
        from .message_context import MessageEnvelope
        self.envelope = MessageEnvelope.from_event(event)

    # ---------- 常用属性 ----------
    @property
    def is_group(self) -> bool:
        return isinstance(self.event, GroupMessageEvent)

    @property
    def user_id(self) -> str:
        return str(getattr(self.event, "user_id", ""))

    @property
    def group_id(self) -> str:
        return str(getattr(self.event, "group_id", "")) if self.is_group else ""

    @property
    def key(self) -> str:
        """会话标识：group:群号 / private:QQ号。

        待办、提醒、DSH 会话都用它 —— 群里是**全群共用**的。
        长期记忆请用 `mem_key`（群里可以按人分开）。
        """
        return ("group:" + self.group_id) if self.is_group else ("private:" + self.user_id)

    @property
    def mem_key(self) -> str:
        """**长期记忆**写入用的 key。

        默认和 key 一样（群里全群共用）；把 GROUP_MEMORY_PER_USER 打开后，
        群里就变成 group:群号:QQ号 —— 每个人各记各的，不会把 A 的事当成 B 的。
        """
        if not self.is_group:
            return "private:" + self.user_id
        from . import runtime

        if runtime.group_memory_per_user():
            return "group:" + self.group_id + ":" + self.user_id
        return "group:" + self.group_id

    @property
    def mem_keys(self) -> list:
        """读长期记忆时看的范围（列表）。

        按人分的时候是「自己的私有池 + 群公共池」，所以打开这个开关不会
        让以前记在群公共池里的东西突然看不见。
        """
        k = self.mem_key
        return [k] if k == self.key else [k, self.key]

    @property
    def hist_key(self) -> str:
        """**对话上下文**用的 key。

        群聊里默认按人分开（group:群号:QQ号）—— 否则 A 和 B 说话会当成同一个人，
        「你是谁」会串台。想回到全群一条线就设 GROUP_HISTORY_PER_USER=false。
        """
        if not self.is_group:
            return "private:" + self.user_id
        if getattr(config, "GROUP_HISTORY_PER_USER", True):
            return "group:" + self.group_id + ":" + self.user_id
        return "group:" + self.group_id

    @property
    def args(self) -> str:
        """第一个捕获组（没有就是空串）。"""
        if self.match is not None and self.match.groups():
            return (self.match.group(1) or "").strip()
        return ""

    @property
    def message_id(self):
        return getattr(self.event, "message_id", None)

    def has(self, seg_type: str) -> bool:
        return any(seg.type == seg_type for seg in self.event.message)

    # ---------- 回话 ----------
    async def send(self, text: str, quote: bool = False) -> Any:
        """发一条（不结束处理）。"""
        from . import send as send_mod

        return await send_mod.send_text(self.bot, self.event, text, quote=quote,
                                        mode=self.state.get('mode', 'companion'))

    async def finish(self, text: str = "", quote: bool = False) -> None:
        """发完就结束本次处理（不再往下走别的功能）。"""
        if text:
            await self.send(text, quote=quote)
        raise FinishedException

    async def send_sticker(self, path, caption: str = "", quote: bool = False) -> None:
        from . import send as send_mod

        await send_mod.send_sticker(self.bot, self.event, path, caption, quote=quote)

    async def send_voice(self, path, quote: bool = False) -> None:
        from . import send as send_mod

        await send_mod.send_voice(self.bot, self.event, path, quote=quote)

    async def send_image(self, path, caption: str = "", quote: bool = False) -> None:
        from . import send as send_mod

        await send_mod.send_image(self.bot, self.event, path, caption, quote=quote)


# --------------------------------------------------------------------------
# 功能
# --------------------------------------------------------------------------
class Feature:
    def __init__(
        self,
        name: str,
        *,
        title: str = "",
        order: int = ORDER_COMMAND,
        help: str = "",
        patterns: tuple | list = (),
        settings: tuple | list = (),
        prompt: str = "",
        prompt_order: int = 50,
        prompt_when: tuple | list = (),
        markers: dict | None = None,
        enabled: Callable[[], bool] | None = None,
        guard: Callable[[Any], bool] | None = None,
        trigger_bypass: Callable[[Any], bool] | None = None,
        need_trigger: bool = True,
        catch_all: bool = False,
        builtin: bool = False,
        nav_group: str = "",
        nav_order: int | None = None,
    ):
        self.name = name
        self.title = title or name
        self.enabled_key = f"feature.{name}"
        self.order = order
        self.help = help
        self.settings = list(settings)
        self.prompt = prompt
        self.prompt_order = prompt_order
        self.prompt_when = tuple(
            str(value).strip().casefold() for value in (prompt_when or ())
            if str(value).strip()
        )
        self.markers = dict(markers or {})
        self.enabled = enabled
        self.guard = guard
        self.trigger_bypass = trigger_bypass
        self._guard_params = (set(inspect.signature(guard).parameters)
                              if guard is not None else set())
        self.need_trigger = need_trigger
        self.catch_all = catch_all
        self.builtin = builtin
        self.nav_group = str(nav_group or "").strip()
        self.nav_order = nav_order
        # 允许直接塞编译好的正则；字符串按原样编译（不加 re.S，保持和老代码一致）
        self._res = [p if hasattr(p, "search") else re.compile(p) for p in patterns]
        self.handler: Callable | None = None
        self.state_fn: Callable | None = None
        self._marker_handlers: dict = {}

    # ---------- 认领 ----------
    def is_enabled(self) -> bool:
        """功能总开关（控制台里那个开关，像 DSH 的插件开关）。

        存 data/runtime.json，键是 feature.<名字>，默认开。
        和 self.enabled（功能自己写的条件，比如 DSH_ENABLED）是两码事：
        两个都得通过才接话。
        """
        from . import runtime

        v = runtime.get(self.enabled_key)
        return True if v is None else bool(v)

    def set_enabled(self, on: bool) -> bool:
        from . import runtime

        return runtime.put(self.enabled_key, bool(on))

    def claim(self, event, *, state=None, bot=None):
        """这条消息归不归我管？返回 (是否认领, 匹配对象)。"""
        if not isinstance(event, MessageEvent):
            return False, None
        if not self.is_enabled():
            return False, None
        if self.enabled is not None:
            try:
                if not self.enabled():
                    return False, None
            except Exception as e:  # noqa: BLE001
                logger.warning("功能 {} 的 enabled 判定失败，本轮跳过认领：{}",
                               self.name, e)
                return False, None
        from . import rule

        # 其他机器人可以进入聊天功能，供机器人之间自然对话；但不能
        # 让它们的正文误触发天气、算卦、管理等命令功能。这个判断放在
        # need_trigger 之前，连无触发词的旧插件也一起隔离。
        if (rule.is_from_other_bot(event) and not rule.is_to_me(event)
                and self.name != "chat"):
            return False, None
        if self.need_trigger:
            if not rule.triggered(event):
                try:
                    if self.trigger_bypass is None or not self.trigger_bypass(event):
                        return False, None
                except Exception as e:  # noqa: BLE001
                    logger.warning("功能 {} 的续接判定失败，本轮跳过认领：{}", self.name, e)
                    return False, None
        if self.guard is not None:
            try:
                kwargs = {}
                if "state" in self._guard_params:
                    kwargs["state"] = state if state is not None else {}
                if "bot" in self._guard_params:
                    kwargs["bot"] = bot
                if not self.guard(event, **kwargs):
                    return False, None
            except Exception as e:  # noqa: BLE001
                logger.warning("功能 {} 的 guard 判定失败，本轮跳过认领：{}",
                               self.name, e)
                return False, None
        if self.catch_all:
            return True, None
        # 只给了 guard、没给 patterns 的，判定完全交给 guard
        #（有些功能的规则不是「匹配某几个正则」，比如「待办」要看是否带截止日）
        if not self._res and self.guard is not None:
            return True, None
        text = event.get_plaintext().strip()
        for rx in self._res:
            m = rx.search(text)
            if m:
                return True, m
        return False, None

    def rule(self, event) -> bool:
        """给路由测试用的纯判定函数（不带副作用）。"""
        try:
            return self.claim(event)[0]
        except Exception:  # noqa: BLE001
            return False

    # ---------- 注册 ----------
    def on_message(self, fn: Callable) -> Callable:
        self.handler = fn
        return fn

    def on_marker(self, word: str, fn: Callable | None = None):
        """注册「模型写了 [word: ...] 时干什么」。

        两种写法都行：
            @FEATURE.on_marker("提醒")
            async def _(arg, ctx): ...

            FEATURE.on_marker("提醒", handler)
        """
        if fn is None:
            def deco(f):
                self._marker_handlers[word] = f
                return f
            return deco
        self._marker_handlers[word] = fn
        return fn

    def on_state(self, fn: Callable):
        """注册「控制台里给我这张卡显示什么」。

        返回 {"rows": [[标签, 值], ...], "lists": [[标题, [条目, ...]], ...]}
        控制台会自动渲染，不用改前端。返回 None 表示这个功能没有额外状态。
        """
        self.state_fn = fn
        return fn

    def snapshot(self) -> dict:
        """给控制台用的状态快照（出错也不能拖垮整个控制台）。"""
        if self.state_fn is None:
            return {}
        try:
            return self.state_fn() or {}
        except Exception as e:  # noqa: BLE001
            logger.warning("功能 {} 的状态快照失败: {}", self.name, e)
            return {"rows": [["⚠️ 状态读取失败", type(e).__name__]]}

    async def run(self, ctx: Ctx) -> None:
        if self.handler is None:
            logger.warning("功能 {} 没有处理函数", self.name)
            return
        await self.handler(ctx)

    # ---------- 设置 ----------
    def setting(self, key: str) -> Any:
        for s in self.settings:
            if s.key == key:
                return s.read(self.name)
        raise KeyError(f"功能 {self.name} 没有设置项 {key}")

    def setting_def(self, key: str) -> Setting:
        for s in self.settings:
            if s.key == key:
                return s
        raise KeyError(f"功能 {self.name} 没有设置项 {key}")

    def field(self, key: str, type_: str = "text", default: Any = "", hint: str = "") -> Any:
        """临时读一个没声明成 Setting 的 env（老配置兼容用）。"""
        return Setting(key, type_, default, hint).read(self.name)


# --------------------------------------------------------------------------
# 注册表
# --------------------------------------------------------------------------
_FEATURES: list[Feature] = []
_BY_NAME: dict = {}


def register(feature: Feature) -> Feature:
    from . import runtime

    if feature.name in _BY_NAME:
        logger.warning("功能重名，后注册的会覆盖：{}", feature.name)
        _FEATURES[_FEATURES.index(_BY_NAME[feature.name])] = feature
    else:
        _FEATURES.append(feature)
    _BY_NAME[feature.name] = feature
    runtime.register_feature_settings(feature.name, feature.settings)
    return feature


def feature(name: str, **kw) -> Feature:
    """建一个功能并注册。用法：FEATURE = feature("reminder", title="定时提醒", ...)"""
    return register(Feature(name, **kw))


def all_features() -> list:
    return list(_FEATURES)


def by_order() -> list:
    """按 order 排序（order 相同再用名字兜底，保证顺序**确定**）。

    为什么要兜底：order 相同的两个功能，谁先接管不能取决于插件的导入顺序 ——
    那是文件系统顺序，不确定。同样一句话今天归 A、明天归 B，是最难查的 bug。
    """
    return sorted(_FEATURES, key=lambda f: (f.order, f.name))


def get(name: str) -> Feature | None:
    return _BY_NAME.get(name)


# ---------- 系统提示词片段 ----------
def prompt_fragments(allowed_names: set[str] | None = None,
                     trigger_text: str = "") -> str:
    """拼常驻说明和本轮关键词匹配的按需说明，再按 prompt_order 排序。

    单独一个字段是因为「分发的先后」和「提示词里读起来的先后」不是一回事 ——
    兜底闲聊的 order 是 1000（最后分发），但它写的能力说明不一定要排最后。
    """
    current = str(trigger_text or "").casefold()
    fs = [f for f in _FEATURES if f.prompt.strip()
          and (allowed_names is None or f.name in allowed_names)
          and (not f.prompt_when
               or any(term in current for term in f.prompt_when))]
    fs.sort(key=lambda f: (f.prompt_order, f.order, f.name))
    return "\n\n".join(f.prompt.strip() for f in fs)


# ---------- 模型动作标记 ----------
def marker_map() -> dict:
    """{标记词: 功能}，给 core/reply.py 拼正则用。"""
    out = {}
    for f in _FEATURES:
        for word in f.markers:
            out[word] = f
    return out


def marker_kinds() -> dict:
    """{标记词: 动作类型}，例如 {"表情": "sticker", "提醒": "remind"}。

    core/reply.py 靠它拼解析正则 —— 加新标记只要功能自己声明 markers={...}，
    不用再去改 reply.py。
    """
    out = {}
    for f in _FEATURES:
        for word, kind in f.markers.items():
            out[word] = kind
    return out


async def dispatch_marker(kind: str, arg: str, ctx: Ctx) -> bool:
    """把 [标记: 参数] 交给认领它的功能。

    ⚠️ markers 是 {标记词: 动作类型}，_marker_handlers 也是按**标记词**存的 ——
    两个都得用「词」去查。曾经这里拿 kind 去查 markers，永远查不到，
    于是模型写的 [记住:] 被解析、被剥掉、然后**没人处理，静默丢失**（踩过）。
    """
    for f in _FEATURES:
        for word, k in f.markers.items():
            if k != kind:
                continue
            fn = f._marker_handlers.get(word)
            if fn is None:
                logger.warning("标记 [{}: …] 归功能 {} 管，但它没注册处理函数，这条会丢",
                               word, f.name)
                continue
            result = await fn(arg, ctx)
            return result is not False
    logger.warning("解析出了动作类型 {}，但没有任何功能认领，内容被丢弃：{}",
                   kind, (arg or "")[:40])
    return False


# ---------- 帮助 ----------
def help_lines() -> list:
    return [f"· {f.help}" for f in by_order() if f.help]


# ---------- 给控制台用的清单 ----------
def settings_fields() -> list:
    """把所有功能声明的设置项摊平成控制台要的格式。

    控制台不再手写字段表 —— 功能声明了 Setting，页面就自动多一个输入框。
    """
    out = []
    for f in by_order():
        for s in f.settings:
            env = s.env_name(f.name)
            out.append({
                "feature": f.name,
                "group": f.title,
                "key": env,
                "type": s.type,
                "hint": s.hint,
                "runtime": s.runtime_key,
                "value": _setting_display_value(s, f.name),
            })
    return out


def catalog() -> list:
    """所有功能的「指令清单」（控制台「指令」页用）。

    **从注册表现算**，不手写文档 —— 手写的迟早跟代码不一致，用户就会拿着
    过期的清单来试。每项包含：功能名/标题/顺序/开关状态、指令示例（help）、
    真正决定认不认的触发正则（patterns 原文）、它能处理的方括号标记、
    以及「群里要不要 @」。
    """
    out = []
    for f in by_order():
        out.append({
            "name": f.name,
            "title": f.title,
            "order": f.order,
            "enabled": f.is_enabled(),
            "help": f.help,
            "patterns": [getattr(p, "pattern", str(p)) for p in f._res],
            "markers": dict(f.markers),
            "need_trigger": f.need_trigger,
            "catch_all": f.catch_all,
            "settings": [s.env_name(f.name) for s in f.settings],
            "has_prompt": bool(f.prompt.strip()),
        })
    return out


def _setting_display_value(setting: Setting, feature_name: str):
    """给控制台显示设置值；密码类只回掩码，避免 API key 泄露到浏览器。"""
    value = setting.read(feature_name)
    if setting.type == "password":
        text = str(value or "").strip()
        return "********" + text[-4:] if text else ""
    return value


def panels() -> list:
    """控制台每个功能一张卡：标题 + 帮助 + 设置项 + 状态快照。"""
    def options_for(setting: Setting) -> list:
        """把设置声明的 choices 统一成前端下拉框需要的对象。"""
        out = []
        for item in setting.choices or ():
            if isinstance(item, dict):
                value = item.get("value", "")
                label = item.get("label", value)
                extra = {k: v for k, v in item.items()
                         if k not in ("value", "label")}
            elif isinstance(item, (tuple, list)) and len(item) >= 2:
                value, label = item[0], item[1]
                extra = {}
                if len(item) >= 3 and item[2]:
                    extra["provider"] = item[2]
            else:
                value, label, extra = item, item, {}
            out.append({"value": str(value), "label": str(label), **extra})
        return out

    out = []
    for f in by_order():
        default_group, default_order = DEFAULT_NAV_META.get(
            f.name, ("其它", 1000))
        nav_group = f.nav_group or default_group
        nav_order = f.nav_order if f.nav_order is not None else default_order
        # 每个功能都出一张卡（至少有总开关），别因为没设置项就藏起来
        out.append({
            "feature": f.name,
            "title": f.title,
            "help": f.help,
            "order": f.order,
            "nav_group": nav_group,
            "nav_order": nav_order,
            "enabled": f.is_enabled(),
            "settings": [
                {
                    "key": s.env_name(f.name), "type": s.type, "hint": s.hint,
                    "runtime": s.runtime_key,
                    "value": _setting_display_value(s, f.name),
                    **({"options": options_for(s)} if s.choices else {}),
                }
                for s in f.settings
            ],
            "state": f.snapshot(),
        })
    return out


# --------------------------------------------------------------------------
# 调度器安装
# --------------------------------------------------------------------------
DISPATCH_PRIORITY = 2  # 比所有老插件都靠前，靠 order 自己排先后
_dispatcher = None


def install(priority: int = DISPATCH_PRIORITY):
    """把所有功能挂到 NoneBot 上（在 load_plugins 之后调用一次）。

    只用一个匹配器：内部按 order 依次问「这句话你接不接」，
    第一个接的就 stop_propagation()，所以不会再有 priority 数字互相打架。
    """
    global _dispatcher
    if _dispatcher is not None:
        return _dispatcher
    if not _FEATURES:
        return None

    from nonebot import on_message

    _dispatcher = on_message(priority=priority, block=False)


    async def _reject(bot, event, scope: str, gid: str, uid: str) -> None:
        """隔离掉这个人/这个群：不调模型，最多回一句写死的话，并提醒管理员。"""
        from . import access as access_mod, send as send_mod

        try:
            if not gid and access_mod.stranger_reply():
                # 私聊才回一句（不花钱）；**群里一个字都不说** ——
                # 没必要让整个群看到"这机器人不理人"
                try:
                    await bot.send_private_msg(user_id=int(uid),
                                               message=send_mod.qq_text(access_mod.STRANGER_TEXT))
                except Exception as e:  # noqa: BLE001
                    logger.debug("陌生人提示发不出去: {}", e)
            if access_mod.should_notify(scope):
                if gid and access_mod.is_allowed_id(gid, True):
                    # 群是放行的，被拦的是**这个人** —— 说清楚，
                    # 不然管理员会以为是群没放行，去改错地方
                    who = ("这个群虽然放行了，但这个人不在名单里（群规则="
                           + access_mod.group_policy() + "）")
                elif gid:
                    who = "把我拉进了群 " + gid
                else:
                    who = "加我好友想私聊（也可能是群里的临时会话）"
                tip = ("🚧 有人想用我，被我拦下了（不隔离的话这就在烧你的 token）：\n"
                       + "· 对象：" + (("群 " + gid) if gid else ("QQ " + uid)) + "\n"
                       + "· 动作：" + who + "\n"
                       + "· 放行：控制台「会话」页点「允许」，或者在这儿发「允许 "
                       + (gid or uid) + "」\n"
                       + "· 保持隔离：什么都不用做")
                for admin in sorted(config.BOT_ADMINS):
                    try:
                        await bot.send_private_msg(user_id=int(admin), message=tip)
                        access_mod.note_notified(scope)
                    except Exception as e:  # noqa: BLE001
                        logger.debug("隔离提醒发不出去（{}）: {}", admin, e)
            logger.info("访问隔离：拦下 {}（{}）", scope, "群未授权" if gid else "陌生人私聊")
        except Exception as e:  # noqa: BLE001
            logger.debug("隔离处理出错: {}", e)

    @_dispatcher.handle()
    async def _dispatch(bot, event, state, matcher):
        # 「群内表达 / 黑话学习」要看到**每一条**消息才能学（包括没 @ 她、
        # 也没人认领的那些）。这里是唯一的统一入口，所以在这记一笔。
        # ⚠️ 必须便宜、绝不能抛异常 —— 它在所有功能之前跑（只往内存 deque 塞一下）
        try:
            from . import culture, known

            # ⚠️ **必须按事件类型判断**，不能看"有没有 group_id"：
            # QQ 的「临时会话」（群里非好友点开聊）是 **private 事件**，
            # 但**带着 group_id** —— 按 group_id 判会把它当成群消息，
            # 于是"群在白名单里"就放行了陌生人（真机踩到：陌生人靠临时会话聊了半天）。
            _is_group = isinstance(event, GroupMessageEvent)
            gid = str(getattr(event, "group_id", "") or "") if _is_group else ""
            scope = ("group:" + gid) if _is_group else ("private:" + str(getattr(event, "user_id", "")))
            culture.observe(scope, event.get_plaintext(), is_group=_is_group)
            # 自我识别：每条消息都登记一笔 —— 这样"她认识哪些会话"是**事实**，
            # 不用靠记忆/白名单去凑（新加的群以前根本不显示，用户报过）
            rec = known.touch(scope)
            if rec.get("is_new") or known.needs_name(scope) or known.needs_members(scope):
                tasks.spawn(known.probe(bot, scope), kind="known.probe", scope=scope,
                            title="登记会话信息", swallow=True)
        except Exception as e:  # noqa: BLE001
            # 学习/登记是旁路能力，不能阻断主路由；但不能再静默吞掉，
            # 否则黑话和认人同时失效时控制台没有任何线索。
            logger.debug("文化/会话登记旁路失败: {}", e)
        # ★ 访问隔离：**在所有功能之前**拦一道 —— 被隔离的人发消息时
        #   一个字的模型调用都不会发生（用户最在意的就是"别人白用我的 token"）。
        #   放在登记之后：这样控制台里能看到"谁试过"，而不是完全无声。
        try:
            from . import access as access_mod

            _is_group = isinstance(event, GroupMessageEvent)
            gid = str(getattr(event, "group_id", "") or "") if _is_group else ""
            uid = str(getattr(event, "user_id", "") or "")
            scope = ("group:" + gid) if _is_group else ("private:" + uid)
            if not access_mod.allowed(uid=uid, is_group=_is_group, gid=gid):
                trace.record(event, feature="access", status="skipped",
                             reason="访问名单未放行", state=state)
                await _reject(bot, event, scope, gid, uid)
                return
        except Exception as e:  # noqa: BLE001
            # 名单状态不可读时按拒绝处理；放行会把存储故障变成权限绕过。
            logger.exception("访问检查失败，本轮拒绝处理: {}", e)
            try:
                trace.record(event, feature="access", status="error",
                             reason="访问状态不可用，本轮按拒绝处理", state=state)
            except Exception as trace_error:  # noqa: BLE001
                logger.debug("记录访问检查失败轨迹时出错: {}", trace_error)
            return

        # 统一硬边界：有些旧功能是 need_trigger=False，不能让它们绕过
        # rule.triggered，看到“算卦/天气/状态”等词就抢走 @给别人的消息。
        # 这里只做确定性的拦截；群体提问仍由各功能/聊天路由继续判断。
        if isinstance(event, GroupMessageEvent):
            from . import rule as rule_mod

            if rule_mod.is_from_other_bot(event) and not rule_mod.is_to_me(event):
                # 保留给 chat 功能；Feature.claim 会挡住其他命令功能。
                state["from_other_bot"] = True
                logger.debug("统一群聊入口：其他机器人消息交给聊天行为层判断")
            if rule_mod.is_at_other(event) and not rule_mod.is_self_relevant(event):
                logger.debug("统一群聊入口：忽略明确 @其他成员且与本机无关的消息")
                trace.record(event, feature="router", status="skipped",
                             reason="明确@其他成员且与本机无关",
                             state={**state, "relevance_reason": rule_mod.relevance_reason(event)})
                return

        # 引用的聊天记录可能藏在 reply 指向的原消息里。先预解析并缓存，
        # 让 forward/recap 的认领规则使用同一份事实，避免 handler 才开始
        # get_msg、但功能已经被 recap 抢走的顺序死结。
        try:
            from . import forward as forward_mod

            if (forward_mod.find_ids(getattr(event, "message", None))
                    or getattr(event, "reply", None)):
                state["forward_ids"] = await forward_mod.collect_ids(bot, event)
        except Exception as e:  # noqa: BLE001
            logger.debug("预解析引用聊天记录失败: {}", e)

        # 陪伴模式默认只保留拟人化聊天和模式切换；用户明确发出
        # 「问DSH / 问Agent / 问Codex」时，由 mode_policy 放行对应桥接。
        # 只在真实调度时拦截，不污染离线路由快照和控制台功能清单。
        try:
            from . import mode_policy

            mode, scope, persona_name = mode_policy.resolve(
                event, event.get_plaintext())
            state["mode"] = mode
            state["mode_scope"] = scope
            state["mode_persona"] = persona_name
        except Exception as e:  # noqa: BLE001
            # 模式不可读时用权限更窄的陪伴策略，避免意外开放工作工具。
            mode = "companion"
            state["mode"] = mode
            logger.warning("读取会话模式失败，本轮按陪伴模式处理: {}", e)

        started = asyncio.get_running_loop().time()
        for f in by_order():
            if mode == "companion":
                from . import mode_policy

                if not mode_policy.allows_event(mode, f.name, event):
                    continue
            claimed, match = f.claim(event, state=state, bot=bot)
            if not claimed:
                continue
            # 注意：必须用注入进来的 matcher **实例**。
            # 闭包里的 _dispatcher 是 Matcher 类，调 stop_propagation() 会
            # 报 "missing 1 required positional argument: 'self'"，而且是在
            # 功能执行之前就炸，表现成「功能没跑但机器人还是回了一句」（LLM 兜底答的）。
            matcher.stop_propagation()
            ctx = Ctx(bot, event, f, match, state)
            logger.debug("路由 -> {} ({})", f.name, f.title)
            try:
                await f.run(ctx)
                if state.get("queued_for_batch"):
                    trace.record(event, feature=f.name, status="queued",
                                 reason="等待攒批窗口结束后执行", state=state,
                                 elapsed=asyncio.get_running_loop().time() - started)
                else:
                    health.record_ok(f.name)
                    trace.record(event, feature=f.name,
                                 status="skipped" if state.get("skip_reason") else "ok",
                                 state=state,
                                 elapsed=asyncio.get_running_loop().time() - started)
            except FinishedException:
                if not state.get("queued_for_batch"):
                    health.record_ok(f.name)
                trace.record(event, feature=f.name, status="finished", state=state,
                             elapsed=asyncio.get_running_loop().time() - started)
                raise
            except Exception as e:  # noqa: BLE001
                # 给用户一个人话 + 短错误号；完整堆栈带同一个号进日志，
                # 用户回一句「错误 a3f2」就能直接定位（以前只发异常类名，谁都看不懂）
                eid = health.new_error_id()
                logger.exception("功能 {} 处理出错 [错误号 {}]: {}", f.name, eid, e)
                health.record_error(f.name, eid, type(e).__name__ + ": " + str(e))
                trace.record(event, feature=f.name, status="error", reason=str(e),
                             state=state,
                             elapsed=asyncio.get_running_loop().time() - started,
                             error_id=eid)
                try:
                    await ctx.send("😵 刚才卡了一下，我已经记下了。\n"
                                   "要查这次的话，把「错误 " + eid + "」发给我就行。")
                except Exception as send_error:  # noqa: BLE001
                    logger.debug("错误提示发送失败 [{}]: {}", eid, send_error)
            return

        trace.record(event, feature="router", status="skipped",
                     reason="没有功能匹配", state=state,
                     elapsed=asyncio.get_running_loop().time() - started)

    logger.info("功能注册表已挂载：{} 个功能，priority={}", len(_FEATURES), priority)
    return _dispatcher
