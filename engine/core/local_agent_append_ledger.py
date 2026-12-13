"""Default-off bounded append-ledger CONTRACT. Trusted ports, no path opener.

No production durability/identity/anti-rollback authority, provider, original
budget construction, migration or automatic truncation/reinitialization.
Settlement requires explicit v2 enablement; v1 files are never auto-upgraded.
"""
from contextlib import contextmanager
from datetime import date
import hashlib
import json
import re
import struct
import threading

from .local_agent_domain_budget import PARTICIPANTS

MAX_BYTES, MAX_FRAME, MAX_RECORDS, MAX_ATTEMPTS = 262144, 2048, 256, 64
ZERO = "0"*64
_ID = re.compile(r"[a-f0-9]{48}\Z")
_HASH = re.compile(r"[a-f0-9]{64}\Z")
_BINDING = {"domainId", "epoch", "usageDay", "configuredLimit", "initialUsed", "revision"}
_IDENTITY = {"store", "anchor", "owner", "boot", "domainId", "epoch", "active", "closed"}
_PROGRESS = {"proof", "store", "anchor", "owner", "boot", "domainId", "epoch", "mode", "sequence", "digest"}


class AppendLedgerError(ValueError):
    pass


def _int(v, minimum=0, maximum=9_007_199_254_740_991):
    return type(v) is int and minimum <= v <= maximum


def _exact(v, keys):
    return type(v) is dict and set(v) == keys


def _same(v, pin):
    return _exact(v, set(pin)) and all(type(v[k]) is type(x) and v[k] == x for k, x in pin.items())


def _id(v):
    return type(v) is str and _ID.fullmatch(v) is not None


def _canonical(v):
    return json.dumps(v, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False).encode("ascii")


def _pairs(pairs):
    value = {}
    for key, item in pairs:
        if key in value:
            raise AppendLedgerError("append_duplicate_key")
        value[key] = item
    return value


def _invalid_constant(_):
    raise AppendLedgerError("append_json_invalid")


def _frame(event):
    raw = _canonical(event)
    if len(raw) > MAX_FRAME:
        raise AppendLedgerError("append_frame_capacity")
    return struct.pack(">I", len(raw))+raw+hashlib.sha256(raw).digest()


def open_append_ledger(*, enabled=False, **ports):
    if type(enabled) is not bool:
        raise AppendLedgerError("enablement_invalid")
    if not enabled:
        return None
    try:
        return _Ledger(**ports)
    except TypeError:
        raise AppendLedgerError("append_ports_invalid") from None


class _Ticket:
    __slots__ = ()


class _Ledger:
    def __init__(self, *, mode, binding, proof, identity_lookup, policy_lookup, continuity_lookup,
                 read_bytes, append_at, flush, advance_progress, close_port, closed_lookup, clock_ms,
                 settlement_enabled=False):
        if (type(mode) is not str or mode not in {"create", "recover"} or type(proof) is not object
                or not _exact(binding, _BINDING) or not _id(binding["domainId"]) or not _int(binding["epoch"], 1)
                or not _int(binding["configuredLimit"], maximum=10**9) or not _int(binding["initialUsed"], maximum=10**9)
                or type(binding["revision"]) is not str or not re.fullmatch(r"[a-z][a-z0-9_-]{0,47}", binding["revision"])
                or type(binding["usageDay"]) is not str
                or not all(callable(p) for p in (identity_lookup, policy_lookup, continuity_lookup,
                    read_bytes, append_at, flush, advance_progress, close_port, closed_lookup, clock_ms))):
            raise AppendLedgerError("append_ports_invalid")
        try:
            if date.fromisoformat(binding["usageDay"]).isoformat() != binding["usageDay"]:
                raise ValueError()
        except ValueError:
            raise AppendLedgerError("append_policy_invalid") from None
        if type(settlement_enabled) is not bool:
            raise AppendLedgerError("append_settlement_enablement_invalid")
        self._settlement = settlement_enabled
        self._version = 2 if settlement_enabled else 1
        self._binding, self._proof, self._mode = dict(binding), proof, mode
        self._identity, self._policy, self._continuity = identity_lookup, policy_lookup, continuity_lookup
        self._read, self._append, self._flush, self._advance = read_bytes, append_at, flush, advance_progress
        self._close, self._closed_source, self._clock = close_port, closed_lookup, clock_ms
        self._thread, self._lock, self._inside = threading.get_ident(), threading.RLock(), False
        self._data, self._seq, self._digest, self._last_stamp, self._last_clock = b"", 0, ZERO, 0, 0
        self._rows, self._tickets, self._unknown = {}, {}, set()
        self._reason, self._uncertain_hold, self._uncertain = "", 0, False
        self._closed = self._close_attempted = self._close_verified = False
        try:
            self._pin = self._identity()
            if (not _exact(self._pin, _IDENTITY) or any(type(self._pin[k]) is not object for k in ("store", "anchor", "owner", "boot"))
                    or not _id(self._pin["domainId"]) or self._pin["domainId"] != binding["domainId"] or type(self._pin["epoch"]) is not int
                    or self._pin["epoch"] != binding["epoch"] or self._pin["active"] is not True or self._pin["closed"] is not False):
                raise ValueError()
            self._pin = dict(self._pin)
            self._progress_pin = {k:self._pin[k] for k in ("store", "anchor", "owner", "boot", "domainId", "epoch")}
            self._progress_pin.update(proof=proof, mode=mode)
            raw = self._read()
            if type(raw) is not bytes or len(raw) > MAX_BYTES:
                raise ValueError()
            if mode == "create":
                if raw:
                    raise ValueError()
                self._guard(b"", 0, ZERO)
                self._commit("genesis", self._binding)
            else:
                if not raw:
                    raise ValueError()
                seq, digest, rows, stamp = self._decode(raw)
                self._guard(raw, seq, digest)
                if self._now() < stamp:
                    raise ValueError()
                self._data, self._seq, self._digest, self._rows, self._last_stamp = raw, seq, digest, rows, stamp
                self._unknown = {k for k, r in rows.items() if r["state"] in {"dispatched", "unknown"}}
        except Exception:
            # Opening/failed construction does not transfer a caller-owned port.
            # The caller must close its original resource; no implicit handle retry.
            raise AppendLedgerError("append_open_unproven") from None

    @contextmanager
    def _transaction(self):
        if threading.get_ident() != self._thread:
            raise AppendLedgerError("append_thread_denied")
        with self._lock:
            if self._inside:
                raise AppendLedgerError("append_reentrant")
            self._inside = True
            try:
                yield
            finally:
                self._inside = False

    def _now(self):
        try:
            now = self._clock()
            if not _int(now, self._last_clock):
                raise ValueError()
        except Exception:
            self._reason = "append_clock_invalid"
            raise AppendLedgerError(self._reason) from None
        self._last_clock = now
        return now

    def _progress(self, seq, digest):
        value = self._continuity(self._proof)
        if not _exact(value, _PROGRESS) or not _same(value, self._progress_pin | dict(sequence=seq, digest=digest)):
            raise AppendLedgerError("append_progress_unproven")

    def _guard(self, data, seq, digest):
        raw = self._read()
        if (not _same(self._identity(), self._pin) or not _same(self._policy(), self._binding)
                or type(raw) is not bytes or raw != data):
            raise AppendLedgerError("append_source_changed")
        self._progress(seq, digest)
        raw = self._read()
        if (not _same(self._identity(), self._pin) or not _same(self._policy(), self._binding)
                or type(raw) is not bytes or raw != data):
            raise AppendLedgerError("append_source_changed")
        self._progress(seq, digest)
        self._now()

    def _live(self):
        if self._closed or self._reason:
            raise AppendLedgerError(self._reason or "append_closed")
        try:
            self._guard(self._data, self._seq, self._digest)
        except Exception:
            self._reason = "append_source_unavailable"
            raise AppendLedgerError(self._reason) from None

    def _decode(self, raw):
        if type(raw) is not bytes or len(raw) > MAX_BYTES:
            raise AppendLedgerError("append_corrupt")
        offset, seq, digest, stamp, rows = 0, 0, ZERO, 0, {}
        while offset < len(raw):
            if seq >= MAX_RECORDS or offset+4 > len(raw):
                raise AppendLedgerError("append_corrupt")
            size = struct.unpack(">I", raw[offset:offset+4])[0]
            end = offset+4+size
            if not 1 <= size <= MAX_FRAME or end+32 > len(raw):
                raise AppendLedgerError("append_corrupt")
            payload = raw[offset+4:end]
            hashed = hashlib.sha256(payload).digest()
            event = json.loads(payload, object_pairs_hook=_pairs, parse_constant=_invalid_constant)
            if (raw[end:end+32] != hashed or _canonical(event) != payload
                    or not _exact(event, {"v", "seq", "prev", "atMs", "op", "body"})
                    or type(event["v"]) is not int or event["v"] != self._version or not _int(event["seq"], 1)
                    or event["seq"] != seq+1 or type(event["prev"]) is not str or event["prev"] != digest
                    or not _int(event["atMs"], stamp)):
                raise AppendLedgerError("append_corrupt")
            op, body, stamp = event["op"], event["body"], event["atMs"]
            if seq == 0:
                if op != "genesis" or not _same(body, self._binding):
                    raise AppendLedgerError("append_binding_denied")
            elif op == "reserve":
                keys = {"parent", "attempt", "participant", "input", "output", "expiresAtMs", "day"}
                if self._settlement:
                    keys.add("requestHash")
                if (not _exact(body, keys)
                        or not _id(body["parent"]) or not _id(body["attempt"]) or body["attempt"] in rows
                        or len(rows) >= MAX_ATTEMPTS or type(body["participant"]) is not str or body["participant"] not in PARTICIPANTS
                        or not _int(body["input"], maximum=10**9) or not _int(body["output"], 1, 32768)
                        or not _int(body["expiresAtMs"], stamp+1, stamp+30000)
                        or type(body["day"]) is not str or body["day"] != self._binding["usageDay"]
                        or self._settlement and (type(body["requestHash"]) is not str or not _HASH.fullmatch(body["requestHash"]))):
                    raise AppendLedgerError("append_reservation_invalid")
                hold = self._hold(rows)
                limit = self._binding["configuredLimit"]
                if limit and self._committed(rows)+hold+body["input"]+body["output"] > limit:
                    raise AppendLedgerError("append_limit_invalid")
                rows[body["attempt"]] = dict(body, state="reserved")
            elif op in {"dispatch", "cancel"}:
                if not _exact(body, {"parent", "attempt"}) or not _id(body["parent"]) or not _id(body["attempt"]):
                    raise AppendLedgerError("append_transition_invalid")
                r = rows.get(body["attempt"])
                if r is None or r["parent"] != body["parent"] or r["state"] != "reserved" or stamp >= r["expiresAtMs"]:
                    raise AppendLedgerError("append_transition_invalid")
                r["state"] = "dispatched" if op == "dispatch" else "cancelled"
            elif op == "unknown" and self._settlement:
                if not _exact(body, {"parent", "attempt"}):
                    raise AppendLedgerError("append_transition_invalid")
                r = rows.get(body["attempt"])
                if r is None or r["parent"] != body["parent"] or r["state"] != "dispatched":
                    raise AppendLedgerError("append_transition_invalid")
                r["state"] = "unknown"
            elif op == "settle" and self._settlement:
                if not _exact(body, {"parent", "attempt", "requestHash", "day", "receiptId", "prompt", "completion", "total"}):
                    raise AppendLedgerError("append_receipt_invalid")
                r = rows.get(body["attempt"])
                if (r is None or r["state"] != "dispatched" or r["parent"] != body["parent"]
                        or type(body["requestHash"]) is not str or body["requestHash"] != r["requestHash"]
                        or type(body["day"]) is not str or body["day"] != r["day"]
                        or type(body["receiptId"]) is not str or not _HASH.fullmatch(body["receiptId"])
                        or any(row.get("receiptId") == body["receiptId"] for row in rows.values())
                        or not _int(body["prompt"], maximum=r["input"])
                        or not _int(body["completion"], maximum=r["output"])
                        or not _int(body["total"], body["prompt"]+body["completion"], body["prompt"]+body["completion"])
                        or stamp >= r["expiresAtMs"]):
                    raise AppendLedgerError("append_receipt_invalid")
                r.update(state="settled", receiptId=body["receiptId"], prompt=body["prompt"],
                    completion=body["completion"], total=body["total"])
            else:
                raise AppendLedgerError("append_operation_invalid")
            seq, digest, offset = seq+1, hashed.hex(), end+32
        return seq, digest, rows, stamp

    def _hold(self, rows=None):
        return sum(r["input"]+r["output"] for r in (self._rows if rows is None else rows).values()
                   if r["state"] not in {"cancelled", "settled"})

    def _committed(self, rows=None):
        return self._binding["initialUsed"]+sum(r["total"] for r in (self._rows if rows is None else rows).values()
                                               if r["state"] == "settled")

    def _commit(self, op, body):
        event = dict(v=self._version, seq=self._seq+1, prev=self._digest, atMs=self._now(), op=op, body=body)
        frame = _frame(event)
        new_data = self._data+frame
        if self._seq >= MAX_RECORDS or len(new_data) > MAX_BYTES:
            raise AppendLedgerError("append_capacity")
        seq, digest, rows, stamp = self._decode(new_data)
        try:
            self._guard(self._data, self._seq, self._digest)
        except Exception:
            self._reason = "append_source_unavailable"
            raise AppendLedgerError(self._reason) from None
        self._uncertain_hold = max(self._hold(), self._hold(rows))
        stage = "append_write_uncertain"
        try:
            written = self._append(len(self._data), frame)
            if type(written) is not int or written != len(frame):
                raise ValueError()
            stage = "append_flush_uncertain"
            if self._flush() is not None:
                raise ValueError()
            self._guard(new_data, self._seq, self._digest)
            stage = "append_progress_uncertain"
            if self._advance(self._proof, self._seq, self._digest, seq, digest) is not None:
                raise ValueError()
            stage = "append_postcheck_uncertain"
            self._guard(new_data, seq, digest)
            self._data, self._seq, self._digest, self._rows, self._last_stamp = new_data, seq, digest, rows, stamp
            self._uncertain_hold = 0
        except Exception:
            self._reason, self._uncertain = stage, True
            raise AppendLedgerError(stage) from None

    def reserve(self, *, parent_id, attempt_id, participant, input_bound, output_cap, expires_at_ms, request_hash=None):
        with self._transaction():
            self._live()
            now = self._now()
            if (not _id(parent_id) or not _id(attempt_id) or type(participant) is not str or participant not in PARTICIPANTS
                    or not _int(input_bound, maximum=10**9) or not _int(output_cap, 1, 32768)
                    or not _int(expires_at_ms, now+1, now+30000)
                    or self._settlement and (type(request_hash) is not str or not _HASH.fullmatch(request_hash))
                    or not self._settlement and request_hash is not None):
                raise AppendLedgerError("append_request_invalid")
            body = dict(parent=parent_id, attempt=attempt_id, participant=participant, input=input_bound,
                        output=output_cap, expiresAtMs=expires_at_ms, day=self._binding["usageDay"])
            if self._settlement:
                body["requestHash"] = request_hash
            if attempt_id in self._rows:
                raise AppendLedgerError("append_attempt_replayed")
            if self._unknown:
                raise AppendLedgerError("append_usage_unknown")
            if len(self._rows) >= MAX_ATTEMPTS:
                raise AppendLedgerError("append_capacity")
            limit = self._binding["configuredLimit"]
            if limit and self._committed()+self._hold()+input_bound+output_cap > limit:
                raise AppendLedgerError("append_exhausted")
            self._commit("reserve", body)
            if self._now() >= expires_at_ms:
                self._reason, self._uncertain = "append_expired_after_commit", True
                raise AppendLedgerError(self._reason)
            ticket = _Ticket(); self._tickets[ticket] = attempt_id
            return ticket

    def _change(self, ticket, op):
        with self._transaction():
            self._live()
            if type(ticket) is not _Ticket or ticket not in self._tickets:
                raise AppendLedgerError("append_ticket_denied")
            attempt = self._tickets[ticket]; r = self._rows[attempt]
            if op == "cancel" and r["state"] == "cancelled":
                return {"code": "cancelled"}
            if op == "cancel" and r["state"] == "dispatched":
                if self._settlement:
                    self._commit("unknown", dict(parent=r["parent"], attempt=attempt))
                self._unknown.add(attempt)
                return {"code": "unknown"}
            if op == "cancel" and r["state"] == "unknown":
                return {"code": "unknown"}
            if r["state"] != "reserved" or self._now() >= r["expiresAtMs"] or op == "dispatch" and self._unknown:
                raise AppendLedgerError("append_action_denied")
            self._commit(op, dict(parent=r["parent"], attempt=attempt))
            if op == "dispatch" and self._now() >= r["expiresAtMs"]:
                self._unknown.add(attempt); self._reason = "append_expired_after_commit"
                raise AppendLedgerError(self._reason)
            return {"code": "intent_recorded" if op == "dispatch" else "cancelled"}

    def dispatch(self, ticket):
        return self._change(ticket, "dispatch")

    def cancel(self, ticket):
        return self._change(ticket, "cancel")

    def settle(self, ticket, *, request_hash, usage_day, receipt_id, prompt_tokens, completion_tokens, total_tokens):
        """Host-only original-ticket settlement; no provider/user JSON authority."""
        with self._transaction():
            self._live()
            if not self._settlement or type(ticket) is not _Ticket or ticket not in self._tickets:
                raise AppendLedgerError("append_settlement_denied")
            attempt = self._tickets[ticket]; r = self._rows[attempt]
            if (type(request_hash) is not str or request_hash != r["requestHash"]
                    or type(usage_day) is not str or usage_day != r["day"]
                    or type(receipt_id) is not str or not _HASH.fullmatch(receipt_id)
                    or not _int(prompt_tokens, maximum=r["input"]) or not _int(completion_tokens, maximum=r["output"])
                    or not _int(total_tokens, prompt_tokens+completion_tokens, prompt_tokens+completion_tokens)):
                raise AppendLedgerError("append_receipt_invalid")
            receipt = dict(receiptId=receipt_id, prompt=prompt_tokens, completion=completion_tokens, total=total_tokens)
            if r["state"] == "settled":
                if not all(r[key] == value for key, value in receipt.items()):
                    raise AppendLedgerError("append_receipt_conflict")
                return {"code":"already_settled", "chargedTokens":r["total"]}
            if r["state"] != "dispatched" or attempt in self._unknown or self._now() >= r["expiresAtMs"]:
                raise AppendLedgerError("append_settlement_denied")
            self._commit("settle", dict(parent=r["parent"], attempt=attempt, requestHash=request_hash,
                day=usage_day, **receipt))
            if self._now() >= r["expiresAtMs"]:
                self._reason = "append_settlement_ack_late"
                raise AppendLedgerError(self._reason)
            return {"code":"settled", "chargedTokens":total_tokens}

    def close(self):
        with self._transaction():
            if self._close_attempted:
                return self._close_verified
            self._closed, self._close_attempted = True, True
            self._unknown.update(k for k, r in self._rows.items() if r["state"] == "dispatched")
            try:
                self._close_verified = self._close() is None and self._closed_source() is True
            except Exception:
                self._close_verified = False
            return self._close_verified

    def snapshot(self):
        with self._transaction():
            return dict(scope="offline_append_ledger_contract", sequence=self._seq, digest=self._digest,
                committedTokens=self._committed(), reservedTokens=max(self._hold(), self._uncertain_hold),
                formatVersion=self._version, settledAttempts=sum(r["state"] == "settled" for r in self._rows.values()),
                attempts=len(self._rows), usageUnknown=bool(self._unknown) or self._uncertain,
                closed=self._closed, reason=self._reason, cleanupPending=self._close_attempted and not self._close_verified,
                productionReady=False, productionPathVerified=False, globalHardLimitGuaranteed=False)
