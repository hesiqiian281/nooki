"""Bounded, domain-separated metadata codec; not parent or peer authority."""
import hashlib
import hmac
import json
import re
from . import local_agent_runtime_contract as wire

VERSION, MAX_FRAME, MAX_SEQUENCE = "local-agent-domain-broker-v1", 8192, 64
_ID = re.compile(r"[a-f0-9]{48}\Z")


class BrokerError(ValueError):
    pass


def identifier(value):
    return type(value) is str and _ID.fullmatch(value) is not None


def _parse(raw):
    try:
        if type(raw) is not str or len(raw.encode("utf-8")) > MAX_FRAME:
            raise ValueError()
        value = json.loads(raw, object_pairs_hook=wire._unique)
        if wire.canonical(value) != raw or type(value) is not dict or set(value) != {"frame", "mac"}:
            raise ValueError()
        return value
    except Exception:
        raise BrokerError("broker_frame_denied") from None


def peek_session(raw):
    value = _parse(raw)
    frame = value["frame"]
    if type(frame) is not dict or not identifier(frame.get("session")):
        raise BrokerError("broker_frame_denied")
    return frame["session"]  # routing only; caller MUST still authenticate


class Codec:
    def __init__(self, key, session, direction):
        if type(key) is not bytes or len(key) != 32 or not identifier(session) or direction not in ("broker", "caller"):
            raise BrokerError("broker_codec_denied")
        self._key, self._session, self._direction = key, session, direction
        self._sent = self._received = 0
        self._failed = False

    def encode(self, kind, payload):
        if self._failed or self._sent >= MAX_SEQUENCE:
            raise BrokerError("broker_channel_closed")
        try:
            if kind not in ("hello", "ready", "request", "reply") or type(payload) is not dict:
                raise ValueError()
            frame = dict(version=VERSION, session=self._session, direction=self._direction,
                sequence=self._sent+1, kind=kind, payload=payload)
            mac = hmac.new(self._key, (VERSION+"\n"+wire.canonical(frame)).encode(), hashlib.sha256).hexdigest()
            raw = wire.canonical(dict(frame=frame, mac=mac))
            if len(raw.encode("utf-8")) > MAX_FRAME:
                raise ValueError()
            self._sent += 1
            return raw
        except Exception:
            self._failed = True
            raise BrokerError("broker_frame_denied") from None

    def decode(self, raw):
        if self._failed:
            raise BrokerError("broker_channel_closed")
        try:
            value = _parse(raw)
            f, mac = value["frame"], value["mac"]
            if (type(f) is not dict or set(f) != {"version","session","direction","sequence","kind","payload"}
                    or f["version"] != VERSION or f["session"] != self._session
                    or f["direction"] != ("caller" if self._direction == "broker" else "broker")
                    or type(f["sequence"]) is not int or not 1 <= f["sequence"] <= MAX_SEQUENCE
                    or f["sequence"] != self._received+1 or f["kind"] not in ("hello","ready","request","reply")
                    or type(f["payload"]) is not dict or type(mac) is not str or len(mac) != 64):
                raise ValueError()
            expected = hmac.new(self._key, (VERSION+"\n"+wire.canonical(f)).encode(), hashlib.sha256).hexdigest()
            if not hmac.compare_digest(mac, expected):
                raise ValueError()
            self._received += 1
            return f
        except Exception:
            self._failed = True
            raise BrokerError("broker_frame_denied") from None
