"""Explicit loopback-only service fixture; no desktop_app/config/model imports."""
import asyncio
import copy
import json
from pathlib import Path
import sys
import threading
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "engine"))
from core.local_agent_offline_service import LocalAgentServiceForTest  # noqa: E402
from core.computer_run_budget import ComputerRunBudget  # noqa: E402
from core.local_agent_protocol import canonical  # noqa: E402

SCENARIOS = {"normal", "preused", "drop_prepare", "drop_take", "drop_tool", "drop_settled", "ack_loss", "late_cancel", "bad_usage", "epoch_restore", "main_config_changed"}


async def main():
    if len(sys.argv) != 3 or sys.argv[1] != "--owned-session-fixture" or sys.argv[2] not in SCENARIOS:
        return 2
    scenario = sys.argv[2]
    raw = sys.stdin.buffer.readline(2049)
    if len(raw) > 2048:
        return 2
    options = json.loads(raw)
    if set(options) != {"binding", "nonce"} or type(options["nonce"]) is not str or len(options["nonce"]) != 48:
        return 2
    fixture = json.loads((Path(__file__).parent / "fixtures/local-agent-session.fixture.json").read_text(encoding="utf-8"))
    config = copy.deepcopy(fixture["configuration"])
    budget = ComputerRunBudget(1, max_output_tokens=config["maxOutputTokens"])
    if scenario == "preused":
        n = budget.reserve([{"content": "owned prior reservation"}], semantic=True)
        budget.report_usage(n, {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2})
        budget.complete_request(n)
    lock = threading.Lock()
    blocked = 0
    bodies = []
    async def fake(body):
        nonlocal blocked
        bodies.append(copy.deepcopy(body))
        if lock.acquire(blocking=False):
            lock.release()
            raise ValueError("shared_lock_not_held")
        blocked += 1
        if scenario == "late_cancel":
            try:
                await asyncio.sleep(10)
            except asyncio.CancelledError:
                await asyncio.sleep(.15)
        if scenario == "epoch_restore":
            original = config["model"]
            config["model"] = "changed"
            config["epoch"] += 1
            config["model"] = original
        tool = [{"id": "owned-call", "type": "function", "function": {"name": "local_read", "arguments": "{}"}}] if len(bodies) == 1 else []
        return {"choices": [{"finish_reason": "tool_calls" if tool else "stop", "message": {"role": "assistant", "content": None, "tool_calls": tool}}],
                "usage": {} if scenario == "bad_usage" else {"prompt_tokens": 2, "completion_tokens": 1, "total_tokens": 3}}
    service = LocalAgentServiceForTest(binding=options["binding"], budget=budget, configuration=lambda: config,
        model_call=fake, shared_lock=lock, expires_at_ms=int(time.time() * 1000) + 10000, remaining_ms=10000)
    writers = set()
    stopped = asyncio.Event()
    requests = 0
    async def client(reader, writer):
        nonlocal requests
        writers.add(writer)
        try:
            first = await asyncio.wait_for(reader.readline(), .5)
            if first != b"POST /owned-session HTTP/1.1\r\n":
                raise ValueError("request_denied")
            headers, total = {}, 0
            while True:
                line = await asyncio.wait_for(reader.readline(), .5)
                total += len(line)
                if total > 4096:
                    raise ValueError("header_limit")
                if line == b"\r\n":
                    break
                key, value = line.decode("ascii").split(":", 1)
                key = key.lower()
                if key in headers:
                    raise ValueError("duplicate_header")
                headers[key] = value.strip()
            if headers.get("x-owned-session") != options["nonce"] or "transfer-encoding" in headers:
                raise ValueError("identity_denied")
            size = int(headers.get("content-length", "0"))
            if not 0 < size <= 16384:
                raise ValueError("body_limit")
            body = await asyncio.wait_for(reader.readexactly(size), .5)
            requests += 1
            result = await service.handle(body)
            writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: " + str(len(result)).encode() + b"\r\n\r\n" + result)
            await writer.drain()
            parsed = json.loads(result)
            if parsed["operation"] == "close" and parsed["code"] == "closed":
                stopped.set()
        except Exception:
            writer.write(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            try:
                await writer.drain()
            except Exception:
                pass
        finally:
            writer.close()
            try:
                await writer.wait_closed()
            except Exception:
                pass
            writers.discard(writer)
    server = await asyncio.start_server(client, "127.0.0.1", 0, limit=8192)
    print(canonical({"port": server.sockets[0].getsockname()[1]}), flush=True)
    try:
        await asyncio.wait_for(stopped.wait(), 12)
    finally:
        service.cancel() if service.task and not service.task.done() else None
        if service.task and not service.task.done():
            await asyncio.wait({service.task}, timeout=.8)
        server.close()
        await server.wait_closed()
        for writer in tuple(writers):
            writer.close()
        await asyncio.sleep(.02)
        print(canonical({"state": service.snapshot(), "budget": budget.snapshot(), "blockedOtherCallers": blocked,
                         "modelBodies": bodies, "requests": requests, "openWriters": len(writers), "serverClosed": not server.is_serving(),
                         "providerImported": "core.llm" in sys.modules or "core.config" in sys.modules}), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
