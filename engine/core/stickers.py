"""斗图：别人发表情包时，别用一句完整的话去回。

**为什么单独做**：以前不管发来的是文字还是表情，聊天那条路都会调视觉模型
然后再生成一段话 —— 于是"你发个表情，她回你三句话"，很不像人。
QQ 上斗图就该是：**图回图，或者两三个字，或者干脆不回**。

关键发现（省了视觉模型的调用）：**QQ 的图片段自带 `summary`**，
比如 `summary=[燃尽]`、`[哇]`、`[挠头]` —— 表情是什么意思它已经告诉你一半了。
所以选表情、选短句都能纯规则做，**零模型调用**。

判断"这是斗图"的口径（`is_sticker_only`）：
- 消息里**有图/表情**，且
- 文字几乎没有（空，或者只有"哈哈/草/？/6"这种 ≤4 字的语气词）
只要他认真打字了，就不算斗图，走正常聊天。
"""
import random
import re

# QQ 图片 summary / 表情描述 → 我们的表情包标签
# （不追求准，够用就行：认不出来就随机挑一张）
_TAG_HINTS = (
    (("燃尽", "累", "疲惫", "躺", "摆烂", "摸鱼", "加班", "打工"), "cpu"),
    (("哇", "惊", "震惊", "居然", "离谱", "什么"), "surprised"),
    (("挠头", "疑惑", "不懂", "问号", "汗"), "confused"),
    (("笑", "哈哈", "乐", "搞笑", "绷不住", "草"), "happy"),
    (("哭", "难过", "呜呜", "可怜", "委屈", "泪"), "sad"),
    (("生气", "怒", "气", "凶", "讨厌"), "angry"),
    (("害羞", "脸红", "羞", "不好意思"), "shy"),
    (("无语", "服了", "沉默", "麻了"), "sigh"),
    (("睡", "困", "晚安", "打盹"), "sleep"),
    (("钱", "穷", "打钱", "红包", "富"), "givemoney"),
    (("骂", "滚", "打人", "暴打"), "baka"),
    (("喜欢", "爱", "心", "亲", "抱"), "like"),
    (("喵", "猫"), "meow"),
    (("早", "早安", "早上"), "morning"),
    (("搜图", "找图", "看看", "瞅"), "see"),
    (("吃", "饭", "饿"), "daily"),
)

# 认不出意思时的兜底短句（够短，像随手回一句）
_FALLBACK_LINES = ("嗯", "？", "6", "草", "哈哈", "……", "绷不住了", "笑死", "好家伙", "行吧")

# 只有这些字算"没在打字"（纯语气词）—— 超过这个长度就当他在认真说话
_CHATTER = {"哈", "哈哈", "哈哈哈", "呵", "嗯", "哦", "噢", "额", "呃", "草", "？", "?", "6",
            "666", "好", "行", "啊", "呀", "诶", "哎呀", "我测", "绷"}
_IMAGE_TYPES = ("image", "face", "mface", "sticker")
_STICKER_TYPES = ("face", "mface", "sticker", "bface", "dice", "rps")


def _field(obj, key: str, default=None):
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def image_segments(event) -> list:
    """消息里的图/表情段。"""
    try:
        return [s for s in event.message if _field(s, "type", "") in _IMAGE_TYPES]
    except Exception:  # noqa: BLE001
        return []


def is_sticker_segment(seg) -> bool:
    """判断消息段是不是明确的表情，而不是普通图片。

    NapCat 的动画表情也会以 ``type=image`` 发过来，但普通照片/截图是
    ``sub_type=0``。因此不能只看段类型；只有非零图片子类型或明确的
    表情类型才允许斗图插件认领，普通图片必须继续进入聊天/附件链路。
    """
    kind = str(_field(seg, "type", "") or "").lower()
    if kind in _STICKER_TYPES:
        return True
    if kind != "image":
        return False
    data = _field(seg, "data", None) or {}
    if data.get("is_sticker") or data.get("sticker"):
        return True
    summary = str(data.get("summary") or data.get("name") or "").strip().lower()
    if any(word in summary for word in ("动画表情", "表情包", "mface", "sticker")):
        return True
    subtype = data.get("sub_type", data.get("subtype"))
    if subtype is None or str(subtype).strip() == "":
        return False
    # NapCat 实测：0 是普通图片，1 是动画表情，11 是用户发送的普通 GIF。
    # 不能再把任意非零值都当成斗图，否则 GIF/动图会吞掉正常视觉输入。
    try:
        return int(subtype) == 1
    except (TypeError, ValueError):
        return str(subtype).strip().lower() in {"mface", "sticker", "face"}


def summaries(event) -> list:
    """QQ 给的图片描述（表情包一般都有，比如 [燃尽]）。没有就空。"""
    out = []
    for seg in image_segments(event):
        d = _field(seg, "data", None) or {}
        for k in ("summary", "text", "name"):
            v = str(d.get(k) or "").strip().strip("[]")
            if v:
                out.append(v)
                break
    return out


def is_sticker_only(event, text: str = "") -> bool:
    """是不是"斗图"场景：有图/表情，而且他几乎没打字。"""
    try:
        segments = list(event.message)
    except Exception:  # noqa: BLE001
        return False
    stickers = [seg for seg in segments if _field(seg, "type", "") in _IMAGE_TYPES
                and is_sticker_segment(seg)]
    if not stickers:
        return False
    # 只有表情段和文字语气词可以由斗图插件认领。视频、文件、语音、引用、@、
    # 未知段等都要留给正常消息/附件链路，不能因夹着表情就整条吞掉。
    for seg in segments:
        kind = str(_field(seg, "type", "") or "").lower()
        if kind == "text":
            continue
        if kind in _IMAGE_TYPES and is_sticker_segment(seg):
            continue
        return False
    t = re.sub(r"\s+", "", str(text or "").strip())
    if not t:
        return True
    if len(t) <= 4 and t in _CHATTER:
        return True
    return False


def guess_tag(*texts) -> str:
    """根据图片描述/文字猜一个表情标签。认不出来返回空串（调用方随机挑）。"""
    blob = " ".join(str(t or "") for t in texts)
    if not blob:
        return ""
    for words, tag in _TAG_HINTS:
        for w in words:
            if w in blob:
                return tag
    return ""


def short_line(scope: str = "", *texts) -> str:
    """一句短回复：仅在本轮语境命中时用黑话，否则用通用短句。"""
    try:
        from . import culture

        slang = [str(x.get("word") or "").strip()
                 for x in (culture.items(scope).get("slang") or [])]
    except Exception:  # noqa: BLE001
        slang = []
    blob = " ".join(str(t or "") for t in texts)
    # 学到的黑话里，哪个出现在这次的表情描述/文字里 → 直接甩回去，最贴
    for w in slang:
        if w and w in blob:
            return w[:8]
    # 学到的词可能只出现过一次、含义也未确认；不能脱离语境随机甩出。
    return random.choice(_FALLBACK_LINES)[:8]


def decide(scope: str, event, text: str = "", *, reply_chance: float = 0.55,
           sticker_share: float = 0.65) -> dict:
    """决定怎么回。返回 {"action": "silence"|"sticker"|"line", "tag":…, "line":…}。

    纯规则，**不调模型** —— 斗图要是每条都过一次模型，又慢又费钱，
    而且模型多半会写出一整句人话，那就又不是斗图了。
    """
    try:
        chance = max(0.0, min(1.0, float(reply_chance)))
        share = max(0.0, min(1.0, float(sticker_share)))
    except (TypeError, ValueError):
        chance, share = 0.55, 0.65
    if random.random() > chance:
        return {"action": "silence"}
    text = text or ""
    tag = guess_tag(*summaries(event), text)
    if random.random() < share:
        return {"action": "sticker", "tag": tag}
    return {"action": "line", "line": short_line(scope, *summaries(event), text), "tag": tag}
