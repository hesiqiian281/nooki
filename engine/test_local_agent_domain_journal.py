"""Owned journal fixtures, no production path or provider."""
import ast
import hashlib
from pathlib import Path
import secrets
import sqlite3
import tempfile
import unittest
from core.local_agent_domain_journal import DomainJournalError, initialize_owned_journal, open_domain_journal
ROOT = Path(__file__).resolve().parent.parent
POLICY = dict(usageDay="2026-10-28", configuredLimit=100, initialUsed=0, revision="owned-policy-v1")


class JournalTests(unittest.TestCase):
    def setUp(self):
        self.directory = Path(tempfile.mkdtemp(prefix="d2-journal-owned-", dir=ROOT / ".runtime-cache"))
        self.database = self.directory / "quota.sqlite"
        self.cap, self.anchor = secrets.token_bytes(32), secrets.token_hex(24)
        self.connections, self.now = [], 1000
        self.db = self.connect()
        self.initialize()
        self.j = self.open()

    def tearDown(self):
        for c in self.connections:
            c.close()

    def connect(self):
        c = sqlite3.connect(self.database, isolation_level=None, timeout=0.05)
        c.execute("PRAGMA synchronous=FULL")
        self.connections.append(c)
        return c

    def initialize(self):
        return initialize_owned_journal(enabled=True, connection=self.db, anchor=self.anchor,
            owner_cap=self.cap, usage_day=POLICY["usageDay"], configured_limit=100, initial_used=0)

    def open(self, **changes):
        args = dict(connection=self.db, anchor=self.anchor, owner_cap=self.cap,
            expected_epoch=1, expected_policy=POLICY, clock_ms=lambda: self.now)
        return open_domain_journal(enabled=True, **(args | changes))

    def reserve(self, **changes):
        args = dict(parent_id="a" * 48, attempt_id="b" * 48, participant="qq", input_bound=20,
            output_cap=40, expires_at_ms=31000)
        return self.j.reserve(**(args | changes))

    def dispatch(self, **changes):
        return self.j.dispatch(**(dict(parent_id="a" * 48, attempt_id="b" * 48) | changes))

    def cancel(self):
        return self.j.cancel(parent_id="a" * 48, attempt_id="b" * 48)

    def error(self, code, action):
        with self.assertRaisesRegex(DomainJournalError, "^" + code + "$"):
            action()

    def test_default_off(self):
        self.assertIsNone(open_domain_journal(connection=object(), unknown=object()))
        self.assertIsNone(initialize_owned_journal(connection=object()))
        for flag in (1, None, "true"):
            self.error("enablement_invalid", lambda: open_domain_journal(enabled=flag))

    def test_committed_shared_hold(self):
        self.reserve()
        b = self.open(connection=self.connect())
        self.assertEqual(b.snapshot()["reservedTokens"], 60)
        self.error("journal_exhausted", lambda: b.reserve(parent_id="c" * 48, attempt_id="d" * 48,
            participant="desktop_chat", input_bound=20, output_cap=40, expires_at_ms=31000))
        self.assertEqual(self.j.snapshot()["reservedTokens"], 60)

    def test_unsent_cancel_releases(self):
        self.reserve()
        self.assertEqual(self.cancel()["code"], "cancelled")
        self.assertEqual(self.j.snapshot()["reservedTokens"], 0)
        self.reserve(attempt_id="c" * 48)

    def test_sent_cancel_unknown_even_unlimited(self):
        self.db.execute("UPDATE quota_meta SET configured_limit=0")
        self.j = self.open(expected_policy=POLICY | {"configuredLimit": 0})
        self.reserve()
        self.dispatch()
        self.assertEqual(self.cancel()["code"], "unknown")
        self.error("journal_usage_unknown", lambda: self.reserve(attempt_id="c" * 48))
        self.assertEqual(self.j.snapshot()["reservedTokens"], 60)

    def test_single_use_and_parent(self):
        self.reserve()
        self.error("journal_attempt_denied", lambda: self.dispatch(parent_id="c" * 48))
        self.dispatch()
        self.error("journal_dispatch_denied", self.dispatch)
        self.assertEqual(self.j.snapshot()["unsettledRequests"], 1)

    def test_lost_ack_reopen_preserves(self):
        self.reserve()
        self.j = self.open(connection=self.connect(), recover=True)
        self.assertEqual(self.j.snapshot()["reservedTokens"], 60)
        self.error("journal_request_replayed", self.reserve)

    def test_recovery_unknown_no_ttl_refund(self):
        self.reserve()
        self.dispatch()
        self.j = self.open(connection=self.connect(), recover=True)
        self.now = 999999
        self.assertTrue(self.j.snapshot()["usageUnknown"])
        self.assertEqual(self.j.snapshot()["reservedTokens"], 60)
        self.error("journal_usage_unknown", lambda: self.reserve(attempt_id="c" * 48, expires_at_ms=self.now + 100))

    def test_denied_tombstone(self):
        self.reserve()
        self.error("journal_exhausted", lambda: self.reserve(attempt_id="c" * 48))
        self.cancel()
        self.error("journal_request_replayed", lambda: self.reserve(attempt_id="c" * 48))
        self.assertEqual(self.j.snapshot()["attempts"], 2)

    def test_original_deadline(self):
        self.reserve()
        self.now = 31000
        self.error("journal_expired", self.dispatch)
        self.assertEqual(self.j.snapshot()["reservedTokens"], 0)
        self.error("journal_dispatch_denied", self.dispatch)

    def test_invalid_deadline_tombstones(self):
        for i, deadline in enumerate((1000, 31001)):
            self.error("journal_expired", lambda: self.reserve(attempt_id=f"{i:048x}", expires_at_ms=deadline))
        self.assertEqual(self.j.snapshot()["reservedTokens"], 0)

    def test_wrong_cap_anchor_epoch(self):
        for args in ({"owner_cap": b"x" * 32}, {"anchor": "e" * 48}, {"expected_epoch": 2}):
            self.error("journal_fenced", lambda: self.open(**args))

    def test_epoch_fences_old_no_refund(self):
        self.reserve()
        # Trusted fixture fault injection, not a takeover implementation.
        cap = b"y" * 32
        self.db.execute("UPDATE quota_meta SET epoch=2,cap_hash=?", (hashlib.sha256(cap).digest(),))
        self.error("journal_fenced", self.dispatch)
        b = self.open(owner_cap=cap, expected_epoch=2, recover=True)
        self.assertEqual(b.snapshot()["reservedTokens"], 60)
        self.error("journal_attempt_denied", lambda: b.dispatch(parent_id="a" * 48, attempt_id="b" * 48))

    def test_policy_rechecked_each_transaction(self):
        self.db.execute("UPDATE quota_meta SET configured_limit=200")
        self.error("journal_policy_changed", self.reserve)
        self.error("journal_policy_changed", self.j.snapshot)

    def test_day_used_revision_changed(self):
        for name, value in (("usage_day", "2026-10-29"), ("initial_used", 1), ("revision", "changed")):
            self.db.execute(f"UPDATE quota_meta SET {name}=?", (value,))
            self.error("journal_policy_changed", self.reserve)
            self.db.execute("UPDATE quota_meta SET usage_day=?,initial_used=0,revision=?", (POLICY["usageDay"], POLICY["revision"]))

    def test_no_reset_existing(self):
        self.reserve()
        self.error("journal_already_initialized", self.initialize)
        self.assertEqual(self.j.snapshot()["reservedTokens"], 60)

    def test_missing_does_not_initialize(self):
        c = sqlite3.connect(self.directory / "empty.sqlite", isolation_level=None)
        self.connections.append(c)
        self.error("journal_io_failed", lambda: self.open(connection=c))
        self.assertEqual(c.execute("SELECT count(*) FROM sqlite_master").fetchone()[0], 0)

    def test_corruption(self):
        self.reserve()
        self.db.execute("UPDATE quota_attempts SET input_cap=-1")
        self.error("journal_corrupt", self.j.snapshot)
        self.db.execute("UPDATE quota_attempts SET input_cap=20")
        self.db.execute("UPDATE quota_meta SET version=99")
        self.error("journal_corrupt", self.dispatch)

    def test_bad_inputs_no_row(self):
        for args in ({"input_bound": True}, {"input_bound": -1}, {"participant": []}, {"participant": "invented"},
                     {"output_cap": 0}, {"output_cap": 32769}, {"parent_id": "name"}, {"attempt_id": "secret"}):
            self.error("journal_request_invalid", lambda: self.reserve(**args))
        self.assertEqual(self.j.snapshot()["attempts"], 0)

    def test_clock_backwards(self):
        self.reserve()
        self.now = 999
        self.error("journal_clock_invalid", lambda: self.reserve(attempt_id="c" * 48))
        self.assertEqual(self.j.snapshot()["attempts"], 1)

    def test_busy_no_retry(self):
        c = self.connect()
        c.execute("BEGIN IMMEDIATE")
        self.error("journal_io_failed", self.reserve)
        c.rollback()
        self.error("journal_failed", self.reserve)
        self.assertEqual(self.open().snapshot()["reservedTokens"], 0)

    def test_closed_fixed_error(self):
        self.db.close()
        self.error("journal_io_failed", self.reserve)
        self.error("journal_failed", self.j.snapshot)

    def test_durability_rechecked(self):
        self.db.execute("PRAGMA synchronous=OFF")
        self.error("journal_durability_denied", self.reserve)
        self.db.execute("PRAGMA synchronous=FULL")
        self.assertEqual(self.j.snapshot()["attempts"], 0)

    def test_wal_refused(self):
        self.db.execute("PRAGMA journal_mode=WAL")
        self.error("journal_durability_denied", self.open)

    def test_no_secret_or_global_claim(self):
        self.reserve()
        snap = self.j.snapshot()
        for key in ("globalHardLimitGuaranteed", "ownerIdentityVerified", "productionPathVerified"):
            self.assertFalse(snap[key])
        for secret in (self.anchor, self.cap.hex(), "a" * 48):
            self.assertNotIn(secret, str(snap))

    def test_capacity_no_eviction(self):
        for i in range(128):
            self.reserve(attempt_id=f"{i:048x}", input_bound=0, output_cap=1)
            self.j.cancel(parent_id="a" * 48, attempt_id=f"{i:048x}")
        self.error("journal_capacity", lambda: self.reserve(attempt_id="f" * 48))
        self.assertEqual(self.j.snapshot()["attempts"], 128)

    def test_initial_used_included(self):
        self.db.execute("UPDATE quota_meta SET initial_used=50")
        self.j = self.open(expected_policy=POLICY | {"initialUsed": 50})
        self.error("journal_exhausted", self.reserve)
        self.assertEqual(self.j.snapshot()["committedTokens"], 50)

    def test_dependency_and_production_boundary(self):
        tree = ast.parse((ROOT / "engine/core/local_agent_domain_journal.py").read_text(encoding="utf-8-sig"))
        imports = {n.module for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)}
        imports |= {a.name for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names}
        self.assertEqual(imports, {"contextlib", "datetime", "hashlib", "hmac", "re", "sqlite3", "local_agent_domain_budget"})
        calls = {n.func.attr for n in ast.walk(tree) if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)}
        self.assertFalse(calls & {"connect", "open", "request", "send", "unlink", "remove", "replace"})
        for p in ("engine/core/local_agent_daily_guard.py", "engine/bot.py", "desktop/main.js"):
            self.assertNotIn("local_agent_domain_journal", (ROOT / p).read_text(encoding="utf-8"))

    def test_commit_denied_no_grant_and_rollback(self):
        def deny_commit(action, first, second, database, trigger):
            return sqlite3.SQLITE_DENY if action == sqlite3.SQLITE_TRANSACTION and first == "COMMIT" else sqlite3.SQLITE_OK
        self.db.set_authorizer(deny_commit)
        self.error("journal_io_failed", self.reserve)
        self.db.set_authorizer(None)
        self.assertEqual(self.open().snapshot()["reservedTokens"], 0)
        self.error("journal_failed", self.reserve)

    def test_actual_sqlite_full_retains_only_committed_rows(self):
        self.db.execute("UPDATE quota_meta SET configured_limit=0")
        self.j = self.open(expected_policy=POLICY | {"configuredLimit": 0})
        pages = self.db.execute("PRAGMA page_count").fetchone()[0]
        self.db.execute(f"PRAGMA max_page_count={pages}")
        granted, failure = 0, None
        # Bounded writes to this test's tiny file; stop at FIRST failure.
        for i in range(128):
            try:
                self.reserve(attempt_id=f"{i:048x}")
                granted += 1
            except DomainJournalError as exc:
                failure = str(exc)
                break
        self.assertEqual(failure, "journal_io_failed")
        self.assertGreater(granted, 0)
        self.error("journal_failed", self.reserve)
        snap = self.open(expected_policy=POLICY | {"configuredLimit": 0}).snapshot()
        self.assertEqual(snap["attempts"], granted)
        self.assertEqual(snap["reservedTokens"], granted * 60)
