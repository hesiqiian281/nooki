"""Default-off PRIVATE in-process publication candidate, not IPC discovery.

Trusted host lookup supplies canonical account/pool OBJECTS, never user aliases.
No restart takeover, persistent uniqueness, account scan, sender or DB opener.
"""
from contextlib import contextmanager
import threading

_CLAIMS, _CLAIM_LOCK = {}, threading.Lock()
MAX_DOMAINS = 128


class PublicationError(ValueError):
    pass


def create_domain_publication(*, enabled=False, key_lookup=None, peer_lookup=None):
    if type(enabled) is not bool:
        raise PublicationError("enablement_invalid")
    if not enabled:
        return None
    if not callable(key_lookup) or not callable(peer_lookup):
        raise PublicationError("publication_ports_invalid")
    return _Publication(key_lookup, peer_lookup)


class _Publication:
    def __init__(self, keys, peers):
        self._keys, self._peers = keys, peers
        self._rows, self._domains, self._proofs = {}, {}, {}
        self._lock, self._inside = threading.RLock(), False

    @contextmanager
    def _transaction(self):
        with self._lock:
            if self._inside:
                raise PublicationError("publication_reentrant")
            self._inside = True
            try:
                yield
            finally:
                self._inside = False

    def _key(self, proof):
        if type(proof) is not object or proof in self._proofs and self._proofs[proof] is None:
            raise PublicationError("publication_key_denied")
        if proof not in self._proofs and len(self._proofs) >= MAX_DOMAINS:
            raise PublicationError("publication_capacity")
        previous = self._proofs.get(proof)
        self._proofs[proof] = None  # unavailable/malformed sources cannot revive this proof
        try:
            value = self._keys(proof)
            if type(value) is not dict or set(value) != {"account", "pool"} or any(type(v) is not object for v in value.values()):
                raise ValueError()
            key = value["account"], value["pool"]
            if previous is not None and key != previous:
                raise PublicationError("publication_key_changed")
            self._proofs[proof] = key
            return key
        except PublicationError:
            raise
        except Exception:
            raise PublicationError("publication_key_denied") from None

    def _check(self, row):
        if row["stop"]:
            raise PublicationError(row["stop"])
        try:
            if self._key(row["proof"]) != row["key"]:
                raise PublicationError("publication_key_changed")
            value = self._peers(row["pin"]["owner"])
            if (type(value) is not dict or set(value) != {"subject", "boot", "process", "alive", "closed"}
                    or value["subject"] is not row["pin"]["owner"] or value["boot"] is not row["pin"]["boot"]
                    or type(value["process"]) is not object or value["alive"] is not True or value["closed"] is not False
                    or row["instance"] is not None and value["process"] is not row["instance"]):
                raise ValueError()
            row["instance"] = value["process"]
            if self._key(row["proof"]) != row["key"]:
                raise PublicationError("publication_key_changed")
        except PublicationError as error:
            row["stop"] = str(error)
            raise
        except Exception:
            row["stop"] = "publication_peer_unavailable"
            raise PublicationError("publication_peer_unavailable") from None

    def publish(self, proof, *, owner, boot, store, epoch, revision):
        """Trusted host management only; do not expose to clients/renderer."""
        with self._transaction():
            key = self._key(proof)
            if (any(type(v) is not object for v in (owner, boot, store)) or type(epoch) is not int
                    or not 1 <= epoch <= 9_007_199_254_740_991 or type(revision) is not str or not 1 <= len(revision) <= 48):
                raise PublicationError("publication_binding_denied")
            with _CLAIM_LOCK:
                if key in _CLAIMS:
                    raise PublicationError("publication_already_owned")
                if len(_CLAIMS) >= MAX_DOMAINS:
                    raise PublicationError("publication_capacity")
                _CLAIMS[key] = self  # retain failed/dead/lost-ACK tombstones; never reset on GC
            domain = object()
            row = dict(pin=dict(owner=owner, boot=boot, store=store, epoch=epoch, revision=revision),
                instance=None, stop="", proof=proof, key=key)
            self._domains[key], self._rows[domain] = domain, row
            self._check(row)
            return domain

    def resolve_for(self, proof):
        with self._transaction():
            key = self._key(proof)
            if key not in self._domains:
                raise PublicationError("publication_not_found")
            domain = self._domains[key]
            self._check(self._rows[domain])
            return domain  # read-only discovery, no allocation/refund/republication

    def lookup(self, domain):
        with self._transaction():
            if type(domain) is not object or domain not in self._rows:
                raise PublicationError("publication_domain_denied")
            row = self._rows[domain]
            self._check(row)
            return dict(row["pin"])

    def snapshot(self):
        with self._transaction():
            return dict(scope="private_process_publication_only", domains=len(self._rows),
                failed=sum(bool(r["stop"]) for r in self._rows.values()),
                crossProcessDiscoveryImplemented=False, restartTakeoverImplemented=False, globalHardLimitGuaranteed=False)
