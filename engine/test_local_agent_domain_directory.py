"""D2-1b synthetic identity ports + real owned SQLite, no production sender."""
import ast
import copy
import hashlib
from pathlib import Path
import secrets
import sqlite3
import tempfile
import unittest

from core.local_agent_domain_directory import DomainDirectoryError, create_domain_directory
from core.local_agent_domain_journal import initialize_owned_journal, open_domain_journal

ROOT = Path(__file__).resolve().parent.parent
POLICY = dict(usageDay="2026-10-28", configuredLimit=100, initialUsed=0, revision="owned-policy-v1")


class DirectoryTests(unittest.TestCase):
    def setUp(self):
        self.path = Path(tempfile.mkdtemp(prefix="d2-directory-owned-", dir=ROOT / ".runtime-cache"))
        self.db = sqlite3.connect(self.path / "quota.sqlite", isolation_level=None, timeout=0.1)
        self.db.execute("PRAGMA synchronous=FULL")
        self.cap, self.anchor = secrets.token_bytes(32), secrets.token_hex(24)
        initialize_owned_journal(enabled=True, connection=self.db, anchor=self.anchor, owner_cap=self.cap,
            usage_day=POLICY["usageDay"], configured_limit=100, initial_used=0)
        self.now = 1000
        self.j = self.journal(self.cap, 1)
        self.domain, self.store, self.owner, self.boot = object(), object(), object(), object()
        self.pins = {self.domain: dict(owner=self.owner, boot=self.boot, store=self.store, epoch=1, revision="pin-v1")}
        self.peers, self.parents, self.bounds, self.handovers = {}, {}, {}, {}
        self.peer(self.owner, self.boot)
        self.journals = {(self.store, 1): self.j}
        self.ports = dict(domain_lookup=lambda d: self.pins.get(d), peer_lookup=lambda p: self.peers.get(p),
            parent_lookup=lambda p: self.parents.get(p), bound_lookup=lambda p, r: self.bounds.get((p, r)),
            handover_lookup=lambda p: self.handovers.get(p), journal_lookup=lambda s, e: self.journals.get((s, e)),
            clock_ms=lambda: self.now)
        self.d = create_domain_directory(enabled=True, **self.ports)
        self.proof = self.parent()

    def tearDown(self):
        self.db.close()

    def journal(self, cap, epoch):
        return open_domain_journal(enabled=True, connection=self.db, anchor=self.anchor, owner_cap=cap,
            expected_epoch=epoch, expected_policy=POLICY, clock_ms=lambda: self.now, recover=epoch > 1)

    def peer(self, subject, boot):
        self.peers[subject] = dict(subject=subject, boot=boot, process=object(), alive=True, closed=False)
        return self.peers[subject]

    def parent(self, role="qq", domain=None):
        proof, caller, boot = object(), object(), object()
        self.peer(caller, boot)
        self.parents[proof] = dict(parent=proof, domain=self.domain if domain is None else domain,
            caller=caller, callerBoot=boot, participant=role, expiresAtMs=31000, active=True)
        return proof

    def request(self, proof=None, **changes):
        proof = self.proof if proof is None else proof
        request = object()
        self.bounds[proof, request] = dict(parent=proof, request=request, inputBound=20, outputCap=40) | changes
        return request

    def error(self, code, action):
        with self.assertRaisesRegex(DomainDirectoryError, "^" + code + "$"):
            action()

    def prepare_handover(self, alive=False, closed=True):
        old_process = self.peers[self.owner]["process"]
        self.peers[self.owner].update(alive=alive, closed=closed)
        owner, boot, cap = object(), object(), secrets.token_bytes(32)
        process = self.peer(owner, boot)["process"]
        self.pins[self.domain] = dict(owner=owner, boot=boot, store=self.store, epoch=2, revision="pin-v1")
        self.db.execute("UPDATE quota_meta SET epoch=2,cap_hash=?", (hashlib.sha256(cap).digest(),))
        self.journals[self.store, 2] = self.journal(cap, 2)
        proof = object()
        self.handovers[proof] = dict(domain=self.domain, store=self.store, oldOwner=self.owner,
            oldBoot=self.boot, oldProcess=old_process, oldEpoch=1, newOwner=owner, newBoot=boot,
            newProcess=process, newEpoch=2)
        return proof

    def test_default_off(self):
        self.assertIsNone(create_domain_directory(domain_lookup=object()))
        for value in (1, None, "true"):
            self.error("enablement_invalid", lambda: create_domain_directory(enabled=value))

    def test_private_ports_required(self):
        self.error("directory_ports_invalid", lambda: create_domain_directory(enabled=True,
            **(self.ports | {"peer_lookup": None})))

    def test_same_canonical_domain_two_roles_one_reservation(self):
        a = self.d.admit(self.proof)
        other = self.parent("desktop_chat")
        b = self.d.admit(other)
        ticket = a.reserve(self.request())
        a.dispatch(ticket)
        entries = []
        def fake_sender():
            entries.append("owned_fake_ack")
        fake_sender()
        self.error("journal_exhausted", lambda: b.reserve(self.request(other)))
        self.assertEqual(len(entries), 1)
        self.assertEqual(self.j.snapshot()["reservedTokens"], 60)
        self.assertEqual(self.d.snapshot()["domains"], 1)

    def test_client_has_only_narrow_methods(self):
        client = self.d.admit(self.proof)
        methods = {name for name in dir(client) if not name.startswith("_")}
        self.assertEqual(methods, {"reserve", "dispatch", "cancel"})
        self.assertNotIn("connection", repr(client))
        self.assertNotIn(self.cap.hex(), repr(client))

    def test_parent_json_copy_or_new_object_cannot_authorize(self):
        for proof in (dict(self.parents[self.proof]), object(), copy.copy(self.proof)):
            self.error("directory_parent_denied", lambda: self.d.admit(proof))
        self.assertEqual(self.d.snapshot()["clients"], 0)

    def test_parent_is_single_use(self):
        self.d.admit(self.proof)
        self.error("directory_parent_denied", lambda: self.d.admit(self.proof))

    def test_request_json_and_unregistered_handle_denied(self):
        c = self.d.admit(self.proof)
        self.error("directory_request_denied", lambda: c.reserve({"store": self.store}))
        self.error("directory_bound_denied", lambda: c.reserve(object()))
        self.assertEqual(self.j.snapshot()["attempts"], 0)

    def test_bound_wrong_parent_request_output_rejected(self):
        c = self.d.admit(self.proof)
        for change in ({"parent": object()}, {"request": object()}, {"inputBound": True}, {"inputBound": -1}, {"outputCap": 0}, {"outputCap": 32769}):
            request = self.request(**change)
            self.error("directory_bound_denied", lambda: c.reserve(request))
        self.assertEqual(self.j.snapshot()["attempts"], 0)

    def test_request_and_ticket_are_parent_bound(self):
        a = self.d.admit(self.proof)
        p = self.parent("computer_assist")
        b = self.d.admit(p)
        r = self.request()
        t = a.reserve(r)
        self.error("directory_request_denied", lambda: a.reserve(r))
        self.error("directory_ticket_denied", lambda: b.dispatch(t))
        self.error("directory_ticket_denied", lambda: a.dispatch(copy.copy(t)))
        self.error("directory_ticket_denied", lambda: a.dispatch({"attempt": "claimed"}))
        a.dispatch(t)
        self.error("journal_dispatch_denied", lambda: a.dispatch(t))

    def test_cancel_only_known_unsent_releases(self):
        c = self.d.admit(self.proof)
        t = c.reserve(self.request())
        self.assertEqual(c.cancel(t), {"code": "cancelled"})
        self.assertEqual(self.j.snapshot()["reservedTokens"], 0)
        self.error("journal_dispatch_denied", lambda: c.dispatch(t))

    def test_sent_cancel_keeps_unknown(self):
        c = self.d.admit(self.proof)
        t = c.reserve(self.request())
        c.dispatch(t)
        self.assertEqual(c.cancel(t), {"code": "unknown"})
        self.error("journal_usage_unknown", lambda: c.reserve(self.request()))
        self.assertEqual(self.j.snapshot()["reservedTokens"], 60)

    def test_parent_cancel_restore_is_permanently_denied(self):
        c = self.d.admit(self.proof)
        t = c.reserve(self.request())
        self.parents[self.proof]["active"] = False
        self.error("directory_parent_denied", lambda: c.dispatch(t))
        self.parents[self.proof]["active"] = True
        self.error("directory_parent_denied", lambda: c.dispatch(t))
        self.assertEqual(self.j.snapshot()["reservedTokens"], 60)

    def test_parent_deadline_cannot_be_extended(self):
        c = self.d.admit(self.proof)
        self.parents[self.proof]["expiresAtMs"] = 32000
        self.error("directory_parent_changed", lambda: c.reserve(self.request()))
        self.assertEqual(self.j.snapshot()["attempts"], 0)

    def test_bound_lookup_time_uses_original_deadline(self):
        r = self.request()
        def slow(parent, request):
            self.now = 31000
            return self.bounds.get((parent, request))
        self.d._bounds = slow  # trusted fixture port, not caller input
        c = self.d.admit(self.proof)
        self.error("directory_expired", lambda: c.reserve(r))
        self.assertEqual(self.j.snapshot()["attempts"], 0)

    def test_clock_rollback_latches_domain(self):
        c = self.d.admit(self.proof)
        self.now = 999
        self.error("directory_clock_invalid", lambda: c.reserve(self.request()))
        self.now = 1000
        self.error("directory_clock_invalid", lambda: c.reserve(self.request()))

    def test_owner_unreachable_no_local_fallback(self):
        c = self.d.admit(self.proof)
        self.peers.pop(self.owner)
        self.error("directory_peer_denied", lambda: c.reserve(self.request()))
        self.peer(self.owner, self.boot)
        self.error("directory_peer_denied", lambda: c.reserve(self.request()))
        self.assertEqual(self.j.snapshot()["attempts"], 0)

    def test_pid_string_or_json_not_process_instance(self):
        self.peers[self.owner]["process"] = "12345"
        self.error("directory_peer_denied", lambda: self.d.admit(self.proof))
        self.assertEqual(self.j.snapshot()["attempts"], 0)

    def test_pid_reuse_new_process_identity_denies(self):
        c = self.d.admit(self.proof)
        self.peers[self.owner]["process"] = object()
        self.error("directory_source_changed", lambda: c.reserve(self.request()))

    def test_caller_process_change_revokes_only_caller(self):
        c = self.d.admit(self.proof)
        caller = self.parents[self.proof]["caller"]
        self.peers[caller]["process"] = object()
        self.error("directory_parent_changed", lambda: c.reserve(self.request()))
        p = self.parent("background_llm")
        self.d.admit(p).reserve(self.request(p))

    def test_discovery_source_change_restored_still_revoked(self):
        c = self.d.admit(self.proof)
        old = dict(self.pins[self.domain])
        self.pins[self.domain]["revision"] = "changed"
        self.error("directory_source_changed", lambda: c.reserve(self.request()))
        self.pins[self.domain] = old
        self.error("directory_source_changed", lambda: c.reserve(self.request()))

    def test_discovery_failure_cannot_create_alternate_owner(self):
        self.pins.pop(self.domain)
        self.error("directory_discovery_denied", lambda: self.d.admit(self.proof))
        self.pins[self.domain] = dict(owner=self.owner, boot=self.boot, store=self.store, epoch=1, revision="pin-v1")
        p = self.parent()
        self.error("directory_discovery_failed", lambda: self.d.admit(p))

    def test_second_domain_cannot_alias_same_store(self):
        self.d.admit(self.proof)
        other = object()
        self.pins[other] = dict(self.pins[self.domain])
        p = self.parent(domain=other)
        self.error("directory_store_aliased", lambda: self.d.admit(p))

    def test_same_domain_cannot_switch_to_new_store(self):
        c = self.d.admit(self.proof)
        self.pins[self.domain]["store"] = object()
        self.error("directory_source_changed", lambda: c.reserve(self.request()))
        self.assertEqual(self.j.snapshot()["attempts"], 0)

    def test_changed_journal_object_denied(self):
        c = self.d.admit(self.proof)
        self.journals[self.store, 1] = self.journal(self.cap, 1)
        self.error("directory_source_changed", lambda: c.reserve(self.request()))

    def test_handover_json_or_fake_handle_denied(self):
        self.d.admit(self.proof)
        for proof in ({"closed": True, "pid": 12, "epoch": 2}, object()):
            self.error("directory_handover_denied", lambda: self.d.handover(proof))

    def test_live_old_owner_handover_denied(self):
        self.d.admit(self.proof)
        proof = self.prepare_handover(alive=True, closed=False)
        self.error("directory_peer_denied", lambda: self.d.handover(proof))

    def test_terminated_but_not_closed_does_not_authorize(self):
        self.d.admit(self.proof)
        proof = self.prepare_handover(alive=False, closed=False)
        self.error("directory_peer_denied", lambda: self.d.handover(proof))

    def test_old_process_identity_in_proof_must_match(self):
        self.d.admit(self.proof)
        proof = self.prepare_handover()
        self.handovers[proof]["oldProcess"] = object()
        self.error("directory_handover_denied", lambda: self.d.handover(proof))

    def test_handover_cannot_reset_store_or_skip_epoch(self):
        self.d.admit(self.proof)
        proof = self.prepare_handover()
        self.handovers[proof]["store"] = object()
        self.error("directory_handover_denied", lambda: self.d.handover(proof))
        second = object()
        self.handovers[second] = self.handovers[proof] | {"store": self.store, "newEpoch": 3}
        self.error("directory_handover_denied", lambda: self.d.handover(second))

    def test_verified_fixture_handover_retains_hold_no_old_cap(self):
        c = self.d.admit(self.proof)
        t = c.reserve(self.request())
        proof = self.prepare_handover()
        self.assertEqual(self.d.handover(proof)["code"], "handover_verified")
        self.error("directory_generation_changed", lambda: c.dispatch(t))
        p = self.parent("desktop_chat")
        new_client = self.d.admit(p)
        self.error("journal_exhausted", lambda: new_client.reserve(self.request(p)))
        self.assertEqual(self.journals[self.store, 2].snapshot()["reservedTokens"], 60)
        self.error("directory_handover_denied", lambda: self.d.handover(proof))

    def test_handover_does_not_refund_unknown(self):
        c = self.d.admit(self.proof)
        c.dispatch(c.reserve(self.request()))
        proof = self.prepare_handover()
        self.d.handover(proof)
        p = self.parent("local_candidate")
        self.error("journal_usage_unknown", lambda: self.d.admit(p).reserve(self.request(p)))
        self.assertTrue(self.journals[self.store, 2].snapshot()["usageUnknown"])

    def test_lost_journal_ack_keeps_reservation_redacts_and_stops(self):
        j = self.j
        class LostAck:
            snapshot, dispatch, cancel = j.snapshot, j.dispatch, j.cancel
            def reserve(inner, **kwargs):
                j.reserve(**kwargs)
                raise RuntimeError("SYNTHETIC_PRIVATE_ERROR")
        self.journals[self.store, 1] = LostAck()
        c = self.d.admit(self.proof)
        self.error("directory_journal_unavailable", lambda: c.reserve(self.request()))
        self.assertEqual(self.j.snapshot()["reservedTokens"], 60)
        self.error("directory_journal_unavailable", lambda: c.reserve(self.request()))

    def test_parent_capacity_not_reset(self):
        self.d.admit(self.proof)
        for _ in range(127):
            self.d.admit(self.parent())
        self.error("directory_capacity", lambda: self.d.admit(self.parent()))

    def test_callback_reentrancy_no_grant(self):
        c = self.d.admit(self.proof)
        def reenter(parent, request):
            self.d.snapshot()
        self.d._bounds = reenter
        self.error("directory_source_unavailable", lambda: c.reserve(self.request()))
        self.assertEqual(self.j.snapshot()["attempts"], 0)

    def test_private_snapshot_no_authority_or_global_claim(self):
        self.d.admit(self.proof)
        snap = self.d.snapshot()
        for name in ("productionIdentityVerified", "crossProcessDiscoveryImplemented", "globalHardLimitGuaranteed"):
            self.assertFalse(snap[name])
        self.assertNotIn(self.cap.hex(), str(snap))
        self.assertNotIn(self.anchor, str(snap))

    def test_dependency_and_default_production_boundary(self):
        source = ROOT / "engine/core/local_agent_domain_directory.py"
        tree = ast.parse(source.read_text(encoding="utf-8"))
        imports = {n.module for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)}
        imports |= {a.name for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names}
        self.assertEqual(imports, {"contextlib", "secrets", "threading", "local_agent_domain_budget", "local_agent_domain_journal"})
        calls = {n.func.attr for n in ast.walk(tree) if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)}
        self.assertFalse(calls & {"connect", "open", "send", "request", "execute", "recover", "unlink"})
        for filename in ("engine/bot.py", "engine/core/local_agent_parent_registry.py", "desktop/main.js"):
            self.assertNotIn("local_agent_domain_directory", (ROOT / filename).read_text(encoding="utf-8"))

    def test_wrong_epoch_ack_never_returns_ticket(self):
        j = self.j
        class WrongAck:
            snapshot, dispatch, cancel = j.snapshot, j.dispatch, j.cancel
            def reserve(inner, **kwargs):
                j.reserve(**kwargs)
                return {"code": "admitted", "ownerEpoch": 2}
        self.journals[self.store, 1] = WrongAck()
        c = self.d.admit(self.proof)
        self.error("directory_journal_unavailable", lambda: c.reserve(self.request()))
        self.assertEqual(self.j.snapshot()["reservedTokens"], 60)

    def test_late_old_peer_change_during_handover_denied(self):
        self.d.admit(self.proof)
        proof = self.prepare_handover()
        def late_change():
            self.peers[self.owner].update(alive=True, closed=False)
            return self.now
        self.d._clock = late_change
        self.error("directory_peer_denied", lambda: self.d.handover(proof))

    def test_late_discovery_change_after_reserve_keeps_hold_no_ticket(self):
        c = self.d.admit(self.proof)
        calls = 0
        def parent(proof):
            nonlocal calls
            calls += 1
            if calls == 3:  # final validation after durable reserve
                self.pins[self.domain]["revision"] = "changed"
            return self.parents.get(proof)
        self.d._parents = parent
        self.error("directory_source_changed", lambda: c.reserve(self.request()))
        self.assertEqual(self.j.snapshot()["reservedTokens"], 60)

    def test_two_owned_files_still_have_global_gap_but_client_cannot_switch(self):
        c = self.d.admit(self.proof)
        c.reserve(self.request())
        second = sqlite3.connect(self.path / "other.sqlite", isolation_level=None)
        try:
            cap, anchor = secrets.token_bytes(32), secrets.token_hex(24)
            initialize_owned_journal(enabled=True, connection=second, owner_cap=cap, anchor=anchor,
                usage_day=POLICY["usageDay"], configured_limit=100, initial_used=0)
            other = open_domain_journal(enabled=True, connection=second, owner_cap=cap, anchor=anchor,
                expected_epoch=1, expected_policy=POLICY, clock_ms=lambda: self.now)
            other.reserve(parent_id="a" * 48, attempt_id="b" * 48, participant="qq", input_bound=20,
                output_cap=40, expires_at_ms=31000)
            total = self.j.snapshot()["reservedTokens"] + other.snapshot()["reservedTokens"]
            self.assertEqual(total, 120)  # INTENTIONAL production-blocking counterexample
            self.assertFalse(self.d.snapshot()["globalHardLimitGuaranteed"])
            self.pins[self.domain]["store"] = object()
            self.error("directory_source_changed", lambda: c.reserve(self.request()))
        finally:
            second.close()

    def test_dispatch_ack_loss_keeps_intent_and_never_replays(self):
        j = self.j
        class LostDispatch:
            snapshot, reserve, cancel = j.snapshot, j.reserve, j.cancel
            def dispatch(inner, **args):
                j.dispatch(**args)
                raise RuntimeError("SYNTHETIC_PRIVATE_ERROR")
        self.journals[self.store, 1] = LostDispatch()
        c = self.d.admit(self.proof)
        t = c.reserve(self.request())
        self.error("directory_journal_unavailable", lambda: c.dispatch(t))
        self.error("directory_journal_unavailable", lambda: c.dispatch(t))
        self.assertEqual(self.j.snapshot()["unsettledRequests"], 1)
        self.assertEqual(self.j.snapshot()["reservedTokens"], 60)

    def test_reserve_ack_after_deadline_keeps_hold_without_ticket(self):
        j, fixture = self.j, self
        class LateAck:
            snapshot, dispatch, cancel = j.snapshot, j.dispatch, j.cancel
            def reserve(inner, **args):
                result = j.reserve(**args)
                fixture.now = 31000
                return result
        self.journals[self.store, 1] = LateAck()
        c = self.d.admit(self.proof)
        self.error("directory_expired", lambda: c.reserve(self.request()))
        self.assertEqual(self.j.snapshot()["reservedTokens"], 60)

    def test_bad_journal_attributes_are_fixed_error(self):
        class Broken:
            def __getattribute__(inner, name):
                raise RuntimeError("SYNTHETIC_PRIVATE_ERROR")
        self.journals[self.store, 1] = Broken()
        self.error("directory_journal_unavailable", lambda: self.d.admit(self.proof))
        self.assertEqual(self.j.snapshot()["attempts"], 0)

    def test_denied_handover_proof_cannot_be_retried_after_close(self):
        self.d.admit(self.proof)
        proof = self.prepare_handover(alive=True, closed=False)
        self.error("directory_peer_denied", lambda: self.d.handover(proof))
        self.peers[self.owner].update(alive=False, closed=True)
        self.error("directory_handover_denied", lambda: self.d.handover(proof))

    def test_all_six_declared_roles_use_same_directory_not_new_budget(self):
        for role in ("qq", "desktop_chat", "computer_assist", "local_candidate", "background_llm", "external_same_account"):
            proof = self.parent(role)
            client = self.d.admit(proof)
            ticket = client.reserve(self.request(proof))
            client.cancel(ticket)
        self.assertEqual(self.d.snapshot()["domains"], 1)
        self.assertEqual(self.j.snapshot()["attempts"], 6)
        self.assertEqual(self.j.snapshot()["reservedTokens"], 0)

    def test_changed_parent_participant_is_not_new_privilege(self):
        c = self.d.admit(self.proof)
        self.parents[self.proof]["participant"] = "external_same_account"
        self.error("directory_parent_changed", lambda: c.reserve(self.request()))
        self.assertEqual(self.j.snapshot()["attempts"], 0)

    def test_expired_parent_or_excess_window_not_admitted(self):
        self.parents[self.proof]["expiresAtMs"] = 1000
        self.error("directory_expired", lambda: self.d.admit(self.proof))
        proof = self.parent()
        self.parents[proof]["expiresAtMs"] = 31001
        self.error("directory_expired", lambda: self.d.admit(proof))
