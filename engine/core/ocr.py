"""可选 OCR 降级，不强制安装大体积依赖。"""
from __future__ import annotations

import asyncio
import io
import shutil
from pathlib import Path

from . import config, images


def available() -> bool:
    try:
        import pytesseract  # noqa: F401
        from PIL import Image  # noqa: F401
        configured = str(getattr(config, "OCR_TESSERACT_CMD", "") or "").strip()
        if configured:
            return bool(Path(configured).is_file() or shutil.which(configured))
        return bool(shutil.which("tesseract"))
    except ImportError:
        return False


async def image_text(message, bot=None, lang: str = "chi_sim+eng") -> tuple[str, str]:
    if not available():
        return "", "未找到 OCR 依赖：先安装 pytesseract、Pillow 和 Tesseract，并把 Tesseract 加入 PATH（或设置 OCR_TESSERACT_CMD）"
    try:
        import pytesseract
        configured = str(getattr(config, "OCR_TESSERACT_CMD", "") or "").strip()
        if configured:
            pytesseract.pytesseract.tesseract_cmd = configured
        raw = []
        for seg in message:
            kind = getattr(seg, "type", "") if not isinstance(seg, dict) else seg.get("type", "")
            if kind != "image":
                continue
            data = seg if isinstance(seg, dict) else dict(getattr(seg, "data", {}) or {})
            raw.append(await images.segment_to_bytes(data, bot=bot))
        if not raw:
            return "", "这条消息里没有可读取的图片"

        def run() -> str:
            from PIL import Image

            out = []
            for blob in raw[:int(getattr(config, "VISION_MAX_IMAGES", 4) or 4)]:
                text = pytesseract.image_to_string(Image.open(io.BytesIO(blob)), lang=lang)
                if text.strip():
                    out.append(text.strip())
            return "\n\n".join(out)[:4000]

        text = await asyncio.to_thread(run)
        return text, "" if text else "图片里没有识别到文字"
    except Exception as e:  # noqa: BLE001
        return "", "OCR 失败：" + str(e)[:120]
