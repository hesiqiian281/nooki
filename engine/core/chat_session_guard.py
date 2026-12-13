"""Per-conversation serialization and bounded duplicate-message suppression."""
from __future__ import annotations

import asyncio
import time
from collections import OrderedDict
from contextlib import asynccontextmanager


class KeyedAsyncLock:
    """Serialize work for one conversation without retaining idle conversation keys."""

    def __init__(self):
        self._entries: dict[str, dict] = {}

    @asynccontextmanager
    async def hold(self, key: str):
        normalized = str(key or "")
        entry = self._entries.get(normalized)
        if entry is None:
            entry = {"lock": asyncio.Lock(), "users": 0, "owner": None, "depth": 0}
            self._entries[normalized] = entry
        entry["users"] += 1
        acquired = False
        nested = False
        task = asyncio.current_task()
        try:
            if task is not None and entry["owner"] is task:
                # batch.offer() can hit its maximum and replay the merged turn
                # inline, before the outer handler releases this conversation.
                # Preserve serialization while allowing that same task to nest.
                entry["depth"] += 1
                nested = True
            else:
                await entry["lock"].acquire()
                acquired = True
                entry["owner"] = task
                entry["depth"] = 1
            yield
        finally:
            if acquired or nested:
                entry["depth"] -= 1
                if entry["depth"] == 0:
                    entry["owner"] = None
                    entry["lock"].release()
            entry["users"] -= 1
            if entry["users"] == 0 and self._entries.get(normalized) is entry:
                self._entries.pop(normalized, None)


class MessageDeduplicator:
    """Remember recent platform message ids, bounded by both age and entry count."""

    def __init__(self, *, max_entries: int = 4096, ttl_seconds: float = 24 * 60 * 60,
                 clock=time.monotonic):
        self.max_entries = max(1, min(100_000, int(max_entries)))
        self.ttl_seconds = max(1.0, min(7 * 24 * 60 * 60, float(ttl_seconds)))
        self._clock = clock
        self._seen: OrderedDict[tuple[str, str], float] = OrderedDict()

    def seen(self, scope: str, message_id) -> bool:
        message = str(message_id or "").strip()
        if not message:
            return False
        now = self._clock()
        while self._seen:
            _, timestamp = next(iter(self._seen.items()))
            if now - timestamp <= self.ttl_seconds:
                break
            self._seen.popitem(last=False)
        key = (str(scope or ""), message)
        previous = self._seen.get(key)
        if previous is not None and now - previous <= self.ttl_seconds:
            self._seen[key] = now
            self._seen.move_to_end(key)
            return True
        self._seen[key] = now
        self._seen.move_to_end(key)
        while len(self._seen) > self.max_entries:
            self._seen.popitem(last=False)
        return False


class ChatSessionGate:
    """Run chat turns one at a time and drop already-seen platform deliveries."""

    def __init__(self, *, max_entries: int = 4096, ttl_seconds: float = 24 * 60 * 60,
                 clock=time.monotonic):
        self._locks = KeyedAsyncLock()
        self._messages = MessageDeduplicator(
            max_entries=max_entries, ttl_seconds=ttl_seconds, clock=clock)

    async def run(self, scope: str, message_id, operation, *, deduplicate: bool = True) -> bool:
        async with self._locks.hold(scope):
            if deduplicate and self._messages.seen(scope, message_id):
                return False
            await operation()
            return True


__all__ = ["ChatSessionGate", "KeyedAsyncLock", "MessageDeduplicator"]
