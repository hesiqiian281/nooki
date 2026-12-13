"""Default-off OFFLINE owner qualification contract over trusted private ports.

No election/discovery transport, OS calls, store opening, recovery, budget
construction or sender. Qualified means synthetic-contract eligible ONLY.
"""
from contextlib import contextmanager
import threading

from .computer_run_budget import ComputerRunBudget, RUNNING
from .local_agent_domain_publication import create_domain_publication

_CLAIMS, _SEEN_CAPS, _CLAIM_LOCK = {}, set(), threading.Lock()
MAX_DOMAINS, MAX_CLIENTS = 128, 128
_PEER = {"subject", "boot", "process", "alive", "closed"}
_PHYSICAL = {"account", "pool", "owner", "boot", "process", "lease", "threadId", "namespace",
             "held", "closed", "waitCode", "expiresAtMs"}
_STORE = {"proof", "account", "pool", "owner", "boot", "store", "epoch", "revision", "anchor", "progress"}
_CONTINUITY = {"proof", "account", "pool", "owner", "boot", "store", "epoch", "anchor", "progress",
               "previousOwner", "previousBoot", "previousProcess", "previousEpoch", "revocation"}
_PARENT = {"parent", "account", "pool", "owner", "boot", "budget", "accepted", "active", "expiresAtMs"}
_REASONS = {"owner_domain_denied", "owner_already_claimed", "owner_physical_denied", "owner_source_changed",
    "owner_peer_denied", "owner_expired", "owner_proof_denied", "owner_continuity_denied", "owner_revocation_denied",
    "owner_evidence_changed", "owner_clock_denied", "owner_not_qualified", "owner_publish_reused", "owner_busy",
    "owner_reentrant"}


class OwnerError(ValueError):
    pass


def _object(v):
    return type(v) is object


def _exact(v, keys):
    return type(v) is dict and set(v) == keys


def _integer(v, minimum=0):
    return type(v) is int and minimum <= v <= 9_007_199_254_740_991


def _same(value, pin):
    return _exact(value, set(pin)) and all(type(value[k]) is type(v) and value[k] == v for k, v in pin.items())


def create_owner_qualification(*, enabled=False, **ports):
    if type(enabled) is not bool:
        raise OwnerError("enablement_invalid")
    if not enabled:
        return None
    try:
        return _Qualification(**ports)
    except TypeError:
        raise OwnerError("owner_ports_invalid") from None


class _Ticket:
    __slots__ = ()


class _Client:
    __slots__ = ("_host", "_row")

    def __init__(self, host, row):
        self._host, self._row = host, row

    def __repr__(self):
        return "<offline owner qualification client>"

    def check(self):
        return self._host._check_client(self)


class _Qualification:
    def __init__(self, *, canonical_lookup, physical_lookup, peer_lookup, store_lookup,
                 continuity_lookup, revocation_lookup, parent_lookup, clock_ms):
        if not all(callable(v) for v in (canonical_lookup, physical_lookup, peer_lookup, store_lookup,
                                        continuity_lookup, revocation_lookup, parent_lookup, clock_ms)):
            raise OwnerError("owner_ports_invalid")
        self._keys, self._physical, self._peers = canonical_lookup, physical_lookup, peer_lookup
        self._stores, self._continuity, self._revocations = store_lookup, continuity_lookup, revocation_lookup
        self._parents, self._clock = parent_lookup, clock_ms
        self._thread, self._last, self._inside = threading.get_ident(), 0, False
        self._lock, self._rows, self._caps, self._clients = threading.RLock(), {}, {}, {}
        self._seen_parents = set()
        self._publication = create_domain_publication(enabled=True, key_lookup=self._keys, peer_lookup=self._peers)

    @contextmanager
    def _transaction(self):
        # Wrong-thread requests cannot publish, observe or release a thread-owned lease.
        if threading.get_ident() != self._thread:
            raise OwnerError("owner_thread_denied")
        with self._lock:
            if self._inside:
                raise OwnerError("owner_reentrant")
            self._inside = True
            try:
                yield
            finally:
                self._inside = False

    def _now(self):
        value = self._clock()
        if not _integer(value, self._last):
            raise OwnerError("owner_clock_denied")
        self._last = value
        return value

    def _key(self, cap):
        if not _object(cap):
            raise OwnerError("owner_domain_denied")
        v = self._keys(cap)
        if not _exact(v, {"account", "pool"}) or not all(_object(x) for x in v.values()):
            raise OwnerError("owner_domain_denied")
        return dict(v)

    def _peer(self, subject, boot, process, *, alive, closed):
        p = self._peers(subject)
        if (not _exact(p, _PEER) or p["subject"] is not subject or p["boot"] is not boot
                or p["process"] is not process or p["alive"] is not alive or p["closed"] is not closed):
            raise OwnerError("owner_peer_denied")

    def _owned(self, ticket):
        if type(ticket) is not _Ticket or ticket not in self._rows:
            raise OwnerError("owner_ticket_denied")
        return self._rows[ticket]

    def _deny(self, row, code, error=None):
        if type(error) is OwnerError and error.args and type(error.args[0]) is str and error.args[0] in _REASONS:
            code = error.args[0]
        row["stop"] = row["stop"] or code
        row["phase"] = "unavailable"
        raise OwnerError(row["stop"])

    def acquire_owner(self, domain_cap, physical_lease):
        with self._transaction():
            if not _object(domain_cap) or domain_cap in self._caps or len(self._rows) >= MAX_DOMAINS:
                raise OwnerError("owner_domain_reused")
            with _CLAIM_LOCK:
                if domain_cap in _SEEN_CAPS or len(_SEEN_CAPS) >= MAX_DOMAINS:
                    raise OwnerError("owner_domain_reused")
                _SEEN_CAPS.add(domain_cap)  # source failure cannot revive the cap through a new factory
            ticket = _Ticket()
            row = dict(cap=domain_cap, lease=physical_lease, phase="unproven", stop="", key=None,
                       physical=None, store=None, continuity=None, domain=None, cleanupFailed=False)
            self._rows[ticket], self._caps[domain_cap] = row, ticket
            try:
                row["key"] = self._key(domain_cap)
                key = tuple(row["key"][k] for k in ("account", "pool"))
                with _CLAIM_LOCK:
                    if key in _CLAIMS or len(_CLAIMS) >= MAX_DOMAINS:
                        raise OwnerError("owner_already_claimed")
                    _CLAIMS[key] = ticket  # early qualification tombstone, even failed proof/physical source
                p = self._physical(physical_lease) if _object(physical_lease) else None
                if _exact(p, _PHYSICAL) and type(p["waitCode"]) is int and p["waitCode"] == 258:
                    raise OwnerError("owner_busy")
                if (not _exact(p, _PHYSICAL) or any(not _object(p[k]) for k in
                        ("account", "pool", "owner", "boot", "process", "lease", "namespace"))
                        or p["lease"] is not physical_lease or any(p[k] is not row["key"][k] for k in ("account", "pool"))
                        or p["threadId"] != self._thread or type(p["threadId"]) is not int
                        or p["held"] is not True or p["closed"] is not False
                        or type(p["waitCode"]) is not int or p["waitCode"] not in (0, 128)
                        or not _integer(p["expiresAtMs"], 1)):
                    raise OwnerError("owner_physical_denied")
                row["physical"] = dict(p)
                self._base(row)
                row["phase"] = "physical_held_unproven"
                return ticket
            except Exception as error:
                self._deny(row, "owner_acquire_denied", error)

    def _base(self, row):
        if row["stop"]:
            raise OwnerError(row["stop"])
        pin = row["physical"]
        if self._key(row["cap"]) != row["key"] or not _same(self._physical(row["lease"]), pin):
            raise OwnerError("owner_source_changed")
        self._peer(pin["owner"], pin["boot"], pin["process"], alive=True, closed=False)
        if self._key(row["cap"]) != row["key"] or not _same(self._physical(row["lease"]), pin):
            raise OwnerError("owner_source_changed")
        if self._now() >= pin["expiresAtMs"]:
            raise OwnerError("owner_expired")

    def _proofs(self, row, store_proof, continuity_proof):
        if not _object(store_proof) or not _object(continuity_proof):
            raise OwnerError("owner_proof_denied")
        s, c = self._stores(store_proof), self._continuity(continuity_proof)
        p = row["physical"]
        if (not _exact(s, _STORE) or not _exact(c, _CONTINUITY) or s["proof"] is not store_proof
                or c["proof"] is not continuity_proof or any(not _object(s[k]) for k in
                    ("account", "pool", "owner", "boot", "store", "anchor"))
                or any(s[k] is not row["key"][k] for k in ("account", "pool"))
                or s["owner"] is not p["owner"] or s["boot"] is not p["boot"]
                or not _integer(s["epoch"], 1) or not _integer(s["progress"])
                or type(s["revision"]) is not str or not 1 <= len(s["revision"]) <= 48
                or any(type(c[k]) is not type(s[k]) or c[k] != s[k]
                       for k in ("account", "pool", "owner", "boot", "store", "epoch", "anchor", "progress"))):
            raise OwnerError("owner_proof_denied")
        if c["previousOwner"] is None:
            if any(c[k] is not None for k in ("previousBoot", "previousProcess", "revocation")) or type(c["previousEpoch"]) is not int or c["previousEpoch"] != 0:
                raise OwnerError("owner_continuity_denied")
        else:
            if (any(not _object(c[k]) for k in ("previousOwner", "previousBoot", "previousProcess", "revocation"))
                    or c["previousOwner"] is p["owner"] or not _integer(c["previousEpoch"], 1)
                    or c["previousEpoch"] >= c["epoch"]):
                raise OwnerError("owner_continuity_denied")
            f = self._revocations(c["revocation"])
            expected = dict(proof=c["revocation"], owner=c["previousOwner"], boot=c["previousBoot"],
                            process=c["previousProcess"], store=c["store"], epoch=c["previousEpoch"])
            if not _same(f, expected):
                raise OwnerError("owner_revocation_denied")
            self._peer(c["previousOwner"], c["previousBoot"], c["previousProcess"], alive=False, closed=True)
        return dict(s), dict(c)

    def publish_verified_owner(self, ticket, store_proof, continuity_proof):
        with self._transaction():
            r = self._owned(ticket)
            try:
                if r["phase"] != "physical_held_unproven":
                    raise OwnerError("owner_publish_reused")
                self._base(r)
                r["store"], r["continuity"] = self._proofs(r, store_proof, continuity_proof)
                self._base(r)  # source reads spend the original physical qualification window
                r["domain"] = self._publication.publish(r["cap"], owner=r["physical"]["owner"], boot=r["physical"]["boot"],
                    store=r["store"]["store"], epoch=r["store"]["epoch"], revision=r["store"]["revision"])
                self._guard(r)
                r["phase"] = "qualified_offline"
                return dict(code="owner_qualified_offline", productionReady=False)
            except Exception as error:
                self._deny(r, "owner_publish_denied", error)

    def _guard(self, r):
        self._base(r)
        if self._proofs(r, r["store"]["proof"], r["continuity"]["proof"]) != (r["store"], r["continuity"]):
            raise OwnerError("owner_evidence_changed")
        self._publication.lookup(r["domain"])
        self._base(r)
        if self._proofs(r, r["store"]["proof"], r["continuity"]["proof"]) != (r["store"], r["continuity"]):
            raise OwnerError("owner_evidence_changed")
        self._base(r)
        if self._now() >= r["physical"]["expiresAtMs"]:
            raise OwnerError("owner_expired")

    def lookup_existing(self, domain_cap, parent_proof):
        with self._transaction():
            if not _object(domain_cap) or domain_cap not in self._caps or not _object(parent_proof):
                raise OwnerError("owner_lookup_denied")
            r = self._owned(self._caps[domain_cap])
            try:
                if r["phase"] != "qualified_offline":
                    raise OwnerError("owner_not_qualified")
                self._guard(r)
            except Exception as error:
                self._deny(r, "owner_lookup_denied", error)
            if parent_proof in self._seen_parents or len(self._clients) >= MAX_CLIENTS:
                raise OwnerError("owner_parent_reused")
            self._seen_parents.add(parent_proof)
            try:
                parent = self._parents(parent_proof)
            except Exception:
                raise OwnerError("owner_parent_denied") from None
            client_row = dict(owner=r, proof=parent_proof, parent=dict(parent) if type(parent) is dict else parent,
                              stop=False, limits=None)
            client = _Client(self, client_row)
            self._clients[client] = client_row
            self._parent(client_row)
            try:
                self._guard(r)
            except Exception as error:
                self._deny(r, "owner_lookup_denied", error)
            self._parent(client_row)
            return client

    def _parent(self, c):
        try:
            self._parent_checked(c)
        except Exception:
            c["stop"] = True
            raise OwnerError("owner_parent_denied") from None

    def _parent_checked(self, c):
        p, r = self._parents(c["proof"]), c["owner"]
        if (c["stop"] or not _exact(p, _PARENT) or p != c["parent"] or p["parent"] is not c["proof"]
                or any(p[k] is not r["key"][k] for k in ("account", "pool"))
                or p["owner"] is not r["physical"]["owner"] or p["boot"] is not r["physical"]["boot"]
                or p["accepted"] is not True or p["active"] is not True or type(p["budget"]) is not ComputerRunBudget
                or p["budget"].outcome != RUNNING or not _integer(p["expiresAtMs"], 1)):
            c["stop"] = True
            raise OwnerError("owner_parent_denied")
        b = p["budget"]
        limits = (b.max_requests, b.max_output_tokens, b.reported_total_limit)
        snap = b.snapshot()
        if (c["limits"] is not None and c["limits"] != limits or snap["modelCallsOutstanding"]
                or snap["usageReceiptsMissing"] or snap["usageReceiptsIncomplete"] or b.requests >= b.max_requests):
            c["stop"] = True
            raise OwnerError("owner_parent_denied")
        b.check_tokens()
        c["limits"] = limits
        if self._now() >= min(p["expiresAtMs"], r["physical"]["expiresAtMs"]):
            c["stop"] = True
            raise OwnerError("owner_parent_expired")

    def _check_client(self, client):
        with self._transaction():
            if type(client) is not _Client or self._clients.get(client) is not client._row:
                raise OwnerError("owner_client_denied")
            c = client._row
            try:
                self._guard(c["owner"])
            except Exception as error:
                self._deny(c["owner"], "owner_lookup_denied", error)
            self._parent(c)
            try:
                self._guard(c["owner"])
            except Exception as error:
                self._deny(c["owner"], "owner_lookup_denied", error)
            self._parent(c)
            return dict(code="owner_qualified_offline", productionReady=False, globalHardLimitGuaranteed=False)

    def revoke(self, ticket):
        with self._transaction():
            r = self._owned(ticket)
            if r["phase"] == "closed":
                return  # delayed stop cannot reopen already observed cleanup
            r["stop"] = r["stop"] or "owner_revoked"
            r["phase"] = "revoking"  # synchronous revocation; no IO/sender/lock release here

    def observe_close(self, ticket):
        with self._transaction():
            r = self._owned(ticket)
            if not r["stop"]:
                raise OwnerError("owner_stop_required")
            if r["phase"] == "closed":
                return True
            if r["cleanupFailed"] or r["physical"] is None:
                return False
            try:
                p = self._physical(r["lease"])
                pin = r["physical"]
                stable = _PHYSICAL-{"held", "closed"}
                if not _exact(p, _PHYSICAL) or not _same({k:p[k] for k in stable}, {k:pin[k] for k in stable}):
                    raise ValueError()
                peer = self._peers(pin["owner"])
                if not _exact(peer, _PEER) or any(peer[k] is not pin[x] for k, x in
                        (("subject", "owner"), ("boot", "boot"), ("process", "process"))):
                    raise ValueError()
                if p["held"] is False and p["closed"] is True and peer["alive"] is False and peer["closed"] is True:
                    r["phase"] = "closed"
                    return True
                return False
            except Exception:
                r["cleanupFailed"] = True
                return False

    def snapshot(self, ticket):
        with self._transaction():
            r = self._owned(ticket)
            return dict(scope="offline_owner_qualification_only", phase=r["phase"], reason=r["stop"],
                cleanupPending=bool(r["stop"]) and r["phase"] != "closed", cleanupFailed=r["cleanupFailed"],
                productionReady=False, productionDiscoveryImplemented=False, globalHardLimitGuaranteed=False)
