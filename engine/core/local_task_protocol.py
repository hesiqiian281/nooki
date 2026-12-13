"""Offline-only L0 local-task contract. Not connected to the production tool broker."""

from __future__ import annotations

import copy
import json
import math
import re
import secrets
import threading
import time
from pathlib import Path

from . import local_task_handlers


CONTRACT = json.loads(Path(__file__).with_name("local_task_contract.json").read_text(encoding="utf-8"))
_REQUEST_KEYS = {"contractVersion", "taskRef", "scopeRef", "rootRef", "rootVersion",
                 "recipientVersion", "requestId", "capability", "arguments"}
_TOKEN_RE = re.compile(r"^[a-f0-9]{32}$")
_VERSION_RE = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")
_NAME_RE = re.compile(r"^local_[a-z][a-z0-9_]{0,47}$")
_MAX_SAFE_INTEGER = 2**53 - 1


def _plain_dict(value):
    return isinstance(value, dict) and all(isinstance(key, str) for key in value)


def _exact(value, keys):
    return _plain_dict(value) and set(value) == set(keys)


def _finite_number(value):
    if type(value) not in (int, float):
        return False
    try:
        return math.isfinite(value)
    except (OverflowError, ValueError):
        return False


def _clock_value(provider):
    try:
        value = provider()
        if _finite_number(value):
            return value
    except Exception:
        pass
    raise ValueError("scope_invalid")


def normalize_capability_descriptor(raw):
    if (not _exact(raw, {"name", "domain", "effect", "evidence", "authorization", "parameters"})
            or not isinstance(raw["name"], str) or not _NAME_RE.fullmatch(raw["name"])
            or raw["domain"] not in CONTRACT["metadata"]["domain"]
            or raw["effect"] not in CONTRACT["metadata"]["effect"]
            or raw["evidence"] not in CONTRACT["metadata"]["evidence"]
            or raw["authorization"] not in CONTRACT["metadata"]["authorization"]):
        return None
    schema = raw["parameters"]
    if (not _exact(schema, {"type", "properties", "required", "additionalProperties"})
            or schema["type"] != "object" or schema["additionalProperties"] is not False
            or not _plain_dict(schema["properties"]) or not isinstance(schema["required"], list)
            or len(schema["properties"]) > 32 or len(schema["required"]) > 32):
        return None
    properties = {}
    for name, field in schema["properties"].items():
        if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,63}", name) or not _plain_dict(field):
            return None
        if field.get("type") == "string":
            if (not _exact(field, {"type", "minLength", "maxLength"})
                    or type(field["minLength"]) is not int or type(field["maxLength"]) is not int
                    or field["minLength"] < 0 or field["maxLength"] < field["minLength"]
                    or field["maxLength"] > 4096):
                return None
            properties[name] = dict(field)
        elif field.get("type") == "integer":
            if (not _exact(field, {"type", "minimum", "maximum"})
                    or type(field["minimum"]) is not int or type(field["maximum"]) is not int
                    or field["maximum"] < field["minimum"]
                    or abs(field["minimum"]) > _MAX_SAFE_INTEGER or abs(field["maximum"]) > _MAX_SAFE_INTEGER):
                return None
            properties[name] = dict(field)
        elif field.get("type") == "boolean":
            if not _exact(field, {"type"}):
                return None
            properties[name] = dict(field)
        else:
            return None
    if (any(not isinstance(name, str) or name not in properties for name in schema["required"])
            or len(set(schema["required"])) != len(schema["required"])):
        return None
    return {"name": raw["name"], "domain": raw["domain"], "effect": raw["effect"],
            "evidence": raw["evidence"], "authorization": raw["authorization"],
            "parameters": {"type": "object", "properties": properties,
                           "required": list(schema["required"]), "additionalProperties": False}}


def validate_arguments(descriptor, args):
    capability = normalize_capability_descriptor(descriptor)
    if not capability or not _plain_dict(args):
        return False
    schema = capability["parameters"]
    if any(key not in schema["properties"] for key in args) or any(key not in args for key in schema["required"]):
        return False
    for key, value in args.items():
        rule = schema["properties"][key]
        if rule["type"] == "string":
            if not isinstance(value, str):
                return False
            try:
                # Preserve the existing JS v0 bound (UTF-16 code units), never widen it.
                length = len(str.encode(value, "utf-16-le")) // 2
            except UnicodeError:
                return False
            if length < rule["minLength"] or length > rule["maxLength"]:
                return False
        if rule["type"] == "integer" and (type(value) is not int
                or value < rule["minimum"] or value > rule["maximum"]):
            return False
        if rule["type"] == "boolean" and type(value) is not bool:
            return False
    try:
        size = len(json.dumps(args, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8"))
    except (TypeError, ValueError):
        return False
    return size <= CONTRACT["limits"]["maxPayloadBytes"]


def get_advertised_capabilities():
    # Production manifest remains explicitly disabled and empty in L0.
    if CONTRACT.get("enabled") is not True or not isinstance(CONTRACT.get("capabilities"), list):
        return []
    normalized = [normalize_capability_descriptor(item) for item in CONTRACT["capabilities"]]
    return normalized if all(normalized) else []


def _fixed_handlers(descriptors):
    """Handlers only ever come from local_task_handlers.py (design 1 C / 2 row 4)."""
    fixed = local_task_handlers.HANDLERS
    if not _plain_dict(fixed):
        raise ValueError("scope_invalid")
    advertised = {item["name"] for item in descriptors}
    handlers = {name: handler for name, handler in fixed.items() if name in advertised}
    # An implementation the manifest never advertises is a wiring error rather than a
    # pending one, so it must fail at construction instead of being silently dropped.
    if len(handlers) != len(fixed):
        raise ValueError("scope_invalid")
    return handlers


class LocalTaskScope:
    def __init__(self, *, root_version, recipient_version, expires_at_ms, call_budget=1,
                 now_ms=None, token_factory=None, capabilities=None, handlers=None, synthetic_test_only=False):
        self._now = (lambda: time.time() * 1000) if now_ms is None else now_ms
        self._token_factory = (lambda: secrets.token_hex(16)) if token_factory is None else token_factory
        if not callable(self._now) or not callable(self._token_factory):
            raise ValueError("scope_invalid")
        now = _clock_value(self._now)
        if (not _finite_number(expires_at_ms) or expires_at_ms <= now
                or expires_at_ms > now + CONTRACT["limits"]["maxLifetimeMs"]
                or type(call_budget) is not int or not 1 <= call_budget <= CONTRACT["limits"]["maxCalls"]
                or not isinstance(root_version, str) or not _VERSION_RE.fullmatch(root_version)
                or not isinstance(recipient_version, str) or not _VERSION_RE.fullmatch(recipient_version)):
            raise ValueError("scope_invalid")
        # DP-3-C: a synthetic scope must not survive the manifest being switched on.
        if synthetic_test_only is True and CONTRACT.get("enabled") is True:
            raise ValueError("scope_invalid")
        if synthetic_test_only is True:
            descriptors = capabilities
            handlers = handlers
        else:
            # A real scope takes handlers from the packaged module only, so a caller-supplied
            # table is a wiring error rather than an override (design 2.1 item 1).
            if capabilities is not None or handlers is not None:
                raise ValueError("scope_invalid")
            descriptors = get_advertised_capabilities()
            handlers = _fixed_handlers(descriptors)
        if not isinstance(descriptors, list) or not _plain_dict(handlers):
            raise ValueError("scope_invalid")
        self._capabilities = {}
        for item in descriptors:
            descriptor = normalize_capability_descriptor(item)
            if (not descriptor or descriptor["name"] in self._capabilities
                    or (synthetic_test_only is True and descriptor["evidence"] != "synthetic-record")):
                raise ValueError("scope_invalid")
            self._capabilities[descriptor["name"]] = descriptor
        if any(name not in self._capabilities or not callable(handler) for name, handler in handlers.items()):
            raise ValueError("scope_invalid")
        self._handlers = dict(handlers)
        refs = [self._token_factory() for _ in range(3)]
        if (any(not isinstance(ref, str) or not _TOKEN_RE.fullmatch(ref) for ref in refs)
                or len(set(refs)) != len(refs)):
            raise ValueError("scope_invalid")
        self.task_ref, self.scope_ref, self.root_ref = refs
        self.root_version = root_version
        self.recipient_version = recipient_version
        self.expires_at_ms = expires_at_ms
        self.call_budget = call_budget
        self.used_calls = 0
        self._seen = set()
        self._cancelled = False
        self._closed = False
        self._clock_invalid = False
        self._lock = threading.Lock()
        self._synthetic_test_only = synthetic_test_only is True

    def snapshot(self):
        with self._lock:
            return {"contractVersion": CONTRACT["contractVersion"], "taskRef": self.task_ref,
                    "scopeRef": self.scope_ref, "rootRef": self.root_ref, "rootVersion": self.root_version,
                    "recipientVersion": self.recipient_version, "expiresAtMs": self.expires_at_ms,
                    "callBudget": self.call_budget, "usedCalls": self.used_calls,
                    "remainingCalls": max(0, self.call_budget - self.used_calls)}

    def cancel(self):
        with self._lock:
            self._cancelled = True

    def close(self):
        with self._lock:
            self._closed = True

    def advertised_capabilities(self):
        with self._lock:
            return sorted(name for name in self._handlers if name in self._capabilities) if self._synthetic_test_only else [item["name"] for item in get_advertised_capabilities()]

    def _status(self):
        """Called with the scope lock held; an invalid clock never revives a scope."""
        if self._cancelled:
            return "scope_cancelled"
        if self._closed:
            return "scope_closed"
        if self._clock_invalid:
            return "scope_invalid"
        try:
            now = _clock_value(self._now)
        except ValueError:
            self._clock_invalid = True
            return "scope_invalid"
        return "scope_expired" if now >= self.expires_at_ms else None

    def dispatch(self, request):
        with self._lock:
            unavailable = self._status()
            if unavailable:
                return {"ok": False, "code": unavailable}
            if (not _exact(request, _REQUEST_KEYS) or request.get("contractVersion") != CONTRACT["contractVersion"]
                    or any(not isinstance(request.get(key), str) or not _TOKEN_RE.fullmatch(request[key])
                           for key in ("taskRef", "scopeRef", "rootRef"))
                    or not isinstance(request.get("requestId"), str)
                    or not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", request["requestId"])
                    or not isinstance(request.get("capability"), str)):
                return {"ok": False, "code": "request_invalid"}
            if (request["taskRef"] != self.task_ref or request["scopeRef"] != self.scope_ref
                    or request["rootRef"] != self.root_ref or request["rootVersion"] != self.root_version
                    or request["recipientVersion"] != self.recipient_version):
                return {"ok": False, "code": "scope_mismatch"}
            if request["requestId"] in self._seen:
                return {"ok": False, "code": "request_replayed"}
            descriptor = self._capabilities.get(request["capability"])
            handler = self._handlers.get(request["capability"])
            if not descriptor or not callable(handler):
                return {"ok": False, "code": "capability_unavailable"}
            if not validate_arguments(descriptor, request["arguments"]):
                return {"ok": False, "code": "arguments_invalid"}
            if self.used_calls >= self.call_budget:
                return {"ok": False, "code": "budget_exhausted"}
            self._seen.add(request["requestId"])
            self.used_calls += 1
        try:
            output = handler(copy.deepcopy(request["arguments"]))
            with self._lock:
                unavailable = self._status()
                if unavailable:
                    return {"ok": False, "code": unavailable}
            try:
                serialized = json.dumps(output, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
                payload = serialized.encode("utf-8")
            except (TypeError, ValueError, RecursionError):
                return {"ok": False, "code": "host_result_invalid"}
            if len(payload) > CONTRACT["limits"]["maxPayloadBytes"]:
                return {"ok": False, "code": "host_result_invalid"}
            with self._lock:
                unavailable = self._status()
                if unavailable:
                    return {"ok": False, "code": unavailable}
            # The receipt crosses a process boundary, so JSON is its real shape: JS hands
            # back JSON.parse(serialized) (desktop/local-task-scope.contract.js:106).
            # Handing back the raw object instead made {"t": (1, 2)} a tuple here and an
            # Array there, i.e. two shapes for one receipt.
            return {"ok": True, "code": "synthetic_completed" if self._synthetic_test_only else "completed",
                    "evidence": {"kind": descriptor["evidence"], "reference": request["requestId"]},
                    "output": json.loads(serialized),
                    "remainingCalls": max(0, self.call_budget - self.used_calls)}
        except Exception:
            return {"ok": False, "code": "host_failed"}
