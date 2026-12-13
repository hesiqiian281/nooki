import base64
import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from PIL import Image

from core import config, desktop_media, screen_observation
from core.chat_service import ChatResponse


def _png_data_url():
    image = Image.new("RGB", (24, 16), (30, 80, 120))
    output = io.BytesIO()
    image.save(output, format="PNG")
    return "data:image/png;base64," + base64.b64encode(output.getvalue()).decode("ascii")


class ScreenObservationTests(unittest.IsolatedAsyncioTestCase):
    async def test_single_screenshot_is_sent_without_history_or_disk_persistence(self):
        service = type("Service", (), {"generate": AsyncMock(return_value=ChatResponse(
            content="看起来是设置页面。", channel="desktop-screen", conversation_id="desktop:local-user",
        ))})()
        with tempfile.TemporaryDirectory() as directory:
            with (
                patch.object(config, "DATA_DIR", Path(directory)),
                patch.object(desktop_media, "save_prepared", new=AsyncMock()) as save,
            ):
                result = await screen_observation.analyze_screenshot(
                    _png_data_url(), "帮我看看", service, "仅分析画面", "desktop:local-user",
                )
                save.assert_not_awaited()
                self.assertFalse((Path(directory) / "desktop_media").exists())
        self.assertEqual(result, "看起来是设置页面。")
        request = service.generate.await_args.args[0]
        self.assertEqual(request.channel, "desktop-screen")
        self.assertEqual(request.history, ())
        self.assertEqual(request.mode, "work")
        self.assertEqual(request.text, "帮我看看")
        self.assertEqual(len(request.image_urls), 1)

    async def test_blank_question_uses_safe_default(self):
        service = type("Service", (), {"generate": AsyncMock(return_value=ChatResponse(
            content="内容", channel="desktop-screen", conversation_id="desktop:local-user",
        ))})()
        await screen_observation.analyze_screenshot(_png_data_url(), "  ", service, "system", "scope")
        self.assertEqual(service.generate.await_args.args[0].text, screen_observation.DEFAULT_QUESTION)

    async def test_long_question_is_rejected_before_image_processing_or_model_call(self):
        service = type("Service", (), {"generate": AsyncMock()})()
        with self.assertRaisesRegex(screen_observation.ScreenObservationError, "1000"):
            await screen_observation.analyze_screenshot(
                "not-an-image", "x" * 1001, service, "system", "scope",
            )
        service.generate.assert_not_awaited()

    async def test_invalid_image_is_rejected_before_model_call(self):
        service = type("Service", (), {"generate": AsyncMock()})()
        with self.assertRaises(desktop_media.MediaUploadError):
            await screen_observation.analyze_screenshot(
                "data:image/jpeg;base64,ZmFrZQ==", "分析", service, "system", "scope",
            )
        service.generate.assert_not_awaited()
