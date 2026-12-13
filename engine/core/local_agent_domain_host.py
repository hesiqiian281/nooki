"""Default-off private boot adapter over ORIGINAL pre-admitted domain clients.

No DB opener, budget constructor, provider, child spawn or production route.
The trusted Python parent producer must register objects before wire admission.
"""
import secrets
import threading
import time

from . import local_agent_runtime_contract as wire
from .local_agent_acceptance import _decode
from .local_agent_domain_directory import (
    _Client, DomainDirectoryError, check_transport_client, mark_transport_unknown,
)

VERSION = "local-agent-domain-host-v1"
_BOUND, _LOCK = set(), threading.Lock()


def create_domain_host(*, enabled=False, **ports):
    if type(enabled) is not bool:
        raise wire.PortError("enablement_invalid")
    return _Host(**ports) if enabled else None


class _Host:
    def __init__(self, *, key, boot_ref, configuration, clock_ms=None, wall_ms=None):
        if (type(key) is not bytes or len(key) != 32 or type(boot_ref) is not str
                or not wire.ID.fullmatch(boot_ref) or not callable(configuration)):
            raise wire.PortError("domain_host_ports_invalid")
        self._key, self._boot, self._configuration = key, boot_ref, configuration
        self._clock = clock_ms or (lambda: int(time.monotonic()*1000))
        self._wall = wall_ms or (lambda: int(time.time()*1000))
        if not callable(self._clock) or not callable(self._wall):
            raise wire.PortError("domain_host_ports_invalid")
        self._last, self._wall_last, self._row = 0, 0, None
        self._closed, self._pending = False, False
        self._registry_lease = None

    def _now(self):
        mono, wall = self._clock(), self._wall()
        if (type(mono) is not int or type(wall) is not int
                or not self._last <= mono <= 9_007_199_254_740_991
                or not self._wall_last <= wall <= 9_007_199_254_740_991):
            raise wire.PortError("domain_host_clock_denied")
        self._last, self._wall_last = mono, wall
        return mono, wall

    def register(self, admission, requests, *, binding, expires_at_ms, remaining_ms, _registry_lease=None):
        """Trusted host only. No wire operation exposes register or new budget."""
        if (self._closed or self._row is not None or type(admission) is not _Client
                or not wire.binding(binding) or binding["bootRef"] != self._boot
                or type(requests) is not tuple or not 1 <= len(requests) <= 8
                or any(type(r) is not object for r in requests) or len(set(requests)) != len(requests)
                or not wire.integer(expires_at_ms, minimum=1) or not wire.integer(remaining_ms, 30000, 1)):
            raise wire.PortError("domain_host_registration_denied")
        from .local_agent_domain_registry import claim_host_registration
        self._registry_lease = claim_host_registration(admission, self, _registry_lease)
        check_transport_client(admission)
        mono, wall = self._now()
        remaining = min(remaining_ms, expires_at_ms-wall,
                        admission._row["parent"]["expiresAtMs"]-mono)
        if remaining <= 0:
            raise wire.PortError("domain_host_expired")
        with _LOCK:
            if admission in _BOUND or len(_BOUND) >= 128:
                raise wire.PortError("domain_host_registration_denied")
            _BOUND.add(admission)
        ref = secrets.token_hex(24)
        self._row = dict(ref=ref, client=admission, binding=dict(binding), expires=expires_at_ms,
            deadline=mono+remaining, used=False, admitted=False, stop=False,
            requests={secrets.token_hex(24): r for r in requests}, seen=set(), tickets={}, attempted=set(), cleaned=False)
        return ref

    def _guard(self):
        row = self._row
        if self._closed or row is None or row["stop"]:
            raise wire.PortError("domain_host_closed")
        try:
            mono, wall = self._now()
            if mono >= row["deadline"] or wall >= row["expires"]:
                raise wire.PortError("domain_host_expired")
            check_transport_client(row["client"])
            if self._registry_lease is not None:
                self._registry_lease._guard(self)
            mono, wall = self._now()
            if mono >= row["deadline"] or wall >= row["expires"]:
                raise wire.PortError("domain_host_expired")
            return row
        except Exception:
            row["stop"] = True
            raise wire.PortError("domain_host_guard_denied") from None

    def handle(self, operation, payload):
        row = self._guard()
        try:
            if operation == "admit":
                if (not wire.exact(payload, {"parentRef", "proof"})
                        or payload["parentRef"] != row["ref"] or row["used"]):
                    raise wire.PortError("domain_host_admission_denied")
                row["used"] = True
                claim = _decode(payload["proof"], self._key, self._boot)
                if (any(claim[k] != v for k, v in row["binding"].items())
                        or claim["expiresAtMs"] > row["expires"]):
                    raise wire.PortError("domain_host_binding_denied")
                config = self._configuration()
                recipient = wire.configuration(config)
                if (recipient["revision"] != claim["recipientRevision"]
                        or config["policyRevision"] != claim["policyRevision"]
                        or config["networkRevision"] != claim["networkRevision"]):
                    raise wire.PortError("domain_host_configuration_denied")
                mono, wall = self._now()
                row["deadline"] = min(row["deadline"], mono+claim["remainingMs"],
                                      mono+claim["expiresAtMs"]-wall)
                row["expires"] = min(row["expires"], claim["expiresAtMs"])
                row["config"] = wire.canonical(config)
                self._guard()
                row["admitted"] = True
                return dict(code="domain_admitted", domainVersion=VERSION, requests=list(row["requests"]))
            if (operation != "domain" or not row["admitted"]
                    or not wire.exact(payload, {"parentRef", "op", "ref"})
                    or payload["parentRef"] != row["ref"]
                    or type(payload["ref"]) is not str or not wire.ID.fullmatch(payload["ref"])):
                raise wire.PortError("domain_host_request_denied")
            self._check_config(row)
            op, ref = payload["op"], payload["ref"]
            if op == "reserve":
                if ref not in row["requests"] or ref in row["seen"]:
                    raise wire.PortError("domain_host_request_denied")
                row["seen"].add(ref)
                ticket = row["client"].reserve(row["requests"][ref])
                ticket_ref = secrets.token_hex(24)
                row["tickets"][ticket_ref] = ticket
                result = dict(code="reserved", ticketRef=ticket_ref)
            else:
                if op not in ("dispatch", "cancel") or ref not in row["tickets"]:
                    raise wire.PortError("domain_host_request_denied")
                if op == "dispatch":
                    row["attempted"].add(ref)
                result = getattr(row["client"], op)(row["tickets"][ref])
            self._check_config(row)
            self._guard()
            return result
        except DomainDirectoryError as error:
            if str(error) in {"journal_exhausted", "journal_usage_unknown", "journal_dispatch_denied", "journal_capacity"}:
                return dict(code=str(error))
            self.close()
            raise wire.PortError("domain_host_action_denied") from None
        except Exception:
            self.close()
            raise wire.PortError("domain_host_request_denied") from None

    def _check_config(self, row):
        if wire.canonical(self._configuration()) != row["config"]:
            raise wire.PortError("domain_host_configuration_changed")

    def check_reply(self):
        row = self._guard()
        if row["admitted"]:
            self._check_config(row)
            self._guard()

    def close(self):
        self._closed = True
        row = self._row
        if row and not row["cleaned"]:
            row["cleaned"] = True
            row["stop"] = True
            for ref in row["attempted"]:
                try:
                    mark_transport_unknown(row["client"], row["tickets"][ref])
                except Exception:
                    self._pending = True
        return not self._pending

    def snapshot(self):
        row = self._row
        return dict(scope="private_pre_registered_domain_host", closed=self._closed, cleanupPending=self._pending,
            admitted=bool(row and row["admitted"]), requestsUsed=len(row["seen"]) if row else 0,
            dispatchIntents=len(row["attempted"]) if row else 0,
            productionDiscoveryImplemented=False, globalHardLimitGuaranteed=False)
