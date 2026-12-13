"""D2-1c Windows storage COUNTEREXAMPLES, owned fixtures only.

These tests intentionally demonstrate unsafe ordinary SQLite pathname use.
No helper here is a production opener or security-approved SQLite VFS.
"""
import ctypes
from ctypes import wintypes
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import sqlite3
import subprocess
import tempfile
import unittest

from core.local_agent_domain_journal import initialize_owned_journal, open_domain_journal

ROOT = Path(__file__).resolve().parent.parent
POLICY = dict(usageDay="2026-10-28", configuredLimit=100, initialUsed=0, revision="owned-policy-v1")


class _OwnedDirectoryHandle:
    """Fixture-only Win32 directory handle; does NOT check a whole path chain."""
    def __init__(self, path, *, delete_access=True):
        kernel = ctypes.WinDLL("kernel32", use_last_error=True, winmode=0x800)
        create = kernel.CreateFileW
        create.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                           wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
        create.restype = wintypes.HANDLE
        self._close = kernel.CloseHandle
        self._close.argtypes, self._close.restype = [wintypes.HANDLE], wintypes.BOOL
        # DELETE + read attributes + synchronize, share read/write but NOT delete.
        # BACKUP_SEMANTICS + OPEN_REPARSE_POINT. No ACL/system setting changes.
        self.handle = create(str(path), 0x00100080 | (0x10000 if delete_access else 0), 3, None, 3, 0x02200000, None)
        if self.handle == ctypes.c_void_p(-1).value:
            raise ctypes.WinError(ctypes.get_last_error())
        self.closed = False
        self.close_attempted = False

    def close(self):
        if self.closed:
            return
        if self.close_attempted:
            raise RuntimeError("owned_directory_close_uncertain")
        self.close_attempted = True
        handle, self.handle = self.handle, None  # never retry an uncertain numeric handle
        if not self._close(handle):
            raise ctypes.WinError(ctypes.get_last_error())
        self.closed = True


@unittest.skipUnless(os.name == "nt", "Windows owned filesystem probes")
class DomainStorageWindowsTests(unittest.TestCase):
    def setUp(self):
        self.cache = (ROOT / ".runtime-cache").resolve()
        self.owned = Path(tempfile.mkdtemp(prefix="d2-storage-owned-", dir=self.cache)).resolve()
        self.assertEqual(self.owned.parent, self.cache)
        self.connections, self.handles = [], []
        self.result = dict(test=self._testMethodName, runtime=os.sys.version.split()[0], sqlite=sqlite3.sqlite_version,
            scope="owned_windows_counterexamples_only", productionPathVerified=False)
        print(json.dumps({"test": self._testMethodName, "ownedDirectory": str(self.owned)}), flush=True)

    def tearDown(self):
        try:
            for connection in reversed(self.connections):
                connection.close()
            for handle in reversed(self.handles):
                handle.close()
                self.assertTrue(handle.closed)
        finally:
            # Retain only our fresh test directory and its synthetic evidence.
            # No recursive cleanup and no read of any user file.
            (self.owned / "evidence.json").write_text(json.dumps(self.result, indent=2), encoding="utf-8")

    def connect(self, path, *, uri=False):
        c = sqlite3.connect(str(path), isolation_level=None, timeout=0.1, uri=uri)
        self.connections.append(c)
        c.execute("PRAGMA synchronous=FULL")
        self.assertEqual(c.execute("PRAGMA journal_mode").fetchone()[0], "delete")
        self.assertEqual(c.execute("PRAGMA synchronous").fetchone()[0], 2)
        return c

    def seed(self, path):
        c = self.connect(path)
        c.execute("CREATE TABLE owned_marker(value INTEGER NOT NULL) STRICT")
        c.execute("INSERT INTO owned_marker VALUES(0)")
        c.close()

    def value(self, path):
        c = self.connect(path)
        value = c.execute("SELECT value FROM owned_marker").fetchone()[0]
        c.close()
        return value

    def junction(self, target, link):
        self.assertTrue(target.resolve().is_relative_to(self.owned))
        self.assertTrue(link.parent.resolve().is_relative_to(self.owned))
        node = shutil.which("node.exe") or r"D:\chengku2\node\node.exe"
        run = subprocess.run([node, "-e", "require('fs').symlinkSync(process.argv[1], process.argv[2], 'junction')",
            str(target), str(link)], capture_output=True, text=True, timeout=10)
        self.assertEqual(run.returncode, 0, run.stderr[:300])

    def guard(self, path, *, delete_access=True):
        self.assertTrue(path.resolve().is_relative_to(self.owned))
        handle = _OwnedDirectoryHandle(path, delete_access=delete_access)
        self.handles.append(handle)
        return handle

    def test_ordinary_connect_follows_owned_directory_junction(self):
        target, alias = self.owned / "target", self.owned / "alias"
        target.mkdir()
        self.seed(target / "quota.sqlite")
        self.junction(target, alias)
        c = self.connect(alias / "quota.sqlite")
        c.execute("UPDATE owned_marker SET value=1")
        c.close()
        self.assertEqual(self.value(target / "quota.sqlite"), 1)
        self.result.update(junctionFollowed=True, targetModified=True)

    def test_validate_then_close_and_reopen_can_target_replacement(self):
        original, replacement, moved = (self.owned / n for n in ("original", "replacement", "moved"))
        original.mkdir()
        replacement.mkdir()
        self.seed(original / "quota.sqlite")
        self.seed(replacement / "quota.sqlite")
        identity = (original / "quota.sqlite").stat().st_ino  # check completed; no retained handle
        original.rename(moved)
        self.junction(replacement, original)
        self.assertNotEqual((original / "quota.sqlite").stat().st_ino, identity)
        c = self.connect(original / "quota.sqlite")
        c.execute("UPDATE owned_marker SET value=7")
        c.close()
        self.assertEqual(self.value(moved / "quota.sqlite"), 0)
        self.assertEqual(self.value(replacement / "quota.sqlite"), 7)
        self.result.update(previousCheckDidNotPinFutureOpen=True, originalUnchanged=True, replacementModified=True)

    def test_hardlinked_database_alias_is_writable(self):
        original, alias = self.owned / "quota.sqlite", self.owned / "alias.sqlite"
        self.seed(original)
        os.link(original, alias)
        self.assertGreaterEqual(original.stat().st_nlink, 2)
        c = self.connect(alias)
        c.execute("UPDATE owned_marker SET value=9")
        c.close()
        self.assertEqual(self.value(original), 9)
        self.result.update(hardlinkAccepted=True, otherNameModified=True)

    def test_empty_hardlinked_rollback_journal_modifies_owned_canary(self):
        database = self.owned / "quota.sqlite"
        canary, sidecar = self.owned / "owned-canary", self.owned / "quota.sqlite-journal"
        self.seed(database)
        payload = b""  # an empty preexisting journal is reused; invalid nonempty differs
        canary.write_bytes(payload)
        before = hashlib.sha256(payload).hexdigest()
        os.link(canary, sidecar)
        initial_inode = canary.stat().st_ino
        c = self.connect(database)
        c.execute("BEGIN IMMEDIATE")
        c.execute("UPDATE owned_marker SET value=11")
        c.commit()
        c.close()
        after = hashlib.sha256(canary.read_bytes()).hexdigest()
        self.result.update(preexistingJournalModifiedOtherLink=before != after, beforeHash=before, afterHash=after,
            journalNameExists=sidecar.exists(), canarySize=canary.stat().st_size)
        self.assertNotEqual(before, after)
        self.assertEqual(canary.stat().st_ino, initial_inode)
        self.assertGreater(canary.stat().st_size, 0)
        self.assertEqual(self.value(database), 11)

    def test_invalid_nonempty_linked_journal_is_unlinked_canary_unchanged(self):
        database = self.owned / "quota.sqlite"
        canary, sidecar = self.owned / "owned-canary", self.owned / "quota.sqlite-journal"
        self.seed(database)
        payload = b"OWNED-CANARY-ONLY\n" * 128
        canary.write_bytes(payload)
        os.link(canary, sidecar)
        initial_inode = sidecar.stat().st_ino
        c = self.connect(database)
        # Preserve this important negative boundary from the failed hypothesis.
        self.assertFalse(sidecar.exists())  # PRAGMA caused invalid journal removal
        self.assertEqual(canary.stat().st_nlink, 1)
        c.execute("BEGIN IMMEDIATE")
        c.execute("UPDATE owned_marker SET value=12")
        self.assertNotEqual(sidecar.stat().st_ino, initial_inode)
        c.commit()
        c.close()
        self.assertEqual(canary.read_bytes(), payload)
        self.result.update(invalidNonemptyJournalUnlinked=True, replacementJournalIdentityDifferent=True,
            canaryUnchanged=True, notUniversalSidecarSafety=True)

    def test_read_attributes_handle_without_delete_access_does_not_block_rename(self):
        directory, moved = self.owned / "attributes-only", self.owned / "moved"
        directory.mkdir()
        handle = self.guard(directory, delete_access=False)
        directory.rename(moved)
        self.assertTrue(moved.is_dir())
        handle.close()
        self.result.update(withDeleteAccess=False, shareDelete=False, renameAllowed=True)

    def test_directory_without_delete_sharing_blocks_rename_but_allows_sqlite(self):
        directory = self.owned / "guarded"
        directory.mkdir()
        handle = self.guard(directory)
        with self.assertRaises(OSError):
            directory.rename(self.owned / "moved")
        self.seed(directory / "quota.sqlite")
        c = self.connect(directory / "quota.sqlite")
        c.execute("UPDATE owned_marker SET value=13")
        c.close()
        self.assertEqual(self.value(directory / "quota.sqlite"), 13)
        handle.close()
        directory.rename(self.owned / "after-close")
        self.result.update(renameBlockedWhileHeld=True, sqliteChildWriteAllowed=True, renameAfterClose=True)

    def test_directory_guard_does_not_prevent_preexisting_child_hardlink(self):
        guarded = self.owned / "guarded"
        guarded.mkdir()
        target = self.owned / "other-owned.sqlite"
        self.seed(target)
        os.link(target, guarded / "quota.sqlite")
        self.guard(guarded)
        c = self.connect(guarded / "quota.sqlite")
        c.execute("UPDATE owned_marker SET value=17")
        c.close()
        self.assertEqual(self.value(target), 17)
        self.result.update(directoryGuardInsufficientForChildIdentity=True)

    def test_directory_guard_does_not_protect_empty_journal_hardlink(self):
        guarded = self.owned / "guarded"
        guarded.mkdir()
        database, canary = guarded / "quota.sqlite", self.owned / "owned-empty-canary"
        self.seed(database)
        canary.write_bytes(b"")
        os.link(canary, guarded / "quota.sqlite-journal")
        self.guard(guarded)
        c = self.connect(database)
        c.execute("UPDATE owned_marker SET value=19")
        c.close()
        self.assertGreater(canary.stat().st_size, 0)
        self.result.update(directoryGuardInsufficientForSidecarIdentity=True, canarySize=canary.stat().st_size)

    def test_missing_database_default_creates_but_rw_uri_refuses(self):
        created, missing = self.owned / "default.sqlite", self.owned / "must-exist.sqlite"
        self.connect(created).close()
        self.assertTrue(created.exists())
        with self.assertRaises(sqlite3.OperationalError):
            self.connect(missing.as_uri() + "?mode=rw", uri=True)
        self.assertFalse(missing.exists())
        self.result.update(defaultCreatedEmptyFile=True, rwRefusedMissing=True,
            rwDoesNotProveIdentityOrSidecarSafety=True)

    def test_restore_old_valid_database_loses_hold_without_external_anchor(self):
        database, rollback = self.owned / "quota.sqlite", self.owned / "prior-valid.sqlite"
        cap, anchor = secrets.token_bytes(32), secrets.token_hex(24)
        c = self.connect(database)
        initialize_owned_journal(enabled=True, connection=c, owner_cap=cap, anchor=anchor,
            usage_day=POLICY["usageDay"], configured_limit=100, initial_used=0)
        c.close()
        shutil.copyfile(database, rollback)  # both owned, CLOSED, valid metadata only
        c = self.connect(database)
        j = open_domain_journal(enabled=True, connection=c, owner_cap=cap, anchor=anchor,
            expected_epoch=1, expected_policy=POLICY, clock_ms=lambda: 1000)
        j.reserve(parent_id="a" * 48, attempt_id="b" * 48, participant="qq", input_bound=20,
            output_cap=40, expires_at_ms=31000)
        j.dispatch(parent_id="a" * 48, attempt_id="b" * 48)
        self.assertEqual(j.snapshot()["reservedTokens"], 60)
        c.close()
        shutil.copyfile(rollback, database)
        restored = self.connect(database)
        recovered = open_domain_journal(enabled=True, connection=restored, owner_cap=cap, anchor=anchor,
            expected_epoch=1, expected_policy=POLICY, clock_ms=lambda: 1000, recover=True)
        self.assertEqual(recovered.snapshot()["reservedTokens"], 0)
        recovered.reserve(parent_id="c" * 48, attempt_id="d" * 48, participant="desktop_chat", input_bound=20,
            output_cap=40, expires_at_ms=31000)
        self.assertEqual(recovered.snapshot()["reservedTokens"], 60)
        self.result.update(oldHoldBeforeRestore=60, holdAfterOldSnapshotRestore=0, another60Admitted=True,
            knownProductionBlocker=True, globalHardLimitGuaranteed=False)
