import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from core import local_files


class UntrustedLocalAttachmentTests(unittest.TestCase):
    def test_only_media_subdirectories_of_napcat_are_allowed(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            napcat = root / "NapCat"
            cache_file = napcat / "cache" / "image" / "photo.jpg"
            cache_file.parent.mkdir(parents=True)
            cache_file.write_bytes(b"image")
            secret = napcat / "config" / "webui.json"
            secret.parent.mkdir()
            secret.write_text('{"token":"private"}', encoding="utf-8")
            outside = root / "Windows" / "win.ini"
            outside.parent.mkdir()
            outside.write_bytes(b"secret")

            with patch("core.napcat.config_directory", return_value=napcat):
                self.assertEqual(local_files.read_allowed_file(cache_file, max_bytes=100), b"image")
                with self.assertRaisesRegex(ValueError, "允许目录之外"):
                    local_files.read_allowed_file(secret, max_bytes=100)
                with self.assertRaisesRegex(ValueError, "允许目录之外"):
                    local_files.read_allowed_file(outside, max_bytes=100)

    def test_file_uri_decodes_utf8_and_windows_drive_prefix(self):
        uri = "file:///C:/NapCat/cache/%E5%9B%BE%E7%89%87%20one.jpg"
        parsed = local_files.path_from_file_uri(uri)
        self.assertEqual(parsed.drive.upper(), "C:")
        self.assertEqual(parsed.name, "图片 one.jpg")

    def test_symlink_cannot_escape_an_allowed_media_directory(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            napcat = root / "NapCat"
            cache = napcat / "cache"
            cache.mkdir(parents=True)
            secret = root / "secret.txt"
            secret.write_bytes(b"secret")
            link = cache / "image.jpg"
            try:
                link.symlink_to(secret)
            except (OSError, NotImplementedError):
                self.skipTest("symlinks are unavailable in this environment")
            with patch("core.napcat.config_directory", return_value=napcat):
                with self.assertRaisesRegex(ValueError, "允许目录之外"):
                    local_files.read_allowed_file(link, max_bytes=100)

    def test_file_size_is_checked_before_read(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            napcat = root / "NapCat"
            cache = napcat / "cache"
            cache.mkdir(parents=True)
            path = cache / "large.bin"
            path.write_bytes(b"12345")
            with patch("core.napcat.config_directory", return_value=napcat):
                with self.assertRaisesRegex(ValueError, "大小上限"):
                    local_files.read_allowed_file(path, max_bytes=4)
