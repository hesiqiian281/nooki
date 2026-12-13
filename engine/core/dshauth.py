"""DSH 0.1.5+ 的 /api 需要鉴权 —— 这里负责签一个合法的会话 cookie。

新版机制（读 dsh-client-connection 源码得到）：
1. DSH 启动时打印一次性地址 http://host/?token=<launchToken>
2. 浏览器访问那个地址 → 服务端下发一个 HMAC 签名的 cookie：
       dsh-auth-<b64url(sha256(authority))> = v1.<b64url(json)>.<b64url(hmac)>
   payload = {version:1, authority, issuedAt, expiresAt}
3. 之后 /api/* 靠这个 cookie 认人

签名用的 secret 持久化在 ~/.dsh/.credentials.yaml 的
records["client-connection/browser-session"].payload.secret，所以：
**我们不是浏览器也能自己签一个** —— 不用重启 DSH，也不用去抓那个一次性 token。
"""
import base64
import hashlib
import hmac
import json
import re
import time
from pathlib import Path

from nonebot.log import logger

CRED_FILE = Path.home() / ".dsh" / ".credentials.yaml"
COOKIE_PREFIX = "dsh-auth-"
PAYLOAD_VERSION = 1
MAX_AGE_MS = 30 * 24 * 3600 * 1000  # 30 天，和默认有效期一致

_cache: dict = {}


def _b64url(raw: bytes) -> str:
    return base64.b64encode(raw).decode().replace("+", "-").replace("/", "_").rstrip("=")


def _b64url_decode(text: str) -> bytes:
    s = (text or "").replace("-", "+").replace("_", "/")
    s += "=" * ((4 - len(s) % 4) % 4)
    return base64.b64decode(s)


def key_bytes(sec: str) -> bytes:
    """密钥是 base64url 编码的 32 字节，要先解码再当 HMAC key。

    （源码里的 canonicalSecret：decodeBase64Url(value) 且 byteLength === 32）
    """
    try:
        raw = _b64url_decode(sec)
        if len(raw) == 32:
            return raw
    except Exception:
        pass
    return (sec or "").encode()


def secret() -> str:
    """从 credential 文件里读签名密钥（每次读，DSH 换了也能跟上）。"""
    try:
        text = CRED_FILE.read_text(encoding="utf-8")
    except OSError as e:
        logger.warning("读不到 {}: {}", CRED_FILE, e)
        return ""
    i = text.find("client-connection/browser-session:")
    if i < 0:
        return ""
    m = re.search(r"secret:\s*([A-Za-z0-9_\-]+)", text[i:])
    return m.group(1) if m else ""


def authority_of(base_url: str) -> str:
    """把 http://127.0.0.1:3080 变成 Host 头里的 127.0.0.1:3080。"""
    a = re.sub(r"^https?://", "", (base_url or "").strip()).rstrip("/").split("/")[0]
    return a


def cookie_name(authority: str) -> str:
    return COOKIE_PREFIX + _b64url(hashlib.sha256(authority.encode()).digest())


def make_cookie(authority: str, sec: str, days: int = 30) -> str:
    now_ms = int(time.time() * 1000)
    payload = {
        "version": PAYLOAD_VERSION,
        "authority": authority,
        "issuedAt": now_ms,
        "expiresAt": now_ms + days * 24 * 3600 * 1000,
    }
    body = _b64url(json.dumps(payload, separators=(",", ":")).encode())
    sig = hmac.new(key_bytes(sec), body.encode(), hashlib.sha256).digest()
    return "v1." + body + "." + _b64url(sig)


def headers(base_url: str) -> dict:
    """给 httpx 用的鉴权头；拿不到密钥就返回空（老版本 DSH 不需要）。"""
    authority = authority_of(base_url)
    hit = _cache.get(authority)
    if hit and hit[0] > time.time() + 3600:
        return hit[1]
    sec = secret()
    if not sec:
        return {}
    value = cookie_name(authority) + "=" + make_cookie(authority, sec)
    h = {"Cookie": value}
    _cache[authority] = (time.time() + MAX_AGE_MS / 1000 - 3600, h)
    logger.debug("已为 DSH {} 生成会话 cookie", authority)
    return h


def forget() -> None:
    """DSH 换了 secret 或重启后调用，下次重新签。"""
    _cache.clear()
