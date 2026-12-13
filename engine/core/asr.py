"""语音转文字：先让 NapCat/QQ 转（快），不行就**本地识别**兜底。

为什么要有本地这层：QQ 的语音转文字是**服务端**能力（NapCat 的 `fetch_ptt_text`，
它内部叫 `translatePtt2Text`）。实测这个账号**每一次都失败**：

    retcode=1200 获取语音转文字结果失败

语音短、账号没这功能、服务端抽风都会这样。以前失败了就没人管，模型只能瞎猜
（用户发语音，她回「你是不是忘了附图」，很离谱）。于是加一层本地兜底：

    ① fetch_ptt_text（QQ 服务端，最快，能用就用）
    ② 不行 → 让 NapCat 把语音转成 mp3（QQ 语音其实是 SILK，PyAV/ffmpeg 直接解不了）
    ③ 本地 whisper（faster-whisper，CPU int8）识别

模型第一次用会下载（默认 small 约 480MB），走 hf-mirror 镜像；**必须关掉 Xet**，
否则 huggingface_hub 会去 `cas-server.xethub.hf.co` 拿不到（401，踩过）。

============================================================================
⚠️ 模型存放：**普通目录，不许用 HF 的缓存目录**（2026-09-16 踩的坑）
============================================================================
原来用的是 `WhisperModel(download_root=…)`，也就是让 huggingface_hub 管缓存。
那个缓存的落地方式是 `blobs/<hash>` + 快照目录里**符号链接**指向它。而 Windows
没开「开发者模式」时建符号链接会 `WinError 5 拒绝访问`，于是快照目录里留下一堆
**0 字节**文件：

    blobs/3e305921…            483,546,902 B   ← 模型是好的（sha256 与官方一致）
    snapshots/<rev>/model.bin            0 B   ← 快照是空的

加载就报 `RuntimeError: File model.bin is incomplete: failed to read a value of
size 4 at position 0`。更坏的是**重新下也修不好**：HF 一看 blob 在，就只重做一遍
链接，还是 0 字节 —— 模型从此永久加载不了（用户那边的表现就是「语音转文字失败」）。

所以改成：
  · `snapshot_download(..., local_dir=<普通目录>)` —— 直接写真实文件，没有链接这一步
  · 加载时 `WhisperModel(<目录路径>)` —— faster-whisper 见是目录就用它，
    **完全不联网**（不再每次启动都问一次 HF「有没有新版本」，那一步要等几十秒，
    镜像或代理一抖还会整段失败：实测 `httpx.ProxyError: 502 Bad Gateway`）
  · 老缓存里**完好**的那份会被搬过来（硬链接，不占空间），不用重下
  · 目录里的模型要是加载不了（下坏/半截），**删掉重下** —— 自愈，别让用户永久卡住
"""
import asyncio
import os
import shutil
import time
from pathlib import Path

from nonebot.log import logger

from . import config

# ⚠️ 这两个必须在 import faster_whisper / huggingface_hub **之前**设好
os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")   # 国内直连 HF 基本不通
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")                # 镜像不代理 Xet，会 401

MODEL_DIR = config.DATA_DIR / "models"
# tiny 最快最糊 / base 够用 / small 明显更准（约 480MB）/ medium 更准但慢
SIZES = ("tiny", "base", "small", "medium")
# ⚠️ 默认给 small，不给 base。QQ 语音普遍**又短又轻**（实测一条 1.9 秒、峰值只有
#    正常那条的一半），base 在这种音频上直接编瞎话：
#        今天那条：base「2.10分就我」     / small「2點10分叫我」   ← 原话
#        另一条：  base「天越大了, show how much」/ small「听得到我说话吗」
#    上面两句 base 的版本一眼就是幻觉（还混英文），用户看到的就是「语音转文字失败」。
#    代价：第一次下 480MB、单条慢一倍（实测 1.5s），换准确率很值。
#    嫌大/嫌慢可以在控制台「语音」页换回 base / tiny。
DEFAULT_SIZE = "small"

# 一份模型至少这么大。比这小 = 下了一半（0 字节那种），不能当「已下载」。
_MIN_BYTES = 1_000_000
# 需要的文件（**精确名字**，搬老缓存时按这个一个个找）。
# ⚠️ 少一个都会让 ctranslate2 报 `Cannot load the vocabulary from the model directory`
#    （踩过：搬的时候把 vocabulary 漏了，加载失败又重新下了 70 秒）。
_FILES = ("config.json", "preprocessor_config.json", "model.bin",
          "tokenizer.json", "vocabulary.txt", "vocabulary.json")
# 下载时用通配，兼容 vocabulary.txt / vocabulary.json
_PATTERNS = ["config.json", "preprocessor_config.json", "model.bin",
             "tokenizer.json", "vocabulary.*"]


def _repo(size: str) -> str:
    return "Systran/faster-whisper-" + size


_model = None
_model_key = ""


def model_size() -> str:
    """用哪个模型（控制台可改，实时生效）。"""
    from . import runtime

    v = str(runtime.get_setting("asr_model", DEFAULT_SIZE) or DEFAULT_SIZE).strip().lower()
    return v if v in SIZES else DEFAULT_SIZE


def folder(size: str) -> Path:
    """模型放哪个目录 —— **普通目录**，不是 HF 的缓存目录（原因见文件头）。"""
    return MODEL_DIR / ("faster-whisper-" + size)


def _usable(d: Path) -> bool:
    """这个目录里是不是一份**完整**的模型。

    ⚠️ 大小必须查。半截文件会让 ctranslate2 报 `model.bin is incomplete`，
    而 HF 觉得「blob 已存在」不会重修 —— 不查大小就等于永久故障。
    """
    try:
        f = d / "model.bin"
        return f.is_file() and f.stat().st_size > _MIN_BYTES
    except OSError:
        return False


def _legacy_snapshot(size: str) -> Path | None:
    """老版本把模型存在 HF 缓存里（blobs + 快照链接）。

    本机建不了符号链接，快照很可能全是 0 字节 —— 所以这里**只当线索**，
    能不能用还得 `_usable` 说了算。
    """
    root = MODEL_DIR / ("models--Systran--faster-whisper-" + size) / "snapshots"
    try:
        for rev in sorted(root.iterdir()):
            if rev.is_dir():
                return rev
    except OSError:
        pass
    return None


def downloaded(size: str | None = None) -> bool:
    """模型文件在不在本地（没在就要先下，第一次会慢）。"""
    size = size or model_size()
    if _usable(folder(size)):
        return True
    leg = _legacy_snapshot(size)
    return bool(leg and _usable(leg))


def _adopt_legacy(size: str) -> bool:
    """把老缓存里**完好**的模型搬到新目录，省一次下载。

    优先硬链接（NTFS 上不需要管理员权限，秒完成、不占额外空间），
    不行再复制。搬不过来就返回 False，让它去下载 —— 下坏了的那份也是靠这条路治好的。
    """
    leg = _legacy_snapshot(size)
    if not leg or not _usable(leg):
        return False
    dest = folder(size)
    try:
        dest.mkdir(parents=True, exist_ok=True)
    except OSError:
        return False
    for name in _FILES:
        src, dst = leg / name, dest / name
        if not src.is_file() or dst.exists():
            continue
        try:
            os.link(src, dst)
        except OSError:
            try:
                shutil.copy2(src, dst)
            except OSError:
                return False
    if _usable(dest):
        logger.info("语音识别模型 {} 从老缓存搬过来了（不用重下）", size)
        return True
    return False


def _fetch(size: str) -> Path:
    """下载模型到普通目录（`local_dir=` 直接写真实文件，绕开符号链接那一整类问题）。"""
    from huggingface_hub import snapshot_download

    dest = folder(size)
    dest.mkdir(parents=True, exist_ok=True)
    logger.info("下载语音识别模型 {} → {}（只下这一次，之后都在本地）", size, dest)
    snapshot_download(_repo(size), local_dir=str(dest), allow_patterns=list(_PATTERNS))
    return dest


def _build(size: str):
    """建模型。**本地有就绝不联网**；没有或坏了才下。"""
    from faster_whisper import WhisperModel

    kw: dict = {"device": "cpu", "compute_type": "int8"}
    if not _usable(folder(size)):
        _adopt_legacy(size)
    if _usable(folder(size)):
        try:
            return WhisperModel(str(folder(size)), **kw)
        except Exception as e:  # noqa: BLE001
            # 文件在但加载不了（下坏的/半截的/版本不对）→ 删了重下。
            # 不删的话 HF 那块「blob 已存在」的逻辑会让它永远修不好。
            logger.warning("本地语音模型 {} 加载不了（{}），删掉重新下载", size, e)
            shutil.rmtree(folder(size), ignore_errors=True)
    _fetch(size)
    return WhisperModel(str(folder(size)), **kw)


def available() -> bool:
    """faster-whisper 装了没。"""
    try:
        import faster_whisper  # noqa: F401

        return True
    except Exception:  # noqa: BLE001
        return False


async def transcribe(path, size: str | None = None) -> str:
    from . import media_usage

    return await media_usage.track("asr", lambda: _transcribe_impl(path, size))


async def _transcribe_impl(path, size: str | None = None) -> str:
    """把音频文件转成文字（同步的 whisper 丢到线程里跑，别堵事件循环）。"""
    size = size or model_size()
    p = Path(str(path))
    if not p.is_file():
        return ""

    def _run() -> str:
        global _model, _model_key

        if _model is None or _model_key != size:
            t0 = time.time()
            logger.info("加载语音识别模型 {} …", size)
            _model = _build(size)
            _model_key = size
            logger.info("语音识别模型 {} 就绪（{:.1f}s）", size, time.time() - t0)
        segs, _info = _model.transcribe(str(p), language="zh", beam_size=5,
                                        vad_filter=True)
        text = "".join(s.text for s in segs).strip()
        logger.info("本地语音识别({}): {} -> {}", size, p.name, text[:60])
        return text

    try:
        # faster-whisper 和首次模型下载都在同步线程里，线程本身不能被取消；
        # 这里至少让 QQ 事件循环在超时后恢复，避免一条坏语音卡住后续消息。
        return await asyncio.wait_for(asyncio.to_thread(_run),
                                      timeout=float(getattr(config, "ASR_TIMEOUT", 120)))
    except asyncio.TimeoutError:
        logger.warning("本地语音识别超过 {} 秒，已把本轮交还事件循环", config.ASR_TIMEOUT)
        return ""
    except Exception as e:  # noqa: BLE001
        logger.warning("本地语音识别失败: {}", e)
        return ""


async def warmup() -> None:
    """提前把模型加载进内存（别让第一条语音干等）。

    ⚠️ 这个函数原来**从来没人调用**（`core/scheduler.py` 的文档里写了
    `scheduler.once_in(300, warmup)`，但没人注册）—— 结果第一条语音才现加载，
    实测卡了 87 秒。现在由 `plugins/voice_cmd.py` 注册（启动 90 秒后跑）。
    """
    if not available():
        return

    def _load() -> None:
        global _model, _model_key

        size = model_size()
        if _model is None or _model_key != size:
            _model = _build(size)
            _model_key = size

    try:
        await asyncio.to_thread(_load)
        logger.info("语音识别模型已预热：{}", model_size())
    except Exception as e:  # noqa: BLE001
        logger.warning("语音识别模型预热失败（用到时再试）: {}", e)
