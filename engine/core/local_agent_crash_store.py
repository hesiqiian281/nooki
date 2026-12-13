"""Default-off ordinary-file ports for app-quota-crash-v1 ONLY.

Cooperating Windows writers, original v2 frames and conservative cold replay.
No malicious rollback guarantee, production root, provider or auto-create on
recovery failure. A host must explicitly supply the path and complete policy.
"""
import hashlib
import json
import math
import os
from pathlib import Path
import stat
import struct
import threading
import time
from datetime import date

from .local_agent_append_ledger import (
    MAX_BYTES, MAX_FRAME, MAX_RECORDS, ZERO, _BINDING, _canonical, _pairs,
    _invalid_constant, _id, _int, open_append_ledger,
)

CONTRACT = 'app-quota-crash-v1'
_RETAINED = []  # only failed closes retain their ORIGINAL fd; never auto-takeover


class CrashStoreError(ValueError):
    pass


def contract_status():
    return dict(contract=CONTRACT, ordinaryFileAdapterImplemented=True, coldReplayImplemented=True,
        antiRollbackGuaranteed=False, strongProfileSupported=False, productionReady=False,
        applicationCoverageComplete=False, accountGlobalCoverage=False, formalAgentConnected=False)


def _head(raw):
    """Bounded framing metadata, NOT semantic validation or an external anchor.

    The ORIGINAL ledger._decode validates every transition before open succeeds.
    This weak contract intentionally derives progress from the SAME file.
    """
    offset, sequence, digest, stamp = 0, 0, ZERO, 0
    while offset < len(raw):
        if sequence >= MAX_RECORDS or offset+4 > len(raw):raise ValueError()
        size = struct.unpack('>I', raw[offset:offset+4])[0]
        end = offset+4+size
        if not 1 <= size <= MAX_FRAME or end+32 > len(raw):raise ValueError()
        body = raw[offset+4:end]
        hashed = hashlib.sha256(body).digest()
        event = json.loads(body, object_pairs_hook=_pairs, parse_constant=_invalid_constant)
        if (raw[end:end+32] != hashed or _canonical(event) != body
                or type(event) is not dict or type(event.get('atMs')) is not int
                or not stamp <= event['atMs'] < 9_007_199_254_740_991):raise ValueError()
        stamp, sequence, digest, offset = event['atMs'], sequence+1, hashed.hex(), end+32
    return sequence, digest, stamp


def open_crash_store(*, enabled=False, contract=None, host_path=None, binding=None, mode='recover', clock=time.monotonic):
    if type(enabled) is not bool:raise CrashStoreError('enablement_invalid')
    if not enabled:return None
    if len(_RETAINED) >= 64:raise CrashStoreError('crash_close_capacity')
    store = _Store()
    try:
        store._start(contract, host_path, binding, mode, clock)
        return store
    except Exception:
        reason=store._stage
        store._close_file()
        if not store._closed:_RETAINED.append(store)
        error=CrashStoreError('crash_open_unproven')
        error.reason_code=reason  # finite constructor stage, never raw exception/path/data
        error.cleanup_pending=not store._closed
        raise error from None


class _Store:
    def __init__(self):
        self._fd, self._ledger = None, None
        self._closed, self._close_attempted, self._close_failed = False, False, False
        self._thread, self._pid = threading.get_ident(), os.getpid()
        self._proof, self._store, self._anchor, self._owner, self._boot = (object() for _ in range(5))
        self._sequence, self._digest, self._flushed = 0, ZERO, False
        self._stage, self._mode = 'crash_arguments_invalid', 'unopened'

    def __repr__(self):return '<private crash-only store>'

    def _start(self, contract, host_path, binding, mode, clock):
        if (os.name != 'nt' or type(contract) is not str or contract != CONTRACT
                or type(mode) is not str or mode not in {'create','recover'}
                or type(binding) is not dict or set(binding) != _BINDING or binding.get('revision') != CONTRACT
                or not callable(clock) or not isinstance(host_path,(str,Path))):raise ValueError()
        if (not _id(binding['domainId']) or not _int(binding['epoch'],1)
                or not _int(binding['configuredLimit'],maximum=10**9)
                or not _int(binding['initialUsed'],maximum=10**9)
                or type(binding['usageDay']) is not str
                or date.fromisoformat(binding['usageDay']).isoformat()!=binding['usageDay']):raise ValueError()
        self._path = Path(host_path)
        raw_path = str(self._path)
        if (not self._path.is_absolute() or raw_path.startswith('\\\\')
                or ':' in raw_path[2:] or not self._path.name or self._path.name in {'.','..'}):raise ValueError()
        self._binding, self._mode, self._clock = dict(binding), mode, clock
        self._stage='crash_clock_invalid'
        self._clock_start = self._last_mono = self._sample()
        self._base = 0
        self._stage='crash_path_unproven'
        # Reject ordinary mistakes/aliases; this is NOT a race-free Windows opener.
        for parent in self._path.parents:
            info=parent.lstat()
            if not stat.S_ISDIR(info.st_mode) or getattr(info,'st_file_attributes',0)&0x400:raise ValueError()
        if mode == 'recover':self._path_info()
        flags=os.O_RDWR|os.O_BINARY|os.O_NOINHERIT
        if mode == 'create':flags|=os.O_CREAT|os.O_EXCL
        self._stage='crash_file_open_unavailable'
        self._fd=os.open(self._path,flags,0o600)
        os.set_inheritable(self._fd,False)
        self._file_id=self._identity(os.fstat(self._fd))
        import msvcrt
        self._stage='crash_lock_unavailable'
        os.lseek(self._fd,0,os.SEEK_SET)
        msvcrt.locking(self._fd,msvcrt.LK_NBLCK,1)  # no retries; also locks an empty file
        self._stage='crash_read_unproven'
        raw=self._read()
        if mode == 'recover':
            self._stage='crash_recovery_empty'
            if not raw:raise ValueError()
            self._stage='crash_recovery_invalid'
            self._sequence,self._digest,stamp=_head(raw)
            self._base=stamp+1  # logical ledger clock only; NEVER revives old task permits
        elif raw:raise ValueError()
        self._stage='crash_v2_replay_unproven'
        self._ledger=open_append_ledger(enabled=True,settlement_enabled=True,mode=mode,
            binding=self._binding,proof=self._proof,identity_lookup=self._ledger_identity,
            policy_lookup=lambda:dict(self._binding),continuity_lookup=self._continuity,
            read_bytes=self._read,append_at=self._append,flush=self._flush,
            advance_progress=self._advance,close_port=self._close_port,
            closed_lookup=lambda:self._closed,clock_ms=self.now_ms)
        self._stage='crash_ready'

    @staticmethod
    def _identity(info):
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
                or getattr(info,'st_file_attributes',0)&0x400 or info.st_size > MAX_BYTES):raise ValueError()
        return info.st_dev,info.st_ino

    def _path_info(self):return self._identity(self._path.lstat())

    def _check(self):
        if (self._closed or self._close_attempted or self._fd is None
                or self._pid != os.getpid() or self._thread != threading.get_ident()
                or self._identity(os.fstat(self._fd)) != self._file_id
                or self._path_info() != self._file_id):raise CrashStoreError('crash_source_unavailable')

    def _sample(self):
        value=self._clock()
        if type(value) not in (int,float) or not math.isfinite(value) or value < 0:raise ValueError()
        return value

    def now_ms(self):
        self._check()
        current=self._sample()
        if current < self._last_mono:raise CrashStoreError('crash_clock_invalid')
        self._last_mono=current
        value=self._base+int((current-self._clock_start)*1000)
        if not 0 <= value <= 9_007_199_254_740_991:raise CrashStoreError('crash_clock_invalid')
        return value

    def _read(self):
        self._check();os.lseek(self._fd,0,os.SEEK_SET)
        parts=[];remaining=MAX_BYTES+1
        while remaining:
            value=os.read(self._fd,remaining)
            if not value:break
            parts.append(value);remaining-=len(value)
        raw=b''.join(parts)
        if len(raw)>MAX_BYTES or os.fstat(self._fd).st_size != len(raw):raise ValueError()
        self._check();return raw

    def _append(self,offset,frame):
        self._check()
        if (type(offset) is not int or type(frame) is not bytes or not 1 <= len(frame) <= MAX_FRAME+36
                or os.lseek(self._fd,0,os.SEEK_END) != offset or offset+len(frame)>MAX_BYTES):raise ValueError()
        self._flushed=False
        return os.write(self._fd,frame)  # ONE write; a short write is uncertain, never silently repaired

    def _flush(self):
        self._check();os.fsync(self._fd);self._flushed=True

    def _ledger_identity(self):
        self._check()
        return dict(store=self._store,anchor=self._anchor,owner=self._owner,boot=self._boot,
            domainId=self._binding['domainId'],epoch=self._binding['epoch'],active=True,closed=False)

    def _continuity(self,proof):
        if proof is not self._proof:raise ValueError()
        return {k:v for k,v in self._ledger_identity().items() if k not in {'active','closed'}}|dict(
            proof=proof,mode=self._mode,sequence=self._sequence,digest=self._digest)

    def _advance(self,proof,old_sequence,old_digest,sequence,digest):
        self._check()
        if (proof is not self._proof or not self._flushed or (old_sequence,old_digest)!=(self._sequence,self._digest)
                or sequence != old_sequence+1 or _head(self._read())[:2] != (sequence,digest)):raise ValueError()
        self._sequence,self._digest=sequence,digest
        self._flushed=False

    @property
    def ledger(self):
        self._check()
        return self._ledger  # ORIGINAL _Ledger, host-only; no wire/renderer export

    def _close_file(self):
        if self._close_attempted:return self._closed and not self._close_failed
        self._close_attempted=True
        try:
            if self._fd is not None:os.close(self._fd)  # OS releases this ORIGINAL byte-range lock
            self._fd=None;self._closed=True
            return True
        except Exception:
            self._close_failed=True
            return False

    def _close_port(self):
        if not self._close_file():raise CrashStoreError('crash_close_uncertain')

    def close(self):
        if self._thread != threading.get_ident() or self._pid != os.getpid():raise CrashStoreError('crash_owner_denied')
        result=self._ledger.close() if self._ledger is not None else self._close_file()
        if not result and not self._closed and self not in _RETAINED:_RETAINED.append(self)
        return result

    def snapshot(self):
        return dict(contract=CONTRACT,closed=self._closed,cleanupFailed=self._close_failed,
            cleanupPending=self._close_attempted and not self._closed,
            recovered=self._mode=='recover',lockOwned=self._fd is not None and not self._closed,
            ledger=self._ledger.snapshot() if self._ledger is not None else None,
            openStage=self._stage,antiRollbackGuaranteed=False,strongProfileSupported=False,
            productionReady=False,applicationCoverageComplete=False,accountGlobalCoverage=False,formalAgentConnected=False)
