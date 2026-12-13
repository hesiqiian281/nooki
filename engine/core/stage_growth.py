"""Pure desktop stage state machine and bounded, append-only evidence ledger."""
from __future__ import annotations
import copy
import hashlib
import re

DEFAULTS = {"medium_enter": 10, "medium_exit": 0, "high_enter": 65, "high_exit": 55,
            "trust_enter": 35, "trust_exit": 25, "turns": 3}
KINDS = {"support": "明确支持反馈", "promise_kept": "守约反馈", "repair": "关系修复",
         "boundary": "边界说明", "trust_loss": "用户确认失信"}
MAX_EVENTS = 256
MAX_REVISIONS = 256


def rules(raw=None):
    if raw is None:
        return dict(DEFAULTS)
    if not isinstance(raw, dict) or set(raw) - set(DEFAULTS):
        raise ValueError("成长门槛字段无效")
    out = {**DEFAULTS, **raw}
    for key, value in out.items():
        if type(value) is not int or not (-100 <= value <= 100 if key != "turns" else 3 <= value <= 10):
            raise ValueError("成长门槛必须是范围内的整数，连续互动至少 3 次")
    if not (out["medium_exit"] < out["medium_enter"] <= out["high_exit"] < out["high_enter"]
            and out["trust_exit"] < out["trust_enter"]):
        raise ValueError("门槛顺序无效；退档门槛必须低于升档门槛")
    return out


def number(value):
    try:
        return max(-100, min(100, int(value)))
    except (ValueError, TypeError, OverflowError):
        return 0


def baseline(a, t, cfg):
    if number(a) >= cfg["high_enter"] and number(t) >= cfg["trust_enter"]:
        return "high"
    return "medium" if number(a) >= cfg["medium_enter"] else "low"


def trust_note(a, t, cfg):
    if number(a) >= cfg["high_enter"] and number(t) < cfg["trust_enter"]:
        return "亲近但信任仍需建立；不强迫分享隐私，不将亲近解释为无条件信任。"
    if number(a) < cfg["medium_enter"] and number(t) >= cfg["trust_enter"]:
        return "可靠但尚不亲密；可以认真合作，不擅自使用亲密称呼。"
    if number(t) < 0:
        return "当前信任较低；尊重边界、坦诚核对，不冷暴力或拒绝已授权工作。"
    return "按实际熟悉程度表达，信任与亲近分开，不以服从或持续在线衡量关系。"


def state(old, a, t, cfg, *, legacy=False):
    if isinstance(old, dict) and type(old.get("version")) is int and old["version"] > 1:
        return {"version": 1, "stage": "low", "pending": "", "count": 0, "evidence": [], "rules": dict(cfg),
                "effective_at": 0, "unsupported": True, "reason": "未来版本成长状态，自动成长暂停；未覆盖原记录"}
    if isinstance(old, dict) and type(old.get("version")) is int and old.get("version") == 1 and isinstance(old.get("stage"), str) and old.get("stage") in {"low", "medium", "high"}:
        out = copy.deepcopy(old)
        out.setdefault("reason", "沿用已保存阶段")
        out.setdefault("effective_at", 0)
        out["pending"] = out.get("pending") if out.get("pending") in ("low", "medium", "high") else ""
        out["count"] = min(10, max(0, number(out.get("count"))))
        out["evidence"] = [key for key in out.get("evidence", []) if isinstance(key, str)][:10] if isinstance(out.get("evidence"), list) else []
        if out.get("rules") != cfg:
            out.update(pending="", count=0, evidence=[], rules=dict(cfg), reason="门槛已修改；保留当前阶段，重新观察")
        return out
    return {"version": 1, "stage": baseline(a, t, cfg) if legacy else "low", "pending": "",
            "count": 0, "evidence": [], "rules": dict(cfg), "effective_at": 0,
            "reason": "沿用旧关系数值基线；不算新互动证据" if legacy else "新关系从低阶段开始"}


def valid_events(events, revisions):
    invalid = {row.get("event_id") for row in revisions if isinstance(row, dict)}
    return {row["id"]: row for row in events if isinstance(row, dict) and row.get("id") not in invalid}


def advance(old, a, t, cfg, events, revisions, *, event=None, valid_turn=False, now=0, legacy=False):
    """One valid reply counts once. A confirmed event alone is not a chat turn."""
    out = state(old, a, t, cfg, legacy=legacy)
    if out.get("unsupported"):
        return out
    current = out["stage"]
    a, t = number(a), number(t)
    target = ""
    if current == "low" and a >= cfg["medium_enter"]:
        target = "medium"
    elif current == "medium":
        if a < cfg["medium_exit"]:
            target = "low"
        elif a >= cfg["high_enter"] and t >= cfg["trust_enter"]:
            target = "high"
    elif current == "high" and (a < cfg["high_exit"] or t < cfg["trust_exit"]):
        target = "medium"
    active = valid_events(events, revisions)
    if not target:
        out.update(pending="", count=0, evidence=[])
        return out
    if out.get("pending") != target:
        out.update(pending=target, count=0, evidence=[])
    evidence = [key for key in out.get("evidence", []) if key in active]
    rising = {"low": 0, "medium": 1, "high": 2}[target] > {"low": 0, "medium": 1, "high": 2}[current]
    if event and event.get("id") in active:
        if event["kind"] in ({"support", "promise_kept", "repair"} if rising else {"trust_loss"}):
            evidence = list(dict.fromkeys(evidence + [event["id"]]))[-10:]
    out["evidence"] = evidence
    out["count"] = min(cfg["turns"], max(0, number(out.get("count"))) + int(valid_turn))
    if out["count"] >= cfg["turns"] and evidence:
        out.update(stage=target, pending="", count=0, evidence=[], effective_at=now,
                   reason=f"连续 {cfg['turns']} 次有效互动达标，并有{'明确正向反馈' if rising else '用户确认失信'}；阶段平滑调整")
    return out


def feedback(text):
    """Conservative direct feedback only; no LLM labels, attachment or quoted text."""
    if not isinstance(text, str) or not 6 <= len(text.strip()) <= 120:
        return None
    text = text.strip()
    if re.search(r"[<>\[\]{}\"“”`]|加.{0,4}(?:好感|信任)|(?:示例|转发|假设|如果|不信任|不是|并非|密码|验证码|密钥|token|身份证|银行卡|诊断|账号)|\d{7,}", text, re.I):
        return None
    if re.fullmatch(r"(?:谢谢你|多亏你)(?:帮我|帮助我).{2,70}", text):
        return "support"
    return None


def event_id(scope, source_id, kind, quote):
    return hashlib.sha256((scope + '\0' + source_id + '\0' + kind + '\0' + quote).encode()).hexdigest()[:32]


def make_event(scope, source_id, kind, quote, *, now, origin):
    return {"id": event_id(scope, source_id, kind, quote), "kind": kind, "source_message_id": source_id,
            "quote": quote, "ts": now, "origin": origin, "label": KINDS[kind]}
