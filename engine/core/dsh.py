"""DSH 桥接：把 QQ 消息送进 DSH 会话，取回最终回复。

走 DSH Web 的 RPC（无 token，loopback 信任栅栏）：
    POST /api/session.create   建 / 复用会话（同 id + 同 cwd 幂等）
    POST /api/session.prompt   发用户消息
    POST /api/session.history  轮询会话尾部事件，按 rpcId 关联本轮回复
    WS   /api/events.mux       收到审批 / 提问请求
    POST /api/respond          应答审批 / 提问，避免 agent 挂住
"""
import asyncio
import ipaddress
import json
import os
import re
import time
import uuid
from urllib.parse import urlsplit, urlunsplit

import httpx
from nonebot.log import logger

from . import config, desktop_approval, dshauth, jsonstore


class DshError(RuntimeError):
    """桥接失败，message 可直接展示给用户。"""


class DshCancelled(DshError):
    """用户主动喊停（不是错误，提示要温和点）。"""


_APPROVAL_GUARD_READY = asyncio.Event()
_APPROVAL_GUARD_CONNECTED = asyncio.Event()
_APPROVAL_GUARD_START_LOCK = asyncio.Lock()
_APPROVAL_GUARD_TASK: asyncio.Task | None = None
_APPROVAL_GUARD_ERROR: DshError | None = None
_APPROVAL_METHODS = {"approval/requested", "question/requested"}


def _desktop_mode() -> bool:
    return str(os.getenv("DESKTOP_APP_MODE") or "").lower() in {
        "1", "true", "yes", "on",
    }


def _events_mux_url(base_url: str) -> str:
    """生成 DSH 全局下行事件 WebSocket 地址。"""
    parsed = urlsplit((base_url or "").strip())
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise DshError("DSH 地址无效，无法建立审批安全通道。")
    host = (parsed.hostname or "").lower()
    try:
        loopback = host == "localhost" or ipaddress.ip_address(host).is_loopback
    except ValueError:
        loopback = False
    if not loopback:
        raise DshError("桌面端审批保护目前只支持本机 DSH（127.0.0.1 / localhost）。")
    scheme = "wss" if parsed.scheme == "https" else "ws"
    path = parsed.path.rstrip("/") + "/api/events.mux"
    return urlunsplit((scheme, parsed.netloc, path, "", ""))


def _approval_response(rpc_id: str, kind: str, payload: dict,
                       desktop_mode: bool, approval_outcome: str | None = None) -> dict:
    """构建 DSH server-request 应答；桌面审批只能由本机一次性确认改变结果。"""
    if kind == "approval/requested":
        # QQ messages have no trusted local confirmation surface. Never turn a
        # QQ-triggered DSH run into implicit approval for filesystem/tools.
        outcome = "rejected"
        if desktop_mode and approval_outcome == "allowed-once":
            outcome = "allowed-once"
        value = {
            "sessionId": payload.get("sessionId"),
            "approvalId": payload.get("approvalId"),
            "outcome": outcome,
        }
    else:
        questions = payload.get("questions")
        if not isinstance(questions, list):
            questions = []
        answers = [
            {
                "id": question.get("id"),
                "selected": [],
                "custom": (
                    "桌面版目前没有人工补充信息通道；请根据现有上下文继续，"
                    "若信息不足，请明确说明缺少什么，不要执行未经确认的高风险操作。"
                    if desktop_mode else
                    "（这条消息来自 QQ，用户不在电脑前，请直接用文字给出结论。）"
                ),
            }
            for question in questions
            if isinstance(question, dict)
        ]
        value = {"sessionId": payload.get("sessionId"),
                 "answer": {"answers": answers}}
    return {
        "type": "client-response",
        "rpcId": rpc_id,
        "result": {"ok": True, "value": value},
    }


def _has_active_desktop_session() -> bool:
    return _desktop_mode() and any(
        session.busy for session in _sessions.values()
    )


async def _dispatch_approval_frame(frame: dict) -> bool:
    """只把本桌面进程正在运行的会话的审批请求交给它处理。"""
    if not isinstance(frame, dict) or frame.get("type") != "server-request":
        return False
    kind = frame.get("method")
    payload = frame.get("payload")
    rpc_id = frame.get("rpcId")
    if kind not in _APPROVAL_METHODS or not isinstance(payload, dict):
        return False
    if not isinstance(rpc_id, str) or not rpc_id.strip():
        return False
    session_id = payload.get("sessionId")
    if not isinstance(session_id, str) or not session_id:
        return False
    # DSH 当前的 mux 是全局广播。不要记录、转发或应答其他 DSH 会话。
    for session in _sessions.values():
        if session.session_id == session_id and session.busy and _desktop_mode():
            approval_outcome = None
            if kind == "approval/requested":
                approved = await desktop_approval.broker.request(payload)
                approval_outcome = "allowed-once" if approved else "rejected"
            await session._respond(
                rpc_id, kind, payload, approval_outcome=approval_outcome,
            )
            return True
    return False


async def _approval_guard_loop() -> None:
    """活动 DSH 任务期间接收审批事件；事件通道异常时 fail closed。"""
    global _APPROVAL_GUARD_ERROR
    try:
        import websockets

        if not _has_active_desktop_session():
            return
        _APPROVAL_GUARD_READY.clear()
        _APPROVAL_GUARD_CONNECTED.clear()
        uri = _events_mux_url(config.DSH_BASE_URL)
        headers = dshauth.headers(config.DSH_BASE_URL)
        async with websockets.connect(
            uri,
            additional_headers=headers,
            open_timeout=8,
            ping_interval=20,
            ping_timeout=10,
            proxy=None,
        ) as websocket:
            _APPROVAL_GUARD_CONNECTED.set()
            _APPROVAL_GUARD_READY.set()
            while _has_active_desktop_session():
                try:
                    raw = await asyncio.wait_for(websocket.recv(), timeout=0.5)
                except asyncio.TimeoutError:
                    continue
                await _dispatch_approval_frame(json.loads(raw))
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        _APPROVAL_GUARD_ERROR = DshError(
            "DSH 审批事件通道连接或处理失败；本轮任务已停止，未自动批准任何工具操作。"
        )
        logger.warning("DSH 审批事件通道不可用（{}）", type(exc).__name__)
        _APPROVAL_GUARD_READY.set()
    finally:
        _APPROVAL_GUARD_CONNECTED.clear()
        if _has_active_desktop_session() and _APPROVAL_GUARD_ERROR is None:
            _APPROVAL_GUARD_ERROR = DshError(
                "DSH 审批事件通道意外断开；本轮任务已停止。"
            )
            _APPROVAL_GUARD_READY.set()


async def _ensure_approval_guard() -> None:
    """确保 mux 已连接后才允许桌面端提交 DSH prompt。"""
    global _APPROVAL_GUARD_TASK, _APPROVAL_GUARD_ERROR
    async with _APPROVAL_GUARD_START_LOCK:
        if _APPROVAL_GUARD_TASK is None or _APPROVAL_GUARD_TASK.done():
            _APPROVAL_GUARD_ERROR = None
            _APPROVAL_GUARD_READY.clear()
            _APPROVAL_GUARD_CONNECTED.clear()
            _APPROVAL_GUARD_TASK = asyncio.create_task(_approval_guard_loop())
        elif not _APPROVAL_GUARD_CONNECTED.is_set():
            _APPROVAL_GUARD_READY.clear()
    try:
        await asyncio.wait_for(_APPROVAL_GUARD_READY.wait(), timeout=9)
    except asyncio.TimeoutError as exc:
        raise DshError("DSH 审批事件通道连接超时，未发送本轮任务。") from exc
    if _APPROVAL_GUARD_ERROR is not None:
        raise _APPROVAL_GUARD_ERROR
    if not _APPROVAL_GUARD_CONNECTED.is_set():
        raise DshError("DSH 审批事件通道未就绪，未发送本轮任务。")


def _check_approval_guard() -> None:
    if _APPROVAL_GUARD_ERROR is not None:
        raise _APPROVAL_GUARD_ERROR
    if (_APPROVAL_GUARD_TASK is None or _APPROVAL_GUARD_TASK.done()
            or not _APPROVAL_GUARD_CONNECTED.is_set()):
        raise DshError("DSH 审批事件通道中断，本轮任务已停止；请检查 DSH 后重试。")


_DATA_URL_RE = re.compile(r"^data:(image/[\w.+-]+);base64,(.*)$", re.S)


def data_url_to_block(url: str, name: str = "image.jpg") -> dict | None:
    """data URL -> DSH 的 image content block。"""
    m = _DATA_URL_RE.match(url or "")
    if not m:
        return None
    return {"type": "image", "mediaType": m.group(1), "data": m.group(2), "name": name}


def explain_error(msg: str) -> str:
    """把 DSH 的英文报错翻成人话（照 core/teleagent.py 的路子）。

    用户看到的是「😵 DSH session.create 失败：session/conflict session "session-xxx"
    belongs to "D:\\chengku2\\deepseek harness", not "..."」—— 这句里没有一处告诉
    他**该做什么**。至少把「会话绑在别的工作目录上」说出来，并给出两条出路。
    """
    t = str(msg or "")
    if "conflict" in t and "belongs to" in t:
        return ("这个 DSH 会话已经绑在**别的工作目录**上了（一般是项目搬过家、"
                "或 .env 里的 DSH_CWD 改过）。机器人已经自动换了个新会话，"
                "再发一次就好；要是还不行，把 DSH_CWD 改回原来的目录。\n原始报错：" + t)
    return t


class DshSession:
    """一个 QQ 会话对应一个固定的 DSH 会话。"""

    def __init__(self, chat_key: str, generation: int = 0, namespace: str = "qq-dsh"):
        self.chat_key = chat_key
        self.generation = generation
        self.namespace = str(namespace or "qq-dsh")
        self._cwd = str(config.DSH_CWD or "")
        # 用聊天标识 + 代次 + **工作目录**生成稳定的 sessionId，重启后还能接着聊
        self._recompute_id()
        self._ready = False
        self._lock = asyncio.Lock()
        self._cursor = 0  # 新版 session/page 的上界，靠报错自适应
        self._our_seq = None   # 本轮用户消息的 seq（ask 开始时重置）
        self._our_turn = None
        self._polls = 0
        self._last_seen_seq = 0
        self._cancel_requested = False   # 用户发了「停止」

    def _recompute_id(self) -> None:
        """按当前工作目录算 sessionId。

        ⚠️ seed 里**必须**带 cwd（2026-09-16 踩到的大坑）：DSH 的会话 id 是全局的，
        同一个 id 拿到**另一个工作目录**去 create 会被直接拒掉：

            session/conflict session "session-xxx" belongs to
            "D:\\chengku2\\deepseek harness", not "D:\\chengku2\\workbuddy xm"

        项目从 `D:\\chengku2\\deepseek harness` 搬到 `D:\\chengku2\\workbuddy xm` 之后，
        DSH_CWD（默认取项目根的上一层）跟着变，而 id 当时只由 chat_key 决定 ——
        于是**每一次「问dsh」都失败**，用户看到的就是「dsh 通讯失败」。
        id 跟 cwd 走之后：同一个目录里 id 不变（还能续聊），换了目录自动换新会话。
        """
        seed = (self.namespace + ":" + self.chat_key + "#" + str(self.generation)
                + "@" + self._cwd)
        self.session_id = "session-" + str(uuid.uuid5(uuid.NAMESPACE_URL, seed))

    async def _rpc(self, method: str, payload: dict, rpc_id: str | None = None, timeout: float = 60) -> dict:
        """调用 DSH 的一元 RPC。

        注意新版（0.1.5+）把方法名和路径都改成了斜杠形式：session/create，
        并且 /api 需要鉴权 cookie（见 core/dshauth.py）。这里两种形式都试。
        """
        rpc_id = rpc_id or "qq-" + uuid.uuid4().hex[:12]
        name = method.replace(".", "/")
        headers = dshauth.headers(config.DSH_BASE_URL)
        # 新版（0.1.5+）：路径用斜杠，payload 外面套一层 args，且参数名多是 request
        # （session/list 例外，用的是 _request）；老版：点号路径 + 裸 payload。
        # 依次尝试，哪个能通就用哪个，这样两个版本都能干活。
        cands = [
            (name, {"args": {"request": payload}}),
            (name, {"args": {"_request": payload}}),
            (name, {"args": payload}),
            (name, payload),
            (method, payload),
        ]
        try:
            async with httpx.AsyncClient(timeout=timeout) as client:
                msg = None
                last_err = ""
                for path, body_payload in cands:
                    body = {"type": "client-request", "rpcId": rpc_id, "method": path,
                            "payload": body_payload}
                    resp = await client.post(config.DSH_BASE_URL + "/api/" + path,
                                             json=body, headers=headers)
                    if resp.status_code == 404:
                        last_err = "HTTP 404"
                        continue
                    resp.raise_for_status()
                    got = resp.json()
                    err = ((got.get("result") or {}).get("error") or {})
                    text = str(err.get("message") or "")
                    if "args field" in text or "does not match endpoint" in text or "arguments-invalid" in str(err.get("code") or ""):
                        last_err = text[:160]
                        continue
                    msg = got
                    break
                if msg is None:
                    raise DshError("DSH 接口 " + name + " 调不通（" + (last_err or "未知原因") + "），可能版本不匹配。")
        except DshError:
            raise
        except httpx.HTTPStatusError as e:
            code = e.response.status_code
            if code == 401:
                dshauth.forget()
                raise DshError("DSH 拒绝了请求（HTTP 401）：新版需要鉴权，"
                               "确认 ~/.dsh/.credentials.yaml 里有 client-connection/browser-session 的 secret。") from e
            raise DshError("DSH 接口 " + name + " 返回 HTTP " + str(code)) from e
        except Exception as e:
            raise DshError("连不上 DSH（" + config.DSH_BASE_URL + "），确认 DSH 在运行。") from e
        result = msg.get("result") or {}
        if not result.get("ok"):
            err = result.get("error") or {}
            raise DshError("DSH " + method + " 失败：" + str(err.get("code")) + " " + str(err.get("message")))
        return result.get("value") or {}

    async def ensure(self) -> None:
        """建会话；已存在就复用（幂等 resume）。

        三种情况都要能自己走通，别让用户卡在一句英文报错上：
        1. 正常：id 已在本目录注册过 → 复用续聊
        2. 工作目录变了（控制台改了 DSH_CWD / 项目搬了家）→ 换个 id 重建
        3. DSH 那边这个 id 绑在别的目录上（session/conflict）→ 换个没被用过的 id 重建
        """
        # 工作目录变了就得换会话 id —— id 是按 cwd 算的，硬用老 id 必被拒
        now_cwd = str(config.DSH_CWD or "")
        if now_cwd != self._cwd:
            logger.info("DSH_CWD 变了（{} -> {}），重建 DSH 会话 id", self._cwd, now_cwd)
            self._cwd = now_cwd
            self._recompute_id()
            self._ready = False
            self._cursor = 0
        if self._ready:
            return
        try:
            await self._rpc("session.create", {"sessionId": self.session_id,
                                               "cwd": config.DSH_CWD})
        except DshError as e:
            if "conflict" not in str(e):
                raise
            # 兜底：还是撞上了（比如大小写/斜杠写法不同、用户手改过 DSH_CWD）。
            # 换一个从没被用过的 id 重建；**老会话留着不删** —— 那是别的目录的上下文，
            # 删了可能把用户在那儿的工作记录一起干掉。
            old = self.session_id
            self.session_id = "session-" + str(uuid.uuid5(
                uuid.NAMESPACE_URL,
                self.namespace + ":retry:" + old + ":" + uuid.uuid4().hex[:8]))
            logger.warning("DSH 会话 {} 绑在别的工作目录上，改用新会话 {} 重建",
                           old, self.session_id)
            try:
                await self._rpc("session.create", {"sessionId": self.session_id,
                                                   "cwd": config.DSH_CWD})
            except DshError as e2:
                raise DshError(explain_error(str(e2))) from e2
        self._ready = True
        logger.info("DSH 会话就绪: {} ({})", self.session_id, self.chat_key)

    async def _respond(self, rpc_id: str, kind: str, payload: dict,
                       approval_outcome: str | None = None) -> None:
        """自动应答审批 / 提问，防止 agent 一直等。"""
        desktop_mode = _desktop_mode()
        if payload.get("sessionId") != self.session_id:
            raise DshError("DSH 审批请求会话不匹配，已拒绝处理。")
        try:
            if kind not in _APPROVAL_METHODS:
                raise DshError("收到未知的 DSH 审批请求类型。")
            body = _approval_response(
                rpc_id, kind, payload, desktop_mode, approval_outcome,
            )
            async with httpx.AsyncClient(timeout=30) as client:
                response = await client.post(
                    config.DSH_BASE_URL + "/api/respond", json=body,
                    headers=dshauth.headers(config.DSH_BASE_URL),
                )
                response.raise_for_status()
                try:
                    receipt = response.json()
                except ValueError:
                    receipt = {}
                if isinstance(receipt, dict) and receipt.get("accepted") is False:
                    raise DshError("DSH 未接受审批应答（请求可能已过期）。")
            if kind == "approval/requested" and desktop_mode:
                logger.warning("桌面端{} DSH 工具审批请求",
                               "已一次性批准" if approval_outcome == "allowed-once" else "已拒绝")
            else:
                logger.info("已自动应答 DSH {}", kind)
        except DshError:
            raise
        except Exception as e:
            logger.warning("应答 DSH {} 失败（{}）", kind, type(e).__name__)
            raise DshError("DSH 审批应答失败，本轮任务已停止。") from e

    async def _history(self) -> list:
        """读会话尾部事件。

        新版（0.1.5+）历史接口是 session/page，参数是
        {address:{kind:'session',sessionId}, throughSeq, maxMessages}，
        返回 {records:[{type:'event', event:{...}}]}；老版是 session.history。
        """
        sid = self.session_id
        # 每次都从「最新」开始问，让服务端用 "past cursor N" 告诉我们真实上界。
        #
        # ⚠️ 这里绝对不能图省事用上次见到的最大 seq 当 throughSeq ——
        # 那样每轮都在请求同一个旧窗口，新事件永远看不到：会话明明已经
        # turn/end completed 了，机器人却一直以为「没动静」，空转到超时。
        # （代价是每次多一个来回，1.5 秒一次，可以忽略。）
        through = 2 ** 31 - 1
        for _ in range(4):
            try:
                value = await self._rpc("session/page", {
                    "address": {"kind": "session", "sessionId": sid},
                    "throughSeq": through,
                    "maxMessages": 40,
                })
            except DshError as e:
                # throughSeq 超了会明确告诉我们当前游标是多少，用这个校准
                m = re.search(r"past cursor (\d+)", str(e))
                if m:
                    through = int(m.group(1))
                    self._cursor = through
                    continue
                logger.debug("session/page 不可用（{}），退回 session.history", e)
                break
            records = value.get("records") or []
            events = []
            for rec in records:
                if not isinstance(rec, dict):
                    continue
                ev = rec.get("event")
                if isinstance(ev, dict) and ev.get("type"):
                    events.append(ev)
                elif rec.get("type") and rec.get("seq") is not None:
                    events.append(rec)
            seqs = [int(e.get("seq") or 0) for e in events]
            logger.debug("session/page through={} 返回 {} 条事件, seq {}~{}",
                         through, len(events),
                         min(seqs) if seqs else "-", max(seqs) if seqs else "-")
            if seqs:
                self._cursor = max(seqs)   # 只作记录/诊断用，不再拿它当查询上界
            elif isinstance(value.get("cursor"), int):
                self._cursor = int(value["cursor"])
            if events:
                return events
            return []
        # 老版 DSH 的读法
        value = await self._rpc("session.history", {"sessionId": sid, "maxMessages": 20})
        return [e.get("event") or {} for e in value.get("events", [])]

    async def cancel(self) -> bool:
        """请求 DSH 停掉这轮；只有 RPC 确认成功时才返回 True。"""
        try:
            await self._rpc("session.cancel", {"sessionId": self.session_id}, timeout=20)
            return True
        except Exception as e:
            logger.warning("取消 DSH 会话未获确认（{}）: {}", self.session_id, e)
            return False

    @property
    def busy(self) -> bool:
        """现在有任务在跑（或者有排队的）。"""
        return self._lock.locked()

    async def request_cancel(self) -> bool:
        """外部请求停掉本轮；返回值表示 DSH 是否确认收到停止请求。"""
        if not self._lock.locked():
            return False
        self._cancel_requested = True
        logger.info("收到停止请求，正在中止 DSH 会话 {}", self.session_id)
        return await self.cancel()

    async def ask(self, text: str, image_urls: list | None = None, timeout: float | None = None,
                  on_progress=None) -> str:
        """发一条消息给 DSH，等这轮跑完，返回最终回复文本。

        on_progress(progress) 会在轮询期间反复回调，progress 里有：
        elapsed 已用秒数 / tool 最近调用的工具 / tool_count 已跑步数 / text 最近一句输出。
        """
        timeout = timeout or config.DSH_TIMEOUT
        async with self._lock:
            self._cancel_requested = False
            await self.ensure()
            desktop_mode = _desktop_mode()
            content = []
            if text:
                content.append({"type": "text", "text": text})
            for i, url in enumerate(image_urls or []):
                block = data_url_to_block(url, "qq_" + str(i) + ".jpg")
                if block:
                    content.append(block)
            if not content:
                raise DshError("没有内容可发送。")
            if desktop_mode:
                # 先连好本机事件流，再提交 prompt；否则审批事件可能丢失并令工具挂起。
                await _ensure_approval_guard()

            rpc_id = "qq-" + uuid.uuid4().hex[:12]
            await self._rpc("session.prompt", {
                "requestId": rpc_id,      # 新版要求带上 requestId
                "sessionId": self.session_id,
                "mode": "queue",
                "content": content,
            }, rpc_id)

            deadline = time.time() + timeout
            started = time.time()
            started_ms = started * 1000.0     # 事件里的 time 是毫秒
            last_text = ""
            progress = {"elapsed": 0.0, "tool": "", "tool_count": 0, "text": ""}
            _tool_seqs: set = set()
            self._our_seq = None       # 本轮用户消息的 seq（定位到后一直记着）
            self._our_turn = None
            self._last_seen_seq = 0
            self._polls = 0
            idle_polls = 0
            newest_seq = 0
            last_wait_log = started
            while time.time() < deadline:
                await asyncio.sleep(1.5)
                if desktop_mode:
                    try:
                        _check_approval_guard()
                    except DshError:
                        await self.cancel()
                        raise
                try:
                    events = await self._history()
                except DshError:
                    raise
                # 定位本轮：**只认真正的用户消息**。DSH 自己会注入
                # source.kind='instruction-hint' 之类的 user/message，
                # 以前把它们也当成「我们发的」，seq 比 turn/end 还大时就永远等不到完成。
                if self._our_seq is None:
                    real_users = []
                    for ev in events:
                        if ev.get("type") != "user/message":
                            continue
                        src = (ev.get("data") or {}).get("source") or {}
                        if src.get("kind") != "user":
                            continue
                        real_users.append((ev, src))
                        if src.get("rpcId") == rpc_id or src.get("requestId") == rpc_id:
                            self._our_seq = ev.get("seq")
                            self._our_turn = src.get("turn")
                            break
                    if self._our_seq is None and real_users:
                        ev, src = real_users[-1]
                        self._our_seq = ev.get("seq")
                        self._our_turn = src.get("turn")
                our_seq = self._our_seq
                our_turn = self._our_turn
                self._polls += 1
                if events:
                    self._last_seen_seq = max(self._last_seen_seq,
                                              max((e.get("seq") or 0) for e in events))
                # 每隔一分钟如实说一句在等什么 —— 不然「DSH 早就跑完了、
                # 机器人还在轮询」这种事只能靠翻会话事件才发现（踩过）
                if time.time() - last_wait_log >= 60:
                    last_wait_log = time.time()
                    logger.info("等 DSH 中：已 {} 秒，轮询 {} 次，最新 seq={}，定位到本轮={}",
                                int(time.time() - started), self._polls,
                                self._last_seen_seq, self._our_seq)

                # 进度只统计「本轮之后」的事件，否则会把上一轮的内容当成本轮说过的
                if our_seq is not None:
                    for ev in events:
                        seq = ev.get("seq") or 0
                        if seq <= our_seq:
                            continue
                        etype = ev.get("type")
                        data = ev.get("data") or {}
                        if etype == "tool/call":
                            _tool_seqs.add(seq)
                            nm = str(data.get("name") or "")
                            if nm:
                                progress["tool"] = nm
                        elif etype == "assistant/message":
                            chunk = "".join(
                                b.get("text", "") for b in (data.get("message") or {}).get("content") or []
                                if b.get("type") == "text"
                            )
                            if chunk.strip():
                                progress["text"] = chunk.strip()
                    progress["tool_count"] = len(_tool_seqs)
                progress["elapsed"] = time.time() - started
                if on_progress is not None:
                    try:
                        await on_progress(progress)
                    except Exception:
                        pass
                # 兜底：会话长时间没有任何新事件、而且已经收到正文，就当作跑完了
                newest = max((ev.get("seq") or 0) for ev in events) if events else 0
                if newest <= newest_seq and last_text:
                    idle_polls += 1
                else:
                    idle_polls = 0
                    newest_seq = max(newest_seq, newest)
                if idle_polls >= 20:  # 约 30 秒没动静
                    logger.info("DSH 会话 {} 长时间无新事件，按完成处理", self.session_id)
                    return last_text

                if our_seq is None:
                    continue
                # 找本轮 turn/start 确定 turn 号，再收 assistant 文本
                for ev in events:
                    seq = ev.get("seq") or 0
                    etype = ev.get("type")
                    data = ev.get("data") or {}
                    if etype == "turn/start" and seq < our_seq:
                        our_turn = data.get("turn")
                    elif etype == "assistant/message" and seq > our_seq:
                        txt = "".join(
                            b.get("text", "") for b in (data.get("message") or {}).get("content") or []
                            if b.get("type") == "text"
                        )
                        if txt.strip():
                            last_text = txt.strip()
                        if our_turn is None:
                            our_turn = data.get("turn")
                for ev in events:
                    if ev.get("type") != "turn/end":
                        continue
                    data = ev.get("data") or {}
                    seq = ev.get("seq") or 0
                    # 是不是「我们这一轮」的结束？
                    # 主判据：seq 在本轮用户消息之后；
                    # 兜底判据：事件时间在本轮提交之后 —— 靠 seq 曾经判不出来，
                    # 结果 DSH 早就完成、机器人却一直空转到超时（踩过）。
                    mine = our_seq is not None and seq > our_seq
                    if not mine:
                        etime = (ev.get("time") or 0) / 1000.0
                        mine = bool(etime) and etime >= started_ms / 1000.0 - 5
                    if not mine:
                        continue
                    kind = (data.get("reason") or {}).get("kind")
                    if kind == "completed":
                        return last_text
                    if self._cancel_requested or kind in ("cancelled", "aborted", "interrupted"):
                        logger.info("DSH 本轮已中止（{}）", kind)
                        if self._cancel_requested:
                            tip = "🛑 已经停下了。"
                            if last_text:
                                tip += "\n停下之前它说的：\n" + last_text[:300]
                            raise DshCancelled(tip)
                        return last_text or ""
                    raise DshError("DSH 这轮没跑完（" + str(kind) + "）。")
            # 超时了：让 DSH 把这轮停掉，别在后台空烧额度
            logger.warning("等 DSH 超时：{} 秒内没等到 turn/end，最新 seq={}，本轮={}",
                           int(timeout), self._last_seen_seq, self._our_seq)
            await self.cancel()
            raise DshError("等 DSH 超时了（超过 " + str(int(timeout // 60)) + " 分钟），已经让它停下了。")

    def diagnostics(self) -> dict:
        """给控制台看：这个会话现在在等什么（判断「是不是空跑」用）。"""
        return {
            "session_id": self.session_id,
            "chat_key": self.chat_key,
            "busy": self.busy,
            "cursor": self._cursor,
            "our_seq": self._our_seq,
            "our_turn": self._our_turn,
            "polls": self._polls,
            "last_seen_seq": self._last_seen_seq,
            "cancel_requested": self._cancel_requested,
        }


_AVAIL_CACHE: tuple = (0.0, (False, ""))
_AVAIL_TTL = 20.0          # 探活缓存 20 秒


async def available(force: bool = False) -> tuple:
    """探一下 DSH 通不通（状态面板用）。返回 (是否可用, 说明)。

    带 20 秒缓存 —— 控制台每次刷新都真去探的话要等 1.5 秒（踩过）。
    想强制重测就传 force=True（控制台「重测 DSH」按钮用）。
    """
    global _AVAIL_CACHE
    ts, cached = _AVAIL_CACHE
    if not force and cached[1] and time.time() - ts < _AVAIL_TTL:
        return cached
    r = await _probe()
    _AVAIL_CACHE = (time.time(), r)
    return r


async def _probe() -> tuple:
    headers = dshauth.headers(config.DSH_BASE_URL)
    try:
        async with httpx.AsyncClient(timeout=8) as client:
            for path, payload in (("session/list", {"args": {"_request": {}}}),
                                  ("session.list", {})):
                resp = await client.post(
                    config.DSH_BASE_URL + "/api/" + path, headers=headers,
                    json={"type": "client-request", "rpcId": "ping", "method": path,
                          "payload": payload},
                )
                if resp.status_code == 401:
                    dshauth.forget()
                    return False, "需要鉴权（检查 credentials 里的 browser-session secret）"
                if resp.status_code == 404:
                    continue
                if resp.status_code == 200:
                    body = resp.json()
                    ok = bool((body.get("result") or {}).get("ok"))
                    return (True, "在线") if ok else (False, "接口报错")
                return False, "HTTP " + str(resp.status_code)
        return False, "接口不匹配（DSH 版本变了？）"
    except Exception as e:
        logger.debug("探测 DSH 失败: {}", e)
        return False, "连不上"


_sessions: dict = {}


def all_diagnostics() -> list:
    """所有活着的会话现在在等什么（控制台「问DSH」页用，判断是不是空跑）。"""
    return [s.diagnostics() for s in _sessions.values()]


# --------------------------- 未送达的结果（重启补偿）---------------------------
# 机器人重启时，正在跑的 DSH 任务不会停 —— 它会把这一轮跑完，
# 但机器人已经不在了，结果就没人发给用户（踩过：任务跑完了，QQ 里啥也没有）。
# 所以提交前先落一条记录，拿到结果就删；启动时扫一遍没删的，能补发就补发。
_PENDING_FILE = config.DATA_DIR / "dsh_pending.json"
_PENDING_LOCK = jsonstore.lock_for(_PENDING_FILE)


def _load_pending() -> list:
    raw = jsonstore.load(_PENDING_FILE, [])
    return raw if isinstance(raw, list) else []


def _save_pending(items: list) -> None:
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(_PENDING_FILE, items, indent=2)
    except Exception as e:  # noqa: BLE001
        logger.warning("保存未送达任务失败: {}", e)


def mark_pending(chat_key: str, session_id: str, preview: str) -> str:
    """记下「这一轮还没把结果送出去」。返回记录 id。"""
    pid = "d_" + uuid.uuid4().hex[:8]
    # load + 修改 + save 必须是一个临界区；jsonstore 只保护单次 load/save，
    # 不能阻止两个并发任务互相覆盖刚写入的记录。
    with _PENDING_LOCK:
        items = _load_pending()
        items.append({"id": pid, "chat_key": chat_key, "session_id": session_id,
                      "preview": (preview or "")[:120], "started": time.time()})
        del items[:-20]                  # 最多留 20 条，防止无限涨
        _save_pending(items)
    return pid


def clear_pending(pid: str) -> None:
    with _PENDING_LOCK:
        items = [i for i in _load_pending() if i.get("id") != pid]
        _save_pending(items)


def pending() -> list:
    return _load_pending()


async def recover_pending(max_age_hours: float = 12.0) -> list:
    """启动时扫一遍：上一轮有没有「跑完了但没送达」的结果。

    返回 [(记录id, chat_key, text)]，**不删记录** —— 由调用方发成功后再
    `clear_pending(pid)`。踩过：一开始这里直接删，结果发送失败就永久丢了。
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
            logger.info("未送达的 DSH 任务太久了，丢弃：{}", rec.get("preview", "")[:40])
            continue
        sess = session_for(rec.get("chat_key") or "")
        try:
            events = await sess._history()
        except Exception as e:  # noqa: BLE001
            logger.warning("补发时读会话失败（{}），留着下次再试", e)
            keep.append(rec)
            continue
        started_ms = (rec.get("started") or 0) * 1000.0 - 5000
        text, done = "", False
        for ev in sorted(events, key=lambda e: e.get("seq") or 0):
            if (ev.get("time") or 0) < started_ms:
                continue
            t = ev.get("type")
            d = ev.get("data") or {}
            if t == "assistant/message":
                chunk = "".join(b.get("text", "")
                                for b in (d.get("message") or {}).get("content") or []
                                if b.get("type") == "text")
                if chunk.strip():
                    text = chunk.strip()
            elif t == "turn/end":
                kind = (d.get("reason") or {}).get("kind")
                if kind == "completed":
                    done = True
                elif kind:
                    done = True
                    text = text or ("（上一轮没跑完：" + str(kind) + "）")
        if done:
            out.append((rec.get("id") or "", rec.get("chat_key") or "", text))
            keep.append(rec)          # 先留着，等调用方确认发出去了再删
            logger.info("找到一条没送达的 DSH 结果 [{}]：{} 字",
                        rec.get("chat_key"), len(text))
        else:
            keep.append(rec)             # 还在跑，留着
    # recover 期间可能有新任务写入 pending；只替换本轮扫描过的旧记录，
    # 不要用快照把并发新增的补偿记录覆盖掉。
    with _PENDING_LOCK:
        current = _load_pending()
        newer = [r for r in current if str(r.get("id") or "") not in initial_ids]
        _save_pending((keep + newer)[-20:])
    return out
_generation: dict = {}


def _slot(chat_key: str, generation: int) -> str:
    return chat_key + "#" + str(generation)


def session_for(chat_key: str) -> DshSession:
    gen = _generation.get(chat_key, 0)
    slot = _slot(chat_key, gen)
    if slot not in _sessions:
        _sessions[slot] = DshSession(chat_key, gen)
    return _sessions[slot]


def desktop_session_for(task_id: str) -> DshSession:
    """Give each explicitly submitted desktop background task an isolated DSH session."""
    key = "desktop-background:" + str(task_id)
    slot = _slot(key, 0)
    if slot not in _sessions:
        _sessions[slot] = DshSession(key, 0, namespace="desktop-background")
    return _sessions[slot]


def release_desktop_session(task_id: str) -> None:
    """Drop the in-process approval routing entry without deleting DSH history."""
    _sessions.pop(_slot("desktop-background:" + str(task_id), 0), None)


def reset(chat_key: str) -> None:
    """丢掉当前 DSH 会话，下一条消息开一个全新的会话。"""
    gen = _generation.get(chat_key, 0)
    _sessions.pop(_slot(chat_key, gen), None)
    _generation[chat_key] = gen + 1
