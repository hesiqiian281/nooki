"""单张屏幕截图的一次性视觉分析；不读取或写入聊天、附件和长期记忆。"""
from . import desktop_media
from .chat_service import ChatRequest

DEFAULT_QUESTION = "帮我看看当前画面内容，并给出下一步建议。"
MAX_QUESTION_CHARS = 1000


class ScreenObservationError(ValueError):
    """屏幕观察输入不符合约束。"""


async def analyze_screenshot(screenshot: str, question: str, service, system: str, scope: str) -> str:
    """Validate and submit one image directly to the model without persisting it."""
    if not isinstance(question, str):
        raise ScreenObservationError("分析问题格式无效")
    text = question.strip() or DEFAULT_QUESTION
    if len(text) > MAX_QUESTION_CHARS:
        raise ScreenObservationError("分析问题最多 1000 个字符")
    prepared = await desktop_media.prepare_uploads([{"data_url": screenshot}])
    if len(prepared) != 1 or not prepared[0].get("data_url"):
        raise ScreenObservationError("截图无法安全读取，请重新截取")
    response = await service.generate(ChatRequest(
        channel="desktop-screen",
        conversation_id=scope,
        actor_id="local-user",
        text=text,
        history=(),
        system=system,
        mode="work",
        image_urls=(prepared[0]["data_url"],),
    ))
    return str(response.content or "").strip() or "我看到了画面，但暂时没能整理出可靠结论。"
