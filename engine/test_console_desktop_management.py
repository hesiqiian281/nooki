"""Console and chat exercise the SAME stores and validators, with synthetic data."""
import asyncio
import importlib
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
import nonebot
from core import console_desktop, desktop_relation as dr, stage_profiles
from core import adminauth
from starlette.requests import Request as HTTPRequest
from starlette.responses import JSONResponse
from test_desktop_relation import Fixture, Request, A, B, SCOPE


class ConsoleManagementTests(Fixture, unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init()
        cls.backend = importlib.import_module("plugins.desktop_app")
        cls.console = importlib.import_module("plugins.console")

    def setUp(self):
        super().setUp()
        self.stack.enter_context(patch.object(self.backend, "_APP_TOKEN", "test-token"))
        self.stack.enter_context(patch.object(self.backend, "_CHAT_LOCK", asyncio.Lock()))

    async def call(self, operation, body=None, method="GET", query=None, authorized=True):
        req = Request(body, query=query)
        req.method = method
        req.path_params = {"operation": operation}
        req.headers = {"authorization": "invalid-client-value"}
        return await console_desktop.dispatch(req, self.backend, authorized=authorized)

    async def test_auth_and_method_whitelist_precede_any_handler(self):
        handler = AsyncMock()
        backend = SimpleNamespace(_APP_TOKEN="secret", _send_chat=handler, _personas=handler)
        req = Request(); req.method="GET"; req.path_params={"operation":"personas"}
        self.assertEqual((await console_desktop.dispatch(req, backend, authorized=False)).status_code,401)
        for op, method in (("send_chat","POST"), ("stage","DELETE"), ("../../state","GET"), ("tracking","GET")):
            req.path_params={"operation":op}; req.method=method
            self.assertEqual((await console_desktop.dispatch(req,backend,authorized=True)).status_code,404)
        handler.assert_not_awaited()

    async def test_console_reads_exact_chat_identity_and_stage_save(self):
        self.commit(req="synthetic-first")
        value = await self.call("history",query={"persona_id":A,"mode":"hybrid"})
        self.assertEqual(value["relationship"]["affection"],dr.snapshot(dr.capture(SCOPE),"hybrid")["affection"])
        initial = await self.call("stage", query={"persona_id":A})
        profile = initial["profile"]; profile["enabled"]=True; profile["stages"]["low"]["tone"]="保持身份，轻松说话"
        saved = await self.call("stage",{"persona_id":A,"profile":profile,"revision":initial["revision"]},method="POST")
        self.assertTrue(saved["ok"])
        self.assertEqual(stage_profiles.view(A)["profile"],profile)
        self.assertNotEqual(stage_profiles.view(B)["profile"],profile)
        stale = await self.call("stage",{"persona_id":A,"profile":profile,"revision":initial["revision"]},method="POST")
        self.assertEqual(stale.status_code,409)

    async def test_console_tracking_is_same_scope_and_rejects_score_overwrite(self):
        result = await self.call("tracking",{"persona_id":A,"enabled":False,"mode":"hybrid"},method="POST")
        self.assertFalse(result["relationship"]["tracking_enabled"])
        self.assertFalse(dr.snapshot(dr.capture(SCOPE),"hybrid")["tracking_enabled"])
        for handler,body in ((self.console.api_relation,{"conv":SCOPE,"action":"set","affection":100}),
                             (self.console.api_relation,{"conv":SCOPE,"action":"reset"}),
                             (self.console.api_relation_off,{"conv":SCOPE,"user":"local-user","off":True})):
            with patch.object(self.console,"_json_body",AsyncMock(return_value=body)):
                self.assertEqual((await handler(Request())).status_code,400)

    async def test_console_event_reuses_evidence_validation_and_revision(self):
        bad=await self.call("event",{"persona_id":A,"mode":"hybrid","action":"confirm",
            "revision":0,"source_message_id":"not-a-message","quote":"伪造原话",
            "kind":"support","reason":"合成测试","confirmed":True},method="POST")
        self.assertIn(bad.status_code,(400,409))
        self.assertEqual(dr.event_log(dr.capture(SCOPE)),[])

    async def test_adapter_missing_app_token_fails_closed(self):
        with patch.object(self.backend,"_APP_TOKEN",""):
            self.assertEqual((await self.call("personas")).status_code,409)

    async def test_static_asset_allowlist_rejects_paths(self):
        for name in ("../../.env","admins.json","desktop/../index.html"):
            with self.assertRaises(Exception) as result:
                await self.console._desktop_management_asset(name)
            self.assertEqual(result.exception.status_code,404)

    async def test_cookie_mutations_require_same_origin_and_csrf(self):
        async def receive():
            return {"type":"http.request","body":b'{}',"more_body":False}
        async def check(extra_headers):
            req=HTTPRequest({"type":"http","method":"POST","scheme":"http",
                "path":"/console/api/desktop/tracking","query_string":b"",
                "headers":[(b"host",b"127.0.0.1:18181"),
                           (b"cookie",f"{adminauth.COOKIE}=synthetic; console_csrf=nonce".encode()),
                           *extra_headers]},receive)
            forward=AsyncMock(return_value=JSONResponse({"ok":True}))
            with patch.object(adminauth,"has_admin",return_value=True), patch.object(adminauth,"check",return_value=True):
                result=await self.console._console_auth(req,forward)
            return result,forward
        for headers in ([],[(b"origin",b"http://malicious.invalid"),(b"x-console-csrf",b"nonce")],
                        [(b"origin",b"http://127.0.0.1:18181"),(b"x-console-csrf",b"wrong")]):
            result,forward=await check(headers)
            self.assertEqual(result.status_code,403)
            forward.assert_not_awaited()
        result,forward=await check([(b"origin",b"http://127.0.0.1:18181"),(b"x-console-csrf",b"nonce")])
        self.assertEqual(result.status_code,200)
        forward.assert_awaited_once()

    async def test_console_management_route_has_its_own_login_guard(self):
        req=Request(); req.headers={}; req.cookies={}
        with patch.object(adminauth,"has_admin",return_value=False):
            self.assertEqual((await self.console._desktop_management_api(req)).status_code,401)

if __name__ == "__main__":
    unittest.main()
