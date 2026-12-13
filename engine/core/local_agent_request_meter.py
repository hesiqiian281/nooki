"""Default-off complete-request metering for ONE OWNED SYNTHETIC profile.

The reference model defines one input token per canonical UTF-8 JSON byte plus
the four-byte OWN1 frame. This is an exact bound for that test protocol ONLY,
not a tokenizer/template claim about DeepSeek/OpenAI or any real provider.
No provider, configuration/secret reader, new budget or store opener. Optional
v2 settlement charges a host-observed receipt once; cancel/loss never refunds
a dispatched request. Production profiles are deliberately unsupported.
"""
import hashlib
import json
import threading
import weakref

from . import local_agent_runtime_contract as wire
from .computer_run_budget import ComputerRunBudget, RUNNING
from .local_agent_append_ledger import _Ledger

PROFILE = "owned-byte-json-v1"
MODEL = "owned-byte-model-v1"
_BODY = {"model", "messages", "tools", "tool_choice", "parallel_tool_calls", "max_tokens", "stream"}
_BOUND = weakref.WeakKeyDictionary()


class RequestMeterError(ValueError):
    pass


def _measure(body):
    try:
        raw = wire.canonical(body).encode("utf-8")
        if (not wire.exact(body, _BODY) or body["model"] != MODEL or type(body["model"]) is not str
                or not wire.integer(body["max_tokens"], 32768, 1) or body["stream"] is not False
                or body["parallel_tool_calls"] is not False or body["tool_choice"] != "auto"
                or type(body["messages"]) is not list or not 1 <= len(body["messages"]) <= 32
                or any(not wire.exact(message, {"role", "content"})
                    or type(message["role"]) is not str or message["role"] not in {"system", "user", "assistant"}
                    or type(message["content"]) is not str for message in body["messages"])
                or type(body["tools"]) is not list or len(body["tools"]) > 8
                or any(type(tool) is not dict for tool in body["tools"])):
            raise ValueError()
        return raw, len(b"OWN1"+raw), hashlib.sha256(raw).hexdigest()
    except Exception:
        raise RequestMeterError("meter_request_unproven") from None


def create_request_meter(*, enabled=False, profile=None, budget=None, binding=None,
                         ledger=None, clock_ms=None, settlement_enabled=False):
    if type(enabled) is not bool:
        raise RequestMeterError("enablement_invalid")
    if not enabled:
        return None
    if (type(profile) is not str or profile != PROFILE or type(budget) is not ComputerRunBudget
            or budget.outcome != RUNNING or not wire.binding(binding) or type(ledger) is not _Ledger
            or not callable(clock_ms) or budget in _BOUND or type(settlement_enabled) is not bool
            or ledger._settlement is not settlement_enabled):
        raise RequestMeterError("meter_profile_or_parent_unavailable")
    meter = _Meter(budget, binding, ledger, clock_ms, settlement_enabled)
    _BOUND[budget] = weakref.ref(meter)  # weak value avoids retaining the original budget forever
    return meter


def validate_parent_meter(meter, budget, binding):
    """Trusted registration/admission check; no budget or source binding is minted."""
    if meter is None:
        if budget in _BOUND:
            raise RequestMeterError("meter_required")
        return None
    def valid():
        return (type(meter) is _Meter and meter._budget is budget and wire.binding(binding) and meter._binding == binding
            and _BOUND.get(budget, lambda:None)() is meter and meter._guard_source is None and not meter._stop
            and meter._thread == threading.get_ident() and budget.outcome == RUNNING
            and meter._expected == budget.requests
            and meter._limits == (budget.max_requests, budget.max_output_tokens, budget.reported_total_limit))
    if not valid():
        raise RequestMeterError("meter_parent_binding_denied")
    try:
        meter._ledger._live()  # read original source; never opens/replaces a store
    except Exception:
        raise RequestMeterError("meter_source_unavailable") from None
    if not valid():  # source callbacks can revoke/change the original parent
        raise RequestMeterError("meter_parent_binding_denied")
    return meter


def bind_service_meter(meter, budget, binding, guard):
    if meter is None:
        return validate_parent_meter(None, budget, binding)
    validate_parent_meter(meter, budget, binding)
    if not callable(guard):
        raise RequestMeterError("meter_service_binding_denied")
    meter._guard_source = guard
    return meter


class _Claim:
    __slots__ = ()


class _Meter:
    def __init__(self, budget, binding, ledger, clock, settlement):
        self._budget, self._binding, self._ledger, self._clock = budget, dict(binding), ledger, clock
        self._limits = budget.max_requests, budget.max_output_tokens, budget.reported_total_limit
        self._expected, self._thread, self._last = budget.requests, threading.get_ident(), 0
        self._guard_source, self._stop, self._cleanup_failed = None, "", False
        self._rows, self._call_ids = {}, set()
        self._settlement, self._day = settlement, ledger._binding["usageDay"]

    def __repr__(self):
        return "<private synthetic request meter>"

    def _now(self):
        try:
            now = self._clock()
            if not wire.integer(now, minimum=self._last):
                raise ValueError()
            self._last = now
            return now
        except Exception:
            self._stop = self._stop or "meter_clock_unavailable"
            raise RequestMeterError(self._stop) from None

    def _guard(self):
        try:
            if (threading.get_ident() != self._thread or self._stop or self._guard_source is None
                    or self._budget.outcome != RUNNING or self._budget.requests != self._expected
                    or self._limits != (self._budget.max_requests, self._budget.max_output_tokens, self._budget.reported_total_limit)
                    or self._guard_source() is not True or self._stop):
                raise ValueError()
            self._budget.check_tokens()
            self._now()
        except Exception:
            self._stop = self._stop or "meter_parent_unavailable"
            raise RequestMeterError(self._stop) from None

    def _row(self, claim):
        if type(claim) is not _Claim or claim not in self._rows:
            raise RequestMeterError("meter_claim_denied")
        return self._rows[claim]

    def prepare(self, body, call_id, *, expires_at_ms):
        self._guard()
        if (type(call_id) is not str or not wire.ID.fullmatch(call_id) or call_id in self._call_ids
                or len(self._rows) >= 2 or not wire.integer(expires_at_ms, self._now()+30000, self._now()+1)
                or self._budget.snapshot()["modelCallsOutstanding"]):
            raise RequestMeterError("meter_request_denied")
        raw, bound, digest = _measure(body)
        if body["max_tokens"] != self._budget.max_output_tokens:
            raise RequestMeterError("meter_output_changed")
        claim = _Claim()
        attempt = hashlib.sha256(wire.canonical(self._binding).encode()+call_id.encode()+digest.encode()).hexdigest()[:48]
        row = dict(raw=raw, bound=bound, digest=digest, output=body["max_tokens"], expires=expires_at_ms,
            ticket=None, number=None, dispatched=False, intent_confirmed=False, finished=False, unknown=False,
            send_taken=False, receipt=None, receipt_source=None, receipt_pin=None, receipt_id=None, charged=0)
        self._rows[claim] = row; self._call_ids.add(call_id)
        try:
            self._guard()
            row["ticket"] = self._ledger.reserve(parent_id=self._binding["runId"], attempt_id=attempt,
                participant="local_candidate", input_bound=bound, output_cap=row["output"], expires_at_ms=expires_at_ms,
                **({"request_hash":digest} if self._settlement else {}))
            self._guard()
            if self._now() >= expires_at_ms:
                raise ValueError()
            return claim
        except Exception:
            self._stop = self._stop or "meter_reservation_unavailable"
            # A failed/ACK-lost reserve may have written; no guessed cancellation/refund.
            row["unknown"] = True
            raise RequestMeterError(self._stop) from None

    def bind_reservation(self, claim, number):
        row = self._row(claim)
        if (row["number"] is not None or type(number) is not int or number != self._expected+1
                or self._budget.requests != number or row["finished"]):
            raise RequestMeterError("meter_original_reservation_denied")
        row["number"], self._expected = number, number
        self._guard()

    def before_dispatch(self, claim, number, body):
        row = self._row(claim)
        try:
            self._guard()
            raw, bound, digest = _measure(body)
            if (type(number) is not int or row["number"] != number or row["dispatched"] or row["finished"]
                    or (raw, bound, digest) != (row["raw"], row["bound"], row["digest"])
                    or self._now() >= row["expires"]):
                raise ValueError()
            # Mark attempted first; lost intent ACK cannot authorize retry/refund.
            row["dispatched"] = True
            if self._ledger.dispatch(row["ticket"]) != {"code": "intent_recorded"}:
                raise ValueError()
            row["intent_confirmed"] = True
            self._guard()
            if self._now() >= row["expires"]:
                raise ValueError()
            self.dispatch_body(claim, number, body)  # source IO may have changed the request
        except Exception:
            row["unknown"] = row["dispatched"]
            self._stop = self._stop or "meter_dispatch_unproven"
            raise RequestMeterError(self._stop) from None

    def dispatch_body(self, claim, number, body):
        """Last body check, with no source callback/await; return the pinned copy."""
        row = self._row(claim)
        try:
            if (threading.get_ident() != self._thread or self._stop or type(number) is not int
                    or row["number"] != number or not row["intent_confirmed"] or row["finished"]
                    or _measure(body) != (row["raw"], row["bound"], row["digest"])):
                raise ValueError()
            return json.loads(row["raw"])
        except Exception:
            self._stop = self._stop or "meter_dispatch_unproven"
            raise RequestMeterError(self._stop) from None

    def observe_usage(self, claim, response):
        row = self._row(claim)
        try:
            self._guard()
            usage = response.get("usage") if type(response) is dict else None
            if (not row["dispatched"] or row["finished"] or type(usage) is not dict
                    or any(not wire.integer(usage.get(key)) for key in ("prompt_tokens", "completion_tokens", "total_tokens"))
                    or usage["prompt_tokens"] > row["bound"] or usage["completion_tokens"] > row["output"]
                    or usage["total_tokens"] < usage["prompt_tokens"]+usage["completion_tokens"]):
                raise ValueError()
            if self._settlement:
                source = self._budget._receipts.get(row["number"])
                pin = {key:usage[key] for key in ("prompt_tokens", "completion_tokens", "total_tokens")}
                if (not row["send_taken"] or row["receipt"] is not None or type(source) is not dict
                        or set(source) != set(pin) or any(type(source[key]) is not int or source[key] != value for key, value in pin.items())
                        or self._now() >= row["expires"]):
                    raise ValueError()
                row["receipt"], row["receipt_source"], row["receipt_pin"] = object(), source, dict(pin)
                row["receipt_id"] = hashlib.sha256(wire.canonical(dict(binding=self._binding,
                    request=row["number"], bodyHash=row["digest"], day=self._day, usage=pin)).encode()).hexdigest()
        except Exception:
            self._stop = self._stop or "meter_usage_outside_bound"
            raise RequestMeterError(self._stop) from None

    def take_send(self, claim, number, body):
        row = self._row(claim)
        pinned = self.dispatch_body(claim, number, body)
        if row["send_taken"]:
            self._stop = self._stop or "meter_send_reused"
            raise RequestMeterError(self._stop)
        row["send_taken"] = True  # reserve the only attempt BEFORE invoking an injected sender
        return pinned

    def _settle(self, row):
        self._guard()
        source = self._budget._receipts.get(row["number"])
        if (row["receipt"] is None or source is not row["receipt_source"]
                or any(type(source[key]) is not int or source[key] != value for key, value in row["receipt_pin"].items())
                or self._now() >= row["expires"]):
            raise RequestMeterError("meter_receipt_unproven")
        p = row["receipt_pin"]
        result = self._ledger.settle(row["ticket"], request_hash=row["digest"], usage_day=self._day,
            receipt_id=row["receipt_id"], prompt_tokens=p["prompt_tokens"], completion_tokens=p["completion_tokens"], total_tokens=p["total_tokens"])
        if result not in ({"code":"settled", "chargedTokens":p["total_tokens"]},
                          {"code":"already_settled", "chargedTokens":p["total_tokens"]}):
            raise RequestMeterError("meter_settlement_unproven")
        row["charged"] = p["total_tokens"]

    def retain_sender_cleanup_failure(self, claim):
        """An original sender ended without proven IO cleanup; never release its owner.

        Only the private original dispatched claim can report this. Mark its
        existing hold unknown once, then make service finalization fail closed.
        No new attempt, budget, refund or retry is created here.
        """
        row = self._row(claim)
        if not row["send_taken"] or not row["dispatched"] or row["finished"]:
            raise RequestMeterError("meter_claim_denied")
        try:
            self.finish(claim, completed=False)
        finally:
            self._cleanup_failed = True
            self._stop = self._stop or "meter_cleanup_pending"

    def finish(self, claim, *, completed):
        row = self._row(claim)
        if type(completed) is not bool:
            raise RequestMeterError("meter_completion_invalid")
        if self._cleanup_failed:
            raise RequestMeterError("meter_cleanup_pending")
        if row["finished"]:
            return
        try:
            if self._settlement and completed:
                if self._stop or self._now() >= row["expires"]:
                    completed = False
                else:
                    self._settle(row)
            if row["dispatched"] and not row["intent_confirmed"]:
                row["unknown"] = True  # no cancel after an unconfirmed intent attempt
            elif row["ticket"] is not None and (not row["dispatched"] or not completed):
                result = self._ledger.cancel(row["ticket"])
                if result != {"code": "unknown" if row["dispatched"] else "cancelled"}:
                    raise ValueError()
                row["unknown"] = row["dispatched"]
            row["finished"] = True
        except Exception:
            self._cleanup_failed, row["unknown"] = True, True
            self._stop = self._stop or ("meter_settlement_unproven" if self._settlement else "meter_cleanup_pending")
            raise RequestMeterError(self._stop) from None

    def revoke(self):
        self._stop = self._stop or "meter_revoked"

    def snapshot(self):
        return dict(scope="owned_synthetic_request_meter", profile=PROFILE, model=MODEL,
            settlementEnabled=self._settlement, usageDay=self._day, chargedTokens=sum(row["charged"] for row in self._rows.values()),
            requests=len(self._rows), reason=self._stop, cleanupPending=self._cleanup_failed,
            boundTokens=sum(row["bound"]+row["output"] for row in self._rows.values()),
            reservationUnknown=any(row["unknown"] for row in self._rows.values()),
            requestsMetadata=[dict(bodyHash=row["digest"], serializedBytes=len(row["raw"]), inputBound=row["bound"],
                outputCap=row["output"], number=row["number"], dispatched=row["dispatched"], finished=row["finished"],
                sendTaken=row["send_taken"], chargedTokens=row["charged"])
                for row in self._rows.values()],
            productionMeteringVerified=False, productionReady=False, globalHardLimitGuaranteed=False)
