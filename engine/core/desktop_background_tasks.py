"""Explicit, opt-in DSH background tasks for the local desktop application.

These tasks use independent DSH sessions and remain separate from desktop GUI
approval/run state. Incomplete tasks are never resumed automatically on restart.
"""
from __future__ import annotations

import asyncio
import copy
import time
import uuid
from pathlib import Path

from . import config, dsh, jsonstore

_ACTIVE = {"queued", "running", "cancelling"}
_TERMINAL = {"completed", "failed", "cancelled", "interrupted"}
_MAX_TASKS = 40
_MAX_PROMPT = 8000
_MAX_RESULT = 20_000
_MAX_PROGRESS = 500
_TASK_TIMEOUT = 4 * 60 * 60


class DesktopBackgroundTaskManager:
    def __init__(self, path: Path | None = None, dsh_client=dsh):
        self.path = Path(path or config.DATA_DIR / "desktop_background_tasks.json")
        self.dsh = dsh_client
        self.tasks: dict[str, dict] = {}
        self.sessions: dict[str, object] = {}
        self.runners: dict[str, asyncio.Task] = {}
        self._lock = asyncio.Lock()
        self._initialized = False
        self._store_error = ""
        self._last_saved_at: dict[str, float] = {}
        self._probe_cache: tuple[bool, str] | None = None
        self._probe_at = 0.0

    async def initialize(self) -> None:
        if self._initialized:
            return
        try:
            saved = jsonstore.load(self.path, {"tasks": []})
            rows = saved.get("tasks", []) if isinstance(saved, dict) else []
            if not isinstance(rows, list):
                raise ValueError("后台任务记录格式无效")
            for row in rows[-_MAX_TASKS:]:
                if not isinstance(row, dict):
                    continue
                task_id = str(row.get("id") or "")
                if len(task_id) != 32 or any(ch not in "0123456789abcdef" for ch in task_id):
                    continue
                self.tasks[task_id] = self._clean_record(row)
        except Exception:
            self._store_error = "后台任务记录无法安全读取；未覆盖原文件。"
            self._initialized = True
            return

        stale = [row for row in self.tasks.values() if row.get("status") in _ACTIVE]
        for row in stale:
            row["status"] = "interrupted"
            row["updated_at"] = time.time()
            row["error"] = "应用上次退出时任务仍在执行；本次没有自动续跑，已尝试请求 DSH 停止，请在 DSH 中核对。"
            try:
                session = self.dsh.desktop_session_for(row["id"])
                await asyncio.wait_for(session.cancel(), timeout=3)
            except Exception:
                row["error"] = "应用上次退出时任务仍在执行；本次没有自动续跑。无法确认 DSH 是否已停止，请在 DSH 中核对。"
            finally:
                self.dsh.release_desktop_session(row["id"])
        self._initialized = True
        if stale:
            self._persist()

    def _clean_record(self, row: dict) -> dict:
        status = row.get("status")
        if status not in _ACTIVE | _TERMINAL:
            status = "failed"
        progress = row.get("progress") if isinstance(row.get("progress"), dict) else {}
        return {
            "id": str(row.get("id") or ""),
            "prompt": str(row.get("prompt") or "")[:_MAX_PROMPT],
            "scope": str(row.get("scope") or ""),
            "status": status,
            "created_at": float(row.get("created_at") or time.time()),
            "updated_at": float(row.get("updated_at") or time.time()),
            "session_id": str(row.get("session_id") or "")[:100],
            "progress": {
                "elapsed": max(0, int(progress.get("elapsed") or 0)),
                "tool": str(progress.get("tool") or "")[:100],
                "tool_count": max(0, int(progress.get("tool_count") or 0)),
                "text": str(progress.get("text") or "")[:_MAX_PROGRESS],
            },
            "result": str(row.get("result") or "")[:_MAX_RESULT],
            "error": str(row.get("error") or "")[:1000],
            "cancel_requested": bool(row.get("cancel_requested")),
            "cancel_acknowledged": bool(row.get("cancel_acknowledged")),
        }

    def _persist(self) -> None:
        if self._store_error:
            return
        try:
            rows = sorted(self.tasks.values(), key=lambda item: item["created_at"])[-_MAX_TASKS:]
            self.tasks = {row["id"]: row for row in rows}
            jsonstore.dump(self.path, {"version": 1, "tasks": rows})
        except Exception:
            self._store_error = "无法保存后台任务状态；后续不会再接受新任务。"

    async def _availability(self, force: bool = False) -> tuple[bool, str]:
        if self._store_error:
            return False, self._store_error
        if not force and self._probe_cache is not None and time.time() - self._probe_at < 15:
            return self._probe_cache
        try:
            self.dsh._events_mux_url(config.DSH_BASE_URL)
        except Exception as exc:
            result = (False, str(exc) or "桌面后台任务仅支持本机 DSH。")
            self._probe_cache = result
            self._probe_at = time.time()
            return result
        try:
            available, reason = await self.dsh.available(force=force)
            result = (bool(available), str(reason or ("在线" if available else "DSH 不可用")))
        except Exception:
            result = (False, "DSH 状态暂时无法读取。")
        self._probe_cache = result
        self._probe_at = time.time()
        return result

    async def status(self, force: bool = False) -> dict:
        await self.initialize()
        available, reason = await self._availability(force)
        rows = sorted(self.tasks.values(), key=lambda item: item["created_at"], reverse=True)[:8]
        public_rows = copy.deepcopy(rows)
        for index, row in enumerate(public_rows):
            if index:
                row["prompt"] = row["prompt"][:1000]
                row["result"] = row["result"][:1000]
        return {
            "ok": True,
            "available": available,
            "reason": reason,
            "scope": str(config.DSH_CWD or ""),
            "tasks": public_rows,
        }

    async def submit(self, prompt: str, confirmed: bool, scope_acknowledged: bool) -> dict:
        await self.initialize()
        text = str(prompt or "").strip()
        if not confirmed or not scope_acknowledged:
            return {"ok": False, "error": "请先确认任务正文和 DSH 可访问目录。"}
        if not text:
            return {"ok": False, "error": "后台任务需要明确的文字说明。"}
        if len(text) > _MAX_PROMPT:
            return {"ok": False, "error": "后台任务正文最多 8000 个字符。"}
        available, reason = await self._availability(force=True)
        if not available:
            return {"ok": False, "error": "DSH 后台任务当前不可用：" + reason}

        async with self._lock:
            active = next((row for row in self.tasks.values() if row["status"] in _ACTIVE), None)
            if active:
                return {"ok": False, "error": "已有一个后台任务正在处理；请等待完成或先取消。", "task_id": active["id"]}
            task_id = uuid.uuid4().hex
            now = time.time()
            row = {
                "id": task_id,
                "prompt": text,
                "scope": str(config.DSH_CWD or ""),
                "status": "queued",
                "created_at": now,
                "updated_at": now,
                "session_id": "",
                "progress": {"elapsed": 0, "tool": "", "tool_count": 0, "text": ""},
                "result": "",
                "error": "",
                "cancel_requested": False,
                "cancel_acknowledged": False,
            }
            self.tasks[task_id] = row
            self._persist()
            if self._store_error:
                self.tasks.pop(task_id, None)
                return {"ok": False, "error": self._store_error}
            self.runners[task_id] = asyncio.create_task(self._run(task_id))
        return {"ok": True, "task": copy.deepcopy(row)}

    async def _run(self, task_id: str) -> None:
        session = self.dsh.desktop_session_for(task_id)
        self.sessions[task_id] = session
        row = self.tasks.get(task_id)
        if not row:
            return
        try:
            if row.get("cancel_requested"):
                raise self.dsh.DshCancelled("任务已取消。")
            row["status"] = "running"
            row["session_id"] = str(session.session_id)
            row["updated_at"] = time.time()
            self._persist()
            await session.ensure()
            row["session_id"] = str(session.session_id)
            row["updated_at"] = time.time()
            self._persist()
            if row.get("cancel_requested"):
                raise self.dsh.DshCancelled("任务已取消。")

            async def on_progress(progress: dict) -> None:
                current = self.tasks.get(task_id)
                if not current:
                    return
                current["progress"] = {
                    "elapsed": max(0, int(progress.get("elapsed") or 0)),
                    "tool": str(progress.get("tool") or "")[:100],
                    "tool_count": max(0, int(progress.get("tool_count") or 0)),
                    "text": str(progress.get("text") or "")[:_MAX_PROGRESS],
                }
                now = time.time()
                if now - self._last_saved_at.get(task_id, 0) >= 10:
                    current["updated_at"] = now
                    self._persist()
                    self._last_saved_at[task_id] = now

            result = await session.ask(row["prompt"], timeout=_TASK_TIMEOUT, on_progress=on_progress)
            if row["status"] != "interrupted":
                row["status"] = "completed"
                row["result"] = str(result or "")[:_MAX_RESULT]
                if not row["result"]:
                    row["error"] = "DSH 报告任务完成，但没有返回文字摘要；请在 DSH 会话中核对结果。"
        except asyncio.CancelledError:
            row["status"] = "interrupted"
            row["error"] = "本机应用已停止等待；请在 DSH 中核对任务是否仍在运行。"
            raise
        except self.dsh.DshCancelled:
            if row["status"] != "interrupted":
                row["status"] = "cancelled"
                row["error"] = "已取消。"
        except Exception as exc:
            if row["status"] != "interrupted":
                row["status"] = "failed"
                row["error"] = str(exc)[:1000] or "DSH 任务失败。"
        finally:
            row["updated_at"] = time.time()
            self._persist()
            self.sessions.pop(task_id, None)
            self.runners.pop(task_id, None)
            self.dsh.release_desktop_session(task_id)

    async def cancel(self, task_id: str) -> dict:
        await self.initialize()
        key = str(task_id or "")
        row = self.tasks.get(key)
        if not row or row["status"] not in _ACTIVE:
            return {"ok": False, "error": "没有可取消的活动后台任务。"}
        row["cancel_requested"] = True
        row["cancel_acknowledged"] = False
        row["status"] = "cancelling"
        row["updated_at"] = time.time()
        self._persist()
        session = self.sessions.get(key)
        if session:
            try:
                confirmed = await asyncio.wait_for(session.request_cancel(), timeout=8)
                row["cancel_acknowledged"] = bool(confirmed)
                if not confirmed:
                    row["error"] = "已发送停止请求，但 DSH 未确认收到；任务仍视为运行中，可重试或在 DSH 中核对。"
                else:
                    row["error"] = "DSH 已确认收到停止请求，正在等待任务结束。"
            except Exception:
                row["cancel_acknowledged"] = False
                row["error"] = "停止请求未获 DSH 确认；任务仍视为运行中，可重试或在 DSH 中核对。"
        else:
            row["error"] = "任务正在启动；停止请求会在 DSH 会话就绪后生效。"
        self._persist()
        return {"ok": True, "task": copy.deepcopy(row)}

    async def shutdown(self) -> None:
        await self.initialize()
        for row in self.tasks.values():
            if row["status"] not in _ACTIVE:
                continue
            row["status"] = "interrupted"
            row["error"] = "应用正在关闭；已请求 DSH 停止。下次启动不会自动续跑，请在 DSH 中核对。"
            row["updated_at"] = time.time()
            session = self.sessions.get(row["id"])
            if session:
                try:
                    await asyncio.wait_for(session.request_cancel(), timeout=6)
                except Exception:
                    row["error"] = "应用正在关闭；无法确认 DSH 已停止。下次启动不会自动续跑，请在 DSH 中核对。"
        self._persist()


manager = DesktopBackgroundTaskManager()
