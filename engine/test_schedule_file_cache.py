import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from core import schedule


class ScheduleFileCacheTests(unittest.TestCase):
    def test_reuses_parsed_file_until_file_version_changes(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "proactive.json"
            path.write_text(json.dumps({"schedules": {"123": {"windows": [1]}}}),
                            encoding="utf-8")
            reader = schedule._read_schedule_json
            with patch.object(schedule, "_read_schedule_json", wraps=reader) as read_json:
                self.assertEqual(schedule.schedule_for_user("123", path)["windows"], [1])
                self.assertEqual(schedule.for_scope("group:123", path)["windows"], [1])
                self.assertEqual(read_json.call_count, 1)

                path.write_text(json.dumps({"schedules": {"123": {"windows": [1, 2, 3]}}}),
                                encoding="utf-8")
                self.assertEqual(schedule.schedule_for_user("123", path)["windows"], [1, 2, 3])
                self.assertEqual(read_json.call_count, 2)

    def test_missing_or_invalid_schedule_file_fails_to_empty_schedule(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "proactive.json"
            self.assertEqual(schedule.schedule_for_user("123", path), {})
            path.write_text("{broken", encoding="utf-8")
            self.assertEqual(schedule.schedule_for_user("123", path), {})

    def test_transient_read_failure_is_not_cached_and_next_call_retries(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "proactive.json"
            path.write_text(json.dumps({"schedules": {"123": {"windows": [1]}}}),
                            encoding="utf-8")
            cache_key = str(path.resolve())
            schedule._STORE_CACHE.pop(cache_key, None)
            reader = schedule._read_schedule_json
            with patch.object(schedule, "_read_schedule_json",
                              side_effect=[OSError("temporary sharing violation"), reader(path)]) as read_json:
                self.assertEqual(schedule.schedule_for_user("123", path), {})
                self.assertNotIn(cache_key, schedule._STORE_CACHE)
                self.assertEqual(schedule.schedule_for_user("123", path)["windows"], [1])
                self.assertEqual(read_json.call_count, 2)

    def test_reload_clears_loaded_schedule_snapshots(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "proactive.json"
            path.write_text(json.dumps({"schedules": {"123": {"windows": [1]}}}),
                            encoding="utf-8")
            schedule.schedule_for_user("123", path)
            self.assertIn(str(path.resolve()), schedule._STORE_CACHE)
            schedule.reload()
            self.assertEqual(schedule._STORE_CACHE, {})


if __name__ == "__main__":
    unittest.main()
