"""可选的图片文字识别，不影响原有视觉模型。"""
import re

from core import ocr
from core.feature import ORDER_ACTION, Setting, feature

_CMD = re.compile(r"^(?:识别图片文字|图片转文字|OCR)\s*$", re.I)

FEATURE = feature(
    "ocr", title="图片文字识别", order=ORDER_ACTION,
    help="识别图片文字（需要本机可选安装 Tesseract）",
    patterns=[_CMD],
    settings=[Setting("ENABLED", "bool", True, "开启 OCR 降级", env="OCR_ENABLED")],
    enabled=lambda: FEATURE.setting("ENABLED"),
)


@FEATURE.on_message
async def handle(ctx) -> None:
    text, error = await ocr.image_text(ctx.event.message, bot=ctx.bot)
    if text:
        await ctx.finish("图片文字：\n" + text)
    await ctx.finish(error or "没识别到文字。")
