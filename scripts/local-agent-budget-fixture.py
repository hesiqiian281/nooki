"""Owned HTTP fixture only. Never imported by the application or candidate service."""
import asyncio
import copy
import json
import pathlib
import sys
import threading

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / "engine"))
from core.computer_run_budget import ComputerRunBudget  # noqa: E402
from core.local_agent_budget_service import create_service  # noqa: E402
from core import local_agent_runtime_contract as wire  # noqa: E402

SCENARIOS = {"normal", "preused", "ack_loss", "state_loss", "late_cancel", "bad_usage", "exhausted", "epoch_restore", "busy", "slow"}


async def main():
    if len(sys.argv) != 3 or sys.argv[1] != "--owned-budget-fixture" or sys.argv[2] not in SCENARIOS:
        return 2
    scenario = sys.argv[2]
    raw = sys.stdin.buffer.readline(4097)
    if len(raw) > 4096:
        return 2
    options = json.loads(raw)
    required = {"binding", "nonce", "expiresAtMs", "remainingMs"}
    if (set(options) not in (required, required | {"admission"}) or type(options["nonce"]) is not str
            or not wire.ID.fullmatch(options["nonce"])):
        return 2
    cfg = copy.deepcopy(json.loads((pathlib.Path(__file__).parent / "fixtures/local-agent-session.fixture.json").read_text(encoding="utf-8"))["configuration"])
    budget = ComputerRunBudget(1, single_frame=scenario == "exhausted", max_output_tokens=64)
    if scenario == "preused":
        n = budget.reserve([{"content": "owned prior reservation"}], semantic=True)
        budget.report_usage(n, {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2})
        budget.complete_request(n)
    lock = threading.Lock()
    if scenario == "busy":
        lock.acquire()
    bodies = []

    async def fake(body):
        bodies.append(copy.deepcopy(body))
        print(wire.canonical({"modelEntered": len(bodies)}), flush=True)
        if not lock.locked():
            raise ValueError("owned_lock_not_held")
        if scenario == "slow" and len(bodies) == 1:
            await asyncio.sleep(3.2)
        if scenario in {"late_cancel", "state_loss"}:
            try:
                await asyncio.sleep(10)
            except asyncio.CancelledError:
                await asyncio.sleep(.15)
        if scenario == "epoch_restore":
            old = cfg["model"]
            cfg["model"] = "changed"
            cfg["epoch"] += 1
            cfg["model"] = old
        return {"usage": {} if scenario == "bad_usage" else {"prompt_tokens": 2, "completion_tokens": 1, "total_tokens": 3}}

    receiver = None
    if "admission" in options:
        from core.local_agent_acceptance import create_acceptance
        boot = options.pop("admission")
        if not wire.exact(boot, {"key", "proof"}):
            return 2
        receiver = create_acceptance(enabled=True, key=bytes.fromhex(boot["key"]), boot_ref=options["binding"]["bootRef"],
            shared_lock=lock, configuration=lambda: cfg, model_call=fake)
        cap = await receiver.admit(boot["proof"], budget=budget)
        del boot

        class PrivateSession:
            async def handle(self, raw):
                return await receiver.handle(cap, raw)

            def snapshot(self):
                return receiver.session_snapshot(cap)

        service = PrivateSession()
    else:
        service = create_service(enabled=True, budget=budget, binding=options["binding"], configuration=lambda: cfg,
            model_call=fake, shared_lock=lock, expires_at_ms=options["expiresAtMs"], remaining_ms=options["remainingMs"])
    writers, stopped = set(), asyncio.Event()
    dropped = False
    requests = 0

    async def client(reader, writer):
        nonlocal dropped, requests
        writers.add(writer)
        try:
            if await asyncio.wait_for(reader.readline(), .5) != b"POST /owned-budget HTTP/1.1\r\n":
                raise ValueError("path_denied")
            headers, total = {}, 0
            while True:
                line = await asyncio.wait_for(reader.readline(), .5)
                total += len(line)
                if total > 4096:
                    raise ValueError("headers_limit")
                if line == b"\r\n":
                    break
                key, value = line.decode("ascii").split(":", 1)
                if key.lower() in headers:
                    raise ValueError("duplicate_header")
                headers[key.lower()] = value.strip()
            size = int(headers.get("content-length", "0"))
            if headers.get("x-owned-budget") != options["nonce"] or "transfer-encoding" in headers or not 0 < size <= 16384:
                raise ValueError("request_denied")
            raw = (await asyncio.wait_for(reader.readexactly(size), .5)).decode("utf-8")
            frame = wire.decode(raw)
            requests += 1
            reply = await service.handle(raw)
            fault = (scenario == "ack_loss" and frame["operation"] == "execute"
                     or scenario == "state_loss" and frame["operation"] == "state")
            if fault and not dropped:
                dropped = True
                await asyncio.sleep(.02)
                print(wire.canonical({"checkpoint": service.snapshot()}), flush=True)
                writer.transport.abort()  # real TCP response loss after acceptance
                return
            data = reply.encode()
            writer.write(b"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: " + str(len(data)).encode() + b"\r\n\r\n" + data)
            await writer.drain()
            if frame["operation"] == "close" and json.loads(reply)["code"] == "closed":
                stopped.set()
        except Exception:
            writer.write(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
        finally:
            writer.close()
            try:
                await writer.wait_closed()
            except Exception:
                pass
            writers.discard(writer)

    server = await asyncio.start_server(client, "127.0.0.1", 0, limit=8192)
    print(wire.canonical({"port": server.sockets[0].getsockname()[1]}), flush=True)
    try:
        await asyncio.wait_for(stopped.wait(), 12)
    finally:
        server.close()
        await server.wait_closed()
        for writer in tuple(writers):
            writer.close()
        await asyncio.sleep(.02)
        if scenario == "busy":
            lock.release()  # only the fixture's foreign owner releases this lock
        if receiver:
            await receiver.revoke()
        print(wire.canonical({"summary": service.snapshot(), "modelBodies": bodies, "requests": requests,
            "admission": receiver.snapshot() if receiver else None,
            "serverClosed": not server.is_serving(), "openWriters": len(writers), "lockHeld": lock.locked(),
            "providerImported": "core.config" in sys.modules or "core.llm" in sys.modules, "dropped": dropped}), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
