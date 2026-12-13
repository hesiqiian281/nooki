"""C3-4A single-slot offline service. No app route/config/provider/file host.

Mandatory injected sender accepts the complete fixed provider-shaped body. The
shared lock is an actual primitive supplied by an owned fixture, not the app's
global lock. No production safety claim follows from constructing this class.
"""
import asyncio
import copy
import math
import secrets
import time

from . import local_agent_offline_contract as wire
from .computer_run_budget import ComputerRunBudget, ComputerBudgetExceeded, RUNNING
from .local_agent_protocol import canonical, exact, metadata


class _Stop(Exception):
    def __init__(self, code):
        self.code = code


def parse_owned_response(raw):
    """Bounded fake provider-shaped response; no real provider has been called."""
    try:
        if len(canonical(raw).encode()) > 32768:
            raise ValueError()
    except (TypeError, ValueError, UnicodeError):
        raise _Stop("arguments_invalid") from None
    if not exact(raw, {"choices", "usage"}) or type(raw["choices"]) is not list or len(raw["choices"]) != 1:
        raise _Stop("arguments_invalid")
    row = raw["choices"][0]
    if not exact(row, {"message", "finish_reason"}) or not exact(row["message"], {"role", "content", "tool_calls"}):
        raise _Stop("arguments_invalid")
    m = row["message"]
    if m["role"] != "assistant" or m["content"] is not None or type(m["tool_calls"]) is not list:
        raise _Stop("arguments_invalid")
    if m["tool_calls"] == [] and row["finish_reason"] == "stop":
        return "final"
    if len(m["tool_calls"]) != 1 or row["finish_reason"] != "tool_calls":
        raise _Stop("arguments_invalid")
    tool = m["tool_calls"][0]
    if (not exact(tool, {"id", "type", "function"}) or tool["id"] != "owned-call" or tool["type"] != "function"
            or not exact(tool["function"], {"name", "arguments"}) or tool["function"]["name"] != "local_read"
            or tool["function"]["arguments"] != "{}"):
        raise _Stop("arguments_invalid")
    return "tool"


class LocalAgentServiceForTest:
    def __init__(self, *, binding, budget, configuration, model_call, shared_lock,
                 expires_at_ms, remaining_ms, clock=time.monotonic, wall=time.time):
        if (not wire.binding(binding) or type(budget) is not ComputerRunBudget or budget.outcome != RUNNING
                or budget.snapshot()["modelCallsOutstanding"] or not all(callable(p) for p in (configuration, model_call, clock, wall))
                or not wire.integer(expires_at_ms, minimum=1) or not wire.integer(remaining_ms, 600000, 1)):
            wire.fail()
        self.binding, self.budget = dict(binding), budget
        self.configuration, self.model_call, self.lock = configuration, model_call, shared_lock
        self.config = copy.deepcopy(configuration())
        self.recipient = wire.configuration(self.config)
        if budget.max_output_tokens != self.config["maxOutputTokens"] or budget.reported_total_limit != self.config["dailyLimit"]:
            wire.fail()
        self.clock, self.wall = clock, wall
        self.last_clock, self.last_wall = clock(), wall()
        self.expires = expires_at_ms
        self.deadline = self.last_clock + min(remaining_ms / 1000, expires_at_ms / 1000 - self.last_wall)
        self.limits = (budget.max_requests, budget.max_output_tokens, budget.reported_total_limit)
        self.expected_requests = budget.requests
        self.sequence = self.event_sequence = 0
        self.queue = asyncio.Queue(maxsize=1)
        self.pending = None
        self.accepted = set()
        self.task = None
        self.started = self.revoked = self.locked = False
        self.calls = self.reads = 0
        self.view = None
        self.code = "none"
        self.send_started = False
        self.cancel_requested = False

    def guard(self):
        if self.revoked:
            raise _Stop(self.code if self.code != "none" else "cancelled")
        mono, wall = self.clock(), self.wall()
        if (not all(type(v) in (int, float) and math.isfinite(v) for v in (mono, wall))
                or mono < self.last_clock or wall < self.last_wall):
            self.code = "expired"
        elif canonical(self.configuration()) != canonical(self.config):
            self.code = "config_changed"
        elif mono >= self.deadline or wall * 1000 >= self.expires:
            self.code = "expired"
        elif (self.budget.requests != self.expected_requests or
              self.limits != (self.budget.max_requests, self.budget.max_output_tokens, self.budget.reported_total_limit)):
            self.code = "budget_exhausted"
        else:
            self.last_clock, self.last_wall = mono, wall
            return
        self.revoked = True
        raise _Stop(self.code)

    async def emit(self, kind, payload, *, cleanup=False):
        if self.pending is not None or self.event_sequence >= 16:
            raise _Stop("busy")
        self.event_sequence += 1
        ev = wire.event({"wireVersion": wire.BRIDGE, **self.binding, "eventId": secrets.token_hex(24),
                         "sequence": self.event_sequence, "event": kind, "payload": payload})
        future = asyncio.get_running_loop().create_future()
        self.pending = (ev, future)
        self.queue.put_nowait(ev)
        limit = asyncio.get_running_loop().time() + .6
        try:
            while not future.done():
                if cleanup:
                    if asyncio.get_running_loop().time() >= limit:
                        raise _Stop("transport_uncertain")
                else:
                    self.guard()
                await asyncio.wait({future}, timeout=.01)
            if not cleanup:
                self.guard()
            return future.result()
        finally:
            self.pending = None
            if not future.done():
                future.cancel()
            if not self.queue.empty():
                self.queue.get_nowait()

    async def run(self):
        try:
            for index in range(2):
                self.guard()
                self.budget.check_tokens()
                body = wire.message(self.recipient, self.config["maxOutputTokens"], "initial" if index == 0 else "result", self.view)
                number = self.budget.reserve(body["messages"], semantic=True)
                self.expected_requests += 1
                permit = None
                prepared = False
                outcome, usage_state = "withheld", "unknown"
                try:
                    offer = await self.emit("prepare", {"modelSequence": number, "messageVersion": wire.MESSAGE,
                        "phase": "initial" if index == 0 else "result", "recipient": self.recipient, "body": body})
                    if offer["code"] != "prepared":
                        raise _Stop("denied")
                    permit = offer["payload"]["permitRef"]
                    taken = await self.emit("take", {"modelSequence": number, "permitRef": permit})
                    if taken["code"] != "authorized" or taken["payload"]["permitRef"] != permit:
                        raise _Stop("denied")
                    self.guard()
                    prepared = True
                    self.budget.require_receipt(number)
                    self.calls += 1
                    self.send_started = True
                    response = await self.model_call(copy.deepcopy(body))
                    # Usage belongs to the actual reservation even if tool parsing
                    # later rejects the response. No duplicate usage callback.
                    self.budget.report_usage(number, response.get("usage") if type(response) is dict else None)
                    usage_state = "valid"
                    try:
                        self.budget.check_tokens()
                    except ComputerBudgetExceeded:
                        usage_state = "invalid"
                        raise
                    turn = parse_owned_response(response)
                    outcome = "withheld" if self.revoked else "completed"
                finally:
                    self.budget.complete_request(number)
                    if prepared:
                        settled = await self.emit("model_settled", {"modelSequence": number, "permitRef": permit,
                            "outcome": outcome, "usageState": usage_state}, cleanup=True)
                        if settled["code"] != "settled":
                            raise _Stop("transport_uncertain")
                self.guard()
                self.budget.check_tokens()
                if turn == "final":
                    self.code = "completed" if self.view is not None else "withheld"
                    return
                if index != 0:
                    raise _Stop("arguments_invalid")
                result = await self.emit("tool", {"tool": "local_read", "arguments": {}})
                if result["code"] != "read_verified" or not metadata(result["payload"].get("view")):
                    raise _Stop("denied")
                self.view = result["payload"]["view"]
                self.reads += 1
            raise _Stop("arguments_invalid")
        except asyncio.CancelledError:
            self.code = "cancelled"
            self.revoked = True
        except ComputerBudgetExceeded:
            self.code = "budget_exhausted"
            self.revoked = True
        except _Stop as error:
            self.code = error.code
            self.revoked = True
        except Exception:
            self.code = "model_failed"
            self.revoked = True

    def snapshot(self, event_id=None):
        b = self.budget.snapshot()
        try:
            self.budget.check_tokens()
            usage_valid = True
        except ComputerBudgetExceeded:
            usage_valid = False
        # Task completion and its done-callback are separate event-loop turns.
        # Never report terminal cleanup while the shared lock is still owned.
        return {"phase": "done" if self.task is not None and self.task.done() and not self.locked else "revoked" if self.revoked else "running" if self.started else "new",
                "code": self.code, "busy": self.locked, "pendingEvent": self.pending[0]["eventId"] if self.pending else None,
                "accepted": event_id in self.accepted, "calls": self.calls, "reads": self.reads, "requests": b["modelRequestsReserved"],
                "receipts": b["usageReceiptsReceived"], "outstanding": b["modelCallsOutstanding"], "sendStarted": self.send_started, "usageValid": usage_valid}

    def cancel(self):
        self.revoked = True
        if self.code in ("none", "completed"):
            self.code = "cancelled"
        if self.task and not self.task.done() and not self.cancel_requested:
            self.cancel_requested = True
            self.task.cancel()

    async def handle(self, raw):
        packet = wire.decode(raw)
        reply = {**packet, "code": "denied", "payload": {}}
        if any(packet[k] != self.binding[k] for k in wire.BINDING) or packet["sequence"] <= self.sequence:
            return canonical(wire.session(reply, True)).encode()
        self.sequence = packet["sequence"]
        op = packet["operation"]
        if op == "start":
            if self.started or self.revoked:
                pass
            elif not self.lock.acquire(blocking=False):
                reply["code"] = "busy"
            else:
                self.locked = self.started = True
                self.task = asyncio.create_task(self.run())
                def finished(task):
                    if not task.cancelled():
                        task.exception()
                    if self.locked:
                        self.lock.release()
                        self.locked = False
                self.task.add_done_callback(finished)
                reply["code"] = "started"
        elif op == "next":
            ev = None
            if not self.queue.empty():
                ev = self.queue.get_nowait()
            else:
                await asyncio.sleep(.01)
            reply.update(code="event", payload={"event": ev})
        elif op == "respond":
            result = packet["payload"]["reply"]
            if self.pending:
                ev, future = self.pending
                if (not future.done() and all(result[k] == ev[k] for k in (*wire.BINDING, "eventId", "sequence"))
                        and (not self.revoked or ev["event"] == "model_settled")):
                    future.set_result(result)
                    self.accepted.add(ev["eventId"])
                    reply["code"] = "accepted"
        elif op == "state":
            reply.update(code="state", payload=self.snapshot(packet["payload"]["eventId"]))
        elif op == "cancel":
            self.cancel()
            reply["code"] = "cancelled"
        elif op == "close":
            if self.task and not self.task.done():
                self.cancel()
                await asyncio.wait({self.task}, timeout=.05)
            await asyncio.sleep(0)
            reply.update(code="pending" if self.locked else "closed", payload=self.snapshot())
        return canonical(wire.session(reply, True)).encode()
