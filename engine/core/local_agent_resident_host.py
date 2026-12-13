"""Default-off boot owner for PRE-REGISTERED original parents and one v2 ledger.

No budget factory, file opener, provider, configuration reader or public route.
The trusted producer registers original objects BEFORE this host is published.
"""
from . import local_agent_runtime_contract as wire
from .local_agent_parent_registry import _Registry
from .local_agent_append_ledger import _Ledger


def create_resident_host(*, enabled=False, **ports):
    if type(enabled) is not bool:
        raise wire.PortError("enablement_invalid")
    return _Host(**ports) if enabled else None


class _Host:
    def __init__(self, *, registry, ledger, parent_refs):
        if (type(registry) is not _Registry or type(ledger) is not _Ledger or not ledger._settlement
                or type(parent_refs) is not tuple or not 1 <= len(parent_refs) <= 4
                or any(type(ref) is not str or not wire.ID.fullmatch(ref) for ref in parent_refs)
                or len(set(parent_refs)) != len(parent_refs)):
            raise wire.PortError("resident_ports_denied")
        self._registry, self._ledger, self._refs = registry, ledger, parent_refs
        self._closing, self._closed = False, False
        self._offers = []
        for ref in parent_refs:
            row = registry._row(ref)
            meter = row["request_meter"]
            if (row["used"] or row["cancelled"] or meter is None or meter._ledger is not ledger
                    or not meter._settlement):
                raise wire.PortError("resident_parent_denied")
            self._offers.append(dict(parentRef=ref, binding=dict(row["binding"]), expiresAtMs=row["expires"]))
        ledger._live()

    def offers(self):
        if self._closing:
            raise wire.PortError("resident_closed")
        return [dict(parentRef=p["parentRef"], binding=dict(p["binding"]), expiresAtMs=p["expiresAtMs"]) for p in self._offers]

    async def dispatch(self, operation, payload):
        if self._closing or not wire.exact(payload, {"parentRef"} if operation == "retire" else
                {"parentRef", "proof"} if operation == "admit" else {"parentRef", "raw"} if operation == "rpc" else {"parentRef"}):
            raise wire.PortError("resident_operation_denied")
        if operation not in {"admit", "rpc", "revoke", "retire"} or payload["parentRef"] not in self._refs:
            raise wire.PortError("resident_operation_denied")
        if operation == "admit":
            self._ledger._live()
            if self._ledger.snapshot()["usageUnknown"]:
                raise wire.PortError("resident_usage_unknown")
        if operation == "retire":
            return await self._registry.observe_retirement(payload["parentRef"])
        return await self._registry.dispatch(operation, payload)

    async def close(self):
        self._closing = True
        await self._registry.close()
        reports = [await self._registry.observe_retirement(ref) for ref in self._refs]
        # Only the boot owns file closure. Session retirement never closes it.
        if all(r["closed"] and not r["cleanupFailed"] for r in reports):
            self._closed = self._ledger.close()
        return self.snapshot()

    def snapshot(self):
        return dict(closing=self._closing, closed=self._closed, registered=len(self._refs),
            registry=self._registry.snapshot(), ledger=self._ledger.snapshot(),
            productionReady=False, formalAgentConnected=False)
