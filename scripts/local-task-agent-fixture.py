"""Explicit owned loopback child; never imports the application or a provider."""
import asyncio
import http.client
import json
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "engine"))
from core.computer_run_budget import ComputerRunBudget  # noqa: E402
from core.local_agent_adapter import LocalAgentAdapterForTest  # noqa: E402
from core.local_agent_protocol import canonical  # noqa: E402

SCENARIOS = {"normal", "preused", "drop_tool", "drop_settlement", "stale_reply", "stale_generation", "late_cancel", "crash", "restart"}


async def main():
    if len(sys.argv) != 3 or sys.argv[1] != "--owned-fixture" or sys.argv[2] not in SCENARIOS:
        return 2
    scenario = sys.argv[2]
    raw = sys.stdin.buffer.readline(2049)
    if len(raw) > 2048:
        return 2
    config = json.loads(raw)
    if (set(config) != {"port", "nonce", "binding"} or type(config["port"]) is not int
            or not 1 <= config["port"] <= 65535 or type(config["nonce"]) is not str
            or len(config["nonce"]) != 48):
        return 2
    calls = 0
    budget = ComputerRunBudget(1, max_output_tokens=100)
    if scenario == "preused":
        number = budget.reserve([{"content": "synthetic prior request"}], semantic=True)
        budget.report_usage(number, {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2})
        budget.complete_request(number)

    def exchange_sync(frame):
        connection = http.client.HTTPConnection("127.0.0.1", config["port"], timeout=.4)
        try:
            connection.request("POST", "/fixture-exchange", body=frame, headers={
                "Content-Type": "application/json", "X-Owned-Fixture": config["nonce"]})
            response = connection.getresponse()
            body = response.read(2049)
            if response.status != 200 or len(body) > 2048:
                raise ValueError("transport_uncertain")
            if scenario == "crash" and json.loads(frame)["kind"] == "tool_proposal":
                os._exit(7)  # explicit owned-child fault, after actual host result
            return body
        finally:
            connection.close()

    async def exchange(frame):
        return await asyncio.to_thread(exchange_sync, frame)

    started = asyncio.Event()
    async def fake_model(messages):
        nonlocal calls
        calls += 1
        # Validate absence of transport identity, paths and file contents.
        if len(messages) != 1 or set(messages[0]) != {"role", "content"}:
            raise ValueError("unexpected_model_input")
        started.set()
        if scenario == "late_cancel":
            try:
                await asyncio.sleep(10)
            except asyncio.CancelledError:
                await asyncio.sleep(.15)  # deliberate cancellation-resistant fake
        turn = {"kind": "tool", "tool": "local_read", "arguments": {}} if calls == 1 else {"kind": "final"}
        return {"turn": turn, "usage": {"prompt_tokens": 2, "completion_tokens": 1, "total_tokens": 3}}

    adapter = LocalAgentAdapterForTest(budget=budget, binding=config["binding"], exchange=exchange,
                                      model_call=fake_model, current=lambda: True)
    if scenario == "late_cancel":
        async def cancel_later():
            await started.wait()
            adapter.cancel()
        cancellation = asyncio.create_task(cancel_later())
    first = await adapter.run()
    final = await adapter.aclose()
    if scenario == "late_cancel":
        await cancellation
    print(canonical({"first": first, "final": final, "fakeCalls": calls,
                     "providerImported": "core.llm" in sys.modules or "config" in sys.modules}))
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
