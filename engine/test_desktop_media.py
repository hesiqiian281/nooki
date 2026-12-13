import base64
import unittest
from unittest.mock import patch

from core import desktop_media


class DesktopMediaLimitTests(unittest.IsolatedAsyncioTestCase):
    async def test_five_megabyte_image_is_accepted_below_new_per_image_limit(self):
        raw = b"x" * (5 * 1024 * 1024)
        data_url = "data:image/jpeg;base64," + base64.b64encode(raw).decode("ascii")
        with patch("core.desktop_media._normalize", return_value="data:image/jpeg;base64,small"):
            prepared = await desktop_media.prepare_uploads([{"data_url": data_url}])
        self.assertEqual(prepared[0]["raw_size"], len(raw))
        self.assertEqual(desktop_media.MAX_IMAGE_BYTES, 20 * 1024 * 1024)
        self.assertEqual(desktop_media.MAX_TOTAL_BYTES, 40 * 1024 * 1024)

    async def test_image_total_is_enforced_independently_of_per_image_limit(self):
        raw = b"x" * 3
        data_url = "data:image/jpeg;base64," + base64.b64encode(raw).decode("ascii")
        items = [{"data_url": data_url}] * 3
        with (
            patch("core.desktop_media.MAX_IMAGE_BYTES", 5),
            patch("core.desktop_media.MAX_TOTAL_BYTES", 8),
            patch("core.desktop_media._normalize", return_value="data:image/jpeg;base64,small"),
        ):
            with self.assertRaisesRegex(desktop_media.MediaUploadError, "40 MB"):
                await desktop_media.prepare_uploads(items)

    async def test_chat_json_limit_fits_forty_megabytes_of_base64_images(self):
        encoded_budget = ((desktop_media.MAX_TOTAL_BYTES + 2) // 3) * 4
        self.assertGreaterEqual(desktop_media.MAX_BODY_BYTES, encoded_budget + 1024 * 1024)


if __name__ == "__main__":
    unittest.main()
