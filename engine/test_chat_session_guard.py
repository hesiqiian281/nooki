import asyncio
import unittest

from core.chat_session_guard import ChatSessionGate, KeyedAsyncLock, MessageDeduplicator


class ChatSessionGuardTests(unittest.IsolatedAsyncioTestCase):
    async def test_same_conversation_is_serial_but_different_conversations_can_overlap(self):
        guard = KeyedAsyncLock()
        entered = []
        release = asyncio.Event()

        async def worker(scope, label):
            async with guard.hold(scope):
                entered.append(label)
                if label == "first":
                    await release.wait()

        first = asyncio.create_task(worker("chat-a", "first"))
        await asyncio.sleep(0)
        second = asyncio.create_task(worker("chat-a", "second"))
        other = asyncio.create_task(worker("chat-b", "other"))
        await asyncio.sleep(0)
        self.assertEqual(entered, ["first", "other"])
        release.set()
        await asyncio.gather(first, second, other)
        self.assertEqual(entered, ["first", "other", "second"])
        self.assertEqual(guard._entries, {})

    async def test_cancelled_waiter_does_not_leak_the_keyed_lock(self):
        guard = KeyedAsyncLock()
        entered = asyncio.Event()
        release = asyncio.Event()

        async def owner():
            async with guard.hold("chat"):
                entered.set()
                await release.wait()

        first = asyncio.create_task(owner())
        await entered.wait()
        waiting = asyncio.create_task(owner())
        await asyncio.sleep(0)
        waiting.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await waiting
        release.set()
        await first
        self.assertEqual(guard._entries, {})


class MessageDeduplicatorTests(unittest.TestCase):
    def test_deduplicates_per_scope_and_expires_old_ids(self):
        now = [100.0]
        dedupe = MessageDeduplicator(max_entries=3, ttl_seconds=10, clock=lambda: now[0])
        self.assertFalse(dedupe.seen("chat-a", "m1"))
        self.assertTrue(dedupe.seen("chat-a", "m1"))
        self.assertFalse(dedupe.seen("chat-b", "m1"))
        now[0] += 11
        self.assertFalse(dedupe.seen("chat-a", "m1"))

    def test_bounds_memory_and_ignores_missing_message_ids(self):
        dedupe = MessageDeduplicator(max_entries=2)
        self.assertFalse(dedupe.seen("chat", ""))
        for message_id in ("a", "b", "c"):
            self.assertFalse(dedupe.seen("chat", message_id))
        self.assertEqual(len(dedupe._seen), 2)


class ChatSessionGateTests(unittest.IsolatedAsyncioTestCase):
    async def test_inline_batch_replay_can_reenter_the_same_conversation_gate(self):
        gate = ChatSessionGate()
        calls = []

        async def replayed_turn():
            calls.append("replayed")

        async def original_turn():
            calls.append("original")
            # batch.offer() may replay inline when the batch reaches its limit.
            self.assertTrue(await gate.run(
                "chat", "message-1", replayed_turn, deduplicate=False,
            ))

        await asyncio.wait_for(
            gate.run("chat", "message-1", original_turn), timeout=0.25,
        )

        self.assertEqual(calls, ["original", "replayed"])
        self.assertEqual(gate._locks._entries, {})

    async def test_duplicate_delivery_is_dropped_but_batch_replay_can_run(self):
        gate = ChatSessionGate()
        calls = []

        async def operation():
            calls.append("ran")

        self.assertTrue(await gate.run("chat", "m1", operation))
        self.assertFalse(await gate.run("chat", "m1", operation))
        self.assertTrue(await gate.run("chat", "m1", operation, deduplicate=False))
        self.assertEqual(calls, ["ran", "ran"])


if __name__ == "__main__":
    unittest.main()
