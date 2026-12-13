"""控制台的管理员账号与登录会话（2026-09-15 新增）。

**为什么需要**：以前控制台是「打开就能改」—— `/console` 没任何鉴权，
谁连得上 8080 就能改 Key、删记忆、重启机器人。而 `.env` 里的 `BOT_ADMINS`
只管 **QQ 里的管理员指令**（`core/access.py` / `plugins/admin.py`），
跟网页这边完全是两回事 —— 所以「配了管理员」不等于「控制台安全」。

这里给网页加一层：**第一个打开控制台的人创建管理员，之后必须登录**。

设计取舍（都写清楚，免得以后被"顺手改坏"）：
- **不引第三方库**：`bcrypt` / `argon2` / `passlib` 都没装，也不值得为一个账号装。
  用标准库 `hashlib.pbkdf2_hmac('sha256', ...)` + 每账号随机盐（20 万次迭代），
  比对用 `hmac.compare_digest`（常量时间，防计时侧信道）。
- **会话是签名的、无状态的**：Cookie 里放 `用户名|过期时间` + HMAC 签名，
  服务端不存表。签名密钥在 `data/console_secret.key`（首次自动生成，权限 600）。
  好处是重启不丢登录态、也不用维护会话表；代价是**改不了单个会话**——
  真要踢人就把密钥文件删了（所有人重新登录）。
- **只支持一个管理员**：这是个单人自用的控制台，多账号会带来"谁改了什么"
  的复杂度。重复初始化一律拒绝（除非显式 `force=True`）。

⚠️ 这层只保护**网页控制台**。QQ 那边的鉴权逻辑一行没动。
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import os
import secrets
import threading
import time

from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "admins.json"          # 账号（只存哈希，绝不存明文密码）
SECRET_FILE = config.DATA_DIR / "console_secret.key"
COOKIE = "console_session"

_ITERS = 200_000                 # PBKDF2 迭代次数（OWASP 对 SHA256 的建议量级）
_SALT_BYTES = 16
_USER_MIN, _USER_MAX = 3, 32
_PW_MIN = 8
_QQ_LEN = (5, 12)                # QQ 号位数（现在有 11、12 位的号，别写死 10）

_cache: dict | None = None
_secret: str | None = None
_login_lock = threading.Lock()
_login_failures: dict[str, list[float]] = {}
_LOGIN_WINDOW = 5 * 60
_LOGIN_MAX_FAILURES = 5
_LOGIN_BLOCK = 30


# ---------------------------------------------------------------- 存取

def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {})
        _cache = raw if isinstance(raw, dict) else {}
        _cache.setdefault("admins", [])
    return _cache


def _save() -> None:
    try:
        FILE.parent.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, _load(), indent=1)
    except Exception as e:  # noqa: BLE001
        logger.warning("管理员账号写不进去: {}", e)


def reload() -> None:
    global _cache, _secret
    _cache = None
    _secret = None
    with _login_lock:
        _login_failures.clear()


def login_allowed(client_key: str) -> tuple[bool, int]:
    """Return whether a login attempt may run and the remaining block seconds.

    This is deliberately an in-memory throttle: the console is a local admin
    surface, and persisting failed attempts would create unnecessary state and
    could lock the owner out after a crash/restart.
    """
    now = time.monotonic()
    key = str(client_key or "unknown")
    with _login_lock:
        recent = [t for t in _login_failures.get(key, [])
                  if now - t < _LOGIN_WINDOW]
        _login_failures[key] = recent
        if len(recent) < _LOGIN_MAX_FAILURES:
            return True, 0
        wait = max(0, int(_LOGIN_BLOCK - (now - recent[-1])))
        return wait <= 0, wait


def record_login_failure(client_key: str) -> None:
    now = time.monotonic()
    key = str(client_key or "unknown")
    with _login_lock:
        recent = [t for t in _login_failures.get(key, [])
                  if now - t < _LOGIN_WINDOW]
        recent.append(now)
        _login_failures[key] = recent[-(_LOGIN_MAX_FAILURES + 1):]


def clear_login_failures(client_key: str) -> None:
    with _login_lock:
        _login_failures.pop(str(client_key or "unknown"), None)


def _key() -> str:
    """签 Cookie 用的密钥（没有就现生成一个）。"""
    global _secret
    if _secret:
        return _secret
    try:
        _secret = SECRET_FILE.read_text(encoding="utf-8").strip()
    except OSError:
        _secret = ""
    if not _secret:
        _secret = secrets.token_hex(32)
        try:
            SECRET_FILE.parent.mkdir(parents=True, exist_ok=True)
            SECRET_FILE.write_text(_secret, encoding="utf-8")
            try:                                  # Windows 上 chmod 意义有限，尽力而为
                os.chmod(SECRET_FILE, 0o600)
            except OSError:
                pass
        except OSError as e:  # noqa: BLE001
            logger.warning("写控制台签名密钥失败（登录态会每次重启都掉）: {}", e)
    return _secret


def _hash(pw: str, salt: str) -> str:
    return hashlib.pbkdf2_hmac("sha256", pw.encode("utf-8"), bytes.fromhex(salt),
                               _ITERS).hex()


# ---------------------------------------------------------------- 校验

def validate_username(name: str) -> str:
    """返回错误原因；空串表示通过。"""
    n = str(name or "").strip()
    if not n:
        return "用户名不能为空"
    if not (_USER_MIN <= len(n) <= _USER_MAX):
        return "用户名要 " + str(_USER_MIN) + "-" + str(_USER_MAX) + " 个字符"
    if not all(c.isalnum() or c in "-_." for c in n):
        return "用户名只能用字母、数字、- _ ."
    return ""


def validate_password(pw: str) -> str:
    p = str(pw or "")
    if len(p) < _PW_MIN:
        return "密码至少 " + str(_PW_MIN) + " 位"
    if not any(c.isalpha() for c in p) or not any(c.isdigit() for c in p):
        return "密码要同时含字母和数字（纯数字太容易撞）"
    return ""


def validate_qq(qq: str, *, required: bool = False) -> str:
    q = str(qq or "").strip()
    if not q:
        return "QQ 号不能为空（要写进 .env 的 BOT_ADMINS）" if required else ""
    if not q.isdigit():
        return "QQ 号只能是数字"
    if not (_QQ_LEN[0] <= len(q) <= _QQ_LEN[1]):
        return "QQ 号一般是 " + str(_QQ_LEN[0]) + "-" + str(_QQ_LEN[1]) + " 位数字"
    return ""


# ---------------------------------------------------------------- 初始化

def has_admin() -> bool:
    return bool(_load()["admins"])


def create_admin(username: str, password: str, qq: str = "", *,
                 force: bool = False) -> tuple[bool, str, dict | None]:
    """建管理员。(成功?, 人话原因, 账号信息)

    已经初始化过就拒绝 —— 否则任何人趁控制台还没人管就能给自己开个号
    （这是"重复初始化防护"的全部意义）。
    """
    if has_admin() and not force:
        return False, "已经初始化过了（要重设请删掉 data/admins.json 再重启）", None
    for err in (validate_username(username), validate_password(password),
                validate_qq(qq, required=True)):
        if err:
            return False, err, None
    name = str(username).strip()
    d = _load()
    if any(str(a.get("user") or "") == name for a in d["admins"]) and not force:
        return False, "这个用户名已经有了", None
    salt = secrets.token_hex(_SALT_BYTES)
    acc = {"user": name, "salt": salt, "hash": _hash(str(password), salt),
           "qq": str(qq).strip(), "iters": _ITERS,
           "created": time.strftime("%Y-%m-%d %H:%M:%S")}
    if force:
        d["admins"] = [a for a in d["admins"] if str(a.get("user") or "") != name]
    d["admins"].append(acc)
    _save()
    merged = _merge_bot_admin(acc["qq"])
    logger.info("控制台管理员已创建：{}（QQ {}）", name, acc["qq"] or "-")
    return True, "已创建" + (("，并把 QQ 写进了 BOT_ADMINS") if merged else ""), acc


def _merge_bot_admin(qq: str) -> bool:
    """把 QQ 号并进 .env 的 BOT_ADMINS（**保留原有值**，去重，不覆盖）。

    顺手做是因为用户说的就是"系统没法配管理员" —— 光建网页账号，
    QQ 里的管理员指令还是没人能用。
    """
    if not qq:
        return False
    try:
        from . import envfile
    except Exception:  # noqa: BLE001
        return False
    cur = {x.strip() for x in str(envfile.values().get("BOT_ADMINS") or "").split(",")
           if x.strip()}
    if qq in cur:
        return False
    cur.add(qq)
    envfile.write({"BOT_ADMINS": ",".join(sorted(cur))})
    try:
        config.reload()               # 让 config.BOT_ADMINS 立刻生效，不用重启
    except Exception as e:  # noqa: BLE001
        logger.warning("重载配置失败（重启后生效）: {}", e)
    return True


# ---------------------------------------------------------------- 登录

def verify(username: str, password: str) -> bool:
    """比对密码。用户不存在时也走一次哈希计算，别让"有没有这个号"从耗时上看出来。"""
    name = str(username or "").strip()
    acc = next((a for a in _load()["admins"] if str(a.get("user") or "") == name), None)
    if acc is None:
        _hash(str(password or ""), "00" * _SALT_BYTES)
        return False
    want = str(acc.get("hash") or "")
    got = _hash(str(password or ""), str(acc.get("salt") or ""))
    return bool(want) and hmac.compare_digest(want, got)


def issue(username: str, hours: float | None = None) -> str:
    """签一个会话串（放 Cookie 里）。"""
    hrs = float(os.getenv("CONSOLE_SESSION_HOURS") or 12) if hours is None else hours
    exp = int(time.time() + max(1.0, hrs) * 3600)
    payload = base64.urlsafe_b64encode(
        (str(username) + "|" + str(exp)).encode("utf-8")).decode()
    sig = hmac.new(_key().encode("utf-8"), payload.encode("utf-8"),
                   hashlib.sha256).hexdigest()
    return payload + "." + sig


def check(token: str) -> str:
    """验签并返回用户名；无效/过期返回空串。"""
    raw = str(token or "")
    if "." not in raw:
        return ""
    payload, _, sig = raw.rpartition(".")
    if not hmac.compare_digest(
            hmac.new(_key().encode("utf-8"), payload.encode("utf-8"),
                     hashlib.sha256).hexdigest(), sig):
        return ""
    try:
        name, exp = base64.urlsafe_b64decode(payload.encode()).decode("utf-8").split("|")
    except Exception:  # noqa: BLE001
        return ""
    try:
        if int(exp) < time.time():
            return ""
    except ValueError:
        return ""
    known = {str(a.get("user") or "") for a in _load()["admins"]}
    return name if name in known else ""


def desktop_authorized(authorization: str) -> bool:
    """Validate the per-launch bearer token used by the trusted desktop shell.

    The desktop app embeds this console in a ``file://`` page. Chromium may
    reject the console's third-party session cookie even after a successful
    login, so the Electron main process adds this token only to same-app,
    loopback console API requests. It is regenerated whenever the app starts.
    """
    expected = str(os.getenv("DESKTOP_APP_TOKEN") or "")
    supplied = str(authorization or "")
    scheme, separator, token = supplied.partition(" ")
    if not (expected and separator and scheme.lower() == "bearer" and token):
        return False
    return hmac.compare_digest(token.encode("utf-8"), expected.encode("utf-8"))


def names() -> list:
    return [str(a.get("user") or "") for a in _load()["admins"]]


def info() -> dict:
    """给前端看的状态：要不要初始化、现在登录了没。"""
    return {"setup_required": not has_admin()}
