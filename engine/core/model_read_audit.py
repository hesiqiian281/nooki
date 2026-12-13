"""MR4 OWN MEMORY audit dialect and fixed fault sink. No disk/network/authority."""
import asyncio
import hashlib
import json
import re
import weakref

VERSION, ACK_VERSION, LOG_VERSION = 'mr3-model-read-audit-v1', 'mr3-model-read-ack-v1', 'mr4-memory-log-v1'
MAX_RECORDS, MAX_LINE, MAX_BYTES = 16, 1024, 16384
REASONS = frozenset(('cancelled', 'closed', 'expired', 'clock_invalid', 'context_changed', 'budget_exhausted',
    'parent_stopped', 'model_failed', 'response_unproven', 'response_truncated', 'proposal_invalid',
    'preview_failed', 'cleanup_failed', 'audit_failed', 'flow_invalid'))
OPERATIONS = REASONS | {'not_started', 'preview_verified', 'analysis_verified'}
_ROWS, _ACKS = weakref.WeakKeyDictionary(), weakref.WeakKeyDictionary()


class ReadAuditError(ValueError):
    def __init__(self):
        super().__init__('audit_failed')


def fail():
    raise ReadAuditError() from None


def canonical(value):
    try:
        return json.dumps(value, ensure_ascii=True, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('ascii')
    except (TypeError, ValueError, RecursionError):
        fail()


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def _integer(v, maximum=9007199254740991, minimum=0):
    return type(v) is int and minimum <= v <= maximum


def _hash(v):
    return type(v) is str and re.fullmatch('[a-f0-9]{64}', v) is not None


def validate_record(raw, previous=None, state=None):
    """Pure exact metadata/order validator. State is data, never a permit."""
    if (type(raw) is not dict or set(raw) != {'version', 'runId', 'sequence', 'stage', 'requestHash', 'inputDigest', 'facts'}
            or raw['version'] != VERSION or type(raw['runId']) is not str or not re.fullmatch('[a-f0-9]{48}', raw['runId'])
            or not _integer(raw['sequence'], MAX_RECORDS, 1) or not _hash(raw['requestHash']) or not _hash(raw['inputDigest'])
            or type(raw['facts']) is not dict or type(raw['stage']) is not str):
        fail()
    s = dict(state) if state is not None else dict(phase='new', stopped=False, reservation=None, settled=False, changed=None)
    if previous is None:
        if state is not None or raw['sequence'] != 1 or raw['stage'] != 'accepted':
            fail()
    elif (type(previous) is not dict or state is None or raw['sequence'] != previous['sequence']+1
            or any(raw[k] != previous[k] for k in ('version', 'runId', 'requestHash', 'inputDigest')) or s['phase'] == 'closing'):
        fail()
    f, stage, phase = raw['facts'], raw['stage'], s['phase']
    if stage == 'accepted':
        valid = phase == 'new' and f == {'syntheticOnly': True} and type(f.get('syntheticOnly')) is bool
    elif stage == 'request_frozen':
        valid = (phase == 'accepted' and not s['stopped'] and set(f) == {'contextHash', 'expiresAtMs', 'maxOutputTokens'}
                 and _hash(f['contextHash']) and _integer(f['expiresAtMs'], minimum=1) and _integer(f['maxOutputTokens'], 8192, 1))
    elif stage == 'attempt_reserved':
        valid = (phase == 'request_frozen' and not s['stopped'] and set(f) == {'reservation', 'priorRequests', 'requestsReserved'}
                 and _integer(f['priorRequests']) and _integer(f['reservation'], minimum=1)
                 and type(f['requestsReserved']) is int and f['reservation'] == f['requestsReserved'] == f['priorRequests']+1)
        if valid:
            s['reservation'] = f['reservation']
    elif stage == 'dispatch_intent':
        valid = phase == 'attempt_reserved' and not s['stopped'] and set(f) == {'reservation'} and type(f['reservation']) is int and f['reservation'] == s['reservation']
    elif stage in ('model_settled', 'late_settled'):
        valid = (phase in ('dispatch_intent', 'stop') and not s['settled'] and s['reservation'] is not None
                 and (stage == 'late_settled') == s['stopped']
                 and set(f) == {'reservation', 'started', 'usageState', 'promptTokens', 'completionTokens', 'totalTokensLowerBound', 'modelClosed'}
                 and type(f['reservation']) is int and f['reservation'] == s['reservation']
                 and type(f['started']) is bool and type(f['modelClosed']) is bool and f['usageState'] in ('observed', 'missing')
                 and (not s['stopped'] or f['started'] == s['stopStarted'])
                 and all(v is None or _integer(v) for v in (f['promptTokens'], f['completionTokens'], f['totalTokensLowerBound']))
                 and (f['usageState'] != 'observed' or f['started'] and all(f[k] is not None for k in ('promptTokens', 'completionTokens', 'totalTokensLowerBound'))))
        if valid:
            s['settled'] = True
            s['modelStarted'] = f['started']
    elif stage == 'proposal_validated':
        valid = (phase == 'model_settled' and not s['stopped'] and s.get('usage') == 'observed'
                 and set(f) == {'proposalHash', 'changedFiles'} and _hash(f['proposalHash']) and _integer(f['changedFiles'], 4))
        if valid:
            s['changed'] = f['changedFiles']
    elif stage == 'preview_ready':
        valid = (phase == 'proposal_validated' and not s['stopped'] and set(f) == {'diffSha256', 'changedFiles', 'byteCount', 'formatterExited', 'formatterExitCode'}
                 and _hash(f['diffSha256']) and _integer(f['changedFiles'], 4) and f['changedFiles'] == s['changed']
                 and _integer(f['byteCount'], 262144) and f['formatterExited'] is True and type(f['formatterExitCode']) is int and f['formatterExitCode'] == 0)
        if valid:
            s['preview'] = True
    elif stage == 'stop':
        valid = (phase not in ('new', 'work_settled', 'closing') and not s['stopped'] and set(f) == {'reason', 'started'}
                 and type(f['reason']) is str and f['reason'] in REASONS and type(f['started']) is bool
                 and (not s['settled'] or f['started'] == s['modelStarted']))
        if valid:
            s['stopped'] = True
            s['stopReason'], s['stopStarted'] = f['reason'], f['started']
    elif stage == 'work_settled':
        valid = (phase != 'new' and phase not in ('work_settled', 'closing')
                 and (s['reservation'] is None or s['settled'] or phase in ('attempt_reserved', 'stop') and not s.get('intent', False))
                 and set(f) == {'modelClosed', 'formatterClosed', 'dataReleased', 'pendingJobs'}
                 and all(f[k] is True for k in ('modelClosed', 'formatterClosed', 'dataReleased'))
                 and type(f['pendingJobs']) is int and f['pendingJobs'] == 0)
    elif stage == 'closing':
        valid = (phase == 'work_settled' and set(f) == {'operationCode', 'stopReason', 'modelOutcomeUnknown'}
                 and type(f['operationCode']) is str and f['operationCode'] in OPERATIONS
                 and type(f['stopReason']) is str and f['stopReason'] in REASONS | {'none'}
                 and f['stopReason'] == s.get('stopReason', 'none')
                 and (f['operationCode'] not in ('preview_verified', 'analysis_verified')
                      or s.get('preview') is True and not s['stopped'] and (f['operationCode'] == 'analysis_verified') == (s['changed'] == 0))
                 and type(f['modelOutcomeUnknown']) is bool)
    else:
        valid = False
    if not valid:
        fail()
    if stage == 'dispatch_intent':
        s['intent'] = True
    if stage in ('model_settled', 'late_settled'):
        s['usage'] = f['usageState']
    s['phase'] = stage
    canonical(raw)
    return s


def log_line(record, previous_bytes, log_version=LOG_VERSION):
    if log_version not in (LOG_VERSION, 'mr5-windows-log-v1'):
        fail()
    line = canonical(dict(auditVersion=log_version, previousHash=digest(previous_bytes), record=record))+b'\n'
    if len(line) > MAX_LINE or len(previous_bytes)+len(line) > MAX_BYTES:
        fail()
    return line


class _Row:
    pass


class _Ack:
    pass


class FixedMemoryAuditSinkForTest:
    def __init__(self, *, faults=None, gates=None, close_gate=None, close_fault=False):
        self.faults, self.gates = dict(faults or {}), dict(gates or {})
        allowed = {'reject', 'after_write', 'wrong_digest', 'wrong_sequence', 'wrong_run', 'wrong_issuer', 'sync_true'}
        if (any(type(k) is not str or type(v) is not str or v not in allowed for k, v in self.faults.items())
                or any(type(k) is not str or type(v) is not asyncio.Event for k, v in self.gates.items())
                or close_gate is not None and type(close_gate) is not asyncio.Event or type(close_fault) is not bool):
            fail()
        self.close_gate, self.close_fault = close_gate, close_fault
        self.data, self.records, self.closed, self.close_failed, self.claimed = b'', 0, False, False, False
        self.pending, self.entered, self.close_entered = 0, {}, asyncio.Event()
        self._issuer = None

    async def commit(self, row):
        if type(row) is not _Row:
            fail()
        entry = _ROWS.get(row)
        if entry is None or entry['issuer'] is not self._issuer or self.closed or self.pending:
            fail()
        r, line = entry['record'], entry['line']
        if r['sequence'] != self.records+1 or line != log_line(r, self.data):
            fail()
        self.pending += 1
        try:
            self.entered.setdefault(r['stage'], asyncio.Event()).set()
            if r['stage'] in self.gates:
                await self.gates[r['stage']].wait()
            fault = self.faults.get(r['stage'])
            if fault == 'reject':
                fail()
            self.data += line
            self.records += 1
            if fault == 'after_write':
                fail()
            if fault == 'sync_true':
                return True  # deliberately invalid fake port result
            ack = _Ack()
            _ACKS[ack] = dict(version=ACK_VERSION, sink=self, issuer=entry['issuer'] if fault != 'wrong_issuer' else object(),
                row=row, runId=r['runId'] if fault != 'wrong_run' else '0'*48,
                sequence=r['sequence']+(fault == 'wrong_sequence'), digest=digest(canonical(r)) if fault != 'wrong_digest' else '0'*64)
            return ack
        finally:
            self.pending -= 1

    async def aclose(self):
        self.close_entered.set()
        if self.close_gate is not None:
            await self.close_gate.wait()
        if self.pending or self.close_fault:
            self.close_failed = True
            return False
        self.closed = True
        return True


def create_memory_audit_sink_for_test(*, enabled=False, **options):
    if type(enabled) is not bool:
        fail()
    return FixedMemoryAuditSinkForTest(**options) if enabled else None


def create_memory_read_audit_for_test(*, enabled=False, **options):
    if type(enabled) is not bool:
        fail()
    return MemoryReadAuditForTest(**options) if enabled else None


class MemoryReadAuditForTest:
    def __init__(self, *, sink, run_id, request_hash, input_digest):
        native = False
        if type(sink) is not FixedMemoryAuditSinkForTest:
            from .model_read_native_audit import is_owned_native_sink
            native = is_owned_native_sink(sink)
        if (type(sink) is not FixedMemoryAuditSinkForTest and not native or sink.claimed or type(run_id) is not str
                or not re.fullmatch('[a-f0-9]{48}', run_id) or not _hash(request_hash) or not _hash(input_digest)):
            fail()
        self._native = native
        self._sink, self._run, self._hash, self._input = sink, run_id, request_hash, input_digest
        self._issuer = object()
        sink.claimed, sink._issuer = True, self._issuer
        self._owner, self._request, self._budget = None, None, None
        self._previous, self._state, self._bytes, self._seq = None, None, b'', 0
        self._failed, self._stop, self._closed = False, None, False
        self._lock = asyncio.Lock()

    def bind(self, owner, request, budget, meta):
        if self._owner is not None or meta['requestHash'] != self._hash or meta['inputDigest'] != self._input:
            fail()
        self._owner, self._request, self._budget = owner, request, budget

    def note_stop(self, reason):
        if self._stop is None:
            self._stop = reason if reason in REASONS else 'flow_invalid'

    async def emit(self, stage, facts):
        async with self._lock:
            if self._failed or self._closed or self._owner is None:
                fail()
            try:
                record = json.loads(canonical(dict(version=VERSION, runId=self._run, sequence=self._seq+1,
                    stage=stage, requestHash=self._hash, inputDigest=self._input, facts=facts)))
                state = validate_record(record, self._previous, self._state)
                line = log_line(record, self._bytes, 'mr5-windows-log-v1' if self._native else LOG_VERSION)
                row = _Row()
                _ROWS[row] = dict(issuer=self._issuer, record=record, line=line)
                ack = await self._sink.commit(row)
                proof = _ACKS.pop(ack, None) if type(ack) is _Ack else None
                if (proof is None or proof['version'] != ACK_VERSION or proof['sink'] is not self._sink
                        or proof['issuer'] is not self._issuer or proof['row'] is not row or proof['runId'] != self._run
                        or proof['sequence'] != record['sequence'] or proof['digest'] != digest(canonical(record))):
                    fail()
                self._seq, self._previous, self._state = record['sequence'], record, state
                self._bytes += line
            except BaseException:
                self._failed = True
                raise

    async def ensure_stop(self, started):
        if self._stop and self._seq and not self._failed and not self._state['stopped']:
            await self.emit('stop', dict(reason=self._stop, started=bool(started)))

    async def model_settled(self, number, status):
        await self.ensure_stop(status['modelCallsStarted'])
        b = status['budget']
        await self.emit('late_settled' if self._state and self._state['stopped'] else 'model_settled', dict(
            reservation=number, started=status['modelCallsStarted'] > 0, usageState='observed' if status['usageObserved'] else 'missing',
            promptTokens=b.get('reportedPromptTokens'), completionTokens=b.get('reportedCompletionTokens'),
            totalTokensLowerBound=b.get('reportedTotalTokensLowerBound'), modelClosed=status['modelClosed']))

    async def finish(self, status, data_released):
        try:
            await self.ensure_stop(status['modelCallsStarted'])
            # An acknowledged intent is not proof of a start. Only the original
            # owner, after all jobs settle, may attest this zero-start outcome.
            if (not self._failed and self._state and self._state.get('intent') and not self._state['settled']
                    and not status['modelCallsStarted'] and status['budget'].get('modelCallsOutstanding') == 0):
                await self.model_settled(status['reservation'], status)
            if self._seq and not self._failed and status['modelClosed'] and (not status['previewStarted'] or status['previewExited']) and data_released and status['pendingJobs'] == 0:
                await self.emit('work_settled', dict(modelClosed=True, formatterClosed=True, dataReleased=True, pendingJobs=0))
                await self.emit('closing', dict(operationCode=status['code'], stopReason=self._stop or 'none', modelOutcomeUnknown=status['modelOutcomeUnknown']))
        except Exception:
            self._failed = True
        finally:
            self._closed = await self._sink.aclose()
            if self._native and self._sink.failed:
                self._failed = True

    def status(self):
        if self._native:
            self._sink.observe_liveness()
        result = dict(version=VERSION, storage='owned-windows-test-only' if self._native else 'own-memory-test-only',
            failed=self._failed or self._native and self._sink.failed, stopReason=self._stop or 'none',
            phase=self._state['phase'] if self._state else 'new', acknowledgedRecords=self._seq,
            recordedBytes=len(self._bytes), sha256=digest(self._bytes),
            physicalRecords=self._sink.physical_records if self._native else self._sink.records,
            pending=self._sink.pending > 0, closed=self._closed, closeFailed=self._sink.close_failed,
            terminalAcknowledged=bool(self._state and self._state['phase'] == 'closing'),
            durableAuditVerified=False, nativeWorkerStarted=self._native and self._sink.started, productionReady=False)
        if self._native:
            result['native'] = self._sink.resource_status()
        return result

    def inspect_for_test(self):
        return bytes(self._sink.data)
