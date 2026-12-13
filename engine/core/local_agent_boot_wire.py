"""Authenticated private channel codec. No sockets/config/model imports."""
import hashlib
import hmac
import json

from . import local_agent_runtime_contract as wire

VERSION = "local-agent-private-boot-v1"


def resident_boot(raw):
    """Separate private bootstrap; never accepted by the old one-parent boot."""
    try:
        value = json.loads(raw, object_pairs_hook=wire._unique)
        if (wire.canonical(value) != raw or not wire.exact(value, {"version", "port", "bootRef", "key"})
                or value["version"] != "local-agent-resident-boot-v1" or not wire.integer(value["port"], 65535, 1)
                or type(value["bootRef"]) is not str or not wire.ID.fullmatch(value["bootRef"])
                or type(value["key"]) is not str or len(value["key"]) != 64):
            raise ValueError()
        key = bytes.fromhex(value["key"])
        if len(key) != 32 or key.hex() != value["key"]:
            raise ValueError()
        return value["port"], value["bootRef"], key
    except Exception:
        raise wire.PortError("private_resident_boot_denied") from None


def root_boot(raw):
    """Explicit dynamic-root boot; never accepted by the pre-created mode."""
    try:
        value = json.loads(raw, object_pairs_hook=wire._unique)
        if wire.canonical(value) != raw or value.get('version') != 'local-agent-root-boot-v1':
            raise ValueError()
        value['version'] = 'local-agent-resident-boot-v1'
        return resident_boot(wire.canonical(value))
    except Exception:
        raise wire.PortError('private_root_boot_denied') from None


def boot(raw):
    try:
        value = json.loads(raw, object_pairs_hook=wire._unique)
        if (wire.canonical(value) != raw or not wire.exact(value, {"version", "port", "bootRef", "key", "parentProof"})
                or value["version"] != VERSION or not wire.integer(value["port"], 65535, 1)
                or type(value["bootRef"]) is not str or not wire.ID.fullmatch(value["bootRef"])
                or type(value["key"]) is not str or len(value["key"]) != 64):
            raise ValueError()
        key = bytes.fromhex(value["key"])
        if len(key) != 32 or key.hex() != value["key"]:
            raise ValueError()
        from .local_agent_acceptance import _decode
        claim = _decode(value["parentProof"], key, value["bootRef"])
        return value["port"], value["bootRef"], key, claim
    except Exception:
        raise wire.PortError("private_boot_denied") from None


class Codec:
    def __init__(self, key, boot_ref, direction):
        if (type(key) is not bytes or len(key) != 32 or direction not in {"main", "backend"}
                or type(boot_ref) is not str or not wire.ID.fullmatch(boot_ref)):
            raise wire.PortError("private_codec_denied")
        self._key, self._boot, self._direction = key, boot_ref, direction
        self._sent = self._received = 0

    def encode(self, kind, payload):
        if self._sent >= 1024:
            raise wire.PortError("private_channel_limit")
        self._sent += 1
        frame = {"version": VERSION, "bootRef": self._boot, "direction": self._direction,
                 "sequence": self._sent, "kind": kind, "payload": payload}
        mac = hmac.new(self._key, (VERSION + "\n" + wire.canonical(frame)).encode(), hashlib.sha256).hexdigest()
        return wire.canonical({"frame": frame, "mac": mac})

    def decode(self, raw):
        try:
            value = json.loads(raw, object_pairs_hook=wire._unique)
            if wire.canonical(value) != raw or not wire.exact(value, {"frame", "mac"}):
                raise ValueError()
            f = value["frame"]
            if (not wire.exact(f, {"version", "bootRef", "direction", "sequence", "kind", "payload"})
                    or f["version"] != VERSION or f["bootRef"] != self._boot
                    or f["direction"] != ("backend" if self._direction == "main" else "main")
                    or not wire.integer(f["sequence"], 1024, 1) or f["sequence"] != self._received + 1
                    or type(value["mac"]) is not str or len(value["mac"]) != 64):
                raise ValueError()
            mac = hmac.new(self._key, (VERSION + "\n" + wire.canonical(f)).encode(), hashlib.sha256).hexdigest()
            if not hmac.compare_digest(mac, value["mac"]):
                raise ValueError()
            self._received += 1
            return f
        except Exception:
            raise wire.PortError("private_frame_denied") from None
