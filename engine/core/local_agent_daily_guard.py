"""Default-off read-only daily snapshot. NOT a global reservation or billing ledger.

Only a trusted synthetic/source port supplies metadata. No usage.json, config
loader, provider, budget construction, receipt writing or retry lives here.
"""
from datetime import date
import math
import time
import weakref

from . import local_agent_runtime_contract as wire
from .computer_run_budget import ComputerRunBudget, RUNNING

_BOUND = weakref.WeakSet()
_PARENT_BUDGETS = weakref.WeakSet()
_PARENT_PROOFS = weakref.WeakSet()
_POLICY = ("configuredDailyLimit", "usageDay", "policyRevision", "networkRevision", "localMaxOutputTokens")


def create_daily_guard(*, enabled=False, source=None, clock=lambda: time.monotonic() * 1000):
    if type(enabled) is not bool:
        raise wire.PortError("enablement_invalid")
    if not enabled:
        return None
    if not callable(source) or not callable(clock):
        raise wire.PortError("daily_ports_invalid")
    return _Guard(source, clock)


class _Guard:
    def __init__(self, source, clock):
        self._source, self._clock = source, clock
        self._ticket = self._budget = self._initial = None
        self._failed = False
        self._service_bound = False
        self._parent = None
        self._last_now = self._last_sample = self._last_used = -1

    def _deny(self, code):
        self._failed = True
        raise wire.PortError(code)

    def _read(self):
        if self._failed:
            raise wire.PortError("daily_revoked")
        try:
            before = self._clock()
            value = self._source()
            now = self._clock()
            # A fresh source sample is collected AFTER before. Compare it to
            # the post-read clock, without tolerances or a new budget window.
            # Both sides still detect rollback; source latency counts as age.
            if (type(before) not in (int, float) or not math.isfinite(before) or before < self._last_now
                    or type(now) not in (int, float) or not math.isfinite(now) or now < before
                    or not wire.exact(value, set(_POLICY) | {"observedDailyUsed", "unknownUsage", "sampleMonotonicMs"})
                    or not wire.integer(value["configuredDailyLimit"], 1000000000)
                    or not wire.integer(value["observedDailyUsed"], 1000000000)
                    or not wire.integer(value["localMaxOutputTokens"], 512, 1)
                    or type(value["unknownUsage"]) is not bool or value["unknownUsage"]
                    or type(value["usageDay"]) is not str or date.fromisoformat(value["usageDay"]).isoformat() != value["usageDay"]
                    or any(type(value[k]) is not str or not 1 <= len(value[k]) <= 128 for k in ("policyRevision", "networkRevision"))
                    or not wire.integer(value["sampleMonotonicMs"])
                    or not self._last_sample <= value["sampleMonotonicMs"] <= now
                    or now - value["sampleMonotonicMs"] > 1000
                    or value["observedDailyUsed"] < self._last_used):
                raise ValueError()
            value = dict(value)
        except Exception:
            self._deny("daily_source_unavailable")
        if self._initial and any(value[k] != self._initial[k] for k in _POLICY):
            self._deny("daily_policy_changed")
        self._last_now, self._last_sample, self._last_used = now, value["sampleMonotonicMs"], value["observedDailyUsed"]
        return value

    def prepare(self):
        if self._ticket is not None:
            self._deny("daily_already_prepared")
        value = self._read()
        self._initial = value
        self._remaining = None if value["configuredDailyLimit"] == 0 else max(0, value["configuredDailyLimit"] - value["observedDailyUsed"])
        if self._remaining == 0:
            self._deny("daily_exhausted")
        self._ticket = object()
        return self._ticket, self._remaining

    def bind(self, ticket, budget):
        self._read()
        if (ticket is not self._ticket or self._ticket is None or self._budget is not None
                or type(budget) is not ComputerRunBudget or budget in _BOUND or budget.outcome != RUNNING
                or budget.reported_total_limit != self._remaining
                or budget.max_output_tokens != self._initial["localMaxOutputTokens"]):
            self._deny("daily_parent_denied")
        _BOUND.add(budget)
        self._budget, self._limits = budget, (budget.max_requests, budget.max_output_tokens, budget.reported_total_limit)
        self.before_send(ticket, budget)

    def before_send(self, ticket, budget):
        self._check(ticket, budget, outstanding=0)
        return {"parentAdmissionRemaining": self._remaining, "globalReservationGuaranteed": False}

    def _check(self, ticket, budget, *, outstanding):
        if self._parent is not None and self._parent._revoked:
            self._deny("daily_parent_revoked")
        value = self._read()
        if ticket is not self._ticket or budget is not self._budget or self._budget is None:
            self._deny("daily_parent_denied")
        if (budget.outcome != RUNNING or self._limits != (budget.max_requests, budget.max_output_tokens, budget.reported_total_limit)
                or budget.snapshot()["modelCallsOutstanding"] != outstanding or budget.snapshot()["usageReceiptsMissing"]
                or budget.snapshot()["usageReceiptsIncomplete"]):
            self._deny("daily_parent_uncertain")
        try:
            budget.check_tokens()
        except Exception:
            self._deny("daily_parent_exhausted")
        if value["configuredDailyLimit"] and value["observedDailyUsed"] >= value["configuredDailyLimit"]:
            self._deny("daily_exhausted")


def bind_service(guard, ticket, budget, *, policy_revision, network_revision, _parent=None):
    """Trusted constructor-only binding, never a wire operation or new ledger."""
    if type(guard) is not _Guard:
        raise wire.PortError("daily_guard_invalid")
    if budget in _PARENT_BUDGETS and (guard._parent is None or _parent is not guard._parent or not _parent._used):
        guard._deny("daily_parent_required")
    if guard._service_bound:
        guard._deny("daily_service_reused")
    guard.before_send(ticket, budget)
    if (policy_revision != guard._initial["policyRevision"] or network_revision != guard._initial["networkRevision"]):
        guard._deny("daily_policy_changed")
    guard._service_bound = True
    return _ServiceChecks(guard, ticket, budget)


class _ParentBinding:
    def __init__(self, guard, ticket, budget, binding):
        self._guard, self._ticket, self._budget = guard, ticket, budget
        self._binding, self._used, self._revoked = dict(binding), False, False

    def __repr__(self):
        return "<private daily parent binding>"


def claim_parent(guard, ticket, budget, binding):
    """Trusted local producer: bind one D1 snapshot to the original parent."""
    if type(budget) is not ComputerRunBudget:
        raise wire.PortError("daily_parent_denied")
    _PARENT_BUDGETS.add(budget)  # failed D1 attachment cannot downgrade to no D1
    if type(guard) is not _Guard or not wire.binding(binding):
        raise wire.PortError("daily_parent_denied")
    if guard._parent is not None or guard._service_bound:
        guard._deny("daily_parent_reused")
    guard.before_send(ticket, budget)
    proof = _ParentBinding(guard, ticket, budget, binding)
    guard._parent = proof
    _PARENT_PROOFS.add(proof)
    return proof


def check_parent(budget, binding, proof):
    """Read-only admission check; never consumes a model slot or service bind."""
    if proof is None and budget not in _PARENT_BUDGETS:
        return
    if (type(proof) is not _ParentBinding or proof not in _PARENT_PROOFS or proof._used or proof._revoked
            or proof._budget is not budget or proof._guard._parent is not proof
            or not wire.binding(binding) or proof._binding != binding):
        raise wire.PortError("daily_parent_denied")
    proof._guard.before_send(proof._ticket, budget)


def revoke_parent(proof):
    if type(proof) is not _ParentBinding or proof not in _PARENT_PROOFS:
        raise wire.PortError("daily_parent_denied")
    proof._revoked = True


def bind_parent_service(proof, budget, binding, *, policy_revision, network_revision):
    check_parent(budget, binding, proof)
    if proof is None:
        return None
    proof._used = True
    return bind_service(proof._guard, proof._ticket, budget,
        policy_revision=policy_revision, network_revision=network_revision, _parent=proof)


class _ServiceChecks:
    def __init__(self, guard, ticket, budget):
        self._guard, self._ticket, self._budget = guard, ticket, budget
        self._claim = None
        self._used = False
        self._before = None

    def before_reserve(self):
        if self._claim is not None and not self._used:
            self._guard._deny("daily_reservation_pending")
        self._guard.before_send(self._ticket, self._budget)
        self._before = self._budget.snapshot()
        self._claim, self._used = object(), False
        return self._claim

    def before_dispatch(self, claim, number):
        if claim is not self._claim or self._claim is None or self._used:
            self._guard._deny("daily_reservation_denied")
        self._used = True  # even a failed check cannot be retried with this claim
        self._guard._check(self._ticket, self._budget, outstanding=1)
        current = self._budget.snapshot()
        if (not wire.integer(number, minimum=1) or number != self._before["modelRequestsReserved"] + 1
                or current["modelRequestsReserved"] != number
                or any(current[k] != self._before[k] for k in ("usageReceiptsReceived", "reportedTotalTokensLowerBound",
                    "reportedPromptTokens", "reportedCompletionTokens"))):
            self._guard._deny("daily_parent_uncertain")
