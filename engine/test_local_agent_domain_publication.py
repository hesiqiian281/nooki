"""Private publication contract, synthetic ports only unless explicitly joined."""
import ast
import copy
import json
from pathlib import Path
import subprocess
import sys
import unittest

from core.local_agent_domain_publication import PublicationError, create_domain_publication

ROOT = Path(__file__).resolve().parent.parent


class PublicationTests(unittest.TestCase):
    def setUp(self):
        self.proof, self.account, self.pool = object(), object(), object()
        self.owner, self.boot, self.store, self.instance = (object() for _ in range(4))
        self.keys = {self.proof: dict(account=self.account, pool=self.pool)}
        self.peers = {self.owner: dict(subject=self.owner, boot=self.boot, process=self.instance, alive=True, closed=False)}
        self.pub = create_domain_publication(enabled=True, key_lookup=self.keys.get, peer_lookup=self.peers.get)
        self.binding = dict(owner=self.owner, boot=self.boot, store=self.store, epoch=1, revision="pin-v1")

    def error(self, code, action):
        with self.assertRaisesRegex(PublicationError, "^" + code + "$"):
            action()

    def test_changed_origin_key_revokes_published_domain(self):
        domain = self.pub.publish(self.proof, **self.binding)
        self.keys[self.proof] = dict(account=object(), pool=self.pool)
        self.error("publication_key_changed", lambda: self.pub.lookup(domain))

    def test_key_mapping_restore_cannot_revive_same_proof(self):
        self.pub.publish(self.proof, **self.binding)
        self.keys[self.proof] = dict(account=object(), pool=self.pool)
        self.error("publication_key_changed", lambda: self.pub.resolve_for(self.proof))
        self.keys[self.proof] = dict(account=self.account, pool=self.pool)
        self.error("publication_key_denied", lambda: self.pub.resolve_for(self.proof))

    def test_default_off_and_strict_enablement(self):
        self.assertIsNone(create_domain_publication(key_lookup=object(), peer_lookup=object()))
        for flag in (1, None, "true"):
            self.error("enablement_invalid", lambda: create_domain_publication(enabled=flag))
        self.error("publication_ports_invalid", lambda: create_domain_publication(enabled=True))

    def test_resolve_returns_same_domain_without_new_publication(self):
        domain = self.pub.publish(self.proof, **self.binding)
        self.assertIs(self.pub.resolve_for(self.proof), domain)
        self.assertIs(self.pub.resolve_for(self.proof), domain)
        pin = self.pub.lookup(domain)
        pin["store"] = object()
        self.assertIs(self.pub.lookup(domain)["store"], self.store)
        self.assertEqual(self.pub.snapshot()["domains"], 1)

    def test_conflicting_store_epoch_or_owner_cannot_publish(self):
        self.pub.publish(self.proof, **self.binding)
        for change in ({"store": object()}, {"epoch": 2}, {"owner": object()}, {"revision": "changed"}):
            self.error("publication_already_owned", lambda: self.pub.publish(self.proof, **(self.binding | change)))
        self.assertEqual(self.pub.snapshot()["domains"], 1)

    def test_second_factory_same_canonical_key_cannot_reset(self):
        self.pub.publish(self.proof, **self.binding)
        second = create_domain_publication(enabled=True, key_lookup=self.keys.get, peer_lookup=self.peers.get)
        self.error("publication_already_owned", lambda: second.publish(self.proof, **self.binding))
        self.error("publication_not_found", lambda: second.resolve_for(self.proof))

    def test_missing_publication_has_no_local_fallback(self):
        self.error("publication_not_found", lambda: self.pub.resolve_for(self.proof))
        self.assertEqual(self.pub.snapshot()["domains"], 0)

    def test_json_unknown_or_copy_cannot_select_account(self):
        for proof in ({"account": "claimed", "pool": "claimed"}, object(), copy.copy(self.proof)):
            self.error("publication_key_denied", lambda: self.pub.resolve_for(proof))
        self.assertEqual(self.pub.snapshot()["domains"], 0)

    def test_failed_peer_publication_is_not_retried_after_restore(self):
        self.peers[self.owner]["alive"] = False
        self.error("publication_peer_unavailable", lambda: self.pub.publish(self.proof, **self.binding))
        self.peers[self.owner]["alive"] = True
        self.error("publication_peer_unavailable", lambda: self.pub.resolve_for(self.proof))
        self.error("publication_already_owned", lambda: self.pub.publish(self.proof, **self.binding))

    def test_peer_instance_change_latches_even_when_restored(self):
        domain = self.pub.publish(self.proof, **self.binding)
        self.peers[self.owner]["process"] = object()
        self.error("publication_peer_unavailable", lambda: self.pub.lookup(domain))
        self.peers[self.owner]["process"] = self.instance
        self.error("publication_peer_unavailable", lambda: self.pub.lookup(domain))

    def test_late_key_change_in_peer_callback_does_not_publish_success(self):
        def peers(_):
            self.keys[self.proof] = dict(account=object(), pool=self.pool)
            return self.peers[self.owner]
        self.pub._peers = peers
        self.error("publication_key_changed", lambda: self.pub.publish(self.proof, **self.binding))
        self.assertEqual(self.pub.snapshot()["failed"], 1)

    def test_unknown_boot_or_pid_field_cannot_authenticate_peer(self):
        self.peers[self.owner]["process"] = 1234
        self.error("publication_peer_unavailable", lambda: self.pub.publish(self.proof, **self.binding))

    def test_ended_owner_not_replaced_or_deleted(self):
        domain = self.pub.publish(self.proof, **self.binding)
        self.peers[self.owner].update(alive=False, closed=True)
        self.error("publication_peer_unavailable", lambda: self.pub.lookup(domain))
        self.error("publication_already_owned", lambda: self.pub.publish(self.proof, **(self.binding | {"owner":object(), "epoch":2})))

    def test_capacity_and_dropped_caller_keep_tombstones(self):
        run = subprocess.run([sys.executable, str(ROOT/"scripts/local-agent-domain-publication-capacity.py"),
            "--owned-capacity"], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", timeout=10)
        self.assertEqual(run.returncode, 0, run.stderr[:1000])
        result = json.loads(run.stdout)
        self.assertTrue(result["capacityRejected"])
        self.assertTrue(result["tombstonesRetained"])

    def test_no_io_capability_or_production_import(self):
        text = (ROOT/"engine/core/local_agent_domain_publication.py").read_text(encoding="utf-8")
        tree = ast.parse(text)
        imports = {n.module for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)}
        imports |= {a.name for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names}
        self.assertEqual(imports, {"contextlib", "threading"})
        calls = {n.func.attr for n in ast.walk(tree) if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)}
        self.assertFalse(calls & {"Popen", "open", "connect", "execute", "send", "kill", "terminate"})
        for filename in ("engine/bot.py", "engine/core/local_agent_parent_registry.py", "desktop/main.js"):
            self.assertNotIn("local_agent_domain_publication", (ROOT/filename).read_text(encoding="utf-8"))
        self.assertFalse(self.pub.snapshot()["crossProcessDiscoveryImplemented"])
        self.assertFalse(self.pub.snapshot()["globalHardLimitGuaranteed"])
