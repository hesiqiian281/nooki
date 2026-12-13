"""Pure candidate budget-port/message schema. Validation is not host authority."""
import copy
import hashlib
import json
import re
from urllib.parse import urlsplit

VERSION = "local-agent-budget-port-v1"
MESSAGE = "local-fixed-chat-v1"
MAX_SAFE = 9007199254740991
ID = re.compile(r"[a-f0-9]{48}\Z")
SYSTEM = "Inspect only the fixed synthetic fixture. Never read user files, execute commands, or invent host evidence. One local_read at most; report metadata only."
TASK = "Inspect the fixed synthetic fixture and report verified byte count and cleanup state."
_TOOL = '{"type":"function","function":{"name":"local_read","description":"Read the fixed synthetic fixture once; return metadata only, never file text or a user path.","parameters":{"type":"object","properties":{},"required":[],"additionalProperties":false}}}'
_VIEW = '{"status":"read_verified","byteCount":439,"truncated":false}'


class PortError(ValueError):
    pass


def exact(value, keys):
    return type(value) is dict and set(value) == set(keys)


def integer(value, maximum=MAX_SAFE, minimum=0):
    return type(value) is int and minimum <= value <= maximum


def canonical(value):
    count = 0

    def visit(v, depth=0):
        nonlocal count
        count += 1
        if count > 512 or depth > 12:
            raise PortError("protocol_denied")
        if v is None or type(v) is bool:
            return
        if type(v) is int and abs(v) <= MAX_SAFE:
            return
        if type(v) is str:
            v.encode("utf-8", errors="strict")
            return
        if type(v) is list:
            for x in v:
                visit(x, depth + 1)
            return
        if type(v) is dict and all(type(k) is str for k in v):
            for k, x in v.items():
                k.encode("utf-8", errors="strict")
                visit(x, depth + 1)
            return
        raise PortError("protocol_denied")

    try:
        visit(value)
        raw = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
        if len(raw.encode("utf-8")) > 16384:
            raise PortError("protocol_denied")
        return raw
    except (ValueError, TypeError, UnicodeError, RecursionError) as error:
        raise PortError("protocol_denied") from error


def configuration(raw):
    canonical(raw)
    if (not exact(raw, {"endpoint", "model", "credentialRevision", "epoch", "policyRevision", "networkRevision", "dailyLimit", "maxOutputTokens"})
            or type(raw["endpoint"]) is not str or len(raw["endpoint"]) > 300
            or not re.fullmatch(r"https://[a-z](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z](?:[a-z0-9-]*[a-z0-9])?)*(?:/[a-zA-Z0-9/_-]*)?", raw["endpoint"])
            or type(raw["model"]) is not str or not re.fullmatch(r"[a-zA-Z0-9._-]{1,80}", raw["model"])
            or type(raw["credentialRevision"]) is not str or not re.fullmatch(r"[a-f0-9]{64}", raw["credentialRevision"])
            or not integer(raw["epoch"], 1000000)
            or not all(type(raw[k]) is str and re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", raw[k]) for k in ("policyRevision", "networkRevision"))
            or not (raw["dailyLimit"] is None or integer(raw["dailyLimit"], 1000000000))
            or not integer(raw["maxOutputTokens"], 512, 1)):
        raise PortError("configuration_invalid")
    url = urlsplit(raw["endpoint"])
    return {"origin": "https://" + url.netloc, "model": raw["model"], "revision": hashlib.sha256(canonical(raw).encode()).hexdigest()}


def message(recipient, output, phase):
    if phase not in {"initial", "result"}:
        raise PortError("message_denied")
    return {"model": recipient["model"], "messages": [{"role": "system", "content": SYSTEM},
        {"role": "user", "content": TASK if phase == "initial" else canonical(json.loads(_VIEW))}],
        "tools": [json.loads(_TOOL)] if phase == "initial" else [], "tool_choice": "auto",
        "parallel_tool_calls": False, "max_tokens": output, "stream": False}


def binding(value):
    return (exact(value, {"runId", "bootRef", "generation"})
            and all(type(value[k]) is str and ID.fullmatch(value[k]) for k in ("runId", "bootRef"))
            and integer(value["generation"], 1000000))


def _unique(pairs):
    out = {}
    for key, value in pairs:
        if key in out:
            raise PortError("protocol_denied")
        out[key] = value
    return out


def decode(raw):
    try:
        if type(raw) is not str or len(raw.encode()) > 16384:
            raise PortError("protocol_denied")
        frame = json.loads(raw, object_pairs_hook=_unique, parse_constant=lambda _: None)
        if canonical(frame) != raw or not exact(frame, {"portVersion", "runId", "bootRef", "generation", "sequence", "operation", "payload"}):
            raise PortError("protocol_denied")
        if (frame["portVersion"] != VERSION or not binding({k: frame[k] for k in ("runId", "bootRef", "generation")})
                or not integer(frame["sequence"], 512, 1)):
            raise PortError("protocol_denied")
        op, payload = frame["operation"], frame["payload"]
        keys = {"execute": {"callId", "phase", "messageVersion", "recipient", "body", "expiresAtMs", "remainingMs"},
                "state": {"callId"}, "cancel": set(), "close": set()}
        if type(op) is not str or op not in keys or not exact(payload, keys[op]):
            raise PortError("protocol_denied")
        if op in {"execute", "state"} and (type(payload["callId"]) is not str or not ID.fullmatch(payload["callId"])):
            raise PortError("protocol_denied")
        return copy.deepcopy(frame)
    except (ValueError, TypeError, UnicodeError, KeyError) as error:
        raise PortError("protocol_denied") from error
