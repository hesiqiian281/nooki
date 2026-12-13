"""Private desktop-token service gate; authorization remains owned by MAIN.

No tool broker, draft store, file sink, screenshot or dialogue history here.
"""
import asyncio
import re
import time

from . import owned_draft_model as model


async def read_body(request, limit):
    """Strict duplicate-key JSON and bounded read, including chunked bodies."""
    try:
        declared = request.headers.get("content-length")
        if declared is not None and (not str(declared).isdigit() or int(declared) > limit):
            raise model.DraftModelError("invalid_body")
        async with asyncio.timeout(5):
            raw = bytearray()
            async for chunk in request.stream():
                if len(raw) + len(chunk) > limit:
                    raise model.DraftModelError("body_limit")
                raw.extend(chunk)
            return model._json(raw)
    except asyncio.CancelledError:
        raise
    except model.DraftModelError:
        raise
    except Exception:
        raise model.DraftModelError("invalid_body") from None


class OwnedDraftService:
    def __init__(self, *, acquire, release, call=None):
        self.acquire, self.release = acquire, release
        self.call = call or model.run_turn
        self.retired = set()
        self.active = None
        self.closed = False

    def _id(self, value):
        if type(value) is not str or not re.fullmatch(r"[a-f0-9]{48}", value):
            raise model.DraftModelError("invalid_request")
        return value

    def _retire(self, request_id):
        if request_id in self.retired:
            raise model.DraftModelError("replayed")
        if len(self.retired) >= 4096:
            raise model.DraftModelError("request_limit")
        self.retired.add(request_id)

    def state(self, raw):
        if not model._exact(raw, ["requestId"]):
            raise model.DraftModelError("invalid_request")
        request_id = self._id(raw["requestId"])
        return {"ok": True, "known": request_id in self.retired,
                "settling": bool(self.active and self.active["id"] == request_id and not self.active["task"].done())}

    def cancel(self, raw):
        if not model._exact(raw, ["requestId"]):
            raise model.DraftModelError("invalid_request")
        request_id = self._id(raw["requestId"])
        # Tombstone also prevents cancel-before-start racing into a model send.
        if request_id not in self.retired:
            self._retire(request_id)
        row = self.active
        if row and row["id"] == request_id and not row["cancelled"]:
            row["cancelled"] = True
            row["task"].cancel()
        return self.state(raw)

    def shutdown(self):
        self.closed = True
        if self.active:
            self.cancel({"requestId": self.active["id"]})

    async def run(self, raw, disconnected):
        if self.closed:
            raise model.DraftModelError("unavailable")
        if not model._exact(raw, ["request", "expiresAtMs"]):
            raise model.DraftModelError("invalid_request")
        # Detached, fully validated contract before claiming shared lock.
        encoded = model._encode(raw["request"])
        if len(encoded) > model.REQUEST_BYTES:
            raise model.DraftModelError("invalid_request")
        request = model._json(encoded)
        model._validate(request, model._snapshot())
        deadline = raw["expiresAtMs"]
        if type(deadline) not in (int, float) or not 0 < deadline - time.time() * 1000 <= 30000:
            raise model.DraftModelError("expired")
        request_id = self._id(request["requestId"])
        if request_id in self.retired:
            raise model.DraftModelError("replayed")
        if self.active or not self.acquire():
            raise model.DraftModelError("busy")
        try:
            self._retire(request_id)
            task = asyncio.create_task(self.call(request, expires_at_ms=deadline))
        except BaseException:
            self.release()
            raise
        row = {"id": request_id, "task": task, "cancelled": False}
        self.active = row

        def settled(done):
            # Retrieve even a late failure without logging its private exception.
            if not done.cancelled():
                done.exception()
            if self.active is row:
                self.active = None
                self.release()
        task.add_done_callback(settled)
        try:
            while not task.done():
                if row["cancelled"] or time.time() * 1000 >= deadline or await disconnected():
                    self.cancel({"requestId": request_id})
                    return {"ok": False, "status": "cancelled", "settling": not task.done()}
                await asyncio.wait({task}, timeout=min(.05, max(.001, (deadline - time.time() * 1000) / 1000)))
            if row["cancelled"] or time.time() * 1000 >= deadline or await disconnected():
                return {"ok": False, "status": "cancelled", "settling": False}
            # Do not return data if config changed after a custom/delayed adapter.
            model._validate(request, model._snapshot())
            return {"ok": True, "action": task.result()}
        except asyncio.CancelledError:
            self.cancel({"requestId": request_id})
            raise
        except model.DraftModelError:
            raise
        except Exception:
            self.cancel({"requestId": request_id})
            raise model.DraftModelError("adapter_failed") from None
