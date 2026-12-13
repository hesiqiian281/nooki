"""Same-call finite presentation templates, never execution authority or transport.

The model selects a neutral connector only. All business facts, permissions and
states remain host-owned. No files, credentials, memory, tools or budgets here.
"""
from __future__ import annotations
from dataclasses import dataclass, field
import hashlib
import json
import math
import re
import secrets

LEADS = {'plain': '', 'brief': '嗯，', 'present': '给你看这边的结果：', 'quiet': '这边是这样：'}
_ISSUED = object()


def _hash(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=True, sort_keys=True,
        separators=(',', ':'), allow_nan=False).encode()).hexdigest()


def _binding(identity, request_id, message_id, text):
    scope, pid = identity.scope, identity.persona_id
    if (scope != 'desktop:local-user:persona:' + pid
            or re.fullmatch(r'p_[a-f0-9]{8}', pid) is None
            or type(request_id) is not str or re.fullmatch(r'[A-Za-z0-9_-]{1,100}', request_id) is None
            or type(message_id) is not str or re.fullmatch(r'[a-f0-9]{32}', message_id) is None
            or type(text) is not str or not text.strip() or len(text) > 1000
            or type(identity.card) is not dict):
        raise ValueError('inline_receipt_binding')
    return (scope, pid, _hash(identity.card), request_id, message_id, _hash(text))


@dataclass(frozen=True, eq=False)
class Offer:
    key: str
    binding: tuple
    issued_at: float
    expires_at: float
    _seal: object = field(default=None, repr=False)


@dataclass(frozen=True, eq=False)
class Selection:
    offer: Offer
    style: str | None
    _seal: object = field(default=None, repr=False)


def capture(identity, request_id, message_id, text, *, now, deadline):
    try:
        if (type(now) not in (int, float) or type(deadline) not in (int, float)
                or not math.isfinite(now) or not math.isfinite(deadline) or deadline <= now):
            return None
        binding = _binding(identity, request_id, message_id, text)
        return Offer(secrets.token_hex(16), binding, now, min(deadline, now + 120), _ISSUED)
    except (ValueError, TypeError, AttributeError, OverflowError):
        return None


def offered(value):
    return type(value) is Offer and value._seal is _ISSUED


def instruction(offer):
    if not offered(offer):
        return ''
    return ('\n【同次可选回执表达】不增加调用。仅当action非null时，可在外层增加receipt='
        '{"key":"' + offer.key + '","style":"plain"}；style只选plain/brief/present/quiet。'
        '它们只是中性连接句，由主机在真实结果之后填事实；不是执行、成功、审批或收费许可。'
        '不输出模板正文、事实、状态、任务内容、路径或错误。普通reply优先完整，action为null时省略receipt。')


def select(offer, wire):
    if not offered(offer):
        return None
    style = None
    if (type(wire) is dict and set(wire) == {'key', 'style'}
            and type(wire['key']) is str and wire['key'] == offer.key
            and type(wire['style']) is str and wire['style'] in LEADS):
        style = wire['style']
    # Even invalid/absent optional metadata stays in the no-extra-call path.
    return Selection(offer, style, _ISSUED)


def is_context(value):
    return (type(value) is Selection and value._seal is _ISSUED and offered(value.offer))


def lead(value, identity, request_id, message_id, text, *, now):
    if not is_context(value) or value.style not in LEADS:
        return None
    offer = value.offer
    try:
        if (type(now) not in (int, float) or not math.isfinite(now)
                or not offer.issued_at <= now < offer.expires_at
                or offer.binding != _binding(identity, request_id, message_id, text)):
            return None
    except (ValueError, TypeError, AttributeError, OverflowError):
        return None
    return LEADS[value.style]
