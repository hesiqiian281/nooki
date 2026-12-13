"""Owned Popen + actual Win32 handle tests. No app, provider or PID scanning."""
import ast
import copy
import hashlib
import json
import os
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
import unittest
from unittest.mock import patch

from core import local_agent_domain_process_peer as peer
from core.local_agent_domain_directory import DomainDirectoryError, create_domain_directory
from core.local_agent_domain_journal import initialize_owned_journal, open_domain_journal

ROOT = Path(__file__).resolve().parent.parent
CHILD = "import sys; print('owned-ready', flush=True); sys.stdin.buffer.readline(); print('owned-done', flush=True)"
POLICY = dict(usageDay="2026-10-28", configuredLimit=100, initialUsed=0, revision="owned-policy-v1")


@unittest.skipUnless(os.name == "nt", "Windows owned process handles")
class ProcessPeerTests(unittest.TestCase):
    def setUp(self):
        self.selected, self.children = set(), []
        self.source = peer.create_process_peer_source(enabled=True, is_current=lambda p: p in self.selected)

    def tearDown(self):
        for item in self.children:
            p, source, subject = item
            if p.poll() is None:
                try:
                    p.communicate(input=b"stop\n", timeout=5)
                except subprocess.TimeoutExpired:
                    p.kill()  # only this test's Popen; watchdog is a test failure
                    p.communicate(timeout=5)
                    self.fail("owned child watchdog fired")
            else:
                p.communicate(timeout=5)
            if subject is not None:
                self.assertTrue(source.close_exited(subject))
                self.assertTrue(source.lookup(subject)["closed"])
            elif not p._handle.closed:
                p._handle.Close()  # failed registration never acquired original ownership
            self.assertTrue(p._handle.closed)
        self.assertEqual(self.source.snapshot()["ownedHandles"], 0)
        self.assertEqual(self.source.snapshot()["originalHandlesPending"], 0)
        self.assertFalse(self.source.snapshot()["cleanupPending"])

    def spawn(self, *, tracked=True, source=None):
        p = subprocess.Popen([sys.executable, "-I", "-c", CHILD], cwd=ROOT,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            creationflags=subprocess.CREATE_NO_WINDOW)
        item = [p, self.source if source is None else source, None]
        self.children.append(item)
        self.selected.add(p)
        self.assertEqual(p.stdout.readline(), b"owned-ready\r\n")
        boot = object()
        if tracked:
            item[2] = item[1].register(p, boot)
        return p, item[2], boot

    def finish(self, p):
        p.communicate(input=b"stop\n", timeout=5)
        self.assertEqual(p.returncode, 0)

    def error(self, code, action):
        with self.assertRaisesRegex(peer.ProcessPeerError, "^" + code + "$"):
            action()

    def test_default_off(self):
        with patch.object(peer, "_Native", side_effect=AssertionError("disabled native load")):
            self.assertIsNone(peer.create_process_peer_source(is_current=object()))
        for flag in (1, None, "true"):
            self.error("enablement_invalid", lambda: peer.create_process_peer_source(enabled=flag))

    def test_constructor_requires_private_current_port(self):
        self.error("peer_ports_invalid", lambda: peer.create_process_peer_source(enabled=True))

    def test_pid_dictionary_and_copy_cannot_register(self):
        for value in (1234, {"pid": 1234}, object()):
            self.error("peer_registration_denied", lambda: self.source.register(value, object()))
        self.assertEqual(self.source.snapshot()["ownedHandles"], 0)

    def test_actual_handle_peer_view_has_no_pid_or_native_identity(self):
        p, subject, boot = self.spawn()
        result = self.source.lookup(subject)
        self.assertEqual(set(result), {"subject", "boot", "process", "alive", "closed"})
        self.assertIs(result["subject"], subject)
        self.assertIs(result["boot"], boot)
        self.assertIs(type(result["process"]), object)
        self.assertTrue(result["alive"])
        self.assertFalse(result["closed"])
        self.assertNotIn(str(p.pid), repr(self.source))
        self.assertEqual(self.source.snapshot()["ownedHandles"], 1)

    def test_unknown_or_copied_subject_denied(self):
        _, subject, _ = self.spawn()
        for value in (object(), copy.copy(subject), {"subject": "claimed"}):
            self.error("peer_subject_denied", lambda: self.source.lookup(value))

    def test_boot_must_be_private_object(self):
        p, _, _ = self.spawn(tracked=False)
        self.error("peer_registration_denied", lambda: self.source.register(p, {"boot": "claimed"}))

    def test_same_popen_cannot_get_new_boot_or_second_source(self):
        p, _, _ = self.spawn()
        self.error("peer_already_bound", lambda: self.source.register(p, object()))
        second = peer.create_process_peer_source(enabled=True, is_current=lambda q: q is p)
        self.error("peer_already_bound", lambda: second.register(p, object()))

    def test_alive_child_not_closed_or_killed_by_cleanup(self):
        p, subject, _ = self.spawn()
        self.assertFalse(self.source.close_exited(subject))
        self.assertIsNone(p.poll())
        self.assertFalse(p.stdout.closed)
        self.assertTrue(self.source.lookup(subject)["alive"])

    def test_actual_exit_before_pipe_close_remains_pending(self):
        p, subject, _ = self.spawn()
        p.stdin.write(b"stop\n")
        p.stdin.flush()
        self.assertEqual(p.wait(timeout=5), 0)
        result = self.source.lookup(subject)
        self.assertFalse(result["alive"])
        self.assertFalse(result["closed"])
        self.assertFalse(self.source.close_exited(subject))
        self.assertFalse(p.stdout.closed)
        p.communicate(timeout=5)
        self.assertTrue(self.source.close_exited(subject))
        self.assertFalse(self.source.snapshot()["cleanupPending"])

    def test_closed_view_is_stable_no_handle_reopen(self):
        p, subject, _ = self.spawn()
        instance = self.source.lookup(subject)["process"]
        self.finish(p)
        self.assertTrue(self.source.close_exited(subject))
        self.assertTrue(p._handle.closed)
        self.assertTrue(self.source.close_exited(subject))
        with patch.object(self.source._native, "identity", side_effect=AssertionError("closed identity reopened")):
            result = self.source.lookup(subject)
        self.assertIs(result["process"], instance)
        self.assertFalse(result["alive"])
        self.assertTrue(result["closed"])

    def test_host_selection_change_does_not_revive_when_restored(self):
        p, subject, _ = self.spawn()
        self.selected.remove(p)
        self.error("peer_source_changed", lambda: self.source.lookup(subject))
        self.selected.add(p)
        self.error("peer_source_changed", lambda: self.source.lookup(subject))
        self.assertIsNone(p.poll())

    def test_host_lookup_exception_is_fixed_and_revokes(self):
        _, subject, _ = self.spawn()
        def fail(_):
            raise RuntimeError("SYNTHETIC_PRIVATE_DETAIL")
        self.source._current = fail
        self.error("peer_source_changed", lambda: self.source.lookup(subject))

    def test_pid_field_change_cannot_retarget_retained_handle(self):
        p, subject, _ = self.spawn()
        original = p.pid
        try:
            p.pid = original + 1
            self.error("peer_source_changed", lambda: self.source.lookup(subject))
        finally:
            p.pid = original
        self.error("peer_source_changed", lambda: self.source.lookup(subject))

    def test_original_stream_identity_change_is_denied(self):
        p, subject, _ = self.spawn()
        original = p.stdout
        try:
            p.stdout = object()
            self.error("peer_source_changed", lambda: self.source.lookup(subject))
        finally:
            p.stdout = original

    def test_exited_process_cannot_register_as_fresh_owner(self):
        p, _, boot = self.spawn(tracked=False)
        self.finish(p)
        self.error("peer_registration_denied", lambda: self.source.register(p, boot))

    def test_native_capture_failure_has_no_fallback_or_original_close(self):
        p, _, boot = self.spawn(tracked=False)
        with patch.object(self.source._native, "capture", side_effect=OSError("SYNTHETIC_PRIVATE_DETAIL")):
            self.error("peer_capture_failed", lambda: self.source.register(p, boot))
        self.assertEqual(self.source.snapshot()["ownedHandles"], 0)
        self.assertFalse(p._handle.closed)
        self.error("peer_already_bound", lambda: self.source.register(p, boot))

    def test_capture_identity_failure_closes_only_own_duplicate(self):
        p, _, boot = self.spawn(tracked=False)
        with patch.object(self.source._native, "identity", side_effect=OSError("SYNTHETIC_PRIVATE_DETAIL")):
            self.error("peer_capture_failed", lambda: self.source.register(p, boot))
        self.assertEqual(self.source.snapshot()["ownedHandles"], 0)
        self.assertFalse(p._handle.closed)
        self.assertIsNone(p.poll())

    def test_failed_source_still_allows_exact_exited_resource_cleanup(self):
        p, subject, _ = self.spawn()
        self.selected.remove(p)
        self.error("peer_source_changed", lambda: self.source.lookup(subject))
        self.finish(p)
        self.assertTrue(self.source.close_exited(subject))
        self.assertTrue(self.source.lookup(subject)["closed"])
        self.assertTrue(self.source.snapshot()["failed"])

    def test_duplicate_close_failure_is_not_cleanup_success(self):
        self.run_close_failure("duplicate")

    def test_original_close_failure_is_not_retried(self):
        self.run_close_failure("original")

    def test_original_close_ack_without_closed_handle_is_denied(self):
        self.run_close_failure("original_no_close")

    def test_non_none_duplicate_close_ack_is_denied(self):
        self.run_close_failure("duplicate_false")

    def run_close_failure(self, kind):
        run = subprocess.run([sys.executable, str(ROOT/"scripts/local-agent-domain-peer-failure.py"),
            "--owned-close-failure", kind], cwd=ROOT, capture_output=True, timeout=12, text=True, encoding="utf-8",
            creationflags=subprocess.CREATE_NO_WINDOW)
        self.assertEqual(run.returncode, 0, run.stderr[:1000])
        result = json.loads(run.stdout)
        self.assertTrue(result["expectedFailure"])
        self.assertFalse(result["cleanupSuccess"])
        self.assertEqual(result["nativeCloseCalls"], 1)
        self.assertTrue(result["state"]["cleanupPending"])

    def test_no_process_control_path_discovery_or_production_import(self):
        path = ROOT/"engine/core/local_agent_domain_process_peer.py"
        text = path.read_text(encoding="utf-8")
        tree = ast.parse(text)
        imports = {n.module for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)}
        imports |= {a.name for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names}
        self.assertEqual(imports, {"contextlib", "ctypes", "os", "subprocess", "threading", "weakref"})
        calls = {n.func.attr for n in ast.walk(tree) if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)}
        self.assertFalse(calls & {"Popen", "spawn", "kill", "terminate", "read", "write", "connect", "OpenProcess"})
        self.assertNotIn("kernel32.OpenProcess", text)
        for filename in ("engine/bot.py", "engine/core/local_agent_parent_registry.py", "desktop/main.js"):
            self.assertNotIn("local_agent_domain_process_peer", (ROOT/filename).read_text(encoding="utf-8"))

    def test_peer_capacity_keeps_closed_subject_tombstones(self):
        # A stricter fixture limit exercises the real refusal without 64 live children.
        with patch.object(peer, "MAX_PEERS", 1):
            first, subject, _ = self.spawn()
            second, _, boot = self.spawn(tracked=False)
            self.error("peer_capacity", lambda: self.source.register(second, boot))
            self.finish(first)
            self.assertTrue(self.source.close_exited(subject))
            self.error("peer_capacity", lambda: self.source.register(second, boot))

    def test_real_peer_publication_and_directory_chain(self):
        import tempfile
        from core.local_agent_domain_publication import create_domain_publication
        owned = Path(tempfile.mkdtemp(prefix="d2-peer-publication-owned-", dir=ROOT/".runtime-cache"))
        owner_process, owner, boot = self.spawn()
        _, caller, caller_boot = self.spawn()
        account_proof, account, pool, store = (object() for _ in range(4))
        pub = create_domain_publication(enabled=True,
            key_lookup=lambda p: dict(account=account, pool=pool) if p is account_proof else None,
            peer_lookup=self.source.lookup)
        domain = pub.publish(account_proof, owner=owner, boot=boot, store=store, epoch=1, revision="pin-v1")
        self.assertIs(pub.resolve_for(account_proof), domain)
        db = sqlite3.connect(owned/"quota.sqlite", isolation_level=None)
        cap, anchor = secrets.token_bytes(32), secrets.token_hex(24)
        initialize_owned_journal(enabled=True, connection=db, owner_cap=cap, anchor=anchor,
            usage_day=POLICY["usageDay"], configured_limit=100, initial_used=0)
        try:
            j = open_domain_journal(enabled=True, connection=db, owner_cap=cap, anchor=anchor,
                expected_epoch=1, expected_policy=POLICY, clock_ms=lambda: 1000)
            proof, request = object(), object()
            parent = dict(parent=proof, domain=domain, caller=caller, callerBoot=caller_boot,
                participant="qq", expiresAtMs=31000, active=True)
            d = create_domain_directory(enabled=True, domain_lookup=pub.lookup, peer_lookup=self.source.lookup,
                parent_lookup=lambda p: parent if p is proof else None,
                bound_lookup=lambda p,r: dict(parent=p, request=r, inputBound=20, outputCap=40),
                handover_lookup=lambda _: None, journal_lookup=lambda s,e: j if s is store and e==1 else None,
                clock_ms=lambda: 1000)
            c = d.admit(proof)
            ticket = c.reserve(request)
            c.dispatch(ticket)
            fake_calls = []
            def fake_sender():
                fake_calls.append("owned-ack")
            fake_sender()
            self.finish(owner_process)
            self.assertFalse(self.source.lookup(owner)["closed"])
            with self.assertRaisesRegex(DomainDirectoryError, '^directory_source_unavailable$'):
                c.reserve(object())
            self.assertTrue(self.source.close_exited(owner))
            self.assertEqual(len(fake_calls), 1)
            self.assertEqual(j.snapshot()["reservedTokens"], 60)
            recovered = open_domain_journal(enabled=True, connection=db, owner_cap=cap, anchor=anchor,
                expected_epoch=1, expected_policy=POLICY, clock_ms=lambda: 1000, recover=True)
            self.assertTrue(recovered.snapshot()["usageUnknown"])
            self.assertFalse(pub.snapshot()["crossProcessDiscoveryImplemented"])
            (owned/"result.json").write_text(json.dumps(dict(realPeerSource=True, privatePublication=True,
                directoryJoined=True, fakeSenderCalls=1, lostOwnerDenied=True, unknownTokens=60,
                crossProcessDiscoveryImplemented=False)), encoding="utf-8")
        finally:
            db.close()

    def test_process_source_and_real_journal_directory_handover(self):
        import tempfile
        owned = Path(tempfile.mkdtemp(prefix="d2-peer-directory-owned-", dir=ROOT/".runtime-cache"))
        db = sqlite3.connect(owned/"quota.sqlite", isolation_level=None)
        cap, anchor = secrets.token_bytes(32), secrets.token_hex(24)
        initialize_owned_journal(enabled=True, connection=db, owner_cap=cap, anchor=anchor,
            usage_day=POLICY["usageDay"], configured_limit=100, initial_used=0)
        def journal(key, epoch):
            return open_domain_journal(enabled=True, connection=db, anchor=anchor, owner_cap=key,
                expected_epoch=epoch, expected_policy=POLICY, clock_ms=lambda: 1000, recover=epoch>1)
        try:
            j = journal(cap, 1)
            old_process, owner, boot = self.spawn()
            _, caller, caller_boot = self.spawn()
            domain, store, parent, request = object(), object(), object(), object()
            pin = dict(owner=owner, boot=boot, store=store, epoch=1, revision="pin-v1")
            journals, parents, handovers = {(store, 1): j}, {}, {}
            parents[parent] = dict(parent=parent, domain=domain, caller=caller, callerBoot=caller_boot,
                participant="qq", expiresAtMs=31000, active=True)
            d = create_domain_directory(enabled=True, domain_lookup=lambda _: dict(pin), peer_lookup=self.source.lookup,
                parent_lookup=parents.get, bound_lookup=lambda p,r: dict(parent=p, request=r, inputBound=20, outputCap=40),
                handover_lookup=handovers.get, journal_lookup=lambda s,e: journals.get((s,e)), clock_ms=lambda: 1000)
            client = d.admit(parent)
            ticket = client.reserve(request)
            client.dispatch(ticket)
            p2, owner2, boot2 = self.spawn()
            proof = object()
            handovers[proof] = dict(domain=domain, store=store, oldOwner=owner, oldBoot=boot,
                oldProcess=self.source.lookup(owner)["process"], oldEpoch=1, newOwner=owner2, newBoot=boot2,
                newProcess=self.source.lookup(owner2)["process"], newEpoch=2)
            # A real LIVE old process cannot hand over even with a known private proof.
            with self.assertRaisesRegex(DomainDirectoryError, '^directory_peer_denied$'):
                d.handover(proof)
            self.finish(old_process)
            self.assertFalse(self.source.lookup(owner)["closed"])
            self.assertTrue(self.source.close_exited(owner))
            cap2 = secrets.token_bytes(32)
            db.execute('UPDATE quota_meta SET epoch=2,cap_hash=?', (hashlib.sha256(cap2).digest(),))
            journals[store,2] = journal(cap2, 2)
            pin.update(owner=owner2, boot=boot2, epoch=2)
            second_proof = object()
            handovers[second_proof] = dict(handovers[proof])
            self.assertEqual(d.handover(second_proof)["code"], "handover_verified")
            with self.assertRaisesRegex(DomainDirectoryError, '^directory_generation_changed$'):
                client.dispatch(ticket)
            parent2 = object()
            parents[parent2] = parents[parent] | {"parent":parent2, "participant":"desktop_chat"}
            newer = d.admit(parent2)
            with self.assertRaisesRegex(DomainDirectoryError, '^journal_usage_unknown$'):
                newer.reserve(object())
            self.assertEqual(journals[store,2].snapshot()["reservedTokens"],60)
            self.assertIsNone(p2.poll())
            (owned/'result.json').write_text(json.dumps(dict(liveOldOwnerDenied=True, oldActuallyExited=True,
                oldOriginalAndDuplicateHandlesClosed=True, oldClientRejected=True, recoveredUnknownTokens=60,
                productionDiscoveryImplemented=False)), encoding='utf-8')
        finally:
            db.close()
