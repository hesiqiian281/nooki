"""Optional, bounded video-to-keyframes conversion for chat vision.

Requires ffmpeg on PATH (or VIDEO_FFMPEG). Disabled by default at the feature
setting; unavailable/unsupported videos fall back to the existing honest notice.
"""
from __future__ import annotations

import asyncio
import base64
import os
import shutil
from pathlib import Path

from nonebot.log import logger

from . import images

MAX_VIDEO_BYTES = 20 * 1024 * 1024
MAX_FRAMES = 3
TIMEOUT_SECONDS = 20


def _ffmpeg() -> str | None:
    configured = str(os.getenv("VIDEO_FFMPEG") or "").strip().strip('"')
    if configured and Path(configured).is_file():
        return configured
    return shutil.which("ffmpeg")


def _local_path(value: str) -> bool:
    if not ("\\" in value or "/" in value or
            (len(value) > 2 and value[1:3] == ":\\")):
        return False
    try:
        return Path(value).is_file()
    except OSError:
        return False


def _jpeg_frames(stream: bytes) -> list[bytes]:
    frames = []
    start = 0
    while len(frames) < MAX_FRAMES:
        begin = stream.find(b"\xff\xd8", start)
        if begin < 0:
            break
        end = stream.find(b"\xff\xd9", begin + 2)
        if end < 0:
            break
        frames.append(stream[begin:end + 2])
        start = end + 2
    return frames


async def _bytes(seg, bot, event) -> bytes:
    data = dict(images._field(seg, "data", {}) or {})
    for key in ("url", "file", "path"):
        value = str(data.get(key) or "").strip()
        if not value:
            continue
        try:
            if value.startswith(("http://", "https://", "file://", "base64://")):
                raw = await images.fetch_bytes(value)
            elif _local_path(value):
                raw = await asyncio.to_thread(Path(value).read_bytes)
            else:
                continue
            if len(raw) <= MAX_VIDEO_BYTES:
                return raw
            raise ValueError("视频超过 20 MB 抽帧上限")
        except ValueError:
            raise
        except Exception as exc:  # try NapCat get_file below
            logger.debug("读取视频字段 {} 失败: {}", key, exc)
    file_id = str(data.get("file_id") or data.get("file") or "").strip()
    if file_id and bot is not None:
        info = dict(await bot.call_api("get_file", file=file_id) or {})
        for key in ("file", "path", "url"):
            value = str(info.get(key) or "").strip()
            if not value:
                continue
            if value.startswith(("http://", "https://", "file://", "base64://")):
                raw = await images.fetch_bytes(value)
            elif _local_path(value):
                raw = await asyncio.to_thread(Path(value).read_bytes)
            else:
                continue
            if len(raw) > MAX_VIDEO_BYTES:
                raise ValueError("视频超过 20 MB 抽帧上限")
            return raw
        encoded = str(info.get("base64") or "")
        if encoded:
            raw = base64.b64decode(encoded, validate=True)
            if len(raw) <= MAX_VIDEO_BYTES:
                return raw
    raise RuntimeError("NapCat 没有提供可读取的视频文件")


async def segment_to_data_urls(seg, bot=None, event=None) -> tuple[list[str], str]:
    """Extract at most three evenly spaced keyframes; returns (urls, reason)."""
    binary = _ffmpeg()
    if not binary:
        return [], "ffmpeg_missing"
    process = None
    try:
        raw = await _bytes(seg, bot, event)
        process = await asyncio.create_subprocess_exec(
            binary, "-hide_banner", "-loglevel", "error", "-i", "pipe:0",
            "-vf", "fps=1/5,scale='min(960,iw)':-2", "-frames:v", str(MAX_FRAMES),
            "-an", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1",
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        stdout, stderr = await asyncio.wait_for(process.communicate(raw), TIMEOUT_SECONDS)
        if process.returncode:
            return [], "decode_failed:" + stderr.decode("utf-8", "replace")[:100]
        frames = _jpeg_frames(stdout)
        if not frames:
            return [], "no_frames"
        urls = [await asyncio.to_thread(images._to_data_url, frame) for frame in frames]
        return urls, ""
    except asyncio.TimeoutError:
        if process and process.returncode is None:
            process.kill()
            await process.wait()
        return [], "timeout"
    except Exception as exc:  # noqa: BLE001
        logger.warning("视频抽帧失败: {}", exc)
        return [], str(exc)[:120]


async def desktop_file_to_data_urls(path: Path) -> tuple[list[str], str]:
    """Extract frames from a stored desktop video without buffering the whole file."""
    binary = _ffmpeg()
    if not binary:
        return [], "ffmpeg_missing"
    source = Path(path)
    try:
        if not source.is_file() or source.stat().st_size > 1024 * 1024 * 1024:
            return [], "视频文件不存在或超过 1 GB 抽帧上限"
    except OSError:
        return [], "视频文件无法读取"
    process = None
    try:
        process = await asyncio.create_subprocess_exec(
            binary, "-nostdin", "-hide_banner", "-loglevel", "error",
            "-protocol_whitelist", "file,pipe", "-i", str(source),
            "-vf", "fps=1/5,scale='min(960,iw)':-2", "-frames:v", str(MAX_FRAMES),
            "-an", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1",
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        )
        stdout, stderr = await asyncio.wait_for(process.communicate(), TIMEOUT_SECONDS)
        if process.returncode:
            return [], "decode_failed:" + stderr.decode("utf-8", "replace")[:100]
        frames = _jpeg_frames(stdout)
        if not frames:
            return [], "no_frames"
        return [await asyncio.to_thread(images._to_data_url, frame) for frame in frames], ""
    except asyncio.TimeoutError:
        if process and process.returncode is None:
            process.kill()
            await process.wait()
        return [], "timeout"
    except Exception as exc:  # noqa: BLE001
        logger.warning("桌面视频抽帧失败: {}", exc)
        return [], "decode_failed"


async def close():
    """Compatibility hook; this module owns no persistent subprocesses."""
    return None
