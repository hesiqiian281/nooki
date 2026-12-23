"""Regression tests for v0.2.5 Phase 1:
1. Byte-stable System Prompt Prefix Cache across consecutive desktop chat turns
   (clock tick, CPU/RAM/foreground window changes, growing history, dynamic agent sessions);
2. Streaming hidden-tag anti-flicker filter (StreamTagFilter) across arbitrary chunk splits
   and fenced code blocks.
"""
from __future__ import annotations

import importlib
import json
import sys
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import AsyncMock, patch

import nonebot

ENGINE_DIR = Path(__file__).resolve().parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

from core import chatlog, config  # noqa: E402
from core.chat_service import ChatResponse  # noqa: E402
from core.stream_tag_filter import StreamTagFilter  # noqa: E402


class _FakeStreamRequest:
    def __init__(self, body: dict, token: str = "Bearer test-prefix-token"):
        self._raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.headers = {"authorization": token, "content-type": "application/json", "content-length": str(len(self._raw))}
        self.query_params = {}

    async def stream(self):
        yield self._raw

    async def is_disconnected(self):
        return False


class StreamTagFilterTests(unittest.TestCase):
    def _run_chunked(self, text: str, step: int) -> str:
        flt = StreamTagFilter()
        out = []
        for i in range(0, len(text), step):
            piece = flt.feed(text[i:i + step])
            if piece:
                out.append(piece)
        tail = flt.flush()
        if tail:
            out.append(tail)
        return "".join(out)

    def test_strips_agent_task_and_reminder_and_bracket_tags_at_any_chunk_size(self) -> None:
        raw = (
            '好的，我来帮你记一下[表情: 开心]。\n'
            '<desktop_reminder>{"action":"create","when":"每天 22:55","text":"关灯"}</desktop_reminder>'
            '另外后台任务也帮你派过去了[语音: 放心交给我吧]。'
            '<agent_task>{"action":"resume","sessionId":"s1","prompt":"修复登录","confidence":"high"}</agent_task>'
            '[SPLIT]没问题！'
        )
        for step in (1, 2, 3, 5, 11, 32):
            with self.subTest(step=step):
                cleaned = self._run_chunked(raw, step)
                self.assertNotIn("<agent_task>", cleaned)
                self.assertNotIn("</agent_task>", cleaned)
                self.assertNotIn("<desktop_reminder>", cleaned)
                self.assertNotIn("[表情:", cleaned)
                self.assertNotIn("[语音:", cleaned)
                self.assertNotIn("[SPLIT]", cleaned)
                self.assertIn("好的，我来帮你记一下。", cleaned)
                self.assertIn("另外后台任务也帮你派过去了。", cleaned)
                self.assertIn("没问题！", cleaned)

    def test_preserves_normal_angle_brackets_brackets_and_code_fences(self) -> None:
        raw = (
            "当 x < 5 且 arr[0] == 1 时，看下面示例：\n"
            "```xml\n"
            "<agent_task>{\"demo\":true}</agent_task>\n"
            "[表情: 开心]\n"
            "```\n"
            "这样写就对了<真棒>[OK]"
        )
        for step in (1, 3, 7, 50):
            with self.subTest(step=step):
                cleaned = self._run_chunked(raw, step)
                self.assertEqual(cleaned, raw)

    def test_no_intermediate_flicker_while_tag_is_streaming(self) -> None:
        flt = StreamTagFilter()
        emitted = []
        for ch in '收到啦<agent_task>{"action":"cancel"}</agent_task>！':
            piece = flt.feed(ch)
            if piece:
                emitted.append(piece)
                self.assertNotIn("<", piece)
                self.assertNotIn("agent_task", "".join(emitted))
        emitted.append(flt.flush())
        self.assertEqual("".join(emitted), "收到啦！")

    def test_strips_web_search_tag_without_flicker(self) -> None:
        raw = "<web_search>gpt6.3Astra opus5.6</web_search>"
        for step in (1, 2, 3, 7, 32):
            with self.subTest(step=step):
                self.assertEqual(self._run_chunked(raw, step), "")
        flt = StreamTagFilter()
        emitted = []
        for ch in "等一下<web_search>gpt6.3Astra</web_search>好啦":
            piece = flt.feed(ch)
            if piece:
                emitted.append(piece)
                self.assertNotIn("<", piece)
                self.assertNotIn("web_search", "".join(emitted))
        emitted.append(flt.flush())
        self.assertEqual("".join(emitted), "等一下好啦")
        fenced = "```xml\n<web_search>keep me</web_search>\n```"
        self.assertEqual(self._run_chunked(fenced, 2), fenced)


class PrefixCacheStabilityTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls) -> None:
        try:
            nonebot.get_driver()
        except ValueError:
            nonebot.init(_env_file=())
        cls.app = importlib.import_module("plugins.desktop_app")

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self._orig_chatlog_file = chatlog.FILE
        self._orig_chatlog_cache = chatlog._cache
        chatlog.FILE = Path(self._tmp.name) / "chatlog.json"
        chatlog._cache = None

    def tearDown(self) -> None:
        chatlog.FILE = self._orig_chatlog_file
        chatlog._cache = self._orig_chatlog_cache
        self._tmp.cleanup()

    async def test_consecutive_turns_keep_byte_identical_system_prompt(self) -> None:
        captured_requests = []
        turn_index = {"i": 0}
        clocks = [
            "【时间】2026-12-18 12:01 星期五 中午",
            "【时间】2026-12-18 12:02 星期五 中午",
            "【时间】2026-12-18 12:03 星期五 中午",
        ]
        realities = [
            "【此刻电脑客观实况】已开机约 10 分钟；CPU 12%，内存 45%；前台：在写代码（app.js）",
            "【此刻电脑客观实况】已开机约 11 分钟；CPU 34%，内存 51%；前台：在玩《地下车库模拟》",
            "【此刻电脑客观实况】已开机约 12 分钟；CPU 18%，内存 48%；前台：在逛 GitHub",
        ]
        sessions_per_turn = [
            [{"id": "sess-1", "title": "Nooki", "cwd": "D:/work", "isCurrent": True, "isRunning": True, "runningPrompt": "修 bug 1", "taskCount": 1}],
            [{"id": "sess-1", "title": "Nooki", "cwd": "D:/work", "isCurrent": True, "isRunning": True, "runningPrompt": "修 bug 2", "taskCount": 2}],
            [{"id": "sess-1", "title": "Nooki", "cwd": "D:/work", "isCurrent": True, "isRunning": True, "runningPrompt": "修 bug 3", "taskCount": 3}],
        ]
        history_snapshots = [
            [],
            [{"role": "user", "content": "第一轮", "ts": 1700000001.0, "kind": "text"},
             {"role": "assistant", "content": "收到第一轮", "ts": 1700000005.0, "kind": "reply"}],
            [{"role": "user", "content": "第一轮", "ts": 1700000001.0, "kind": "text"},
             {"role": "assistant", "content": "收到第一轮", "ts": 1700000005.0, "kind": "reply"},
             {"role": "user", "content": "第二轮", "ts": 1700000061.0, "kind": "text"},
             {"role": "assistant", "content": "收到第二轮", "ts": 1700000065.0, "kind": "reply"}],
        ]

        async def fake_generate(req, *, on_delta=None):
            captured_requests.append(req)
            return ChatResponse(content="好的，明白啦。", channel="desktop", conversation_id=req.conversation_id)

        empty_recall = {
            "pinned": "",
            "related": "",
            "items": [],
            "report": {
                "persona_id": "p_default",
                "scope": "desktop:local-user",
                "counts": {},
                "candidates": [],
                "injected_ids": [],
                "blocks": {
                    "pinned": {"limit": 800, "chars": 0},
                    "related": {"limit": 1200, "chars": 0},
                },
            },
        }
        emotions_per_turn = ["neutral", "joy", "sad"]
        with (
            patch.object(self.app, "_APP_TOKEN", "test-prefix-token"),
            patch.object(config, "DESKTOP_MEMORY_INTENT_ENABLED", False),
            patch.object(config, "CHATLOG_ENABLED", False),
            patch.object(self.app.desktop_recall, "select", side_effect=lambda *_a, **_kw: json.loads(json.dumps(empty_recall))),
            patch.object(self.app.clock, "context", side_effect=lambda *_a, **_kw: clocks[turn_index["i"]]),
            patch.object(self.app.system_monitor, "brief_reality_snapshot", side_effect=lambda *_a, **_kw: realities[turn_index["i"]]),
            patch.object(self.app.life_world, "build_brain_l1_context", return_value="【近期生活日结（L1 稳定记忆）】\n- 2026-12-17：在海边散步"),
            patch.object(self.app.life_world, "build_brain_l2_context", side_effect=lambda *_a, **_kw: (f"【刚发生的小镇片段 #{turn_index['i']}】", turn_index["i"] + 1)),
            patch.object(self.app.companion_context, "yesterday_diary_hint", return_value="昨晚风很轻。"),
            patch.object(self.app.desktop_relation, "emotion", side_effect=lambda *_a, **_kw: emotions_per_turn[turn_index["i"]]),
            patch.object(chatlog, "recent", side_effect=lambda *_a, **_kw: history_snapshots[turn_index["i"]]),
            patch.object(chatlog, "summary", return_value=""),
            patch.object(self.app.chat_compaction, "schedule_if_needed"),
            patch.object(self.app.desktop_memory, "enqueue", return_value=False),
            patch.object(self.app, "_CHAT_SERVICE") as service,
        ):
            service.generate = AsyncMock(side_effect=fake_generate)
            self.app._seen_requests.clear()
            for idx, msg in enumerate(("今天挺顺的", "刚才卡了一下", "再来聊聊午饭")):
                turn_index["i"] = idx
                res = await self.app._send_chat(_FakeStreamRequest({
                    "text": msg,
                    "mode": "hybrid",
                    "request_id": f"prefix-cache-{uuid.uuid4().hex[:12]}-{idx}",
                    "agent_enabled": True,
                    "agent_sessions": sessions_per_turn[idx],
                }))
                self.assertIsInstance(res, dict)
                self.assertTrue(res.get("ok"), res)

        self.assertEqual(len(captured_requests), 3)
        # 1) System prompt (messages[0]) must be 100% byte-identical across all 3 turns — even across mood switches!
        self.assertEqual(captured_requests[0].system, captured_requests[1].system)
        self.assertEqual(captured_requests[1].system, captured_requests[2].system)
        # 2) Volatile per-turn context (including expression_hint) must NOT leak into system, and MUST be in turn text!
        for idx, req in enumerate(captured_requests):
            self.assertNotIn(clocks[idx], req.system)
            self.assertNotIn(realities[idx], req.system)
            self.assertNotIn(f"修 bug {idx + 1}", req.system)
            self.assertNotIn("【这轮表达】", req.system)
            self.assertIn(clocks[idx], req.text)
            self.assertIn(realities[idx], req.text)
            self.assertIn(f"修 bug {idx + 1}", req.text)
            self.assertIn(f"刚发生的小镇片段 #{idx}", req.text)
        self.assertIn("这轮可以稍微轻快些", captured_requests[1].text)
        self.assertIn("这轮语气可以稍收一些", captured_requests[2].text)
        # 3) Static L1 memory and static agent instructions stay in system!
        self.assertIn("在海边散步", captured_requests[0].system)
        self.assertIn("内置 Agent 协同能力", captured_requests[0].system)

    async def test_sse_stream_hides_agent_task_and_keeps_canonical_done_extraction(self) -> None:
        raw_reply = (
            '收到，我这就交给后台处理[表情: 开心]。\n'
            '<agent_task>{"action":"resume","sessionId":"sess-1","prompt":"修复登录","confidence":"high"}</agent_task>'
        )

        async def fake_stream_generate(req, *, on_delta=None, on_status=None):
            if callable(on_delta):
                for i in range(0, len(raw_reply), 2):
                    await on_delta(raw_reply[i:i + 2])
            return ChatResponse(content=raw_reply, channel="desktop", conversation_id=req.conversation_id)

        empty_recall = {
            "pinned": "",
            "related": "",
            "items": [],
            "report": {
                "persona_id": "p_default",
                "scope": "desktop:local-user",
                "counts": {},
                "candidates": [],
                "injected_ids": [],
                "blocks": {
                    "pinned": {"limit": 800, "chars": 0},
                    "related": {"limit": 1200, "chars": 0},
                },
            },
        }
        with (
            patch.object(self.app, "_APP_TOKEN", "test-prefix-token"),
            patch.object(config, "DESKTOP_MEMORY_INTENT_ENABLED", False),
            patch.object(config, "CHATLOG_ENABLED", False),
            patch.object(self.app.desktop_recall, "select", side_effect=lambda *_a, **_kw: json.loads(json.dumps(empty_recall))),
            patch.object(chatlog, "recent", return_value=[]),
            patch.object(chatlog, "summary", return_value=""),
            patch.object(self.app.chat_compaction, "schedule_if_needed"),
            patch.object(self.app.desktop_memory, "enqueue", return_value=False),
            patch.object(self.app, "_CHAT_SERVICE") as service,
        ):
            service.generate = AsyncMock(side_effect=fake_stream_generate)
            self.app._seen_requests.clear()
            resp = await self.app._send_chat_stream(_FakeStreamRequest({
                "text": "帮我改一下项目代码",
                "mode": "work",
                "request_id": f"stream-tag-{uuid.uuid4().hex[:12]}",
                "agent_enabled": True,
                "agent_sessions": [{"id": "sess-1", "title": "Nooki", "cwd": "D:/work", "isCurrent": True}],
            }))
            deltas = []
            done_payload = None
            async for frame in resp.body_iterator:
                text_frame = frame.decode("utf-8") if isinstance(frame, (bytes, bytearray)) else str(frame)
                ev = ""
                data_json = None
                for line in text_frame.splitlines():
                    if line.startswith("event:"):
                        ev = line.split(":", 1)[1].strip()
                    elif line.startswith("data:"):
                        data_json = json.loads(line.split(":", 1)[1].strip())
                if ev == "delta" and data_json:
                    deltas.append(data_json["text"])
                elif ev == "done" and data_json:
                    done_payload = data_json

        streamed = "".join(deltas)
        self.assertIn("收到，我这就交给后台处理。", streamed)
        self.assertNotIn("<agent_task>", streamed)
        self.assertNotIn("[表情:", streamed)
        self.assertIsNotNone(done_payload)
        self.assertTrue(done_payload.get("ok"))
        self.assertIsInstance(done_payload.get("agent_task"), dict)
        self.assertEqual(done_payload["agent_task"]["sessionId"], "sess-1")
        self.assertEqual(done_payload["agent_task"]["action"], "resume")

    async def test_narrate_agent_injects_recent_history_and_model_only_receipt(self) -> None:
        from core import agent_dispatch

        scope = "desktop:local-user"
        with patch.object(config, "CHATLOG_ENABLED", True):
            chatlog.append(scope, "user", "帮我把登录接口的超时修一下", meta={"desktop_message_id": "u1"})
            chatlog.append(scope, "assistant", "好，我让后台先看代码。", meta={"desktop_message_id": "a1"})

        captured_hist = []

        async def fake_narrate(history, text, **kw):
            captured_hist.extend(history)
            return "搞定了，登录接口的超时我已经调顺手啦。"

        steps = [
            {"kindLabel": "编辑", "title": "engine/core/auth.py", "status": "completed"},
            {"kindLabel": "命令", "title": "pytest test_auth.py", "status": "completed"},
        ]
        with (
            patch.object(self.app, "_APP_TOKEN", "test-prefix-token"),
            patch.object(config, "API_KEY", "sk-test"),
            patch.object(config, "CHATLOG_ENABLED", True),
            patch.object(self.app.deepseek, "chat_with_history", side_effect=fake_narrate),
        ):
            resp = await self.app._narrate_agent_result(_FakeStreamRequest({
                "persona_id": "",
                "mode": "hybrid",
                "user_prompt": "帮我把登录接口的超时修一下",
                "agent_prompt": "修复 engine/core/auth.py 超时",
                "status": "completed",
                "cwd": "D:/work/nooki",
                "output": "Updated timeout to 30s and passed pytest.",
                "steps": steps,
            }))
            self.assertEqual(resp.status_code, 200)
            payload = json.loads(resp.body.decode("utf-8"))
            self.assertTrue(payload["ok"])
            self.assertTrue(payload["narrated_by_model"])

        # 1) Recent chat history was passed into narration call (not empty [])
        self.assertGreaterEqual(len(captured_hist), 2)
        self.assertIn("登录接口", captured_hist[0]["content"])

        # 2) UI history stays pure natural prose, while model history receives compact execution receipt
        ui_rows = self.app._history_messages(scope)
        self.assertEqual(ui_rows[-1]["content"], "搞定了，登录接口的超时我已经调顺手啦。")
        self.assertNotIn("[后台Agent执行回执]", ui_rows[-1]["content"])

        raw_rows = chatlog.recent(scope, limit=6, for_model=False, include_meta=True)
        model_msgs, _ = chatlog.build_desktop_history_messages(scope, raw_rows)
        self.assertIn("[后台Agent执行回执]", model_msgs[-1]["content"])
        self.assertIn("engine/core/auth.py", model_msgs[-1]["content"])
        self.assertIn("pytest test_auth.py", model_msgs[-1]["content"])
        # Verify compact receipt respects 300-char limit even with many steps
        big_receipt = agent_dispatch.build_compact_execution_receipt(
            status="completed",
            cwd="D:/very/long/project/directory/path/for/testing/truncation",
            steps=[{"kindLabel": "编辑", "title": f"src/module_{i}/long_filename_{i}.py", "status": "completed"} for i in range(12)],
            max_chars=300,
        )
        self.assertLessEqual(len(big_receipt), 300)

    async def test_chat_web_long_prompt_extraction_and_sse_status_event(self) -> None:
        from core import chat_web

        # 81..180 char natural prompt extracts clean <=80-char query
        long_prompt = (
            "我刚才在宿舍跟室友聊了整整半小时新款显卡和年底装机预算的事情，翻了好几个硬件论坛和贴吧也没看懂到底发没发，"
            "你帮我联网查一下 RTX 5090 最新官方定价和发布日期吧，谢谢啦！"
        )
        self.assertGreater(len(long_prompt), 80)
        q = chat_web.query_for(long_prompt, channel="desktop")
        self.assertIsNotNone(q)
        self.assertLessEqual(len(q), 80)
        self.assertIn("RTX 5090", q)

        # Two-line burst message also works, while bare-command newline & >180 char & private stay blocked
        burst_prompt = "刚看完发布会预告\n\n帮我联网查一下明日方舟终末地最新公测日期"
        qb = chat_web.query_for(burst_prompt, channel="desktop")
        self.assertIsNotNone(qb)
        self.assertIn("终末地", qb)
        self.assertIsNone(chat_web.query_for("请搜索\n合成主题", channel="desktop"))
        self.assertIsNone(chat_web.query_for("请搜索" + "x" * 181, channel="desktop"))
        self.assertIsNone(chat_web.query_for(long_prompt + " sk-secret12345678", channel="desktop"))

        # SSE stream emits status event before web lookup runs
        async def fake_generate_with_status(req, *, on_delta=None, on_status=None):
            if callable(on_status):
                await on_status("正在联网查证…")
            if callable(on_delta):
                await on_delta("查到了，还没正式发售。")
            return ChatResponse(content="查到了，还没正式发售。", channel="desktop", conversation_id=req.conversation_id)

        empty_recall = {
            "pinned": "",
            "related": "",
            "items": [],
            "report": {
                "persona_id": "p_default",
                "scope": "desktop:local-user",
                "counts": {},
                "candidates": [],
                "injected_ids": [],
                "blocks": {
                    "pinned": {"limit": 800, "chars": 0},
                    "related": {"limit": 1200, "chars": 0},
                },
            },
        }
        with (
            patch.object(self.app, "_APP_TOKEN", "test-prefix-token"),
            patch.object(config, "DESKTOP_MEMORY_INTENT_ENABLED", False),
            patch.object(config, "CHATLOG_ENABLED", False),
            patch.object(self.app.desktop_recall, "select", side_effect=lambda *_a, **_kw: json.loads(json.dumps(empty_recall))),
            patch.object(chatlog, "recent", return_value=[]),
            patch.object(chatlog, "summary", return_value=""),
            patch.object(self.app.chat_compaction, "schedule_if_needed"),
            patch.object(self.app.desktop_memory, "enqueue", return_value=False),
            patch.object(self.app, "_CHAT_SERVICE") as service,
        ):
            service.generate = AsyncMock(side_effect=fake_generate_with_status)
            self.app._seen_requests.clear()
            resp = await self.app._send_chat_stream(_FakeStreamRequest({
                "text": long_prompt,
                "mode": "hybrid",
                "request_id": f"web-status-{uuid.uuid4().hex[:12]}",
            }))
            events = []
            async for frame in resp.body_iterator:
                text_frame = frame.decode("utf-8") if isinstance(frame, (bytes, bytearray)) else str(frame)
                ev, payload_data = "", None
                for line in text_frame.splitlines():
                    if line.startswith("event:"):
                        ev = line.split(":", 1)[1].strip()
                    elif line.startswith("data:"):
                        payload_data = json.loads(line.split(":", 1)[1].strip())
                if ev:
                    events.append((ev, payload_data))

        self.assertTrue(any(ev == "status" and d.get("text") == "正在联网查证…" for ev, d in events), events)
        self.assertTrue(any(ev == "delta" and "查到了" in d.get("text", "") for ev, d in events), events)

    def test_should_inject_agent_sessions_covers_continuation_recent_history_and_warm_session(self) -> None:
        now_ms = 1_797_600_000_000.0
        cold_sessions = [{
            "id": "proj_1a6b8e4e",
            "title": "鹈鹕动画",
            "cwd": "D:/work/svg",
            "taskCount": 2,
            "isCurrent": True,
            "isRunning": False,
            "updatedAt": now_ms - 60 * 60 * 1000,  # 1 hour ago (cold)
        }]
        warm_sessions = [{
            **cold_sessions[0],
            "updatedAt": now_ms - 10 * 60 * 1000,  # 10 min ago (warm)
        }]
        recent_agent_rows = [{
            "role": "assistant",
            "content": "刚才截断了",
            "meta": {"desktop_agent_narration": True, "desktop_agent_receipt": "[后台Agent执行回执] interrupted"},
        }]

        # Cold casual chat -> no unnecessary session inventory bloat
        self.assertFalse(self.app._should_inject_agent_sessions(
            "hybrid", "今天晚饭吃啥", cold_sessions, [], now_ms=now_ms,
        ))
        # Natural continuation cue ("继续那个任务吧我把思考限度改了") -> injected even when cold!
        self.assertTrue(self.app._should_inject_agent_sessions(
            "hybrid", "继续那个任务吧我把思考限度改了", cold_sessions, [], now_ms=now_ms,
        ))
        # Recent Agent history row -> injected even on vague follow-up ("行，再来一次")
        self.assertTrue(self.app._should_inject_agent_sessions(
            "hybrid", "行，再来一次", cold_sessions, recent_agent_rows, now_ms=now_ms,
        ))
        # Warm session within 30 minutes -> injected even on vague follow-up
        self.assertTrue(self.app._should_inject_agent_sessions(
            "hybrid", "按刚才说的来吧", warm_sessions, [], now_ms=now_ms,
        ))

    async def test_hybrid_static_agent_protocol_preserves_prefix_cache_across_casual_and_continue_turns(self) -> None:
        captured = []

        async def fake_generate(req, *, on_delta=None):
            captured.append(req)
            return ChatResponse(content="收到。", channel="desktop", conversation_id=req.conversation_id)

        empty_recall = {
            "pinned": "",
            "related": "",
            "items": [],
            "report": {
                "persona_id": "p_default",
                "scope": "desktop:local-user",
                "counts": {},
                "candidates": [],
                "injected_ids": [],
                "blocks": {
                    "pinned": {"limit": 800, "chars": 0},
                    "related": {"limit": 1200, "chars": 0},
                },
            },
        }
        old_ms = 1_000_000_000_000  # cold session
        sessions = [{
            "id": "proj_1a6b8e4e",
            "title": "鹈鹕动画",
            "cwd": "D:/work/svg",
            "lastSummary": "画 SVG",
            "taskCount": 2,
            "isCurrent": True,
            "isRunning": False,
            "updatedAt": old_ms,
        }]
        with (
            patch.object(self.app, "_APP_TOKEN", "test-prefix-token"),
            patch.object(config, "DESKTOP_MEMORY_INTENT_ENABLED", False),
            patch.object(config, "CHATLOG_ENABLED", False),
            patch.object(self.app.desktop_recall, "select", side_effect=lambda *_a, **_kw: json.loads(json.dumps(empty_recall))),
            patch.object(chatlog, "recent", return_value=[]),
            patch.object(chatlog, "summary", return_value=""),
            patch.object(self.app.chat_compaction, "schedule_if_needed"),
            patch.object(self.app.desktop_memory, "enqueue", return_value=False),
            patch.object(self.app.clock, "context", return_value="【时间】2026-12-18 19:34"),
            patch.object(self.app.system_monitor, "brief_reality_snapshot", return_value=""),
            patch.object(self.app, "_CHAT_SERVICE") as service,
        ):
            service.generate = AsyncMock(side_effect=fake_generate)
            self.app._seen_requests.clear()
            for text in ("今天晚饭吃啥", "继续那个任务吧我把思考限度改了"):
                resp = await self.app._send_chat(_FakeStreamRequest({
                    "text": text,
                    "mode": "hybrid",
                    "agent_enabled": True,
                    "agent_sessions": sessions,
                    "request_id": f"route2-{uuid.uuid4().hex[:10]}",
                }))
                self.assertTrue(resp.get("ok"), resp)

        self.assertEqual(len(captured), 2)
        # System prompt stays 100% byte-identical across casual & continuation turns AND carries Agent protocol!
        self.assertEqual(captured[0].system, captured[1].system)
        self.assertIn("<agent_task>", captured[0].system)
        self.assertIn("严禁口头空炮", captured[0].system)
        # Turn 1 (cold casual) omits session list; Turn 2 ("继续那个任务吧...") injects proj_1a6b8e4e in dynamic text!
        self.assertNotIn("proj_1a6b8e4e", captured[0].text)
        self.assertIn("proj_1a6b8e4e", captured[1].text)


if __name__ == "__main__":
    unittest.main()
