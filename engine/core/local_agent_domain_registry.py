"""Default-off D2 Host attachment to an ALREADY accepted registry/D1 parent.

Private Python objects only. No budget constructor, sender, DB opener, route or
wire registration. Domain intents are NOT real Python provider reservations.
"""
import asyncio

from . import local_agent_runtime_contract as wire
from .computer_run_budget import ComputerRunBudget, RUNNING
from .local_agent_parent_registry import _Registry
from .local_agent_acceptance import _OWNERS
from .local_agent_domain_directory import _Client
from .local_agent_domain_host import create_domain_host

_REQUIRED, _BUDGETS = {}, set()
_COUNTERS = ("modelRequestsReserved", "maxModelRequests", "encodedImageBytesReserved", "maxEncodedImageBytes",
    "maxOutputTokensPerCall", "reportedTotalTokenLimit", "reportedPromptTokens", "reportedCompletionTokens",
    "reportedTotalTokensLowerBound", "usageReceiptsReceived", "usageReceiptsMissing", "usageReceiptsIncomplete",
    "modelCallsOutstanding", "outcomeCode")


def claim_host_registration(client, host, lease):
    """Called ONLY by the Host constructor, never by a wire caller."""
    if client not in _REQUIRED and lease is None:
        return None  # retain existing independent synthetic/1f contract
    if (type(lease) is not _BoundHost or _REQUIRED.get(client) is not lease
            or lease._host is not host or lease._client is not client or lease._registered):
        raise wire.PortError("registry_domain_binding_denied")
    lease._guard(host)
    lease._registered = True
    return lease


async def create_registry_domain_host(*, enabled=False, registry=None, parent_ref=None, admission=None, requests=None):
    if type(enabled) is not bool:
        raise wire.PortError("enablement_invalid")
    if not enabled:
        return None
    if type(admission) is not _Client:
        raise wire.PortError("registry_domain_parent_denied")
    if admission in _REQUIRED or len(_REQUIRED) >= 128:
        raise wire.PortError("registry_domain_reused")
    _REQUIRED[admission] = None  # a failed requested attachment cannot downgrade to plain Host
    lease = None
    try:
        if type(registry) is not _Registry:
            raise ValueError()
        row = registry._row(parent_ref)
        cap = row["cap"]
        accepted = registry._receiver._owned(cap)
        service = accepted["service"]
        budget = row["budget"]
        if (type(budget) is not ComputerRunBudget or budget in _BUDGETS or len(_BUDGETS) >= 128
                or row["daily_parent"] is None or service._daily is None or not row["used"]
                or service.budget is not budget or service.binding != row["binding"]):
            raise ValueError()
        _BUDGETS.add(budget)
        lease = _BoundHost(registry, parent_ref, row, accepted, service, admission)
        _REQUIRED[admission] = lease
        await registry._receiver._guard(accepted)
        lease._guard(None)
        mono, _ = registry._receiver._now()
        lease._host = create_domain_host(enabled=True, key=registry._key, boot_ref=registry._boot,
            configuration=registry._receiver._configuration,
            clock_ms=lambda: int(registry._clock()*1000), wall_ms=lambda: int(registry._wall()*1000))
        lease.parent_ref = lease._host.register(admission, requests, binding=lease._binding,
            expires_at_ms=lease._expires, remaining_ms=min(30000, int((lease._deadline-mono)*1000)),
            _registry_lease=lease)
        return lease
    except Exception:
        if lease is not None:
            await lease.close()
        raise wire.PortError("registry_domain_parent_denied") from None


class _BoundHost:
    def __init__(self, registry, ref, row, accepted, service, client):
        self._registry, self._ref, self._row = registry, ref, row
        self._accepted, self._service, self._client = accepted, service, client
        self._budget, self._daily = row["budget"], row["daily_parent"]
        self._binding, self._proof = dict(row["binding"]), row["proof"]
        self._row_deadline, self._row_expires = row["deadline"], row["expires"]
        self._deadline = min(row["deadline"], accepted["deadline"], service._deadline)
        self._expires = min(row["expires"], accepted["expires"], service._expires)
        self._lock, self._daily_checks = registry._receiver._lock, service._daily
        snap = self._budget.snapshot()
        self._counters = {k: snap[k] for k in _COUNTERS}
        self._last_mono, self._last_wall = registry._receiver._now()
        self._host, self.parent_ref = None, None
        self._registered = self._closed = self._busy = False
        self._cleanup_failed = self._metadata_failed = False
        self._loop = asyncio.get_running_loop()

    def __repr__(self):
        return "<private registry domain host>"

    def _guard(self, host):
        r, receiver, a, service = self._row, self._registry._receiver, self._accepted, self._service
        if (self._closed or self._loop is not asyncio.get_running_loop() or host is not self._host
                or _REQUIRED.get(self._client) is not self or self._registry._closed
                or self._registry._rows.get(self._ref) is not r or r["cancelled"] or r["cap"] not in receiver._caps
                or receiver._caps[r["cap"]] is not a or receiver._row is not a
                or receiver._failed or receiver._closed or a["released"] or a["stop"]
                or r["budget"] is not self._budget or service.budget is not self._budget
                or a["service"] is not service or r["binding"] != self._binding
                or a["binding"] != self._binding or service.binding != self._binding
                or r["proof"] != self._proof or r["deadline"] != self._row_deadline or r["expires"] != self._row_expires
                or r["daily_parent"] is not self._daily or service._daily is not self._daily_checks
                or self._daily_checks._guard._parent is not self._daily or not self._daily._used or self._daily._revoked
                or self._daily._budget is not self._budget or self._daily._binding != self._binding
                or self._daily._guard is not self._daily_checks._guard or self._daily._ticket is not self._daily_checks._ticket
                or self._daily_checks._budget is not self._budget or a["daily_parent"] is not self._daily
                or receiver._lock is not self._lock or _OWNERS.get(id(self._lock)) is not receiver
                or not callable(getattr(self._lock, "locked", None)) or self._lock.locked() is not True):
            raise wire.PortError("registry_domain_revoked")
        snap = self._budget.snapshot()
        if (self._budget.outcome != RUNNING or any(snap[k] != v for k, v in self._counters.items())
                or snap["modelCallsOutstanding"] or snap["usageReceiptsMissing"] or snap["usageReceiptsIncomplete"]
                or snap["modelRequestsReserved"] >= snap["maxModelRequests"] or service._guard()):
            raise wire.PortError("registry_domain_budget_changed")
        self._daily_checks._guard.before_send(self._daily_checks._ticket, self._budget)
        mono, wall = receiver._now()
        if (mono < self._last_mono or wall < self._last_wall or mono >= self._deadline or wall*1000 >= self._expires):
            raise wire.PortError("registry_domain_expired")
        self._last_mono, self._last_wall = mono, wall

    async def handle(self, operation, payload):
        if self._busy:
            raise wire.PortError("registry_domain_busy")
        self._busy = True
        try:
            self._guard(self._host)
            if operation == "admit" and (not wire.exact(payload, {"parentRef", "proof"}) or payload["proof"] != self._proof):
                raise wire.PortError("registry_domain_proof_denied")
            result = self._host.handle(operation, payload)
            self._guard(self._host)
            return result
        except Exception:
            await self.close()
            raise wire.PortError("registry_domain_request_denied") from None
        finally:
            self._busy = False

    async def check_reply(self):
        try:
            self._guard(self._host)
            self._host.check_reply()
            self._guard(self._host)
        except Exception:
            await self.close()
            raise wire.PortError("registry_domain_reply_denied") from None

    async def close(self):
        if self._loop is not asyncio.get_running_loop():
            raise wire.PortError("registry_domain_loop_denied")
        self._closed = True
        if self._host is not None and not self._host.close():
            self._metadata_failed = True
        if self._accepted["released"]:
            return not self._cleanup_failed and not self._metadata_failed
        # Stop ONLY the pinned old admission, even if the registry has a newer one.
        self._row["cancelled"] = True
        try:
            from .local_agent_daily_guard import revoke_parent
            revoke_parent(self._daily)
            await self._registry._receiver._stop(self._accepted, "cancelled")
        except Exception:
            self._cleanup_failed = True
        return self._accepted["released"] and not self._cleanup_failed and not self._metadata_failed

    def snapshot(self):
        return dict(scope="private_registry_bound_domain_host", closed=self._closed,
            cleanupPending=not self._accepted["released"] if self._closed else False,
            cleanupFailed=self._cleanup_failed or self._metadata_failed
                or (not self._accepted["released"] and self._registry._receiver._failed),
            metadata=self._host.snapshot() if self._host else None,
            originalBudgetIdentityPreserved=self._row["budget"] is self._budget,
            productionParentProducerImplemented=False, globalHardLimitGuaranteed=False)
