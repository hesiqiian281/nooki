"""MR2 one-shot OWN MEMORY / FIXED FAKE model flow. Never a production Agent.

Only a fixed own Node formatter can run, never supplied code or commands.
The original ComputerRunBudget is partial accounting, NOT provider metering.
"""
import asyncio
import hashlib
import json
import math
import os
from pathlib import Path
import re
import subprocess
import threading
import time
import weakref

from . import model_read_contract as contract
from . import llm_deepseek_text as codec
from .computer_run_budget import ComputerRunBudget, ComputerBudgetExceeded, RUNNING

ROOT = Path(__file__).resolve().parents[2]
NODE = 'D:/chengku2/node/node.exe'
WORKER = ROOT/'scripts/fixtures/model-read-preview-worker.cjs'
VERSION = 'mr2-synthetic-read-flow-v1'
_OWNERS = weakref.WeakKeyDictionary()
_REQUEST_OWNERS = weakref.WeakKeyDictionary()
_LOCK = threading.Lock()
_CODES = frozenset(('flow_invalid', 'already_used', 'cancelled', 'closed', 'expired', 'clock_invalid',
                    'context_changed', 'budget_exhausted', 'parent_stopped', 'model_failed',
                    'response_unproven', 'response_truncated', 'proposal_invalid', 'preview_failed',
                    'cleanup_failed', 'audit_failed', 'preview_verified', 'analysis_verified', 'not_started'))


class ModelReadFlowError(ValueError):
    def __init__(self, code):
        self.code = code if code in _CODES else 'flow_invalid'
        super().__init__(self.code)


def _fail(code):
    raise ModelReadFlowError(code) from None


def _enabled(enabled):
    if type(enabled) is not bool:
        _fail('flow_invalid')
    return enabled


class FixedReadModelForTest:
    """Frozen response plus optional own Event gates; no arbitrary callback/HTTP."""
    def __init__(self, *, request_hash, response, response_gate=None, close_gate=None, fault='none'):
        if (type(request_hash) is not str or not re.fullmatch('[a-f0-9]{64}', request_hash)
                or type(response) is not bytes or len(response) > codec.MAX_RESPONSE_BYTES
                or any(g is not None and type(g) is not asyncio.Event for g in (response_gate, close_gate))
                or fault not in ('none', 'exchange', 'close')):
            _fail('flow_invalid')
        self._hash, self._response, self._gate, self._close_gate, self._fault = request_hash, response, response_gate, close_gate, fault
        self.calls = self.closes = 0
        self.claimed = self.closed = False
        self.started = asyncio.Event()
        self.close_started = asyncio.Event()

    async def exchange(self, raw):
        if self.calls or self.closed or hashlib.sha256(raw).hexdigest() != self._hash:
            _fail('model_failed')
        self.calls += 1
        self.started.set()
        if self._gate is not None:
            await self._gate.wait()
        if self._fault == 'exchange':
            _fail('model_failed')
        return self._response

    async def aclose(self):
        self.closes += 1
        self.close_started.set()
        if self._close_gate is not None:
            await self._close_gate.wait()
        if self._fault == 'close':
            _fail('cleanup_failed')
        self.closed = True
        self._response = b''


def create_fixed_read_model_for_test(*, enabled=False, **options):
    return FixedReadModelForTest(**options) if _enabled(enabled) else None


def create_synthetic_read_flow(*, enabled=False, **options):
    return SyntheticReadFlowForTest(**options) if _enabled(enabled) else None


class SyntheticReadFlowForTest:
    def __init__(self, *, request, budget, model, context, deadline, expires_at_ms, wall=time.time, _audit=None):
        try:
            meta = contract.synthetic_request_metadata(request)
            raw = contract.synthetic_request_bytes(request)
        except contract.ModelReadContractError:
            _fail('flow_invalid')
        body = json.loads(raw)
        if (type(budget) is not ComputerRunBudget or type(model) is not FixedReadModelForTest
                or type(context) is not dict or set(context) != {'request', 'budget', 'revision', 'enabled'}
                or context['request'] is not request or context['budget'] is not budget or context['enabled'] is not True
                or type(context['revision']) is not str or not re.fullmatch('[A-Za-z0-9._:-]{1,64}', context['revision'])
                or not callable(wall) or type(deadline) not in (int, float) or not math.isfinite(deadline)
                or type(expires_at_ms) is not int or not 1 <= expires_at_ms <= 9007199254740991
                or budget.max_output_tokens != body['max_tokens'] or model._hash != meta['requestHash']
                or budget.outcome != RUNNING or budget.snapshot()['modelCallsOutstanding']):
            _fail('flow_invalid')
        now, epoch = budget.now(), wall()
        if (not self._finite(now, epoch) or not now < deadline <= now+120
                or not epoch*1000 < expires_at_ms <= epoch*1000+120000):
            _fail('flow_invalid')
        budget.check_tokens()
        self._request, self._raw, self._body, self._meta = request, raw, body, meta
        self._sources = {f['path']: f['content'] for f in json.loads(body['messages'][1]['content'])['files']}
        self._budget, self._model, self._context, self._revision = budget, model, context, context['revision']
        self._limits = (budget.max_requests, budget.max_output_tokens, budget.reported_total_limit)
        self._expected_requests, self._prior_requests = budget.requests, budget.requests
        self._deadline, self._expires, self._wall, self._mono, self._epoch = deadline, expires_at_ms, wall, now, epoch
        self._used = self._cancelled = self._closing = self._released = self._cleanup_failed = False
        self._jobs, self._preview, self._preview_fact = set(), None, False
        self._code, self._phase = 'not_started', 'idle'
        self._reservation = None
        self._usage_observed = self._unknown = False
        self._model_error = None
        self._proposal_error = None
        self._preview_started = self._preview_exited = self._preview_forced = False
        self._preview_pid = self._preview_exit = None
        self._changed_files, self._preview_hash = 0, None
        self._audit, self._audit_close_task = _audit, None
        if _audit is not None:
            from .model_read_audit import MemoryReadAuditForTest
            if type(_audit) is not MemoryReadAuditForTest:
                _fail('flow_invalid')
        with _LOCK:
            if budget in _OWNERS or request in _REQUEST_OWNERS or model.claimed:
                _fail('already_used')
            if _audit is not None:
                _audit.bind(self, request, budget, meta)
            _OWNERS[budget] = object()
            _REQUEST_OWNERS[request] = object()
            model.claimed = True

    @staticmethod
    def _finite(*values):
        return all(type(v) in (int, float) and math.isfinite(v) for v in values)

    def _guard(self):
        if self._audit is not None and self._audit.status()['failed']:
            _fail('audit_failed')
        if self._cleanup_failed:
            _fail('cleanup_failed')
        if self._closing:
            _fail('closed')
        if self._cancelled:
            _fail('cancelled')
        a, b = self._budget.now(), self._wall()
        if not self._finite(a, b) or a < self._mono or b < self._epoch:
            _fail('clock_invalid')
        self._mono, self._epoch = a, b
        if a >= self._deadline or b*1000 >= self._expires:
            _fail('expired')
        c = self._context
        if (type(c) is not dict or set(c) != {'request', 'budget', 'revision', 'enabled'}
                or c['request'] is not self._request or c['budget'] is not self._budget
                or c['enabled'] is not True or c['revision'] != self._revision
                or self._budget.requests != self._expected_requests
                or self._limits != (self._budget.max_requests, self._budget.max_output_tokens, self._budget.reported_total_limit)):
            _fail('context_changed')
        try:
            if contract.synthetic_request_metadata(self._request) != self._meta:
                _fail('context_changed')
        except contract.ModelReadContractError:
            _fail('context_changed')
        if self._budget.outcome != RUNNING:
            _fail('parent_stopped')
        self._budget.check_tokens()

    def _job(self, coroutine):
        try:
            task = asyncio.create_task(coroutine)
        except BaseException:
            coroutine.close()
            raise
        self._jobs.add(task)
        def done(t):
            self._jobs.discard(t)
            try:
                t.exception()
            except BaseException:
                pass
        task.add_done_callback(done)
        return task

    async def _wait(self, task):
        while not task.done():
            self._guard()
            await asyncio.wait({task}, timeout=.01)
        self._guard()
        return task.result()

    async def _audit_event(self, stage, facts):
        if self._audit is not None:
            from .model_read_audit import ReadAuditError
            try:
                await self._wait(self._job(self._audit.emit(stage, facts)))
            except ReadAuditError:
                _fail('audit_failed')

    async def _invoke_model(self, number):
        try:
            self._guard()
            self._budget.require_receipt(number)
            raw = await self._model.exchange(self._raw)
            value = codec.decode_text_response(enabled=True, request=self._raw, response=raw, status_code=200)
            self._budget.report_usage(number, value['usage'])  # late receipt stays on ORIGINAL reservation
            self._usage_observed = True
            return value
        except codec.DeepSeekTextError:
            self._unknown, self._model_error = True, 'response_unproven'
            raise
        except BaseException:
            self._unknown = self._model.calls > 0
            self._model_error = 'model_failed'
            raise
        finally:
            try:
                await self._model.aclose()
            except BaseException:
                self._cleanup_failed = True
                raise
            finally:
                self._budget.complete_request(number)
                if self._audit is not None:
                    from .model_read_audit import ReadAuditError
                    try:
                        await self._audit.model_settled(number, self.status())
                    except ReadAuditError:
                        _fail('audit_failed')

    def _preview_work(self, packet, timeout):
        self._guard()  # also recheck AFTER thread scheduling, before actual process creation
        timeout = min(timeout, self._deadline-self._budget.now(), self._expires/1000-self._wall())
        if timeout <= 0:
            _fail('expired')
        raw = json.dumps(packet, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')
        if len(raw) > 262144:
            _fail('preview_failed')
        process = None
        try:
            process = subprocess.Popen([NODE, str(WORKER), '--mr2-synthetic-preview'], cwd=ROOT,
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                env={'SystemRoot': os.environ.get('SystemRoot', '')}, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            self._preview_pid, self._preview_started = process.pid, True
            try:
                output, error = process.communicate(raw, timeout=timeout)
            except subprocess.TimeoutExpired:
                self._preview_forced = True
                process.kill()
                process.communicate()
                _fail('preview_failed')
            if process.returncode != 0 or len(output) > 262144 or error:
                _fail('preview_failed')
            result = json.loads(output.decode('utf-8', 'strict'))
            keys = {'version', 'requestHash', 'inputDigest', 'diff', 'diffSha256', 'changedFiles',
                    'syntheticOnly', 'sourceModified', 'patchExportVerified', 'testsExecuted', 'productionReady'}
            if (type(result) is not dict or set(result) != keys or result['version'] != packet['version']
                    or result['requestHash'] != self._meta['requestHash'] or result['inputDigest'] != self._meta['inputDigest']
                    or type(result['diff']) is not str or not 0 <= result['changedFiles'] <= 4
                    or type(result['changedFiles']) is not int or result['syntheticOnly'] is not True
                    or any(result[k] is not False for k in ('sourceModified', 'patchExportVerified', 'testsExecuted', 'productionReady'))
                    or hashlib.sha256(result['diff'].encode('utf-8')).hexdigest() != result['diffSha256']):
                _fail('preview_failed')
            return bytes(output), result['diffSha256'], result['changedFiles']
        finally:
            if process is not None:
                try:
                    if process.poll() is None:
                        self._preview_forced = True
                        process.kill()
                    process.wait()
                    self._preview_exit = process.returncode
                    self._preview_exited = process.returncode is not None
                    for port in (process.stdin, process.stdout, process.stderr):
                        port.close()
                except BaseException:
                    self._cleanup_failed = True

    async def run(self):
        if self._used:
            _fail('already_used')
        self._used, self._phase = True, 'running'
        try:
            self._guard()
            await self._audit_event('accepted', dict(syntheticOnly=True))
            await self._audit_event('request_frozen', dict(contextHash=hashlib.sha256(self._revision.encode()).hexdigest(),
                expiresAtMs=self._expires, maxOutputTokens=self._budget.max_output_tokens))
            self._reservation = self._budget.reserve(self._body['messages'], semantic=True)
            self._expected_requests = self._budget.requests
            self._phase = 'model_wait'
            try:
                await self._audit_event('attempt_reserved', dict(reservation=self._reservation,
                    priorRequests=self._prior_requests, requestsReserved=self._expected_requests))
                await self._audit_event('dispatch_intent', dict(reservation=self._reservation))
                self._guard()
                task = self._job(self._invoke_model(self._reservation))
            except BaseException:
                self._budget.complete_request(self._reservation)
                raise
            value = await self._wait(task)
            if value['truncated']:
                _fail('response_truncated')
            validated = contract.validate_synthetic_proposal(enabled=True, request=self._request,
                request_hash=self._meta['requestHash'], response=value['content'].encode('utf-8'))
            changes = json.loads(validated)['changes']
            await self._audit_event('proposal_validated', dict(proposalHash=hashlib.sha256(validated).hexdigest(),
                changedFiles=sum(r['replacement'] != self._sources[r['path']] for r in changes)))
            packet = dict(version='mr2-synthetic-preview-v1', requestHash=self._meta['requestHash'],
                inputDigest=self._meta['inputDigest'], files=[dict(path=r['path'], beforeText=self._sources[r['path']],
                    afterText=r['replacement'], baseHash=r['baseHash'], replacementHash=r['replacementHash']) for r in changes])
            self._guard()
            self._phase = 'previewing'
            remaining = min(2., self._deadline-self._budget.now(), self._expires/1000-self._wall())
            if remaining <= 0:
                _fail('expired')
            preview = await self._wait(self._job(asyncio.to_thread(self._preview_work, packet, remaining)))
            await self._audit_event('preview_ready', dict(diffSha256=preview[1], changedFiles=preview[2],
                byteCount=len(preview[0]), formatterExited=self._preview_exited, formatterExitCode=self._preview_exit))
            self._guard()
            self._preview, self._preview_hash, self._changed_files = preview
            self._preview_fact = True
            self._code = 'preview_verified' if self._changed_files else 'analysis_verified'
        except ComputerBudgetExceeded:
            self._code = self._model_error or 'budget_exhausted'
        except ModelReadFlowError as error:
            self._code = error.code
        except contract.ModelReadContractError as error:
            self._proposal_error = error.code
            self._code = 'proposal_invalid'
        except codec.DeepSeekTextError:
            self._code = 'response_unproven'
        except asyncio.CancelledError:
            self.cancel()
            self._code = 'cancelled'
        except Exception:
            self._code = 'cleanup_failed' if self._cleanup_failed else 'preview_failed' if self._phase == 'previewing' else 'model_failed'
        if self._audit is not None and self._code not in ('preview_verified', 'analysis_verified'):
            self._audit.note_stop(self._code)
        self._phase = 'terminal'
        return self.status()

    def cancel(self):
        self._cancelled, self._preview = True, None
        self._code = 'cancelled'
        if self._audit is not None:
            self._audit.note_stop('cancelled')

    def preview_bytes(self):
        try:
            self._guard()
        except ModelReadFlowError as error:
            self._preview = None
            self._code = error.code
            raise
        except BaseException:
            self._preview = None
            raise
        if self._preview is None:
            _fail('preview_failed')
        return self._preview

    def status(self):
        try:
            budget = self._budget.snapshot()
        except Exception:
            budget = {'unavailable': True}
        result = dict(version=VERSION, code=self._code, phase=self._phase, syntheticOnly=True,
            priorRequests=self._prior_requests, reservation=self._reservation, modelCallsStarted=self._model.calls,
            usageObserved=self._usage_observed, modelOutcomeUnknown=self._unknown or bool(self._model.calls and not self._usage_observed),
            modelFailure=self._model_error,
            proposalFailure=self._proposal_error,
            pendingJobs=len(self._jobs), cleanup='failed' if self._cleanup_failed else
                'pending' if self._jobs or self._closing and not self._released else 'complete',
            modelClosed=self._model.closed, previewStarted=self._preview_started, previewPid=self._preview_pid,
            previewExited=self._preview_exited, previewExitCode=self._preview_exit, previewForced=self._preview_forced,
            previewGeneratedFact=self._preview_fact, previewAvailable=self._preview is not None,
            previewSha256=self._preview_hash, changedFiles=self._changed_files, budget=budget,
            syntheticOriginalBudgetBound=True, parentBudgetBound=False, providerAuthenticated=False,
            runtimeAuthorizationIssued=False, trustedInputBoundAvailable=False, globalHardLimitGuaranteed=False,
            modelForwardingAllowed=False, patchExportVerified=False, appliedVerified=False, testsExecuted=False,
            goalVerified=False, productionReady=False)
        if self._audit is not None:
            result['flowCleanup'] = result['cleanup']
            result['dataReleased'] = self._released
            result['audit'] = self._audit.status()
            result['auditClosePending'] = self._audit_close_task is not None and not self._audit_close_task.done()
            if result['cleanup'] != 'failed':
                result['cleanup'] = 'failed' if result['audit']['closeFailed'] else 'pending' if (
                    result['cleanup'] == 'pending' or result['auditClosePending'] or not result['audit']['closed']) else 'complete'
        return result

    async def aclose(self, timeout=.2):
        if type(timeout) not in (int, float) or not math.isfinite(timeout) or not 0 <= timeout <= 1:
            _fail('flow_invalid')
        if self._audit is not None and self._used and self._phase != 'terminal':
            self._audit.note_stop('closed')
            self._code = 'closed'
        self._closing, self._preview = True, None
        if self._jobs:
            await asyncio.wait(set(self._jobs), timeout=timeout)
            await asyncio.sleep(0)
        if not self._jobs and not self._released:
            self._released = True
            try:
                contract.release_synthetic_request(self._request)
            except contract.ModelReadContractError:
                pass
            self._sources, self._raw, self._body = {}, b'', None
            if not self._model.calls:
                self._model.closed = True
                self._model._response = b''
        if self._audit is not None and self._released:
            if self._audit_close_task is None:
                self._audit_close_task = asyncio.create_task(self._audit.finish(self.status(), self._released))
            await asyncio.wait({self._audit_close_task}, timeout=timeout)
            if self._audit_close_task.done():
                try:
                    self._audit_close_task.result()
                except BaseException:
                    self._cleanup_failed = True
        return self.status()
