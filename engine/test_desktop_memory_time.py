"""M9: owned synthetic timestamps only; no network or user data."""
import asyncio
import copy
import json
import math
import time
from datetime import datetime, timedelta, timezone
import importlib
import unittest
from unittest.mock import AsyncMock, patch

import nonebot
from core import config, desktop_memory as dm, desktop_memory_natural as natural
from core import desktop_recall, desktop_memory_time as dates, memory, reminders
import test_desktop_memory as fixtures
import test_desktop_memory_natural as api_fixtures
from test_desktop_relation import Request, A, SCOPE

SOURCE = datetime(2026, 1, 31, 23, 59, 30).timestamp()
TEXT = "提醒我明天交python作业"

class DesktopTimeStoreTests(fixtures.MemoryFixture, unittest.TestCase):
    def test_cross_day_identical_words_do_not_reuse_an_old_day(self):
        with patch("time.time", return_value=SOURCE):
            first = self.mutate(text=TEXT)["id"]
        with patch("time.time", return_value=SOURCE + 86400):
            second = self.mutate(text=TEXT)["id"]
        self.assertNotEqual(first, second)
        self.assertEqual(len(memory._load()["facts"]), 2)
        recall = desktop_recall.select(self.identity, "python作业", now=SOURCE + 86400)
        self.assertEqual(set(recall["report"]["injected_ids"]), {first, second})
        self.assertIn("2026-02-01", recall["related"])
        self.assertIn("2026-02-02", recall["related"])

    def test_legacy_relative_date_is_not_inferred_from_saved_time(self):
        with patch("time.time", return_value=SOURCE):
            saved = self.mutate(text=TEXT)
        fact = memory._load()["facts"][0]
        fact.pop("desktop_time", None)
        self.mutate("pin", id=saved["id"])
        result = desktop_recall.select(self.identity, "python作业", now=SOURCE + 86400 * 3)
        prompt = result["pinned"] + result["related"]
        self.assertIn("相对日期未确认，不可当成今天安排", prompt)
        self.assertNotIn("09:00", prompt)
        self.assertEqual(fact["text"], TEXT)

    def test_review_b_actual_recall_retains_record_time_for_preferences_and_events(self):
        with patch("time.time", return_value=SOURCE):
            preference = self.mutate(text="我喜欢咖啡")
            event = self.mutate(text="我2026-02-01交python作业")
        for query, saved in (("咖啡", preference), ("python作业", event)):
            with self.subTest(query=query):
                result = desktop_recall.select(self.identity, query, now=SOURCE + 86400 * 2)
                self.assertIn(saved["id"], result["report"]["injected_ids"])
                self.assertIn("记录于2026-01-31 23:59", result["related"])
                self.assertIn("记录时间，非事件日期", result["related"])
        self.assertIn("对应日期已过去", result["related"])
        self.assertNotIn("09:00", result["related"])


    def test_review_b_plain_record_note_is_charged_as_a_complete_line(self):
        with patch("time.time", return_value=SOURCE):
            saved = self.mutate(text="我喜欢咖啡")
        before = memory.FILE.read_bytes()
        tiny = {"pinned": 0, "related": len(desktop_recall.RELATED_HEADER) + len("我喜欢咖啡") + 5}
        result = desktop_recall.select(self.identity, "咖啡", now=SOURCE, budgets=tiny)
        self.assertNotIn(saved["id"], result["report"]["injected_ids"])
        self.assertEqual(result["related"], "")
        self.assertEqual(memory.FILE.read_bytes(), before)


class DesktopTimeApiTests(fixtures.MemoryFixture, unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init(_env_file=())
        cls.app = importlib.import_module("plugins.desktop_app")

    def setUp(self):
        super().setUp()
        self.turns = 0
        self.stack.enter_context(patch.object(config, "DESKTOP_MEMORY_INTENT_ENABLED", True))
        self.stack.enter_context(patch.object(config, "REQUEST_TIMEOUT", 90))
        self.stack.enter_context(patch.object(self.app, "_APP_TOKEN", "test-token"))
        self.stack.enter_context(patch.object(self.app, "_CHAT_LOCK", asyncio.Lock()))
        self.stack.enter_context(patch.object(self.app.chat_compaction, "schedule_if_needed"))
        self.stack.enter_context(patch.object(self.app.clock, "context", return_value="合成时间"))
        self.stack.enter_context(patch.object(natural, "pending", natural.PendingProposals()))
        self.stack.enter_context(patch.object(dm, "kick"))
        self.stack.enter_context(patch.object(reminders, "add", side_effect=AssertionError("desktop must not schedule")))

    send = api_fixtures.NaturalMemoryApiTests.send

    async def test_actual_api_source_midnight_confirm_reload_and_recall(self):
        with patch("time.time", return_value=SOURCE):
            response = await self.send(TEXT, fact=TEXT)
        self.generated.assert_awaited_once()
        token = response["memory_proposal"]["id"]
        with patch("time.time", return_value=SOURCE + 60):
            saved = await self.app._respond_natural_memory(Request({"persona_id": A, "proposal_id": token, "confirmed": True}))
        self.assertEqual(saved["status"], "saved")
        memory._cache = None
        fact = memory._load()["facts"][0]
        self.assertEqual(fact["desktop_time"]["source_at"], SOURCE)
        self.assertEqual(fact["desktop_time"]["event_date"], "2026-02-01")
        self.assertEqual(fact["text"], TEXT)
        self.assertEqual(fact["created"], SOURCE + 60)
        self.assertEqual(fact["desktop_provenance"]["at"], SOURCE + 60)
        result = desktop_recall.select(self.identity, "python作业", now=SOURCE + 86400 * 3)
        self.assertIn("2026-02-01", result["related"])
        self.assertIn("不代表事项已完成", result["related"])
        with patch("time.time", return_value=SOURCE + 86400 * 3):
            ordinary = await self.send("python作业", intent="none", reply="先核对原话日期。")
        self.generated.assert_awaited_once()
        self.assertNotIn("memory_proposal", ordinary)
        self.assertIn("2026-02-01", self.last_request.system)
        self.assertIn("不代表事项已完成", self.last_request.system)


    async def test_cancel_expire_role_change_and_spoofed_confirm_never_write(self):
        for index, mode in enumerate(("cancel", "expire", "role", "spoof")):
            with self.subTest(mode=mode), patch("time.time", return_value=SOURCE):
                response = await self.send(TEXT, fact=TEXT, request_id=f"m9-deny-{index}")
            token = response["memory_proposal"]["id"]
            body = {"persona_id": A, "proposal_id": token, "confirmed": mode != "cancel"}
            if mode == "role":
                body["persona_id"] = api_fixtures.B
            if mode == "spoof":
                body["source_at"] = SOURCE - 86400 * 10
            with patch("time.time", return_value=SOURCE + (121 if mode == "expire" else 30)):
                result = await self.app._respond_natural_memory(Request(body))
            if mode == "cancel":
                self.assertEqual(result["status"], "denied")
            else:
                self.assertIn(result.status_code, (400, 409))
            self.assertEqual(memory._load()["facts"], [])
            self.generated.assert_awaited_once()

    async def test_replay_keeps_original_event_and_does_not_schedule(self):
        with patch.object(reminders, "add", side_effect=AssertionError("desktop must not schedule")), patch("time.time", return_value=SOURCE):
            response = await self.send(TEXT, fact=TEXT)
        token = response["memory_proposal"]["id"]
        body = {"persona_id": A, "proposal_id": token, "confirmed": True}
        with patch("time.time", return_value=SOURCE + 60):
            await self.app._respond_natural_memory(Request(body))
        before = memory.FILE.read_bytes()
        with patch("time.time", return_value=SOURCE + 86400 * 3):
            replayed = await self.app._respond_natural_memory(Request(body))
        self.assertTrue(replayed["replayed"])
        self.assertEqual(memory.FILE.read_bytes(), before)
        self.generated.assert_awaited_once()

    async def test_default_off_plain_chat_keeps_original_path(self):
        with patch.object(config, "DESKTOP_MEMORY_INTENT_ENABLED", False), patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(return_value=api_fixtures.ChatResponse("好的，先聊聊作业。", "desktop", SCOPE))) as generated:
            response = await self.app._send_chat(Request({"persona_id": A, "text": TEXT, "request_id": "m9-default-off"}))
        self.assertEqual(response["text"], "好的，先聊聊作业。")
        self.assertNotIn("memory_proposal", response)
        generated.assert_awaited_once()
        self.assertEqual(memory._load()["facts"], [])

    async def test_actual_candidate_approval_uses_original_source_not_review_time(self):
        text = "我要明天交python作业"
        with patch("time.time", return_value=SOURCE):
            job = self.job(text)
        with patch("time.time", return_value=SOURCE + 60), patch.object(dm.llm_service, "chat_text", AsyncMock(return_value=self.candidates(job))) as generated:
            await dm.run_one(job["id"])
        generated.assert_awaited_once()
        candidate = dm.view(self.identity)["candidates"][0]
        self.assertEqual(candidate["desktop_time"]["source_at"], SOURCE)
        data = memory._load()
        dm._state(data)["candidates"][0].pop("desktop_time")
        memory._save()
        before_view = copy.deepcopy(data)
        with patch.object(memory, "_save", side_effect=AssertionError("view must not migrate legacy storage")):
            candidate = dm.view(self.identity)["candidates"][0]
        self.assertEqual(candidate["desktop_time"]["source_at"], SOURCE)
        self.assertEqual(memory._load(), before_view)
        with patch("time.time", return_value=SOURCE + 86400 * 3):
            result = self.mutate("approve", id=candidate["id"])
        self.assertTrue(result["ok"])
        memory._cache = None
        fact = memory._load()["facts"][0]
        self.assertEqual(fact["desktop_time"]["event_date"], "2026-02-01")
        self.assertEqual(fact["desktop_provenance"]["message_id"], job["source_id"])


    async def test_historical_source_across_midnight_keeps_its_original_day(self):
        with patch("time.time", return_value=SOURCE):
            await self.send(TEXT, intent="none", reply="先聊聊这件事。")
        with patch("time.time", return_value=SOURCE + 60):
            proposed = await self.send("帮我记一下刚才那件事", old=True, fact=TEXT)
        self.generated.assert_awaited_once()
        with patch("time.time", return_value=SOURCE + 70):
            saved = await self.app._respond_natural_memory(Request({"persona_id": A, "proposal_id": proposed["memory_proposal"]["id"], "confirmed": True}))
        self.assertTrue(saved["ok"])
        row = memory._load()["facts"][0]
        self.assertEqual(row["desktop_time"]["source_at"], SOURCE)
        self.assertEqual(row["desktop_time"]["event_date"], "2026-02-01")

    async def test_panel_and_command_input_waiting_over_midnight_dont_reanchor(self):
        for index, path in enumerate(("panel", "command")):
            with self.subTest(path=path):
                view = dm.view(self.identity)
                with patch("time.time", return_value=SOURCE) as clock:
                    class MidnightLock:
                        async def __aenter__(self):
                            clock.return_value = SOURCE + 60
                        async def __aexit__(self, *args):
                            return False
                    with patch.object(self.app, "_chat_lock", return_value=MidnightLock()), patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(side_effect=AssertionError("explicit save needs no model"))) as generated:
                        if path == "panel":
                            body = {"persona_id": A, "action": "remember", "text": TEXT, "request_id": f"{index + 900:032x}", "revision": view["revision"], "facts_revision": view["facts_revision"], "confirmed": True}
                            response = await self.app._memory_mutate(Request(body))
                            self.assertTrue(response["ok"])
                        else:
                            response = await self.app._send_chat(Request({"persona_id": A, "text": "记住：" + TEXT, "request_id": "m9-clock-command"}))
                            self.assertEqual(response["memory_notice"], "remember:ok")
                    generated.assert_not_awaited()
                rows = memory._load()["facts"]
                self.assertEqual(rows[-1]["desktop_time"]["source_at"], SOURCE)
                self.assertEqual(rows[-1]["desktop_time"]["event_date"], "2026-02-01")

    async def test_review_a_actual_queue_midnight_keeps_current_input_date(self):
        captured = []
        original = natural.capture
        def observe(*args, **kwargs):
            snapshot = original(*args, **kwargs)
            captured.append(snapshot)
            return snapshot
        with patch("time.time", return_value=SOURCE) as clock:
            class Queued:
                async def __aenter__(self):
                    clock.return_value = SOURCE + 60
                async def __aexit__(self, *args):
                    return False
            with patch.object(self.app, "_chat_lock", return_value=Queued()), patch.object(natural, "capture", side_effect=observe):
                response = await self.send(TEXT, fact=TEXT)
            saved = await self.app._respond_natural_memory(Request({"persona_id": A, "proposal_id": response["memory_proposal"]["id"], "confirmed": True}))
        self.generated.assert_awaited_once()
        self.assertEqual(saved["status"], "saved")
        self.assertEqual(captured[0].context.sources[0].at, SOURCE)
        self.assertLessEqual(captured[0].limits.deadline - time.monotonic(), 60)
        memory._cache = None
        self.assertEqual(memory._load()["facts"][0]["desktop_time"]["event_date"], "2026-02-01")

    async def test_review_a_queue_never_renews_120_second_source_age(self):
        with patch.object(config, "REQUEST_TIMEOUT", 300), patch("time.time", return_value=SOURCE) as clock:
            class ExpiredQueue:
                async def __aenter__(self):
                    clock.return_value = SOURCE + 121
                async def __aexit__(self, *args):
                    return False
            with patch.object(self.app, "_chat_lock", return_value=ExpiredQueue()):
                response = await self.send(TEXT, fact=TEXT)
        self.generated.assert_not_awaited()
        self.assertEqual(response.status_code, 409)
        self.assertNotIn("memory_proposal", response.body.decode())
        self.assertEqual(memory._load()["facts"], [])
        self.assertEqual(natural.pending._rows, {})

    async def test_review_c_actual_api_terminal_period_keeps_literal_source(self):
        text = TEXT + "。"
        with patch("time.time", return_value=SOURCE):
            response = await self.send(text, fact=text)
            await self.app._respond_natural_memory(Request({"persona_id": A, "proposal_id": response["memory_proposal"]["id"], "confirmed": True}))
        self.generated.assert_awaited_once()
        fact = memory._load()["facts"][0]
        self.assertEqual(fact["text"], text)
        self.assertEqual(fact["desktop_provenance"]["quote"], text)
        self.assertEqual(fact["desktop_time"]["event_date"], "2026-02-01")


    async def test_review_a_chat_body_cannot_supply_source_time_or_offset(self):
        async def fake(request):
            payload = json.loads(request.text)
            return api_fixtures.ChatResponse(api_fixtures.envelope(payload, fact=TEXT), "desktop", SCOPE)
        with patch("time.time", return_value=SOURCE), patch.object(self.app._CHAT_SERVICE, "generate", AsyncMock(side_effect=fake)) as generated:
            response = await self.app._send_chat(Request({"persona_id": A, "text": TEXT,
                "request_id": "m9-review-forged-clock", "input_at": SOURCE + 86400,
                "source_at": SOURCE + 86400, "source_utc_offset_seconds": -43200, "offset": -43200}))
            await self.app._respond_natural_memory(Request({"persona_id": A,
                "proposal_id": response["memory_proposal"]["id"], "confirmed": True}))
        generated.assert_awaited_once()
        temporal = memory._load()["facts"][0]["desktop_time"]
        self.assertEqual(temporal["source_at"], SOURCE)
        self.assertEqual(temporal["source_utc_offset_seconds"], int(datetime.fromtimestamp(SOURCE).astimezone().utcoffset().total_seconds()))
        self.assertEqual(temporal["event_date"], "2026-02-01")


class DesktopTimeMetadataTests(unittest.TestCase):
    def test_calendar_offsets_month_year_leap_and_midnight(self):
        cases = [(datetime(2025, 12, 31, 23, 59), "明天", "2026-01-01"),
                 (datetime(2024, 2, 28), "明天", "2024-02-29"),
                 (datetime(2024, 2, 29), "明天", "2024-03-01"),
                 (datetime(2026, 2, 28), "明天", "2026-03-01"),
                 (datetime(2026, 1, 1), "昨天", "2025-12-31"),
                 (datetime(2026, 1, 1), "前天", "2025-12-30"),
                 (datetime(2025, 12, 31), "后天", "2026-01-02"),
                 (datetime(2026, 1, 31, 23, 59), "今天", "2026-01-31")]
        for stamp, relative, target in cases:
            with self.subTest(stamp=stamp, relative=relative):
                self.assertEqual(dates.metadata("我" + relative + "去医院", stamp.timestamp())["event_date"], target)

    def test_ambiguous_quoted_compound_negated_and_recurring_are_not_dates(self):
        cases = ["我今天和明天去医院", "我明天不去医院", "我后天去医院或者回家", "我明天去医院，然后回家", "如果明天去医院", '我说"后天去医院"', "我大后天去医院", "2026-02-01也就是明天去医院", "明天去医院吗", "明天二月一日去医院", "今天下周去医院", "后天之前交作业", "明天去医院并买药", "明天去医院。接着去学校", "明天周一去医院", "我每天提醒自己今天交作业", "每周明天跑步"]
        for text in cases:
            with self.subTest(text=text):
                value = dates.metadata(text, SOURCE)
                self.assertEqual(value["event_date"], "")
                self.assertNotIn("对应 2026", dates.note({"text": text, "desktop_time": value}, now=SOURCE))
        plain = dates.note({"text": "我喜欢鲸鱼", "desktop_time": dates.metadata("我喜欢鲸鱼", SOURCE)})
        self.assertEqual(plain, "记录于未知（记录时间，非事件日期）；")
        self.assertNotIn("事件日期对应", plain)
        self.assertNotIn("提醒", plain)

    def test_invalid_epoch_and_corrupt_metadata_fail_to_unknown(self):
        for value in (None, 0, -1, True, "123", {}, float("nan"), float("inf"), 1e50):
            with self.subTest(value=repr(value)):
                temporal = dates.metadata(TEXT, value)
                self.assertEqual(temporal["event_date"], "")
                self.assertIn(dates.UNKNOWN, dates.note({"text": TEXT, "desktop_time": temporal}))
        for value in (None, {}, {"version": True}, {"version": 1, "source_at": SOURCE, "kind": []}, {"version": 1, "source_at": SOURCE, "kind": "relative", "source_date": "broken", "event_date": "2026-02-01"}):
            self.assertIn(dates.UNKNOWN, dates.note({"text": TEXT, "desktop_time": value}))

    def test_past_today_future_and_unknown_now_do_not_assert_completion(self):
        row = {"text": TEXT, "desktop_time": dates.metadata(TEXT, SOURCE)}
        for at, expected in ((SOURCE, "将来"), (SOURCE + 60, "今日"), (SOURCE + 86400 * 3, "对应日期已过去"), (float("nan"), "关系未知")):
            with self.subTest(at=at):
                note = dates.note(row, now=at)
                self.assertIn(expected, note)
                self.assertIn("不代表事项已完成", note)
                self.assertNotIn("09:00", note)

    def test_qq_date_parser_and_schedule_contract_unchanged(self):
        self.assertIsNone(memory._event_time("我后天去医院"))
        self.assertEqual(memory._event_time("2030年2月1日去医院"), datetime(2030, 2, 1, 9, 0))
        self.assertEqual(reminders.parse_when("每天9点", now=datetime(2026, 1, 31)), {"kind": "daily", "time": "09:00"})
        self.assertEqual(reminders.parse_when("每周一9点", now=datetime(2026, 1, 31)), {"kind": "weekly", "days": [0], "time": "09:00"})
        self.assertIsNone(reminders.parse_when("明天", now=datetime(2026, 1, 31)))

    def test_review_b_records_are_distinct_from_absolute_event_dates(self):
        ordinary = dates.note({"text": "我喜欢咖啡", "created": SOURCE}, now=SOURCE + 86400)
        self.assertIn("记录于2026-01-31 23:59", ordinary)
        self.assertIn("记录时间，非事件日期", ordinary)
        self.assertNotIn("事件日期对应", ordinary)
        absolute = dates.note({"text": "我2026-02-01交python作业", "created": SOURCE}, now=SOURCE + 86400 * 2)
        self.assertIn("2026-02-01", absolute)
        self.assertIn("对应日期已过去", absolute)
        self.assertIn("不代表事项已完成", absolute)
        self.assertNotIn("09:00", absolute)
        legacy = dates.note({"text": TEXT, "created": SOURCE}, now=SOURCE + 86400)
        self.assertIn("记录于2026-01-31 23:59", legacy)
        self.assertIn("相对日期未确认，不可当成今天安排", legacy)
        self.assertNotIn("原话相对日期对应", legacy)
        for created in (None, float("nan"), float("inf"), -1):
            note = dates.note({"text": "我喜欢咖啡", "created": created, "updated": SOURCE, "last_used": SOURCE}, now=SOURCE)
            self.assertIn("记录于未知", note)
        for text in ("我2月1日交作业", "我2026-02-30交作业", "我2026-02-01或2026-02-02交作业", "我不在2026-02-01交作业", '我说“2026-02-01交作业”', "我2026-02-01交作业。然后回家"):
            with self.subTest(text=text):
                note = dates.note({"text": text, "created": SOURCE}, now=SOURCE)
                self.assertIn("事件日期未确认", note)
                self.assertNotIn("事件日期对应", note)

    def test_review_c_only_terminal_statement_marks_are_analysis_normalized(self):
        for ending in ("。", ".", "！", "!", "。 "):
            with self.subTest(ending=ending):
                value = dates.metadata(TEXT + ending, SOURCE)
                self.assertEqual(value["event_date"], "2026-02-01")
        for text in (TEXT + "？", TEXT + "。再回家", "我明天交作业。后天回家", "我明天不交作业。", "我说“明天交作业”。", "我`明天`交作业。"):
            with self.subTest(text=text):
                self.assertEqual(dates.metadata(text, SOURCE)["kind"], "unknown")


    def test_review_d_timezone_change_keeps_frozen_source_day_and_offset(self):
        stamp = datetime(2026, 1, 31, 23, 30, tzinfo=timezone.utc).timestamp()
        def host(zone):
            return lambda value: datetime.fromtimestamp(value, zone) if type(value) in (int, float) and value > 0 and math.isfinite(value) else None
        with patch.object(dates, "_local", side_effect=host(timezone(timedelta(hours=-8)))):
            temporal = dates.metadata(TEXT + "。", stamp)
        self.assertEqual(temporal["source_date"], "2026-01-31")
        self.assertEqual(temporal["source_utc_offset_seconds"], -28800)
        self.assertEqual(temporal["event_date"], "2026-02-01")
        row = {"text": TEXT + "。", "created": stamp, "desktop_time": temporal}
        with patch.object(dates, "_local", side_effect=host(timezone(timedelta(hours=14)))):
            projected = dates.presentation(row, now=stamp)
            self.assertEqual(projected["desktop_time"]["source_date"], "2026-01-31")
            self.assertEqual(projected["desktop_time"]["event_date"], "2026-02-01")
            self.assertIn("2026-02-01（今日）", projected["desktop_time_notice"])
            corrupt = dict(row, desktop_time=dict(temporal, source_utc_offset_seconds=50400))
            self.assertIsNone(dates.presentation(corrupt)["desktop_time"])
            legacy = dict(row, desktop_time=dict(temporal, version=1))
            legacy["desktop_time"].pop("source_utc_offset_seconds")
            self.assertEqual(dates.presentation(legacy)["desktop_time"]["event_date"], "2026-02-01")


    def test_review_b_absolute_dates_are_day_only_and_calendar_checked(self):
        for text in ("2026-02-01交作业。", "2026/2/1交作业！", "2026年2月1日交作业", "2026年2月1号交作业"):
            for now, state in ((SOURCE, "将来"), (SOURCE + 60, "今日"), (SOURCE + 86400 * 2, "对应日期已过去")):
                with self.subTest(text=text, state=state):
                    note = dates.note({"text": text, "created": SOURCE}, now=now)
                    self.assertIn("2026-02-01（" + state + "）", note)
                    self.assertIn("不代表事项已完成", note)
                    self.assertNotIn("09:00", note)
        for text in ("2025-02-29交作业", "2026-13-01交作业", "2026-02-01交作业？", "2026-02-01交作业!再回家", "2026-02-01交作业，去学校", "2026年2月交作业", "2/1交作业"):
            with self.subTest(text=text):
                self.assertIn("事件日期未确认", dates.note({"text": text, "created": SOURCE}, now=SOURCE))
        self.assertIn("2024-02-29", dates.note({"text": "2024-02-29交作业", "created": SOURCE}, now=SOURCE))


class DesktopTimeMutationTests(fixtures.MemoryFixture, unittest.TestCase):
    def test_pin_share_correct_same_text_and_reload_never_refresh_event(self):
        with patch("time.time", return_value=SOURCE):
            saved = self.mutate(text=TEXT)
        before = memory._load()["facts"][0]["desktop_time"].copy()
        for action in ("pin", "unpin", "share", "unshare", "correct"):
            with self.subTest(action=action), patch("time.time", return_value=SOURCE + 86400 * 5):
                self.mutate(action, id=saved["id"], text=TEXT, share_confirmed=True)
                memory._cache = None
                self.assertEqual(memory._load()["facts"][0]["desktop_time"], before)

    def test_legacy_unchanged_edit_is_not_a_silent_date_migration(self):
        saved = self.mutate(text=TEXT)
        memory._cache["facts"][0].pop("desktop_time")
        memory._save()
        self.mutate("correct", id=saved["id"], text=TEXT)
        memory._cache = None
        row = memory._load()["facts"][0]
        self.assertNotIn("desktop_time", row)
        self.assertIn(dates.UNKNOWN, dates.note(row))

    def test_new_edit_and_manual_source_id_use_host_input_time_only(self):
        with patch("time.time", return_value=SOURCE):
            source, _ = self.source(TEXT)
            saved = self.mutate(text=TEXT)
        with patch("time.time", return_value=SOURCE + 86400):
            self.mutate("correct", id=saved["id"], text="我后天去医院")
            result = self.mutate(text=TEXT, source_id=source)
        rows = {row["id"]: row for row in memory._load()["facts"]}
        self.assertEqual(rows[saved["id"]]["desktop_time"]["event_date"], "2026-02-03")
        edit = rows[saved["id"]]["desktop_edits"][-1]
        self.assertEqual(edit["text"], TEXT)
        self.assertEqual(edit["desktop_time"]["event_date"], "2026-02-01")
        self.assertEqual(rows[result["id"]]["desktop_time"]["event_date"], "2026-02-02")
        for field in ("source_at", "offset", "source_utc_offset_seconds", "desktop_time"):
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.mutate(text=TEXT, **{field: SOURCE})

    def test_annotations_are_counted_inside_unchanged_recall_budget(self):
        with patch("time.time", return_value=SOURCE):
            saved = self.mutate(text=TEXT)
        self.mutate("pin", id=saved["id"])
        original = memory.FILE.read_bytes()
        result = desktop_recall.select(self.identity, "python作业", now=SOURCE + 86400 * 3, budgets={"pinned": len(desktop_recall.PIN_HEADER) + len(TEXT) + 8, "related": 0})
        self.assertNotIn(saved["id"], result["report"]["injected_ids"])
        self.assertEqual(memory.FILE.read_bytes(), original)


if __name__ == "__main__":
    unittest.main()
