"""Explicit per-case ORIGINAL registry/D1 binding test; no production producer."""
import argparse
import asyncio
import importlib.util
import json
from pathlib import Path
import secrets
import sys
import threading

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT/"engine"))
from core import local_agent_runtime_contract as wire  # noqa: E402
from core.computer_run_budget import ComputerRunBudget  # noqa: E402
from core.local_agent_daily_guard import create_daily_guard  # noqa: E402
from core.local_agent_domain_host import create_domain_host  # noqa: E402
from core.local_agent_domain_registry import create_registry_domain_host  # noqa: E402
import test_local_agent_domain_broker as owned  # noqa: E402
from test_local_agent_private_boot import RegistryHarness  # noqa: E402

spec = importlib.util.spec_from_file_location("owned_daily_fixture", ROOT/"scripts/local-agent-daily-parent-fixture.py")
daily = importlib.util.module_from_spec(spec)
spec.loader.exec_module(daily)

CASES = ("normal", "preused", "not_admitted", "missing_d1", "forged_registry", "bad_ref", "wrong_proof",
    "duplicate", "downgrade", "day", "unknown", "exhausted", "budget_mutation", "receiver_cancel", "expired",
    "source_delay", "config_change", "lock_loss", "epoch_change", "late_reply", "cleanup_write_fail", "release_fail",
    "next_parent", "inflight", "service_binding", "acceptance_binding", "daily_service_budget")


async def run(case):
    f = owned.BrokerTests()
    await f.asyncSetUp()
    _, client, request = f.enroll()
    h = RegistryHarness() if case=="missing_d1" else daily.Harness()
    lease, failures, extra = None, [], {}
    old_budget = h.budget
    held_native = threading.Lock()
    release_calls = []
    release = asyncio.Event()
    try:
        if case=="release_fail":
            class Lock:
                def acquire(self, blocking=False):
                    return held_native.acquire(blocking=blocking)
                def release(self):
                    release_calls.append(True)
                    raise OSError("OWNED_RELEASE_FAILURE")
                def locked(self):
                    return held_native.locked()
            h.lock = Lock()
            h.receiver._receiver._lock = h.lock
        registry = h.registry if case=="missing_d1" else h.receiver
        if case!="missing_d1":
            if case=="preused":
                n = h.budget.reserve([dict(content="owned prior metadata")], semantic=True)
                h.budget.require_receipt(n)
                h.budget.report_usage(n, dict(prompt_tokens=1, completion_tokens=1, total_tokens=2))
                h.budget.complete_request(n)
            h.register()
        if case!="not_admitted":
            await h.admit()
        before = h.budget.snapshot()
        try:
            lease = await create_registry_domain_host(enabled=True,
                registry={} if case=="forged_registry" else registry,
                parent_ref=secrets.token_hex(24) if case=="bad_ref" else h.ref, admission=client, requests=(request,))
        except wire.PortError as error:
            failures.append(str(error))
        if lease is not None:
            if case=="wrong_proof":
                try:
                    await lease.handle("admit", dict(parentRef=lease.parent_ref,
                        proof=h.signed(h.claim | {"nonce": secrets.token_hex(24)})))
                except wire.PortError as error:
                    failures.append(str(error))
            a = None if case=="wrong_proof" else await lease.handle("admit", dict(parentRef=lease.parent_ref, proof=h.signed()))
            ref = a["requests"][0] if a else None
            if case=="duplicate":
                try:
                    await create_registry_domain_host(enabled=True, registry=registry, parent_ref=h.ref, admission=client, requests=(request,))
                except wire.PortError as error:
                    failures.append(str(error))
            if case=="downgrade":
                other = create_domain_host(enabled=True, key=h.key, boot_ref=h.boot, configuration=lambda: h.config,
                    clock_ms=lambda: int(h.mono*1000), wall_ms=lambda: int(h.wall*1000))
                try:
                    other.register(client, (request,), binding=h.binding, expires_at_ms=1030000, remaining_ms=30000)
                except wire.PortError as error:
                    failures.append(str(error))
                other.close()
            if case=="day":
                h.value["usageDay"] = "2026-10-29"
            elif case=="unknown":
                h.value["unknownUsage"] = True
            elif case=="exhausted":
                h.value["observedDailyUsed"] = 100
            elif case=="budget_mutation":
                h.budget.max_output_tokens = 128
            elif case=="receiver_cancel":
                await registry.dispatch("revoke", dict(parentRef=h.ref))
            elif case=="expired":
                h.mono = 31.
            elif case=="config_change":
                h.config["networkRevision"] = "changed-owned"
            elif case=="lock_loss":
                h.lock.release()  # ONLY this fixture's lock; fail closed, not success cleanup
            elif case=="service_binding":
                lease._service.binding["runId"] = secrets.token_hex(24)
            elif case=="acceptance_binding":
                lease._accepted["binding"]["runId"] = secrets.token_hex(24)
            elif case=="daily_service_budget":
                lease._service._daily._budget = object()
            elif case=="source_delay":
                h.mono = 30.9
                h.value["sampleMonotonicMs"] = 30900
                def delayed():
                    h.mono += .2
                    return h.value
                h.guard._source = delayed
            if case!="wrong_proof":
                try:
                    r = await lease.handle("domain", dict(parentRef=lease.parent_ref, op="reserve", ref=ref))
                    extra["reserved"] = r["code"]
                    await lease.handle("domain", dict(parentRef=lease.parent_ref, op="dispatch", ref=r["ticketRef"]))
                    extra["dispatched"] = True
                except wire.PortError as error:
                    failures.append(str(error))
            if case=="epoch_change":
                f.db.execute("UPDATE quota_meta SET epoch=2")
            if case=="late_reply":
                h.value["observedDailyUsed"] = 100
                try:
                    await lease.check_reply()
                except wire.PortError as error:
                    failures.append(str(error))
            if case=="cleanup_write_fail":
                def failed(**_):
                    raise OSError("OWNED_WRITE_FAILURE")
                f.j.mark_transport_unknown = failed
            if case=="inflight":
                entered = asyncio.Event()
                async def hook():
                    entered.set()
                    try:
                        await release.wait()
                    except asyncio.CancelledError:
                        await release.wait()
                h.hook = hook
                await h.rpc("execute")
                await asyncio.wait_for(entered.wait(), 1)
                extra["firstClose"] = await lease.close()
                extra["lockDuringPending"] = h.lock.locked()
                extra["outstandingDuringPending"] = h.budget.snapshot()["modelCallsOutstanding"]
                release.set()
                await h.settled()
            extra["closed"] = await lease.close()
            extra["secondClose"] = await lease.close()
            if case=="next_parent":
                old_ref = h.ref
                h.budget = ComputerRunBudget(1, max_output_tokens=64, reported_total_limit=90)
                h.guard = create_daily_guard(enabled=True, source=lambda: h.value, clock=lambda: h.mono*1000)
                h.ticket, _ = h.guard.prepare()
                h.guard.bind(h.ticket, h.budget)
                h.binding.update(runId=secrets.token_hex(24), generation=2)
                h.claim.update(**h.binding, nonce=secrets.token_hex(24))
                h.register(); await h.admit()
                await lease.close()
                extra.update(newParentLockHeld=h.lock.locked(), oldRefDifferent=old_ref!=h.ref,
                    newParentRequests=h.budget.requests, oldParentRequests=old_budget.requests)
            extra["lease"] = lease.snapshot()
        # Capture before fixture-wide cleanup so pending cannot masquerade as closed.
        state = dict(case=case, failures=failures, before=before, budget=old_budget.snapshot(),
            budgetIdentityPreserved=(lease is None or lease._budget is old_budget), calls=h.calls,
            lockHeld=h.lock.locked(), ownedDirectory=str(f.owned), releaseCalls=len(release_calls), **extra)
        if case=="epoch_change":
            state["ledgerStates"] = [r[0] for r in f.db.execute("SELECT state FROM quota_attempts")]
        else:
            state["journal"] = f.j.snapshot()
        state["providerImported"] = "core.config" in sys.modules or "core.llm" in sys.modules
        (f.owned/"registry-binding-result.json").write_text(json.dumps(state, indent=2), encoding="utf-8")
        return state
    finally:
        release.set()
        if lease:
            await lease.close()
        if case=="missing_d1":
            await h.registry.close()
        else:
            await h.close()
        await f.asyncTearDown()


if __name__=="__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--owned-parent-case", required=True, choices=CASES)
    print(json.dumps(asyncio.run(run(parser.parse_args().owned_parent_case))), flush=True)
