"""One-shot, fail-closed broker for DSH tool approval in the desktop shell."""
import asyncio
import json
import math
import secrets

_MAX_PENDING = 8
_MAX_DETAILS_CHARS = 12_000
_RESPONSE_TIMEOUT = 120.0


def _safe_timeout(value: float, maximum: float) -> float:
    try:
        timeout = float(value)
    except (TypeError, ValueError, OverflowError):
        return 0.0
    if not math.isfinite(timeout):
        return 0.0
    return min(max(0.0, timeout), maximum)


class DesktopApprovalBroker:
    def __init__(self):
        self._queue: asyncio.Queue[str] = asyncio.Queue(maxsize=_MAX_PENDING)
        self._pending: dict[str, dict] = {}

    async def request(self, payload: dict, timeout: float = _RESPONSE_TIMEOUT) -> bool:
        if not isinstance(payload, dict):
            return False
        request_id = secrets.token_urlsafe(24)
        loop = asyncio.get_running_loop()
        future = loop.create_future()
        try:
            details = json.dumps(payload, ensure_ascii=False, indent=2, default=str)
        except (TypeError, ValueError, RecursionError):
            details = "请求详情无法安全显示；本次操作只能拒绝。"
            can_approve = False
        else:
            can_approve = len(details) <= _MAX_DETAILS_CHARS
            if not can_approve:
                details = details[:_MAX_DETAILS_CHARS] + "\n…（内容超限，已截断；不能批准）"
        item = {
            "request_id": request_id,
            "details": details,
            "can_approve": can_approve,
        }
        entry = {"future": future, "item": item, "delivered": False}
        self._pending[request_id] = entry
        try:
            self._queue.put_nowait(request_id)
        except asyncio.QueueFull:
            self._pending.pop(request_id, None)
            return False
        try:
            return bool(await asyncio.wait_for(
                future, timeout=_safe_timeout(timeout, _RESPONSE_TIMEOUT),
            ))
        except asyncio.TimeoutError:
            return False
        finally:
            self._pending.pop(request_id, None)
            if not future.done():
                future.cancel()

    async def next_request(self, timeout: float = 10.0) -> dict | None:
        deadline = asyncio.get_running_loop().time() + _safe_timeout(timeout, 10.0)
        while True:
            remaining = deadline - asyncio.get_running_loop().time()
            if remaining <= 0:
                return None
            try:
                request_id = await asyncio.wait_for(self._queue.get(), timeout=remaining)
            except asyncio.TimeoutError:
                return None
            entry = self._pending.get(request_id)
            if not entry or entry["future"].done():
                continue
            entry["delivered"] = True
            return dict(entry["item"])

    def respond(self, request_id: str, approved: bool) -> bool:
        entry = self._pending.get(str(request_id or ""))
        if (not entry or not entry["delivered"] or entry["future"].done()
                or type(approved) is not bool):
            return False
        if approved and not entry["item"]["can_approve"]:
            return False
        entry["future"].set_result(approved)
        return True


broker = DesktopApprovalBroker()
