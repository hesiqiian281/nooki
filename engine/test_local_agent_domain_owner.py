"""Synthetic private-source contract tests plus separate OWNED native/peer ports.

No production canonical mapping, continuity authority, discovery or sender.
"""
import importlib.util
import os
from pathlib import Path
import secrets
import subprocess
import sys
import threading
import unittest
from unittest.mock import patch

from core.computer_run_budget import ComputerRunBudget
from core.local_agent_domain_owner import OwnerError, create_owner_qualification
from core.local_agent_domain_process_peer import create_process_peer_source
from core import local_agent_runtime_contract as wire

ROOT = Path(__file__).resolve().parent.parent


class Harness:
    def __init__(self, account=None, pool=None):
        self.account, self.pool = account or object(), pool or object()
        self.cap, self.lease, self.owner, self.boot, self.process, self.namespace = (object() for _ in range(6))
        self.sp, self.cp, self.anchor, self.parent, self.old, self.old_boot, self.old_process, self.rev = (object() for _ in range(8))
        self.now, self.hook, self.external_peer, self.external_physical = 1000, None, None, None
        self.key = dict(account=self.account, pool=self.pool)
        self.physical = self.key | dict(owner=self.owner, boot=self.boot, process=self.process, lease=self.lease,
            namespace=self.namespace, threadId=threading.get_ident(), held=True, closed=False, waitCode=0, expiresAtMs=31000)
        self.peers = {self.owner:dict(subject=self.owner, boot=self.boot, process=self.process, alive=True, closed=False),
            self.old:dict(subject=self.old, boot=self.old_boot, process=self.old_process, alive=False, closed=True)}
        self.store = self.key | dict(proof=self.sp, owner=self.owner, boot=self.boot, store=object(),
            epoch=2, revision="owned-v1", anchor=self.anchor, progress=5)
        self.continuity = {k:v for k,v in self.store.items() if k not in {"proof", "revision"}}
        self.continuity.update(proof=self.cp, previousOwner=None, previousBoot=None, previousProcess=None,
            previousEpoch=0, revocation=None)
        self.revocation = dict(proof=self.rev, owner=self.old, boot=self.old_boot, process=self.old_process,
            store=self.store["store"], epoch=1)
        self.budget = ComputerRunBudget(1, max_output_tokens=64, reported_total_limit=90)
        self.parent_value = self.key | dict(parent=self.parent, owner=self.owner, boot=self.boot, budget=self.budget,
            accepted=True, active=True, expiresAtMs=21000)
        self.keys = lambda cap:self.key if cap is self.cap else None
        self.physicals = lambda lease:self.external_physical(lease) if self.external_physical else self.physical if lease is self.lease else None
        self.stores = lambda p:self.store if p is self.sp else None
        self.continuities = lambda p:self.continuity if p is self.cp else None
        self.revocations = lambda p:self.revocation if p is self.rev else None
        self.parents = lambda p:self.parent_value if p is self.parent else None
        self.host = self.new_host()
        self.ticket = self.client = None

    def peer(self, owner):
        if self.hook:
            self.hook()
        return self.external_peer(owner) if self.external_peer else self.peers.get(owner)

    def new_host(self):
        return create_owner_qualification(enabled=True, canonical_lookup=lambda p:self.keys(p),
            physical_lookup=lambda p:self.physicals(p), peer_lookup=self.peer, store_lookup=lambda p:self.stores(p),
            continuity_lookup=lambda p:self.continuities(p), revocation_lookup=lambda p:self.revocations(p),
            parent_lookup=lambda p:self.parents(p), clock_ms=lambda:self.now)

    def acquire(self):
        self.ticket = self.host.acquire_owner(self.cap, self.lease)
        return self.ticket

    def publish(self):
        if self.ticket is None:
            self.acquire()
        return self.host.publish_verified_owner(self.ticket, self.sp, self.cp)

    def qualify(self):
        self.publish()
        self.client = self.host.lookup_existing(self.cap, self.parent)
        return self.client

    def history(self):
        self.continuity.update(previousOwner=self.old, previousBoot=self.old_boot, previousProcess=self.old_process,
            previousEpoch=1, revocation=self.rev)


class OwnerTests(unittest.TestCase):
    def setUp(self):
        self.h = Harness()

    def denied(self, action):
        with self.assertRaises(OwnerError) as error:
            action()
        self.assertNotIn("PRIVATE_RAW", str(error.exception))

    def test_default_off_strict_flag_and_missing_ports(self):
        self.assertIsNone(create_owner_qualification(clock_ms=object()))
        for flag in (1, None, "true"):
            self.denied(lambda:create_owner_qualification(enabled=flag))
        self.denied(lambda:create_owner_qualification(enabled=True))

    def test_physical_acquisition_is_unproven_and_has_no_client(self):
        h = self.h; h.acquire()
        self.assertEqual(h.host.snapshot(h.ticket)["phase"], "physical_held_unproven")
        self.denied(lambda:h.host.lookup_existing(h.cap, h.parent))
        self.assertFalse(h.host.snapshot(h.ticket)["productionReady"])

    def test_normal_qualified_offline_reuses_original_budget_without_reserving(self):
        h = self.h; before = h.budget.snapshot(); c = h.qualify()
        self.assertEqual(c.check()["code"], "owner_qualified_offline")
        self.assertFalse(c.check()["productionReady"])
        self.assertFalse(c.check()["globalHardLimitGuaranteed"])
        for k in ("modelRequestsReserved", "usageReceiptsReceived", "reportedTotalTokensLowerBound"):
            self.assertEqual(h.budget.snapshot()[k], before[k])
        self.assertFalse(hasattr(c, "dispatch")); self.assertFalse(hasattr(c, "reserve"))

    def test_valid_previous_owner_requires_fence_and_actual_closed_source(self):
        h = self.h; h.history(); self.assertFalse(h.qualify().check()["productionReady"])

    def test_unknown_canonical_cap_cannot_be_restored_or_reacquired(self):
        h = self.h; h.key = None
        self.denied(h.acquire)
        h.key = dict(account=h.account, pool=h.pool)
        self.denied(h.acquire)

    def test_json_cap_lease_and_proofs_do_not_authorize(self):
        h = self.h
        self.denied(lambda:h.host.acquire_owner(dict(account="fake"), h.lease))
        self.denied(lambda:h.host.acquire_owner(h.cap, dict(held=True)))
        for proof in (True, {}, "verified"):
            other = Harness(); other.acquire()
            self.denied(lambda:other.host.publish_verified_owner(other.ticket, proof, other.cp))

    def test_failed_physical_claim_blocks_second_factory_same_canonical_domain(self):
        h = self.h; h.physical["held"] = False; self.denied(h.acquire)
        other = Harness(h.account, h.pool)
        self.denied(other.acquire)

    def test_foreign_ticket_cannot_revoke_original(self):
        h = self.h; h.qualify(); other = Harness(); other.acquire()
        self.denied(lambda:h.host.revoke(other.ticket))
        self.assertEqual(h.client.check()["code"], "owner_qualified_offline")

    def test_duplicate_publication_latches_no_replay(self):
        h = self.h; h.qualify(); self.denied(h.publish); self.denied(h.client.check)

    def test_missing_store_or_continuity_cannot_qualify_or_retry(self):
        for field in ("store", "continuity"):
            h = Harness(); h.acquire(); old = getattr(h, field); setattr(h, field, None)
            self.denied(h.publish); setattr(h, field, old); self.denied(h.publish)

    def test_abandoned_or_fresh_physical_lease_still_needs_continuity(self):
        for wait_code in (0, 128):
            h = Harness(); h.physical["waitCode"] = wait_code; h.acquire(); h.continuity = None
            self.denied(h.publish)
            self.assertNotEqual(h.host.snapshot(h.ticket)["phase"], "qualified_offline")

    def test_previous_exit_without_close_never_qualifies(self):
        h = self.h; h.history(); h.peers[h.old]["closed"] = False
        self.denied(h.publish)

    def test_previous_owner_alive_never_qualifies(self):
        h = self.h; h.history(); h.peers[h.old].update(alive=True, closed=False)
        self.denied(h.publish)

    def test_previous_closed_boolean_without_private_revocation_denied(self):
        h = self.h; h.history(); h.continuity["revocation"] = True
        self.denied(h.publish)

    def test_previous_epoch_not_advanced_denied(self):
        h = self.h; h.history(); h.continuity["previousEpoch"] = h.store["epoch"]
        self.denied(h.publish)

    def test_old_owner_revives_or_fence_disappears_stops_existing_clients(self):
        for mutate in (lambda h:h.peers[h.old].update(alive=True, closed=False), lambda h:setattr(h, "revocation", None)):
            h = Harness(); h.history(); h.qualify(); mutate(h); self.denied(h.client.check)
            h.peers[h.old].update(alive=False, closed=True)
            self.denied(h.client.check)

    def test_peer_callback_changing_physical_binding_is_rejected(self):
        h = self.h; h.acquire()
        h.hook = lambda:h.physical.update(namespace=object())
        self.denied(h.publish)

    def test_store_read_or_parent_read_cannot_renew_expired_window(self):
        h = self.h; h.acquire()
        def delayed_store(p):
            h.now = 31000
            return h.store if p is h.sp else None
        h.stores = delayed_store
        self.denied(h.publish)
        h = Harness(); h.publish()
        def delayed_parent(p):
            h.now = 21000
            return h.parent_value if p is h.parent else None
        h.parents = delayed_parent
        self.denied(lambda:h.host.lookup_existing(h.cap, h.parent))

    def test_clock_rollback_denies_and_does_not_revive(self):
        h = self.h; h.qualify(); h.now = 999
        self.denied(h.client.check); h.now = 1000; self.denied(h.client.check)

    def test_parent_expiry_is_not_extended_to_owner_deadline(self):
        h = self.h; h.qualify(); h.now = 21000
        self.denied(h.client.check); h.now = 21001; self.denied(h.client.check)

    def test_parent_denial_does_not_revoke_other_original_parent(self):
        h = self.h; h.qualify(); other, other_budget = object(), ComputerRunBudget(1, max_output_tokens=64, reported_total_limit=90)
        second = h.parent_value | dict(parent=other, budget=other_budget)
        h.parents = lambda p:h.parent_value if p is h.parent else second if p is other else None
        c2 = h.host.lookup_existing(h.cap, other)
        h.parent_value["active"] = False
        self.denied(h.client.check)
        self.assertEqual(c2.check()["code"], "owner_qualified_offline")

    def test_parent_looks_valid_in_json_but_unknown_proof_is_denied(self):
        h = self.h; h.publish()
        self.denied(lambda:h.host.lookup_existing(h.cap, dict(accepted=True, active=True)))
        self.denied(lambda:h.host.lookup_existing(h.cap, object()))

    def test_not_admitted_parent_and_rebinding_cannot_resume_same_proof(self):
        h = self.h; h.publish(); h.parent_value["accepted"] = False
        self.denied(lambda:h.host.lookup_existing(h.cap, h.parent))
        h.parent_value["accepted"] = True
        self.denied(lambda:h.host.lookup_existing(h.cap, h.parent))

    def test_parent_budget_identity_limits_and_outstanding_are_guarded(self):
        for mutate in (lambda h:h.parent_value.update(budget=object()),
                lambda h:setattr(h.budget, "max_output_tokens", 128),
                lambda h:h.budget.reserve([dict(content="owned")], semantic=True)):
            h = Harness(); h.qualify(); mutate(h)
            self.denied(h.client.check)

    def test_parent_source_exception_is_redacted(self):
        h = self.h; h.qualify()
        def failed(_):
            raise ValueError("PRIVATE_RAW")
        h.parents = failed
        self.denied(h.client.check)

    def test_wrong_thread_cannot_publish_revoke_or_close(self):
        h = self.h; h.qualify(); errors = []
        def run():
            for f in (h.publish, lambda:h.host.revoke(h.ticket), lambda:h.host.observe_close(h.ticket)):
                try:
                    f()
                except OwnerError as e:
                    errors.append(str(e))
        t = threading.Thread(target=run); t.start(); t.join(timeout=2)
        self.assertFalse(t.is_alive()); self.assertEqual(errors, ["owner_thread_denied"]*3)
        self.assertEqual(h.client.check()["code"], "owner_qualified_offline")

    def test_reentrant_callback_does_not_deadlock_or_publish(self):
        h = self.h; h.acquire(); h.hook = lambda:h.host.revoke(h.ticket)
        self.denied(h.publish)

    def test_revoke_synchronously_disables_client_before_close(self):
        h = self.h; h.qualify(); h.host.revoke(h.ticket)
        self.denied(h.client.check)
        self.assertTrue(h.host.snapshot(h.ticket)["cleanupPending"])
        self.assertFalse(h.host.observe_close(h.ticket))

    def test_exit_closed_streams_and_physical_release_are_independent(self):
        h = self.h; h.qualify()
        self.denied(lambda:h.host.observe_close(h.ticket))
        h.host.revoke(h.ticket); h.peers[h.owner].update(alive=False, closed=False)
        self.assertFalse(h.host.observe_close(h.ticket))
        h.peers[h.owner]["closed"] = True
        self.assertFalse(h.host.observe_close(h.ticket))
        h.physical["held"] = False
        self.assertFalse(h.host.observe_close(h.ticket))
        h.physical["closed"] = True
        self.assertTrue(h.host.observe_close(h.ticket)); self.assertTrue(h.host.observe_close(h.ticket))

    def test_cleanup_unknown_is_sticky_without_attempting_release(self):
        h = self.h; h.qualify(); h.host.revoke(h.ticket)
        old = h.physical; h.physical = None
        self.assertFalse(h.host.observe_close(h.ticket)); h.physical = old
        self.assertFalse(h.host.observe_close(h.ticket))
        self.assertTrue(h.host.snapshot(h.ticket)["cleanupFailed"])

    def test_closed_old_ticket_cannot_affect_new_owner_or_budget(self):
        h = self.h; h.qualify(); h.host.revoke(h.ticket)
        h.peers[h.owner].update(alive=False, closed=True); h.physical.update(held=False, closed=True)
        self.assertTrue(h.host.observe_close(h.ticket))
        newer = Harness(); newer.qualify()
        self.assertTrue(h.host.observe_close(h.ticket))
        self.assertEqual(newer.client.check()["code"], "owner_qualified_offline")
        self.assertEqual(newer.budget.requests, 0)

    def test_client_capacity_is_bounded_without_clearing_tombstones(self):
        h = self.h
        with patch("core.local_agent_domain_owner.MAX_CLIENTS", 1):
            h.qualify(); another = object()
            self.denied(lambda:h.host.lookup_existing(h.cap, another))
        self.assertEqual(h.client.check()["code"], "owner_qualified_offline")

    def test_boolean_held_cannot_be_replaced_by_integer_one(self):
        h = self.h; h.qualify(); h.physical["held"] = 1
        self.denied(h.client.check)

    def test_wait_zero_cannot_be_replaced_by_false(self):
        h = self.h; h.qualify(); h.physical["waitCode"] = False
        self.denied(h.client.check)

    def test_continuity_epoch_float_cannot_equal_store_integer(self):
        h = self.h; h.continuity["epoch"] = 2.0
        self.denied(h.publish)

    def test_revocation_epoch_float_cannot_equal_previous_integer(self):
        h = self.h; h.history(); h.revocation["epoch"] = 1.0
        self.denied(h.publish)

    def test_final_continuity_read_cannot_hide_physical_release(self):
        h = self.h; count = []
        def continuity(proof):
            count.append(True)
            if len(count) >= 3:
                h.physical["held"] = False
            return h.continuity if proof is h.cp else None
        h.continuities = continuity
        self.denied(h.publish)

    def test_failed_unknown_cap_cannot_revive_through_new_factory(self):
        h = self.h; h.key = None; self.denied(h.acquire)
        h.key = dict(account=h.account, pool=h.pool)
        other = h.new_host()
        self.denied(lambda:other.acquire_owner(h.cap, h.lease))

    def test_physical_timeout_reports_busy_without_fallback(self):
        h = self.h; h.physical.update(waitCode=258, held=False)
        with self.assertRaisesRegex(OwnerError, "^owner_busy$"):
            h.acquire()

    def test_malformed_source_exception_args_are_redacted(self):
        h = self.h
        def failed(_):
            raise OwnerError(dict(PRIVATE_RAW="not-exported"))
        h.keys = failed
        with self.assertRaisesRegex(OwnerError, "^owner_acquire_denied$"):
            h.acquire()

    def test_late_revoke_cannot_reopen_closed_cleanup_after_source_removed(self):
        h = self.h; h.qualify(); h.host.revoke(h.ticket)
        h.peers[h.owner].update(alive=False, closed=True); h.physical.update(held=False, closed=True)
        self.assertTrue(h.host.observe_close(h.ticket))
        h.physical = None  # original source legitimately disposed AFTER observed close
        h.host.revoke(h.ticket)  # delayed revocation for the old ticket
        self.assertEqual(h.host.snapshot(h.ticket)["phase"], "closed")
        self.assertTrue(h.host.observe_close(h.ticket))


def mutation_test(field, value):
    def run(self):
        h = self.h; h.qualify()
        target, key = field.split(".")
        original = getattr(h, target)[key]
        getattr(h, target)[key] = value() if callable(value) else value
        self.denied(h.client.check)
        getattr(h, target)[key] = original
        self.denied(h.client.check)
    return run


for _field, _value in (("key.account", object), ("physical.lease", object), ("physical.boot", object),
        ("physical.process", object), ("physical.held", False), ("physical.expiresAtMs", 40000),
        ("store.store", object), ("store.progress", 4), ("store.anchor", object), ("store.epoch", 3),
        ("continuity.progress", 4), ("continuity.proof", object)):
    setattr(OwnerTests, "test_changed_"+_field.replace(".", "_"), mutation_test(_field, _value))


@unittest.skipUnless(os.name == "nt", "Windows owned native sources")
class NativeOwnerTests(unittest.TestCase):
    def test_owned_mutex_port_detects_actual_release_without_releasing_for_caller(self):
        spec = importlib.util.spec_from_file_location("owned_mutex_fixture", ROOT/"scripts/local-agent-domain-owner-probe.py")
        module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
        m = module.NativeMutex("Local\\WhaleD2Owned_"+secrets.token_hex(16))
        try:
            self.assertEqual(m.wait(), 0)
            h = Harness()
            h.external_physical = lambda lease:h.physical | dict(held=m.owned, closed=m.handle is None) if lease is h.lease else None
            h.qualify(); self.assertTrue(m.owned)
            m.release()
            with self.assertRaises(OwnerError):
                h.client.check()
            m.close()
        finally:
            if m.handle is not None:
                m.close()

    def test_original_owned_popen_exit_is_not_close_or_handle_release(self):
        p = subprocess.Popen([sys.executable, "-I", "-c", "import sys;print('owned-ready',flush=True);sys.stdin.readline()"],
            cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            creationflags=subprocess.CREATE_NO_WINDOW)
        source, subject = create_process_peer_source(enabled=True, is_current=lambda q:q is p), None
        try:
            self.assertEqual(p.stdout.readline().strip(), b"owned-ready")
            boot = object(); subject = source.register(p, boot); peer = source.lookup(subject)
            h = Harness(); h.owner, h.boot, h.process = subject, boot, peer["process"]
            h.physical.update(owner=subject, boot=boot, process=peer["process"])
            for value in (h.store, h.continuity, h.parent_value):
                value.update(owner=subject, boot=boot)
            h.external_peer = source.lookup
            h.qualify(); h.host.revoke(h.ticket)
            p.stdin.write(b"stop\n"); p.stdin.flush(); p.wait(timeout=5)
            h.physical.update(held=False, closed=True)  # synthetic lease source, actual process source separate
            self.assertFalse(source.lookup(subject)["alive"]); self.assertFalse(source.lookup(subject)["closed"])
            self.assertFalse(h.host.observe_close(h.ticket)); self.assertFalse(p._handle.closed)
            for stream in (p.stdin, p.stdout, p.stderr):
                stream.close()
            self.assertTrue(source.close_exited(subject)); self.assertTrue(p._handle.closed)
            self.assertTrue(h.host.observe_close(h.ticket))
        finally:
            if p.poll() is None:
                try:
                    p.communicate(input=b"stop\n", timeout=5)
                except subprocess.TimeoutExpired:
                    p.kill(); p.wait(timeout=5)
                    self.fail("owned watchdog fired")
            for stream in (p.stdin, p.stdout, p.stderr):
                if not stream.closed:
                    stream.close()
            if subject is not None:
                self.assertTrue(source.close_exited(subject))
            elif not p._handle.closed:
                p._handle.Close()


class OriginalParentTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        spec = importlib.util.spec_from_file_location("owned_original_daily", ROOT/"scripts/local-agent-daily-parent-fixture.py")
        module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
        self.original, self.h = module.Harness(), Harness()
        self.original.register()
        o, h = self.original, self.h
        h.budget = o.budget
        def original_parent(proof):
            if proof is not h.parent:
                return None
            row = o.receiver._row(o.ref)
            try:
                accepted = o.receiver._receiver._owned(row["cap"])
            except wire.PortError:
                accepted = None
            active = bool(accepted and not accepted["stop"] and not accepted["released"] and not row["cancelled"]
                and accepted["service"].budget is o.budget and row["daily_parent"] is o.guard._parent)
            if active:
                try:
                    o.guard.before_send(o.ticket, o.budget)
                except wire.PortError:
                    active = False
            return h.key | dict(parent=h.parent, owner=h.owner, boot=h.boot, budget=row["budget"],
                accepted=accepted is not None, active=active, expiresAtMs=int(row["deadline"]*1000))
        h.parents = original_parent

    async def asyncTearDown(self):
        await self.original.close()

    async def test_actual_registry_d1_original_budget_retained_then_cancelled(self):
        o, h = self.original, self.h
        await o.admit(); before = o.budget.snapshot(); h.qualify()
        self.assertIs(h.client._row["parent"]["budget"], o.budget)
        self.assertEqual(h.client.check()["code"], "owner_qualified_offline")
        self.assertTrue(o.lock.locked()); self.assertEqual(o.calls, 0)
        self.assertEqual(o.budget.snapshot()["modelRequestsReserved"], before["modelRequestsReserved"])
        await o.receiver.dispatch("revoke", dict(parentRef=o.ref))
        with self.assertRaises(OwnerError):
            h.client.check()
        self.assertFalse(o.lock.locked()); self.assertEqual(o.calls, 0)

    async def test_actual_not_admitted_registry_parent_is_denied(self):
        h = self.h; h.publish()
        with self.assertRaises(OwnerError):
            h.host.lookup_existing(h.cap, h.parent)
        self.assertEqual(self.original.budget.requests, 0)
        self.assertFalse(self.original.lock.locked())
