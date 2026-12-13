"""Explicit standalone OWNED host fixture; never a production parent producer."""
import argparse
import asyncio
import json
from pathlib import Path
import secrets
import sqlite3
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT/"engine"))
from core import local_agent_boot_wire as boot_wire  # noqa: E402
from core.local_agent_acceptance import _decode  # noqa: E402
from core.local_agent_domain_directory import create_domain_directory  # noqa: E402
from core.local_agent_domain_host import create_domain_host  # noqa: E402
from core.local_agent_domain_journal import initialize_owned_journal, open_domain_journal  # noqa: E402


async def main(scenario):
    raw = sys.stdin.buffer.readline(16385)
    if not raw:
        return 0  # rejected duplicate bootstrap; no DB or replacement budget
    bootstrap = json.loads(raw)
    assert set(bootstrap) == {"version", "port", "bootRef", "key", "parentProof"}
    assert bootstrap["version"] == "local-agent-private-boot-v1"
    assert type(bootstrap["port"]) is int and 1 <= bootstrap["port"] <= 65535
    key, boot = bytes.fromhex(bootstrap["key"]), bootstrap["bootRef"]
    claim = _decode(bootstrap["parentProof"], key, boot)
    now = lambda: int(time.monotonic()*1000)
    wall = lambda: int(time.time()*1000)
    # Synthetic LOCAL producer. It creates the original fixture parent before
    # register, not inside the Host's wire admit/domain handler. Production must
    # provide its existing private Python parent and independently bound claim.
    owned = Path(tempfile.mkdtemp(prefix="d2-host-owned-", dir=ROOT/".runtime-cache"))
    db = sqlite3.connect(owned/"quota.sqlite", isolation_level=None, timeout=.1)
    cap, anchor = secrets.token_bytes(32), secrets.token_hex(24)
    policy = dict(usageDay="2026-10-28", configuredLimit=100, initialUsed=0, revision="owned-policy-v1")
    initialize_owned_journal(enabled=True, connection=db, owner_cap=cap, anchor=anchor,
        usage_day=policy["usageDay"], configured_limit=100, initial_used=0)
    journal = open_domain_journal(enabled=True, connection=db, owner_cap=cap, anchor=anchor,
        expected_epoch=1, expected_policy=policy, clock_ms=now)
    domain, owner, caller, owner_boot, caller_boot, store, proof, request = (object() for _ in range(8))
    peers = {owner: dict(subject=owner, boot=owner_boot, process=object(), alive=True, closed=False),
        caller: dict(subject=caller, boot=caller_boot, process=object(), alive=True, closed=False)}
    expires = now()+min(29000, claim["expiresAtMs"]-wall())
    parent = dict(parent=proof, domain=domain, caller=caller, callerBoot=caller_boot,
        participant="desktop_chat", expiresAtMs=expires, active=True)
    directory = create_domain_directory(enabled=True, domain_lookup=lambda _: dict(owner=owner, boot=owner_boot,
        store=store, epoch=1, revision="pin-v1"), peer_lookup=peers.get, parent_lookup=lambda p: parent if p is proof else None,
        bound_lookup=lambda p,r: dict(parent=p, request=r, inputBound=20, outputCap=40) if p is proof and r is request else None,
        handover_lookup=lambda _: None, journal_lookup=lambda s,e: journal if s is store and e==1 else None, clock_ms=now)
    config = json.loads((ROOT/"scripts/fixtures/local-agent-session.fixture.json").read_text(encoding="utf-8"))["configuration"]
    host = create_domain_host(enabled=True, key=key, boot_ref=boot, configuration=lambda: config)
    parent_ref = host.register(directory.admit(proof), (request,), binding={k: claim[k] for k in ("bootRef", "runId", "generation")},
        expires_at_ms=claim["expiresAtMs"], remaining_ms=min(29000, claim["remainingMs"]))
    codec = boot_wire.Codec(b"x"*32 if scenario=="bad_mac" else key, boot, "backend")
    reader, writer = await asyncio.open_connection("127.0.0.1", bootstrap["port"], limit=16385)
    clean = False
    try:
        writer.write((codec.encode("ready", dict(parentRef=parent_ref))+"\n").encode())
        await writer.drain()
        while True:
            raw = await asyncio.wait_for(reader.readline(), min(4, max(.001, (expires-now())/1000)))
            if not raw:
                break
            frame = codec.decode(raw.decode().rstrip("\n"))
            assert frame["kind"] == "request" and set(frame["payload"]) == {"operation", "payload"}
            operation, payload = frame["payload"]["operation"], frame["payload"]["payload"]
            try:
                result = host.handle(operation, payload)
            except Exception:
                break  # no raw exception/key/cap exposed as wire data
            is_dispatch = operation=="domain" and payload["op"]=="dispatch"
            if scenario=="drop_admit" and operation=="admit" or scenario=="drop_dispatch" and is_dispatch:
                continue  # accepted intent retained; never resend/recreate
            if scenario=="delay_dispatch" and is_dispatch:
                await asyncio.sleep(.2)
            if scenario=="python_config_change" and is_dispatch:
                config["policyRevision"] = "changed-owned-policy"
            if scenario=="cleanup_fail" and is_dispatch:
                def failure(**_):
                    raise OSError("owned cleanup failure")
                journal.mark_transport_unknown = failure
            host.check_reply()
            writer.write((codec.encode("reply", dict(requestSequence=frame["sequence"], result=result))+"\n").encode())
            await writer.drain()
    except (ConnectionError, ValueError, asyncio.TimeoutError):
        pass
    finally:
        clean = host.close()
        writer.close()
        try:
            await asyncio.wait_for(writer.wait_closed(), .5)
        except (ConnectionError, asyncio.TimeoutError):
            clean = False
        if scenario=="close_lag":
            await asyncio.sleep(.2)
        result = dict(ownedDirectory=str(owned), host=host.snapshot(), journal=journal.snapshot(),
            fakeSenderCalls=0, providerImported="core.config" in sys.modules or "core.llm" in sys.modules,
            originalParentProducer="synthetic_fixture_only", ownedHost=True, closed=clean)
        (owned/"result.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
        print(json.dumps(result), flush=True)
        db.close()
    return 0 if clean else 2


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--owned-host-fixture", required=True, choices=("normal", "bad_mac", "drop_admit", "drop_dispatch",
        "delay_dispatch", "python_config_change", "cleanup_fail", "close_lag"))
    sys.exit(asyncio.run(main(parser.parse_args().owned_host_fixture)))
