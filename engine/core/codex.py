"""本机 Codex app-server 桥接。

通过 `codex app-server --stdio` 的 JSON-RPC 接口工作，不模拟 ChatGPT/Codex
桌面窗口，也不需要 OpenAI API Key。每个 QQ 私聊保留一个 Codex thread。
"""
import asyncio
import base64
import binascii
import json
import logging
import os
import shutil
import sys
import time
from dataclasses import dataclass
from logging.handlers import RotatingFileHandler
from pathlib import Path

from nonebot.log import logger

from . import config, jsonstore


class CodexError(RuntimeError):
    pass


class CodexCancelled(CodexError):
    pass


@dataclass
class CodexAnswer:
    text: str = ""
    images: list[str] | None = None

    def __post_init__(self):
        self.images = list(self.images or [])


def executable() -> str:
    configured = str(getattr(config, "CODEX_EXECUTABLE", "") or "").strip()
    if configured and Path(configured).is_file():
        return configured
    found = shutil.which("codex")
    if found:
        return found
    # Windows 安装版的稳定兜底：版本目录会变化，所以从 OpenAI\Codex\bin 找。
    if sys.platform == "win32":
        root = Path(os.environ.get("LOCALAPPDATA", "")) / "OpenAI" / "Codex" / "bin"
        hits = sorted(root.glob("*\\codex.exe"), key=lambda p: p.stat().st_mtime, reverse=True)
        if hits:
            return str(hits[0])
    return ""


def _env() -> dict:
    env = os.environ.copy()
    home = str(getattr(config, "CODEX_HOME", "") or "").strip()
    if home:
        env["CODEX_HOME"] = home
    # Codex CLI 在 Windows 上有时只看 HOME；同时给 USERPROFILE，避免机器人从
    # 其他工作目录启动时误报“找不到 home directory”。
    profile = env.get("USERPROFILE") or str(Path.home())
    env.setdefault("HOME", profile)
    env.setdefault("USERPROFILE", profile)
    return env


def _sandbox() -> str:
    value = str(getattr(config, "CODEX_SANDBOX", "read-only") or "read-only").strip()
    return value if value in {"read-only", "workspace-write", "danger-full-access"} else "read-only"


_SESSION_MAP = config.DATA_DIR / "codex_sessions.json"
_COMPLETED_TTL_SECONDS = 5 * 60
_COMPLETED_MAX_ITEMS = 128


def _load_session_map() -> dict:
    data = jsonstore.load(_SESSION_MAP, {})
    return data if isinstance(data, dict) else {}


def _save_session_map(data: dict) -> None:
    try:
        _SESSION_MAP.parent.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(_SESSION_MAP, data, indent=2)
    except OSError as e:
        logger.debug("保存 Codex 会话映射失败：{}", e)


class _Server:
    def __init__(self):
        self.proc = None
        self.initialized = False
        self.reader_task = None
        self.stderr_task = None
        self.next_id = 0
        self.pending = {}
        self.turn_waiters = {}
        self.turn_text = {}
        self.turn_images = {}
        self.turn_started_at = {}
        self.turn_threads = {}
        self.turn_errors = {}
        self.completed_turns = {}
        self.completed_turn_times = {}
        self.resumed_threads = set()
        self.lock = asyncio.Lock()

    async def ensure(self) -> None:
        if self.initialized and self.proc and self.proc.returncode is None:
            return
        async with self.lock:
            if self.initialized and self.proc and self.proc.returncode is None:
                return
            exe = executable()
            if not exe:
                raise CodexError("找不到本机 Codex 程序。请在控制台填写 CODEX_EXECUTABLE。")
            try:
                kwargs = {
                    "stdin": asyncio.subprocess.PIPE,
                    "stdout": asyncio.subprocess.PIPE,
                    # Codex 的鉴权、限流和上游断线原因通常只写 stderr；
                    # 丢弃它会让 QQ 侧只能看到一个没有信息量的“失败”。
                    "stderr": asyncio.subprocess.PIPE,
                    "env": _env(),
                }
                if sys.platform == "win32":
                    kwargs["creationflags"] = 0x08000000  # CREATE_NO_WINDOW
                self.proc = await asyncio.create_subprocess_exec(
                    exe, "app-server", "--stdio", limit=128 * 1024 * 1024, **kwargs)
            except Exception as e:  # noqa: BLE001
                raise CodexError("启动本机 Codex 失败：" + str(e)) from e
            self.resumed_threads.clear()
            self.stderr_task = asyncio.create_task(self._stderr_loop(self.proc))
            self.reader_task = asyncio.create_task(self._read_loop())
            try:
                await self.request("initialize", {
                    "clientInfo": {
                        "name": "qq-deepseek-bot",
                        "title": "QQ Codex Bridge",
                        "version": "0.1.0",
                    },
                    "capabilities": {"experimentalApi": False},
                })
                await self.notify("initialized", {})
                self.initialized = True
            except Exception as e:  # noqa: BLE001
                await self.close()
                if isinstance(e, CodexError):
                    raise
                raise CodexError("Codex app-server 初始化失败：" + str(e)) from e

    async def notify(self, method: str, params: dict | None = None) -> None:
        if not self.proc or self.proc.returncode is not None or not self.proc.stdin:
            raise CodexError("Codex 通道已经断开。")
        payload = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            payload["params"] = params
        self.proc.stdin.write((json.dumps(payload, ensure_ascii=False) + "\n").encode())
        await self.proc.stdin.drain()

    async def _stderr_loop(self, proc) -> None:
        """保留 app-server 的诊断输出，不让 stderr 管道反过来堵住进程。"""
        if not proc or not proc.stderr:
            return
        path = Path(os.getenv("BOT_LOG_DIR") or config.PROJECT_ROOT / "logs") / "codex-stderr.log"
        handler = None
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            handler = RotatingFileHandler(path, maxBytes=2 * 1024 * 1024,
                                          backupCount=3, encoding="utf-8")
            handler.setFormatter(logging.Formatter("%(asctime)s %(message)s"))
            notified = False
            while True:
                line = await proc.stderr.readline()
                if not line:
                    break
                text = line.decode(errors="replace").strip()
                if not text:
                    continue
                handler.emit(logging.LogRecord("codex-stderr", logging.WARNING,
                                               __file__, 0, text, (), None))
                if not notified:
                    logger.warning("Codex 有诊断输出，详情见 logs/codex-stderr.log")
                    notified = True
        except asyncio.CancelledError:
            raise
        except Exception as e:  # noqa: BLE001
            logger.warning("写入 Codex stderr 日志失败：{}", e)
        finally:
            if handler is not None:
                handler.close()

    async def request(self, method: str, params: dict | None = None) -> dict:
        await self.ensure() if method != "initialize" else None
        if not self.proc or self.proc.returncode is not None or not self.proc.stdin:
            raise CodexError("Codex 通道已经断开。")
        self.next_id += 1
        request_id = self.next_id
        future = asyncio.get_running_loop().create_future()
        self.pending[request_id] = future
        payload = {"jsonrpc": "2.0", "id": request_id, "method": method}
        if params is not None:
            payload["params"] = params
        self.proc.stdin.write((json.dumps(payload, ensure_ascii=False) + "\n").encode())
        await self.proc.stdin.drain()
        try:
            # thread/start、thread/resume、turn/start 在首次唤醒模型或恢复历史时
            # 可能明显慢于普通 JSON-RPC；固定 30 秒会把正常任务误报成断线。
            timeout = 120 if method in {"thread/start", "thread/resume", "turn/start"} else 30
            result = await asyncio.wait_for(future, timeout=timeout)
        except asyncio.TimeoutError as e:
            self.pending.pop(request_id, None)
            raise CodexError("Codex 通道响应超时（" + method + "）。") from e
        if "error" in result:
            err = result.get("error") or {}
            raise CodexError("Codex 接口失败：" + str(err.get("message") or err))
        return result.get("result") or {}

    async def _read_loop(self) -> None:
        try:
            while self.proc and self.proc.stdout:
                line = await self.proc.stdout.readline()
                if not line:
                    break
                try:
                    message = json.loads(line.decode(errors="replace"))
                except json.JSONDecodeError:
                    continue
                request_id = message.get("id")
                if request_id is not None and request_id in self.pending:
                    future = self.pending.pop(request_id)
                    if not future.done():
                        future.set_result(message)
                    continue
                method = message.get("method") or ""
                params = message.get("params") or {}
                # Delta 通知直接带 turnId；turn/completed 通知按协议把 id
                # 放在 params.turn.id 里。两种格式都要兼容，否则本轮会
                # 一直等到超时，表现成“Codex 不回话”。
                turn = params.get("turn") or {}
                turn_id = str(params.get("turnId") or turn.get("id") or "")
                if not turn_id:
                    # 兼容少数版本的 item 通知：只有 threadId，没有 turnId。
                    thread_id = str(params.get("threadId") or "")
                    matches = [tid for tid, thread in self.turn_threads.items()
                               if thread_id and thread == thread_id]
                    if len(matches) == 1:
                        turn_id = matches[0]
                if method == "item/agentMessage/delta" and turn_id:
                    delta = str(params.get("delta") or "")
                    if delta:
                        self.turn_text[turn_id] = self.turn_text.get(turn_id, "") + delta
                elif method == "item/completed" and turn_id:
                    # 某些版本可能不发 delta，只在 item/completed 里给完整文本。
                    item = params.get("item") or {}
                    if item.get("type") == "agentMessage":
                        text = item.get("text") or item.get("content") or ""
                        if isinstance(text, list):
                            text = "".join(
                                str(part.get("text") or "")
                                for part in text
                                if isinstance(part, dict)
                            )
                        if text:
                            self.turn_text[turn_id] = str(text)
                    if item.get("type") == "imageGeneration":
                        path = self._image_path_from_item(item)
                        if path:
                            self.turn_images.setdefault(turn_id, []).append(path)
                        else:
                            path = self._save_image_result(turn_id, item.get("result"))
                            if path:
                                self.turn_images.setdefault(turn_id, []).append(path)
                elif method == "error" and turn_id:
                    # 官方协议中 error 是“本轮失败的通知”，随后仍会发
                    # turn/completed(status=failed)。ResponseStreamDisconnected
                    # 里还可能带 Reconnecting N/5，不能在这里提前结束本轮，
                    # 否则 Codex 自己的重连机会会被机器人抢先杀掉。
                    err = params.get("error") or params.get("message") or "执行失败"
                    detail = str(err)
                    self.turn_errors[turn_id] = CodexError("Codex 执行失败：" + detail)
                    logger.warning("Codex 本轮收到错误通知，等待最终状态：{}", detail[:500])
                    continue
                elif method == "turn/completed" and turn_id:
                    status = str((params.get("turn") or {}).get("status") or "")
                    stored_error = self.turn_errors.pop(turn_id, None)
                    if stored_error is not None and status not in {"completed", "success"}:
                        outcome = stored_error
                    elif status and status not in {"completed", "success"}:
                        outcome = CodexError("Codex 这轮没有完成：" + status)
                    else:
                        for path in self._scan_generated_images(turn_id):
                            self.turn_images.setdefault(turn_id, []).append(path)
                        images = list(dict.fromkeys(self.turn_images.pop(turn_id, [])))
                        outcome = CodexAnswer(
                            text=self.turn_text.pop(turn_id, "").strip(),
                            images=images,
                        )
                    waiter = self.turn_waiters.get(turn_id)
                    if waiter and not waiter.done():
                        if isinstance(outcome, Exception):
                            waiter.set_exception(outcome)
                        else:
                            waiter.set_result(outcome)
                    else:
                        # turn/start 的响应和 turn/completed 可能挨得太近；先缓存，
                        # 等 ask() 注册 waiter 后再取，避免“明明完成却等到超时”。
                        self.completed_turns[turn_id] = outcome
                        self.completed_turn_times[turn_id] = time.monotonic()
                        self._prune_completed_turns()
        except asyncio.CancelledError:
            raise
        except Exception as e:  # noqa: BLE001
            logger.warning("Codex 通道读取异常：{}", e)
        finally:
            err = CodexError("Codex 通道已断开。")
            for future in list(self.pending.values()):
                if not future.done():
                    future.set_exception(err)
            for future in list(self.turn_waiters.values()):
                if not future.done():
                    future.set_exception(err)

    @staticmethod
    def _image_path_from_item(item: dict) -> str:
        raw = item.get("savedPath") or item.get("path") or ""
        if not raw:
            return ""
        path = Path(str(raw).removeprefix("file:///"))
        return str(path) if path.is_file() else ""

    def _save_image_result(self, turn_id: str, result) -> str:
        if not result:
            return ""
        raw = str(result)
        if raw.startswith("data:") and "," in raw:
            raw = raw.split(",", 1)[1]
        try:
            data = base64.b64decode(raw, validate=True)
        except (ValueError, binascii.Error):
            return ""
        if not data or len(data) > 32 * 1024 * 1024:
            return ""
        path = config.TMP_DIR / "codex" / (turn_id + "-" + str(len(self.turn_images.get(turn_id, []))) + ".png")
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            return str(path)
        except OSError as e:
            logger.warning("保存 Codex 图片失败：{}", e)
            return ""

    def _scan_generated_images(self, turn_id: str) -> list[str]:
        thread_id = self.turn_threads.get(turn_id, "")
        if not thread_id:
            return []
        root = Path(_env().get("CODEX_HOME") or (Path.home() / ".codex"))
        folder = root / "generated_images" / thread_id
        started = self.turn_started_at.get(turn_id, time.time()) - 2
        if not folder.is_dir():
            return []
        return [
            str(path) for path in sorted(folder.iterdir(), key=lambda p: p.stat().st_mtime)
            if path.is_file() and path.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}
            and path.stat().st_mtime >= started
        ]

    async def close(self) -> None:
        if self.reader_task:
            self.reader_task.cancel()
        if self.stderr_task:
            self.stderr_task.cancel()
        await asyncio.gather(*(task for task in (self.reader_task, self.stderr_task)
                               if task is not None), return_exceptions=True)
        if self.proc and self.proc.returncode is None:
            self.proc.kill()
            await self.proc.wait()
        self.proc = None
        self.initialized = False
        self.resumed_threads.clear()
        self.completed_turns.clear()
        self.completed_turn_times.clear()
        self.turn_errors.clear()
        self.reader_task = None
        self.stderr_task = None

    async def close_if_idle(self) -> None:
        """保留 app-server，给上游流重连和连续任务留出机会。

        以前每轮都 kill app-server，会把 Codex 正在进行的 Reconnecting
        直接截断，也让桌面端/机器人反复争抢同一条 thread。真正退出机器
        人时由 bot.py 显式调用 close()。
        """
        return

    def _prune_completed_turns(self, now: float | None = None) -> None:
        """Keep the pre-waiter race buffer short-lived and strictly bounded."""
        now = time.monotonic() if now is None else float(now)
        for turn_id, saved_at in list(self.completed_turn_times.items()):
            if now - saved_at > _COMPLETED_TTL_SECONDS:
                self.completed_turn_times.pop(turn_id, None)
                self.completed_turns.pop(turn_id, None)
        if len(self.completed_turns) > _COMPLETED_MAX_ITEMS:
            oldest = sorted(self.completed_turn_times.items(), key=lambda item: item[1])
            overflow = len(self.completed_turns) - _COMPLETED_MAX_ITEMS
            for turn_id, _ in oldest[:overflow]:
                self.completed_turn_times.pop(turn_id, None)
                self.completed_turns.pop(turn_id, None)


class CodexSession:
    def __init__(self, chat_key: str):
        self.chat_key = chat_key
        self.thread_id = str(_load_session_map().get(chat_key) or "")
        self.busy = False
        self.turn_id = ""
        self.last_turn_id = ""
        self._lock = asyncio.Lock()

    async def ask(self, prompt: str) -> str:
        async with self._lock:
            self.busy = True
            try:
                await _SERVER.ensure()
                if not self.thread_id:
                    start_params = {
                        "cwd": str(getattr(config, "CODEX_CWD", "") or config.PROJECT_ROOT),
                        "ephemeral": False,
                        "approvalPolicy": "never",
                        "sandbox": _sandbox(),
                    }
                    model = str(getattr(config, "CODEX_MODEL", "") or "").strip()
                    if model:
                        start_params["model"] = model
                    started = await _SERVER.request("thread/start", start_params)
                    self.thread_id = str((started.get("thread") or {}).get("id") or "")
                    if not self.thread_id:
                        raise CodexError("Codex 没返回会话 id。")
                    session_map = _load_session_map()
                    session_map[self.chat_key] = self.thread_id
                    _save_session_map(session_map)
                elif self.thread_id not in _SERVER.resumed_threads:
                    resume_params = {
                        "threadId": self.thread_id,
                        "cwd": str(getattr(config, "CODEX_CWD", "") or config.PROJECT_ROOT),
                        "approvalPolicy": "never",
                        "sandbox": _sandbox(),
                    }
                    model = str(getattr(config, "CODEX_MODEL", "") or "").strip()
                    if model:
                        resume_params["model"] = model
                    await _SERVER.request("thread/resume", resume_params)
                    _SERVER.resumed_threads.add(self.thread_id)
                turn_params = {
                    "threadId": self.thread_id,
                    "input": [{"type": "text", "text": prompt}],
                }
                model = str(getattr(config, "CODEX_MODEL", "") or "").strip()
                if model:
                    turn_params["model"] = model
                started = await _SERVER.request("turn/start", turn_params)
                self.turn_id = str((started.get("turn") or {}).get("id") or "")
                if not self.turn_id:
                    raise CodexError("Codex 没返回本轮 id。")
                self.last_turn_id = self.turn_id
                _SERVER.turn_started_at[self.turn_id] = time.time()
                _SERVER.turn_threads[self.turn_id] = self.thread_id
                waiter = asyncio.get_running_loop().create_future()
                _SERVER.turn_waiters[self.turn_id] = waiter
                _SERVER._prune_completed_turns()
                queued = _SERVER.completed_turns.pop(self.turn_id, None)
                _SERVER.completed_turn_times.pop(self.turn_id, None)
                if queued is not None:
                    if isinstance(queued, Exception):
                        waiter.set_exception(queued)
                    else:
                        waiter.set_result(queued)
                timeout = float(getattr(config, "CODEX_TIMEOUT", 1800) or 1800)
                try:
                    return await asyncio.wait_for(waiter, timeout=max(30, timeout))
                except asyncio.TimeoutError as e:
                    await self.cancel()
                    raise CodexError("等 Codex 超时了（超过 " + str(int(timeout // 60)) + " 分钟）。") from e
                finally:
                    _SERVER.turn_waiters.pop(self.turn_id, None)
                    _SERVER.turn_text.pop(self.turn_id, None)
                    _SERVER.turn_images.pop(self.turn_id, None)
                    _SERVER.turn_errors.pop(self.turn_id, None)
                    _SERVER.turn_started_at.pop(self.turn_id, None)
                    _SERVER.turn_threads.pop(self.turn_id, None)
                    await _SERVER.close_if_idle()
            finally:
                self.turn_id = ""
                self.busy = False
                await _SERVER.close_if_idle()

    async def cancel(self) -> bool:
        if not self.busy or not self.turn_id:
            return False
        try:
            await _SERVER.request("turn/interrupt", {
                "threadId": self.thread_id,
                "turnId": self.turn_id,
            })
        except Exception as e:  # noqa: BLE001
            logger.debug("叫停 Codex 失败：{}", e)
        return True

    def diagnostics(self) -> dict:
        return {"chat_key": self.chat_key, "thread_id": self.thread_id,
                "busy": self.busy, "turn_id": self.turn_id or self.last_turn_id}


_SERVER = _Server()
_SESSIONS: dict[str, CodexSession] = {}


def session_for(chat_key: str) -> CodexSession:
    if chat_key not in _SESSIONS:
        _SESSIONS[chat_key] = CodexSession(chat_key)
    return _SESSIONS[chat_key]


def all_diagnostics() -> list:
    return [s.diagnostics() for s in _SESSIONS.values()]


async def available() -> tuple[bool, str]:
    exe = executable()
    if not exe:
        return False, "找不到 Codex 程序"
    try:
        await _SERVER.ensure()
        return True, "本机 Codex 已登录，可用 app-server"
    except CodexError as e:
        return False, str(e)


async def close() -> None:
    await _SERVER.close()
