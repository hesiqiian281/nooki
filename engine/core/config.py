"""集中读取 .env / 环境变量配置。

所有可调参数都从这里取，插件只 import 常量，避免到处 os.getenv。
"""
import os
import time
from pathlib import Path

# Monotonic in-process reload epoch: changing then restoring settings must not
# resurrect an already authorized draft-model request. Other channels unchanged.
OWNED_DRAFT_CONFIG_EPOCH = globals().get("OWNED_DRAFT_CONFIG_EPOCH", 0) + 1


def reload() -> None:
    """重新读 .env 并刷新本模块的所有配置（控制台保存设置后调用）。

    reload 是就地更新同一个模块对象，所以别处 'from core import config'
    拿到的引用会自动看到新值，不用重启机器人。
    """
    # No guard is installed in ordinary startup. A future opt-in local-agent
    # backend may install one before plugins/requests can reload configuration.
    guard = globals().get("_LOCAL_AGENT_RELOAD_GUARD")
    if guard is not None:
        return guard.reload()
    return _reload_without_local_agent_guard()


def _reload_without_local_agent_guard() -> None:
    import importlib
    import sys

    from dotenv import load_dotenv

    env_file = Path(os.getenv("BOT_ENV_FILE") or PROJECT_ROOT / ".env").expanduser()
    load_dotenv(env_file, override=True)
    importlib.reload(sys.modules[__name__])


def _str(name: str, default: str = "") -> str:
    v = os.getenv(name)
    return (v if v is not None else default).strip()


def _str_or_default(name: str, default: str) -> str:
    """非空配置专用读取器：显式空串不应把默认路径/地址冲掉。"""
    return _str(name, default) or default


def _int(name: str, default: int) -> int:
    try:
        return int(_str(name, str(default)) or default)
    except ValueError:
        return default


def _float(name: str, default: float) -> float:
    try:
        return float(_str(name, str(default)) or default)
    except ValueError:
        return default


def _bool(name: str, default: bool) -> bool:
    return _str(name, "true" if default else "false").lower() in ("1", "true", "yes", "on")


# --------------------------- 路径 ---------------------------
PROJECT_ROOT = Path(__file__).resolve().parent.parent
# 测试和临时实例可以把数据放到独立目录，避免 tools/ 下的测试污染真实数据。
# 未设置时保持原来的项目 data/ 行为。
DATA_DIR = Path(_str_or_default("BOT_DATA_DIR", str(PROJECT_ROOT / "data"))).resolve()
TTS_DIR = DATA_DIR / "tts"
IMG_CACHE_DIR = DATA_DIR / "images"
STICKER_DIR = Path(_str_or_default("BOT_STICKER_DIR", str(PROJECT_ROOT / "stickers"))).resolve()
BUILTIN_STICKER_DIR = PROJECT_ROOT / "stickers"
INBOX_DIR = DATA_DIR / "inbox"
# 临时文件（截图这种一次性的东西；重启清理脚本会顺手删）
TMP_DIR = DATA_DIR / "tmp"


def cleanup_tmp(max_age_seconds: float = 24 * 60 * 60) -> int:
    """清理截图/画图等过期临时文件，返回删除数量。

    只处理 ``data/tmp`` 下的普通文件，且默认保留最近一天，避免清理仍在
    发送中的文件；任何单个文件删除失败都不影响启动。
    """
    removed = 0
    try:
        if not TMP_DIR.exists():
            return 0
        cutoff = time.time() - max(0.0, float(max_age_seconds))
        for path in TMP_DIR.iterdir():
            try:
                if path.is_file() and path.stat().st_mtime < cutoff:
                    path.unlink()
                    removed += 1
            except OSError:
                continue
    except OSError:
        return removed
    return removed


# AI 画图服务商的环境变量 key —— 没配也能跑，只是画图功能会明确说"还没配"
# （也可以直接在控制台「AI 画图」页填，那个走 data/runtime.json，优先级更高）
SILICONFLOW_API_KEY = os.getenv("SILICONFLOW_API_KEY", "")
ZHIPU_API_KEY = os.getenv("ZHIPU_API_KEY", "")
OPENAI_API_KEY = os.getenv("OPENAI_API_KEY", "")

# --------------------------- 大模型（多厂商） ---------------------------
# 厂商注册表。全部走 OpenAI 兼容协议（/chat/completions），区别只是地址和模型名，
# 所以一张表就能接一家新厂商 —— 真正的客户端在 core/llm.py。
# 表放在 config 而不是 llm，是因为下面的解析要用它（llm import config，反过来会循环）。
PROVIDERS = {
    "deepseek": {
        "name": "DeepSeek",
        "url": "https://api.deepseek.com",
        "model": "deepseek-v4-flash",
        "vision": "deepseek-v4-flash-vision-exp",
        "key_env": "DEEPSEEK_API_KEY",
        "signup": "platform.deepseek.com",
    },
    "zhipu": {
        "name": "智谱 GLM",
        "url": "https://open.bigmodel.cn/api/paas/v4",
        "model": "glm-4.7-flash",          # 免费档
        "vision": "glm-4.6v-flash",        # 免费视觉
        "key_env": "ZHIPU_API_KEY",
        "signup": "open.bigmodel.cn",
    },
    "moonshot": {
        "name": "Kimi",
        "url": "https://api.moonshot.cn/v1",
        "model": "kimi-k2.6",              # kimi-k2 系列已于 2026-05-25 下线
        "vision": "kimi-k2.6",             # k2.6 视觉+文本同型号
        "key_env": "MOONSHOT_API_KEY",
        "signup": "platform.kimi.com",
    },
    "qwen": {
        "name": "通义千问",
        "url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "model": "qwen-plus",
        "vision": "qwen-vl-plus",
        "key_env": "DASHSCOPE_API_KEY",
        "signup": "bailian.console.aliyun.com",
    },
    "openai": {
        "name": "OpenAI",
        "url": "https://api.openai.com/v1",
        "model": "gpt-4o-mini",
        "vision": "gpt-4o-mini",
        "key_env": "OPENAI_API_KEY",
        "signup": "platform.openai.com",
    },
    "siliconflow": {
        "name": "硅基流动",
        "url": "https://api.siliconflow.cn/v1",
        "model": "Qwen/Qwen3-8B",          # 免费档；付费换 Pro 版
        "vision": "",                      # 免费档没有视觉模型，留空=看图走守卫提示
        "key_env": "SILICONFLOW_API_KEY",  # 和 AI 画图同一个 key（同一家）
        "signup": "cloud.siliconflow.cn",
    },
    "custom": {
        "name": "自定义",
        "url": "",                         # 必须自己填 LLM_BASE_URL
        "model": "",
        "vision": "",
        "key_env": "",
        "signup": "",
    },
}

# 当前用哪家的解析。优先级：LLM_* 显式配置 > 厂商预设 > 旧 DEEPSEEK_* 兼容。
# 没写 LLM_PROVIDER = 老部署，四项原样从 DEEPSEEK_* 读（老 .env 零改动）。
# 对外仍导出 API_KEY / BASE_URL / MODEL / VISION_MODEL 四个名字，
# 所以 deepseek.py 之外的调用方感知不到这一切。
_PROVIDER_RAW = _str("LLM_PROVIDER").lower()
PROVIDER = _PROVIDER_RAW if _PROVIDER_RAW in PROVIDERS else "deepseek"
if not _PROVIDER_RAW:
    # 老部署模式
    PROVIDER_NAME = "DeepSeek"
    API_KEY = _str("DEEPSEEK_API_KEY")
    BASE_URL = _str_or_default("DEEPSEEK_BASE_URL", "https://api.deepseek.com").rstrip("/")
    MODEL = _str_or_default("DEEPSEEK_MODEL", "deepseek-v4-flash")
    VISION_MODEL = _str_or_default("DEEPSEEK_VISION_MODEL", "deepseek-v4-flash-vision-exp")
else:
    _prov = PROVIDERS[PROVIDER]
    PROVIDER_NAME = _prov["name"]
    API_KEY = _str("LLM_API_KEY") or (
        _str(_prov["key_env"]) if _prov["key_env"] else "")
    BASE_URL = (_str("LLM_BASE_URL") or _prov["url"]).rstrip("/")
    MODEL = _str("LLM_MODEL") or _prov["model"]
    VISION_MODEL = _str("LLM_VISION_MODEL") or _prov["vision"]
SYSTEM_PROMPT = _str(
    "DEEPSEEK_SYSTEM_PROMPT",
    "你是在 QQ 里和人聊天的角色，有自己的脾气、习惯和判断。用中文自然说话，简洁一点，别写成小作文。",
) or "你是在 QQ 里和人聊天的角色，有自己的脾气、习惯和判断。用中文自然说话，简洁一点，别写成小作文。"
MAX_HISTORY = _int("DEEPSEEK_MAX_HISTORY", _int("CHATLOG_SEND_TURNS", 12))
MAX_REPLY_LEN = _int("DEEPSEEK_MAX_REPLY_LEN", 800)
MAX_TOKENS = _int("DEEPSEEK_MAX_TOKENS", 8192)
# 每天 token 上限（0 = 不限）。超了之后所有新的模型调用会停掉，避免并发任务继续打穿预算。
# 控制台能看到今天用了多少。
DAILY_TOKEN_BUDGET = _int("DAILY_TOKEN_BUDGET", 0)
TEMPERATURE = _float("DEEPSEEK_TEMPERATURE", 1.05)
TOP_P = min(1.0, max(0.0, _float("DEEPSEEK_TOP_P", 0.92)))
FREQUENCY_PENALTY = min(0.6, max(0.0, _float("DEEPSEEK_FREQUENCY_PENALTY", 0.35)))
PRESENCE_PENALTY = min(0.4, max(0.0, _float("DEEPSEEK_PRESENCE_PENALTY", 0.20)))
SAMPLING_EXTRAS = _bool("DEEPSEEK_SAMPLING_EXTRAS", True)
REQUEST_TIMEOUT = _float("DEEPSEEK_TIMEOUT", 90)
# Candidate only: no UI toggle or automatic migration; existing installs stay off.
DESKTOP_MEMORY_INTENT_ENABLED = _bool("DESKTOP_MEMORY_INTENT_ENABLED", False)
UTILITY_MODEL = _str("LLM_UTILITY_MODEL", "")
LLM_MAX_CONCURRENCY = max(1, min(8, _int("LLM_MAX_CONCURRENCY", 3)))
LLM_RETRIES = max(0, min(3, _int("LLM_RETRIES", 2)))
LLM_RETRY_BASE = min(10.0, max(0.2, _float("LLM_RETRY_BASE", 1.0)))
MIN_INTERVAL = _float("DEEPSEEK_MIN_INTERVAL", 1.2)
# 发言层的人味参数：只影响真正发给 QQ 的正文，不改变路由和工具结果。
HUMAN_REPLY_DELAY = _bool("HUMAN_REPLY_DELAY", True)
HUMAN_REPLY_DELAY_MIN = min(3.0, max(0.0, _float("HUMAN_REPLY_DELAY_MIN", 0.6)))
HUMAN_REPLY_DELAY_MAX = min(3.0, max(HUMAN_REPLY_DELAY_MIN,
                                     _float("HUMAN_REPLY_DELAY_MAX", 2.5)))
HUMAN_CHUNK_DELAY_MIN = min(6.0, max(1.5, _float("HUMAN_CHUNK_DELAY_MIN", 1.5)))
HUMAN_CHUNK_DELAY_MAX = min(6.0, max(HUMAN_CHUNK_DELAY_MIN,
                                     _float("HUMAN_CHUNK_DELAY_MAX", 3.5)))
HUMAN_SPLIT_THRESHOLD = max(60, _int("HUMAN_SPLIT_THRESHOLD", 60))
HUMAN_GROUP_SPLIT = _bool("HUMAN_GROUP_SPLIT", True)
GROUP_NEED_AT = _bool("DEEPSEEK_GROUP_NEED_AT", True)
# 控制台后台状态同步间隔。只拉取状态，不重建正在编辑的页面；0 表示关闭；限制范围避免误填成
# 极短轮询（浪费资源）或极长轮询（看起来像页面失联）。
CONSOLE_REFRESH_SECONDS = min(300.0, max(0.0, _float("CONSOLE_REFRESH_SECONDS", 30.0)))
# 外部通道状态使用短缓存，避免控制台后台同步频繁触发 DSH/Agent/Codex 探活。
# 推荐缓存 20~60 秒；超时时间推荐 3~8 秒，过短会把慢通道误报成离线。
CONNECTIVITY_CACHE_SECONDS = min(300.0, max(5.0, _float("CONNECTIVITY_CACHE_SECONDS", 20.0)))
CONNECTIVITY_TIMEOUT_SECONDS = min(30.0, max(1.0, _float("CONNECTIVITY_TIMEOUT_SECONDS", 8.0)))
STARTUP_SELF_CHECK_ENABLED = _bool("STARTUP_SELF_CHECK_ENABLED", True)
STARTUP_SELF_CHECK_NOTIFY = _bool("STARTUP_SELF_CHECK_NOTIFY", True)
# 低频记忆复盘：只在主动冒泡等自然开口的场景偶尔带一条旧事，避免每轮
# 都把长期记忆塞进上下文。关闭后不影响普通记忆检索。
MEMORY_REVIEW_ENABLED = _bool("MEMORY_REVIEW_ENABLED", True)
MEMORY_REVIEW_DAYS = max(1, min(90, _int("MEMORY_REVIEW_DAYS", 7)))
MEMORY_REVIEW_MIN_AGE_DAYS = max(0, min(365, _int("MEMORY_REVIEW_MIN_AGE_DAYS", 14)))

# 视觉模型输入限制（官方：像素预算 64 万、单图 1MB）
VISION_MAX_PIXELS = _int("VISION_MAX_PIXELS", 600000)
VISION_MAX_BYTES = _int("VISION_MAX_BYTES", 1048576)
VISION_MAX_IMAGES = _int("VISION_MAX_IMAGES", 4)
ASR_TIMEOUT = min(600.0, max(10.0, _float("ASR_TIMEOUT", 120)))
OCR_TESSERACT_CMD = _str("OCR_TESSERACT_CMD")

# --------------------------- 表情包 ---------------------------
# 用 os.pathsep(;) 分隔多个图库根目录，每个根目录下按 <标签>/<图片> 组织
MEME_DIRS_RAW = _str("MEME_DIRS")
MEME_MAX_PER_REPLY = _int("MEME_MAX_PER_REPLY", 1)

# --------------------------- 语音 ---------------------------
# 语音提供商：edge / mimo（预置音色）/ mimo_clone（授权录音克隆）。
# MiMo 失败或未配置 key 时，core/tts.py 默认自动回退 edge-tts。
TTS_PROVIDER = _str_or_default("TTS_PROVIDER", "edge").lower()
TTS_VOICE = _str_or_default("TTS_VOICE", "zh-CN-XiaoxiaoNeural")
TTS_RATE = _str_or_default("TTS_RATE", "+8%")
TTS_VOLUME = _str_or_default("TTS_VOLUME", "+0%")
TTS_MAX_CHARS = _int("TTS_MAX_CHARS", 300)
VOICE_ALWAYS = _bool("VOICE_ALWAYS", False)
TTS_FALLBACK = _bool("TTS_FALLBACK", True)
MIMO_API_KEY = _str("MIMO_API_KEY")
MIMO_TTS_BASE_URL = _str_or_default(
    "MIMO_TTS_BASE_URL", "https://api.xiaomimimo.com/v1").rstrip("/")
MIMO_TTS_MODEL = _str_or_default("MIMO_TTS_MODEL", "mimo-v2.5-tts")
MIMO_TTS_VOICE = _str_or_default("MIMO_TTS_VOICE", "冰糖")
MIMO_TTS_STYLE = _str_or_default(
    "MIMO_TTS_STYLE",
    "自然、亲切、像熟人聊天；语气有一点情绪变化，不要播报腔，不要夸张。",
)
MIMO_TTS_TIMEOUT = max(5.0, _float("MIMO_TTS_TIMEOUT", 60.0))

# --------------------------- 读网页 / 搜图 ---------------------------
# 丢链接过来，它抓正文并用 DeepSeek 总结
WEB_SUMMARY_ENABLED = _bool("WEB_SUMMARY_ENABLED", True)
# 总结长度上限（字符）
WEB_SUMMARY_CHARS = _int("WEB_SUMMARY_CHARS", 400)
# 搜图（Bing 图片搜索，免 key）
PIC_SEARCH_ENABLED = _bool("PIC_SEARCH_ENABLED", True)

# --------------------------- 每日定时（早报 / 睡前 / 预警）---------------------------
DAILY_BRIEF_ENABLED = _bool("DAILY_BRIEF_ENABLED", True)
DAILY_BRIEF_TIME = _str("DAILY_BRIEF_TIME", "07:30")
SLEEP_REMIND_ENABLED = _bool("SLEEP_REMIND_ENABLED", True)
SLEEP_REMIND_TIME = _str("SLEEP_REMIND_TIME", "23:00")
WEATHER_ALERT_ENABLED = _bool("WEATHER_ALERT_ENABLED", True)
WEATHER_ALERT_HOUR = _int("WEATHER_ALERT_HOUR", 7)
WEATHER_ALERT_RAIN = _int("WEATHER_ALERT_RAIN", 70)
WEATHER_ALERT_TEMP_DROP = _float("WEATHER_ALERT_TEMP_DROP", 8)
# 早报/睡前发给谁；留空则用 PROACTIVE_USERS。可写 private:QQ号 或 group:群号
DAILY_TARGETS = [x.strip() for x in _str("DAILY_TARGETS").split(",") if x.strip()]

# --------------------------- 时间与天气 ---------------------------
# 把「现在几点、今天星期几、你今天的课」写进系统提示词
CLOCK_ENABLED = _bool("CLOCK_ENABLED", True)
# 天气（open-meteo，免 key）；城市名填中文即可
WEATHER_ENABLED = _bool("WEATHER_ENABLED", True)
WEATHER_CITY = _str_or_default("WEATHER_CITY", "成都")
# 城市名认不出来时（区级地名接口经常没有）直接填经纬度，填了就不走 geocoding
WEATHER_LAT = _float("WEATHER_LAT", 0.0)
WEATHER_LON = _float("WEATHER_LON", 0.0)
WEATHER_CACHE_MIN = _int("WEATHER_CACHE_MIN", 30)

# --------------------------- 对话日志（持久化 + 自动压缩）---------------------------
# 对话落盘，重启不丢；发给模型时只带最近 N 轮，太老的压缩成摘要
CHATLOG_ENABLED = _bool("CHATLOG_ENABLED", True)
# 每次发给模型的最近轮数（一轮 = 一问一答）
# 兼容旧环境变量；实际读取统一走 MAX_HISTORY，控制台的旋钮不再失效。
CHATLOG_SEND_TURNS = MAX_HISTORY
# 落盘积到多少条就压缩一次
CHATLOG_COMPACT_AT = _int("CHATLOG_COMPACT_AT", 60)
# 压缩后磁盘上保留的原始条数
CHATLOG_KEEP = _int("CHATLOG_KEEP", 30)

# --------------------------- 长期记忆 ---------------------------
# 把值得记住的事存下来，下次聊天自动带上（重启、清空对话都还在）
MEMORY_ENABLED = _bool("MEMORY_ENABLED", True)
# 每次最多注入几条
MEMORY_MAX_INJECT = _int("MEMORY_MAX_INJECT", 8)
# 注入的字符预算（日记条目很长，光按条数取会撑爆提示词）
MEMORY_INJECT_CHARS = _int("MEMORY_INJECT_CHARS", 1500)
# 单个会话最多存多少条
MEMORY_MAX_FACTS = _int("MEMORY_MAX_FACTS", 500)
# 允许模型自己用 [记住: xxx] 记东西
MEMORY_AUTO = _bool("MEMORY_AUTO", True)
# 黑话学习要求 JSON 正文，但 reasoning 模型会先消耗 max_tokens；4500 在长批次
# 上仍可能把正文挤空，默认给到 8000，仍可用 .env 下调。
CULTURE_MAX_TOKENS = max(1200, min(8000, _int("CULTURE_MAX_TOKENS", 8000)))
# 单条长度上限：普通事实 / 日记条目（整理时 AI 合成的长文）
MEMORY_MAX_CHARS = _int("MEMORY_MAX_CHARS", 400)
MEMORY_DIARY_MAX_CHARS = _int("MEMORY_DIARY_MAX_CHARS", 2000)
# 整理（把零散事实用 AI 合成日记）：
#   攒够这么多条旧事实就提示可以整理
MEMORY_CONSOLIDATE_AT = _int("MEMORY_CONSOLIDATE_AT", 20)
#   整理时最近这几条原样留着（还在聊的事，原样更准）
MEMORY_CONSOLIDATE_KEEP = _int("MEMORY_CONSOLIDATE_KEEP", 12)
#   每次整理最多消耗几条旧事实（控制一次 AI 调用的成本）
MEMORY_CONSOLIDATE_BATCH = _int("MEMORY_CONSOLIDATE_BATCH", 60)
#   每天自动整理一次（00:00-23:59 的哪个时刻；空 = 不自动）
MEMORY_CONSOLIDATE_TIME = _str("MEMORY_CONSOLIDATE_TIME", "04:30")

# --------------------------- 群聊接话策略 ---------------------------
# 群聊免@ 时不要每句都回，按评分挑着接（被 @ 或叫名字时必回）
GROUP_SELECTIVE = _bool("GROUP_SELECTIVE", True)
# 群聊的**对话上下文**是否按人分开。
# 以前全群共用一个上下文：A 和 B 在同一个群跟机器人说话，机器人当成同一个人在聊
# （「你是谁」会串台）。默认按人分；想回到「全群一条线」就设 false。
GROUP_HISTORY_PER_USER = _bool("GROUP_HISTORY_PER_USER", True)
# 群聊时间线只取最近多少条，避免群越活跃提示词无限膨胀。
GROUP_TIMELINE = _int("GROUP_TIMELINE", 16)
# 群聊里的**长期记忆**是否也按人分开。
# 默认 false：群里记的事全群共用（跟以前完全一样）。设成 true 就变成
# 「每个人在群里各记各的」；读的时候仍然会把群公共池一起带上，老记忆不会丢。
GROUP_MEMORY_PER_USER = _bool("GROUP_MEMORY_PER_USER", False)
# 要不要告诉模型「现在是谁在跟你说话」（群聊里很有用）
TELL_SPEAKER = _bool("TELL_SPEAKER", True)
# 机器人相关触发词（逗号分隔）；机器人当前昵称会自动生效，不用写这里
GROUP_BOT_NAMES = [x.strip() for x in _str("GROUP_BOT_NAMES").split(",") if x.strip()]
# 群里其他机器人的 QQ 号。它们的消息可以进入时间线供参考，但不应触发
# 本机器人的命令或普通聊天；如果明确 @ 本机器人，仍然允许回复。
GROUP_BOT_QQS = [x.strip() for x in _str("GROUP_BOT_QQS").split(",") if x.strip()]
# 其他机器人昵称（没有 @ 时也能拦住“Lumi 给我算一卦”这类消息）。
GROUP_OTHER_BOT_NAMES = [x.strip() for x in _str("GROUP_OTHER_BOT_NAMES").split(",") if x.strip()]
# @别人时，消息命中这些词会继续交给机器人判断，而不是直接跳过。
GROUP_RELEVANCE_WORDS = [x.strip() for x in _str("GROUP_RELEVANCE_WORDS").split(",") if x.strip()]
# 群聊语义接话判断：只在没有明确 @ 本机器人、但消息可能与本机器人有关时调用。
SOCIAL_JUDGE_ENABLED = _bool("SOCIAL_JUDGE_ENABLED", True)

# --------------------------- 主动冒泡 ---------------------------
# 让机器人像网友一样，在空闲时间随机找你搭话 / 在指定群里冒泡
PROACTIVE_ENABLED = _bool("PROACTIVE_ENABLED", True)
# 私聊白名单（QQ 号，逗号分隔）与群白名单（群号）
PROACTIVE_USERS = [x.strip() for x in _str("PROACTIVE_USERS").split(",") if x.strip()]
PROACTIVE_GROUPS = [x.strip() for x in _str("PROACTIVE_GROUPS").split(",") if x.strip()]
# 静默时段：这段时间内绝不主动发（用户要求「晚上12点后就不用发了」）
PROACTIVE_QUIET = _str_or_default("PROACTIVE_QUIET", "00:00-08:00")
# 私聊冒泡的随机间隔（分钟）
PROACTIVE_MIN_MINUTES = _float("PROACTIVE_MIN_MINUTES", 90)
PROACTIVE_MAX_MINUTES = _float("PROACTIVE_MAX_MINUTES", 240)
# 群冒泡的随机间隔（分钟），默认更保守
PROACTIVE_GROUP_MIN_MINUTES = _float("PROACTIVE_GROUP_MIN_MINUTES", 180)
PROACTIVE_GROUP_MAX_MINUTES = _float("PROACTIVE_GROUP_MAX_MINUTES", 480)
# 刚聊完多久之内不冒泡（分钟）
PROACTIVE_SKIP_AFTER_CHAT_MIN = _float("PROACTIVE_SKIP_AFTER_CHAT_MIN", 30)
# 被拉进新群时，是否自动把它加进冒泡名单
PROACTIVE_AUTO_JOIN = _bool("PROACTIVE_AUTO_JOIN", False)

# --------------------------- 管理员 ---------------------------
# 逗号分隔的 QQ 号，只有这些人能用管理指令（改昵称/换头像/改人设等）
BOT_ADMINS = {x.strip() for x in _str("BOT_ADMINS").split(",") if x.strip()}

# 转给 DSH 时，单个附件最大字节数（超过只提示不下载）
FILE_MAX_BYTES = _int("FILE_MAX_BYTES", 20 * 1024 * 1024)

# --------------------------- DSH 桥接 ---------------------------
DSH_ENABLED = _bool("DSH_ENABLED", True)
DSH_BASE_URL = _str_or_default("DSH_BASE_URL", "http://127.0.0.1:3080")
DSH_TRIGGERS = [w for w in _str("DSH_TRIGGERS", "问dsh,叫dsh,问问dsh,dsh,ds,/ds").split(",") if w]
DSH_TIMEOUT = _float("DSH_TIMEOUT", 1800)
# DSH 干活期间，每隔多少秒往 QQ 发一条「还在做」的进度
DSH_PROGRESS_INTERVAL = _float("DSH_PROGRESS_INTERVAL", 90)
# 最多发多少条进度，避免长任务刷屏
DSH_PROGRESS_MAX = _int("DSH_PROGRESS_MAX", 20)
# 带触发词但没看到附件时，等几秒看用户是不是紧跟着发文件（QQ 会拆消息）
DSH_ATTACH_WAIT = _float("DSH_ATTACH_WAIT", 10)
# DSH 会话的工作目录（agent 在这里干活）
DSH_CWD = _str_or_default("DSH_CWD", str(PROJECT_ROOT.parent))

# --------------------------- TeleAgent 桥接 ---------------------------
# 用户机器上那个「星辰超级智能体」桌面版（TeleAgent）。它在本机跑一个
# OpenCode 兼容的 HTTP 服务（默认 127.0.0.1:4397），走 local-v1 签名鉴权。
# ⚠️ 签名密钥只存在于**进程环境变量**里、而且它一重启就换（scheduler/OpenCode
# 客户端会把自己的环境擦掉，只有 im-service 那个进程留着），所以运行时靠
# psutil 从它进程里现读；也可以在控制台手填覆盖（见 TELEAGENT_SESSION_KEY）。
TELEAGENT_ENABLED = _bool("TELEAGENT_ENABLED", True)
TELEAGENT_BASE_URL = _str("TELEAGENT_BASE_URL", "http://127.0.0.1:4397")
TELEAGENT_TRIGGERS = [w for w in _str(
    "TELEAGENT_TRIGGERS", "问agent,叫agent,问问agent,agent,ag,/agent").split(",") if w]
TELEAGENT_TIMEOUT = _float("TELEAGENT_TIMEOUT", 1800)
# 干活期间每隔多少秒往 QQ 发一条「还在做」
TELEAGENT_PROGRESS_INTERVAL = _float("TELEAGENT_PROGRESS_INTERVAL", 90)
TELEAGENT_PROGRESS_MAX = _int("TELEAGENT_PROGRESS_MAX", 20)
# 带触发词但没看到附件时，等几秒看用户是不是紧跟着发文件（QQ 会拆消息）
TELEAGENT_ATTACH_WAIT = _float("TELEAGENT_ATTACH_WAIT", 10)
# agent 的工作目录（留空 = 用它自己的默认工作空间）
TELEAGENT_CWD = _str("TELEAGENT_CWD", "")
# 默认模型，写成 "厂商/模型"（如 NewApi/chat-pro）。留空 = 用它自己的默认。
TELEAGENT_MODEL = _str("TELEAGENT_MODEL", "")
# 手填签名密钥（留空 = 自动从 im-service 进程环境里读）
TELEAGENT_SESSION_KEY = _str("TELEAGENT_SESSION_KEY", "")

# --------------------------- 本机 Codex 桥接 ---------------------------
# 走本机已登录的 Codex app-server，不走 OpenAI API Key，也不模拟桌面窗口。
CODEX_ENABLED = _bool("CODEX_ENABLED", True)
CODEX_EXECUTABLE = _str("CODEX_EXECUTABLE", "")
CODEX_HOME = _str_or_default("CODEX_HOME", str(Path.home() / ".codex"))
CODEX_TRIGGERS = [w for w in _str(
    "CODEX_TRIGGERS", "问codex,叫codex,问问codex,codex,/codex").split(",") if w]
CODEX_TIMEOUT = _float("CODEX_TIMEOUT", 1800)
# 带触发词但附件可能晚几秒到时，等待多长时间再把附件并入本轮。
CODEX_ATTACH_WAIT = _float("CODEX_ATTACH_WAIT", 10)
CODEX_CWD = _str_or_default("CODEX_CWD", str(PROJECT_ROOT))
CODEX_MODEL = _str("CODEX_MODEL", "")
# read-only 最安全；需要让 Codex 改项目时，在控制台改成 workspace-write。
CODEX_SANDBOX = _str_or_default("CODEX_SANDBOX", "read-only")

# --------------------------- QQ 消息排版 ---------------------------
# 发到 QQ 前把 Markdown 改写成纯文本（表格拆成一行一条、去掉 ** 和 # 等符号）
QQ_PLAIN_FORMAT = _bool("QQ_PLAIN_FORMAT", True)
