"""Actual owned Node/Python boot with original registry/D1 OBJECTS, synthetic source."""
import argparse
import asyncio
import json
from pathlib import Path
import secrets
import sqlite3
import sys
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT/"engine"))
from core import local_agent_boot_wire as bootwire  # noqa: E402
from core import local_agent_runtime_contract as wire  # noqa: E402
from core.local_agent_acceptance import _decode  # noqa: E402
from core.computer_run_budget import ComputerRunBudget  # noqa: E402
from core.local_agent_daily_guard import create_daily_guard  # noqa: E402
from core.local_agent_parent_registry import create_registry  # noqa: E402
from core.local_agent_domain_directory import create_domain_directory  # noqa: E402
from core.local_agent_domain_journal import initialize_owned_journal, open_domain_journal  # noqa: E402
from core.local_agent_domain_registry import create_registry_domain_host  # noqa: E402


async def main(case):
    # Trusted synthetic producer creates this ORIGINAL budget/D1 BEFORE reading
    # Node bootstrap JSON. No caller budget/limit/path field is used to create it.
    mono, wall = time.monotonic, time.time
    original_deadline, original_expires = mono()+30, int(wall()*1000)+30000
    config = json.loads((ROOT/"scripts/fixtures/local-agent-session.fixture.json").read_text(encoding="utf-8"))["configuration"]
    value = dict(configuredDailyLimit=100, usageDay="2026-10-28", observedDailyUsed=10, unknownUsage=False,
        sampleMonotonicMs=int(mono()*1000), policyRevision=config["policyRevision"],
        networkRevision=config["networkRevision"], localMaxOutputTokens=64)
    def source():
        return value | dict(sampleMonotonicMs=int(mono()*1000))
    guard = create_daily_guard(enabled=True, source=source)
    ticket, remaining = guard.prepare()
    budget = ComputerRunBudget(1, max_output_tokens=64, reported_total_limit=remaining)
    guard.bind(ticket, budget)
    config["dailyLimit"] = remaining
    if case=="preused":
        n = budget.reserve([dict(content="owned prior metadata")], semantic=True)
        budget.require_receipt(n)
        budget.report_usage(n, dict(prompt_tokens=1, completion_tokens=1, total_tokens=2))
        budget.complete_request(n)
    before = budget.snapshot()
    raw = sys.stdin.buffer.readline(16385)
    if not raw:
        return 0
    boot = json.loads(raw)
    assert set(boot)=={"version", "port", "bootRef", "key", "parentProof"}
    assert boot["version"]=="local-agent-private-boot-v1" and type(boot["port"]) is int and 1 <= boot["port"] <= 65535
    key = bytes.fromhex(boot["key"])
    claim = _decode(boot["parentProof"], key, boot["bootRef"])
    lock, calls = threading.Lock(), []
    async def forbidden_sender(_):
        calls.append(True)
        raise AssertionError("No provider in this binding probe")
    registry = create_registry(enabled=True, key=key, boot_ref=boot["bootRef"], shared_lock=lock,
        configuration=lambda: config, model_call=forbidden_sender)
    parent_ref = registry.register(budget, binding={k: claim[k] for k in ("runId", "bootRef", "generation")},
        expires_at_ms=original_expires, remaining_ms=max(1, int((original_deadline-mono())*1000)),
        daily_guard=guard, daily_ticket=ticket)
    await registry.dispatch("admit", dict(parentRef=parent_ref, proof=boot["parentProof"]))
    owned = Path(tempfile.mkdtemp(prefix="d2-registry-host-owned-", dir=ROOT/".runtime-cache"))
    db = sqlite3.connect(owned/"quota.sqlite", isolation_level=None)
    now = lambda: int(mono()*1000)
    cap, anchor = secrets.token_bytes(32), secrets.token_hex(24)
    policy = dict(usageDay="2026-10-28", configuredLimit=100, initialUsed=0, revision="owned-policy-v1")
    initialize_owned_journal(enabled=True, connection=db, owner_cap=cap, anchor=anchor,
        usage_day=policy["usageDay"], configured_limit=100, initial_used=0)
    journal = open_domain_journal(enabled=True, connection=db, owner_cap=cap, anchor=anchor,
        expected_epoch=1, expected_policy=policy, clock_ms=now)
    domain, owner, caller, ob, cb, store, proof, request = (object() for _ in range(8))
    peers = {owner:dict(subject=owner, boot=ob, process=object(), alive=True, closed=False),
        caller:dict(subject=caller, boot=cb, process=object(), alive=True, closed=False)}
    parent = dict(parent=proof, domain=domain, caller=caller, callerBoot=cb, participant="desktop_chat", expiresAtMs=now()+29000, active=True)
    directory = create_domain_directory(enabled=True, domain_lookup=lambda _:dict(owner=owner, boot=ob, store=store, epoch=1, revision="pin-v1"),
        peer_lookup=peers.get, parent_lookup=lambda p:parent if p is proof else None,
        bound_lookup=lambda p,r:dict(parent=p, request=r, inputBound=20, outputCap=40) if p is proof and r is request else None,
        handover_lookup=lambda _:None, journal_lookup=lambda s,e:journal if s is store and e==1 else None, clock_ms=now)
    host = await create_registry_domain_host(enabled=True, registry=registry, parent_ref=parent_ref,
        admission=directory.admit(proof), requests=(request,))
    codec = bootwire.Codec(key, boot["bootRef"], "backend")
    reader, writer = await asyncio.open_connection("127.0.0.1", boot["port"], limit=16385)
    try:
        writer.write((codec.encode("ready", dict(parentRef=host.parent_ref))+"\n").encode()); await writer.drain()
        while True:
            raw = await asyncio.wait_for(reader.readline(), 4)
            if not raw:
                break
            f = codec.decode(raw.decode().rstrip("\n"))
            assert f["kind"]=="request" and set(f["payload"])=={"operation", "payload"}
            op, p = f["payload"]["operation"], f["payload"]["payload"]
            if case=="day_change" and op=="domain" and p["op"]=="dispatch":
                value["usageDay"]="2026-10-29"
            try:
                result = await host.handle(op, p)
            except wire.PortError:
                break
            if case=="drop_dispatch" and op=="domain" and p["op"]=="dispatch":
                continue
            await host.check_reply()
            writer.write((codec.encode("reply", dict(requestSequence=f["sequence"], result=result))+"\n").encode()); await writer.drain()
    except (ConnectionError, ValueError, asyncio.TimeoutError):
        pass
    finally:
        clean = await host.close()
        writer.close()
        try:
            await asyncio.wait_for(writer.wait_closed(), .5)
        except (ConnectionError, asyncio.TimeoutError):
            clean = False
        summary = dict(ownedDirectory=str(owned), host=host.snapshot(), journal=journal.snapshot(), closed=clean,
            originalBudget=budget.snapshot(), before=before, lockHeld=lock.locked(), fakeSenderCalls=len(calls),
            budgetCreatedBeforeBootstrap=True, providerImported="core.config" in sys.modules or "core.llm" in sys.modules,
            productionParentProducerImplemented=False)
        (owned/"result.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
        db.close()
        print(json.dumps(summary), flush=True)
        await registry.close()
    return 0 if clean else 2


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--owned-bound-case", required=True, choices=("normal", "preused", "drop_dispatch", "day_change"))
    sys.exit(asyncio.run(main(parser.parse_args().owned_bound_case)))
