"""Actual route functions and private gate with synthetic transport/model only."""
import ast
import asyncio
import copy
import hmac
from pathlib import Path
import time
import unittest
from unittest.mock import AsyncMock, patch

from fastapi.responses import JSONResponse
from core import config, owned_draft_model as model, owned_draft_service as service


class Request:
    def __init__(self, raw=b"", token="fixture-token", gone=False):
        self.raw, self.gone = raw, gone
        self.headers = {"authorization": "Bearer " + token}

    async def stream(self):
        yield self.raw

    async def is_disconnected(self):
        return self.gone


class ServiceTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.patches = [patch.object(config, key, val) for key, val in {
            "BASE_URL": "https://fixture.example/v1", "MODEL": "text", "API_KEY": "not-real"}.items()]
        for item in self.patches:
            item.start(); self.addCleanup(item.stop)
        self.locked = False
        self.release_count = 0
        self.call = AsyncMock(return_value={"tool": "owned_draft_finish", "arguments": {"expectedVersion": 0}})
        self.gate = service.OwnedDraftService(acquire=self.acquire, release=self.release, call=self.call)
        self.addCleanup(self.gate.shutdown)

    def acquire(self):
        if self.locked:
            return False
        self.locked = True
        return True

    def release(self):
        self.locked = False
        self.release_count += 1

    def body(self, request_id="a" * 48):
        public = model.summary()
        return {"request": {"protocol": "owned-draft-model/v1", "requestId": request_id,
            "recipient": {k: public[k] for k in ("recipient", "model", "revision")},
            "task": "合成任务", "draft": {"version": 0, "text": ""},
            "tools": copy.deepcopy(model.TOOLS), "maxOutputTokens": 512}, "expiresAtMs": time.time() * 1000 + 20000}

    def routes(self):
        path = Path(__file__).parent / "plugins/desktop_app.py"
        tree = ast.parse(path.read_text(encoding="utf-8"))
        names = {"_authorized", "_error", "_owned_draft_recipient", "_owned_draft_turn", "_owned_draft_control"}
        functions = [n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name in names]
        scope = {"Request": Request, "JSONResponse": JSONResponse, "hmac": hmac, "_APP_TOKEN": "fixture-token",
                 "owned_draft_model": model, "owned_draft_service": service, "_OWNED_DRAFT_SERVICE": self.gate}
        exec(compile(ast.Module(body=functions, type_ignores=[]), str(path), "exec"), scope)
        return scope

    async def test_actual_routes_auth_before_body_or_model(self):
        routes = self.routes()
        for name in ["_owned_draft_recipient", "_owned_draft_turn", "_owned_draft_control"]:
            with patch.object(service, "read_body", new=AsyncMock()) as read:
                response = await routes[name](Request(token="wrong"))
                self.assertEqual(response.status_code, 401)
                read.assert_not_awaited()
        self.call.assert_not_awaited()

    async def test_actual_route_success_one_call_and_no_text_status(self):
        result = await self.routes()["_owned_draft_turn"](Request(model._encode(self.body())))
        self.assertTrue(result["ok"])
        self.call.assert_awaited_once()
        await asyncio.sleep(0)
        self.assertFalse(self.locked)
        state = self.gate.state({"requestId": "a" * 48})
        self.assertEqual(state, {"ok": True, "known": True, "settling": False})
        self.assertNotIn("合成任务", str(state))

    async def test_actual_route_rejects_extra_fields_and_oversize(self):
        body = self.body(); body["approved"] = True
        for raw in [model._encode(body), b" " * (model.REQUEST_BYTES + 257)]:
            response = await self.routes()["_owned_draft_turn"](Request(raw))
            self.assertEqual(response.status_code, 400)
        self.call.assert_not_awaited()
        self.assertFalse(self.locked)

    async def test_replay_and_cancel_before_start(self):
        body = self.body()
        await self.gate.run(body, AsyncMock(return_value=False))
        await asyncio.sleep(0)
        with self.assertRaisesRegex(model.DraftModelError, "replayed"):
            await self.gate.run(body, AsyncMock(return_value=False))
        body = self.body("b" * 48)
        self.gate.cancel({"requestId": "b" * 48})
        with self.assertRaisesRegex(model.DraftModelError, "replayed"):
            await self.gate.run(body, AsyncMock(return_value=False))
        self.assertEqual(self.call.await_count, 1)

    async def test_shared_busy_does_not_queue_or_call(self):
        self.locked = True
        with self.assertRaisesRegex(model.DraftModelError, "busy"):
            await self.gate.run(self.body(), AsyncMock(return_value=False))
        self.call.assert_not_awaited()

    async def test_cancel_ignoring_adapter_retains_lock_until_actual_settlement(self):
        started, cancelled, finish = asyncio.Event(), asyncio.Event(), asyncio.Event()
        async def delayed(*_, **__):
            started.set()
            try:
                await finish.wait()
            except asyncio.CancelledError:
                cancelled.set()
                await finish.wait()
            return {"tool": "owned_draft_finish", "arguments": {"expectedVersion": 0}}
        self.gate.call = delayed
        pending = asyncio.create_task(self.gate.run(self.body(), AsyncMock(return_value=False)))
        await started.wait()
        self.gate.cancel({"requestId": "a" * 48})
        await cancelled.wait()
        result = await pending
        self.assertFalse(result["ok"])
        self.assertTrue(result["settling"])
        self.assertTrue(self.locked)
        with self.assertRaisesRegex(model.DraftModelError, "busy"):
            await self.gate.run(self.body("b" * 48), AsyncMock(return_value=False))
        # Repeated stop does not interrupt cancellation cleanup a second time.
        self.gate.cancel({"requestId": "a" * 48})
        finish.set(); await asyncio.sleep(.01)
        self.assertFalse(self.locked)
        self.assertEqual(self.release_count, 1)

    async def test_disconnect_cancels_before_consuming_late_action(self):
        result = await self.gate.run(self.body(), AsyncMock(return_value=True))
        self.assertEqual(result["status"], "cancelled")
        await asyncio.sleep(.01)
        self.assertFalse(self.locked)

    async def test_route_cancel_and_state_are_strict_and_authenticated(self):
        route = self.routes()["_owned_draft_control"]
        request_id = "a" * 48
        result = await route(Request(model._encode({"operation": "cancel", "requestId": request_id})))
        self.assertTrue(result["known"])
        response = await route(Request(model._encode({"operation": "resume", "requestId": request_id})))
        self.assertEqual(response.status_code, 400)

    async def test_body_strict_duplicate_keys_declared_size_and_chunk_limit(self):
        for request in [Request(b'{"x":1,"x":2}'), Request(b" " * 257)]:
            with self.assertRaises(model.DraftModelError):
                await service.read_body(request, 256)
        request = Request(b"{}"); request.headers["content-length"] = "-1"
        with self.assertRaises(model.DraftModelError):
            await service.read_body(request, 256)

    async def test_capacity_and_shutdown_fail_closed_without_eviction(self):
        self.gate.retired = {str(n).zfill(48) for n in range(4096)}
        with self.assertRaisesRegex(model.DraftModelError, "request_limit"):
            await self.gate.run(self.body(), AsyncMock(return_value=False))
        self.assertFalse(self.locked)
        self.gate.shutdown()
        with self.assertRaisesRegex(model.DraftModelError, "unavailable"):
            await self.gate.run(self.body(), AsyncMock(return_value=False))

    async def test_failure_releases_lock_no_exception_body_and_config_change_discards(self):
        self.call.side_effect = RuntimeError("private prompt key")
        with self.assertRaisesRegex(model.DraftModelError, "^adapter_failed$"):
            await self.gate.run(self.body(), AsyncMock(return_value=False))
        await asyncio.sleep(0)
        self.assertFalse(self.locked)
        async def change(*_, **__):
            config.MODEL = "changed"
            return {"tool": "owned_draft_finish", "arguments": {"expectedVersion": 0}}
        self.gate.call = change
        with self.assertRaisesRegex(model.DraftModelError, "invalid_request"):
            await self.gate.run(self.body("b" * 48), AsyncMock(return_value=False))
        self.assertFalse(self.locked)

    def test_actual_routes_registered_and_shutdown_wired_not_broker(self):
        source = (Path(__file__).parent / "plugins/desktop_app.py").read_text(encoding="utf-8")
        for name in ["recipient", "turn", "control"]:
            self.assertIn('"/app/api/owned-draft/' + name + '"', source)
        self.assertIn("_OWNED_DRAFT_SERVICE.shutdown()", source)
        self.assertNotIn("owned_draft", (Path(__file__).parent / "core/desktop_tool_broker.py").read_text(encoding="utf-8"))
