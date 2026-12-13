"""Owned per-case process; keeps real bounded boot tombstones isolated."""
import asyncio
import copy
import hashlib
import hmac
import json
from pathlib import Path
import secrets
import sys
import threading

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "engine"))
from core import local_agent_runtime_contract as wire  # noqa: E402
from core.computer_run_budget import ComputerRunBudget  # noqa: E402
from core.local_agent_acceptance import VERSION, create_acceptance  # noqa: E402
from core.local_agent_daily_guard import create_daily_guard, claim_parent, check_parent  # noqa: E402
from core.local_agent_parent_registry import create_registry  # noqa: E402


class Harness:
    def __init__(self, *, direct=False, used=10):
        self.config = copy.deepcopy(json.loads((Path(__file__).parent / "fixtures/local-agent-session.fixture.json").read_text("utf-8"))["configuration"])
        self.mono, self.wall, self.calls, self.sequence = 1., 1000., 0, 0
        self.value = {"configuredDailyLimit": 100, "usageDay": "2026-10-28", "observedDailyUsed": used,
            "unknownUsage": False, "sampleMonotonicMs": 1000, "policyRevision": self.config["policyRevision"],
            "networkRevision": self.config["networkRevision"], "localMaxOutputTokens": 64}
        self.guard = create_daily_guard(enabled=True, source=lambda: self.value, clock=lambda: self.mono * 1000)
        self.ticket, remaining = self.guard.prepare()
        self.budget = ComputerRunBudget(1, max_output_tokens=64, reported_total_limit=remaining)
        self.guard.bind(self.ticket, self.budget)
        self.config["dailyLimit"] = remaining
        self.key, self.boot, self.lock = b"k" * 32, secrets.token_hex(24), threading.Lock()
        self.binding = {"runId": secrets.token_hex(24), "bootRef": self.boot, "generation": 1}
        self.claim = {"admissionVersion": VERSION, **self.binding, "nonce": secrets.token_hex(24),
            "recipientRevision": wire.configuration(self.config)["revision"], "policyRevision": self.config["policyRevision"],
            "networkRevision": self.config["networkRevision"], "expiresAtMs": 1030000, "remainingMs": 30000, "localSteps": 1, "modelSlots": 2}
        ports = dict(key=self.key, boot_ref=self.boot, shared_lock=self.lock, configuration=lambda: self.config,
            model_call=self.model, clock=lambda: self.mono, wall=lambda: self.wall)
        self.direct = direct
        self.receiver = create_acceptance(enabled=True, **ports) if direct else create_registry(enabled=True, **ports)
        self.cap = self.ref = None
        self.hook = None
        self.unwritten_late_usage = 0

    async def model(self, _):
        day = self.value["usageDay"]
        self.calls += 1
        assert self.lock.locked()
        if self.hook:
            await self.hook()
        if self.value["usageDay"] == day:
            self.value["observedDailyUsed"] += 3
        else:
            self.unwritten_late_usage += 3
        return {"usage": {"prompt_tokens": 2, "completion_tokens": 1, "total_tokens": 3}}

    def signed(self, claim=None):
        payload = claim or self.claim
        mac = hmac.new(self.key, (VERSION + "\n" + wire.canonical(payload)).encode(), hashlib.sha256).hexdigest()
        return wire.canonical({"payload": payload, "mac": mac})

    def register(self, **overrides):
        ports = dict(binding=self.binding, expires_at_ms=1030000, remaining_ms=30000,
            daily_guard=self.guard, daily_ticket=self.ticket)
        ports.update(overrides)
        self.ref = self.receiver.register(self.budget, **ports)
        return self.ref

    async def admit(self, **overrides):
        if self.direct:
            ports = dict(budget=self.budget, daily_parent=self.parent)
            ports.update(overrides)
            self.cap = await self.receiver.admit(self.signed(), **ports)
            return {"code": "admitted"}
        return await self.receiver.dispatch("admit", {"parentRef": self.ref, "proof": self.signed(), **overrides})

    async def rpc(self, operation, number=1):
        self.sequence += 1
        recipient = wire.configuration(self.config)
        phase = "initial" if number == 1 else "result"
        payload = {"callId": str(number) * 48, "phase": phase, "messageVersion": wire.MESSAGE, "recipient": recipient,
            "body": wire.message(recipient, 64, phase), "expiresAtMs": 1030000, "remainingMs": 30000} if operation == "execute" else {
                "callId": str(number) * 48} if operation == "state" else {}
        raw = wire.canonical({"portVersion": wire.VERSION, **self.binding, "sequence": self.sequence, "operation": operation, "payload": payload})
        result = await self.receiver.handle(self.cap, raw) if self.direct else (await self.receiver.dispatch("rpc", {"parentRef": self.ref, "raw": raw}))["raw"]
        return json.loads(result)

    async def settled(self, number=1):
        for _ in range(100):
            result = await self.rpc("state", number)
            if result["payload"]["stage"] == "settled":
                return result["payload"]
            await asyncio.sleep(.002)
        raise AssertionError("owned settlement timeout")

    async def close(self):
        if self.direct:
            return await self.receiver.revoke()
        return await self.receiver.close()

    def summary(self):
        return {"calls": self.calls, "budget": self.budget.snapshot(), "lockHeld": self.lock.locked(),
            "receiver": self.receiver.snapshot(), "providerImported": "core.config" in sys.modules or "core.llm" in sys.modules}


async def run(scenario):
    direct = scenario.startswith("acceptance_") or scenario == "precheck_readonly"
    h = Harness(direct=direct)
    stages, failures = [], []
    extra = {}

    async def denied(action):
        try:
            value = action()
            if asyncio.iscoroutine(value):
                await value
        except wire.PortError as error:
            failures.append(str(error))
        else:
            raise AssertionError("owned negative case did not reject")

    def fallback():
        return h.receiver.register(h.budget, binding=h.binding, expires_at_ms=1030000, remaining_ms=30000)

    if scenario.startswith("registration_"):
        if scenario == "registration_bad_ticket":
            await denied(lambda: h.register(daily_ticket=object()))
        elif scenario == "registration_wrong_guard":
            await denied(lambda: h.register(daily_guard={}))
        elif scenario == "registration_missing_guard":
            await denied(lambda: h.register(daily_guard=None))
        elif scenario == "registration_source_failed":
            h.value["unknownUsage"] = True
            await denied(h.register)
        elif scenario == "registration_deadline_spent":
            original = h.guard._source
            def spent():
                h.mono += 30
                return original()
            h.guard._source = spent
            await denied(h.register)
        else:
            raise ValueError("owned_case_invalid")
        await denied(fallback)
        extra["registeredAfterFailure"] = h.receiver.snapshot()["registered"]
        await h.close()
    elif scenario == "closed_registry":
        await h.close()
        await denied(h.register)
    elif scenario == "wire_injection":
        h.register()
        for key in ("daily_parent", "daily_guard", "daily_ticket", "budget"):
            await denied(lambda key=key: h.admit(**{key: {"approved": True}}))
        await denied(lambda: h.receiver.dispatch("register", {"parentRef": h.ref, "budget": {}}))
        extra["snapshotContentFree"] = not any(key in wire.canonical(h.receiver.snapshot()) for key in ("daily_parent", "daily_guard", "daily_ticket"))
        await h.close()
    elif direct:
        h.parent = claim_parent(h.guard, h.ticket, h.budget, h.binding)
        if scenario == "acceptance_copy":
            await denied(lambda: h.admit(daily_parent=copy.copy(h.parent)))
        elif scenario == "acceptance_missing":
            await denied(lambda: h.admit(daily_parent=None))
        elif scenario == "acceptance_wrong_binding":
            h.claim["runId"] = secrets.token_hex(24)
            await denied(h.admit)
        elif scenario == "acceptance_wrong_budget":
            other = ComputerRunBudget(1, max_output_tokens=64, reported_total_limit=90)
            await denied(lambda: h.admit(budget=other))
        elif scenario in {"acceptance_normal", "precheck_readonly"}:
            if scenario == "precheck_readonly":
                check_parent(h.budget, h.binding, h.parent)
                check_parent(h.budget, h.binding, h.parent)
                extra["beforeAdmissionRequests"] = h.budget.requests
            await h.admit()
            await denied(lambda: check_parent(h.budget, h.binding, h.parent))
            for number in (1, 2):
                await h.rpc("execute", number)
                stages.append(await h.settled(number))
            await h.rpc("close")
        else:
            raise ValueError("owned_case_invalid")
        if not stages:
            # The failed original admission is tombstoned even if D1 is omitted.
            await denied(lambda: h.receiver.admit(h.signed(), budget=h.budget))
        await h.close()
    else:
        if scenario == "preused_registry":
            number = h.budget.reserve([{"content": "owned prior usage"}], semantic=True)
            h.budget.report_usage(number, {"prompt_tokens": 2, "completion_tokens": 1, "total_tokens": 3})
            h.budget.complete_request(number)
        h.register()
        if scenario.startswith("post_registration_"):
            suffix = scenario.removeprefix("post_registration_")
            if suffix == "expired":
                h.mono += 30
                h.value["sampleMonotonicMs"] = 31000
            elif suffix == "day":
                h.value["usageDay"] = "2026-10-29"
            elif suffix == "unknown":
                h.value["unknownUsage"] = True
            elif suffix == "exhausted":
                h.value["observedDailyUsed"] = 100
            elif suffix == "budget":
                h.budget.reported_total_limit = 1000
            else:
                raise ValueError("owned_case_invalid")
            await denied(h.admit)
            await denied(h.admit)
            await denied(fallback)
            await h.close()
        elif scenario == "before_admit_revoked":
            await h.receiver.dispatch("revoke", {"parentRef": h.ref})
            await denied(h.admit)
            # A private D1 proof cannot outlive registry cancellation either.
            await denied(lambda: check_parent(h.budget, h.binding, h.guard._parent))
            await h.close()
        elif scenario in {"construction_failure", "release_failure"}:
            original_lock = h.lock
            class Lock:
                def acquire(self, blocking=False):
                    result = original_lock.acquire(blocking=blocking)
                    h.value["unknownUsage"] = True
                    return result
                def release(self):
                    if scenario == "release_failure":
                        raise OSError("owned release failure")
                    original_lock.release()
            h.receiver._receiver._lock = Lock()
            await denied(h.admit)
            await denied(h.admit)
            await h.close()
        elif scenario == "admission_source_delay":
            original = h.guard._source
            moved = False
            def delay():
                nonlocal moved
                if not moved:
                    moved = True
                    h.mono += 10
                # This case tests source latency consuming the parent window,
                # not acceptance of a ten-second-stale sample. Timestamp the
                # collected result at return; stale samples have own negatives.
                h.value["sampleMonotonicMs"] = int(h.mono * 1000)
                return original()
            h.guard._source = delay
            await h.admit()
            h.mono = 31.
            h.value["sampleMonotonicMs"] = 31000
            extra["expiredReply"] = await h.rpc("execute")
            if extra["expiredReply"]["code"] == "accepted":
                stages.append(await h.settled())
            await h.rpc("close")
            await h.close()
        else:
            if scenario == "next_parent":
                old_ref = h.ref
                await h.receiver.dispatch("revoke", {"parentRef": old_ref})
                h.guard = create_daily_guard(enabled=True, source=lambda: h.value, clock=lambda: h.mono * 1000)
                h.ticket, remaining = h.guard.prepare()
                h.budget = ComputerRunBudget(1, max_output_tokens=64, reported_total_limit=remaining)
                h.guard.bind(h.ticket, h.budget)
                h.binding = {**h.binding, "runId": secrets.token_hex(24), "generation": 2}
                h.claim.update(h.binding, nonce=secrets.token_hex(24))
                h.register()
            assert (await h.admit())["code"] == "admitted"
            if scenario == "next_parent":
                await h.receiver.dispatch("revoke", {"parentRef": old_ref})
                extra["newParentLockStillHeld"] = h.lock.locked()
            if scenario == "cancel_inflight":
                entered, release = asyncio.Event(), asyncio.Event()
                async def resist():
                    entered.set()
                    try:
                        await release.wait()
                    except asyncio.CancelledError:
                        await release.wait()
                h.hook = resist
                await h.rpc("execute")
                await entered.wait()
                h.value["usageDay"] = "2026-10-29"
                extra["cancelReply"] = await h.receiver.dispatch("revoke", {"parentRef": h.ref})
                extra["outstandingBeforeSettlement"] = h.budget.snapshot()["modelCallsOutstanding"]
                extra["lockBeforeSettlement"] = h.lock.locked()
                release.set()
                stages.append(await h.settled())
                await h.close()
                extra["unwrittenLateUsage"] = h.unwritten_late_usage
            else:
                if scenario not in {"registry_normal", "preused_registry", "result_exhausted", "next_parent"}:
                    raise ValueError("owned_case_invalid")
                for number in (1, 2):
                    if scenario == "result_exhausted" and number == 2:
                        h.value["observedDailyUsed"] = 100
                        extra["resultReply"] = await h.rpc("execute", number)
                        break
                    assert (await h.rpc("execute", number))["code"] == "accepted"
                    stages.append(await h.settled(number))
                await h.rpc("close")
                await h.close()
    return {"scenario": scenario, "stages": stages, "failures": failures, **extra, **h.summary()}


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] != "--owned-daily-parent-case":
        sys.exit(2)
    print(wire.canonical(asyncio.run(run(sys.argv[2]))), flush=True)
