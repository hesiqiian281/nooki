"""Standalone canonical metadata transport. Shape validation is never host authorization."""
import json
import re

VERSION = "local-agent-bridge-v1"
FIXED_TASK = "检查固定合成夹具，只返回读取字节数、核验及清理状态。"
MAX_REQUEST = 16384
MAX_REPLY = 2048
MAX_SAFE = 9007199254740991
ID = re.compile(r"[a-f0-9]{48}\Z")
HEADER = {"wireVersion", "kind", "runId", "bridgeRef", "requestId", "sequence", "generation"}
OPERATIONS = {"model_permit", "model_settled", "tool_proposal", "cancel", "state"}
CODES = frozenset(("none", "reserved", "completed", "closed", "cancelled", "expired", "config_changed",
    "parent_invalid", "parent_denied", "recipient_denied", "budget_exhausted", "clock_invalid", "busy",
    "already_used", "arguments_invalid", "audit_failed", "cleanup_failed", "result_invalid", "host_failed",
    "withheld", "model_failed", "wire_invalid", "transport_uncertain", "scope_cancelled", "scope_closed",
    "scope_expired", "scope_invalid", "request_invalid", "scope_mismatch", "request_replayed",
    "capability_unavailable", "host_result_invalid"))


class LocalAgentProtocolError(ValueError):
    def __init__(self, code="wire_invalid"):
        if code not in CODES:
            code = "wire_invalid"
        self.code = code
        super().__init__(code)


def exact(value, keys):
    return type(value) is dict and set(value) == set(keys)


def integer(value, maximum=MAX_SAFE, minimum=0):
    return type(value) is int and minimum <= value <= maximum


def _tree(value, depth=0, count=None):
    if count is None:
        count = [0]
    count[0] += 1
    if depth > 12 or count[0] > 512:
        raise LocalAgentProtocolError()
    if value is None or type(value) is bool:
        return
    if type(value) is int and abs(value) <= MAX_SAFE:
        return
    if type(value) is str:
        value.encode("utf-8", "strict")
        return
    if type(value) is list:
        for item in value:
            _tree(item, depth + 1, count)
        return
    if type(value) is dict:
        for key, item in value.items():
            if type(key) is not str:
                raise LocalAgentProtocolError()
            _tree(key, depth + 1, count)
            _tree(item, depth + 1, count)
        return
    raise LocalAgentProtocolError()


def canonical(value):
    try:
        _tree(value)
        return json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(",", ":"))
    except (TypeError, ValueError, UnicodeError, RecursionError) as error:
        raise LocalAgentProtocolError() from error


def metadata(value):
    return (exact(value, {"status", "byteCount", "truncated"}) and value["status"] == "read_verified"
            and integer(value["byteCount"], 8192) and value["truncated"] is False)


def _content(value):
    if value == FIXED_TASK:
        return True
    if type(value) is not str:
        return False
    try:
        decoded = json.loads(value)
        return metadata(decoded) and canonical(decoded) == value
    except (ValueError, TypeError):
        return False


def validate(frame):
    try:
        canonical(frame)
        if type(frame) is not dict or not HEADER <= set(frame) or frame["wireVersion"] != VERSION:
            raise LocalAgentProtocolError()
        if not all(type(frame[key]) is str and ID.fullmatch(frame[key]) for key in ("runId", "bridgeRef", "requestId")):
            raise LocalAgentProtocolError()
        if not integer(frame["sequence"], 1000000, 1) or not integer(frame["generation"], 1000000):
            raise LocalAgentProtocolError()
        kind = frame["kind"]
        extra = {
            "model_permit": {"modelSequence", "snapshotVersion"},
            "model_settled": {"modelSequence", "permitRef", "outcome"},
            "tool_proposal": {"tool", "arguments"}, "cancel": {"reason"}, "state": set(),
            "reply": {"operation", "code", "payload"},
        }
        if type(kind) is not str or kind not in extra or set(frame) != HEADER | extra[kind]:
            raise LocalAgentProtocolError()
        if kind == "model_permit":
            good = integer(frame["modelSequence"], 50, 1) and frame["snapshotVersion"] in ("fixed-task-v1", "read-metadata-v1")
        elif kind == "model_settled":
            good = (integer(frame["modelSequence"], 50, 1) and type(frame["permitRef"]) is str and ID.fullmatch(frame["permitRef"])
                    and frame["outcome"] in ("completed", "model_failed", "withheld"))
        elif kind == "tool_proposal":
            good = frame["tool"] == "local_read" and exact(frame["arguments"], set())
        elif kind == "cancel":
            good = frame["reason"] in ("cancelled", "expired", "config_changed")
        elif kind == "state":
            good = True
        else:
            op, code, payload = frame["operation"], frame["code"], frame["payload"]
            good = type(op) is str and op in OPERATIONS and type(code) is str and code in CODES
            if good and op == "model_permit" and code == "reserved":
                good = (exact(payload, {"permitRef", "content", "remainingMs", "expiresAtMs"})
                        and type(payload["permitRef"]) is str and ID.fullmatch(payload["permitRef"])
                        and _content(payload["content"]) and integer(payload["remainingMs"], 600000, 1)
                        and integer(payload["expiresAtMs"], minimum=1))
            elif good and op == "tool_proposal" and code == "completed":
                good = exact(payload, {"view", "stepConsumed"}) and metadata(payload["view"]) and payload["stepConsumed"] is True
            elif good and op in ("state", "cancel") and code == "none":
                good = (exact(payload, {"phase", "reads", "models", "cleanup"})
                        and payload["phase"] in ("ready", "stopped", "cleanup_pending", "closed")
                        and integer(payload["reads"], 1) and integer(payload["models"], 2)
                        and payload["cleanup"] in ("complete", "pending", "failed"))
            else:
                good = good and exact(payload, set()) and code not in ("none", "reserved")
        if not good:
            raise LocalAgentProtocolError()
        maximum = MAX_REPLY if kind == "reply" else MAX_REQUEST
        if len(canonical(frame).encode("utf-8")) > maximum:
            raise LocalAgentProtocolError()
        return frame
    except (KeyError, TypeError, UnicodeError) as error:
        raise LocalAgentProtocolError() from error


def encode(frame):
    return canonical(validate(frame)).encode("utf-8")


def decode(raw):
    try:
        if type(raw) is bytes:
            if len(raw) > MAX_REQUEST:
                raise LocalAgentProtocolError()
            raw = raw.decode("utf-8", "strict")
        if type(raw) is not str or len(raw.encode("utf-8")) > MAX_REQUEST:
            raise LocalAgentProtocolError()
        result = json.loads(raw, parse_constant=lambda _: (_ for _ in ()).throw(LocalAgentProtocolError()))
        if canonical(result) != raw:
            raise LocalAgentProtocolError()
        return validate(result)
    except (ValueError, TypeError, UnicodeError, RecursionError) as error:
        raise LocalAgentProtocolError() from error
