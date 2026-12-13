"""C3-4A pure offline schema/recipe; not an application authority or sender."""
import hashlib
import json
import re
from urllib.parse import urlsplit
from .local_agent_protocol import canonical, metadata, exact, integer, ID, LocalAgentProtocolError

SESSION = "local-agent-session-v1"
BRIDGE = "local-agent-bridge-v2"
MESSAGE = "local-fixed-chat-v1"
SYSTEM = "Inspect only the fixed synthetic fixture. Never read user files, execute commands, or invent host evidence. One local_read at most; report metadata only."
TASK = "Inspect the fixed synthetic fixture and report verified byte count and cleanup state."
TOOL = {"type": "function", "function": {"name": "local_read", "description": "Read the fixed synthetic fixture once; return metadata only, never file text or a user path.",
        "parameters": {"type": "object", "properties": {}, "required": [], "additionalProperties": False}}}
_TOOL_JSON = canonical(TOOL)
CODES = frozenset(("started", "event", "accepted", "state", "cancelled", "closed", "pending", "denied", "busy", "protocol_denied", "expired", "config_changed",
                   "budget_exhausted", "transport_uncertain", "completed", "model_failed", "arguments_invalid", "withheld", "none", "prepared", "authorized", "settled", "read_verified"))
BINDING = {"runId", "bridgeRef", "bootRef", "generation"}


def fail():
    raise LocalAgentProtocolError("wire_invalid")


def binding(raw):
    return (exact(raw, BINDING) and all(type(raw[k]) is str and ID.fullmatch(raw[k]) for k in BINDING - {"generation"})
            and integer(raw["generation"], 1000000))


def recipient(raw):
    return (exact(raw, {"origin", "model", "revision"}) and type(raw["origin"]) is str and len(raw["origin"]) <= 300
            and type(raw["model"]) is str and re.fullmatch(r"[a-zA-Z0-9._-]{1,80}", raw["model"])
            and type(raw["revision"]) is str and re.fullmatch(r"[a-f0-9]{64}", raw["revision"]))


def configuration(raw):
    canonical(raw)
    if (not exact(raw, {"endpoint", "model", "credentialRevision", "epoch", "policyRevision", "networkRevision", "dailyLimit", "maxOutputTokens"})
            or type(raw["endpoint"]) is not str or len(raw["endpoint"]) > 300
            or not re.fullmatch(r"https?://[a-z0-9.-]+(?::[0-9]{1,5})?(?:/[a-zA-Z0-9/_-]*)?", raw["endpoint"])
            or type(raw["model"]) is not str or not re.fullmatch(r"[a-zA-Z0-9._-]{1,80}", raw["model"])
            or type(raw["credentialRevision"]) is not str or not re.fullmatch(r"[a-f0-9]{64}", raw["credentialRevision"])
            or not integer(raw["epoch"], 1000000)
            or not all(type(raw[k]) is str and re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", raw[k]) for k in ("policyRevision", "networkRevision"))
            or not (raw["dailyLimit"] is None or integer(raw["dailyLimit"], 1000000000))
            or not integer(raw["maxOutputTokens"], 512, 1)):
        fail()
    try:
        url = urlsplit(raw["endpoint"])
        port = url.port
        if (not re.fullmatch(r"[a-z](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z](?:[a-z0-9-]*[a-z0-9])?)*", url.hostname or "")
                or port == 0 or url.username or url.password or url.query or url.fragment):
            fail()
        origin = f"{url.scheme}://{url.hostname}"
        if port is not None and (url.scheme, port) not in (("http", 80), ("https", 443)):
            origin += f":{port}"
    except ValueError:
        fail()
    return {"origin": origin, "model": raw["model"], "revision": hashlib.sha256(canonical(raw).encode()).hexdigest()}


def message(rec, max_output_tokens, phase, view=None):
    if (not recipient(rec) or not integer(max_output_tokens, 512, 1) or phase not in ("initial", "result")
            or (view is not None if phase == "initial" else not metadata(view))):
        fail()
    return {"model": rec["model"], "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": TASK if phase == "initial" else canonical(view)}],
            "tools": [json.loads(_TOOL_JSON)] if phase == "initial" else [], "tool_choice": "auto", "parallel_tool_calls": False,
            "max_tokens": max_output_tokens, "stream": False}


def valid_body(body, rec, phase, expected_output=None):
    try:
        view = json.loads(body["messages"][1]["content"]) if phase == "result" else None
        limit = body["max_tokens"] if expected_output is None else expected_output
        return canonical(body) == canonical(message(rec, limit, phase, view))
    except (ValueError, TypeError, KeyError, IndexError):
        return False


def event(raw):
    canonical(raw)
    if (not exact(raw, {"wireVersion", *BINDING, "eventId", "sequence", "event", "payload"}) or raw["wireVersion"] != BRIDGE
            or not binding({k: raw[k] for k in BINDING}) or type(raw["eventId"]) is not str or not ID.fullmatch(raw["eventId"])
            or not integer(raw["sequence"], 16, 1)):
        fail()
    p, kind = raw["payload"], raw["event"]
    ok = False
    if kind == "prepare":
        ok = (exact(p, {"modelSequence", "messageVersion", "phase", "recipient", "body"}) and integer(p["modelSequence"], 50, 1)
              and p["messageVersion"] == MESSAGE and recipient(p["recipient"]) and valid_body(p["body"], p["recipient"], p["phase"]))
    elif kind == "take":
        ok = exact(p, {"modelSequence", "permitRef"}) and integer(p["modelSequence"], 50, 1) and type(p["permitRef"]) is str and ID.fullmatch(p["permitRef"])
    elif kind == "model_settled":
        ok = (exact(p, {"modelSequence", "permitRef", "outcome", "usageState"}) and integer(p["modelSequence"], 50, 1)
              and type(p["permitRef"]) is str and ID.fullmatch(p["permitRef"]) and p["outcome"] in ("completed", "failed", "withheld")
              and p["usageState"] in ("valid", "invalid", "unknown"))
    elif kind == "tool":
        ok = exact(p, {"tool", "arguments"}) and p["tool"] == "local_read" and exact(p["arguments"], set())
    if not ok or len(canonical(raw).encode()) > 16384:
        fail()
    return raw


def event_reply(raw):
    if (not exact(raw, {"wireVersion", *BINDING, "eventId", "sequence", "code", "payload"}) or raw["wireVersion"] != BRIDGE
            or not binding({k: raw[k] for k in BINDING}) or type(raw["eventId"]) is not str or not ID.fullmatch(raw["eventId"])
            or not integer(raw["sequence"], 16, 1) or type(raw["code"]) is not str or raw["code"] not in CODES):
        fail()
    p = raw["payload"]
    if raw["code"] in ("prepared", "authorized"):
        if not exact(p, {"permitRef"}) or type(p["permitRef"]) is not str or not ID.fullmatch(p["permitRef"]):
            fail()
    elif raw["code"] == "read_verified":
        if not exact(p, {"view"}) or not metadata(p["view"]):
            fail()
    elif not exact(p, set()):
        fail()
    if len(canonical(raw).encode()) > 2048:
        fail()
    return raw


def state(raw):
    return (exact(raw, {"phase", "code", "busy", "pendingEvent", "accepted", "calls", "reads", "requests", "receipts", "outstanding", "sendStarted", "usageValid"})
            and raw["phase"] in ("new", "running", "revoked", "done") and type(raw["code"]) is str and raw["code"] in CODES
            and type(raw["busy"]) is bool and (raw["pendingEvent"] is None or type(raw["pendingEvent"]) is str and ID.fullmatch(raw["pendingEvent"]))
            and type(raw["accepted"]) is bool and all(integer(raw[k], 1 if k == "reads" else 50) for k in ("calls", "reads", "requests", "receipts", "outstanding"))
            and type(raw["sendStarted"]) is bool and type(raw["usageValid"]) is bool)


def session(raw, is_reply=False):
    canonical(raw)
    if (not exact(raw, {"sessionVersion", *BINDING, "operation", "sequence", "payload"} | ({"code"} if is_reply else set()))
            or raw["sessionVersion"] != SESSION or not binding({k: raw[k] for k in BINDING}) or not integer(raw["sequence"], 128, 1)
            or raw["operation"] not in ("start", "next", "respond", "state", "cancel", "close")):
        fail()
    p = raw["payload"]
    if not is_reply:
        if raw["operation"] == "respond":
            if not exact(p, {"reply"}):
                fail()
            event_reply(p["reply"])
        elif raw["operation"] == "state":
            if not exact(p, {"eventId"}) or not (p["eventId"] is None or type(p["eventId"]) is str and ID.fullmatch(p["eventId"])):
                fail()
        elif not exact(p, set()):
            fail()
    else:
        if type(raw["code"]) is not str or raw["code"] not in CODES:
            fail()
        if raw["code"] == "event":
            if not exact(p, {"event"}):
                fail()
            if p["event"] is not None:
                event(p["event"])
        elif raw["code"] in ("state", "closed", "pending"):
            if not state(p):
                fail()
        elif not exact(p, set()):
            fail()
    if len(canonical(raw).encode()) > 16384:
        fail()
    return raw


def decode(raw, is_reply=False):
    try:
        if type(raw) is bytes:
            raw = raw.decode('utf-8', 'strict')
        if type(raw) is not str or len(raw.encode()) > 16384:
            fail()
        value = json.loads(raw)
        if canonical(value) != raw:
            fail()
        return session(value, is_reply)
    except (ValueError, TypeError, UnicodeError, RecursionError):
        fail()
