"""MR5 fixed OWN Windows audit child. Never a production parent or model port."""
import asyncio
import importlib
import json
import math
import os
from pathlib import Path
import queue
import re
import secrets
import subprocess
import sys
import tempfile
import threading
import time
import weakref

from . import model_read_audit as audit

ROOT = Path(__file__).resolve().parents[2]
PROTOCOL, LOG_VERSION = 'mr5-owned-audit-pipe-v1', 'mr5-windows-log-v1'
PINS = {
    'project_read_copy_audit': '5f3dbb407233fc546b904168e69fecbc1bc3efc02524f2820ac926d3f6992373',
    'local_agent_audit_windows': '6d7583b48662a5163969640ad24b860d036e4a7a3e2d6777e809453ed083101d',
    'project_read_process': 'eb785be4f30abbb14f3381211f6373a90f35d6b7ddd7173096dd186ea5ef819f'}
FAULTS = frozenset(('none', 'short_write', 'flush', 'readback', 'after_write', 'wrong_ack', 'close_ack_missing', 'close_fail', 'exit_before_close'))
_SINKS = weakref.WeakSet()


def verify_storage_sources():
    for name, expected in PINS.items():
        p = ROOT/'engine/core'/f'{name}.py'
        before = p.lstat()
        if p.is_symlink() or p.resolve() != p or before.st_nlink != 1 or before.st_size > 1048576:
            audit.fail()
        with p.open('rb') as stream:
            data = stream.read(1048577)
            after = os.fstat(stream.fileno())
        if (before.st_ino, before.st_dev, before.st_size, before.st_mtime_ns) != (after.st_ino, after.st_dev, after.st_size, after.st_mtime_ns) or audit.digest(data) != expected:
            audit.fail()
    return True


def decode_frame(raw):
    if type(raw) is not bytes or not 1 <= len(raw) <= 8192 or not raw.endswith(b'\n'):
        audit.fail()
    try:
        value = json.loads(raw)
        if audit.canonical(value)+b'\n' != raw:
            audit.fail()
        return value
    except (ValueError, UnicodeError, RecursionError):
        audit.fail()


def installed_base_python():
    # Same installed runtime as the project venv, without the Windows redirector
    # that would make Popen.pid and the actual worker/parent identity differ.
    with (ROOT/'engine/.venv/pyvenv.cfg').open('rb') as stream:
        raw = stream.read(4097)
    if len(raw) > 4096:
        audit.fail()
    homes = re.findall(r'^home = (.+)\r?$', raw.decode('utf-8'), re.MULTILINE)
    if len(homes) != 1:
        audit.fail()
    expected = (Path(homes[0].strip())/'python.exe').resolve()
    actual = Path(sys._base_executable).resolve()
    if expected != actual or not actual.is_file():
        audit.fail()
    return actual


def capture_owned_store(*, enabled=False, host_path=None, fault='none'):
    """Child-private factory. Fixed cache stage only, never arbitrary user roots."""
    if type(enabled) is not bool:
        audit.fail()
    if not enabled:
        return None
    if os.name != 'nt' or type(host_path) is not str or type(fault) is not str or fault not in FAULTS:
        audit.fail()
    p = Path(host_path)
    if p.parent != ROOT/'.runtime-cache' or not re.fullmatch(r'mr5-audit-owned-[A-Za-z0-9_-]+', p.name):
        audit.fail()
    verify_storage_sources()
    storage = importlib.import_module('.project_read_copy_audit', __package__)

    class Store(storage._Store):
        _validator = staticmethod(audit.validate_record)
        _audit_version = LOG_VERSION

        def append(self, raw):
            line = audit.log_line(raw, self._data, LOG_VERSION)
            before = self._data
            ack = super().append(raw)
            if (ack != dict(version='local-copy-parent-ack-v1', runId=raw['runId'], sequence=raw['sequence'], digest=audit.digest(audit.canonical(raw)))
                    or self._data != before+line):
                self._failed = True
                audit.fail()
            return dict(version=audit.ACK_VERSION, runId=raw['runId'], sequence=raw['sequence'], digest=ack['digest'])

    store = storage._capture(True, host_path, Store)
    native = store._native

    class FaultNative:
        """Explicit own-worker fault injection, never a real OS failure claim."""
        fired = False

        def __getattr__(self, key):
            return getattr(native, key)

        def write(self, handle, data):
            if fault == 'short_write' and not self.fired:
                self.fired = True
                return native.write(handle, data[:-1])
            return native.write(handle, data)

        def flush(self, handle):
            if fault == 'flush' and not self.fired:
                self.fired = True
                audit.fail()
            return native.flush(handle)

        def readback(self, handle, size):
            data = native.readback(handle, size)
            if fault == 'readback' and not self.fired:
                self.fired = True
                return bytes([data[0] ^ 1])+data[1:]
            return data

        def close(self, handle):
            if fault == 'close_fail':
                return False
            return native.close(handle)

    if fault in ('short_write', 'flush', 'readback', 'close_fail'):
        proxy = FaultNative()
        store._native = proxy
        # Leases own the actual close port. Do not retry a failed numeric handle.
        store._root.native = proxy
        original = store.append

        def append(raw):
            try:
                return original(raw)
            finally:
                if store._file is not None:
                    store._file.native = proxy
        store.append = append
    return store


def run_owned_worker():
    if sys.argv[1:] != ['--mr5-owned-audit'] or os.name != 'nt':
        return 2
    frames, ended, alive = queue.Queue(maxsize=2), threading.Event(), threading.Event()
    alive.set()
    store, nonce, run_id, sequence, end, watcher = None, None, None, -1, time.monotonic()+4, None
    fault = 'none'

    def ingest():
        try:
            while True:
                raw = sys.stdin.buffer.readline(8193)
                if not raw:
                    break
                frames.put_nowait(decode_frame(raw))
        except Exception:
            pass
        finally:
            ended.set()

    threading.Thread(target=ingest, daemon=True).start()
    try:
        while True:
            try:
                msg = frames.get(timeout=.02)
            except queue.Empty:
                if ended.is_set() or time.monotonic() > end+1:
                    return 2
                continue
            if (type(msg) is not dict or set(msg) != {'protocol', 'nonce', 'requestId', 'sequence', 'op', 'value'}
                    or msg['protocol'] != PROTOCOL or type(msg['sequence']) is not int or msg['sequence'] != sequence+1
                    or not 0 <= msg['sequence'] <= 17 or type(msg['requestId']) is not str or not re.fullmatch('[a-f0-9]{48}', msg['requestId'])):
                return 2
            sequence = msg['sequence']
            ack, ok, code, stop = None, False, 'audit_failed', False
            try:
                if nonce is None:
                    value = msg['value']
                    if (msg['op'] != 'init' or type(msg['nonce']) is not str or not re.fullmatch('[a-f0-9]{48}', msg['nonce'])
                            or type(value) is not dict or set(value) != {'hostPath', 'ownerPid', 'runId', 'remainingMs', 'endMono', 'expiresAtMs', 'fault'}
                            or type(value['ownerPid']) is not int or value['ownerPid'] != os.getppid()
                            or type(value['remainingMs']) is not int or not 0 < value['remainingMs'] <= 120000
                            or type(value['endMono']) not in (int, float) or not math.isfinite(value['endMono'])
                            or not time.monotonic() < value['endMono'] <= time.monotonic()+120
                            or type(value['expiresAtMs']) is not int or not 0 < value['expiresAtMs']-time.time_ns()//1000000 <= 120000
                            or type(value['runId']) is not str or not re.fullmatch('[a-f0-9]{48}', value['runId']) or value['fault'] not in FAULTS):
                        audit.fail()
                    nonce, run_id, fault = msg['nonce'], value['runId'], value['fault']
                    now = time.monotonic()
                    end = min(value['endMono'], now+value['remainingMs']/1000, now+value['expiresAtMs']/1000-time.time())
                    verify_storage_sources()
                    witness = importlib.import_module('.project_read_process', __package__).OwnedExitWitness(value['ownerPid'])

                    def watch():
                        while alive.is_set():
                            if witness.poll() or time.monotonic() > end+1:
                                os._exit(4)
                            time.sleep(.02)

                    watcher = threading.Thread(target=watch, daemon=True)
                    watcher.start()
                    store = capture_owned_store(enabled=True, host_path=value['hostPath'], fault=fault)
                    ok, code = True, 'ready'
                elif msg['nonce'] != nonce:
                    audit.fail()
                elif msg['op'] == 'append':
                    if msg['value'].get('runId') != run_id:
                        audit.fail()
                    stage = msg['value'].get('stage')
                    # Only settlement/stop/close metadata may outlive business end.
                    if time.monotonic() >= end and stage not in ('stop', 'model_settled', 'late_settled', 'work_settled', 'closing'):
                        audit.fail()
                    ack = store.append(msg['value'])
                    if fault == 'after_write':
                        audit.fail()
                    if fault == 'wrong_ack':
                        ack['digest'] = '0'*64
                    ok, code = True, 'committed'
                elif msg['op'] == 'close' and msg['value'] is None:
                    if fault == 'exit_before_close':
                        os._exit(3)
                    ok = store.close()
                    code, stop = 'closed' if ok else 'close_unknown', True
                    if fault == 'close_ack_missing':
                        return 0 if ok else 2
                else:
                    audit.fail()
            except Exception:
                stop = True
            status = store.status() if store is not None else None
            reply = dict(protocol=PROTOCOL, nonce=nonce, requestId=msg['requestId'], sequence=sequence, pid=os.getpid(),
                         ok=ok, code=code, ack=ack if ok else None, status=status)
            sys.stdout.buffer.write(audit.canonical(reply)+b'\n')
            sys.stdout.buffer.flush()
            if stop:
                return 0 if ok else 2
    finally:
        if store is not None:
            store.close()
        alive.clear()
        if watcher is not None:
            watcher.join(.1)


def is_owned_native_sink(value):
    return type(value) is OwnedWindowsAuditSinkForTest and value in _SINKS


class OwnedWindowsAuditSinkForTest:
    def __init__(self, owner, run_id, fault):
        if os.name != 'nt' or type(fault) is not str or fault not in FAULTS:
            audit.fail()
        self._owner, self._run, self._fault = owner, run_id, fault
        self._issuer, self.claimed, self.started = None, False, False
        self.data, self.records, self.pending = b'', 0, 0
        self.closed = self.close_failed = self.failed = False
        self._stage, self._process, self._witness = None, None, None
        self._nonce, self._sequence, self._native = secrets.token_hex(24), -1, None
        self._out, self._out_end, self._err_end = queue.Queue(maxsize=2), threading.Event(), threading.Event()
        self._threads, self._close_task = [], None
        self._close_ack, self._exited, self._forced = False, False, False
        self._reader_failed, self._stderr_bytes = False, 0
        self._phase, self._reply_code = 'not_started', 'none'

    def _capture_remaining(self):
        self._owner._guard()
        left = min(self._owner._deadline-self._owner._budget.now(), self._owner._expires/1000-self._owner._wall())
        if left <= 0:
            audit.fail()
        return left

    def _reader(self, port, output):
        try:
            if output:
                while True:
                    raw = port.readline(8193)
                    if not raw:
                        break
                    self._out.put_nowait(decode_frame(raw))
            else:
                while True:
                    chunk = port.read(1024)
                    if not chunk:
                        break
                    self._stderr_bytes += len(chunk)
                    if self._stderr_bytes > 8192:
                        audit.fail()
        except Exception:
            self._reader_failed = self.failed = True
        finally:
            (self._out_end if output else self._err_end).set()

    def _rpc(self, op, value, timeout):
        self._sequence += 1
        request_id = secrets.token_hex(24)
        packet = dict(protocol=PROTOCOL, nonce=self._nonce, requestId=request_id, sequence=self._sequence, op=op, value=value)
        raw = audit.canonical(packet)+b'\n'
        if len(raw) > 8192 or self._process is None or self._process.poll() is not None or self._reader_failed:
            audit.fail()
        self._process.stdin.write(raw)
        self._process.stdin.flush()
        end = time.monotonic()+timeout
        while True:
            try:
                reply = self._out.get(timeout=min(.02, max(.001, end-time.monotonic())))
                break
            except queue.Empty:
                if time.monotonic() >= end or self._out_end.is_set() or self._reader_failed:
                    audit.fail()
        if (type(reply) is not dict or set(reply) != {'protocol', 'nonce', 'requestId', 'sequence', 'pid', 'ok', 'code', 'ack', 'status'}
                or any(reply[k] != packet[k] for k in ('protocol', 'nonce', 'requestId', 'sequence'))
                or type(reply['sequence']) is not int or type(reply['pid']) is not int or reply['pid'] != self._process.pid or type(reply['ok']) is not bool):
            audit.fail()
        self._reply_code = reply['code'] if reply['code'] in ('ready', 'committed', 'closed', 'close_unknown', 'audit_failed') else 'invalid'
        state = reply['status']
        if (type(state) is not dict or set(state) != {'records', 'committedBytes', 'sha256', 'failed', 'closed', 'terminal', 'ownedHandles', 'cleanup', 'capacity', 'productionReady'}
                or type(state['records']) is not int or not 0 <= state['records'] <= 16
                or type(state['committedBytes']) is not int or not 0 <= state['committedBytes'] <= 16384
                or state['capacity'] != 94208 or state['productionReady'] is not False
                or not audit._hash(state['sha256']) or type(state['ownedHandles']) is not int or not 0 <= state['ownedHandles'] <= 64
                or any(type(state[k]) is not bool for k in ('failed', 'closed', 'terminal'))
                or state['cleanup'] not in ('pending', 'complete', 'unknown')):
            audit.fail()
        self._native = state
        if not reply['ok']:
            audit.fail()
        return reply

    async def _start(self):
        if self.started:
            return
        self._phase = 'source_check'
        remaining = self._capture_remaining()
        verify_storage_sources()
        cache = ROOT/'.runtime-cache'
        cache.mkdir(exist_ok=True)
        if cache.is_symlink() or cache.resolve() != cache:
            audit.fail()
        self._stage = Path(tempfile.mkdtemp(prefix='mr5-audit-owned-', dir=cache))
        self._phase = 'spawn'
        self._capture_remaining()
        self._process = subprocess.Popen([str(installed_base_python()), '-I', '-S', '-B',
            str(ROOT/'scripts/fixtures/model-read-audit-worker.py'), '--mr5-owned-audit'], cwd=ROOT,
            env={'SystemRoot': os.environ.get('SystemRoot', ''), 'PYTHONUTF8': '1'}, creationflags=subprocess.CREATE_NO_WINDOW,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.started = True
        self._phase = 'witness'
        self._witness = importlib.import_module('.project_read_process', __package__).OwnedExitWitness(self._process.pid)
        for port, output in ((self._process.stdout, True), (self._process.stderr, False)):
            t = threading.Thread(target=self._reader, args=(port, output), daemon=True)
            self._threads.append(t)
            t.start()
        remaining = min(remaining, self._capture_remaining())
        self._phase = 'init'
        r = await asyncio.to_thread(self._rpc, 'init', dict(hostPath=str(self._stage), ownerPid=os.getpid(), runId=self._run,
            remainingMs=max(1, int(remaining*1000)), endMono=self._owner._deadline,
            expiresAtMs=self._owner._expires, fault=self._fault), min(2., remaining))
        if (r['code'] != 'ready' or r['ack'] is not None or self._native['records'] or self._native['committedBytes']
                or self._native['sha256'] != audit.digest(b'') or self._native['failed'] or self._native['closed']
                or self._native['terminal'] or self._native['ownedHandles'] != 1):
            audit.fail()
        self._phase = 'ready'

    async def commit(self, row):
        if type(row) is not audit._Row:
            audit.fail()
        entry = audit._ROWS.get(row)
        if entry is None or entry['issuer'] is not self._issuer or self.closed or self.pending or self.failed:
            audit.fail()
        record, line = entry['record'], entry['line']
        if record['runId'] != self._run or record['sequence'] != self.records+1 or line != audit.log_line(record, self.data, LOG_VERSION):
            audit.fail()
        self.pending += 1
        try:
            await self._start()
            self._phase = 'append'
            remaining = 2. if record['stage'] in ('stop', 'model_settled', 'late_settled', 'work_settled', 'closing') else min(2., self._capture_remaining())
            r = await asyncio.to_thread(self._rpc, 'append', record, remaining)
            expected = self.data+line
            if (r['code'] != 'committed' or self._native['failed'] or self._native['closed']
                    or self._native['records'] != self.records+1 or self._native['committedBytes'] != len(expected)
                    or self._native['sha256'] != audit.digest(expected)
                    or type(r['ack']) is not dict or type(r['ack'].get('sequence')) is not int
                    or r['ack'] != dict(version=audit.ACK_VERSION, runId=self._run, sequence=record['sequence'], digest=audit.digest(audit.canonical(record)))):
                audit.fail()
            self.data, self.records = expected, self.records+1
            self._phase = 'committed'
            ack = audit._Ack()
            audit._ACKS[ack] = dict(version=audit.ACK_VERSION, sink=self, issuer=self._issuer, row=row,
                runId=self._run, sequence=record['sequence'], digest=audit.digest(audit.canonical(record)))
            return ack
        except BaseException:
            self.failed = True
            raise
        finally:
            self.pending -= 1

    def _close(self):
        if self._process is None:
            return True
        try:
            if self._process.poll() is None and not self.failed:
                r = self._rpc('close', None, 1.)
                self._close_ack = (r['code'] == 'closed' and r['ack'] is None and self._native['closed']
                    and self._native['cleanup'] == 'complete' and self._native['ownedHandles'] == 0
                    and (not self.records or self._native['terminal'])
                    and self._native['records'] == self.records and self._native['committedBytes'] == len(self.data)
                    and self._native['sha256'] == audit.digest(self.data))
                if not self._close_ack:
                    audit.fail()
            else:
                self.failed = True
        except Exception:
            self.failed = True
        finally:
            try:
                self._process.stdin.close()
                try:
                    self._process.wait(timeout=1.)
                except subprocess.TimeoutExpired:
                    self._forced = self.failed = True
                    self._process.kill()
                    self._process.wait(timeout=1.)
                for thread in self._threads:
                    thread.join(.2)
                self._exited = (self._witness is not None and self._witness.poll() and self._out_end.is_set()
                    and self._err_end.is_set() and all(not t.is_alive() for t in self._threads))
                if self._process.returncode != 0 or not self._close_ack or self._reader_failed or self._stderr_bytes or not self._out.empty():
                    self.failed = True
                self._process.stdout.close()
                self._process.stderr.close()
            except Exception:
                self.failed = self.close_failed = True
        if not self._exited:
            self.close_failed = True
        return self._exited

    async def aclose(self):
        if self._close_task is None:
            self._close_task = asyncio.create_task(asyncio.to_thread(self._close))
        # A cancelled observer must not cancel a physical close thread.
        self.closed = await asyncio.shield(self._close_task)
        return self.closed

    @property
    def physical_records(self):
        return self._native['records'] if self._native is not None else 0

    def observe_liveness(self):
        if self.started and self._close_task is None and self._process.poll() is not None:
            self.failed = True

    def resource_status(self):
        return dict(phase=self._phase, replyCode=self._reply_code, readerFailed=self._reader_failed, stderrBytes=self._stderr_bytes,
            pid=self._process.pid if self._process else None, exitCode=self._process.returncode if self._process else None,
            processCloseVerified=self._exited, stdoutEnded=self._out_end.is_set(), stderrEnded=self._err_end.is_set(),
            readerThreads=sum(t.is_alive() for t in self._threads), closeAcknowledged=self._close_ack,
            forced=self._forced, native=self._native, readbackVerified=bool(self.records and not self.failed),
            productionReady=False)

    def evidence_for_test(self):
        return dict(stage=str(self._stage.relative_to(ROOT)) if self._stage else None, runId=self._run, **self.resource_status())


def create_native_audited_read_flow_for_test(*, enabled=False, fault='none', **options):
    if type(enabled) is not bool:
        audit.fail()
    if not enabled:
        return None
    if os.name != 'nt' or type(fault) is not str or fault not in FAULTS:
        audit.fail()
    from .model_read_flow import create_synthetic_read_flow
    from .computer_run_budget import ComputerRunBudget
    # This native candidate uses the same Windows/Python monotonic domain,
    # never converts a virtual fixture clock into a new business deadline.
    if (type(options.get('budget')) is not ComputerRunBudget or options['budget']._clock is not time.monotonic
            or options.get('wall', time.time) is not time.time):
        audit.fail()
    owner = create_synthetic_read_flow(enabled=True, **options)
    sink = OwnedWindowsAuditSinkForTest(owner, secrets.token_hex(24), fault)
    _SINKS.add(sink)
    gate = audit.MemoryReadAuditForTest(sink=sink, run_id=sink._run, request_hash=owner._meta['requestHash'], input_digest=owner._meta['inputDigest'])
    gate.bind(owner, owner._request, owner._budget, owner._meta)
    owner._audit = gate
    return owner
