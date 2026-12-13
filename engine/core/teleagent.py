"""TeleAgent（星辰超级智能体桌面版）桥接：把 QQ 消息送进它的本地会话，取回回复。

TeleAgent 在本机跑一个 **OpenCode 兼容**的 HTTP 服务（默认 127.0.0.1:4397），
用到的接口（都是实测确认过的形状）：

    POST /session                     建会话           -> {"id": "ses_xxx", ...}
    GET  /session/{id}                探会话还在不在    -> 200 / 404
    POST /session/{id}/message        发消息并等这轮跑完
                                      -> {"data": {"info": {...}, "parts": [...]}}
    GET  /session/{id}/message        取历史消息（进度靠它）
    POST /session/{id}/abort          叫停这一轮

鉴权是 **local-v1 签名**（不是 Basic，Basic 实测 401 local_auth_missing）：

    X-SA-Signature = base64url(HMAC-SHA256(KEY, "local-v1\\nMETHOD\\npath\\nts\\nnonce"))

KEY 是 `SUPER_AGENT_LOCAL_SESSION_KEY`，只存在于**进程环境变量**里，而且
它一重启就换 —— scheduler / OpenCode 客户端那两个进程会把自己的环境擦掉，
只有 **im-service** 那个进程留着（实测）。所以运行时用 psutil 从它的进程环境里
现读；拿不到也可以在控制台手填（`TELEAGENT_SESSION_KEY`）。

⚠️ 连 127.0.0.1 的 httpx 必须 `trust_env=False`：本机有代理时否则一律走代理，
表现成「TeleAgent 明明开着，接口全 502」。

⚠️ **发消息时必须显式带 model** —— 不带的话它自己乱挑 provider，
四条里能挂三条（详见下面「模型」一节）。留空时我们会先问它的默认值。

⚠️ **建会话时必须带 directory（工作空间）** —— 不带的话这次对话在 TeleAgent 的
侧栏里**永远看不见**（它的侧栏是按工作空间分组的），用户看到的现象是
「问了 agent，但那边没有对话留档」（详见下面「工作空间」一节）。
"""
import asyncio
import base64
import hashlib
import hmac
import re
import secrets
import time
from pathlib import Path

import httpx
from nonebot.log import logger

from . import config, jsonstore, tasks


class TeleAgentError(RuntimeError):
    """桥接失败，message 可直接展示给用户。"""


class TeleAgentCancelled(TeleAgentError):
    """用户主动喊停（不是错误，提示要温和点）。"""


# ==========================================================================
# 凭证：从 im-service 进程环境里现读
# ==========================================================================
_CRED_TTL = 30.0
_cred_cache: tuple = (0.0, ("", ""))
_MISSING_HINT = ("拿不到 TeleAgent 的本地签名密钥 —— 多半是它没开着（或者没装 psutil）。"
                 "开着 TeleAgent 再试，或者把密钥填到控制台的「签名密钥」里。")
try:                                   # 密钥是它进程环境里的，必须读别的进程
    import psutil as _psutil
except Exception:                      # noqa: BLE001    没装也别让机器人起不来
    _psutil = None


def _find_service_pid() -> int | None:
    """找那个**没擦环境**的 im-service 进程（pid 每次都变，只能按命令行找）。"""
    if _psutil is None:
        return None
    try:
        it = _psutil.process_iter(["pid", "cmdline"])
    except Exception as e:  # noqa: BLE001
        logger.debug("枚举进程失败: {}", e)
        return None
    for p in it:
        try:
            cl = " ".join(p.info.get("cmdline") or [])
        except Exception:  # noqa: BLE001
            continue
        if "im-service" in cl:
            return p.info.get("pid")
    return None


def read_process_env() -> dict:
    """读 im-service 进程的环境变量。拿不到就返回 {}（绝不抛）。"""
    pid = _find_service_pid()
    if not pid:
        return {}
    try:
        return dict(_psutil.Process(pid).environ())
    except Exception as e:  # noqa: BLE001
        logger.debug("读 im-service 环境失败: {}", e)
        return {}


def credentials(force: bool = False) -> tuple:
    """返回 (base_url, key)。key 为空 = 拿不到（TeleAgent 没开 / 没装 psutil）。

    带 30 秒缓存 —— 每次消息都去枚举一遍进程太浪费（而且进程列表本身就有开销）。
    """
    global _cred_cache
    ts, cached = _cred_cache
    if not force and cached[1] and time.time() - ts < _CRED_TTL:
        return cached
    base = (getattr(config, "TELEAGENT_BASE_URL", "") or "").rstrip("/")
    key = (getattr(config, "TELEAGENT_SESSION_KEY", "") or "").strip()
    if not key or not base:
        env = read_process_env()
        base = (env.get("OPENCODE_BASE_URL") or base or "http://127.0.0.1:4397").rstrip("/")
        key = key or (env.get("SUPER_AGENT_LOCAL_SESSION_KEY") or "")
    _cred_cache = (time.time(), (base, key))
    return base, key


# ==========================================================================
# 签名与 HTTP
# ==========================================================================
def sign(key: str, method: str, path: str, ts: str | None = None,
         nonce: str | None = None) -> dict:
    """算一组 local-v1 请求头。ts/nonce 可传（测试用固定值）。"""
    ts = ts or str(int(time.time() * 1000))
    nonce = nonce or secrets.token_hex(12)
    payload = "\n".join(["local-v1", method.upper(), path, ts, nonce])
    sig = base64.urlsafe_b64encode(
        hmac.new(key.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).digest()
    ).decode("ascii").rstrip("=")
    return {"X-SA-Sign-Version": "local-v1", "X-SA-Timestamp": ts,
            "X-SA-Nonce": nonce, "X-SA-Signature": sig}


def unwrap(payload):
    """剥掉 {"data": ...} 那层壳（实测只有这一层键时才算壳）。"""
    if isinstance(payload, dict) and set(payload.keys()) == {"data"}:
        return payload["data"]
    return payload


async def call(method: str, path: str, body=None, timeout: float = 90.0) -> tuple:
    """发一个签名请求，返回 (状态码, 解析后的 body)。网络错误抛 TeleAgentError。"""
    base, key = credentials()
    if not key:
        raise TeleAgentError(_MISSING_HINT)
    url = base + path
    try:
        # trust_env=False 必须留着：有代理时连 127.0.0.1 也会被发给代理（踩过）
        async with httpx.AsyncClient(timeout=timeout, trust_env=False) as client:
            resp = await client.request(method, url, headers=sign(key, method, path),
                                        json=body)
    except TeleAgentError:
        raise
    except Exception as e:  # noqa: BLE001
        raise TeleAgentError("连不上 TeleAgent（" + base + "）—— 它开着吗？("
                             + type(e).__name__ + ")") from e
    try:
        data = resp.json()
    except Exception:  # noqa: BLE001
        data = {}
    if resp.status_code == 401:
        credentials(force=True)        # 密钥可能轮换过，下次重新读
        raise TeleAgentError("TeleAgent 拒绝了请求（401）—— 签名密钥可能已经换过"
                             "（它重启过），过一会儿再试一次。")
    return resp.status_code, data


async def call_ok(method: str, path: str, body=None, timeout: float = 90.0):
    """要 2xx 的版本，返回剥壳后的 body。"""
    code, data = await call(method, path, body, timeout)
    if code < 200 or code >= 300:
        raise TeleAgentError("TeleAgent 接口 " + path + " 返回 HTTP " + str(code))
    return unwrap(data)


# ==========================================================================
# 会话 id 持久化（它自己分配 id，我们只能记下来；重启后还要能接着聊）
# ==========================================================================
SESSION_FILE = config.DATA_DIR / "teleagent_sessions.json"


def _load_map() -> dict:
    raw = jsonstore.load(SESSION_FILE, {})
    return raw if isinstance(raw, dict) else {}


def _save_map(d: dict) -> None:
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(SESSION_FILE, d, indent=2)
    except Exception as e:  # noqa: BLE001
        logger.warning("保存 TeleAgent 会话映射失败: {}", e)


def forget_session(chat_key: str) -> None:
    """丢掉这个会话的映射，下一条消息开一个全新的会话（「重置」用）。"""
    d = _load_map()
    if d.pop(chat_key, None) is not None:
        _save_map(d)


def known_sessions() -> dict:
    return _load_map()


# ==========================================================================
# 工作空间（这次对话在 TeleAgent 侧栏里能不能被看见，全靠它）
# ==========================================================================
# ⚠️ **建会话时必须带 `directory`**（2026-09-16 用户报的「问agent 没有对话留档」）。
#
# TeleAgent 的侧栏是**按工作空间分组**的，前端的会话表只收 `!!session.directory`
# 的那些（`setSessions` 里那句 `n.filter(U=>!!U.directory)`）—— directory 为空的
# 会话不会落到任何工作空间下面，于是**在 UI 里彻底看不见**。用户看到的现象就是
# 「我在 QQ 里问了 agent，但去 TeleAgent 里找不到这次对话」（DSH 那边有留档，
# 所以对比之下更像 bug）。
#
# 实测确认（2026-09-16，pid 见日志）：
#   - `POST /session` 不传 directory        → directory 恒为 ""，侧栏看不见
#   - body 里带 `directory`                 → 正常出现在「工作空间 > xxx」下面
#   - 请求头 `x-opencode-directory`（百分号编码）也一样能带
#   - **没有任何接口能给已存在的会话补目录**：`PATCH /session/{id}` 只认 title，
#     传 directory 会被忽略（PUT / POST .../directory 都是 404）。所以老会话只能
#     重建 —— 见 `ensure()`。
_WS_TTL = 120.0
_ws_cache: tuple = (0.0, "")


def pick_workspace(sessions) -> str:
    """从会话列表里挑一个「用户看得见的工作空间」：最近用过、且非空的那个。

    为什么不写死路径：这样 QQ 里的对话会跟用户在 UI 里实际用的那个工作空间
    对齐 —— 他会**在同一个地方**看到自己的两类任务。
    """
    best, best_ts = "", -1.0
    for s in (sessions or []):
        if not isinstance(s, dict):
            continue
        d = str(s.get("directory") or "").strip()
        if not d:
            continue
        try:
            ts = float(((s.get("time") or {}).get("updated") or 0) or 0)
        except (TypeError, ValueError):
            ts = 0.0
        if ts >= best_ts:
            best, best_ts = d, ts
    return best


def _default_workspace_on_disk() -> str:
    """兜底：TeleAgent 默认的工作空间（在用户目录下，名字是它固定的）。"""
    try:
        p = Path.home() / ".local" / "share" / "TeleAgent" / "TeleAgent的工作空间"
        return str(p) if p.is_dir() else ""
    except Exception:  # noqa: BLE001
        return ""


async def list_sessions() -> list:
    """TeleAgent 的全部会话（读不到就返回 []，绝不抛）。"""
    try:
        data = await call_ok("GET", "/session", timeout=15)
    except Exception as e:  # noqa: BLE001
        logger.debug("列 TeleAgent 会话失败: {}", e)
        return []
    return data if isinstance(data, list) else []


async def get_session(sid: str) -> dict:
    """单个会话的详情（含 directory）。读不到返回 {}，用它判断「还在不在 / 有没有工作空间」。"""
    if not sid:
        return {}
    try:
        data = await call_ok("GET", "/session/" + sid, timeout=15)
    except Exception as e:  # noqa: BLE001
        logger.debug("读 TeleAgent 会话 {} 失败: {}", sid, e)
        return {}
    return data if isinstance(data, dict) else {}


async def default_workspace(force: bool = False) -> str:
    """这个 QQ 会话该放进哪个工作空间。"" = 不带（那它就会在侧栏里消失）。

    优先级：控制台/`.env` 里配的 `TELEAGENT_CWD` > 跟它 UI 里最近用的那个一致
    > 它默认的工作空间 > 不带。
    """
    global _ws_cache
    cfg = (getattr(config, "TELEAGENT_CWD", "") or "").strip()
    if cfg:
        return cfg                        # 用户显式配了就以他为准
    ts, cached = _ws_cache
    if not force and time.time() - ts < _WS_TTL:
        return cached
    ws = ""
    try:
        ws = pick_workspace(await list_sessions())
    except Exception as e:  # noqa: BLE001
        logger.debug("自动选工作空间失败（走兜底）: {}", e)
    ws = ws or _default_workspace_on_disk()
    _ws_cache = (time.time(), ws)
    return ws


def title_of(chat_key: str) -> str:
    """侧栏里显示的名字 —— 用户要靠它在 TeleAgent 里认出这次对话。"""
    kind, _, tid = str(chat_key or "").partition(":")
    if kind == "group":
        return "QQ 群 " + (tid or "?")
    if kind == "private":
        return "QQ 私聊 " + (tid or "?")
    return "QQ " + str(chat_key or "")


# ==========================================================================
# 模型
# ==========================================================================
# ⚠️ **一定要显式告诉它用哪个模型**（2026-09-16 踩的）。
#
# 起初的写法是「留空就不传 model，让它用自己的默认」—— 实测**它是乱挑的**：
# 同一个会话连发 4 条，报错轮着来（anthropic 没认证 / 本地 Ollama 连不上 /
# NewApi 没带登录态），4 条里只成功 1 条。用户看到的就是「问agent 没反应」。
# 显式传 NewApi/chat-pro 之后 **4/4 成功**。
#
# 所以留空时**不再交给它自己挑**，而是问它一句「你的默认是哪个」
# （`/config/providers` 的 `default` 字段就是「每家默认用哪个模型」，取第一条），
# 缓存起来。这样既不用把厂商名写死在我们的配置里，又不会每次乱挑。
_DEFAULT_TTL = 60.0
_default_cache: tuple = (0.0, None)

# 给控制台看「这一轮实际用的是哪个模型」（sync 的 on_state 读它，不能现请求）
_LAST_MODEL: dict = {}


def last_model() -> dict:
    return dict(_LAST_MODEL)


def model_pair() -> tuple | None:
    """"厂商/模型" -> ("厂商", "模型")。留空或写错格式就返回 None（下面会去问它的默认）。"""
    raw = (getattr(config, "TELEAGENT_MODEL", "") or "").strip()
    if not raw or "/" not in raw:
        return None
    prov, _, model = raw.partition("/")
    prov, model = prov.strip(), model.strip()
    return (prov, model) if prov and model else None


async def _read_default_model() -> tuple | None:
    try:
        data = await call_ok("GET", "/config/providers", timeout=10)
    except Exception as e:  # noqa: BLE001
        logger.debug("读 TeleAgent 默认模型失败: {}", e)
        return None
    defaults = (data or {}).get("default") if isinstance(data, dict) else None
    if not isinstance(defaults, dict):
        return None
    for prov, model in defaults.items():        # JSON 保序，第一条就是它认可的默认
        prov, model = str(prov).strip(), str(model).strip()
        if prov and model:
            return (prov, model)
    return None


async def default_model(force: bool = False) -> tuple | None:
    """它自己的默认模型 ("厂商", "模型")；拿不到返回 None（那就只好让它自己挑）。"""
    global _default_cache
    ts, cached = _default_cache
    if not force and time.time() - ts < _DEFAULT_TTL:
        return cached
    val = await _read_default_model()
    _default_cache = (time.time(), val)
    return val


async def effective_model() -> tuple | None:
    """这一轮该用哪个模型：配置里写了就用配置的，否则用它的默认。"""
    mp = model_pair()
    src = "配置"
    if not mp:
        mp = await default_model()
        src = "自动（读它的默认）"
    _LAST_MODEL.clear()
    _LAST_MODEL.update({"model": mp, "source": src if mp else "（没拿到）"})
    return mp


# ==========================================================================
# 上游报错翻译成人话
# ==========================================================================
def explain_error(err: str) -> str:
    """TeleAgent 上游那些「一句话看不懂」的报错，加一句「该怎么办」。

    这三种都是 2026-09-16 实测**留空模型乱挑 provider** 挑出来的，
    不翻译的话用户只会看到一句英文，完全不知道要做什么。
    """
    low = (err or "").lower()
    if "cookie auth" in low:
        return ("（TeleAgent 的登录态没生效 —— 打开它确认已经登录，再发一次。"
                "它刚启动的头几分钟容易这样。）")
    if "11434" in low or "ollama" in low:
        return ("（它自己挑到了本地 Ollama，而 Ollama 没开着。"
                "在控制台「问Agent」里把「模型」显式填成 NewApi/chat-pro 就不会再乱挑。）")
    if "not authenticated" in low:
        m = re.search(r"([A-Za-z0-9_.\-]+)\s*:\s*not authenticated", err or "")
        return ("（它自己挑到的 " + (m.group(1) if m else "那个模型") + " 没配密钥。"
                "在控制台「问Agent」里把「模型」显式填成 NewApi/chat-pro 就不会再乱挑。）")
    return ""


# ==========================================================================
# 一个 QQ 会话 = 一个 TeleAgent 会话
# ==========================================================================
POLL_INTERVAL = 20.0        # 进度轮询间隔（顺便当超时检查的心跳）


class TeleAgentSession:
    def __init__(self, chat_key: str):
        self.chat_key = chat_key
        self._sid = ""
        self._cwd = ""
        self._lock = asyncio.Lock()
        self._cancel_requested = False
        self._polls = 0
        self._state = "idle"

    # ---------- 会话 ----------
    async def ensure(self) -> str:
        """拿这个会话的 TeleAgent 会话 id（没有就建，建过就复用）。

        ⚠️ 复用之前要确认它**有工作空间**：没有的会话在 TeleAgent 侧栏里看不见
        （用户会以为「没有对话留档」），而目录又是改不了的（PATCH 只认 title）
        —— 所以那种老会话只能重建一个。日志里会写明原因。
        """
        if self._sid:
            return self._sid
        ws = await default_workspace()
        rec = _load_map().get(self.chat_key) or {}
        sid = str(rec.get("id") or "")
        if sid:
            cur = await get_session(sid)
            if cur:
                old_dir = str(cur.get("directory") or "").strip()
                if ws and not old_dir:
                    logger.info("TeleAgent 会话 {} 没有工作空间（在它侧栏里看不见），"
                                "重建一个带工作空间的（{}）", sid, self.chat_key)
                    sid = ""
                else:
                    self._sid = sid
                    self._cwd = old_dir
                    return sid
            else:
                logger.info("TeleAgent 会话 {} 已经不在了，重建一个（{}）", sid, self.chat_key)
        body = {"title": title_of(self.chat_key)}
        if ws:
            body["directory"] = ws
        data = await call_ok("POST", "/session", body, timeout=30)
        new_sid = str((data or {}).get("id") or "") if isinstance(data, dict) else ""
        if not new_sid:
            raise TeleAgentError("TeleAgent 建会话失败：没拿到会话 id。")
        self._sid = new_sid
        self._cwd = ws
        d = _load_map()
        d[self.chat_key] = {"id": new_sid, "cwd": ws, "created": time.time()}
        _save_map(d)
        logger.info("TeleAgent 会话就绪: {} ({})｜工作空间 {}", new_sid, self.chat_key,
                    ws or "⚠️ 没有（在它侧栏里看不见）")
        return new_sid

    # ---------- 状态 ----------
    @property
    def busy(self) -> bool:
        return self._lock.locked()

    async def cancel(self) -> None:
        """让它停掉这一轮（超时或用户叫停时用）。"""
        sid = self._sid
        if not sid:
            return
        try:
            await call("POST", "/session/" + sid + "/abort", timeout=20)
        except Exception as e:  # noqa: BLE001
            logger.debug("中止 TeleAgent 会话失败: {}", e)

    async def request_cancel(self) -> bool:
        """外部（QQ 指令）请求停掉本轮。返回是否真的有任务在跑。"""
        if not self._lock.locked():
            return False
        self._cancel_requested = True
        logger.info("收到停止请求，正在中止 TeleAgent 会话 {}", self._sid)
        await self.cancel()
        return True

    # ---------- 进度 ----------
    async def progress(self, since: float) -> dict:
        """读会话里「本轮之后」的助手消息，拼出进度（工具名/步数/最近一句）。"""
        out = {"elapsed": time.time() - since, "tool": "", "tool_count": 0, "text": ""}
        sid = self._sid
        if not sid:
            return out
        try:
            msgs = await call_ok("GET", "/session/" + sid + "/message", timeout=20)
        except Exception as e:  # noqa: BLE001
            logger.debug("读 TeleAgent 进度失败: {}", e)
            return out
        if not isinstance(msgs, list):
            return out
        since_ms = since * 1000.0 - 5000        # 松一点，别把刚提交的那条漏掉
        tools: set = set()
        text = ""
        for m in msgs:
            if not isinstance(m, dict):
                continue
            info = m.get("info") or {}
            if info.get("role") != "assistant":
                continue
            created = ((info.get("time") or {}).get("created") or 0)
            if created and created < since_ms:
                continue
            for p in (m.get("parts") or []):
                if not isinstance(p, dict):
                    continue
                kind = p.get("type")
                if kind == "tool":
                    tools.add(str(p.get("callID") or p.get("id") or len(tools)))
                    nm = str(p.get("tool") or p.get("name") or "")
                    if nm:
                        out["tool"] = nm
                elif kind == "text":
                    chunk = (p.get("text") or "").strip()
                    if chunk:
                        text = chunk
        out["tool_count"] = len(tools)
        out["text"] = text
        return out

    # ---------- 干活 ----------
    async def ask(self, text: str, timeout: float | None = None, on_progress=None) -> str:
        """发一条消息，等这轮跑完，返回最终回复文本。

        on_progress(progress) 每 20 秒回调一次，progress 里有
        elapsed 已用秒数 / tool 最近用的工具 / tool_count 已跑步数 / text 最近一句。
        """
        timeout = float(timeout or getattr(config, "TELEAGENT_TIMEOUT", 1800) or 1800)
        async with self._lock:
            self._cancel_requested = False
            self._polls = 0
            sid = await self.ensure()
            body = {"parts": [{"type": "text", "text": text}]}
            # 模型**必须显式带上** —— 见文件上方「模型」一节的说明：
            # 不传它就在几个 provider 之间乱挑，四条里能挂三条。
            mp = await effective_model()
            if mp:
                body["model"] = {"providerID": mp[0], "modelID": mp[1]}
            started = time.time()
            self._state = "running"
            # 这一轮可能要跑很久，httpx 的超时给得比我们的等待上限宽一点，
            # 由上面的循环负责判超时（这样超时还能先 abort 再退出，不让它在后台空烧额度）
            task = tasks.spawn(self._message(sid, body, timeout + 60),
                               kind="teleagent", title="问Agent",
                               scope=self.chat_key)
            try:
                while True:
                    done, _ = await asyncio.wait({task}, timeout=POLL_INTERVAL)
                    if task in done:
                        break
                    self._polls += 1
                    if time.time() - started > timeout:
                        await self.cancel()
                        task.cancel()
                        raise TeleAgentError("等 TeleAgent 超时了（超过 "
                                             + str(int(timeout // 60)) + " 分钟），已经让它停下了。")
                    if on_progress is not None:
                        snap = await self.progress(started)
                        try:
                            await on_progress(snap)
                        except Exception:  # noqa: BLE001
                            pass
                payload = task.result()
            except asyncio.CancelledError:
                task.cancel()
                raise
            finally:
                self._state = "idle"
            answer, err = extract_answer(payload)
            if self._cancel_requested:
                tip = "🛑 已经停下了。"
                if answer:
                    tip += "\n停下之前它说的：\n" + answer[:300]
                raise TeleAgentCancelled(tip)
            if err:
                tip = explain_error(err)
                raise TeleAgentError("TeleAgent 这轮没跑完：" + err
                                     + (("\n" + tip) if tip else ""))
            return answer

    async def _message(self, sid: str, body: dict, timeout: float) -> dict:
        data = await call_ok("POST", "/session/" + sid + "/message", body, timeout=timeout)
        return data if isinstance(data, dict) else {}

    def diagnostics(self) -> dict:
        return {"chat_key": self.chat_key, "session_id": self._sid,
                "busy": self.busy, "polls": self._polls, "state": self._state,
                "cancel_requested": self._cancel_requested}


def extract_answer(payload) -> tuple:
    """从 /session/:id/message 的返回里取 (正文, 失败原因)。

    形状（实测）：
        {"info": {"finish": "stop"|"error"|..., "error": {...}}, "parts": [{"type":"text","text":...}]}
    """
    if not isinstance(payload, dict):
        return "", "返回格式不认识"
    info = payload.get("info") or {}
    parts = payload.get("parts") or []
    chunks = []
    for p in parts:
        if isinstance(p, dict) and p.get("type") == "text" and (p.get("text") or "").strip():
            chunks.append(p["text"].strip())
    text = "\n".join(chunks).strip()
    err = info.get("error")
    if isinstance(err, dict):
        msg = ((err.get("data") or {}).get("message") or err.get("name")
               or err.get("message") or "未知错误")
        return text, str(msg)[:200]
    if err:
        return text, str(err)[:200]
    finish = str(info.get("finish") or "")
    if finish in ("error", "aborted", "cancelled", "interrupted"):
        return text, "这一轮以 " + finish + " 结束"
    return text, ""


# ==========================================================================
# 会话表
# ==========================================================================
_sessions: dict = {}


def session_for(chat_key: str) -> TeleAgentSession:
    if chat_key not in _sessions:
        _sessions[chat_key] = TeleAgentSession(chat_key)
    return _sessions[chat_key]


def all_diagnostics() -> list:
    return [s.diagnostics() for s in _sessions.values()]


def any_busy(chat_key: str) -> bool:
    s = _sessions.get(chat_key)
    return bool(s and s.busy)


def reset(chat_key: str) -> None:
    """丢掉当前会话，下一条消息开一个全新的。"""
    _sessions.pop(chat_key, None)
    forget_session(chat_key)


def reload() -> None:
    """恢复备份之后清缓存（不然还看旧数据）。"""
    global _default_cache, _cred_cache, _ws_cache
    _sessions.clear()
    _default_cache = (0.0, None)
    _ws_cache = (0.0, "")
    _LAST_MODEL.clear()
    # ⚠️ 这里原来漏了 global —— 赋值变成局部变量，`_cred_cache` 根本没被清掉
    # （「恢复备份后密钥还是旧的」，静默失效）。
    _cred_cache = (0.0, ("", ""))


# ==========================================================================
# 未送达的结果（重启补偿）
# ==========================================================================
# 机器人重启**不会**让 TeleAgent 停下 —— 它照样把那一轮跑完、把回复写进会话，
# 但我们已经不在了，那条回复就没人发给用户（DSH 那边踩过同一个坑）。
# 所以提交前先落一条记录，拿到结果就删；启动时扫一遍没删的，能补发就补发。
PENDING_FILE = config.DATA_DIR / "teleagent_pending.json"
_PENDING_LOCK = jsonstore.lock_for(PENDING_FILE)


def _load_pending() -> list:
    raw = jsonstore.load(PENDING_FILE, [])
    return raw if isinstance(raw, list) else []


def _save_pending(items: list) -> None:
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(PENDING_FILE, items, indent=2)
    except Exception as e:  # noqa: BLE001
        logger.warning("保存未送达的 TeleAgent 任务失败: {}", e)


def mark_pending(chat_key: str, session_id: str, preview: str) -> str:
    pid = "t_" + secrets.token_hex(4)
    with _PENDING_LOCK:
        items = _load_pending()
        items.append({"id": pid, "chat_key": chat_key, "session_id": session_id,
                      "preview": (preview or "")[:120], "started": time.time()})
        del items[:-20]                  # 最多留 20 条，防止无限涨
        _save_pending(items)
    return pid


def clear_pending(pid: str) -> None:
    with _PENDING_LOCK:
        _save_pending([i for i in _load_pending() if i.get("id") != pid])


def pending() -> list:
    return _load_pending()


async def recover_pending(max_age_hours: float = 12.0) -> list:
    """启动时扫一遍：上一轮有没有「跑完了但没送达」的结果。

    返回 [(记录id, chat_key, text)]，**不删记录** —— 由调用方发成功后再
    `clear_pending(pid)`（DSH 那边一开始直接删，发送失败就永久丢了）。
    """
    out = []
    now = time.time()
    items = _load_pending()
    if not items:
        return out
    initial_ids = {str(r.get("id") or "") for r in items}
    keep = []
    for rec in items:
        if now - (rec.get("started") or 0) > max_age_hours * 3600:
            logger.info("未送达的 TeleAgent 任务太久了，丢弃：{}", str(rec.get("preview", ""))[:40])
            continue
        sid = str(rec.get("session_id") or "")
        if not sid:
            continue
        try:
            msgs = await call_ok("GET", "/session/" + sid + "/message", timeout=30)
        except Exception as e:  # noqa: BLE001
            logger.warning("补发时读 TeleAgent 会话失败（{}），留着下次再试", e)
            keep.append(rec)
            continue
        since_ms = (rec.get("started") or 0) * 1000.0 - 5000
        text, done = "", False
        for m in (msgs if isinstance(msgs, list) else []):
            if not isinstance(m, dict):
                continue
            info = m.get("info") or {}
            if info.get("role") != "assistant":
                continue
            if ((info.get("time") or {}).get("created") or 0) < since_ms:
                continue
            chunk = "\n".join((p.get("text") or "").strip() for p in (m.get("parts") or [])
                              if isinstance(p, dict) and p.get("type") == "text")
            if chunk.strip():
                text = chunk.strip()
            if str(info.get("finish") or "") in ("stop", "length", "tool-calls", "error"):
                done = True
        if done:
            out.append((rec.get("id") or "", rec.get("chat_key") or "", text))
            keep.append(rec)             # 先留着，等调用方确认发出去了再删
            logger.info("找到一条没送达的 TeleAgent 结果 [{}]：{} 字",
                        rec.get("chat_key"), len(text))
        else:
            keep.append(rec)
    with _PENDING_LOCK:
        current = _load_pending()
        newer = [r for r in current if str(r.get("id") or "") not in initial_ids]
        _save_pending((keep + newer)[-20:])
    return out


# ==========================================================================
# 探活（控制台状态用）
# ==========================================================================
_AVAIL_CACHE: tuple = (0.0, (False, ""))
_AVAIL_TTL = 20.0


async def available(force: bool = False) -> tuple:
    """探一下通不通（带 20 秒缓存，控制台每次刷新都真探会很慢）。"""
    global _AVAIL_CACHE
    ts, cached = _AVAIL_CACHE
    if not force and cached[1] and time.time() - ts < _AVAIL_TTL:
        return cached
    r = await _probe()
    _AVAIL_CACHE = (time.time(), r)
    return r


async def _probe() -> tuple:
    base, key = credentials()
    if not key:
        return False, "拿不到签名密钥（TeleAgent 没开？）"
    try:
        data = await call_ok("GET", "/version", timeout=8)
    except TeleAgentError as e:
        return False, str(e)[:60]
    except Exception as e:  # noqa: BLE001
        logger.debug("探测 TeleAgent 失败: {}", e)
        return False, "连不上"
    ver = str((data or {}).get("version") or "") if isinstance(data, dict) else ""
    return (True, "在线 " + ver) if ver else (True, "在线")
