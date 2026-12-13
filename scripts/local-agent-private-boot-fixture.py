"""Owned private boot probe, never the real application entry or provider."""
import asyncio
import json
from pathlib import Path
import sys
import tempfile
import threading
import time

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "engine"))
from core import local_agent_boot_wire as channel  # noqa: E402
from core import local_agent_runtime_contract as wire  # noqa: E402
from core.computer_run_budget import ComputerRunBudget  # noqa: E402
from core.local_agent_parent_registry import create_registry  # noqa: E402
from core.local_agent_daily_guard import create_daily_guard  # noqa: E402


async def main():
    if len(sys.argv) != 2 or sys.argv[1] not in {"normal", "preused", "drop", "drop_execute", "bad_usage", "bad_mac", "bad_utf8", "late_cancel", "close_lag",
            "daily_normal", "daily_result_exhausted", "daily_admit_exhausted", "daily_day_changed", "daily_cancel_inflight",
            "meter_normal", "meter_drop_execute", "meter_late_cancel", "meter_reload"}:
        return 2
    scenario = sys.argv[1]
    port, boot_ref, key, claim = channel.boot(sys.stdin.buffer.readline(8193).decode().rstrip("\n"))
    config = json.loads((Path(__file__).parent / "fixtures/local-agent-session.fixture.json").read_text("utf-8"))["configuration"]
    metered = scenario.startswith("meter_")
    daily = scenario.startswith("daily_") or metered
    daily_ports, daily_value = {}, None
    if daily:
        daily_value = {"configuredDailyLimit": 50000 if metered else 100,
            "usageDay": "2026-10-29" if metered else "2026-10-28", "observedDailyUsed": 0 if metered else 10,
            "unknownUsage": False, "sampleMonotonicMs": 0, "policyRevision": config["policyRevision"],
            "networkRevision": config["networkRevision"], "localMaxOutputTokens": 64}
        def source():
            daily_value["sampleMonotonicMs"] = int(time.monotonic() * 1000)
            return daily_value
        guard = create_daily_guard(enabled=True, source=source)
        ticket, remaining = guard.prepare()
        budget = ComputerRunBudget(1, max_output_tokens=64, reported_total_limit=remaining)
        guard.bind(ticket, budget)
        config["dailyLimit"] = remaining
        daily_ports = {"daily_guard": guard, "daily_ticket": ticket}
    else:
        budget = ComputerRunBudget(1, max_output_tokens=64)
    if scenario == "preused":
        n = budget.reserve([{"content": "owned prior usage"}], semantic=True)
        budget.report_usage(n, {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2})
        budget.complete_request(n)
    lock = threading.Lock()
    calls, entered = 0, asyncio.Event()
    ledger, ledger_ports, owned = None, None, None
    if metered:
        # Fixture-only ordinary file + synthetic in-memory progress, NOT a safe
        # production opener or cold recovery source. No path comes from Node.
        from core import local_agent_request_meter as metering
        from core.local_agent_append_ledger import open_append_ledger
        from test_local_agent_append_ledger import FilePorts
        config["model"] = metering.MODEL
        owned = Path(tempfile.mkdtemp(prefix="d4-meter-boot-", dir=Path(__file__).resolve().parent.parent/".runtime-cache"))
        ledger_ports = FilePorts(owned/"ledger.bin")
        ledger_ports.b["binding"]["configuredLimit"] = 50000
        ledger_ports._clock = lambda:int(time.monotonic()*1000)
        ledger_args = ledger_ports.args() | dict(clock_ms=ledger_ports._clock)
        ledger = open_append_ledger(enabled=True, settlement_enabled=True, **ledger_args)
        daily_ports["request_meter"] = metering.create_request_meter(enabled=True, settlement_enabled=True,
            profile=metering.PROFILE, budget=budget, binding={k:claim[k] for k in ("runId", "bootRef", "generation")},
            ledger=ledger, clock_ms=ledger_ports._clock)

    async def model(_):
        nonlocal calls
        calls += 1
        assert lock.locked()
        entered.set()
        if scenario in {"late_cancel", "daily_cancel_inflight", "meter_late_cancel"}:
            try:
                await asyncio.sleep(10)
            except asyncio.CancelledError:
                await asyncio.sleep(.1)
        prompt = len(json.dumps(_, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8"))+4 if metered else 2
        if daily:
            daily_value["observedDailyUsed"] += prompt+1
            if scenario == "daily_result_exhausted":
                daily_value["observedDailyUsed"] = 100
        return {"usage": None if scenario == "bad_usage" else {"prompt_tokens": prompt, "completion_tokens": 1, "total_tokens": prompt+1}}

    registry = create_registry(enabled=True, key=key, boot_ref=boot_ref, configuration=lambda: config,
        model_call=model, shared_lock=lock)
    parent_ref = registry.register(budget, binding={k: claim[k] for k in ("runId", "bootRef", "generation")},
        expires_at_ms=claim["expiresAtMs"], remaining_ms=claim["remainingMs"], **daily_ports)
    codec = channel.Codec(key if scenario != "bad_mac" else b"x" * 32, boot_ref, "backend")
    reader, writer = await asyncio.open_connection('127.0.0.1', port, limit=16385)
    writer.write(b'\xff\n' if scenario == "bad_utf8" else (codec.encode("ready", {"parentRef": parent_ref}) + "\n").encode())
    await writer.drain()
    try:
        while True:
            raw = await asyncio.wait_for(reader.readline(), 8)
            if not raw:
                break
            frame = codec.decode(raw.decode().rstrip("\n"))
            if frame["kind"] != "request" or not wire.exact(frame["payload"], {"operation", "payload"}):
                raise ValueError()
            operation, payload = frame["payload"]["operation"], frame["payload"]["payload"]
            if scenario == "meter_reload" and operation == "rpc" and wire.decode(payload["raw"])["operation"] == "execute":
                config["networkRevision"] = "owned-reloaded"
            if operation == "admit" and scenario == "daily_admit_exhausted":
                daily_value["observedDailyUsed"] = 100
            if operation == "admit" and scenario == "daily_day_changed":
                daily_value["usageDay"] = "2026-10-29"
            try:
                result = await registry.dispatch(operation, payload)
            except wire.PortError:
                result = {"error": "private_operation_denied"}
            if scenario == "drop" and operation == "admit":
                continue  # discard accepted reply, never resend or recreate parent
            if scenario in {"drop_execute", "meter_drop_execute"} and operation == "rpc" and wire.decode(payload["raw"])["operation"] == "execute":
                continue  # sender may already have consumed: never replay execute
            if scenario in {"late_cancel", "daily_cancel_inflight", "meter_late_cancel"} and operation == "rpc" and wire.decode(payload["raw"])["operation"] == "execute":
                await entered.wait()
            writer.write((codec.encode("reply", {"requestSequence": frame["sequence"], "result": result}) + "\n").encode())
            await writer.drain()
    finally:
        await registry.close()
        before_cleanup = {"lockHeld": lock.locked(), "outstanding": budget.snapshot()["modelCallsOutstanding"]}
        # Observe actual settlement within one fixed cleanup window, never kill
        # a task to make its outstanding count appear zero.
        until = time.monotonic() + 2
        while registry.snapshot()["receiver"]["busy"] and time.monotonic() < until:
            await asyncio.sleep(.02)
        writer.close()
        try:
            await writer.wait_closed()
        except ConnectionError:
            pass
        if scenario == "close_lag":
            await asyncio.sleep(.15)  # lock-free is still not actual process close
        meter_summary = {}
        if metered:
            ledger.close()
            meter_summary = dict(ledger=ledger.snapshot(), openWriters=0 if ledger_ports.f.closed else 1,
                meter=daily_ports["request_meter"].snapshot())
            (owned/"evidence.json").write_text(json.dumps(meter_summary), encoding="utf-8")
        print(wire.canonical({"calls": calls, "budget": budget.snapshot(), "lockHeld": lock.locked(), "beforeCleanup": before_cleanup,
            "registry": registry.snapshot(), "providerImported": "core.config" in sys.modules or "core.llm" in sys.modules,
            **meter_summary,
            **({"daily": {"enabled": True, "parentAdmissionRemaining": budget.reported_total_limit,
                          "observedUsed": daily_value["observedDailyUsed"], "globalReservationGuaranteed": False}} if daily else {})}), flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(asyncio.run(main()))
