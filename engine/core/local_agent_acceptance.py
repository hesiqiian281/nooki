"""Default-off, private backend admission with original ledger and application lock.

No routes, real configuration/provider, new budget, app token or user paths.
The boot key is a constructor-owned channel secret; the returned cap stays in
the accepting backend. A signed claim does not install a production transport.
"""
import asyncio
import hashlib
import hmac
import json
import math
import threading
import time
import weakref

from . import local_agent_runtime_contract as wire
from .computer_run_budget import ComputerRunBudget, RUNNING
from .local_agent_budget_service import create_service

_BOOTS = set()
_BUDGETS = weakref.WeakSet()
_OWNERS = {}  # retain uncertain owners, including after their caller loses its reference
_REGISTRY_LOCK = threading.Lock()
VERSION = "local-agent-admission-v1"


def create_acceptance(*, enabled=False, **ports):
    if type(enabled) is not bool:
        raise wire.PortError("enablement_invalid")
    return _Acceptance(**ports) if enabled else None


def _decode(raw, key, boot_ref):
    try:
        if type(raw) is not str or len(raw.encode("utf-8")) > 4096:
            raise ValueError()
        value = json.loads(raw, object_pairs_hook=wire._unique)
        if not wire.exact(value, {"payload", "mac"}) or wire.canonical(value) != raw:
            raise ValueError()
        p = value["payload"]
        if (not wire.exact(p, {"admissionVersion", "bootRef", "runId", "generation", "nonce", "recipientRevision",
                              "policyRevision", "networkRevision", "expiresAtMs", "remainingMs", "localSteps", "modelSlots"})
                or p["admissionVersion"] != VERSION or p["bootRef"] != boot_ref
                or not wire.binding({k: p[k] for k in ("bootRef", "runId", "generation")})
                or type(p["nonce"]) is not str or not wire.ID.fullmatch(p["nonce"])
                or not wire.integer(p["remainingMs"], 30000, 1) or not wire.integer(p["expiresAtMs"], minimum=1)
                or type(p["localSteps"]) is not int or p["localSteps"] != 1
                or type(p["modelSlots"]) is not int or p["modelSlots"] != 2
                or type(value["mac"]) is not str or len(value["mac"]) != 64):
            raise ValueError()
        digest = hmac.new(key, (VERSION + "\n" + wire.canonical(p)).encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(value["mac"], digest):
            raise ValueError()
        return p
    except (ValueError, TypeError, KeyError, UnicodeError):
        raise wire.PortError("admission_denied") from None


class _Lease:
    """The service borrows the already-held original lock; it never owns release."""
    def __init__(self):
        self.borrowed = False
        self.returned = False

    def acquire(self, blocking=False):
        if blocking is not False or self.borrowed or self.returned:
            return False
        self.borrowed = True
        return True

    def release(self):
        if not self.borrowed or self.returned:
            raise wire.PortError("lock_ownership_invalid")
        self.returned = True


class _Acceptance:
    def __init__(self, *, key, boot_ref, shared_lock, configuration, model_call,
                 clock=time.monotonic, wall=time.time):
        if (type(key) is not bytes or len(key) != 32 or type(boot_ref) is not str or not wire.ID.fullmatch(boot_ref)
                or not all(callable(x) for x in (configuration, model_call, clock, wall))
                or not all(callable(getattr(shared_lock, k, None)) for k in ("acquire", "release"))):
            raise wire.PortError("acceptance_ports_invalid")
        with _REGISTRY_LOCK:
            if boot_ref in _BOOTS or len(_BOOTS) >= 64:
                raise wire.PortError("boot_reused")
            _BOOTS.add(boot_ref)  # bounded boot tombstones, never reset on dispose
        self._key, self._boot = key, boot_ref
        self._lock, self._configuration, self._model = shared_lock, configuration, model_call
        self._clock, self._wall = clock, wall
        self._seen, self._caps, self._row = set(), {}, None
        self._loop = None
        self._closed = self._failed = False

    def __repr__(self):
        return "<private local acceptance>"

    def _same_loop(self):
        loop = asyncio.get_running_loop()
        if self._loop is None:
            self._loop = loop
        if self._loop is not loop:
            raise wire.PortError("acceptance_loop_invalid")

    def _now(self):
        mono, wall = self._clock(), self._wall()
        if not all(type(n) in (int, float) and math.isfinite(n) for n in (mono, wall)):
            raise wire.PortError("clock_invalid")
        return mono, wall

    async def admit(self, raw, *, budget, parent_remaining_ms=None, daily_parent=None, request_meter=None, root_lease=None):
        self._same_loop()
        if self._closed or self._failed or self._row is not None:
            raise wire.PortError("acceptance_busy")
        p = _decode(raw, self._key, self._boot)
        if p["nonce"] in self._seen or len(self._seen) >= 64:
            raise wire.PortError("admission_replayed")
        self._seen.add(p["nonce"])
        if type(budget) is not ComputerRunBudget or budget.outcome != RUNNING or budget.snapshot()["modelCallsOutstanding"]:
            raise wire.PortError("parent_invalid")
        with _REGISTRY_LOCK:
            if budget in _BUDGETS:
                raise wire.PortError("parent_reused")
            _BUDGETS.add(budget)  # even failed admission cannot recreate that parent
        from .local_agent_daily_guard import check_parent
        daily_started = self._now() if daily_parent is not None or request_meter is not None else None
        check_parent(budget, {k: p[k] for k in ("runId", "bootRef", "generation")}, daily_parent)
        from .local_agent_request_meter import validate_parent_meter, RequestMeterError
        try:
            validate_parent_meter(request_meter, budget, {k:p[k] for k in ("runId", "bootRef", "generation")})
        except RequestMeterError:
            raise wire.PortError("parent_meter_denied") from None
        try:
            config = self._configuration()
            recipient = wire.configuration(config)
            if (recipient["revision"] != p["recipientRevision"] or config["policyRevision"] != p["policyRevision"]
                    or config["networkRevision"] != p["networkRevision"]):
                raise ValueError()
            mono, wall = self._now()
            if daily_started is not None and (mono < daily_started[0] or wall < daily_started[1]):
                raise ValueError()
        except Exception:
            raise wire.PortError("configuration_unavailable") from None
        remaining = min(p["remainingMs"], p["expiresAtMs"] - int(wall * 1000))
        if parent_remaining_ms is not None:
            if not wire.integer(parent_remaining_ms, 30000):
                raise wire.PortError("parent_invalid")
            remaining = min(remaining, parent_remaining_ms)
        if daily_started is not None:
            original_ms = min(p["remainingMs"], parent_remaining_ms if parent_remaining_ms is not None else p["remainingMs"])
            # Source-check time belongs to the caller's original remaining
            # window, including when only the monotonic clock has advanced.
            remaining = min(remaining, max(0, int((daily_started[0] + original_ms / 1000 - mono) * 1000)))
        if remaining <= 0:
            raise wire.PortError("expired")
        if root_lease is not None:
            from .local_agent_root_lock import check_root
            check_root(root_lease, lock=self._lock, budget=budget,
                binding={k: p[k] for k in ("runId", "bootRef", "generation")})
        # No await between ownership, service creation and publishing the row.
        row = {"cap": object(), "nonce": p["nonce"], "binding": {k: p[k] for k in ("runId", "bootRef", "generation")},
               "deadline": mono + remaining / 1000, "expires": p["expiresAtMs"], "mono": mono, "wall": wall,
               "service": None, "watcher": None, "released": False, "releaseAttempted": False,
               "stop": "", "stopAt": None, "daily_parent": daily_parent,
               "acquisition": self._lock, "root_lease": root_lease, "budget": budget}
        with _REGISTRY_LOCK:
            if id(self._lock) in _OWNERS:
                raise wire.PortError("shared_lock_busy")
            _OWNERS[id(self._lock)] = self
            self._row = row  # retained before acquire/construction may fail
        try:
            if root_lease is not None:
                from .local_agent_root_lock import borrow_root
                row['acquisition'] = borrow_root(root_lease, lock=self._lock, budget=budget, binding=row['binding'])
            acquired = row['acquisition'].acquire(blocking=False)
        except Exception:
            self._failed = True  # a throwing acquire may already own the lock
            raise wire.PortError("shared_lock_unavailable") from None
        if acquired is False:
            with _REGISTRY_LOCK:
                _OWNERS.pop(id(self._lock))
                self._row = None
            raise wire.PortError("shared_lock_busy")
        if acquired is not True:
            self._failed = True
            raise wire.PortError("shared_lock_unavailable")
        try:
            row["service"] = create_service(enabled=True, budget=budget, binding=row["binding"],
                configuration=self._configuration, model_call=self._model, shared_lock=_Lease(),
                expires_at_ms=p["expiresAtMs"], remaining_ms=remaining, clock=self._clock, wall=self._wall,
                **({"daily_parent": daily_parent} if daily_parent is not None else {}),
                **({"request_meter": request_meter} if request_meter is not None else {}))
            # Constructor-owned source reads spend the ORIGINAL parent's window.
            # Do not publish an expired cap or give the service a fresh deadline.
            service = row["service"]
            service._deadline = min(service._deadline, row["deadline"])
            reason = service._guard()
            current_mono, current_wall = self._now()
            if (reason or self._closed or current_mono < mono or current_wall < wall
                    or current_mono >= row["deadline"] or current_wall*1000 >= row["expires"]):
                raise wire.PortError("acceptance_unavailable")
            row["watcher"] = asyncio.create_task(self._watch(row))
        except Exception:
            self._release(row)
            raise wire.PortError("acceptance_unavailable") from None
        self._caps[row["cap"]] = row  # <=64; retain terminal caps for read-only close acknowledgements
        return row["cap"]  # never JSON, never a renderer permission

    def _owned(self, cap):
        self._same_loop()
        try:
            row = self._caps.get(cap)
        except TypeError:
            row = None
        if row is None:
            raise wire.PortError("capability_denied")
        return row

    def _release(self, row):
        if row["released"] or row["releaseAttempted"]:
            return
        row["releaseAttempted"] = True  # never retry an uncertain unlock
        try:
            row["acquisition"].release()
        except Exception:
            self._failed = True  # keep ownership and refuse all future admissions
            return
        row["released"] = True
        watcher = row["watcher"]
        if watcher is not None and watcher is not asyncio.current_task() and not watcher.done():
            watcher.cancel()  # only this admission's timer, never the provider
        if self._row is row:
            with _REGISTRY_LOCK:
                if _OWNERS.get(id(self._lock)) is self:
                    _OWNERS.pop(id(self._lock))
                self._row = None

    async def _stop(self, row, reason):
        if not row["stop"]:
            row["stop"], row["stopAt"] = reason, time.monotonic()
            if row["daily_parent"] is not None:
                from .local_agent_daily_guard import revoke_parent
                revoke_parent(row["daily_parent"])
        service = row["service"]
        if service is None:
            return False
        closed = await service.shutdown(row["stop"])
        if closed:
            self._release(row)
        return row["released"]

    async def _guard(self, row):
        if row["stop"]:
            return row["stop"]
        try:
            if row["root_lease"] is not None:
                from .local_agent_root_lock import check_root
                check_root(row["root_lease"], lock=self._lock, budget=row["budget"], binding=row["binding"])
            mono, wall = self._now()
            if mono < row["mono"] or wall < row["wall"]:
                reason = "configuration_unavailable"
            elif mono >= row["deadline"] or wall * 1000 >= row["expires"]:
                reason = "expired"
            else:
                reason = row["service"]._guard()
                row["mono"], row["wall"] = mono, wall
        except Exception:
            reason = "configuration_unavailable"
        if reason:
            await self._stop(row, reason if reason in {"expired", "configuration_changed", "configuration_unavailable"} else "cancelled")
        return reason

    async def _watch(self, row):
        while not row["released"] and not self._failed:
            await asyncio.sleep(.02)
            await self._guard(row)
            if row["stop"]:
                if await self._stop(row, row["stop"]):
                    break
                if time.monotonic() >= row["stopAt"] + 2:
                    break  # retained busy, no renewed cleanup window or new sender

    async def handle(self, cap, raw):
        row = self._owned(cap)
        frame = wire.decode(raw)
        if any(frame[k] != row["binding"][k] for k in row["binding"]):
            raise wire.PortError("identity_denied")
        await self._guard(row)
        reply = await row["service"].handle(raw)
        if frame["operation"] in {"cancel", "close"}:
            released = await self._stop(row, "cancelled" if frame["operation"] == "cancel" else "closed")
            if not released:
                reply = wire.canonical(json.loads(reply) | {"code": "pending"})
        return reply

    async def revoke(self):
        self._same_loop()
        self._closed, self._key = True, b""
        row = self._row
        if row is not None:
            await self._stop(row, "cancelled")
        return self.snapshot()

    async def revoke_admission(self, raw):
        """Trusted private-channel cancellation, including before admit arrives.

        The production bridge must deliver this before accepting queued work.
        This is not a public HTTP route and does not turn a signature into live
        consent. The original signed proof only identifies the parent to stop.
        """
        self._same_loop()
        if self._closed:
            return self.snapshot()
        p = _decode(raw, self._key, self._boot)
        if p["nonce"] not in self._seen and len(self._seen) >= 64:
            raise wire.PortError("admission_replayed")
        self._seen.add(p["nonce"])
        row = self._row
        if row is not None and row["nonce"] == p["nonce"]:
            await self._stop(row, "cancelled")
        return self.snapshot()

    async def observe_cleanup(self, cap):
        row = self._owned(cap)
        if not row["stop"]:
            raise wire.PortError("cleanup_not_started")
        await self._stop(row, row["stop"])
        return self.snapshot()

    def snapshot(self):
        row = self._row
        return {"closed": self._closed, "busy": row is not None, "cleanupFailed": self._failed,
                "admissionsSeen": len(self._seen), "service": row["service"].snapshot() if row and row["service"] else None}

    def session_snapshot(self, cap):
        return self._owned(cap)["service"].snapshot()
