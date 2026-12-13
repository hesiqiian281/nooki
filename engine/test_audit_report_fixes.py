import json
import importlib
import io
import tempfile
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import nonebot
from core import backup, chat_compaction, config, envfile, jsonstore, memory, relation, tasks
from core import network_security


class ImportantMemoryInjectionTests(unittest.TestCase):
    def test_all_important_facts_are_included_even_when_search_returns_none(self):
        rows = [
            {"id": f"important-{index}", "text": f"重要事实{index}",
             "important": True, "updated": index}
            for index in range(1, 7)
        ]
        with (
            patch.object(config, "MEMORY_ENABLED", True),
            patch.object(config, "MEMORY_INJECT_CHARS", 4000),
            patch.object(memory, "importants", return_value=rows),
            patch.object(memory, "search", return_value=[]),
        ):
            prompt = memory.context("private:test", "无关查询")

        for index in range(1, 7):
            self.assertIn(f"重要事实{index}", prompt)

    def test_important_and_search_results_are_deduplicated_and_budget_keeps_one(self):
        row = {"id": "same", "text": "重要事实文本", "important": True, "updated": 1}
        with (
            patch.object(config, "MEMORY_ENABLED", True),
            patch.object(config, "MEMORY_INJECT_CHARS", 2),
            patch.object(memory, "importants", return_value=[row]),
        ):
            prompt = memory.context("private:test", "查询", picked=[row])

        self.assertNotIn("重要事实文本", prompt)
        self.assertIn("【你记得关于对方的事", prompt)
        self.assertIn("…", prompt)


class JsonStoreRecoveryTests(unittest.TestCase):
    def test_missing_main_recovers_valid_backup(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "state.json"
            backup = path.with_name(path.name + ".bak")
            backup.write_text('{"kept": 7}', encoding="utf-8")

            self.assertEqual(jsonstore.load(path, {}), {"kept": 7})
            self.assertEqual(json.loads(path.read_text(encoding="utf-8")), {"kept": 7})
            self.assertTrue(backup.exists())

    def test_pending_temp_is_preferred_to_backup_after_interrupted_publish(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "state.json"
            pending = path.with_name(path.name + ".tmp")
            backup = path.with_name(path.name + ".bak")
            pending.write_text('{"version": 2}', encoding="utf-8")
            backup.write_text('{"version": 1}', encoding="utf-8")

            self.assertEqual(jsonstore.load(path, {}), {"version": 2})
            self.assertEqual(json.loads(path.read_text(encoding="utf-8")), {"version": 2})
            self.assertEqual(json.loads(backup.read_text(encoding="utf-8")), {"version": 1})

    def test_corrupt_main_never_overwrites_the_only_valid_backup(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "state.json"
            backup = path.with_name(path.name + ".bak")
            path.write_text("{broken", encoding="utf-8")
            backup.write_text('{"safe": true}', encoding="utf-8")

            recovered = jsonstore.load(path, {})
            jsonstore.dump(path, recovered)

            self.assertEqual(json.loads(backup.read_text(encoding="utf-8")), {"safe": True})
            self.assertEqual(jsonstore.load(path, {}), {"safe": True})

    def test_explicit_delete_tombstone_does_not_resurrect_backup(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "state.json"
            path.with_name(path.name + ".bak").write_text('{"stale": true}', encoding="utf-8")

            jsonstore.delete(path)

            self.assertEqual(jsonstore.load(path, {}), {})

    def test_missing_store_without_recovery_files_is_first_run(self):
        with tempfile.TemporaryDirectory() as directory:
            self.assertEqual(jsonstore.load(Path(directory) / "new.json", {"new": True}), {"new": True})


    def test_unchanged_snapshots_do_not_rewrite_the_recovery_backup(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "state.json"
            backup_path = path.with_name(path.name + ".bak")
            jsonstore.dump(path, {"version": 1})
            original_write = jsonstore._atomic_write_text
            with patch.object(jsonstore, "_atomic_write_text", wraps=original_write) as write_text:
                jsonstore.dump(path, {"version": 2})
                jsonstore.dump(path, {"version": 2})
                jsonstore.dump(path, {"version": 2})

            backup_writes = [call for call in write_text.call_args_list
                             if call.args[0] == backup_path]
            self.assertEqual(len(backup_writes), 1)
            self.assertEqual(json.loads(backup_path.read_text(encoding="utf-8")), {"version": 1})
            self.assertEqual(jsonstore.load(path, {}), {"version": 2})


class UnansweredChatHistoryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init()
        cls.chat = importlib.import_module("plugins.deepseek_chat")

    def test_unanswered_multimedia_event_is_kept_once(self):
        context = SimpleNamespace(
            key="private:test-user", text="", state={"sender_name": "Test"},
            is_group=False,
            event=SimpleNamespace(message=[{"type": "file", "data": {}}]),
            envelope=SimpleNamespace(has_quote=False),
        )
        with patch.object(self.chat.chatlog, "append") as append:
            self.chat._record_unanswered_user_event(context)
            self.chat._record_unanswered_user_event(context)

        append.assert_called_once_with(
            "private:test-user", "user", "［文件×1］", name="Test",
            kind="media", meta={}, defer=True,
        )


class BackupRestoreSecurityTests(unittest.TestCase):
    def test_restore_rejects_console_auth_files_before_touching_existing_secret(self):
        with tempfile.TemporaryDirectory() as directory:
            data_dir = Path(directory)
            secret = data_dir / "console_secret.key"
            secret.write_bytes(b"original-secret")
            payload = io.BytesIO()
            with zipfile.ZipFile(payload, "w") as archive:
                archive.writestr("_backup.json", "{}")
                archive.writestr("memory.json", "{}")
                archive.writestr("console_secret.key", "attacker-secret")

            with patch.object(config, "DATA_DIR", data_dir):
                ok, message = backup.restore_zip(payload.getvalue())

            self.assertFalse(ok)
            self.assertIn("认证文件", message)
            self.assertEqual(secret.read_bytes(), b"original-secret")
            self.assertFalse((data_dir / "memory.json").exists())

    def test_restore_rejects_windows_case_and_trailing_dot_aliases(self):
        for archived_name, canonical_name in (
            ("ADMINS.JSON", "admins.json"),
            ("Admins.json", "admins.json"),
            ("CONSOLE_SECRET.KEY.", "console_secret.key"),
            ("console_secret.key ", "console_secret.key"),
        ):
            with self.subTest(archived_name=archived_name), tempfile.TemporaryDirectory() as directory:
                data_dir = Path(directory)
                secret = data_dir / canonical_name
                secret.write_bytes(b"original-secret")
                payload = io.BytesIO()
                with zipfile.ZipFile(payload, "w") as archive:
                    archive.writestr("_backup.json", "{}")
                    archive.writestr("memory.json", "{}")
                    archive.writestr(archived_name, "attacker-secret")

                with patch.object(config, "DATA_DIR", data_dir):
                    ok, message = backup.restore_zip(payload.getvalue())

                self.assertFalse(ok)
                self.assertIn("认证文件", message)
                self.assertEqual(secret.read_bytes(), b"original-secret")
                self.assertFalse((data_dir / "memory.json").exists())


class OneBotBindSecurityTests(unittest.TestCase):
    def test_loopback_listener_does_not_require_token(self):
        for host in ("127.0.0.1", "::1", "localhost", "[::1]"):
            network_security.validate_onebot_bind(host, "")

    def test_non_loopback_listener_requires_token(self):
        for host in ("0.0.0.0", "::", "192.168.1.20", "bot.example"):
            with self.subTest(host=host), self.assertRaisesRegex(ValueError, "ONEBOT_V11_ACCESS_TOKEN"):
                network_security.validate_onebot_bind(host, "")
            network_security.validate_onebot_bind(host, "configured-token")

    def test_access_token_alias_is_mapped_and_conflicts_fail_closed(self):
        self.assertEqual(network_security.resolve_onebot_access_token("legacy", ""), "legacy")
        self.assertEqual(network_security.resolve_onebot_access_token("", "canonical"), "canonical")
        self.assertEqual(network_security.resolve_onebot_access_token("same", "same"), "same")
        with self.assertRaisesRegex(ValueError, "不一致"):
            network_security.resolve_onebot_access_token("first", "second")


class RelationHistoryTests(unittest.TestCase):
    def test_zero_delta_does_not_add_a_fake_relation_event(self):
        record = {
            "affection": 10, "trust": 5, "mood": 0, "arousal": relation.AROUSAL_BASE,
            "history": [{"ts": 1, "a": 1, "t": 0, "m": 0, "note": "real event"}],
        }
        data = {"records": [record]}
        with (
            patch("core.runtime.get_setting", return_value=3),
            patch.object(relation, "_load", return_value=data),
            patch.object(relation, "_find", return_value=record),
            patch.object(relation, "_decay_mood"),
            patch.object(relation, "_save") as save,
        ):
            relation.adjust("private:test", "", "user", note="no change")

        self.assertEqual(len(record["history"]), 1)
        self.assertEqual(record["history"][0]["note"], "real event")
        save.assert_called_once()

    def test_nonzero_relation_delta_is_still_recorded(self):
        record = {
            "affection": 10, "trust": 5, "mood": 0, "arousal": relation.AROUSAL_BASE,
            "history": [],
        }
        data = {"records": [record]}
        with (
            patch("core.runtime.get_setting", return_value=3),
            patch.object(relation, "_load", return_value=data),
            patch.object(relation, "_find", return_value=record),
            patch.object(relation, "_decay_mood"),
            patch.object(relation, "_save"),
        ):
            relation.adjust("private:test", "", "user", affection=1, note="positive")

        self.assertEqual(len(record["history"]), 1)
        self.assertEqual(record["history"][0]["a"], 1)


class EnvFileAtomicWriteTests(unittest.TestCase):
    def test_failed_atomic_replace_preserves_existing_env_contents(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / ".env"
            path.write_text("API_KEY=old-secret\nPORT=18181\n", encoding="utf-8")
            with (
                patch.object(envfile, "FILE", path),
                patch.object(envfile.os, "replace", side_effect=PermissionError("locked")),
            ):
                self.assertEqual(envfile.write({"API_KEY": "new-secret"}), [])

            self.assertEqual(path.read_text(encoding="utf-8"), "API_KEY=old-secret\nPORT=18181\n")
            self.assertFalse(path.with_name(path.name + ".tmp").exists())

    def test_failed_remove_keeps_existing_env_contents(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / ".env"
            path.write_text("API_KEY=keep\nPORT=18181\n", encoding="utf-8")
            with (
                patch.object(envfile, "FILE", path),
                patch.object(envfile.os, "replace", side_effect=PermissionError("locked")),
            ):
                self.assertEqual(envfile.remove(["API_KEY"]), [])

            self.assertEqual(path.read_text(encoding="utf-8"), "API_KEY=keep\nPORT=18181\n")


class DesktopCompactionSchedulingTests(unittest.TestCase):
    def test_desktop_compaction_is_scheduled_after_limit_is_reached(self):
        scheduled = []

        def capture(awaitable, **kwargs):
            awaitable.close()
            scheduled.append(kwargs)

        with (
            patch.object(config, "CHATLOG_ENABLED", True),
            patch.object(chat_compaction.chatlog, "needs_compact", return_value=True),
            patch.object(tasks, "spawn", side_effect=capture),
        ):
            self.assertTrue(chat_compaction.schedule_if_needed("desktop:local-user"))

        self.assertEqual(scheduled, [{
            "kind": "chat.compact", "scope": "desktop:local-user",
            "title": "压缩对话上下文", "swallow": True,
        }])

    def test_compaction_is_not_scheduled_when_disabled_or_below_threshold(self):
        with (
            patch.object(config, "CHATLOG_ENABLED", False),
            patch.object(chat_compaction.chatlog, "needs_compact") as needs_compact,
            patch.object(tasks, "spawn") as spawn,
        ):
            self.assertFalse(chat_compaction.schedule_if_needed("desktop:local-user"))
        needs_compact.assert_not_called()
        spawn.assert_not_called()

        with (
            patch.object(config, "CHATLOG_ENABLED", True),
            patch.object(chat_compaction.chatlog, "needs_compact", return_value=False),
            patch.object(tasks, "spawn") as spawn,
        ):
            self.assertFalse(chat_compaction.schedule_if_needed("desktop:local-user"))
        spawn.assert_not_called()


class AutomaticMemorySettingTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init()
        cls.plugin = importlib.import_module("plugins.memory_cmd")

    async def test_auto_setting_blocks_all_model_memory_markers(self):
        ctx = SimpleNamespace(mem_key="private:test", mem_keys=["private:test"], key="private:test")
        with (
            patch.object(self.plugin.FEATURE, "setting", return_value=False),
            patch.object(self.plugin.memory, "add") as add,
            patch.object(self.plugin.memory, "correct") as correct,
            patch.object(self.plugin.memory, "similar") as similar,
        ):
            await self.plugin.on_remember("自动事实", ctx)
            await self.plugin.on_important("共享事实", ctx)
            await self.plugin.on_correct("旧 => 新", ctx)

        add.assert_not_called()
        correct.assert_not_called()
        similar.assert_not_called()

    async def test_auto_setting_does_not_disable_explicit_manual_remember_command(self):
        class Finished(Exception):
            pass

        async def finish(_message):
            raise Finished

        ctx = SimpleNamespace(
            text="记住 手动事实", mem_key="private:test", mem_keys=["private:test"],
            finish=finish,
        )
        saved = {"text": "手动事实"}
        with (
            patch.object(config, "MEMORY_ENABLED", True),
            patch.object(self.plugin.FEATURE, "setting", return_value=False),
            patch.object(self.plugin.memory, "add", return_value=saved) as add,
        ):
            with self.assertRaises(Finished):
                await self.plugin.handle(ctx)

        add.assert_called_once_with("private:test", "手动事实", source="manual")


class ProactiveScheduleTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init()
        cls.proactive = importlib.import_module("plugins.proactive")

    async def test_disallowed_target_retries_soon_without_consuming_full_interval(self):
        proactive = self.proactive
        now = 10_000.0
        state = {"users": ["123"], "groups": [], "schedules": {},
                 "next": {"user:123": now - 1}}
        with (
            patch.object(proactive, "is_enabled", return_value=True),
            patch.object(proactive.usage, "over_budget", return_value=False),
            patch.object(proactive.time, "time", return_value=now),
            patch.object(proactive, "_data", state),
            patch.object(proactive, "_allowed", return_value=False),
            patch.object(proactive, "_delay") as delay,
            patch.object(proactive, "bubble_now", new=AsyncMock()) as bubble,
            patch.object(proactive, "_save") as save,
        ):
            await proactive.tick()

        self.assertEqual(state["next"]["user:123"],
                         now + proactive.DISALLOWED_RECHECK_SECONDS)
        delay.assert_not_called()
        bubble.assert_not_awaited()
        save.assert_called_once()

    async def test_allowed_target_keeps_the_normal_randomized_interval(self):
        proactive = self.proactive
        now = 20_000.0
        state = {"users": ["123"], "groups": [], "schedules": {},
                 "next": {"user:123": now - 1}}
        with (
            patch.object(proactive, "is_enabled", return_value=True),
            patch.object(proactive.usage, "over_budget", return_value=False),
            patch.object(proactive.time, "time", return_value=now),
            patch.object(proactive, "_data", state),
            patch.object(proactive, "_allowed", return_value=True),
            patch.object(proactive, "_delay", return_value=3600),
            patch.object(proactive, "bubble_now", new=AsyncMock()) as bubble,
            patch.object(proactive, "_save"),
        ):
            await proactive.tick()

        self.assertEqual(state["next"]["user:123"], now + 3600)
        bubble.assert_awaited_once_with("user", "123")

    async def test_unblocked_targets_receive_a_persisted_grace_before_bubbling(self):
        proactive = self.proactive
        now = 30_000.0
        state = {"users": ["123"], "groups": [], "schedules": {},
                 "next": {"user:123": now - 1}, "blocked": ["user:123"]}
        with (
            patch.object(proactive, "is_enabled", return_value=True),
            patch.object(proactive.usage, "over_budget", return_value=False),
            patch.object(proactive.time, "time", return_value=now),
            patch.object(proactive.random, "uniform", return_value=600),
            patch.object(proactive, "_data", state),
            patch.object(proactive, "_allowed", return_value=True),
            patch.object(proactive, "_delay") as delay,
            patch.object(proactive, "bubble_now", new=AsyncMock()) as bubble,
            patch.object(proactive, "_save"),
        ):
            await proactive.tick()

        self.assertEqual(state["next"]["user:123"], now + 600)
        self.assertEqual(state["blocked"], [])
        delay.assert_not_called()
        bubble.assert_not_awaited()

        state["next"]["user:123"] = now - 1
        with (
            patch.object(proactive, "is_enabled", return_value=True),
            patch.object(proactive.usage, "over_budget", return_value=False),
            patch.object(proactive.time, "time", return_value=now + 601),
            patch.object(proactive, "_data", state),
            patch.object(proactive, "_allowed", return_value=True),
            patch.object(proactive, "_delay", return_value=3600),
            patch.object(proactive, "bubble_now", new=AsyncMock()) as bubble,
            patch.object(proactive, "_save"),
        ):
            await proactive.tick()
        bubble.assert_awaited_once_with("user", "123")
