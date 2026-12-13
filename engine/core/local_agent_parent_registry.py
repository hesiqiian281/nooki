"""Backend-private original-parent map. No route or budget creation from JSON."""
import time
import secrets
import weakref

from . import local_agent_runtime_contract as wire
from .computer_run_budget import ComputerRunBudget, RUNNING
from .local_agent_acceptance import create_acceptance, _decode

_BOUND = weakref.WeakSet()


def create_registry(*, enabled=False, **ports):
    if type(enabled) is not bool:
        raise wire.PortError("enablement_invalid")
    return _Registry(**ports) if enabled else None


class _Registry:
    def __init__(self, *, key, boot_ref, shared_lock, configuration, model_call,
                 clock=time.monotonic, wall=time.time):
        self._receiver = create_acceptance(enabled=True, key=key, boot_ref=boot_ref,
            shared_lock=shared_lock, configuration=configuration, model_call=model_call, clock=clock, wall=wall)
        self._key, self._boot, self._wall, self._clock = key, boot_ref, wall, clock
        self._rows, self._closed = {}, False

    def register(self, budget, *, binding, expires_at_ms, remaining_ms, daily_guard=None, daily_ticket=None, request_meter=None, root_lease=None):
        # Only a local parent producer can call this. No wire operation exposes it.
        self._receiver._same_loop()
        if (self._closed or len(self._rows) >= 64 or type(budget) is not ComputerRunBudget
                or budget in _BOUND or budget.outcome != RUNNING or not wire.binding(binding)
                or binding["bootRef"] != self._boot
                or not wire.integer(expires_at_ms, minimum=1) or not wire.integer(remaining_ms, 30000, 1)):
            raise wire.PortError("parent_registration_denied")
        mono, wall = self._receiver._now()
        remaining = min(remaining_ms, expires_at_ms - int(wall * 1000))
        if remaining <= 0:
            raise wire.PortError("parent_registration_denied")
        if root_lease is not None:
            from .local_agent_root_lock import check_root
            check_root(root_lease, lock=self._receiver._lock, budget=budget, binding=binding)
        _BOUND.add(budget)
        from .local_agent_daily_guard import claim_parent, check_parent
        deadline = mono + remaining / 1000
        parent = None
        if daily_guard is not None or daily_ticket is not None:
            parent = claim_parent(daily_guard, daily_ticket, budget, binding)
        else:
            check_parent(budget, binding, None)  # never drop a previous required D1
        from .local_agent_request_meter import validate_parent_meter, RequestMeterError
        try:
            validate_parent_meter(request_meter, budget, binding)
        except RequestMeterError:
            raise wire.PortError("parent_meter_denied") from None
        if self._closed:
            raise wire.PortError("channel_closed")
        if parent is not None or request_meter is not None:
            current_mono, current_wall = self._receiver._now()
            if current_mono < mono or current_wall < wall or current_mono >= deadline or current_wall * 1000 >= expires_at_ms:
                raise wire.PortError("parent_registration_denied")
        ref = secrets.token_hex(24)
        self._rows[ref] = {"budget": budget, "binding": dict(binding), "expires": expires_at_ms, "deadline": deadline,
            "mono": mono, "wall": wall, "used": False, "cancelled": False, "cap": None, "daily_parent": parent,
            "request_meter":request_meter, "root_lease":root_lease}
        return ref  # private transport reference, not renderer authority

    def _row(self, ref):
        self._receiver._same_loop()
        if type(ref) is not str or ref not in self._rows:
            raise wire.PortError("parent_reference_denied")
        return self._rows[ref]

    async def dispatch(self, operation, payload):
        if self._closed:
            raise wire.PortError("channel_closed")
        keys = {"admit": {"parentRef", "proof"}, "rpc": {"parentRef", "raw"}, "revoke": {"parentRef"}}
        if type(operation) is not str or operation not in keys or not wire.exact(payload, keys[operation]):
            raise wire.PortError("private_operation_denied")
        row = self._row(payload["parentRef"])
        if operation == "revoke":
            row["cancelled"] = True  # also tombstones an admission not delivered yet
            if row["request_meter"] is not None:
                row["request_meter"].revoke()
            if row["daily_parent"] is not None:
                from .local_agent_daily_guard import revoke_parent
                revoke_parent(row["daily_parent"])
            if row["cap"] is not None:
                await self._receiver.revoke_admission(row["proof"])
            return {"code": "revoked", "cleanupPending": self._receiver.snapshot()["busy"]}
        if operation == "admit":
            if row["used"] or row["cancelled"]:
                raise wire.PortError("parent_already_used")
            row["used"] = True  # failed/lost acceptance is never retried
            p = _decode(payload["proof"], self._key, self._boot)
            if any(p[k] != v for k, v in row["binding"].items()):
                raise wire.PortError("parent_binding_denied")
            mono, wall = self._receiver._now()
            if (mono < row["mono"] or wall < row["wall"] or mono >= row["deadline"]
                    or wall * 1000 >= row["expires"] or p["expiresAtMs"] > row["expires"]):
                raise wire.PortError("parent_expired")
            # Independent trusted parent deadline can only shorten the proof.
            cap = await self._receiver.admit(payload["proof"], budget=row["budget"],
                parent_remaining_ms=max(0, int((row["deadline"] - mono) * 1000)),
                **({"root_lease": row["root_lease"]} if row["root_lease"] is not None else {}),
                **({"daily_parent": row["daily_parent"]} if row["daily_parent"] is not None else {}),
                **({"request_meter": row["request_meter"]} if row["request_meter"] is not None else {}))
            row.update(cap=cap, proof=payload["proof"])
            return {"code": "admitted"}  # never serialize cap or ledger
        if row["cap"] is None:
            raise wire.PortError("parent_not_admitted")
        frame = wire.decode(payload["raw"])
        if row["cancelled"] and frame["operation"] == "execute":
            raise wire.PortError("parent_revoked")
        return {"raw": await self._receiver.handle(row["cap"], payload["raw"])}

    async def close(self):
        self._closed = True
        for row in self._rows.values():
            row["cancelled"] = True
            if row["request_meter"] is not None:
                row["request_meter"].revoke()
            if row["daily_parent"] is not None:
                from .local_agent_daily_guard import revoke_parent
                revoke_parent(row["daily_parent"])
        return await self._receiver.revoke()

    async def observe_retirement(self, ref):
        """Private host readback; session settlement is NOT backend process exit."""
        row = self._row(ref)
        cap = row["cap"]
        if cap is not None:
            original = self._receiver._owned(cap)
            if original["stop"]:
                await self._receiver.observe_cleanup(cap)
            service = self._receiver.session_snapshot(cap)
            clean = (original["released"] and service["closed"] and not service["pending"]
                and not service["locked"] and not service["cleanupFailed"]
                and not service["watcherPending"] and row["budget"].snapshot()["modelCallsOutstanding"] == 0)
        else:
            # No service was ever published. An uncertain lock acquisition must
            # still block retirement, even if its caller never received a cap.
            clean = (row["cancelled"] and not self._receiver.snapshot()["busy"]
                and not self._receiver.snapshot()["cleanupFailed"]
                and row["budget"].snapshot()["modelCallsOutstanding"] == 0)
        return {"binding":dict(row["binding"]), "closed":bool(clean),
            "cleanupFailed":self._receiver.snapshot()["cleanupFailed"],
            "outstanding":row["budget"].snapshot()["modelCallsOutstanding"]}

    def snapshot(self):
        return {"registered": len(self._rows), "closed": self._closed, "receiver": self._receiver.snapshot()}
