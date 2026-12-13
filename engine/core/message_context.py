"""统一的 QQ 消息上下文。

OneBot 的正文、@、引用和附件分散在不同字段里。以前聊天、转发和各桥接
各自重新解析，导致“引用 + @”这类消息在不同入口看到的内容不一致。
这里只做轻量归一化，不改变原始 event，供路由和聊天编排复用。
"""
from __future__ import annotations

from dataclasses import dataclass, field

from . import files


def _value(obj, key: str, default=""):
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def _segment_text(seg) -> str:
    typ = str(_value(seg, "type", "") or "")
    data = _value(seg, "data", {}) or {}
    if typ == "text":
        return str(_value(data, "text", "") or "")
    if typ == "at":
        qq = str(_value(data, "qq", "") or "")
        return "@" + qq if qq else "@某人"
    if typ == "image":
        return "[图片]"
    if typ == "file":
        return "[文件：" + str(_value(data, "file_name", _value(data, "file", "附件")) or "附件") + "]"
    if typ == "record":
        return "[语音]"
    if typ == "video":
        return "[视频；当前无法读取画面和声音]"
    if typ in ("face", "mface", "sticker"):
        return "[表情包]"
    if typ == "forward":
        return "[聊天记录]"
    return ""


@dataclass
class MessageEnvelope:
    """一条 QQ 消息的可复用视图。"""

    event: object
    text: str = ""
    at_targets: list[str] = field(default_factory=list)
    has_image: bool = False
    has_sticker: bool = False
    has_file: bool = False
    has_video: bool = False
    has_voice: bool = False
    file_names: list[str] = field(default_factory=list)
    quoted_segments: list = field(default_factory=list)
    quoted_text: str = ""
    quote_status: str = "none"
    quoted_sender_id: str = ""
    quoted_sender_name: str = ""

    @property
    def has_quote(self) -> bool:
        """兼容标准 reply 字段和正文里的 reply 消息段。"""
        if getattr(self.event, "reply", None) is not None:
            return True
        return any(
            str(_value(seg, "type", "") or "") == "reply"
            for seg in (getattr(self.event, "message", None) or [])
        )

    @classmethod
    def from_event(cls, event) -> MessageEnvelope:
        segments = list(getattr(event, "message", None) or [])
        files_seen = []
        for seg in segments:
            typ = str(_value(seg, "type", "") or "")
            data = _value(seg, "data", {}) or {}
            if typ == "file":
                files_seen.append(str(_value(data, "file_name", _value(data, "file", "文件")) or "文件"))
        reply = getattr(event, "reply", None)
        sender = _value(reply, "sender", None) if reply is not None else None
        return cls(
            event=event,
            text=(event.get_plaintext() or "").strip(),
            at_targets=[str(_value(_value(seg, "data", {}), "qq", "") or "")
                        for seg in segments if str(_value(seg, "type", "") or "") == "at"],
            has_image=any(str(_value(seg, "type", "") or "") == "image"
                          for seg in segments),
            has_sticker=any(str(_value(seg, "type", "") or "") in
                            ("face", "mface", "sticker") for seg in segments),
            has_file=bool(files_seen),
            has_video=any(str(_value(seg, "type", "") or "") == "video" for seg in segments),
            has_voice=any(str(_value(seg, "type", "") or "") == "record" for seg in segments),
            file_names=files_seen,
            quoted_sender_id=str(_value(sender, "user_id", "") or "") if sender else "",
            quoted_sender_name=str(_value(sender, "nickname", "") or _value(sender, "card", "") or "")
            if sender else "",
        )

    async def load_quote(self, bot) -> MessageEnvelope:
        """读取引用原消息，并把“取不到”与“没有引用”区分开。"""
        try:
            # 某些 NapCat 版本把 reply 放进正文消息段，发送者也只在该段里。
            # 先补齐元数据，避免“引用 + @机器人”时模型只看到一条匿名原文。
            if not self.quoted_sender_id:
                for seg in (getattr(self.event, "message", None) or []):
                    if str(_value(seg, "type", "") or "") != "reply":
                        continue
                    data = _value(seg, "data", {}) or {}
                    sender = _value(data, "sender", None) or {}
                    self.quoted_sender_id = str(_value(sender, "user_id", "") or "")
                    self.quoted_sender_name = str(
                        _value(sender, "nickname", "") or _value(sender, "card", "") or "")
                    break
            self.quoted_segments = await files.quoted_segments(bot, self.event)
            pieces = [_segment_text(seg) for seg in self.quoted_segments]
            self.quoted_text = "".join(pieces).strip()
            if self.quoted_segments:
                self.quote_status = "loaded"
            else:
                self.quote_status = "unavailable"
                self.quoted_text = "[引用内容暂时读取失败，本轮不能根据原消息猜测]"
        except Exception:
            # 让上层继续处理，但把“缺料”显式告诉模型；否则它会把空引用
            # 当成没有引用，凭空猜图和上下文。
            self.quoted_segments = []
            self.quote_status = "unavailable"
            self.quoted_text = "[引用内容读取失败，本轮看不到被引用的原消息]"
            raise
        return self

    def quote_block(self, limit: int = 2400, self_id: str = "") -> str:
        if not self.quoted_text:
            return ""
        who = self.quoted_sender_name or self.quoted_sender_id or "群友"
        is_self = bool(self_id and str(self.quoted_sender_id) == str(self_id))
        tag = "这条消息由你的 QQ 账号发出" if is_self else "这是别人说的话"
        if is_self and self.quote_status == "unavailable":
            tag += "；引用内容没有取到，不能判断其中是否有图片，请对方重发后再识别"
        elif is_self and any(str(_value(seg, "type", "") or "") == "image"
                             for seg in self.quoted_segments):
            tag += "；引用里有由你的 QQ 账号发出的图片，文字历史可能没有发图记录；图片内容须以实际识别为准"
        status = "｜状态：" + self.quote_status if self.quote_status else ""
        return ("【被引用的原消息｜发送者：" + who + "｜" + tag + status + "】\n"
                + self.quoted_text[:limit])
