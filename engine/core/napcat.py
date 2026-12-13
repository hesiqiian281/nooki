"""NapCat WebUI 客户端：在机器人进程里直接问 NapCat「QQ 登录了没 / 给我个二维码」。

为什么需要它：QQ 掉线时机器人这头没有连接，用户得去 NapCat 面板扫码。
以前控制台只能甩一个链接过去，那边还要再手输一次 token —— 太绕。
这里直接调它本机（127.0.0.1）的 WebUI 接口，控制台就能把二维码画在弹窗里。

⚠️ 接口没有公开文档，是从 napcat/napcat.mjs 里扒出来的（版本升级可能变），
   所以下面**每个字段都写得宽容**：拿不到就是拿不到，返回原因，绝不抛异常给页面。

  POST /api/auth/login            body {"hash": <token>}   → data.Credential（后面当 Bearer）
  POST /api/QQLogin/CheckLoginStatus                       → data.{isLogin,isOffline,qrcodeurl,loginError}
  POST /api/QQLogin/GetQQLoginQrcode                       → data.qrcode
  ALL  /api/QQLogin/GetQuickLoginList                      → 能一键登录的账号
  POST /api/QQLogin/SetQuickLogin   body {"uin": "..."}
  POST /api/OB11Config/GetConfig                           → data 就是 onebot11 配置本体
  POST /api/OB11Config/SetConfig    body {"config": "<JSON 字符串>"} → **热重载，不用重启**
统一响应：{"code":0,"data":...,"message":"success"}；code≠0 时看 message。

注意两点，都是踩过的：
- **必须 trust_env=False**：本机有代理时 httpx 会把 127.0.0.1 的请求也发给代理，
  表现为「明明 NapCat 没开/开着，接口一律 502 upstream connect failed」。
- **别让它拖慢控制台**：NapCat 没启动时连接会等到超时，所以超时压到 3 秒，
  并且失败也算正常结果（页面要显示"NapCat 没开"，不是转圈）。
"""
from __future__ import annotations

import hashlib
import io
import json
import os
import time
from pathlib import Path

import httpx

from core import config

_TIMEOUT = 3.0
# 同一个 Bearer 用 10 分钟：每次弹二维码都重新登录一次没必要，
# 而且 NapCat 的 /auth/login 有频率限制（配置里的 loginRate）。
_CRED_TTL = 600.0

_cred = {"value": "", "ts": 0.0}

# 反向 WS 客户端在 NapCat 配置里的名字（setup 和 README 都指着它）
REVERSE_NAME = "qq-deepseek-bot"
# 机器人本体认的那个路径，换端口时只换端口不换路径
REVERSE_PATH = "/onebot/v11/ws"


class NapCatError(Exception):
    """调 NapCat 失败（它没开、token 不对、返回看不懂……）。"""


def config_directory() -> Path:
    """NapCat 安装目录；桌面版显式关联现有安装，不复制或改写其配置。"""
    configured = str(os.getenv("NAPCAT_DIR") or "").strip()
    return Path(configured).expanduser() if configured else config.PROJECT_ROOT / "napcat"


def webui() -> tuple[str, str]:
    """(NapCat WebUI 地址, token) —— 从它的配置里读，读不到就用默认端口。"""
    base = "http://127.0.0.1:6099"
    token = ""
    try:
        cfg = config_directory() / "config" / "webui.json"
        d = json.loads(cfg.read_text(encoding="utf-8"))
        port = int(d.get("port") or 6099)
        base = "http://127.0.0.1:" + str(port)
        token = str(d.get("token") or "")
    except Exception:  # noqa: BLE001  配置文件不在/坏了都算「没配」
        pass
    return base, token


def login_url() -> str:
    """Return a credential-free fallback URL for the NapCat WebUI.

    The WebUI token must never enter a console/API response, renderer DOM, or
    browser history. The QR flow authenticates through the local NapCat API;
    the fallback panel can use NapCat's normal interactive login.
    """
    base, _token = webui()
    return base + "/webui/"


def _client() -> httpx.AsyncClient:
    from .chat_channels import qq_channel_enabled
    if not qq_channel_enabled():
        raise NapCatError("QQ 通道未启用；桌面聊天无需 NapCat")
    # trust_env=False：绕开系统代理（见文件头注释）
    return httpx.AsyncClient(timeout=_TIMEOUT, trust_env=False)


def _hash_token(token: str) -> str:
    """NapCat 的登录字段：sha256(token + ".napcat") 的十六进制。

    ⚠️ 不是把 token 原样发过去 —— 那样会一直得到「token is invalid」
    （它的网页前端就是这么算的：SHA256(t + ".napcat")）。
    """
    return hashlib.sha256((token + ".napcat").encode("utf-8")).hexdigest()


async def _login(c: httpx.AsyncClient) -> str:
    """用 webui.json 里的 token 换 Bearer（就是它返回的 Credential）。"""
    now = time.time()
    if _cred["value"] and now - _cred["ts"] < _CRED_TTL:
        return _cred["value"]
    base, token = webui()
    if not token:
        raise NapCatError("napcat/config/webui.json 里没有 token")
    try:
        r = await c.post(base + "/api/auth/login", json={"hash": _hash_token(token)})
    except Exception as e:  # noqa: BLE001
        raise NapCatError("连不上 NapCat（它是关着的吗）：" + str(e)[:120]) from e
    if r.status_code != 200:
        raise NapCatError("NapCat 返回 HTTP " + str(r.status_code))
    data = _data(r)
    cred = str(data.get("Credential") or data.get("credential") or "")
    if not cred:
        raise NapCatError("NapCat 没给登录凭证（" + str(_msg(r))[:80] + "）")
    _cred.update(value=cred, ts=now)
    return cred


def _data(r: httpx.Response) -> dict:
    """抠出 data 字段；拿不到就丢 NapCatError（页面要看到原因，不要 KeyError）。"""
    try:
        j = r.json()
    except Exception:  # noqa: BLE001
        raise NapCatError("NapCat 返回的不是 JSON") from None
    if not isinstance(j, dict):
        raise NapCatError("NapCat 返回的格式看不懂")
    code = j.get("code")
    if code not in (None, 0):
        raise NapCatError(str(j.get("message") or "NapCat 报错 " + str(code))[:160])
    d = j.get("data")
    return d if isinstance(d, dict) else {}


def _data_raw(r: httpx.Response):
    """同上，但 data **不是**字典时也要（账号列表就是一个数组）。"""
    try:
        j = r.json()
    except Exception:  # noqa: BLE001
        raise NapCatError("NapCat 返回的不是 JSON") from None
    if not isinstance(j, dict):
        raise NapCatError("NapCat 返回的格式看不懂")
    code = j.get("code")
    if code not in (None, 0):
        raise NapCatError(str(j.get("message") or "NapCat 报错 " + str(code))[:160])
    return j.get("data")


def _msg(r: httpx.Response) -> str:
    try:
        return str(r.json().get("message") or "")
    except Exception:  # noqa: BLE001
        return ""


def _unauthorized(r: httpx.Response) -> bool:
    """凭证失效的两种长相都要认：HTTP 401，或 HTTP 200 + code≠0 + 「Unauthorized」。

    实测 NapCat（这版）是后者：{"code":-1,"message":"Unauthorized"}、HTTP 200 ——
    只看状态码的话重试永远不会触发，用户就会在弹窗里看到裸的「Unauthorized」。
    """
    if r.status_code == 401:
        return True
    try:
        j = r.json()
    except Exception:  # noqa: BLE001
        return False
    return isinstance(j, dict) and (
        j.get("code") in (401, -1) or str(j.get("message") or "") == "Unauthorized"
    )


async def _call(path: str, payload: dict | None = None, raw: bool = False, *, retry_auth: bool = True) -> object:
    """调一个需要鉴权的接口，返回它的 data。

    raw=True 用于「data 本身不是字典」的接口（账号列表是个数组）——
    只认字典的话它会变成空字典，页面上的「一键登录」按钮就凭空消失了。
    """
    pick = _data_raw if raw else _data
    async with _client() as c:
        cred = await _login(c)
        try:
            r = await c.post(webui()[0] + path, json=payload or {},
                             headers={"Authorization": "Bearer " + cred})
        except Exception as e:  # noqa: BLE001
            raise NapCatError("调 NapCat 失败：" + str(e)[:120]) from e
        if _unauthorized(r) and retry_auth:      # 只读请求允许刷新凭证；配置写入绝不重发
            _cred["value"] = ""
            cred = await _login(c)
            r = await c.post(webui()[0] + path, json=payload or {},
                             headers={"Authorization": "Bearer " + cred})
        return pick(r)


async def status() -> dict:
    """QQ 现在登录了没 + 二维码地址。

    永远不抛异常：NapCat 没开、token 不对、接口变了，都变成 result.error 里的
    一句人话，前端照着显示就行。
    """
    from .chat_channels import qq_channel_enabled
    if not qq_channel_enabled():
        return {"ok": True, "enabled": False, "up": False, "is_login": False,
                "is_offline": False, "qrcode_url": "", "login_error": "",
                "error": "QQ 通道未启用；桌面聊天无需 NapCat", "webui": ""}
    out = {"ok": True, "up": False, "is_login": False, "is_offline": False,
           "qrcode_url": "", "login_error": "", "error": "", "webui": login_url()}
    try:
        d = await _call("/api/QQLogin/CheckLoginStatus")
    except NapCatError as e:
        out["error"] = str(e)
        return out
    out["up"] = True
    out["is_login"] = bool(d.get("isLogin"))
    out["is_offline"] = bool(d.get("isOffline"))
    out["qrcode_url"] = str(d.get("qrcodeurl") or d.get("qrcode") or "")
    out["login_error"] = str(d.get("loginError") or "")
    return out


def _expired(msg: str) -> bool:
    """NapCat 是不是在说「这个码过期了」。"""
    m = str(msg or "")
    return any(k in m for k in ("过期", "失效", "expired", "刷新"))


async def qrcode_png() -> tuple[bytes | None, str]:
    """把登录二维码画成 PNG。(图片, 出错原因) —— 成功时原因为空。

    NapCat 给的是**登录用的 URL**（不是图片），所以得自己编码成二维码。
    """
    try:
        st = await status()
    except Exception as e:  # noqa: BLE001  status 已经兜住了，这里只是再加一道保险
        return None, str(e)[:200]
    if st.get("error"):
        return None, st["error"]
    url = st.get("qrcode_url") or ""
    if not url or _expired(st.get("login_error")):
        # 二维码过期是常态（NapCat 自己就报「二维码已过期，请刷新」）。
        # 它有专门的刷新接口，刷完再要一次 —— 不然给用户的是一张扫不出来的旧码。
        try:
            await _call("/api/QQLogin/RefreshQRcode")
        except NapCatError:
            pass                       # 刷不动就算了，下面照旧拿现有的码
        st = await status()
        if st.get("error"):
            return None, st["error"]
        url = st.get("qrcode_url") or url
    if not url:
        try:                                   # 状态里没带就单独要一次
            d = await _call("/api/QQLogin/GetQQLoginQrcode")
            url = str(d.get("qrcode") or "")
        except NapCatError as e:
            return None, str(e)
    if not url:
        return None, ("NapCat 现在没有二维码（"
                      + (st.get("login_error") or "它可能已经登录了，或正在启动") + "）")
    try:
        import segno

        buf = io.BytesIO()
        segno.make(url, error="m").save(buf, kind="png", scale=8, border=2)
        return buf.getvalue(), ""
    except Exception as e:  # noqa: BLE001
        return None, "二维码生成失败（装了 segno 吗）：" + str(e)[:120]


async def quick_list() -> tuple[list[dict], str]:
    """NapCat 里存着的账号（能一键登录，不用扫码）。

    两个接口都试：`GetQuickLoginListNew` 带昵称（头像也有），但老版本没有；
    兜底用 `GetQuickLoginList` —— 它给的是**一串 QQ 号字符串**（不是对象），
    只认对象的话会解析出 0 个，页面上的「一键登录」按钮就凭空消失了。
    """
    items: list = []
    err = ""
    for path in ("/api/QQLogin/GetQuickLoginListNew", "/api/QQLogin/GetQuickLoginList"):
        try:
            d = await _call(path, raw=True)
        except NapCatError as e:
            err = str(e)
            continue
        if isinstance(d, list):
            got = d
        elif isinstance(d, dict):
            got = (d.get("data") if isinstance(d.get("data"), list) else None) \
                or (d.get("list") if isinstance(d.get("list"), list) else None) or []
        else:
            got = []
        if got:
            items, err = got, ""
            break
    out = []
    for it in items:
        if isinstance(it, str):
            if it.strip():
                out.append({"uin": it.strip(), "nick": ""})
            continue
        if not isinstance(it, dict):
            continue
        uin = str(it.get("uin") or it.get("qq") or it.get("uinStr") or "")
        if uin:
            out.append({"uin": uin, "nick": str(it.get("nickName") or it.get("nick")
                                                or it.get("name") or "")})
    return out, err


async def quick_login(uin: str) -> tuple[bool, str]:
    """用存过的账号直接登录（手机上可能还要确认一次）。"""
    uin = str(uin or "").strip()
    if not uin:
        return False, "没给账号"
    try:
        await _call("/api/QQLogin/SetQuickLogin", {"uin": uin})
    except NapCatError as e:
        return False, str(e)
    return True, ""


# --------------------------------------------------------------------------
# OneBot 配置：换端口时要把 NapCat 的「反向 WS 地址」一起改掉
# --------------------------------------------------------------------------
def retarget_reverse_ws(cfg: dict, url: str, name: str = REVERSE_NAME) -> int:
    """把配置里指向本机 `REVERSE_PATH` 的反向 WS 客户端改成 `url`。

    **纯函数**（不碰 IO），所以能离线测。返回改了几个。

    认两种目标，别只认名字：
    1. `name` 对得上的（setup 建的默认名字）
    2. 名字对不上、但 url 指的就是本机那个 `/onebot/v11/ws` 的
       —— 用户自己改过名字的话，光认名字会一条都改不到，然后 QQ 静默连不上。

    顺带把 `enable` 打开：地址对了但开关是关的，同样连不上。
    """
    if not isinstance(cfg, dict):
        return 0
    net = cfg.get("network")
    if not isinstance(net, dict):
        return 0
    clients = net.get("websocketClients")
    if not isinstance(clients, list):
        return 0

    changed = 0
    for c in clients:
        if not isinstance(c, dict):
            continue
        old = str(c.get("url") or "")
        by_name = str(c.get("name") or "") == name
        by_url = old.endswith(REVERSE_PATH) and ("127.0.0.1" in old or "localhost" in old)
        if not (by_name or by_url):
            continue
        if old != url or not c.get("enable"):
            c["url"] = url
            c["enable"] = True
            changed += 1
    return changed


async def ob11_config() -> dict:
    """取 NapCat 当前的 OneBot 配置。"""
    return await _call("/api/OB11Config/GetConfig")


async def set_ob11_config(cfg: dict) -> None:
    """写回配置。NapCat 会**热重载**网络适配器（不用重启、不用重新扫码）。

    ⚠️ 接口要的是**字符串**（它内部自己 JSON.parse），塞 dict 过去会被拒。
    """
    await _call("/api/OB11Config/SetConfig", {"config": json.dumps(cfg, ensure_ascii=False)}, retry_auth=False)


def reverse_ws_url(port: int, host: str = "127.0.0.1") -> str:
    """机器人认的反向 WS 地址。端口只该有一个出处（.env 的 PORT）。"""
    return "ws://{}:{}{}".format(host, int(port), REVERSE_PATH)
