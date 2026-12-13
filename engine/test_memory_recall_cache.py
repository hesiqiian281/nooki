"""召回缓存（_RECALL_STATE）的过期与容量上限。

这份缓存只在内存里、不落盘，但按「会话 × 人设」分桶，会话一多就一直涨。
这里钉住四件事：过期读不到、读时顺手清理、超额淘汰最旧的、reload 清空。
"""
import time
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from core import memory


class RecallCacheTests(unittest.TestCase):

    def setUp(self):
        memory._RECALL_STATE.clear()
        memory._cache = None
        self.addCleanup(memory._RECALL_STATE.clear)
        self.addCleanup(setattr, memory, "_cache", None)
        self.now = time.time()

    def state(self, ts, batch=("m_1",)):
        """造一条召回状态，形状和 mark_used 写进去的一致。"""
        return {"ts": ts, "query": {"咖啡"}, "history": [list(batch)]}

    def test_expired_entry_is_not_readable(self):
        """① 超过 TTL 的召回状态读不到，当作这一轮没有历史。"""
        memory._RECALL_STATE["s|p"] = self.state(self.now - memory._RECALL_TTL - 1)
        self.assertEqual({}, memory._recall_live("s|p", self.now))

    def test_live_entry_is_readable(self):
        """没过期的照常读到（命中即用，行为没变）。"""
        entry = self.state(self.now - 10)
        memory._RECALL_STATE["s|p"] = entry
        self.assertEqual(entry, memory._recall_live("s|p", self.now))

    def test_read_drops_expired_entries(self):
        """② 读一次就把过期的清掉，没过期的留着。"""
        memory._RECALL_STATE["old|p"] = self.state(self.now - memory._RECALL_TTL - 1)
        memory._RECALL_STATE["new|p"] = self.state(self.now)
        memory._recall_live("new|p", self.now)
        self.assertNotIn("old|p", memory._RECALL_STATE)
        self.assertIn("new|p", memory._RECALL_STATE)

    def test_overflow_drops_oldest_keeps_newest(self):
        """③ 超过上限时最久没用的先走，最新的还在。"""
        with patch.object(memory, "_RECALL_MAX_ENTRIES", 3):
            for i in range(5):
                memory._RECALL_STATE[f"k{i}"] = self.state(self.now - 10 + i)
            memory._recall_prune(self.now)
        self.assertEqual({"k2", "k3", "k4"}, set(memory._RECALL_STATE))

    def test_write_path_respects_cap(self):
        """③ 真正的插入点（mark_used）也要守住上限，刚写进去的那条不能被淘汰。"""
        with TemporaryDirectory() as tmp:
            with patch.object(memory, "FILE", Path(tmp) / "memory.json"), \
                    patch.object(memory, "_RECALL_MAX_ENTRIES", 2):
                memory._cache = None
                for i in range(4):
                    memory.mark_used([{"id": f"m_{i}"}], scope=f"private:{i}",
                                     query="咖啡")
        kept = {fid for entry in memory._RECALL_STATE.values()
                for batch in entry.get("history") or [] for fid in batch}
        self.assertEqual({"m_2", "m_3"}, kept)
        self.assertEqual(2, len(memory._RECALL_STATE))

    def test_search_reads_through_cache_and_prunes(self):
        """搜索读召回状态时走同一套：过期的当场清掉，不炸。"""
        pool = [{"id": "m_1", "text": "喜欢咖啡", "tags": [], "scope": "private:1"}]
        key = memory._recall_key(memory._scope_set("private:1"), None)
        memory._RECALL_STATE[key] = self.state(self.now - memory._RECALL_TTL - 1)
        with patch.object(memory, "facts", return_value=pool):
            picked = memory.search("private:1", "咖啡")
        self.assertEqual(pool, picked)
        self.assertEqual({}, memory._RECALL_STATE)

    def test_reload_clears_recall_state(self):
        """④ reload（从备份恢复后用）连召回状态一起丢。"""
        memory._RECALL_STATE["s|p"] = self.state(self.now)
        memory.reload()
        self.assertEqual({}, memory._RECALL_STATE)


if __name__ == "__main__":
    unittest.main()
