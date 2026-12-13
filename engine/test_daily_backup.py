"""Owned data only: backup/restore refusal, round trip and disk failures."""
import io
import json
import os
import tempfile
import unittest
import zipfile
from contextlib import ExitStack
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from core import backup, cache_registry, config, media_usage


def archive(entries):
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_STORED) as zipped:
        zipped.writestr("_backup.json", "{}")
        for name, data in entries:
            zipped.writestr(name, data)
    return out.getvalue()


class BackupTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.root = Path(self.stack.enter_context(tempfile.TemporaryDirectory(prefix="whale-daily-backup-")))
        self.stack.enter_context(patch.object(config, "DATA_DIR", self.root))
        # Never enumerate or reload caches owned by other test/app modules.
        self.prepare = self.stack.enter_context(patch.object(cache_registry, "prepare_restore"))
        self.reload = self.stack.enter_context(patch.object(cache_registry, "reload_loaded", return_value=[]))
        self.stack.enter_context(patch.object(media_usage, "prepare_restore"))
        self.write("memory.json", '{"owned":"before"}')

    def write(self, name, value):
        file = self.root / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(value, encoding="utf-8")

    def current(self):
        return (self.root / "memory.json").read_bytes()

    def test_round_trip_retains_unicode_favorites_and_original_pre_restore_copy(self):
        self.write("personas.json", '{"name":"鲸鱼娘"}')
        self.write("favorites/owned.txt", "自有收藏")
        raw, _ = backup.make_zip()
        self.write("memory.json", '{"owned":"changed"}')
        ok, _ = backup.restore_zip(raw)
        self.assertTrue(ok)
        self.assertEqual(json.loads(self.current()), {"owned": "before"})
        self.assertEqual((self.root / "memory.json.bak").read_bytes(), self.current())
        old = list((self.root / "export").glob("*.zip"))
        self.assertEqual(len(old), 1)
        with zipfile.ZipFile(old[0]) as zipped:
            self.assertEqual(json.loads(zipped.read("memory.json")), {"owned": "changed"})

    def test_invalid_later_json_is_rejected_before_any_file_replacement(self):
        raw = archive([("memory.json", '{"owned":"new"}'), ("personas.json", "not valid json")])
        ok, _ = backup.restore_zip(raw)
        self.assertFalse(ok)
        self.assertEqual(json.loads(self.current()), {"owned": "before"})
        self.prepare.assert_not_called()

    def test_pre_restore_backup_failure_aborts_before_overwriting_data(self):
        raw = archive([("memory.json", '{"owned":"new"}')])
        with patch.object(backup, "make_zip", side_effect=OSError("owned disk failure")):
            ok, message = backup.restore_zip(raw)
        self.assertFalse(ok)
        self.assertIn("备份", message)
        self.assertEqual(json.loads(self.current()), {"owned": "before"})
        self.prepare.assert_not_called()

    def test_same_second_restore_does_not_overwrite_prior_recovery_archive(self):
        raw = archive([("memory.json", '{"owned":"restored"}')])
        with patch.object(backup.time, "strftime", return_value="owned-second"):
            self.assertTrue(backup.restore_zip(raw)[0])
            self.write("memory.json", '{"owned":"second"}')
            self.assertTrue(backup.restore_zip(raw)[0])
        old = list((self.root / "export").glob("*.zip"))
        self.assertEqual(len(old), 2)

    def test_windows_alias_duplicates_and_non_state_payloads_are_rejected(self):
        for entries in ([('memory.json', '{}'), ('MEMORY.JSON', '{}')], [('memory.json.', '{}')],
                        [('unexpected.exe', 'owned')], [('settings.env', 'owned')],
                        [('../outside.json', '{}')], [('favorites/../outside.txt', 'owned')]):
            with self.subTest(entries=entries):
                self.write("memory.json", '{"owned":"before"}')
                self.assertFalse(backup.restore_zip(archive(entries))[0])
                self.assertEqual(json.loads(self.current()), {"owned": "before"})

    def test_corrupted_crc_is_rejected_before_replacing_an_earlier_file(self):
        raw = archive([('memory.json', '{"owned":"new"}'), ('notes.txt', 'owned-crc-unique')])
        bad = raw.replace(b'owned-crc-unique', b'owned-crc-BROKEN', 1)
        self.assertFalse(backup.restore_zip(bad)[0])
        self.assertEqual(json.loads(self.current()), {"owned": "before"})
        self.prepare.assert_not_called()

    def test_export_keeps_normal_settings_but_removes_synthetic_credential_fields(self):
        self.write("runtime.json", json.dumps({"theme": "deepsea", "api_key": "owned-fixture", "token": "owned-fixture"}))
        self.write("admins.json", '{"owned":"auth"}')
        self.write("console_secret.key", "owned-fixture")
        raw, _ = backup.make_zip()
        with zipfile.ZipFile(io.BytesIO(raw)) as zipped:
            self.assertNotIn("admins.json", zipped.namelist())
            self.assertNotIn("console_secret.key", zipped.namelist())
            self.assertEqual(json.loads(zipped.read("runtime.json")), {"theme": "deepsea"})

    def test_partial_disk_failure_is_reported_and_pre_restore_copy_survives(self):
        raw = archive([('memory.json', '{"owned":"new"}'), ('personas.json', '{}')])
        original = os.replace
        def replace(source, target):
            if Path(target).name == 'personas.json':
                raise OSError('owned replace failure')
            return original(source, target)
        with patch.object(backup.os, 'replace', side_effect=replace):
            ok, message = backup.restore_zip(raw)
        self.assertFalse(ok)
        self.assertIn('已恢复 1', message)
        self.assertTrue(list((self.root / 'export').glob('*.zip')))
        self.reload.assert_called()
        self.assertEqual(list(self.root.rglob('.whale-restore-*')), [])

    def test_symlink_entries_and_windows_devices_are_rejected_before_writes(self):
        out = io.BytesIO()
        with zipfile.ZipFile(out, 'w') as zipped:
            zipped.writestr('_backup.json', '{}')
            linked = zipfile.ZipInfo('memory.json')
            linked.create_system = 3
            linked.external_attr = 0o120777 << 16
            zipped.writestr(linked, 'owned-target')
        self.assertFalse(backup.restore_zip(out.getvalue())[0])
        for name in ('CON.txt', 'favorites/LPT1.txt', 'C:/owned.json'):
            self.assertFalse(backup.restore_zip(archive([(name, '{}')]))[0])
        self.assertEqual(json.loads(self.current()), {'owned': 'before'})
        self.prepare.assert_not_called()

    def test_backup_write_fsync_failure_does_not_touch_current_data(self):
        with patch.object(backup.os, 'fsync', side_effect=OSError('owned flush failure')):
            ok, message = backup.restore_zip(archive([('memory.json', '{}')]))
        self.assertFalse(ok)
        self.assertIn('未覆盖', message)
        self.assertEqual(json.loads(self.current()), {'owned': 'before'})
        self.prepare.assert_not_called()

    def test_prepare_failure_aborts_with_recovery_archive_and_unchanged_data(self):
        self.prepare.side_effect = OSError('owned pause failure')
        self.assertFalse(backup.restore_zip(archive([('memory.json', '{}')]))[0])
        self.assertEqual(json.loads(self.current()), {'owned': 'before'})
        self.assertTrue(list((self.root / 'export').glob('*.zip')))

    def test_reload_failure_after_writes_is_not_reported_as_success(self):
        self.reload.side_effect = OSError('owned reload failure')
        ok, message = backup.restore_zip(archive([('memory.json', '{}')]))
        self.assertFalse(ok)
        self.assertIn('文件已写入', message)
        self.assertEqual(json.loads(self.current()), {})
        self.assertTrue(list((self.root / 'export').glob('*.zip')))

    def test_invalid_runtime_skipped_from_both_manifest_and_description(self):
        self.write('runtime.json', 'owned-invalid-json')
        raw, description = backup.make_zip()
        with zipfile.ZipFile(io.BytesIO(raw)) as zipped:
            self.assertNotIn('runtime.json', zipped.namelist())
            self.assertNotIn('runtime.json', json.loads(zipped.read('_backup.json'))['files'])
        self.assertNotIn('runtime.json', description)

    def test_creation_refuses_archives_beyond_restore_limits(self):
        for name, value in (('MAX_ENTRIES', 1), ('MAX_ENTRY_BYTES', 1), ('MAX_EXPANDED_BYTES', 1), ('MAX_ARCHIVE_BYTES', 1)):
            with self.subTest(limit=name), patch.object(backup, name, value), self.assertRaises(ValueError):
                backup.make_zip()

    def test_preflight_limits_reject_without_cache_changes(self):
        raw = archive([('memory.json', '{}')])
        for name in ('MAX_ENTRIES', 'MAX_ENTRY_BYTES', 'MAX_EXPANDED_BYTES', 'MAX_ARCHIVE_BYTES'):
            with self.subTest(limit=name), patch.object(backup, name, 1):
                self.assertFalse(backup.restore_zip(raw)[0])
        self.prepare.assert_not_called()
        self.assertEqual(json.loads(self.current()), {'owned': 'before'})


class RegistryTests(unittest.TestCase):
    def test_prepare_registry_does_not_call_its_own_entry(self):
        original = cache_registry.prepare_restore
        own = Mock(side_effect=AssertionError('registry_self_call'))
        hook = Mock()
        with patch.object(cache_registry, 'prepare_restore', own), patch.object(cache_registry.sys, 'modules', {
            'core.cache_registry': cache_registry, 'core.owned': SimpleNamespace(prepare_restore=hook)
        }):
            original()
        own.assert_not_called()
        hook.assert_called_once()

    def test_strict_prepare_and_reload_expose_hook_failure(self):
        hook = Mock(side_effect=OSError('owned hook failure'))
        fake = SimpleNamespace(prepare_restore=hook, reload=hook)
        with patch.object(cache_registry.sys, 'modules', {'core.owned': fake}):
            with self.assertRaisesRegex(RuntimeError, '停止缓存'):
                cache_registry.prepare_restore(strict=True)
            with self.assertRaisesRegex(RuntimeError, '缓存刷新'):
                cache_registry.reload_loaded(strict=True)


if __name__ == '__main__':
    unittest.main()
