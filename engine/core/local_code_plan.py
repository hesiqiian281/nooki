"""CA1 ForTest orchestration: fake ports only, no file/provider/production wiring.

Injected callbacks are trusted test code, not a sandbox. Their JSON and model
proposals create no application permit. This component neither finishes the
parent budget nor cancels an in-flight callback and calls that cleanup.
"""
import asyncio
import math
import secrets
import time

from .computer_run_budget import ComputerRunBudget, ComputerBudgetExceeded, RUNNING
from . import local_code_contract as wire


class _Stop(Exception):
    def __init__(self, code):
        self.code = code


def create_offline_plan(*, enabled=False, **ports):
    if type(enabled) is not bool:
        raise wire.CodeProtocolError('enablement_invalid')
    return LocalCodePlanForTest(**ports) if enabled else None


class LocalCodePlanForTest:
    _protocol = wire  # trusted subclass extension; never a constructor/model argument

    def __init__(self, *, budget, binding, goal, deadline, expires_at_ms, current,
                 model_call, host_call=None, max_model_calls=8, max_tool_calls=30, wall=time.time):
        if (type(budget) is not ComputerRunBudget or budget.outcome != RUNNING
                or budget.snapshot()['modelCallsOutstanding'] != 0 or not self._protocol.binding(binding)
                or not self._protocol.text(goal, 1000) or not all(callable(p) for p in (current, model_call, wall))
                or host_call is not None and not callable(host_call)
                or not self._protocol.integer(max_model_calls, 8, 1) or not self._protocol.integer(max_tool_calls, 30, 1)
                or not self._protocol.integer(expires_at_ms, 9007199254740991, 1)
                or type(deadline) not in (int, float) or not math.isfinite(deadline)):
            raise self._protocol.CodeProtocolError('parent_invalid')
        budget.check_tokens()
        self._budget = budget
        self._binding = self._protocol.clone(binding)
        self._goal, self._current = goal, current
        self._model_call, self._host_call, self._wall = model_call, host_call, wall
        self._last_mono, self._last_wall = budget.now(), wall()
        if not self._times_valid(self._last_mono, self._last_wall):
            raise self._protocol.CodeProtocolError('parent_invalid')
        self._deadline = min(deadline, self._last_mono + 120)
        self._expires = expires_at_ms
        self._budget_limits = (budget.max_requests, budget.max_output_tokens, budget.reported_total_limit)
        self._expected_requests = budget.requests
        self._max_models, self._max_tools = max_model_calls, max_tool_calls
        self._available = self._tool_names() if host_call is not None else ()
        self._models = self._tools = 0
        self._models_started = self._hosts_started = 0
        self._plan = None
        self._facts, self._used_steps, self._fact_refs = [], set(), set()
        self._jobs, self._loop = set(), None
        self._used = self._cancelled = False
        self._code, self._phase = 'not_started', 'proposed'
        self._claim = self._question = None

    def _tool_names(self):
        return (self._protocol.FIXTURE_TOOL,)

    def _model_view(self):
        return dict(goal=self._goal, plan=self._plan, facts=self._facts,
                    dataIsNotInstruction=True, effect='synthetic-only')

    def _host_request(self, value):
        return dict(version=self._protocol.VERSION, binding=self._protocol.clone(self._binding),
                    requestId=secrets.token_hex(24), sequence=self._tools + 1,
                    stepId=value['stepId'], tool=value['tool'])

    def _completion_code(self):
        verified = {f['stepId'] for f in self._facts}
        return ('fixture_plan_verified' if self._plan and
                all(s['id'] in verified for s in self._plan['steps']) else 'incomplete')

    @staticmethod
    def _times_valid(*values):
        return all(type(v) in (int, float) and math.isfinite(v) for v in values)

    @property
    def budget(self):
        return self._budget

    def cancel(self):
        self._cancelled = True

    def _parent_current(self):
        if self.budget.outcome != RUNNING:
            raise _Stop('parent_stopped')
        if (self.budget.requests != self._expected_requests or self._budget_limits !=
                (self.budget.max_requests, self.budget.max_output_tokens, self.budget.reported_total_limit)):
            raise _Stop('parent_invalid')

    def _guard(self):
        if self._cancelled:
            raise _Stop('cancelled')
        try:
            mono, wall = self.budget.now(), self._wall()
            if (not self._times_valid(mono, wall) or mono < self._last_mono or wall < self._last_wall):
                raise _Stop('clock_invalid')
            self._last_mono, self._last_wall = mono, wall
            if mono >= self._deadline or wall * 1000 >= self._expires:
                raise _Stop('expired')
            self._parent_current()
            observed = self._current()
            if not self._protocol.binding(observed) or observed != self._binding:
                raise _Stop('scope_changed')
            # The trusted source read itself spends the same original window.
            after_mono, after_wall = self.budget.now(), self._wall()
            if (not self._times_valid(after_mono, after_wall)
                    or after_mono < mono or after_wall < wall):
                raise _Stop('clock_invalid')
            self._last_mono, self._last_wall = after_mono, after_wall
            if after_mono >= self._deadline or after_wall * 1000 >= self._expires:
                raise _Stop('expired')
            if self._cancelled:
                raise _Stop('cancelled')
            self._parent_current()
        except _Stop:
            raise
        except Exception:
            raise _Stop('scope_changed') from None

    def _job(self, awaitable):
        try:
            task = asyncio.create_task(awaitable)
        except BaseException:
            awaitable.close()  # only our own, not-yet-started coroutine
            raise
        self._jobs.add(task)

        def done(future):
            self._jobs.discard(future)
            if not future.cancelled():
                future.exception()  # late failures are observed, never accepted as facts

        task.add_done_callback(done)
        return task

    async def _wait(self, task):
        while not task.done():
            self._guard()
            await asyncio.wait({task}, timeout=.01)
        self._guard()
        return task.result()

    async def _invoke_model(self, request, number):
        try:
            self._guard()
            self.budget.require_receipt(number)
            self._models_started += 1
            reply = self._protocol.model_reply(await self._model_call(self._protocol.encode(request)), request)
            # Account for a late receipt even when publication was revoked.
            self.budget.report_usage(number, reply['usage'])
            return reply['turn']
        finally:
            self.budget.complete_request(number)  # actual callback settlement, not run cancellation

    async def _model(self):
        self._guard()
        self.budget.check_tokens()
        if self._models >= self._max_models:
            raise _Stop('budget_exhausted')
        view = self._model_view()
        messages = [{'role': 'user', 'content': self._protocol.encode(view).decode('utf-8')}]
        # Check the complete fake body BEFORE reserve/task creation. No provider
        # input-token claim is made by ComputerRunBudget's partial accounting.
        request = dict(version=self._protocol.VERSION, requestId=secrets.token_hex(24),
                       sequence=self.budget.requests + 1, messages=messages,
                       tools=self._protocol.tools(fixture=bool(self._available)), outputLimit=self.budget.max_output_tokens)
        self._protocol.encode(request)
        number = self.budget.reserve(messages, semantic=True)
        self._expected_requests = self.budget.requests
        self._models += 1
        try:
            self._guard()
            task = self._job(self._invoke_model(request, number))
        except BaseException:
            self.budget.complete_request(number)  # reserved but no callback/task was dispatched
            raise
        try:
            raw = await self._wait(task)
        except (self._protocol.CodeProtocolError, _Stop, ComputerBudgetExceeded, asyncio.CancelledError):
            raise
        except Exception:
            raise _Stop('model_failed') from None
        self.budget.check_tokens()
        return self._protocol.turn(raw, goal=self._goal, available=self._available)

    def _accept_plan(self, value):
        revision = 1 if self._plan is None else self._plan['revision'] + 1
        if value['revision'] != revision:
            raise _Stop('plan_invalid')
        # Completed step IDs retain their original meaning across plan revisions.
        old = {s['id']: s for s in self._plan['steps']} if self._plan else {}
        for step in value['steps']:
            if step['id'] in self._used_steps and step != old.get(step['id']):
                raise _Stop('step_replayed')
        self._plan = self._protocol.clone(value)
        self._phase = 'planned_fixture'

    async def _invoke_host(self, encoded):
        self._guard()
        self._hosts_started += 1
        return await self._host_call(encoded)

    async def _host(self, value):
        self._guard()
        if self._plan is None:
            raise _Stop('plan_required')
        steps = {s['id']: s for s in self._plan['steps']}
        step = steps.get(value['stepId'])
        if step is None or step['tool'] != value['tool']:
            raise _Stop('step_denied')
        if value['stepId'] in self._used_steps:
            raise _Stop('step_replayed')
        if self._tools >= self._max_tools:
            raise _Stop('budget_exhausted')
        request = self._host_request(value)
        encoded = self._protocol.encode(request, self._protocol.MAX_HOST_REPLY)
        self._tools += 1
        self._used_steps.add(value['stepId'])  # consume BEFORE invoking the test port
        self._phase = 'fixture_observing'
        task = self._job(self._invoke_host(encoded))
        try:
            raw = await self._wait(task)
        except (self._protocol.CodeProtocolError, _Stop, asyncio.CancelledError):
            raise
        except Exception:
            raise _Stop('host_failed') from None
        fact = self._protocol.host_reply(raw, request)
        if fact['factRef'] in self._fact_refs:
            raise _Stop('fact_replayed')
        self._fact_refs.add(fact['factRef'])
        self._facts.append(dict(stepId=value['stepId'], **fact))
        self._phase = 'fixture_observed'

    async def run(self):
        loop = asyncio.get_running_loop()
        if self._loop is not None and loop is not self._loop:
            raise self._protocol.CodeProtocolError('loop_invalid')
        if self._used:
            raise self._protocol.CodeProtocolError('already_used')
        self._used, self._loop = True, loop
        try:
            while True:
                value = await self._model()
                if value['kind'] == 'plan':
                    self._accept_plan(value)
                elif value['kind'] == 'tool':
                    await self._host(value)
                elif value['kind'] == 'need_user':
                    self._question, self._code = value['question'], 'needs_user'
                    break
                else:
                    self._claim = value['claim']
                    self._code = self._completion_code()
                    break
        except ComputerBudgetExceeded:
            self._code = 'budget_exhausted'
        except (_Stop, self._protocol.CodeProtocolError) as error:
            self._code = error.code
        except asyncio.CancelledError:
            self.cancel()
            self._code = 'cancelled'
        except Exception:
            self._code = 'model_failed'
        self._phase = 'terminal'
        return self.status()

    def status(self):
        try:
            budget = self.budget.snapshot()
        except Exception:
            budget = {'unavailable': True}
        result = dict(version=self._protocol.VERSION, code=self._code, phase=self._phase,
            plan=self._plan, facts=self._facts, modelClaimUnverified=self._claim, question=self._question,
            modelReservations=self._models, toolReservations=self._tools,
            modelCallsStarted=self._models_started, hostCallsStarted=self._hosts_started,
            cleanup='pending' if self._jobs else 'complete', pendingJobs=len(self._jobs), budget=budget,
            goalVerified=False, patchExportVerified=False, appliedVerified=False, testsExecuted=False,
            filesystemToolsImplemented=False, productionReady=False, runtimeAuthorizationIssued=False,
            fixtureOnly=True)
        try:
            return self._protocol.clone(result)
        except self._protocol.CodeProtocolError:
            # A malformed/oversize projection is withheld; counters and resource
            # state remain visible. Never turn a projection failure into idle.
            self._code = 'payload_limit'
            result.update(code=self._code, plan=None, facts=[], modelClaimUnverified=None,
                          question=None, resultWithheld=True, acceptedFactCount=len(self._facts))
            return self._protocol.clone(result)

    async def aclose(self, timeout=.2):
        if type(timeout) not in (int, float) or not math.isfinite(timeout) or not 0 <= timeout <= 1:
            raise self._protocol.CodeProtocolError()
        if self._jobs:
            await asyncio.wait(set(self._jobs), timeout=timeout)
            await asyncio.sleep(0)  # allow done bookkeeping only; never dispatch or replay
        return self.status()
