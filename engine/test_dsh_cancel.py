import unittest
from unittest.mock import AsyncMock

from core.dsh import DshSession


class DshCancelTests(unittest.IsolatedAsyncioTestCase):
    async def test_cancel_returns_only_a_real_rpc_acknowledgement(self):
        session = DshSession("cancel-test")
        session._rpc = AsyncMock(return_value={})

        self.assertTrue(await session.cancel())
        session._rpc.assert_awaited_once()

        session._rpc.side_effect = RuntimeError("connection lost")
        self.assertFalse(await session.cancel())

    async def test_request_cancel_reports_unconfirmed_dsh_state(self):
        session = DshSession("cancel-test")
        session._rpc = AsyncMock(side_effect=RuntimeError("connection lost"))

        self.assertFalse(await session.request_cancel())
        session._rpc.assert_not_awaited()

        await session._lock.acquire()
        try:
            self.assertFalse(await session.request_cancel())
            self.assertTrue(session._cancel_requested)
            session._rpc.assert_awaited_once()
        finally:
            session._lock.release()


if __name__ == "__main__":
    unittest.main()
