"""Fixed synthetic capacity fixture; no process authentication or provider."""
import argparse
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "engine"))
from core.local_agent_domain_publication import PublicationError, create_domain_publication  # noqa: E402


def run():
    owner, boot, store, instance = (object() for _ in range(4))
    peer = dict(subject=owner, boot=boot, process=instance, alive=True, closed=False)
    keys = {}
    factory = lambda: create_domain_publication(enabled=True, key_lookup=keys.get, peer_lookup=lambda _: dict(peer))
    pub = factory()
    first = None
    for _ in range(128):
        proof = object()
        keys[proof] = dict(account=object(), pool=object())
        pub.publish(proof, owner=owner, boot=boot, store=store, epoch=1, revision="pin-v1")
        first = proof if first is None else first
    assert pub.snapshot()["domains"] == 128
    other = factory()
    proof = object()
    keys[proof] = dict(account=object(), pool=object())
    try:
        other.publish(proof, owner=owner, boot=boot, store=store, epoch=1, revision="pin-v1")
        raise AssertionError("129th domain admitted")
    except PublicationError as exc:
        assert str(exc) == "publication_capacity"
    del pub
    try:
        other.publish(first, owner=owner, boot=boot, store=store, epoch=1, revision="pin-v1")
        raise AssertionError("old claim reset after caller dropped")
    except PublicationError as exc:
        assert str(exc) == "publication_already_owned"
    print(json.dumps(dict(domains=128, capacityRejected=True, tombstonesRetained=True,
        syntheticPeerOnly=True, globalHardLimitGuaranteed=False)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--owned-capacity", action="store_true", required=True)
    parser.parse_args()
    run()
