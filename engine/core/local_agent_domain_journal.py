"""Default-off D2-1a shared SQLite metadata prototype, owned connections only.

No pathname opener, real owner discovery, takeover, sender, usage writer or
production assembly. FULL/DELETE is checked; Windows path trust is NOT proven.
"""
from contextlib import contextmanager
from datetime import date
import hashlib
import hmac
import re
import sqlite3

from .local_agent_domain_budget import PARTICIPANTS

_ID = re.compile(r"[a-f0-9]{48}\Z")
_REV = re.compile(r"[a-z][a-z0-9_-]{0,47}\Z")
_STATES = {"reserved", "dispatched", "unknown", "cancelled", "expired", "denied"}
_HELD = {"reserved", "dispatched", "unknown"}
MAX_ATTEMPTS = 128


class DomainJournalError(ValueError):
    pass


def _integer(value, minimum=0, maximum=1_000_000_000):
    return type(value) is int and minimum <= value <= maximum


def _identity(value):
    return type(value) is str and _ID.fullmatch(value) is not None


def _policy(value):
    try:
        return (type(value) is dict and set(value) == {"usageDay", "configuredLimit", "initialUsed", "revision"}
            and type(value["usageDay"]) is str and date.fromisoformat(value["usageDay"]).isoformat() == value["usageDay"]
            and _integer(value["configuredLimit"]) and _integer(value["initialUsed"])
            and type(value["revision"]) is str and _REV.fullmatch(value["revision"]) is not None)
    except ValueError:
        return False


def _connection(connection):
    if type(connection) is not sqlite3.Connection or connection.isolation_level is not None or connection.in_transaction:
        raise DomainJournalError("journal_connection_denied")
    if (connection.execute("PRAGMA journal_mode").fetchone()[0] != "delete"
            or connection.execute("PRAGMA synchronous").fetchone()[0] != 2):
        raise DomainJournalError("journal_durability_denied")


def initialize_owned_journal(*, enabled=False, connection=None, anchor=None, owner_cap=None, usage_day=None,
                             configured_limit=None, initial_used=None, revision="owned-policy-v1"):
    if type(enabled) is not bool:
        raise DomainJournalError("enablement_invalid")
    if not enabled:
        return None
    policy = {"usageDay": usage_day, "configuredLimit": configured_limit, "initialUsed": initial_used, "revision": revision}
    if not _identity(anchor) or type(owner_cap) is not bytes or len(owner_cap) != 32 or not _policy(policy):
        raise DomainJournalError("journal_initialization_denied")
    started = False
    try:
        _connection(connection)
        connection.execute("BEGIN IMMEDIATE")
        started = True
        if connection.execute("SELECT count(*) FROM sqlite_master WHERE type='table'").fetchone()[0]:
            raise DomainJournalError("journal_already_initialized")
        connection.execute("CREATE TABLE quota_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1), version INTEGER NOT NULL, anchor TEXT NOT NULL, epoch INTEGER NOT NULL, usage_day TEXT NOT NULL, configured_limit INTEGER NOT NULL, initial_used INTEGER NOT NULL, revision TEXT NOT NULL, cap_hash BLOB NOT NULL) STRICT")
        connection.execute("CREATE TABLE quota_attempts(attempt_id TEXT PRIMARY KEY, parent_id TEXT NOT NULL, participant TEXT NOT NULL, input_cap INTEGER NOT NULL, output_cap INTEGER NOT NULL, expires_at_ms INTEGER NOT NULL, usage_day TEXT NOT NULL, state TEXT NOT NULL, owner_epoch INTEGER NOT NULL) STRICT")
        connection.execute("INSERT INTO quota_meta VALUES(1,1,?,1,?,?,?,?,?)", (anchor, usage_day, configured_limit, initial_used, revision, hashlib.sha256(owner_cap).digest()))
        connection.commit()
    except DomainJournalError:
        if started:
            try:
                connection.rollback()
            except sqlite3.Error:
                raise DomainJournalError("journal_io_failed") from None
        raise
    except sqlite3.Error:
        if started:
            try:
                connection.rollback()
            except sqlite3.Error:
                pass
        raise DomainJournalError("journal_io_failed") from None
    return {"initialized": True, "ownerEpoch": 1, "productionPathVerified": False}


def open_domain_journal(*, enabled=False, **ports):
    if type(enabled) is not bool:
        raise DomainJournalError("enablement_invalid")
    return _Journal(**ports) if enabled else None


class _Journal:
    def __init__(self, *, connection, anchor, owner_cap, expected_epoch, expected_policy, clock_ms, recover=False):
        if (not _identity(anchor) or type(owner_cap) is not bytes or len(owner_cap) != 32
                or not _integer(expected_epoch, 1) or not _policy(expected_policy) or not callable(clock_ms) or type(recover) is not bool):
            raise DomainJournalError("journal_ports_invalid")
        self._db, self._anchor, self._epoch = connection, anchor, expected_epoch
        self._cap_hash, self._pin, self._clock = hashlib.sha256(owner_cap).digest(), dict(expected_policy), clock_ms
        self._failed, self._inside, self._last = False, False, 0
        try:
            _connection(connection)
        except sqlite3.Error:
            raise DomainJournalError("journal_io_failed") from None
        with self._transaction(write=recover):
            self._meta()
            self._rows()
            if recover:
                # Conservatively stop new work; no owner-death authorization or
                # quota release is inferred from opening another connection.
                self._db.execute("UPDATE quota_attempts SET state='unknown' WHERE state='dispatched'")

    @contextmanager
    def _transaction(self, *, write=True):
        if self._failed:
            raise DomainJournalError("journal_failed")
        if self._inside:
            raise DomainJournalError("journal_transaction_busy")
        self._inside = True
        started = False
        try:
            _connection(self._db)
            self._db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            started = True
            yield
            self._db.commit()  # caller receives no grant until durable mode commit returns
        except DomainJournalError:
            if started:
                try:
                    self._db.rollback()
                except sqlite3.Error:
                    self._failed = True
            raise
        except sqlite3.Error:
            self._failed = True
            if started:
                try:
                    self._db.rollback()
                except sqlite3.Error:
                    pass
            raise DomainJournalError("journal_io_failed") from None
        finally:
            self._inside = False

    def _meta(self):
        rows = self._db.execute("SELECT version,anchor,epoch,usage_day,configured_limit,initial_used,revision,cap_hash FROM quota_meta").fetchall()
        if len(rows) != 1:
            raise DomainJournalError("journal_corrupt")
        version, anchor, epoch, day, limit, used, revision, cap_hash = rows[0]
        if (version != 1 or not _identity(anchor) or not _integer(epoch, 1) or type(cap_hash) is not bytes or len(cap_hash) != 32
                or not _policy({"usageDay": day, "configuredLimit": limit, "initialUsed": used, "revision": revision})):
            raise DomainJournalError("journal_corrupt")
        if anchor != self._anchor or epoch != self._epoch or not hmac.compare_digest(cap_hash, self._cap_hash):
            raise DomainJournalError("journal_fenced")
        if {"usageDay": day, "configuredLimit": limit, "initialUsed": used, "revision": revision} != self._pin:
            raise DomainJournalError("journal_policy_changed")
        return limit, used

    def _rows(self):
        rows = self._db.execute("SELECT attempt_id,parent_id,participant,input_cap,output_cap,expires_at_ms,usage_day,state,owner_epoch FROM quota_attempts LIMIT 129").fetchall()
        if len(rows) > MAX_ATTEMPTS:
            raise DomainJournalError("journal_corrupt")
        for attempt, parent, role, input_cap, output_cap, expiry, day, state, epoch in rows:
            if (not _identity(attempt) or not _identity(parent) or role not in PARTICIPANTS or not _integer(input_cap)
                    or not _integer(output_cap, 1, 32768) or not _integer(expiry, 1, 9_007_199_254_740_991)
                    or day != self._pin["usageDay"] or state not in _STATES or not _integer(epoch, 1, self._epoch)):
                raise DomainJournalError("journal_corrupt")
        return rows

    def _now(self):
        try:
            now = self._clock()
        except Exception:
            raise DomainJournalError("journal_clock_invalid") from None
        if not _integer(now, self._last, 9_007_199_254_740_991):
            raise DomainJournalError("journal_clock_invalid")
        self._last = now
        return now

    def reserve(self, *, parent_id, attempt_id, participant, input_bound, output_cap, expires_at_ms):
        if (not _identity(parent_id) or not _identity(attempt_id) or type(participant) is not str or participant not in PARTICIPANTS
                or not _integer(input_bound) or not _integer(output_cap, 1, 32768)
                or not _integer(expires_at_ms, 1, 9_007_199_254_740_991)):
            raise DomainJournalError("journal_request_invalid")
        code = "admitted"
        with self._transaction():
            limit, used = self._meta()
            rows = self._rows()
            if any(row[0] == attempt_id for row in rows):
                raise DomainJournalError("journal_request_replayed")
            if len(rows) >= MAX_ATTEMPTS:
                raise DomainJournalError("journal_capacity")
            now = self._now()
            if not now < expires_at_ms <= now + 30000:
                code = "journal_expired"
            elif any(row[7] == "unknown" for row in rows):
                code = "journal_usage_unknown"
            elif limit and used + sum(row[3] + row[4] for row in rows if row[7] in _HELD) + input_bound + output_cap > limit:
                code = "journal_exhausted"
            state = "reserved" if code == "admitted" else "expired" if code == "journal_expired" else "denied"
            self._db.execute("INSERT INTO quota_attempts VALUES(?,?,?,?,?,?,?,?,?)", (attempt_id, parent_id, participant,
                input_bound, output_cap, expires_at_ms, self._pin["usageDay"], state, self._epoch))
        if code != "admitted":
            raise DomainJournalError(code)
        return {"code": "admitted", "ownerEpoch": self._epoch}

    def dispatch(self, *, parent_id, attempt_id):
        return self._change(parent_id, attempt_id, dispatch=True)

    def cancel(self, *, parent_id, attempt_id):
        return self._change(parent_id, attempt_id, dispatch=False)

    def mark_transport_unknown(self, *, parent_id, attempt_id):
        """Trusted cleanup ONLY: can retain/mark a hold, never refund or grant."""
        if not _identity(parent_id) or not _identity(attempt_id):
            raise DomainJournalError("journal_request_invalid")
        with self._transaction():
            self._meta()
            rows = self._rows()
            row = next((r for r in rows if r[0] == attempt_id and r[1] == parent_id and r[8] == self._epoch), None)
            if row is None:
                raise DomainJournalError("journal_attempt_denied")
            state = row[7]
            if state == "dispatched":
                self._db.execute("UPDATE quota_attempts SET state='unknown' WHERE attempt_id=?", (attempt_id,))
                state = "unknown"
        return {"code": state, "ownerEpoch": self._epoch}

    def _change(self, parent, attempt, *, dispatch):
        if not _identity(parent) or not _identity(attempt):
            raise DomainJournalError("journal_request_invalid")
        code = "dispatched" if dispatch else "cancelled"
        with self._transaction():
            self._meta()
            rows = self._rows()
            row = next((row for row in rows if row[0] == attempt and row[1] == parent and row[8] == self._epoch), None)
            if row is None:
                raise DomainJournalError("journal_attempt_denied")
            if dispatch:
                if row[7] != "reserved":
                    raise DomainJournalError("journal_dispatch_denied")
                if any(other[7] == "unknown" for other in rows):
                    raise DomainJournalError("journal_usage_unknown")
                if self._now() >= row[5]:
                    code = state = "expired"
                else:
                    state = "dispatched"
            else:
                state = "cancelled" if row[7] == "reserved" else "unknown" if row[7] == "dispatched" else row[7]
                code = state
            self._db.execute("UPDATE quota_attempts SET state=? WHERE attempt_id=?", (state, attempt))
        if code == "expired":
            raise DomainJournalError("journal_expired")
        return {"code": code, "ownerEpoch": self._epoch}

    def snapshot(self):
        with self._transaction(write=False):
            limit, used = self._meta()
            rows = self._rows()
            return {"scope": "owned_shared_journal", "ownerEpoch": self._epoch, "usageDay": self._pin["usageDay"],
                "configuredLimit": limit, "committedTokens": used, "reservedTokens": sum(row[3] + row[4] for row in rows if row[7] in _HELD),
                "attempts": len(rows), "usageUnknown": any(row[7] == "unknown" for row in rows),
                "unsettledRequests": sum(row[7] in {"dispatched", "unknown"} for row in rows),
                "productionPathVerified": False, "ownerIdentityVerified": False, "globalHardLimitGuaranteed": False,
                "durabilityMode": "sqlite-full-delete"}
