"""Independent C3-2 fake-model adapter. No provider, config loader or file reader.

The constructor is deliberately ForTest-only. Wire shape and the injected current
predicate cannot create a real application permit. The caller owns the original
ComputerRunBudget and must retain this instance until outstanding work settles.
"""
import asyncio
import math
import secrets
import time

from .computer_run_budget import ComputerRunBudget, ComputerBudgetExceeded, RUNNING
from .local_agent_protocol import (VERSION, FIXED_TASK, ID, LocalAgentProtocolError,
                                   canonical, decode, encode, exact, integer)


class _Stop(Exception):
    def __init__(self, code):
        self.code = code


class LocalAgentAdapterForTest:
    def __init__(self, *, budget, binding, exchange, model_call, current,
                 clock=time.monotonic, wall=time.time):
        if (type(budget) is not ComputerRunBudget or budget.outcome != RUNNING
                or budget.snapshot()["modelCallsOutstanding"] != 0
                or not exact(binding, {"runId", "bridgeRef", "generation", "expiresAtMs", "remainingMs"})
                or not all(type(binding[k]) is str and ID.fullmatch(binding[k]) for k in ("runId", "bridgeRef"))
                or not integer(binding["generation"], 1000000)
                or not integer(binding["expiresAtMs"], minimum=1)
                or not integer(binding["remainingMs"], 600000, 1)
                or not all(callable(p) for p in (exchange, model_call, current, clock, wall))):
            raise LocalAgentProtocolError("parent_invalid")
        self.budget = budget
        self._binding = dict(binding)
        self._exchange, self._model_call, self._current = exchange, model_call, current
        self._clock, self._wall = clock, wall
        self._last_clock, self._last_wall = clock(), wall()
        if not self._valid_time(self._last_clock, self._last_wall):
            raise LocalAgentProtocolError("clock_invalid")
        self._deadline = self._last_clock + min(binding["remainingMs"] / 1000,
                                              binding["expiresAtMs"] / 1000 - self._last_wall)
        self._limits = (budget.max_requests, budget.max_output_tokens, budget.reported_total_limit)
        self._requests = budget.requests
        self._sequence = 0
        self._used = False
        self._stop = None
        self._cancel = asyncio.Event()
        self._jobs = set()
        self._active_model = None
        self._model_started = False
        self._cleanup_failed = False
        self._host = "not_dispatched"
        self._delivery = "not_sent"
        self._view = None
        self._code = "none"

    @staticmethod
    def _valid_time(*values):
        return all(type(v) in (int, float) and math.isfinite(v) for v in values)

    def cancel(self):
        self._stop = self._stop or "cancelled"
        self._cancel.set()

    def _guard(self):
        if self._stop:
            raise _Stop(self._stop)
        mono, wall = self._clock(), self._wall()
        if (not self._valid_time(mono, wall) or mono < self._last_clock or wall < self._last_wall):
            self._stop = "clock_invalid"
        elif self._current() is not True:
            self._stop = "config_changed"
        elif mono >= self._deadline or wall * 1000 >= self._binding["expiresAtMs"]:
            self._stop = "expired"
        elif (self.budget.requests != self._requests or
              self._limits != (self.budget.max_requests, self.budget.max_output_tokens, self.budget.reported_total_limit)):
            self._stop = "parent_invalid"
        self._last_clock, self._last_wall = mono, wall
        if self._stop:
            raise _Stop(self._stop)

    def _job(self, awaitable):
        task = asyncio.create_task(awaitable)
        self._jobs.add(task)
        def done(future):
            self._jobs.discard(future)
            if not future.cancelled():
                future.exception()  # consume exceptions even after run has returned
        task.add_done_callback(done)
        return task

    async def _wait(self, task, *, cleanup=False):
        # Do not cancel a to_thread exchange and mistake its wrapper for a closed
        # socket. All jobs remain owned and visible until they actually settle.
        end = asyncio.get_running_loop().time() + .6 if cleanup else None
        while not task.done():
            if cleanup:
                if asyncio.get_running_loop().time() >= end:
                    self._cleanup_failed = True
                    raise _Stop("transport_uncertain")
            else:
                self._guard()
            await asyncio.wait({task}, timeout=.01)
        if not cleanup:
            self._guard()
        return task.result()

    async def _rpc(self, kind, *, cleanup=False, **fields):
        self._sequence += 1
        frame = {"wireVersion": VERSION, "kind": kind, **{k: self._binding[k] for k in
                 ("runId", "bridgeRef", "generation")}, "requestId": secrets.token_hex(24),
                 "sequence": self._sequence, **fields}
        try:
            raw = await self._wait(self._job(self._exchange(encode(frame))), cleanup=cleanup)
            reply = decode(raw)
            if (reply["kind"] != "reply" or reply["operation"] != kind or
                    any(reply[k] != frame[k] for k in ("runId", "bridgeRef", "generation", "requestId", "sequence"))):
                raise LocalAgentProtocolError()
            return reply
        except (_Stop, ComputerBudgetExceeded):
            raise
        except Exception as error:
            raise _Stop("transport_uncertain") from error

    async def _model(self, messages, number, permit):
        outcome = "model_failed"
        try:
            self._guard()
            self._model_started = True
            self._delivery = "send_started"
            # A fresh text-only copy. No transport refs, task IDs or raw host
            # content are part of the fake model's input or its diagnostics.
            response = await self._model_call([dict(row) for row in messages])
            self._delivery = "response_received"
            if not exact(response, {"turn", "usage"}):
                raise LocalAgentProtocolError("result_invalid")
            self.budget.report_usage(number, response["usage"])
            outcome = "withheld" if self._stop else "completed"
            return response["turn"]
        except asyncio.CancelledError:
            self._delivery = "delivery_uncertain"
            outcome = "withheld"
            raise
        except _Stop:
            outcome = "withheld"
            raise
        finally:
            # Cancellation of run is not settlement of the provider coroutine.
            # This runs only when the actual injected call returns or raises.
            self.budget.complete_request(number)
            try:
                reply = await self._rpc("model_settled", cleanup=True, modelSequence=number,
                                        permitRef=permit, outcome=outcome)
                if reply["code"] != "completed":
                    self._cleanup_failed = True
                    self._stop = self._stop or "transport_uncertain"
            except Exception:
                self._cleanup_failed = True
                self._stop = self._stop or "transport_uncertain"

    async def run(self):
        if self._used:
            raise LocalAgentProtocolError("already_used")
        self._used = True
        try:
            for index in range(2):
                self._guard()
                self.budget.check_tokens()
                content = FIXED_TASK if index == 0 else canonical(self._view)
                messages = [{"role": "user", "content": content}]
                number = self.budget.reserve(messages, semantic=True)
                self._requests += 1
                try:
                    grant = await self._rpc("model_permit", modelSequence=number,
                                            snapshotVersion="fixed-task-v1" if index == 0 else "read-metadata-v1")
                    if grant["code"] != "reserved":
                        raise _Stop(grant["code"])
                    p = grant["payload"]
                    if p["content"] != content or p["expiresAtMs"] > self._binding["expiresAtMs"]:
                        raise _Stop("recipient_denied")
                    self._deadline = min(self._deadline, self._clock() + p["remainingMs"] / 1000,
                                         self._clock() + p["expiresAtMs"] / 1000 - self._wall())
                    self._guard()
                except BaseException:
                    self.budget.complete_request(number)  # keep the reservation, no send
                    raise
                self.budget.require_receipt(number)
                self._model_started = False
                self._active_model = self._job(self._model(messages, number, p["permitRef"]))
                turn = await self._wait(self._active_model)
                self._active_model = None
                self._guard()
                self.budget.check_tokens()
                if exact(turn, {"kind"}) and turn["kind"] == "final":
                    self._code = "completed" if self._view is not None else "withheld"
                    break
                if (index != 0 or not exact(turn, {"kind", "tool", "arguments"}) or turn["kind"] != "tool"
                        or turn["tool"] != "local_read" or not exact(turn["arguments"], set())):
                    raise _Stop("arguments_invalid")
                self._host = "may_have_read"
                result = await self._rpc("tool_proposal", tool="local_read", arguments={})
                if result["code"] != "completed":
                    raise _Stop(result["code"])
                self._view = result["payload"]["view"]
                self._host = "read_verified"
            else:
                raise _Stop("result_invalid")
        except ComputerBudgetExceeded:
            self._stop = self._stop or "budget_exhausted"
            self._code = self._stop
        except _Stop as error:
            self._stop = self._stop or error.code
            self._code = self._stop
        except asyncio.CancelledError:
            self.cancel()
            self._code = "cancelled"
        except Exception:
            self._stop = self._stop or "model_failed"
            self._code = self._stop
        finally:
            if self._stop:
                if self._active_model is not None and not self._active_model.done() and self._model_started:
                    self._active_model.cancel()
                try:
                    await self._rpc("cancel", cleanup=True, reason=self._stop if self._stop in
                                    ("cancelled", "expired", "config_changed") else "cancelled")
                except Exception:
                    self._cleanup_failed = True
        return self.status()

    def status(self):
        return {"code": self._code, "hostRead": self._host, "modelDelivery": self._delivery,
                "cleanup": "pending" if self._jobs else "failed" if self._cleanup_failed else "complete",
                "pendingJobs": len(self._jobs), "view": dict(self._view) if self._view is not None else None,
                "budget": self.budget.snapshot()}

    async def aclose(self, timeout=.8):
        if type(timeout) not in (int, float) or not math.isfinite(timeout) or not 0 <= timeout <= 2:
            raise ValueError("invalid cleanup timeout")
        if self._jobs:
            await asyncio.wait(set(self._jobs), timeout=timeout)
            await asyncio.sleep(0)  # allow done bookkeeping; no new model/tool work
        return self.status()
