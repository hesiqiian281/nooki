"""Default-off D2 in-process metadata contract. No app, provider or storage IO.

Constructor ports are trusted, bounded metadata lookups. Aliases and participant
declarations are NOT proof of production coverage or a provider billing limit.
"""
from contextlib import contextmanager
from datetime import date
import math
import re
import threading

PARTICIPANTS = ("qq", "desktop_chat", "computer_assist", "local_candidate", "background_llm", "external_same_account")
MAX_DOMAINS, MAX_REQUESTS = 128, 128
_OWNERS, _OWNER_LOCK = {}, threading.Lock()
_ALIAS = re.compile(r"[a-z][a-z0-9_-]{0,47}\Z")


class DomainBudgetError(ValueError):
    pass


def _integer(value, minimum=0, maximum=1_000_000_000):
    return type(value) is int and minimum <= value <= maximum


def _number(value):
    return type(value) in (int, float) and math.isfinite(value) and value >= 0


def create_domain_owner(*, enabled=False, **ports):
    if type(enabled) is not bool:
        raise DomainBudgetError("enablement_invalid")
    if not enabled:
        return None
    key = (ports.get("account_alias"), ports.get("billing_pool"))
    if not all(type(value) is str and _ALIAS.fullmatch(value) for value in key):
        raise DomainBudgetError("domain_identity_invalid")
    with _OWNER_LOCK:
        if key in _OWNERS:
            raise DomainBudgetError("domain_already_owned")
        if len(_OWNERS) >= MAX_DOMAINS:
            raise DomainBudgetError("domain_capacity")
        _OWNERS[key] = None  # construction failure/GC/close cannot reset this domain
    owner = _Owner(**ports)  # never execute constructor ports under the global registry lock
    with _OWNER_LOCK:
        _OWNERS[key] = owner
    return owner


class _Ticket:
    __slots__ = ()


class _Owner:
    def __init__(self, *, account_alias, billing_pool, participants, policy, initial_used, initial_unknown,
                 bound_lookup, receipt_lookup, clock):
        if (type(participants) is not tuple or any(type(role) is not str or role not in PARTICIPANTS for role in participants)
                or len(set(participants)) != len(participants)
                or not _integer(initial_used) or type(initial_unknown) is not bool
                or not all(callable(port) for port in (policy, bound_lookup, receipt_lookup, clock))):
            raise DomainBudgetError("domain_ports_invalid")
        self._policy, self._bounds, self._receipts, self._clock = policy, bound_lookup, receipt_lookup, clock
        self._lock, self._inside = threading.RLock(), False
        self._rows, self._attempts, self._receipt_ids = {}, set(), set()
        self._committed, self._held, self._external_unknown = initial_used, 0, initial_unknown
        self._closed, self._reason, self._last = False, "", 0
        self._participants = frozenset(participants)
        self._pin = self._read_policy()
        self._guard()

    def _read_policy(self):
        try:
            value = self._policy()
            if (type(value) is not dict or set(value) != {"usageDay", "configuredLimit", "revision"}
                    or type(value["usageDay"]) is not str or date.fromisoformat(value["usageDay"]).isoformat() != value["usageDay"]
                    or not _integer(value["configuredLimit"]) or type(value["revision"]) is not str
                    or not _ALIAS.fullmatch(value["revision"])):
                raise ValueError()
            return dict(value)
        except Exception:
            raise DomainBudgetError("domain_policy_unavailable") from None

    def _stop(self, reason):
        if not self._closed:
            self._closed, self._reason = True, reason

    def _guard(self):
        if self._closed:
            raise DomainBudgetError(self._reason)
        try:
            now = self._clock()
            if not _number(now) or now < self._last:
                raise DomainBudgetError("domain_clock_invalid")
            if self._read_policy() != self._pin:
                raise DomainBudgetError("domain_policy_changed")
            after = self._clock()
            if not _number(after) or after < now:
                raise DomainBudgetError("domain_clock_invalid")
            self._last = after
            return after
        except DomainBudgetError as error:
            self._stop(str(error))
            raise
        except Exception:
            self._stop("domain_clock_invalid")
            raise DomainBudgetError("domain_clock_invalid") from None

    @contextmanager
    def _transaction(self):
        with self._lock:
            if self._inside:
                raise DomainBudgetError("domain_reentrant")
            self._inside = True
            try:
                yield
            finally:
                self._inside = False

    def _unknown(self):
        return self._external_unknown or any(row["state"] == "unknown" for row in self._rows.values())

    def reserve(self, *, parent, request, participant, bound, output_cap, deadline):
        with self._transaction():
            now = self._guard()
            if self._participants != frozenset(PARTICIPANTS):
                raise DomainBudgetError("domain_coverage_incomplete")
            if self._unknown():
                raise DomainBudgetError("domain_usage_unknown")
            if (type(parent) is not object or type(request) is not object or type(bound) is not object
                    or type(participant) is not str or participant not in self._participants
                    or not _integer(output_cap, 1, 32768) or not _number(deadline) or not now < deadline <= now + 30000):
                raise DomainBudgetError("domain_request_invalid")
            key = (parent, request)
            if key in self._attempts:
                raise DomainBudgetError("domain_request_replayed")
            if len(self._attempts) >= MAX_REQUESTS:
                raise DomainBudgetError("domain_request_capacity")
            self._attempts.add(key)
            try:
                value = self._bounds(bound)
                if (type(value) is not dict or set(value) != {"parent", "request", "participant", "inputTokensUpperBound", "outputTokensUpperBound", "revision"}
                        or value["parent"] is not parent or value["request"] is not request or value["participant"] != participant
                        or value["revision"] != self._pin["revision"] or not _integer(value["inputTokensUpperBound"])
                        or not _integer(value["outputTokensUpperBound"], 1, 32768) or value["outputTokensUpperBound"] != output_cap):
                    raise ValueError()
                input_cap = value["inputTokensUpperBound"]
            except Exception:
                raise DomainBudgetError("domain_bound_unavailable") from None
            if self._guard() >= deadline:
                raise DomainBudgetError("domain_expired")
            amount = input_cap + output_cap
            limit = self._pin["configuredLimit"]
            if amount > 1_000_000_000 or limit and self._committed + self._held + amount > limit:
                raise DomainBudgetError("domain_exhausted")
            ticket = _Ticket()
            self._rows[ticket] = {"state": "reserved", "amount": amount, "input": input_cap, "output": output_cap,
                                  "deadline": deadline, "day": self._pin["usageDay"]}
            self._held += amount  # same critical section as check; no await or send here
            return ticket

    def _owned(self, ticket):
        if type(ticket) is not _Ticket or ticket not in self._rows:
            raise DomainBudgetError("domain_ticket_denied")
        return self._rows[ticket]

    def dispatch(self, ticket):
        with self._transaction():
            row = self._owned(ticket)
            now = self._guard()
            if self._unknown():
                raise DomainBudgetError("domain_usage_unknown")
            if row["state"] != "reserved":
                raise DomainBudgetError("domain_dispatch_denied")
            if now >= row["deadline"]:
                row["state"] = "expired"
                self._held -= row["amount"]
                raise DomainBudgetError("domain_expired")
            row["state"] = "dispatched"  # before sender entry; uncertain entry keeps full hold

    def cancel(self, ticket):
        with self._transaction():
            row = self._owned(ticket)
            if row["state"] == "reserved":
                row["state"] = "cancelled"
                self._held -= row["amount"]
            elif row["state"] == "dispatched":
                row["state"] = "unknown"
            return row["state"]

    def settle(self, ticket, receipt):
        with self._transaction():
            row = self._owned(ticket)
            if row["state"] not in {"dispatched", "unknown"}:
                raise DomainBudgetError("domain_settlement_denied")
            try:
                self._guard()
            except DomainBudgetError:
                pass  # late receipts still belong to the original pinned day/domain
            try:
                if type(receipt) is not object:
                    raise ValueError()
                value = self._receipts(receipt)
                if (type(value) is not dict or set(value) != {"ticket", "receiptId", "promptTokens", "completionTokens", "totalTokens"}
                        or value["ticket"] is not ticket or type(value["receiptId"]) is not object
                        or not all(_integer(value[k]) for k in ("promptTokens", "completionTokens", "totalTokens"))
                        or value["promptTokens"] + value["completionTokens"] != value["totalTokens"]):
                    raise ValueError()
            except Exception:
                row["state"] = "unknown"
                raise DomainBudgetError("domain_receipt_unavailable") from None
            if value["receiptId"] in self._receipt_ids:
                row["state"] = "unknown"
                raise DomainBudgetError("domain_receipt_replayed")
            self._receipt_ids.add(value["receiptId"])
            self._held -= row["amount"]
            self._committed += value["totalTokens"]
            row["state"] = "settled"
            if value["promptTokens"] > row["input"] or value["completionTokens"] > row["output"]:
                row["state"] = "bound_breached"
                self._stop("domain_bound_breached")
                raise DomainBudgetError("domain_bound_breached")
            return {"committedTokens": value["totalTokens"], "usageDay": row["day"]}

    def close(self):
        with self._transaction():
            self._stop("domain_closed")
            for row in self._rows.values():
                if row["state"] == "reserved":
                    row["state"] = "cancelled"
                    self._held -= row["amount"]
                elif row["state"] == "dispatched":
                    row["state"] = "unknown"
            return self.snapshot()

    def snapshot(self):
        with self._lock:
            return {"scope": "in_process_offline", "closed": self._closed, "code": self._reason or "ready",
                "usageDay": self._pin["usageDay"], "configuredLimit": self._pin["configuredLimit"],
                "committedTokens": self._committed, "reservedTokens": self._held, "usageUnknown": self._unknown(),
                "attempts": len(self._attempts), "reservations": len(self._rows),
                "coverageDeclaredComplete": self._participants == frozenset(PARTICIPANTS),
                "globalHardLimitGuaranteed": False, "durable": False, "crossProcessCoordinated": False,
                "cleanupPending": any(row["state"] in {"dispatched", "unknown"} for row in self._rows.values())}
