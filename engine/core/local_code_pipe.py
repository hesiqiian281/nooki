"""Owned synthetic Node pipe. Fixed script/runtime, no arbitrary execution or production authority."""
import asyncio
import math
import os
import secrets
import time
import re
import threading
import weakref
import sys
from pathlib import Path

from . import local_code_channel as channel
from .computer_run_budget import ComputerRunBudget, ComputerBudgetExceeded, RUNNING

ROOT = Path(__file__).resolve().parents[2]
NODE = Path('D:/chengku2/node/node.exe')
WORKER = ROOT / 'scripts/fixtures/local-code-parent-worker.cjs'
_SOURCE_OWNERS = weakref.WeakKeyDictionary()
_SOURCE_OWNER_LOCK = threading.Lock()


class PipeError(ValueError):
    def __init__(self, code='host_failed'):
        self.code = code if code in {'host_failed', 'cancelled', 'expired', 'parent_invalid', 'already_used', 'host_reply_invalid',
            'scope_changed', 'budget_exhausted', 'parent_stopped', 'source_unavailable', 'audit_failed', 'limit_exhausted'} else 'host_failed'
        super().__init__(self.code)


def _checked_import(reply):
    value = reply['importReceipt']
    keys = {'version', 'captureId', 'manifestId', 'source', 'inventoryComplete', 'snapshotRef', 'files',
            'capturedBytes', 'physicalReadBytes', 'readCalls', 'openAttempts', 'productionReady',
            'userRootAuthorized', 'windowsIsolationProven', 'appliedVerified', 'testsExecuted'}
    if (not channel.exact(value, keys) or value['version'] != 'owned-disk-capture-v1'
            or value['source'] != 'historical-owned-fixture'
            or any(value[k] is not False for k in ('inventoryComplete', 'productionReady', 'userRootAuthorized',
                'windowsIsolationProven', 'appliedVerified', 'testsExecuted'))
            or any(type(value[k]) is not str or not re.fullmatch('[a-f0-9]{48}', value[k]) for k in ('captureId', 'snapshotRef'))
            or type(value['manifestId']) is not str or not re.fullmatch('[a-f0-9]{64}', value['manifestId'])
            or type(value['files']) is not int or not 1 <= value['files'] <= 128
            or type(value['capturedBytes']) is not int or not 0 <= value['capturedBytes'] <= 262144
            or type(value['physicalReadBytes']) is not int or value['physicalReadBytes'] != 2*value['capturedBytes']
            or type(value['readCalls']) is not int or not 0 <= value['readCalls'] <= 524288
            or type(value['openAttempts']) is not int or value['openAttempts'] != value['files']
            or type(reply['descriptor']) is not dict or reply['descriptor'].get('snapshotRef') != value['snapshotRef']
            or reply['descriptor'].get('sourceCapture') != value):
        raise PipeError('host_reply_invalid')
    return channel.decode(channel.encode(value))


def create_synthetic_code_pipe_for_test(*, enabled=False, **ports):
    if type(enabled) is not bool:
        raise PipeError('parent_invalid')
    if any(k in ports for k in ('native_read', 'copy_read', 'copy_selection', 'on_copy_selection')):
        raise PipeError('parent_invalid')
    return SyntheticCodePipeForTest(**ports) if enabled else None


def create_owned_project_read_pipe_for_test(*, enabled=False, **ports):
    if type(enabled) is not bool or any(k in ports for k in ('native_read', 'copy_read', 'copy_selection', 'on_copy_selection')):
        raise PipeError('parent_invalid')
    return SyntheticCodePipeForTest(native_read=True, **ports) if enabled else None


def create_owned_copy_read_pipe_for_test(*, enabled=False, **ports):
    if type(enabled) is not bool or any(k in ports for k in ('native_read', 'copy_read', 'copy_selection', 'on_copy_selection')):
        raise PipeError('parent_invalid')
    return SyntheticCodePipeForTest(native_read=True, copy_read=True, **ports) if enabled else None


def create_owned_copy_selection_pipe_for_test(*, enabled=False, on_copy_selection=None, **ports):
    if type(enabled) is not bool or any(k in ports for k in ('native_read', 'copy_read', 'copy_selection')):
        raise PipeError('parent_invalid')
    return SyntheticCodePipeForTest(native_read=True, copy_read=True, copy_selection=True,
        on_copy_selection=on_copy_selection, **ports) if enabled else None


class SyntheticCodePipeForTest:
    def __init__(self, *, binding, deadline, expires_at_ms, max_actions=30, journal_fault='none', journal_fail_at=1,
                 artifact_fault='none', host_delay_ms=0, source=None, budget=None, current=None, native_read=False, copy_read=False,
                 copy_selection=False, on_copy_selection=None):
        if (not channel.binding(binding) or type(deadline) not in (int, float) or not math.isfinite(deadline)
                or type(expires_at_ms) is not int or not 1 <= expires_at_ms <= 9007199254740991
                or type(max_actions) is not int or not 1 <= max_actions <= 30
                or journal_fault not in ('none', 'short_write', 'readback', 'before_ack', 'close_once', 'after_open')
                or artifact_fault not in ('none', 'before_create', 'short_write', 'bad_readback', 'close_before', 'before_receipt')
                or type(journal_fail_at) is not int or not 1 <= journal_fail_at <= 92
                or type(host_delay_ms) is not int or not 0 <= host_delay_ms <= 100):
            raise PipeError('parent_invalid')
        if type(copy_read) is not bool or copy_read and not native_read:
            raise PipeError('parent_invalid')
        if type(copy_selection) is not bool or copy_selection and (not copy_read or not callable(on_copy_selection)) or not copy_selection and on_copy_selection is not None:
            raise PipeError('parent_invalid')
        self._copy_selection, self._copy_selector, self._selection_used = copy_selection, on_copy_selection, False
        variants = ('normal', 'file-max', 'total-max', 'files-max', 'bad-utf8', 'nul') if copy_read else ('small',)
        native_faults = ('none', 'read_count_unknown', 'close_ack_lost', 'hold_read_ack') + (('capture_reply_lost',) if copy_read else ())
        if type(native_read) is not bool or native_read and (type(source) is not dict or source.get('variant') not in variants
                or source.get('fault') not in native_faults):
            raise PipeError('parent_invalid')
        self._native_read = native_read
        self._copy_read = copy_read
        self._native_witnesses = []
        if source is not None:
            if (not channel.exact(source, {'variant', 'fault', 'readBytes', 'ackDelayMs'})
                    or source['variant'] not in (variants if copy_read else ('workflow', 'small', 'empty', 'bad-utf8', 'nul'))
                    or source['fault'] not in (native_faults if copy_read else ('none', 'read_after_chunk', 'read_count_unknown', 'close_before',
                        'close_ack_lost', 'hold_read_ack', 'cancel_after_chunk', 'after_capture'))
                    or type(source['readBytes']) is not int or not 1 <= source['readBytes'] <= 524288
                    or type(source['ackDelayMs']) is not int or not 0 <= source['ackDelayMs'] <= 100
                    or type(budget) is not ComputerRunBudget or not callable(current)):
                raise PipeError('parent_invalid')
        elif budget is not None or current is not None:
            raise PipeError('parent_invalid')
        self._source = channel.decode(channel.encode(source)) if source is not None else None
        self.source_budget, self._current = budget, current
        self._source_failure = None
        self.bootstrap_actions = 0 if native_read else 2 if source is not None else 1
        self.import_receipt = None
        self.source_progress = None
        self._source_budget_state = ((budget.requests, budget.max_requests, budget.max_output_tokens, budget.reported_total_limit)
                                    if budget is not None else None)
        self._last_source_clock = self._last_source_wall = None
        self.effective_deadline = deadline
        self.effective_expires_at_ms = expires_at_ms
        self.binding = channel.decode(channel.encode(binding))
        self.deadline, self.expires_at_ms = deadline, expires_at_ms
        self._faults = dict(journalFault=journal_fault, journalFailAt=journal_fail_at, artifactFault=artifact_fault, hostDelayMs=host_delay_ms)
        self._actions, self._nonce = max_actions, secrets.token_hex(24)
        self._process = self._close_task = None
        self._used = self._claimed = self._cancelled = self._closing = False
        self._busy = False
        self._sequence, self._requests = 1, set()
        self.descriptor, self.receipt = None, None
        self._failure = None
        self._tasks = set()
        self._starting = False
        self._spawned = asyncio.Event()
        self._start_task = None
        self._spawn_job = None
        self._closed_observed = False
        if source is not None:
            # Identity-only single ownership. No counters, replacement budget,
            # or release/rebind path; the tombstone lives with the original budget.
            with _SOURCE_OWNER_LOCK:
                if budget in _SOURCE_OWNERS:
                    raise PipeError('parent_invalid')
                _SOURCE_OWNERS[budget] = weakref.ref(self)

    def _guard(self):
        if self._source_failure:
            raise PipeError(self._source_failure)
        if self._cancelled:
            raise PipeError('cancelled')
        if self._closing:
            raise PipeError('parent_invalid')
        if time.monotonic() >= self.effective_deadline or time.time()*1000 >= self.effective_expires_at_ms:
            raise PipeError('expired')
        if self._source is not None:
            budget = self.source_budget
            self._check_source_budget()
            mono, wall = budget.now(), time.time()
            if (not all(type(t) in (int, float) and math.isfinite(t) for t in (mono, wall))
                    or self._last_source_clock is not None and (mono < self._last_source_clock or wall < self._last_source_wall)):
                raise PipeError('parent_invalid')
            self._last_source_clock, self._last_source_wall = mono, wall
            if mono >= self.deadline or wall*1000 >= self.expires_at_ms:
                raise PipeError('expired')
            try:
                observed = self._current()
            except Exception:
                raise PipeError('scope_changed') from None
            if not channel.binding(observed) or observed != self.binding:
                raise PipeError('scope_changed')
            after, after_wall = budget.now(), time.time()
            if (type(after) not in (int, float) or not math.isfinite(after) or after < mono or after_wall < wall):
                raise PipeError('parent_invalid')
            self._last_source_clock, self._last_source_wall = after, after_wall
            if after >= self.effective_deadline or after_wall*1000 >= self.effective_expires_at_ms:
                raise PipeError('expired')
            self._check_source_budget()  # source lookup cannot change the original budget behind this check

    def _check_source_budget(self):
        budget = self.source_budget
        if budget.outcome != RUNNING:
            raise PipeError('parent_stopped')
        expected, *limits = self._source_budget_state
        if limits != [budget.max_requests, budget.max_output_tokens, budget.reported_total_limit]:
            raise PipeError('parent_invalid')
        if not self._claimed and (budget.requests != expected or budget.snapshot()['modelCallsOutstanding']):
            raise PipeError('parent_invalid')
        try:
            budget.check_tokens()
        except ComputerBudgetExceeded:
            raise PipeError('budget_exhausted') from None
        if (not self._claimed or self._native_read) and budget.requests >= budget.max_requests:
            raise PipeError('budget_exhausted')

    async def start(self):
        if self._used:
            raise PipeError('already_used')
        self._used = True
        self._starting = True
        self._start_task = asyncio.current_task()
        try:
            return await self._start()
        except asyncio.CancelledError:
            self.cancel()
            raise
        finally:
            self._starting = False
            if self._spawn_job is None or self._spawn_job.done():
                self._spawned.set()

    async def _start(self):
        self._guard()
        issued = time.time_ns()//1000000
        remaining = min(120000, math.floor((self.deadline-time.monotonic())*1000), self.expires_at_ms-issued)
        if remaining < 1:
            raise PipeError('expired')
        effective = min(self.expires_at_ms, issued+remaining)
        if self._source is not None:
            self.effective_deadline = min(self.deadline, time.monotonic()+remaining/1000)
            self.effective_expires_at_ms = effective
        boot = dict(version='synthetic-code-boot-v1', binding=self.binding, nonce=self._nonce, issuedAtMs=issued,
                    parentExpiresAtMs=self.expires_at_ms, expiresAtMs=effective, remainingMs=remaining,
                    maxActions=self._actions, faults=self._faults)
        if self._source is not None:
            boot['version'] = 'synthetic-code-disk-boot-v1'
            boot['source'] = self._source
        if self._native_read:
            boot['version'] = 'owned-copy-read-boot-v1' if self._copy_read else 'owned-project-read-boot-v1'
            if self._copy_selection:
                boot['version'] = 'owned-copy-select-boot-v1'
            boot['python'] = sys._base_executable
        env = {k: os.environ[k] for k in ('SystemRoot', 'TEMP', 'TMP') if k in os.environ}
        async def spawn():
            try:
                worker = ROOT / 'scripts/fixtures/project-read-parent-worker.cjs' if self._native_read else WORKER
                if self._copy_read:
                    worker = ROOT / 'scripts/fixtures/project-read-copy-parent-worker.cjs'
                self._process = await asyncio.create_subprocess_exec(str(NODE), str(worker), '--synthetic-parent-only', cwd=ROOT,
                    env=env, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, limit=65538)
            finally:
                self._spawned.set()
        self._spawn_job = asyncio.create_task(spawn())
        self._spawn_job.add_done_callback(lambda task: task.exception() if not task.cancelled() else None)
        await asyncio.shield(self._spawn_job)
        self._guard()  # closing during spawn cannot publish a new boot/permission window
        self._process.stdin.write(channel.encode(boot)+b'\n')
        await self._process.stdin.drain()
        if self._source is None or self._native_read:
            raw = await self._process.stdout.readline()
        else:
            try:
                while True:
                    reading = asyncio.create_task(self._process.stdout.readline())
                    self._tasks.add(reading)
                    def observed(task):
                        self._tasks.discard(task)
                        if not task.cancelled():
                            task.exception()
                    reading.add_done_callback(observed)
                    while not reading.done():
                        self._guard()
                        await asyncio.wait({reading}, timeout=.005)
                    raw = reading.result()
                    value = channel.decode(raw[:-1]) if raw.endswith(b'\n') else None
                    if type(value) is not dict or value.get('version') != 'synthetic-code-disk-progress-v1':
                        break
                    if (not channel.exact(value, {'version', 'nonce', 'stage', 'readBytes', 'pendingIO'})
                            or self.source_progress is not None or value['nonce'] != self._nonce
                            or value['stage'] != 'read_ack_held' or type(value['readBytes']) is not int
                            or not 1 <= value['readBytes'] <= 524288 or value['pendingIO'] != 1):
                        raise PipeError('host_reply_invalid')
                    self.source_progress = value
            except PipeError as error:
                self._source_failure = error.code
                self.cancel()
                raise
        self._guard()
        try:
            reply = channel.decode(raw[:-1]) if raw.endswith(b'\n') else None
            keys = {'version', 'nonce', 'binding', 'expiresAtMs', 'descriptor', 'actionCount', 'productionReady'}
            if self._source is not None and not self._native_read:
                keys |= {'importReceipt', 'code'}
            if (not channel.exact(reply, keys)
                    or reply['version'] != boot['version'] or reply['nonce'] != self._nonce
                    or reply['binding'] != self.binding or reply['expiresAtMs'] != effective
                    or reply['productionReady'] is not False):
                raise PipeError('host_reply_invalid')
            if self._source is not None and not self._native_read:
                if reply['code'] != 'synthetic_result':
                    if (reply['descriptor'] is not None or reply['importReceipt'] is not None
                            or type(reply['actionCount']) is not int or not 0 <= reply['actionCount'] <= self._actions):
                        raise PipeError('host_reply_invalid')
                    raise PipeError(reply['code'])
                self.import_receipt = _checked_import(reply)
            if reply['actionCount'] != self.bootstrap_actions or type(reply['descriptor']) is not dict:
                raise PipeError('host_reply_invalid')
            self.descriptor = channel.decode(channel.encode(reply['descriptor']))
        except channel.ChannelError:
            raise PipeError('host_reply_invalid') from None
        return self

    def claim(self, binding, deadline, expires_at_ms, *, budget=None):
        self._guard()
        if (self._claimed or self.descriptor is None or self.binding != binding or self.deadline != deadline or self.expires_at_ms != expires_at_ms
                or self._source is not None and budget is not self.source_budget):
            raise PipeError('parent_invalid')
        self._claimed = True
        self._sequence = self.bootstrap_actions

    async def exchange(self, raw):
        self._guard()
        if self._busy or not self._claimed or self._process is None:
            raise PipeError('parent_invalid')
        sent = channel.request(channel.decode(raw))
        if sent['binding'] != self.binding or sent['sequence'] != self._sequence+1 or sent['requestId'] in self._requests:
            raise PipeError('parent_invalid')
        self._sequence = sent['sequence']; self._requests.add(sent['requestId'])
        self._busy = True
        task = asyncio.current_task(); self._tasks.add(task)
        try:
            self._process.stdin.write(raw+b'\n')
            await self._process.stdin.drain()
            if self._native_read:
                while True:
                    reading = asyncio.create_task(self._process.stdout.readline())
                    self._tasks.add(reading)
                    try:
                        while not reading.done():
                            self._guard()
                            await asyncio.wait({reading}, timeout=.005)
                        reply = reading.result()
                    finally:
                        if not reading.done():
                            reading.cancel()
                            await asyncio.gather(reading, return_exceptions=True)
                        self._tasks.discard(reading)
                    value = channel.decode(reply[:-1]) if reply.endswith(b'\n') else None
                    if type(value) is dict and value.get('version') == 'owned-copy-selection-v1':
                        if (not self._copy_selection or self._selection_used or not channel.exact(value,
                                {'version', 'nonce', 'selectionRef', 'rootPath', 'relativeFiles', 'expiresAtMs'})
                                or value['nonce'] != self._nonce or value['expiresAtMs'] != self.effective_expires_at_ms
                                or type(value['selectionRef']) is not str or not re.fullmatch('[a-f0-9]{48}', value['selectionRef'])
                                or type(value['rootPath']) is not str or not 4 <= len(value['rootPath']) <= 2048):
                            raise PipeError('host_reply_invalid')
                        from .project_read_copy_source import selected_copy_files
                        allowed = selected_copy_files(value['relativeFiles'])
                        self._selection_used = True
                        selecting = asyncio.create_task(self._copy_selector(channel.decode(channel.encode(value))))
                        self._tasks.add(selecting)
                        def observed_selection(job):
                            self._tasks.discard(job)
                            if not job.cancelled():
                                job.exception()
                        selecting.add_done_callback(observed_selection)
                        try:
                            while not selecting.done():
                                self._guard()
                                await asyncio.wait({selecting}, timeout=.005)
                            chosen = selecting.result()
                            self._guard()
                        finally:
                            if not selecting.done():
                                selecting.cancel()  # retain in _tasks until actual settlement
                        if channel.exact(chosen, {'cancelled'}) and chosen['cancelled'] is True:
                            result = dict(cancelled=True)
                        elif channel.exact(chosen, {'cancelled', 'relativeFiles'}) and chosen['cancelled'] is False:
                            selected = selected_copy_files(chosen['relativeFiles'])
                            if not set(selected) <= set(allowed):
                                raise PipeError('host_reply_invalid')
                            result = dict(cancelled=False, relativeFiles=list(selected))
                        else:
                            raise PipeError('host_reply_invalid')
                        self._process.stdin.write(channel.encode(dict(version='owned-copy-selection-reply-v1', nonce=self._nonce,
                            selectionRef=value['selectionRef'], result=result))+b'\n')
                        await self._process.stdin.drain()
                        continue
                    if type(value) is dict and value.get('version') == 'project-read-native-pid-v1':
                        if (not channel.exact(value, {'version', 'nonce', 'pid'}) or value['nonce'] != self._nonce
                                or self._native_witnesses):
                            raise PipeError('host_reply_invalid')
                        from .project_read_process import OwnedExitWitness
                        self._native_witnesses.append(OwnedExitWitness(value['pid']))
                        continue
                    break
                self._guard()  # no publication after a late budget/parent change
            else:
                reply = await self._process.stdout.readline()
            if not reply.endswith(b'\n') or len(reply) > channel.MAX_BYTES+1:
                raise PipeError('host_reply_invalid')
            channel.reply(channel.decode(reply[:-1]), sent)
            return reply[:-1]  # late result is still settled; workflow owns publication/cancellation
        except PipeError as error:
            if self._native_read:
                self._source_failure = error.code
                self.cancel()
                raise
            self._failure = 'host_failed'
            raise PipeError() from None
        except Exception:
            self._failure = 'host_failed'
            raise PipeError() from None
        finally:
            self._busy = False; self._tasks.discard(task)

    def cancel(self):
        self._cancelled = True
        if self._process is not None and not self._closing and not self._process.stdin.is_closing():
            try:
                self._process.stdin.write(channel.encode(dict(version='synthetic-code-control-v1', nonce=self._nonce, kind='cancel'))+b'\n')
            except Exception:
                self._failure = 'host_failed'

    async def _close(self):
        if (self._starting or self._spawn_job is not None and not self._spawn_job.done()) and self._process is None:
            await self._spawned.wait()  # actual spawn settlement owns its Process, not a cancellation flag
        if self._process is None:
            self._closed_observed = True
            return
        self._process.stdin.close()
        waiting = asyncio.create_task(self._process.wait())
        await asyncio.wait({waiting}, timeout=.5)
        if not waiting.done():
            try:
                self._process.kill()  # exact owned Process only; wait below is the real exit observation
            except ProcessLookupError:
                pass
        await waiting
        if self._native_read:
            until = time.monotonic() + 1
            while not all(w.poll() for w in self._native_witnesses) and time.monotonic() < until:
                await asyncio.sleep(.005)
            if not all(w.poll() for w in self._native_witnesses):
                self._failure = 'host_failed'
                return
        if self._starting and self._start_task is not None:
            await asyncio.wait({self._start_task}, timeout=.5)
            if self._starting:
                self._failure = 'host_failed'
                return
        if self._tasks:
            await asyncio.wait(set(self._tasks), timeout=.5)
        if self._tasks:
            self._failure = 'host_failed'
            return
        stdout = await self._process.stdout.read(channel.MAX_BYTES+1)
        stderr = await self._process.stderr.read(16385)
        self._closed_observed = True
        try:
            if stdout or len(stderr) > 16384 or self._process.returncode != 0:
                raise PipeError()
            # Worker close diagnostics are regular JSON, not the canonical model channel.
            import json
            receipt = json.loads(stderr.decode('utf-8'))
            if receipt['version'] != 'synthetic-code-close-v1' or (receipt['parent'] is not None and receipt['parent']['cleanup'] != 'complete'):
                raise PipeError()
            self.receipt = receipt
        except Exception:
            self._failure = 'host_failed'

    async def _observe_close(self):
        try:
            await self._close()
        except Exception:
            self._failure = 'host_failed'  # a done failed task is not a native cleanup receipt

    async def aclose(self, timeout=.2):
        if type(timeout) not in (int, float) or not math.isfinite(timeout) or not 0 <= timeout <= 1:
            raise PipeError('parent_invalid')
        self._closing = True
        if self._close_task is None or self._close_task.done() and not self._closed_observed:
            self._close_task = asyncio.create_task(self._observe_close())
        await asyncio.wait({self._close_task}, timeout=timeout)
        return self.status()

    def status(self):
        starting = self._starting or self._spawn_job is not None and not self._spawn_job.done()
        result = dict(started=self._process is not None, starting=starting, claimed=self._claimed, sequence=self._sequence,
            cancelled=self._cancelled, closing=self._closing, outstanding=len(self._tasks),
            cleanup='complete' if self._closed_observed and not starting and not self._tasks else 'pending',
            failed=self._failure is not None, exitCode=self._process.returncode if self._process else None,
            productionReady=False, applicationParentLedgerBound=False,
            ownedDiskSource=self._source is not None, originalModelBudgetBound=self._source is not None,
            sourceFailure=self._source_failure, importReceipt=self.import_receipt, sourceProgress=self.source_progress)
        if self._native_read:
            result['nativeWorkers'] = [dict(pid=w.pid, exited=w.poll()) for w in self._native_witnesses]
        if self._copy_selection:
            result['copySelectionRequested'] = self._selection_used
        return result
