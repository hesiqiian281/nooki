"""Default-off candidate service port; mandatory original ledger, lock and sender.

No app route, provider, config loader, new budget or filesystem implementation.
"""
import asyncio
import copy
import math
import time
import weakref

from .computer_run_budget import ComputerRunBudget, ComputerBudgetExceeded, RUNNING
from . import local_agent_runtime_contract as wire
from .local_agent_request_meter import bind_service_meter, RequestMeterError

_BOUND = weakref.WeakKeyDictionary()


def create_service(*, enabled=False, **ports):
    if type(enabled) is not bool:
        raise wire.PortError("enablement_invalid")
    return LocalAgentBudgetService(**ports) if enabled else None


class LocalAgentBudgetService:
    def __init__(self, *, budget, binding, configuration, model_call, shared_lock,
                 expires_at_ms, remaining_ms, clock=time.monotonic, wall=time.time,
                 daily_guard=None, daily_ticket=None, daily_parent=None, request_meter=None):
        if (type(budget) is not ComputerRunBudget or budget.outcome != RUNNING
                or budget.snapshot()["modelCallsOutstanding"] != 0 or budget in _BOUND
                or not wire.binding(binding) or not wire.integer(expires_at_ms, minimum=1)
                or not wire.integer(remaining_ms, 30000, 1)
                or not all(callable(x) for x in (configuration, model_call, clock, wall))
                or not all(callable(getattr(shared_lock, k, None)) for k in ("acquire", "release"))):
            raise wire.PortError("parent_invalid")
        try:
            config = copy.deepcopy(configuration())
            self.recipient = wire.configuration(config)
            mono, now = clock(), wall()
            if not all(type(x) in (float, int) and math.isfinite(x) for x in (mono, now)):
                raise ValueError()
            if budget.max_output_tokens != config["maxOutputTokens"] or budget.reported_total_limit != config["dailyLimit"]:
                raise ValueError()
        except Exception as error:
            raise wire.PortError("configuration_invalid") from error
        self.budget, self.binding = budget, dict(binding)
        self._config, self._configuration, self._model = config, configuration, model_call
        self._lock, self._clock, self._wall = shared_lock, clock, wall
        self._last_mono, self._last_wall = mono, now
        self._deadline = mono + min(remaining_ms / 1000, expires_at_ms / 1000 - now)
        self._expires = expires_at_ms
        self._limits = (budget.max_requests, budget.max_output_tokens, budget.reported_total_limit)
        self._expected_requests = budget.requests
        self._rows, self._sequence = {}, 0
        self._locked = self._closed = self._cleanup_failed = False
        self._preparing = False
        self._stop = ""
        self._calls = 0
        self._watcher = None
        self._meter = None
        self._meter_code = ""
        _BOUND[budget] = True  # never rewrap this original ledger to reset the two-call ceiling
        self._daily = None
        self._daily_code = ""
        from .local_agent_daily_guard import bind_parent_service, bind_service
        self._daily = bind_parent_service(daily_parent, budget, self.binding,
            policy_revision=config["policyRevision"], network_revision=config["networkRevision"])
        if daily_parent is not None and (daily_guard is not None or daily_ticket is not None):
            raise wire.PortError("daily_parent_denied")
        if daily_guard is not None:
            self._daily = bind_service(daily_guard, daily_ticket, budget,
                policy_revision=config["policyRevision"], network_revision=config["networkRevision"])
        elif daily_ticket is not None:
            raise wire.PortError("daily_guard_invalid")
        # Bind only after every mandatory constructor source has succeeded.
        self._meter = bind_service_meter(request_meter, budget, self.binding, lambda:not self._guard())

    def _daily_failure(self, error):
        code = str(error) if isinstance(error, wire.PortError) else "daily_source_unavailable"
        allowed = {"daily_exhausted", "daily_parent_uncertain", "daily_parent_exhausted", "daily_policy_changed",
                   "daily_source_unavailable", "daily_revoked", "daily_parent_denied", "daily_parent_revoked", "daily_reservation_denied", "daily_reservation_pending"}
        self._daily_code = self._daily_code or (code if code in allowed else "daily_source_unavailable")
        reason = "configuration_changed" if code == "daily_policy_changed" else "budget_exhausted" if code in {
            "daily_exhausted", "daily_parent_uncertain", "daily_parent_exhausted"} else "configuration_unavailable"
        self._revoke(reason)

    def _meter_failure(self, error):
        allowed = {"meter_parent_unavailable", "meter_clock_unavailable", "meter_reservation_unavailable",
            "meter_dispatch_unproven", "meter_request_unproven", "meter_request_denied", "meter_output_changed",
            "meter_usage_outside_bound", "meter_original_reservation_denied", "meter_cleanup_pending", "meter_revoked",
            "meter_send_reused", "meter_receipt_unproven", "meter_settlement_unproven"}
        code = str(error) if type(error) is RequestMeterError else "meter_parent_unavailable"
        self._meter_code = self._meter_code or (code if code in allowed else "meter_parent_unavailable")
        self._revoke("meter_unavailable")

    def _revoke(self, reason):
        self._stop = self._stop or reason
        if self._meter is not None:
            self._meter.revoke()
        for row in self._rows.values():
            task = row.get("provider")
            if task and not task.done() and row["started"] and not row["cancel_sent"]:
                row["cancel_sent"] = True
                task.cancel()
        self._release_if_done()

    def _busy(self):
        return self._preparing or any(not row["settled"] for row in self._rows.values())

    async def _watch(self):
        # The shared lease also exists between initial and result, with no active sender.
        while self._locked and not self._stop:
            await asyncio.sleep(.01)
            self._guard()

    def _release_if_done(self):
        if self._cleanup_failed:
            return
        terminal = self._stop or len(self._rows) == 2 and not self._busy()
        if terminal and self._locked and not self._busy():
            try:
                self._lock.release()
                self._locked = False
            except Exception:
                self._cleanup_failed = True

    def _guard(self):
        if self._stop:
            return self._stop
        try:
            mono, wall = self._clock(), self._wall()
            if (not all(type(v) in (float, int) and math.isfinite(v) for v in (mono, wall))
                    or mono < self._last_mono or wall < self._last_wall):
                reason = "clock_invalid"
            elif mono >= self._deadline or wall * 1000 >= self._expires:
                reason = "expired"
            elif wire.canonical(self._configuration()) != wire.canonical(self._config):
                reason = "configuration_changed"
            elif (self.budget.outcome != RUNNING or self.budget.requests != self._expected_requests
                  or self._limits != (self.budget.max_requests, self.budget.max_output_tokens, self.budget.reported_total_limit)):
                reason = "budget_exhausted"
            else:
                self._last_mono, self._last_wall = mono, wall
                return ""
        except Exception:
            reason = "configuration_unavailable"
        self._revoke(reason)
        return self._stop

    async def _run(self, row, body):
        number = row["number"]

        async def actual():
            if self._guard():
                return None
            if self._daily is not None:
                try:
                    self._daily.before_dispatch(row["daily_claim"], number)
                except Exception as error:
                    self._daily_failure(error)
                    return None
                if self._guard():  # trusted source reads cannot weaken the original pin/deadline
                    return None
            if self._meter is not None:
                try:
                    self._meter.before_dispatch(row["meter_claim"], number, body)
                except RequestMeterError as error:
                    self._meter_failure(error)
                    return None
                if self._guard():
                    return None
                try:
                    body_to_send = self._meter.take_send(row["meter_claim"], number, body)
                except RequestMeterError as error:
                    self._meter_failure(error)
                    return None
            else:
                body_to_send = copy.deepcopy(body)
            self.budget.require_receipt(number)
            row["started"] = True
            self._calls += 1
            # Mandatory injected sender, never a fallback to llm/config/httpx.
            return await self._model(body_to_send)

        try:
            task = asyncio.create_task(actual())
            row["provider"] = task
            while not task.done():
                self._guard()
                await asyncio.wait({task}, timeout=.01)
            response = task.result()
            if row["started"]:
                self.budget.report_usage(number, response.get("usage") if type(response) is dict else None)
                self.budget.check_tokens()
                if self._meter is not None:
                    self._meter.observe_usage(row["meter_claim"], response)
                row["usage"] = "valid"
            self._guard()
            row["code"] = self._stop or "model_settled"
        except RequestMeterError as error:
            row["usage"], row["unknown"] = "invalid", row["started"]
            self._meter_failure(error)
            row["code"] = self._stop
        except ComputerBudgetExceeded:
            row["usage"] = "invalid"
            self._revoke("budget_exhausted")
            row["code"] = self._stop
        except asyncio.CancelledError:
            row["unknown"] = row["started"]
            self._revoke("cancelled")
            row["code"] = self._stop
        except Exception:
            row["unknown"] = row["started"]
            self._revoke("execution_failed")
            row["code"] = self._stop
        finally:
            if self._meter is not None:
                try:
                    self._meter.finish(row["meter_claim"], completed=row["started"] and row["usage"] == "valid")
                except RequestMeterError as error:
                    self._cleanup_failed = True
                    self._meter_failure(error)
                    row["code"], row["unknown"] = self._stop, row["started"]
            try:
                self.budget.complete_request(number)  # actual sender has returned/raised, not logical cancel
            except Exception:
                # Actual coroutine ended but the original ledger cannot be settled safely.
                self._cleanup_failed = True
                self._stop = self._stop or "budget_exhausted"
            row["settled"] = True
            self._release_if_done()

    def _state(self, call_id):
        row = self._rows.get(call_id)
        return {"callId": call_id, "stage": "settled" if row and row["settled"] else "running" if row else "none",
                "code": row["code"] if row and row["settled"] else self._stop or "pending" if row else "none",
                "usageState": row["usage"] if row else "unknown", "busy": self._busy(),
                "budgetRequest": row["number"] if row else None, "deliveryUnknown": row["unknown"] if row else False}

    async def handle(self, raw):
        frame = wire.decode(raw)
        if any(frame[k] != self.binding[k] for k in self.binding) or frame["sequence"] <= self._sequence:
            raise wire.PortError("identity_denied")
        self._sequence = frame["sequence"]
        op, p = frame["operation"], frame["payload"]
        code, payload = "denied", {}
        if op == "execute":
            self._guard()
            phase = "initial" if not self._rows else "result"
            valid = (not self._closed and not self._stop and not self._busy() and len(self._rows) < 2
                and p["callId"] not in self._rows and p["phase"] == phase and p["messageVersion"] == wire.MESSAGE
                and wire.canonical(p["recipient"]) == wire.canonical(self.recipient)
                and wire.canonical(p["body"]) == wire.canonical(wire.message(self.recipient, self._config["maxOutputTokens"], phase))
                and wire.integer(p["expiresAtMs"], self._expires, 1) and wire.integer(p["remainingMs"], 30000, 1))
            if valid:
                mono, wall = self._clock(), self._wall()
                self._deadline = min(self._deadline, mono + p["remainingMs"] / 1000, mono + p["expiresAtMs"] / 1000 - wall)
                self._expires = min(self._expires, p["expiresAtMs"])
                if not self._guard() and (self._locked or self._lock.acquire(blocking=False)):
                    self._locked = True
                    try:
                        daily_claim = self._daily.before_reserve() if self._daily is not None else None
                    except Exception as error:
                        self._daily_failure(error)
                    else:
                        # No await between the D1 check and the original reservation.
                        # Recheck the original pin after constructor-owned source IO.
                        if self._daily is None or not self._guard():
                            meter_claim = None
                            self._preparing = self._meter is not None
                            if self._meter is not None:
                                try:
                                    meter_claim = self._meter.prepare(p["body"], p["callId"],
                                        expires_at_ms=int(self._deadline*1000))
                                except RequestMeterError as error:
                                    self._meter_failure(error)
                            number = None
                            try:
                                if self._stop:
                                    raise RequestMeterError("meter_parent_unavailable")
                                number = self.budget.reserve(p["body"]["messages"], semantic=True)
                                self._expected_requests += 1
                                if self._meter is not None:
                                    self._meter.bind_reservation(meter_claim, number)
                            except Exception as reservation_error:
                                if number is not None:
                                    # No worker/provider exists on this branch. Settle the
                                    # consumed original slot once; never refund its count.
                                    try:
                                        self.budget.complete_request(number)
                                    except Exception:
                                        self._cleanup_failed = True
                                if meter_claim is not None:
                                    try:
                                        self._meter.finish(meter_claim, completed=False)
                                    except RequestMeterError as error:
                                        self._cleanup_failed = True
                                        self._meter_failure(error)
                                if type(reservation_error) is RequestMeterError:
                                    self._meter_failure(reservation_error)
                                else:
                                    self._revoke("budget_exhausted")
                            else:
                                row = {"number": number, "provider": None, "started": False, "settled": False,
                                       "cancel_sent": False, "usage": "unknown", "code": "pending", "unknown": False,
                                       "daily_claim": daily_claim, "meter_claim": meter_claim}
                                self._rows[p["callId"]] = row
                                row["worker"] = asyncio.create_task(self._run(row, p["body"]))
                                if self._watcher is None:
                                    self._watcher = asyncio.create_task(self._watch())
                                code, payload = "accepted", {"callId": p["callId"]}
                            finally:
                                self._preparing = False
                                self._release_if_done()
                elif not self._stop:
                    code = "busy"
            if self._stop:
                code = self._stop
        elif op == "state":
            self._guard()
            code, payload = "state", self._state(p["callId"])
        elif op == "cancel":
            self._revoke("cancelled")
            code = "pending" if self._busy() else "cancelled"
        elif op == "close":
            await self.shutdown("closed")
            code = "closed" if self._closed else "pending"
        return wire.canonical({k: v for k, v in frame.items() if k != "payload"} | {"code": code, "payload": payload})

    async def shutdown(self, reason="cancelled"):
        """Private owner teardown; neither a new wire sequence nor a reservation."""
        if reason not in {"cancelled", "closed", "expired", "configuration_changed", "configuration_unavailable"}:
            raise wire.PortError("reason_invalid")
        self._revoke(reason)
        if self._watcher is not None:
            if not self._watcher.done():
                self._watcher.cancel()  # timer only; actual sender keeps its original owner
            try:
                await self._watcher
            except asyncio.CancelledError:
                pass
        self._closed = not self._busy() and not self._cleanup_failed
        return self._closed

    def snapshot(self):
        return {"calls": self._calls, "reservations": len(self._rows), "pending": self._busy(),
                "locked": self._locked, "closed": self._closed, "cleanupFailed": self._cleanup_failed,
                "watcherPending": self._watcher is not None and not self._watcher.done(),
                "code": self._stop or "ready", "budget": self.budget.snapshot(),
                **({"dailyCode": self._daily_code or "ready", "globalReservationGuaranteed": False} if self._daily is not None else {}),
                **({"meterCode": self._meter_code or "ready", "requestMeter":self._meter.snapshot()} if self._meter is not None else {})}
