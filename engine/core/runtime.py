"""运行时可改的设置：在 QQ 里改、立刻生效、重启不丢。

存在的意义：像「群聊要不要 @ 机器人」这种开关，改 .env 再重启太重，
用户希望直接在 QQ 里一句话切掉。这类设置存到 data/runtime.json，
读取时优先用它，没有就回落到 .env 的配置。
"""
import os
import threading

from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "runtime.json"
_cache: dict | None = None
_LOCK = threading.RLock()
_SETTING_SPECS: dict[str, tuple[str, object]] = {}


def register_feature_settings(feature_name: str, settings) -> None:
    """登记 runtime_key 对应的 Setting，供 core 消费端复用同一套 .env 规则。"""
    name = str(feature_name or "").strip()
    if not name:
        return
    for key, (owner, _) in list(_SETTING_SPECS.items()):
        if owner == name:
            _SETTING_SPECS.pop(key, None)
    for setting in settings or ():
        key = str(getattr(setting, "runtime_key", "") or "").strip()
        if not key:
            continue
        previous = _SETTING_SPECS.get(key)
        if previous and previous[0] != name:
            logger.warning("runtime_key 重复声明：{}（{} / {}），保留先注册项",
                           key, previous[0], name)
            continue
        _SETTING_SPECS[key] = (name, setting)


def reload() -> None:
    """备份恢复后重新读取运行时开关。"""
    global _cache
    _cache = None


def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {})
        _cache = raw if isinstance(raw, dict) else {}
    return _cache


# ⚠️ 只认**明确的布尔字面量**。"on"/"off"/"开"/"关" 这些**不能**转成布尔 ——
# 它们是别的设置的正经取值（比如关系页脚 footer=off/changed/always）。
# 之前图省事把它们也转了，结果 `False or "always"` 又把页脚变回 always（测试当场抓住）。
_TRUE = {"true", "yes"}
_FALSE = {"false", "no"}


def normalize(v):
    """把存在 JSON 里的值转成该有的类型。

    ⚠️ 老版本往 runtime.json 里写过**字符串** "True"/"False"，
    而 Python 里 `bool("False") is True` —— 也就是说"关掉"的开关读出来是**开着**的，
    静默反过来。所以读的时候统一归一化：布尔串→布尔、数字串→数字、其余原样。
    """
    if isinstance(v, str):
        s = v.strip()
        low = s.lower()
        if low in _TRUE:
            return True
        if low in _FALSE:
            return False
        try:
            f = float(s)
            return int(f) if f.is_integer() else f
        except ValueError:
            return v
    return v


def get(key: str, default=None):
    """取运行时值；没设过就返回 default。"""
    v = _load().get(key)
    return default if v is None else normalize(v)


def get_with_env(key: str, env: str, default=None):
    """实时取值，和 `feature.Setting` **同一套语义**：runtime 覆盖 → 环境变量 → 默认值。

    ⚠️ 为什么要它（踩过）：`relation._init()` 以前直接 `runtime.get(rk, 0)`，
    于是「在 .env 里写 RELATION_INIT_AFFECTION=45」**永远不生效** ——
    因为 `Setting` 只在**控制台/QQ 改过**之后才往 runtime.json 写值，没改过就一直是
    默认值。凡是「既在控制台的 Setting 里、又被 core 自己读」的配置，
    都必须走这里，否则 .env 那一路是死的（界面上写着能配，实际没用）。
    """
    v = _load().get(key)
    if v is not None:
        return normalize(v)
    if env:
        raw = os.getenv(env)
        if raw is not None and raw.strip() != "":
            return normalize(raw.strip())
    return default


def get_setting(key: str, default=None):
    """按功能声明读取设置：runtime 覆盖 > Setting 对应环境变量 > 调用方默认值。

    未登记的 key 保持 ``get`` 原语义，便于逐步迁移和兼容不属于 Setting 的状态。
    """
    spec = _SETTING_SPECS.get(str(key or "").strip())
    if spec is None:
        return get(key, default)
    feature_name, setting = spec
    return setting.read(feature_name, default=default)


def put(key: str, value) -> bool:
    global _cache
    with _LOCK:
        d = dict(_load())
        d[key] = value
        try:
            config.DATA_DIR.mkdir(parents=True, exist_ok=True)
            jsonstore.dump(FILE, d, indent=2)
        except Exception as e:
            logger.warning("运行时设置保存失败: {}", e)
            return False
        _cache = d
    try:
        # API key/token 不能写进日志。draw_keys 是一个按厂商保存 key 的字典，
        # key 名里也会命中这个判断，所以整个值统一打码。
        sensitive = any(x in str(key).lower() for x in ("key", "token", "secret", "password"))
        shown = "<redacted>" if sensitive else value
        logger.info("运行时设置已更新：{} = {}", key, shown)
    except Exception:  # 日志格式错误不能回滚已经成功落盘的配置
        pass
    return True


def reset(key: str) -> bool:
    """清掉覆盖，回到 .env 的值。"""
    global _cache
    with _LOCK:
        d = dict(_load())
        if key not in d:
            return True
        d.pop(key)
        try:
            jsonstore.dump(FILE, d, indent=2)
        except Exception as e:
            logger.warning("运行时设置清空失败: {}", e)
            return False
        _cache = d
    return True


def group_need_at() -> bool:
    """群聊是否必须 @ 机器人才回复。"""
    v = _load().get("group_need_at")
    return bool(config.GROUP_NEED_AT if v is None else v)


def group_memory_per_user() -> bool:
    """群聊里的长期记忆是否按人分开（控制台能实时切）。"""
    v = _load().get("group_memory_per_user")
    return bool(getattr(config, "GROUP_MEMORY_PER_USER", False) if v is None else v)


def is_default(key: str) -> bool:
    return _load().get(key) is None
