"""D2-1b default-off, in-process directory/capability contract with trusted ports.

Ports supply fixture-owned identities. This does NOT implement OS authentication,
IPC discovery, persistent fencing authority, journal recovery or provider calls.
Do not expose this factory or its management surface to task clients.
"""
from contextlib import contextmanager
import secrets
import threading

from .local_agent_domain_budget import PARTICIPANTS
from .local_agent_domain_journal import DomainJournalError

MAX_DOMAINS, MAX_PARENTS, MAX_ATTEMPTS = 128, 128, 128


class DomainDirectoryError(ValueError):
    pass


def _integer(value, minimum=0, maximum=9_007_199_254_740_991):
    return type(value) is int and minimum <= value <= maximum


def _exact(value, keys):
    return type(value) is dict and set(value) == set(keys)


def _opaque(value):
    return type(value) is object


def create_domain_directory(*, enabled=False, **ports):
    if type(enabled) is not bool:
        raise DomainDirectoryError("enablement_invalid")
    return _Directory(**ports) if enabled else None


def check_transport_client(client):
    """Trusted transport recheck; never admits a parent or creates a grant."""
    if type(client) is not _Client:
        raise DomainDirectoryError("directory_client_denied")
    directory = client._directory
    with directory._transaction():
        if directory._clients.get(client) is not client._row:
            raise DomainDirectoryError("directory_client_denied")
        directory._guard(client._row)


def mark_transport_unknown(client, ticket):
    """Trusted host state-only cleanup after loss/expiry; not a client RPC.

No ordinary action guard is bypassed to act, send, refund or extend a task.
The original exact journal/parent/attempt/epoch still validates the mutation.
"""
    if type(client) is not _Client:
        raise DomainDirectoryError("directory_client_denied")
    directory = client._directory
    with directory._transaction():
        if client not in directory._clients or directory._clients[client] is not client._row:
            raise DomainDirectoryError("directory_client_denied")
        row = client._row
        if type(ticket) is not _Ticket or ticket not in row["attempts"]:
            raise DomainDirectoryError("directory_ticket_denied")
        try:
            return row["domain"]["journal"].mark_transport_unknown(parent_id=row["parentId"], attempt_id=row["attempts"][ticket])
        except Exception:
            raise DomainDirectoryError("directory_cleanup_pending") from None


class _Ticket:
    __slots__ = ()


class _Client:
    __slots__ = ("_directory", "_row")

    def __init__(self, directory, row):
        self._directory, self._row = directory, row

    def __repr__(self):
        return "<private domain client>"

    def reserve(self, request):
        return self._directory._operate(self, "reserve", request)

    def dispatch(self, ticket):
        return self._directory._operate(self, "dispatch", ticket)

    def cancel(self, ticket):
        return self._directory._operate(self, "cancel", ticket)


class _Directory:
    def __init__(self, *, domain_lookup, peer_lookup, parent_lookup, bound_lookup,
                 handover_lookup, journal_lookup, clock_ms):
        if not all(callable(port) for port in (domain_lookup, peer_lookup, parent_lookup, bound_lookup,
                                               handover_lookup, journal_lookup, clock_ms)):
            raise DomainDirectoryError("directory_ports_invalid")
        self._resolve, self._peers, self._parents, self._bounds = domain_lookup, peer_lookup, parent_lookup, bound_lookup
        self._handover, self._journals, self._clock = handover_lookup, journal_lookup, clock_ms
        self._lock, self._inside, self._last = threading.RLock(), False, 0
        self._domains, self._stores, self._clients = {}, {}, {}
        self._seen_parents, self._seen_handover = set(), set()

    def __repr__(self):
        return "<private domain directory>"

    @contextmanager
    def _transaction(self):
        with self._lock:
            if self._inside:
                raise DomainDirectoryError("directory_reentrant")
            self._inside = True
            try:
                yield
            finally:
                self._inside = False

    def _now(self):
        try:
            now = self._clock()
            if not _integer(now, self._last):
                raise ValueError()
            self._last = now
            return now
        except Exception:
            # A restored clock cannot revive any existing client/domain.
            for row in self._domains.values():
                if row is not None:
                    row["stop"] = "directory_clock_invalid"
            raise DomainDirectoryError("directory_clock_invalid") from None

    def _lookup(self, port, *args):
        try:
            return port(*args)
        except Exception:
            raise DomainDirectoryError("directory_source_unavailable") from None

    def _pin(self, domain):
        value = self._lookup(self._resolve, domain)
        if (not _exact(value, ("owner", "boot", "store", "epoch", "revision"))
                or not all(_opaque(value[k]) for k in ("owner", "boot", "store"))
                or not _integer(value["epoch"], 1) or type(value["revision"]) is not str
                or not 1 <= len(value["revision"]) <= 48):
            raise DomainDirectoryError("directory_discovery_denied")
        return dict(value)

    def _peer(self, subject, boot, *, exited=False):
        value = self._lookup(self._peers, subject)
        if (not _exact(value, ("subject", "boot", "process", "alive", "closed"))
                or value["subject"] is not subject or value["boot"] is not boot or not _opaque(value["process"])
                or type(value["alive"]) is not bool or type(value["closed"]) is not bool
                or value["alive"] is exited or value["closed"] is not exited):
            raise DomainDirectoryError("directory_peer_denied")
        return value["process"]

    def _journal(self, pin):
        journal = self._lookup(self._journals, pin["store"], pin["epoch"])
        try:
            valid = all(callable(getattr(journal, k, None)) for k in ("snapshot", "reserve", "dispatch", "cancel"))
        except Exception:
            valid = False
        if not valid:
            raise DomainDirectoryError("directory_journal_unavailable")
        snap = self._lookup(journal.snapshot)
        if (type(snap) is not dict or snap.get("scope") != "owned_shared_journal"
                or type(snap.get("ownerEpoch")) is not int or snap["ownerEpoch"] != pin["epoch"]
                or snap.get("globalHardLimitGuaranteed") is not False):
            raise DomainDirectoryError("directory_journal_unavailable")
        return journal

    def _domain(self, domain):
        if domain not in self._domains:
            if len(self._domains) >= MAX_DOMAINS:
                raise DomainDirectoryError("directory_capacity")
            self._domains[domain] = None  # failed discovery cannot reset this identity
            pin = self._pin(domain)
            if pin["store"] in self._stores:
                raise DomainDirectoryError("directory_store_aliased")
            self._stores[pin["store"]] = domain
            row = dict(pin=pin, process=self._peer(pin["owner"], pin["boot"]), journal=self._journal(pin), stop="")
            self._domains[domain] = row
        row = self._domains[domain]
        if row is None:
            raise DomainDirectoryError("directory_discovery_failed")
        return row

    def _parent(self, proof):
        value = self._lookup(self._parents, proof)
        if (not _exact(value, ("parent", "domain", "caller", "callerBoot", "participant", "expiresAtMs", "active"))
                or value["parent"] is not proof or not all(_opaque(value[k]) for k in ("domain", "caller", "callerBoot"))
                or type(value["participant"]) is not str or value["participant"] not in PARTICIPANTS
                or not _integer(value["expiresAtMs"], 1) or value["active"] is not True):
            raise DomainDirectoryError("directory_parent_denied")
        return dict(value)

    def admit(self, proof):
        with self._transaction():
            if not _opaque(proof) or proof in self._seen_parents:
                raise DomainDirectoryError("directory_parent_denied")
            if len(self._seen_parents) >= MAX_PARENTS:
                raise DomainDirectoryError("directory_capacity")
            self._seen_parents.add(proof)
            now = self._now()
            parent = self._parent(proof)
            if not now < parent["expiresAtMs"] <= now + 30000:
                raise DomainDirectoryError("directory_expired")
            row = dict(parent=parent, domain=self._domain(parent["domain"]), proof=proof,
                process=self._peer(parent["caller"], parent["callerBoot"]), parentId=secrets.token_hex(24),
                attempts={}, requests=set(), stop="")
            self._guard(row)
            client = _Client(self, row)
            self._clients[client] = row
            return client

    def _guard(self, row):
        domain, parent = row["domain"], row["parent"]
        if row["stop"]:
            raise DomainDirectoryError(row["stop"])
        if domain["stop"]:
            raise DomainDirectoryError(domain["stop"])
        self._check_domain(row)
        try:
            if (self._parent(row["proof"]) != parent
                    or self._peer(parent["caller"], parent["callerBoot"]) is not row["process"]):
                raise DomainDirectoryError("directory_parent_changed")
            if self._now() >= parent["expiresAtMs"]:
                raise DomainDirectoryError("directory_expired")
        except DomainDirectoryError as error:
            row["stop"] = str(error)
            raise
        # Parent/clock ports can consume time or invalidate discovery. No retry:
        # one final read rejects a late change and preserves any committed hold.
        self._check_domain(row)
        if self._now() >= parent["expiresAtMs"]:
            row["stop"] = "directory_expired"
            raise DomainDirectoryError("directory_expired")

    def _check_domain(self, row):
        domain, parent = row["domain"], row["parent"]
        try:
            if self._domains[parent["domain"]] is not domain:
                raise DomainDirectoryError("directory_generation_changed")
            if (self._pin(parent["domain"]) != domain["pin"]
                    or self._peer(domain["pin"]["owner"], domain["pin"]["boot"]) is not domain["process"]
                    or self._journal(domain["pin"]) is not domain["journal"]):
                raise DomainDirectoryError("directory_source_changed")
        except DomainDirectoryError as error:
            domain["stop"] = str(error)
            raise

    def _operate(self, client, operation, value):
        with self._transaction():
            if type(client) is not _Client or client not in self._clients:
                raise DomainDirectoryError("directory_client_denied")
            row = self._clients[client]
            self._guard(row)
            if operation == "reserve":
                if not _opaque(value) or value in row["requests"]:
                    raise DomainDirectoryError("directory_request_denied")
                if len(row["requests"]) >= MAX_ATTEMPTS:
                    raise DomainDirectoryError("directory_capacity")
                row["requests"].add(value)  # even failed/lost authorization is not replayed
                bound = self._lookup(self._bounds, row["proof"], value)
                if (not _exact(bound, ("parent", "request", "inputBound", "outputCap"))
                        or bound["parent"] is not row["proof"] or bound["request"] is not value
                        or not _integer(bound["inputBound"], 0, 1_000_000_000)
                        or not _integer(bound["outputCap"], 1, 32768)):
                    raise DomainDirectoryError("directory_bound_denied")
                self._guard(row)  # lookup time belongs to the ORIGINAL parent deadline
                attempt, ticket = secrets.token_hex(24), _Ticket()
                self._call(row, "reserve", parent_id=row["parentId"], attempt_id=attempt,
                    participant=row["parent"]["participant"], input_bound=bound["inputBound"],
                    output_cap=bound["outputCap"], expires_at_ms=row["parent"]["expiresAtMs"])
                row["attempts"][ticket] = attempt
                self._guard(row)  # lost/late acknowledgement cannot become a usable grant
                return ticket
            if type(value) is not _Ticket or value not in row["attempts"]:
                raise DomainDirectoryError("directory_ticket_denied")
            result = self._call(row, operation, parent_id=row["parentId"], attempt_id=row["attempts"][value])
            self._guard(row)
            return {"code": result["code"]}  # no DB, IDs, epoch admin cap or recovery surface

    def _call(self, row, operation, **args):
        try:
            result = getattr(row["domain"]["journal"], operation)(**args)
            allowed = {"reserve": {"admitted"}, "dispatch": {"dispatched"}, "cancel": {"cancelled", "unknown", "expired"}}
            if (not _exact(result, ("code", "ownerEpoch")) or type(result["ownerEpoch"]) is not int
                    or result["ownerEpoch"] != row["domain"]["pin"]["epoch"]
                    or type(result["code"]) is not str or result["code"] not in allowed[operation]):
                raise ValueError()
            return result
        except DomainJournalError as error:
            if str(error) in {"journal_exhausted", "journal_usage_unknown", "journal_request_replayed",
                              "journal_expired", "journal_dispatch_denied", "journal_capacity"}:
                raise DomainDirectoryError(str(error)) from None
        except Exception:
            pass
        row["domain"]["stop"] = "directory_journal_unavailable"
        raise DomainDirectoryError("directory_journal_unavailable") from None

    def handover(self, proof):
        """Trusted host ONLY. Verifies external proof; never updates/recover DB."""
        with self._transaction():
            if not _opaque(proof) or proof in self._seen_handover or len(self._seen_handover) >= MAX_DOMAINS:
                raise DomainDirectoryError("directory_handover_denied")
            self._seen_handover.add(proof)
            value = self._lookup(self._handover, proof)
            keys = ("domain", "store", "oldOwner", "oldBoot", "oldProcess", "oldEpoch", "newOwner", "newBoot", "newProcess", "newEpoch")
            if (not _exact(value, keys) or not all(_opaque(value[k]) for k in keys if k not in {"oldEpoch", "newEpoch"})
                    or not _integer(value["oldEpoch"], 1) or not _integer(value["newEpoch"], 2)):
                raise DomainDirectoryError("directory_handover_denied")
            old = self._domains.get(value["domain"])
            if (old is None or value["store"] is not old["pin"]["store"]
                    or value["oldOwner"] is not old["pin"]["owner"] or value["oldBoot"] is not old["pin"]["boot"]
                    or value["oldProcess"] is not old["process"] or value["oldEpoch"] != old["pin"]["epoch"]
                    or value["newEpoch"] != value["oldEpoch"] + 1
                    or value["newOwner"] is value["oldOwner"] or value["newBoot"] is value["oldBoot"]
                    or value["newProcess"] is value["oldProcess"]):
                raise DomainDirectoryError("directory_handover_denied")
            if self._peer(value["oldOwner"], value["oldBoot"], exited=True) is not value["oldProcess"]:
                raise DomainDirectoryError("directory_handover_denied")
            pin = self._pin(value["domain"])
            if (pin["store"] is not value["store"] or pin["owner"] is not value["newOwner"]
                    or pin["boot"] is not value["newBoot"] or pin["epoch"] != value["newEpoch"]
                    or pin["revision"] != old["pin"]["revision"]
                    or self._peer(pin["owner"], pin["boot"]) is not value["newProcess"]):
                raise DomainDirectoryError("directory_handover_denied")
            journal = self._journal(pin)
            self._now()
            # Validate again after the journal/clock ports; no takeover or epoch
            # mutation is performed by this directory if any fact changed.
            if self._peer(value["oldOwner"], value["oldBoot"], exited=True) is not value["oldProcess"]:
                raise DomainDirectoryError("directory_handover_denied")
            if (self._pin(value["domain"]) != pin
                    or self._peer(pin["owner"], pin["boot"]) is not value["newProcess"]
                    or self._journal(pin) is not journal):
                raise DomainDirectoryError("directory_handover_denied")
            old["stop"] = "directory_generation_changed"
            self._domains[value["domain"]] = dict(pin=pin, process=value["newProcess"], journal=journal, stop="")
            return {"code": "handover_verified", "productionIdentityVerified": False}

    def snapshot(self):
        with self._transaction():
            return {"scope": "owned_identity_port_contract", "domains": len(self._domains), "clients": len(self._clients),
                "failedDomains": sum(row is None or bool(row["stop"]) for row in self._domains.values()),
                "productionIdentityVerified": False, "crossProcessDiscoveryImplemented": False,
                "globalHardLimitGuaranteed": False}
