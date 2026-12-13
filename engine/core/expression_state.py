"""Small, shared mood-to-expression mapping for desktop text, voice and pet.

This is presentation only: it never changes relationship values or reply routing.
"""

import re
import time

from . import personas, relation, runtime


# Presentation suggestions only. No model-supplied parameters, paths or motions.
_SUGGESTIONS = {
    "happy": "joy", "joy": "joy", "开心": "joy", "高兴": "joy",
    "sad": "sad", "难过": "sad", "angry": "angry", "生气": "angry",
    "calm": "calm", "平静": "calm", "neutral": "neutral", "自然": "neutral",
}
_SUGGESTION = re.compile(r"\[\s*表情\s*[:：]\s*([^\]<>]{1,24})\s*\]|【\s*表情\s*[:：]\s*([^】<>]{1,24})\s*】|<\s*表情\s*[:：]\s*([^<>]{1,24})\s*>|＜\s*表情\s*[:：]\s*([^＜＞]{1,24})\s*＞")
_TRAILING_RELATION = re.compile(r"[\[【<＜]\s*(?:好感变化|信任变化|心情变化|激动变化)\s*[:：]\s*[+-]?\d{1,3}\s*[\]】>＞]")
_DISTRESS = re.compile(r"(?:我(?:现在|今天|最近|真的|很|有点|好|特别|非常|还是)*)(?:难过|伤心|焦虑|害怕|崩溃|想哭)|(?:失恋了|亲人去世|心情不好)")


def presentation_emotion(base: str, mode: str, user_text: str = "", content: str = "") -> str:
    """Bounded literal cues, not a mental-health diagnosis or relationship update."""
    if mode == "work":
        return "calm"
    if _DISTRESS.search(str(user_text)[:4000]):
        return "sad"
    # Only the final suggestion is relevant; all unknown arguments are ignored.
    tail = str(content)[-4000:]
    suggestions = [match for match in _SUGGESTION.finditer(tail)
                   if not _TRAILING_RELATION.sub("", tail[match.end():]).strip()]
    if suggestions:
        proposed = _SUGGESTIONS.get(next(value for value in suggestions[-1].groups() if value).strip().lower())
        if proposed:
            return proposed
    return base if base in {"neutral", "joy", "sad", "angry", "calm"} else "neutral"


def desktop_state(identity, state: dict, request_id: str, *, user_text: str = "",
                  content: str = "", valid_reply: bool = True, now: float | None = None) -> dict:
    """Frozen reply-time DTO, persisted with its receipt (expiry never renewed on retry)."""
    from . import desktop_relation
    mode = state["mode"]
    emotion = presentation_emotion(desktop_relation.emotion(state), mode, user_text,
                                   content if valid_reply else "")
    issued = int((time.time() if now is None else now) * 1000)
    return {"version": 1, "scope": identity.scope, "persona_id": identity.persona_id,
            "request_id": request_id, "phase": "reply" if valid_reply else "fallback",
            "stage": state.get("stage_key") or "none", "mode": mode, "emotion": emotion,
            "activity": "speaking" if valid_reply else "error",
            "expression": ("error" if not valid_reply else
                           {"joy": "playful", "sad": "sad", "angry": "angry"}.get(emotion, "neutral")),
            "issued_at": issued, "expires_at": issued + (60000 if valid_reply else 6000)}


def emotion_for(mood: int, arousal: int, mode: str) -> str:
    if mode == "work":
        return "calm"
    if mood <= -30:
        return "angry" if arousal >= 55 else "sad"
    if mood >= 35:
        return "joy"
    return "neutral"


def text_hint(emotion: str) -> str:
    """Optional, soft phrasing cue; never mandates a nickname or response length."""
    return {
        "joy": "这轮可以稍微轻快些，但不要为了显得开心硬加称呼、口癖或表情。",
        "sad": "这轮语气可以稍收一些，先认真回应对方；不要靠拒绝帮忙或反复叹气表现低落。",
        "angry": "这轮可略带不悦，但仍应克制、尊重对方，不能攻击人或影响任务完成。",
    }.get(emotion, "")


def for_scope(scope: str, mode: str, *, text: str = "", user: str = "local-user") -> str:
    """Read the same persona/mood for desktop text and automatic speech.

    A disabled relationship system must not leak into presentation. The explicit
    desktop persona binding takes precedence over keyword selection.
    """
    if mode == "work":
        return "calm"
    if not bool(runtime.get_setting("relation_inject", True)) or relation.is_off(scope, user):
        return "neutral"
    if scope.startswith("desktop:local-user"):
        from . import desktop_relation
        return desktop_relation.emotion(desktop_relation.snapshot(
            desktop_relation.capture(scope, text), mode))
    persona = personas.for_scope(scope, text=text) or {}
    persona_key = str(persona.get("name") or persona.get("id") or "")
    mood = relation.effective_mood(scope, persona_key, user)
    return emotion_for(int(mood.get("mood") or 0), int(mood.get("arousal") or 0), mode)
