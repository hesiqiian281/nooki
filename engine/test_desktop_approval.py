import asyncio
import unittest

from core.desktop_approval import DesktopApprovalBroker


class DesktopApprovalBrokerTests(unittest.IsolatedAsyncioTestCase):
    async def test_decision_is_one_shot_and_bound_to_delivered_request(self):
        broker = DesktopApprovalBroker()
        pending = asyncio.create_task(broker.request({"tool": "read_file"}, timeout=1))
        request = await broker.next_request(timeout=0.2)
        self.assertIsNotNone(request)
        self.assertTrue(request["can_approve"])
        self.assertTrue(broker.respond(request["request_id"], True))
        self.assertFalse(broker.respond(request["request_id"], True))
        self.assertTrue(await pending)

    async def test_undelivered_or_expired_request_cannot_be_approved(self):
        broker = DesktopApprovalBroker()
        pending = asyncio.create_task(broker.request({"tool": "write_file"}, timeout=0.05))
        await asyncio.sleep(0)
        request_id = next(iter(broker._pending))
        self.assertFalse(broker.respond(request_id, True))
        self.assertFalse(await pending)
        self.assertFalse(broker.respond(request_id, True))
        self.assertIsNone(await broker.next_request(timeout=0.01))

    async def test_oversized_detail_is_truncated_and_can_only_be_denied(self):
        broker = DesktopApprovalBroker()
        pending = asyncio.create_task(broker.request({"detail": "x" * 13_000}, timeout=1))
        request = await broker.next_request(timeout=0.2)
        self.assertIsNotNone(request)
        self.assertFalse(request["can_approve"])
        self.assertIn("不能批准", request["details"])
        self.assertFalse(broker.respond(request["request_id"], True))
        self.assertTrue(broker.respond(request["request_id"], False))
        self.assertFalse(await pending)

    async def test_missing_ui_times_out_to_rejection(self):
        broker = DesktopApprovalBroker()
        self.assertFalse(await broker.request({"tool": "unknown"}, timeout=0.01))

    async def test_invalid_or_unbounded_timeouts_fail_closed(self):
        broker = DesktopApprovalBroker()
        self.assertFalse(await broker.request({"tool": "unknown"}, timeout=float("inf")))
        self.assertIsNone(await broker.next_request(timeout=float("nan")))


if __name__ == "__main__":
    unittest.main()
