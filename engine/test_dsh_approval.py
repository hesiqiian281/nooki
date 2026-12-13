import os
import unittest
from unittest.mock import AsyncMock, patch

from core import dsh


class DshApprovalHelpersTests(unittest.TestCase):
    def test_desktop_background_session_has_a_separate_namespace_and_can_be_released(self):
        task_id = "a" * 32
        regular = dsh.DshSession("desktop-background:" + task_id)
        background = dsh.desktop_session_for(task_id)
        self.assertNotEqual(regular.session_id, background.session_id)
        self.assertTrue(background.session_id.startswith("session-"))
        dsh.release_desktop_session(task_id)
        self.assertNotIn("desktop-background:" + task_id + "#0", dsh._sessions)

    def test_events_mux_url_converts_scheme_and_strips_query(self):
        self.assertEqual(
            dsh._events_mux_url("http://127.0.0.1:3080/base/?discard=yes"),
            "ws://127.0.0.1:3080/base/api/events.mux",
        )
        self.assertEqual(
            dsh._events_mux_url("https://localhost:8443/"),
            "wss://localhost:8443/api/events.mux",
        )

    def test_events_mux_url_rejects_non_http_address(self):
        with self.assertRaises(dsh.DshError):
            dsh._events_mux_url("file:///tmp/dsh")

    def test_events_mux_url_rejects_non_loopback_hosts(self):
        with self.assertRaisesRegex(dsh.DshError, "只支持本机 DSH"):
            dsh._events_mux_url("https://dsh.example:8443/")

    def test_desktop_approval_response_is_rejected_and_echoes_rpc_id(self):
        body = dsh._approval_response("rpc-7", "approval/requested", {
            "sessionId": "session-owned", "approvalId": "approval-3",
        }, desktop_mode=True)
        self.assertEqual(body["type"], "client-response")
        self.assertEqual(body["rpcId"], "rpc-7")
        self.assertEqual(body["result"]["value"], {
            "sessionId": "session-owned",
            "approvalId": "approval-3",
            "outcome": "rejected",
        })

    def test_desktop_approval_can_only_be_allowed_once_after_local_confirmation(self):
        body = dsh._approval_response("rpc-8", "approval/requested", {
            "sessionId": "session-owned", "approvalId": "approval-4",
        }, desktop_mode=True, approval_outcome="allowed-once")
        self.assertEqual(body["result"]["value"]["outcome"], "allowed-once")

    def test_qq_triggered_dsh_tool_approval_is_rejected_without_local_confirmation(self):
        body = dsh._approval_response("rpc-qq", "approval/requested", {
            "sessionId": "session-qq", "approvalId": "approval-qq",
        }, desktop_mode=False, approval_outcome="allowed-once")
        self.assertEqual(body["result"]["value"]["outcome"], "rejected")


class DshApprovalDispatchTests(unittest.IsolatedAsyncioTestCase):
    async def test_only_active_owned_desktop_session_is_answered(self):
        owned = type("Session", (), {
            "session_id": "session-owned",
            "busy": True,
            "_respond": AsyncMock(),
        })()
        other = type("Session", (), {
            "session_id": "session-other",
            "busy": True,
            "_respond": AsyncMock(),
        })()
        frame = {
            "type": "server-request",
            "rpcId": "rpc-1",
            "method": "approval/requested",
            "payload": {"sessionId": "session-owned", "approvalId": "a-1"},
        }
        with (
            patch.dict(os.environ, {"DESKTOP_APP_MODE": "1"}),
            patch.object(dsh, "_sessions", {"owned": owned, "other": other}),
            patch.object(dsh.desktop_approval.broker, "request", new=AsyncMock(return_value=True)) as approve,
        ):
            self.assertTrue(await dsh._dispatch_approval_frame(frame))
            owned._respond.assert_awaited_once_with(
                "rpc-1", "approval/requested", frame["payload"],
                approval_outcome="allowed-once",
            )
            approve.assert_awaited_once_with(frame["payload"])
            other._respond.assert_not_awaited()

    async def test_desktop_approval_without_user_confirmation_is_rejected(self):
        session = type("Session", (), {
            "session_id": "session-owned",
            "busy": True,
            "_respond": AsyncMock(),
        })()
        frame = {
            "type": "server-request", "rpcId": "rpc-deny",
            "method": "approval/requested",
            "payload": {"sessionId": "session-owned", "approvalId": "a-deny"},
        }
        with (
            patch.dict(os.environ, {"DESKTOP_APP_MODE": "1"}),
            patch.object(dsh, "_sessions", {"owned": session}),
            patch.object(dsh.desktop_approval.broker, "request", new=AsyncMock(return_value=False)),
        ):
            self.assertTrue(await dsh._dispatch_approval_frame(frame))
        session._respond.assert_awaited_once_with(
            "rpc-deny", "approval/requested", frame["payload"],
            approval_outcome="rejected",
        )

    async def test_unowned_inactive_or_non_request_frames_are_ignored(self):
        inactive = type("Session", (), {
            "session_id": "session-owned",
            "busy": False,
            "_respond": AsyncMock(),
        })()
        payload = {"sessionId": "session-owned", "approvalId": "a-1"}
        frames = [
            {"type": "server-request", "rpcId": "r", "method": "approval/requested",
             "payload": {**payload, "sessionId": "other-session"}},
            {"type": "server-request", "rpcId": "r", "method": "session/event",
             "payload": payload},
            {"type": "client-request", "rpcId": "r", "method": "approval/requested",
             "payload": payload},
        ]
        with (
            patch.dict(os.environ, {"DESKTOP_APP_MODE": "1"}),
            patch.object(dsh, "_sessions", {"inactive": inactive}),
        ):
            for frame in frames:
                self.assertFalse(await dsh._dispatch_approval_frame(frame))
            inactive._respond.assert_not_awaited()

    async def test_desktop_ask_fails_before_prompt_if_guard_unavailable(self):
        session = dsh.DshSession("test-chat")
        with (
            patch.dict(os.environ, {"DESKTOP_APP_MODE": "1"}),
            patch.object(session, "ensure", new=AsyncMock()),
            patch("core.dsh._ensure_approval_guard",
                  new=AsyncMock(side_effect=dsh.DshError("guard unavailable"))),
            patch.object(session, "_rpc", new=AsyncMock()) as rpc,
        ):
            with self.assertRaisesRegex(dsh.DshError, "guard unavailable"):
                await session.ask("run a tool", timeout=1)
            self.assertFalse(any(
                call.args and call.args[0] == "session.prompt"
                for call in rpc.await_args_list
            ))


if __name__ == "__main__":
    unittest.main()
