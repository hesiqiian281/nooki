"""MR8 private OWN fixture session. No config, credentials, user files or API.

An exact original ComputerRunBudget is supplied BEFORE any consent. The wire
binds an owned test pipe, not a production parent or renderer authorization.
"""
import asyncio
import base64
import hashlib
import json
import math
import re
import secrets
import time
import weakref

from . import model_read_contract as data
from . import model_read_flow as flow
from .computer_run_budget import ComputerRunBudget, RUNNING, COMPLETED, CANCELLED

PROTOCOL = 'mr8-own-budget-pipe-v1'
MAX_FRAME = 32768
CASES = frozenset(('normal', 'hold', 'unknown', 'drop-dispatch-reply', 'close-ack-missing', 'exit-after-close-ack', 'exit-during-held'))
_CLAIMED = weakref.WeakSet()
_BINDING = {'ownerRef', 'runId', 'nonce', 'generation', 'revision'}


class PrivateReadError(ValueError):
    pass


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf-8')


def decode_frame(raw):
    try:
        if type(raw) is not bytes or not 1 <= len(raw) <= MAX_FRAME or not raw.endswith(b'\n'):
            raise ValueError()
        value = json.loads(raw)
        if type(value) is not dict or canonical(value) + b'\n' != raw:
            raise ValueError()
        return value
    except (ValueError, UnicodeError, RecursionError, OverflowError):
        raise PrivateReadError('protocol_invalid') from None


def create_private_read_session_for_test(*, enabled=False, **options):
    if type(enabled) is not bool:
        raise PrivateReadError('enablement_invalid')
    if not enabled:
        return None
    return PrivateReadSessionForTest(**options)


class PrivateReadSessionForTest:
    def __init__(self, *, budget, shared_lock, binding, deadline, expires_at_ms, case='normal', wall=time.time):
        if (type(budget) is not ComputerRunBudget or budget in _CLAIMED or budget.outcome != RUNNING
                or budget.snapshot()['modelCallsOutstanding'] or type(shared_lock) is not asyncio.Lock
                or type(binding) is not dict or set(binding) != _BINDING
                or any(type(binding[k]) is not str or not re.fullmatch('[a-f0-9]{48}', binding[k]) for k in ('ownerRef', 'runId', 'nonce'))
                or type(binding['generation']) is not int or binding['generation'] != 1
                or type(binding['revision']) is not str or not re.fullmatch('[A-Za-z0-9._:-]{1,64}', binding['revision'])
                or type(deadline) not in (int, float) or not math.isfinite(deadline)
                or type(expires_at_ms) is not int or not callable(wall) or type(case) is not str or case not in CASES):
            raise PrivateReadError('session_ports_invalid')
        mono, epoch = budget.now(), wall()
        if not math.isfinite(mono) or not math.isfinite(epoch) or not mono < deadline <= mono + 60 or not epoch*1000 < expires_at_ms <= (epoch+60)*1000:
            raise PrivateReadError('original_window_invalid')
        _CLAIMED.add(budget)
        self._budget, self._lock, self._binding = budget, shared_lock, dict(binding)
        self._deadline, self._expires, self._wall, self._last_mono, self._last_wall = deadline, expires_at_ms, wall, mono, epoch
        self._budget_ref, self._case = secrets.token_hex(24), case
        self._sequence, self._stage, self._reason = 0, 'source', ''
        self._held = self._closed = self._accepted = self._cleanup_failed = False
        self._request = self._meta = self._flow = self._task = None
        self._response_gate = asyncio.Event() if case in ('hold', 'exit-during-held') else None
        self._preview_hash, self._operation = None, 'not_started'
        self._prior = budget.requests

    async def start(self):
        if self._held or self._accepted or self._lock.locked():
            raise PrivateReadError('shared_lock_busy')
        self._accepted = True
        self._guard()
        if self._reason:
            raise PrivateReadError(self._reason)
        await self._lock.acquire()  # unlocked same-loop lock; no other await before acquire
        self._held = True
        return self.status()

    def stop(self, reason='cancelled'):
        if not self._reason:
            self._reason = reason
        if self._flow is not None:
            self._flow.cancel()

    def _guard(self):
        if self._reason or self._closed:
            return
        try:
            mono, wall = self._budget.now(), self._wall()
            if not math.isfinite(mono) or not math.isfinite(wall) or mono < self._last_mono or wall < self._last_wall:
                self.stop('clock_invalid')
            elif mono >= self._deadline or wall*1000 >= self._expires:
                self.stop('expired')
            self._last_mono, self._last_wall = mono, wall
        except Exception:
            self.stop('clock_invalid')

    def _prepare(self):
        self._request = data.create_synthetic_read_request(enabled=True,
            binding=dict(taskRef=self._binding['ownerRef'], captureRef=secrets.token_hex(24), budgetOwnerRef=self._budget_ref,
                         generation=1, policyRevision=self._binding['revision'], recipientRevision=self._binding['revision']),
            goal='Analyze these owned MR8 fixture files; propose a complete replacement only.',
            files=[dict(path='README.md', content='MR8_OWN_FIXTURE\n'), dict(path='src/a.js', content='const ownValue = 1;\n')],
            max_output_tokens=self._budget.max_output_tokens)
        self._meta = data.synthetic_request_metadata(self._request)
        proposal = dict(version=data.PROPOSAL, inputDigest=self._meta['inputDigest'], analysis='Own fixture analysis.',
            changes=[dict(path='src/a.js', baseHash=self._meta['selectedFiles'][1]['baseHash'], replacement='const ownValue = 2;\n')])
        response = dict(id='mr8-owned', object='chat.completion', model='deepseek-flash',
            choices=[dict(index=0, finish_reason='stop', message=dict(role='assistant', content=canonical(proposal).decode()))],
            usage=dict(prompt_tokens=10, completion_tokens=2, total_tokens=12))
        model = flow.create_fixed_read_model_for_test(enabled=True, request_hash=self._meta['requestHash'],
            response=b'invalid-own-response' if self._case == 'unknown' else canonical(response), response_gate=self._response_gate)
        context = dict(request=self._request, budget=self._budget, revision=self._binding['revision'], enabled=True)
        self._flow = flow.create_synthetic_read_flow(enabled=True, request=self._request, budget=self._budget,
            model=model, context=context, deadline=self._deadline, expires_at_ms=self._expires, wall=self._wall)

    async def _run(self):
        try:
            await self._flow.run()
            self._operation = self._flow.status()['code']
            self._guard()
            if not self._reason and self._operation == 'preview_verified':
                self._preview_hash = hashlib.sha256(self._flow.preview_bytes()).hexdigest()
        except Exception:
            self.stop('session_work_failed')
        finally:
            # Never cancel the original model task when a wire observer stops.
            # Own held fake responses are released by explicit release/close, or watchdog.
            while True:
                state = await self._flow.aclose(.05)
                if state['cleanup'] != 'pending':
                    self._cleanup_failed |= state['cleanup'] == 'failed'
                    break
                if self._budget.now() >= self._deadline + 1 or self._wall()*1000 >= self._expires + 1000:
                    self.release_for_test()
                await asyncio.sleep(.005)

    def release_for_test(self):
        if self._response_gate is not None:
            self._response_gate.set()

    def status(self):
        self._guard()
        f = self._flow.status() if self._flow else None
        pending = self._task is not None and not self._task.done()
        return dict(stage=self._stage, reason=self._reason or 'none', operation=self._operation, budgetOwnerRef=self._budget_ref,
            priorRequests=self._prior, budget=self._budget.snapshot(), originalBudgetIdentityVerified=self._flow is None or self._flow._budget is self._budget,
            expiresAtMs=self._expires, remainingMs=max(0, int(min(self._deadline-self._budget.now(), self._expires/1000-self._wall())*1000)),
            admitted=self._accepted, sharedLockHeld=self._held, taskPending=pending, closed=self._closed,
            cleanup='failed' if self._cleanup_failed else 'complete' if self._closed else 'pending',
            modelCallsStarted=f['modelCallsStarted'] if f else 0, reservation=f['reservation'] if f else None,
            modelOutcomeUnknown=f['modelOutcomeUnknown'] if f else False, modelClosed=f['modelClosed'] if f else False,
            formatterStarted=f['previewStarted'] if f else False, formatterExited=f['previewExited'] if f else False,
            formatterPid=f['previewPid'] if f else None, formatterExitCode=f['previewExitCode'] if f else None,
            # Bare MR2 exposes this only with an audit owner. Observe the exact
            # privately owned MR2 instance, never default a missing JSON field to True.
            dataReleased=bool(self._flow._released and self._flow._raw == b'' and self._flow._body is None
                              and self._flow._sources == {} and self._flow._preview is None) if f else self._closed,
            previewHash=self._preview_hash,
            auditBound=False, productionReady=False, modelForwardingAllowed=False, goalVerified=False, resumable=False)

    async def close(self):
        if self._closed:
            return self.status()
        self.stop('closed')
        self.release_for_test()
        if self._task is not None:
            await asyncio.wait({self._task}, timeout=3)
            if not self._task.done():
                return self.status()
            try:
                self._task.result()
            except BaseException:
                self._cleanup_failed = True
        elif self._flow is not None:
            self._cleanup_failed |= (await self._flow.aclose(.2))['cleanup'] != 'complete'
        if self._request is not None:
            try:
                data.release_synthetic_request(self._request)
            except data.ModelReadContractError:
                pass
            self._request = None
        if self._cleanup_failed or self._budget.snapshot()['modelCallsOutstanding']:
            return self.status()
        self._budget.finish(COMPLETED if self._operation == 'preview_verified' else CANCELLED)
        if self._held:
            self._lock.release()
            self._held = False
        self._closed = True
        return self.status()

    async def handle(self, frame):
        expected = {'protocol', 'ownerRef', 'runId', 'nonce', 'generation', 'sequence', 'operation', 'payload'}
        if (type(frame) is not dict or set(frame) != expected or frame['protocol'] != PROTOCOL
                or any(frame[k] != self._binding[k] or type(frame[k]) is not type(self._binding[k]) for k in ('ownerRef', 'runId', 'nonce', 'generation'))
                or type(frame['sequence']) is not int or frame['sequence'] != self._sequence + 1 or frame['sequence'] > 64
                or type(frame['operation']) is not str or type(frame['payload']) is not dict):
            self.stop('protocol_invalid')
            raise PrivateReadError('protocol_invalid')
        self._sequence = frame['sequence']
        op, p = frame['operation'], frame['payload']
        self._guard()
        if op in ('state', 'cancel', 'release', 'close') and p:
            self.stop('protocol_invalid')
            raise PrivateReadError('protocol_invalid')
        if op == 'close':
            return dict(ok=True, code='closed', payload=await self.close())
        if op == 'state':
            return dict(ok=True, code='state', payload=self.status())
        if op == 'cancel':
            self.stop()
            return dict(ok=True, code='cancelled', payload=self.status())
        if op == 'release':
            self.release_for_test()
            return dict(ok=True, code='released', payload=self.status())
        if self._reason or self._closed or not self._held:
            return dict(ok=False, code=self._reason or 'session_unavailable', payload=self.status())
        if op == 'consent':
            if (set(p) != {'stage', 'approved', 'requestHash'} or type(p['stage']) is not str or p['stage'] != self._stage
                    or type(p['approved']) is not bool or self._stage not in ('source', 'metadata', 'body', 'forward')
                    or (p['requestHash'] is not None if self._stage != 'forward' else type(p['requestHash']) is not str or p['requestHash'] != self._meta['requestHash'])):
                self.stop('consent_invalid')
            elif not p['approved']:
                self.stop(self._stage + '_denied')
            else:
                if self._stage == 'body':
                    self._prepare()
                self._stage = dict(source='metadata', metadata='body', body='forward', forward='ready')[self._stage]
            payload = self.status()
            if not self._reason and self._stage == 'forward':
                raw = data.synthetic_request_bytes(self._request)
                payload['frozen'] = dict(requestHash=self._meta['requestHash'], inputDigest=self._meta['inputDigest'],
                    rawBase64=base64.b64encode(raw).decode('ascii'), selectedFiles=self._meta['selectedFiles'])
            return dict(ok=not self._reason, code=self._reason or 'consent_recorded', payload=payload)
        if op == 'dispatch':
            if set(p) != {'requestHash'} or type(p['requestHash']) is not str or not self._meta or p['requestHash'] != self._meta['requestHash'] or self._stage != 'ready' or self._task is not None:
                self.stop('dispatch_denied')
                return dict(ok=False, code=self._reason, payload=self.status())
            self._stage = 'running'
            self._task = asyncio.create_task(self._run())
            await asyncio.sleep(0)
            return dict(ok=True, code='accepted', payload=self.status())
        self.stop('protocol_invalid')
        raise PrivateReadError('protocol_invalid')
