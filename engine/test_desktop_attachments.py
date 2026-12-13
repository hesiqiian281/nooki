import tempfile
import unittest
from pathlib import Path
from urllib.parse import quote
from unittest.mock import AsyncMock, patch

from core import config, desktop_attachments, document_extract, video


class DesktopAttachmentTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.data_dir_patch = patch.object(config, "DATA_DIR", Path(self.temp.name))
        self.data_dir_patch.start()

    async def asyncTearDown(self):
        self.data_dir_patch.stop()
        self.temp.cleanup()

    async def test_text_file_upload_is_private_resolvable_and_extractable(self):
        result = await desktop_attachments.store_upload(
            "今天把桌面端附件链路跑完。\n".encode(),
            quote("..\\项目笔记.md", safe=""),
            "text/markdown",
        )
        self.assertEqual(result["name"], "项目笔记.md")
        self.assertEqual(result["kind"], "document")
        self.assertTrue(desktop_attachments.valid_attachment_id(result["attachment_id"]))
        self.assertNotIn("path", result)

        resolved = await desktop_attachments.resolve_for_chat([result["attachment_id"]])
        self.assertEqual(resolved[0]["path"].parent, Path(self.temp.name) / "desktop_attachments")
        extracted = document_extract.extract(resolved[0]["path"], filename=resolved[0]["name"])
        self.assertEqual(extracted["status"], "ok")
        self.assertIn("桌面端附件链路", extracted["text"])
        history = desktop_attachments.history_metadata(result["attachment_id"])
        self.assertEqual(history["name"], "项目笔记.md")
        self.assertNotIn("path", history)

        await desktop_attachments.delete_many([result["attachment_id"]])
        with self.assertRaises(FileNotFoundError):
            await desktop_attachments.get_metadata(result["attachment_id"])

    async def test_extension_spoof_and_unsupported_file_are_rejected(self):
        with self.assertRaisesRegex(desktop_attachments.AttachmentUploadError, "内容不匹配"):
            await desktop_attachments.store_upload(b"not a pdf", "report.pdf", "application/pdf")
        with self.assertRaisesRegex(desktop_attachments.AttachmentUploadError, "暂不支持") as caught:
            await desktop_attachments.store_upload(b"MZ", "program.exe", "application/octet-stream")
        self.assertEqual(caught.exception.status_code, 415)

    async def test_video_upload_requires_a_real_container_signature(self):
        with self.assertRaisesRegex(desktop_attachments.AttachmentUploadError, "内容不匹配"):
            await desktop_attachments.store_upload(b"not video", "clip.mp4", "video/mp4")
        result = await desktop_attachments.store_upload(
            b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00", "clip.mp4", "video/mp4",
        )
        self.assertEqual(result["kind"], "video")

    async def test_streamed_video_over_20_mb_is_stored_without_raw_body_buffer(self):
        first = b"\x00\x00\x00\x18ftypisom" + b"x" * (1024 * 1024 - 12)
        async def chunks():
            yield first
            for _ in range(20):
                yield b"x" * (1024 * 1024)
        result = await desktop_attachments.store_stream_video(chunks(), "clip.mp4", declared_size=21 * 1024 * 1024)
        self.assertEqual(result["size"], 21 * 1024 * 1024)
        resolved = await desktop_attachments.resolve_for_chat([result["attachment_id"]])
        self.assertEqual(resolved[0]["path"].stat().st_size, result["size"])

    async def test_streamed_video_rejects_incomplete_upload_and_removes_staging(self):
        async def chunks():
            yield b"\x00\x00\x00\x18ftypisom"
        with self.assertRaisesRegex(desktop_attachments.AttachmentUploadError, "不完整"):
            await desktop_attachments.store_stream_video(chunks(), "clip.mp4", declared_size=100)
        self.assertEqual(list((Path(self.temp.name) / "desktop_attachments").iterdir()), [])

    async def test_desktop_video_frames_use_file_path_not_full_file_bytes(self):
        source = Path(self.temp.name) / "clip.mp4"
        source.write_bytes(b"\x00\x00\x00\x18ftypisom")
        process = type("Process", (), {"returncode": 0, "communicate": AsyncMock(
            return_value=(b"\xff\xd8frame\xff\xd9", b"")
        )})()
        with (
            patch.object(video, "_ffmpeg", return_value="ffmpeg"),
            patch.object(video.asyncio, "create_subprocess_exec", new=AsyncMock(return_value=process)) as launch,
            patch.object(video.images, "_to_data_url", return_value="data:image/jpeg;base64,ZmFrZQ=="),
            patch.object(video, "_bytes", side_effect=AssertionError("must not read the whole video")),
        ):
            frames, reason = await video.desktop_file_to_data_urls(source)
        self.assertEqual(reason, "")
        self.assertEqual(frames, ["data:image/jpeg;base64,ZmFrZQ=="])
        self.assertIn(str(source), launch.await_args.args)

    async def test_message_limits_allow_one_video_and_include_images_in_total(self):
        video = {"kind": "video", "size": 20 * 1024 * 1024}
        document = {"kind": "document", "size": 20 * 1024 * 1024}
        desktop_attachments.validate_message_limits([video], [20 * 1024 * 1024])

        with self.assertRaisesRegex(desktop_attachments.AttachmentUploadError, "最多添加 1 个视频"):
            desktop_attachments.validate_message_limits([video, {**video, "size": 1}], [])
        with self.assertRaisesRegex(desktop_attachments.AttachmentUploadError, "其他附件合计最多 40 MB"):
            desktop_attachments.validate_message_limits([video, document], [21 * 1024 * 1024])

    async def test_attachment_ids_are_validated_and_aggregate_limit_is_enforced(self):
        with self.assertRaises(FileNotFoundError):
            await desktop_attachments.resolve_for_chat(["../../outside"])
        with self.assertRaises(desktop_attachments.AttachmentUploadError):
            await desktop_attachments.resolve_for_chat(["same", "same", "same", "same", "same"])


if __name__ == "__main__":
    unittest.main()
