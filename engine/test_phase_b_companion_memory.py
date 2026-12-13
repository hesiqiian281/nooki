"""Phase B tests: Mem0/Zep-style async atomic memory, temporal validity,
utility-model tiering, Reflection ("她眼中的你"), and Agent-aware Desktop Diary.
"""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

ENGINE_DIR = Path(__file__).resolve().parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))


class PhaseBCompanionMemoryTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.data_dir = Path(self._tmp.name)
        from core import (
            chatlog, companion_memory, companion_reflection,
            diary, life, memory, runtime,
        )
        self.chatlog = chatlog
        self.cm = companion_memory
        self.cr = companion_reflection
        self.diary = diary
        self.life = life
        self.memory = memory
        self.runtime = runtime

        self._orig = {
            "memory": memory.FILE,
            "diary": diary.FILE,
            "life": life.FILE,
            "cm_state": companion_memory._STATE_FILE,
            "cr_file": companion_reflection.FILE,
            "runtime": runtime.FILE,
            "chatlog_file": chatlog.FILE,
        }
        memory.FILE = self.data_dir / "memory.json"
        memory._cache = None
        memory._RECALL_STATE.clear()
        diary.FILE = self.data_dir / "diary.json"
        diary.reload()
        life.FILE = self.data_dir / "life.json"
        companion_memory._STATE_FILE = self.data_dir / "companion_memory_state.json"
        companion_reflection.FILE = self.data_dir / "companion_reflection.json"
        runtime.FILE = self.data_dir / "runtime.json"
        runtime._cache = None
        chatlog.FILE = self.data_dir / "chatlog.json"
        chatlog._cache = None

    def tearDown(self) -> None:
        self.memory.FILE = self._orig["memory"]
        self.memory._cache = None
        self.memory._RECALL_STATE.clear()
        self.diary.FILE = self._orig["diary"]
        self.diary.reload()
        self.life.FILE = self._orig["life"]
        self.cm._STATE_FILE = self._orig["cm_state"]
        self.cr.FILE = self._orig["cr_file"]
        self.runtime.FILE = self._orig["runtime"]
        self.runtime._cache = None
        self.chatlog.FILE = self._orig["chatlog_file"]
        self.chatlog._cache = None
        self._tmp.cleanup()

    def test_noise_and_secret_rejection_plus_temporal_supersede(self) -> None:
        scope = "desktop:local-user:persona:p_aaaaaaaa"
        pid = "p_aaaaaaaa"
        r1 = self.cm.apply_extracted_facts(scope, pid, [
            {"text": "用户目前主力使用 GPT 写代码", "type": "preference", "importance": 4},
            {"text": "哈哈哈", "type": "fact", "importance": 1},
            {"text": "用户的 API key 是 sk-1234567890abcdef", "type": "fact", "importance": 5},
        ])
        self.assertEqual(len(r1["added"]), 1)
        self.assertEqual(r1["skipped"], 2)
        old_id = r1["added"][0]["id"]

        # Update fact with supersedes: old row becomes active=False with superseded_by
        r2 = self.cm.apply_extracted_facts(scope, pid, [
            {
                "text": "用户现在改用 Gemini 作为主力助手",
                "type": "preference",
                "importance": 5,
                "supersedes": "用户目前主力使用 GPT 写代码",
            },
        ])
        self.assertEqual(len(r2["added"]), 1)
        self.assertIn(old_id, r2["superseded"])
        new_id = r2["added"][0]["id"]

        facts = self.memory._load()["facts"]
        old_row = next(x for x in facts if x["id"] == old_id)
        new_row = next(x for x in facts if x["id"] == new_id)
        self.assertFalse(old_row["active"])
        self.assertEqual(old_row["superseded_by"], new_id)
        self.assertTrue(new_row["active"])

        # Ranked facts should only return active rows and rank Gemini high for query
        ranked = self.cm.ranked_facts(pid, scope, query="Gemini", limit=5)
        self.assertEqual(len(ranked), 1)
        self.assertEqual(ranked[0]["id"], new_id)

    async def test_async_extract_uses_utility_model_and_triggers_reflection(self) -> None:
        scope = "desktop:local-user:persona:p_bbbbbbbb"
        pid = "p_bbbbbbbb"
        self.cm.save_settings(auto_memory=True, utility_model_name="deepseek-fast-mini")
        self.assertEqual(self.cm.utility_model(), "deepseek-fast-mini")

        for line in (
            "我平时喜欢简洁直接的沟通风格，不要太多客套话。",
            "我正在把鲸鱼娘工作台打造成本地 AI 电脑管家。",
            "晚上一般十一点半之后才准备睡觉。",
            "刚用内置 Agent 做好了一个鹈鹕骑自行车动画。",
        ):
            self.chatlog.append(scope, "user", line)
            self.chatlog.append(scope, "assistant", "收到啦，听起来很顺手。")

        seen_models = []

        async def fake_model(messages, *, model=""):
            seen_models.append(model)
            sys_txt = messages[0]["content"]
            if "后台记忆整理器" in sys_txt:
                return json.dumps({
                    "facts": [
                        {"text": "用户偏好简洁直接、少客套的沟通风格", "type": "preference", "importance": 5},
                        {"text": "用户正在开发鲸鱼娘本地 AI 电脑管家", "type": "event", "importance": 5},
                        {"text": "用户通常晚上十一点半后休息", "type": "fact", "importance": 3},
                    ]
                }, ensure_ascii=False)
            return json.dumps({
                "summary": "感觉你做事很干脆，说话喜欢直奔重点，最近一直在认真打磨鲸鱼娘工作台。",
                "traits": ["沟通简洁直接", "热衷打磨本地 AI 工具", "夜猫子作息"],
            }, ensure_ascii=False)

        res = await self.cm.extract_recent(scope, pid, force=False, model_call=fake_model)
        self.assertTrue(res["ok"])
        self.assertFalse(res["skipped"])
        self.assertEqual(res["added"], 3)
        self.assertEqual(seen_models, ["deepseek-fast-mini", "deepseek-fast-mini"])

        # Reflection auto-triggered after >= 3 new facts
        card = self.cr.get_reflection(pid, scope)
        self.assertEqual(card["source"], "model")
        self.assertIn("鲸鱼娘工作台", card["summary"])
        self.assertIn("沟通简洁直接", card["traits"])

        # Running extract again with no new messages should skip
        res2 = await self.cm.extract_recent(scope, pid, force=False, model_call=fake_model)
        self.assertTrue(res2["skipped"])

    async def test_desktop_diary_merges_agent_milestones_without_chat(self) -> None:
        scope = "desktop:local-user:persona:p_cccccccc"
        pid = "p_cccccccc"
        self.life.record_agent_milestone(
            pid,
            title="修复控制台窄屏适配",
            status="completed",
        )

        async def fake_diary_model(messages, *, model=""):
            self.assertIn("修复控制台窄屏适配", messages[1]["content"])
            return "今天虽然没闲聊几句，但一起用 Agent 把控制台窄屏适配修顺了，看着干净好多，心情挺轻快的。"

        res = await self.cr.compose_desktop_diary(pid, scope, model_call=fake_diary_model)
        self.assertTrue(res["ok"])
        diaries = self.cr.recent_diaries(scope, pid, limit=5)
        self.assertEqual(len(diaries), 1)
        self.assertIn("控制台窄屏适配", diaries[0]["text"])

    def test_memory_page_has_phase_b_reflection_and_diary_controls(self) -> None:
        html = (ENGINE_DIR.parent / "ui" / "index.html").read_text(encoding="utf-8")
        for element_id in (
            "companion-reflection-card",
            "companion-extract-now",
            "companion-reflect-now",
            "companion-auto-memory",
            "companion-utility-model",
            "companion-settings-save",
            "companion-diary-card",
            "companion-write-diary",
            "memory-qq-user",
        ):
            self.assertIn(element_id, html)


if __name__ == "__main__":
    unittest.main()
