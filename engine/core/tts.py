"""语音合成：edge-tts（微软在线音色）-> mp3 文件，带磁盘缓存。

NapCat 自带 ffmpeg，会自己把 mp3 转成 QQ 语音格式，这里只要给文件路径。
"""
import asyncio
import base64
import hashlib
import os
import re
import time
from pathlib import Path
from urllib.parse import urlparse

import edge_tts
import httpx
from nonebot.log import logger

from . import config

_URL_RE = re.compile(r"https?://\S+")
_MARK_RE = re.compile(r"[\[【]\s*(表情|语音|记住)\s*[:：][^\]】]*[\]】]")
_EMOJI_RE = re.compile(
    "[" 
    "\U0001F300-\U0001FAFF"
    "\U00002600-\U000027BF"
    "\U0001F1E6-\U0001F1FF"
    "\u2600-\u27bf"
    "]+",
    flags=re.UNICODE,
)


def clean_text(text: str) -> str:
    """去掉表情标记、链接、emoji 和多余空白，语音里读这些很怪。"""
    t = _MARK_RE.sub("", text or "")
    t = _URL_RE.sub("链接", t)
    t = _EMOJI_RE.sub("", t)
    t = re.sub(r"[*#>`~|]+", "", t)
    t = re.sub(r"\s+", " ", t).strip()
    return t[: config.TTS_MAX_CHARS]


_LOCKS: dict = {}          # 同一段文本的合成锁，防止两个请求抢同一个临时文件


def _lock_for(key: str) -> asyncio.Lock:
    if len(_LOCKS) > 256:                 # 简单清理，别无限涨
        for k in [k for k, lk in _LOCKS.items() if not lk.locked()][:128]:
            _LOCKS.pop(k, None)
    return _LOCKS.setdefault(key, asyncio.Lock())


async def _synth_edge(text: str, voice: str | None = None,
                      rate: str | None = None, volume: str | None = None) -> Path:
    """合成语音，返回 mp3 路径；文本为空则抛 ValueError。

    rate / volume 可以显式传 —— 控制台试听时用**还没保存的新值**试，不用先存再听。

    ⚠️ 同一个 key 要**加锁**：控制台连点试听时会有两个请求同时进来，
    以前两个协程往同一个 `.part` 文件里写，Windows 直接
    `[WinError 32] 另一个程序正在使用此文件`（踩过，接口 500）。
    加锁 + 每次用**唯一的临时文件名**，两边都堵上。
    """
    clean = clean_text(text)
    if not clean:
        raise ValueError("没有可朗读的文本")
    voice = voice or config.TTS_VOICE
    rate = rate or config.TTS_RATE
    volume = volume or config.TTS_VOLUME
    key = hashlib.sha256(("|".join([clean, voice, rate, volume])).encode()).hexdigest()[:24]
    out = config.TTS_DIR / (key + ".mp3")

    def _ready() -> bool:
        try:
            return out.is_file() and out.stat().st_size > 1024
        except OSError:
            return False

    if _ready():
        return out

    config.TTS_DIR.mkdir(parents=True, exist_ok=True)
    async with _lock_for(key):
        if _ready():                      # 别人刚合成好了，直接用
            return out
        # 临时文件名带 pid + 纳秒，两个进程/两个请求也不会撞
        tmp = config.TTS_DIR / f"{key}.{os.getpid()}.{time.time_ns()}.part"
        try:
            comm = edge_tts.Communicate(clean, voice, rate=rate, volume=volume)
            await comm.save(str(tmp))
            tmp.replace(out)
        finally:
            # 只删自己那个临时文件；删不掉（被别的进程占着）也不要炸掉调用方
            try:
                if tmp.exists():
                    tmp.unlink()
            except OSError as e:  # noqa: BLE001
                logger.debug("清理语音临时文件失败（不影响结果）: {}", e)
    logger.info("语音合成完成: {} ({} KB)", out.name, out.stat().st_size // 1024)
    return out


_MIMO_VOICES = (
    {"id": "冰糖", "name": "冰糖", "desc": "中文女声，温柔自然", "kind": "MiMo", "locale": "zh"},
    {"id": "茉莉", "name": "茉莉", "desc": "中文女声，清亮亲切", "kind": "MiMo", "locale": "zh"},
    {"id": "苏打", "name": "苏打", "desc": "中文男声，轻快明亮", "kind": "MiMo", "locale": "zh"},
    {"id": "白桦", "name": "白桦", "desc": "中文男声，沉稳自然", "kind": "MiMo", "locale": "zh"},
    {"id": "Mia", "name": "Mia", "desc": "English female voice", "kind": "MiMo", "locale": "en"},
    {"id": "Chloe", "name": "Chloe", "desc": "English female voice", "kind": "MiMo", "locale": "en"},
    {"id": "Milo", "name": "Milo", "desc": "English male voice", "kind": "MiMo", "locale": "en"},
    {"id": "Dean", "name": "Dean", "desc": "English male voice", "kind": "MiMo", "locale": "en"},
)
_MIMO_VOICE_IDS = {v["id"] for v in _MIMO_VOICES}
_CLONE_MAX_BYTES = 10 * 1024 * 1024


def _clone_dir() -> Path:
    # data/tts is excluded from normal backups; the private voice sample stays local.
    return config.TTS_DIR / "voice_sample"


def clone_sample_path() -> Path | None:
    """Resolve only our fixed sample names, never a path supplied by the browser."""
    for suffix in ("wav", "mp3"):
        path = _clone_dir() / f"active.{suffix}"
        if path.is_file():
            return path
    return None


def clone_sample_status() -> dict:
    path = clone_sample_path()
    return {"uploaded": bool(path), "format": path.suffix[1:] if path else "",
            "bytes": path.stat().st_size if path else 0}


def save_clone_sample(data_url: str, consent: bool) -> dict:
    """Save one authorized MP3/WAV sample; replacement is atomic and path-safe."""
    if not consent:
        raise ValueError("请先确认已获得说话者授权，且同意合成时将样本发给小米 MiMo")
    try:
        prefix, encoded = data_url.split(",", 1)
        mime = prefix.removeprefix("data:").removesuffix(";base64").lower()
        suffix = {"audio/wav": "wav", "audio/x-wav": "wav",
                  "audio/mpeg": "mp3", "audio/mp3": "mp3"}[mime]
        if not prefix.endswith(";base64") or len(encoded) > _CLONE_MAX_BYTES * 4 // 3 + 8:
            raise ValueError
        raw = base64.b64decode(encoded, validate=True)
    except (ValueError, KeyError, base64.binascii.Error) as e:
        raise ValueError("只支持 10MB 以内的 MP3/WAV 音频") from e
    if len(raw) < 1024 or len(raw) > _CLONE_MAX_BYTES:
        raise ValueError("音频样本大小必须在 1KB 到 10MB 之间")
    if suffix == "wav" and not (raw.startswith(b"RIFF") and raw[8:12] == b"WAVE"):
        raise ValueError("WAV 文件头无效")
    if suffix == "mp3" and not (raw.startswith(b"ID3") or raw.startswith(b"\xff")):
        raise ValueError("MP3 文件头无效")
    folder = _clone_dir()
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / f"active.{suffix}"
    tmp = folder / f"active.{os.getpid()}.{time.time_ns()}.part"
    try:
        tmp.write_bytes(raw)
        tmp.replace(target)
    finally:
        tmp.unlink(missing_ok=True)
    other = folder / f"active.{'mp3' if suffix == 'wav' else 'wav'}"
    other.unlink(missing_ok=True)
    return clone_sample_status()


def delete_clone_sample() -> None:
    for suffix in ("wav", "mp3"):
        (_clone_dir() / f"active.{suffix}").unlink(missing_ok=True)


def _clone_sample() -> tuple[bytes, str, str]:
    path = clone_sample_path()
    if path is None:
        raise RuntimeError("请先在控制台上传已授权的 MP3/WAV 音色样本")
    raw = path.read_bytes()
    if not 1024 <= len(raw) <= _CLONE_MAX_BYTES:
        raise RuntimeError("音色样本为空或超过 10MB")
    mime = "audio/wav" if path.suffix == ".wav" else "audio/mpeg"
    return raw, mime, hashlib.sha256(raw).hexdigest()


def _mimo_voice(voice: str | None) -> str:
    """把旧 edge 音色或空值转换成 MiMo 支持的内置音色。"""
    value = str(voice or "").strip()
    return value if value in _MIMO_VOICE_IDS else config.MIMO_TTS_VOICE


def _edge_voice(voice: str | None) -> str:
    """MiMo 音色不能直接交给 edge-tts，回退时必须用 edge 音色。"""
    value = str(voice or "").strip()
    return value if value and value not in _MIMO_VOICE_IDS | {"mimo_clone"} else config.TTS_VOICE


async def _synth_mimo(text: str, voice: str | None = None,
                      rate: str | None = None, style: str | None = None) -> Path:
    """调用 MiMo-V2.5-TTS，保存为 WAV。

    MiMo 的 TTS 走 OpenAI 兼容的 chat/completions；克隆接口用 Bearer；
    朗读内容必须放在 assistant 消息，user 消息只放语气/风格指令。
    """
    clean = clean_text(text)
    if not clean:
        raise ValueError("没有可朗读的文本")
    api_key = str(config.MIMO_API_KEY or "").strip()
    if not api_key:
        raise RuntimeError("未配置 MIMO_API_KEY")
    clone_mode = config.TTS_PROVIDER == "mimo_clone"
    if clone_mode:
        # Cloned voice data must never be sent to a configurable proxy/third party.
        base = urlparse(config.MIMO_TTS_BASE_URL)
        if (base.scheme != "https" or base.hostname != "api.xiaomimimo.com"
                or base.port is not None or base.path.rstrip("/") != "/v1"):
            raise RuntimeError("音色克隆仅允许小米官方 HTTPS API 地址")
        sample, mime, voice_key = _clone_sample()
        model = "mimo-v2.5-tts-voiceclone"
    else:
        mimo_voice = _mimo_voice(voice)
        voice_key = mimo_voice
        model = config.MIMO_TTS_MODEL
    style_text = str(style or config.MIMO_TTS_STYLE or "").strip()
    if rate and str(rate).strip() not in ("", "+0%", "0%"):
        style_text = (style_text + "；语速调整为 " + str(rate).strip()).strip("；")
    key = hashlib.sha256(("mimo|" + "|".join([
        clean, model, voice_key, style_text,
    ])).encode()).hexdigest()[:24]
    out = config.TTS_DIR / (key + ".wav")

    def _ready() -> bool:
        try:
            return out.is_file() and out.stat().st_size > 1024
        except OSError:
            return False

    if _ready():
        return out

    config.TTS_DIR.mkdir(parents=True, exist_ok=True)
    async with _lock_for(key):
        if _ready():
            return out
        messages = []
        if style_text:
            messages.append({"role": "user", "content": style_text})
        messages.append({"role": "assistant", "content": clean})
        audio_options = {"format": "wav"}
        if clone_mode:
            audio_options["voice"] = (f"data:{mime};base64,"
                                      + base64.b64encode(sample).decode("ascii"))
        else:
            audio_options["voice"] = mimo_voice
        payload = {
            "model": model,
            "messages": messages,
            "audio": audio_options,
        }
        url = config.MIMO_TTS_BASE_URL.rstrip("/") + "/chat/completions"
        try:
            async with httpx.AsyncClient(timeout=config.MIMO_TTS_TIMEOUT) as client:
                response = await client.post(
                    url,
                    headers=({"Authorization": f"Bearer {api_key}"} if clone_mode else
                             {"api-key": api_key}),
                    json=payload,
                )
                response.raise_for_status()
                body = response.json()
        except httpx.HTTPStatusError as e:
            raise RuntimeError(f"MiMo TTS HTTP {e.response.status_code}") from e
        except (httpx.HTTPError, ValueError) as e:
            raise RuntimeError("MiMo TTS 网络或响应解析失败") from e

        try:
            audio = body["choices"][0]["message"]["audio"]
            encoded = audio.get("data") if isinstance(audio, dict) else getattr(audio, "data", None)
            if isinstance(encoded, bytes):
                encoded = encoded.decode("ascii")
            if not isinstance(encoded, str) or not encoded.strip():
                raise ValueError("missing audio data")
            raw = base64.b64decode(encoded, validate=True)
        except (KeyError, IndexError, TypeError, ValueError, base64.binascii.Error) as e:
            raise RuntimeError("MiMo TTS 返回中没有有效音频") from e
        if len(raw) <= 1024:
            raise RuntimeError("MiMo TTS 返回的音频为空")

        tmp = config.TTS_DIR / f"{key}.{os.getpid()}.{time.time_ns()}.part"
        try:
            tmp.write_bytes(raw)
            tmp.replace(out)
        finally:
            try:
                if tmp.exists():
                    tmp.unlink()
            except OSError as e:  # noqa: BLE001
                logger.debug("清理 MiMo 语音临时文件失败（不影响结果）: {}", e)
    logger.info("MiMo 语音合成完成: {} ({} KB)", out.name, out.stat().st_size // 1024)
    return out


async def synth(text: str, voice: str | None = None,
                rate: str | None = None, volume: str | None = None,
                style: str | None = None) -> Path:
    """按配置选择语音引擎；MiMo 失败时可自动回退 edge-tts。"""
    from . import media_usage

    return await media_usage.track(
        "tts", lambda: _synth_impl(text, voice, rate, volume, style),
        input_chars=len(text or ""))


async def _synth_impl(text: str, voice: str | None, rate: str | None,
                      volume: str | None, style: str | None) -> Path:
    if config.TTS_PROVIDER in ("mimo", "mimo_clone"):
        try:
            return await _synth_mimo(text, voice, rate=rate, style=style)
        except Exception as e:  # noqa: BLE001
            if not config.TTS_FALLBACK:
                raise
            logger.warning("MiMo 语音失败，回退 edge-tts: {}", e)
            return await _synth_edge(text, _edge_voice(voice), rate, volume)
    return await _synth_edge(text, _edge_voice(voice), rate, volume)


_VOICES_CACHE: tuple = (0.0, [])
_VOICES_TTL = 3600.0        # 音色列表基本不变

# 给每个音色配个中文名 + 一句说明，控制台里好挑
# （edge-tts 全部免费，中文相关的就这些：8 个中文女声 + 5 个多语言女声）
_VOICE_LABELS = {
    "zh-CN-XiaoxiaoNeural": ("晓晓", "大陆标准女声，自然亲切"),
    "zh-CN-XiaoyiNeural": ("晓伊", "大陆标准女声，活泼一点"),
    "zh-CN-liaoning-XiaobeiNeural": ("晓北", "东北话女声"),
    "zh-CN-shaanxi-XiaoniNeural": ("晓妮", "陕西话女声"),
    "zh-HK-HiuGaaiNeural": ("曉佳", "粤语女声"),
    "zh-HK-HiuMaanNeural": ("曉曼", "粤语女声，更温柔"),
    "zh-TW-HsiaoChenNeural": ("曉臻", "台湾腔女声"),
    "zh-TW-HsiaoYuNeural": ("曉雨", "台湾腔女声，更软"),
    "en-US-AvaMultilingualNeural": ("Ava·多语言", "带点外语腔的中文，新鲜"),
    "en-US-EmmaMultilingualNeural": ("Emma·多语言", "带点外语腔的中文"),
    "fr-FR-VivienneMultilingualNeural": ("Vivienne·多语言", "法语腔中文"),
    "de-DE-SeraphinaMultilingualNeural": ("Seraphina·多语言", "德语腔中文"),
    "pt-BR-ThalitaMultilingualNeural": ("Thalita·多语言", "葡语腔中文"),
}


async def voices(female_only: bool = True) -> list:
    """列出当前引擎可用音色（edge-tts 带缓存，MiMo 使用内置列表）。

    返回 `[{"id", "name", "desc", "kind", "locale"}]`，`id` 是传给 synth 的音色名。

    两个刻意的选择：
    - **只要女声**：用户明确说不要男声。`female_only=False` 可以拿全部。
    - **不只 zh-CN**：以前只筛 `zh-CN`，结果 6 个里 4 个是男的。
      现在把粤语/台湾/东北/陕西，以及能跨语种说话的 Multilingual 女声都放进来。

    ⚠️ `edge_tts.list_voices()` 要**联网**，实测 2 秒多。控制台每次刷新都调它的话
    页面要白等两秒（踩过：控制台接口一度慢到 8 秒）。缓存一小时，够用。
    """
    if config.TTS_PROVIDER == "mimo_clone":
        # No fake voice ID: the generic voice selector writes its selected ID
        # back to TTS_VOICE, which must remain a valid Edge fallback voice.
        return []
    if config.TTS_PROVIDER == "mimo":
        if female_only:
            return [dict(v) for v in _MIMO_VOICES if v["id"] in ("冰糖", "茉莉", "Mia", "Chloe")]
        return [dict(v) for v in _MIMO_VOICES]

    global _VOICES_CACHE
    ts, cached = _VOICES_CACHE
    if cached and time.time() - ts < _VOICES_TTL:
        return cached
    all_voices = await edge_tts.list_voices()
    out = []
    for v in all_voices:
        sn = v["ShortName"]
        is_zh = v["Locale"].startswith("zh")
        is_ml = "Multilingual" in sn
        if not (is_zh or is_ml):
            continue
        if female_only and v["Gender"] != "Female":
            continue
        name, desc = _VOICE_LABELS.get(
            sn, (sn.split("-")[-1].replace("Neural", ""), ""))
        out.append({"id": sn, "name": name, "desc": desc,
                    "kind": "中文" if is_zh else "多语言",
                    "locale": v["Locale"]})
    # 中文的排前面，同组里按地区
    out.sort(key=lambda x: (x["kind"] != "中文", x["locale"], x["id"]))
    if out:
        _VOICES_CACHE = (time.time(), out)
    return out
