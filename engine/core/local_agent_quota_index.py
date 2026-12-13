"""OFF by default: cooperative process-crash day index, not a runtime permit.

An explicitly NEW private directory owns a fixed lease, index, staging slot and
original weak-v2 day files. Atomic replace covers PROCESS crashes, not power
loss or malicious rollback. No application/provider/QQ integration or archive.
"""
from contextlib import contextmanager
from datetime import date,timedelta
import hashlib
import json
import os
from pathlib import Path
import stat
import threading
import time

from .local_agent_append_ledger import _canonical,_pairs,_invalid_constant,_HASH,_int
from .local_agent_crash_store import CONTRACT,open_crash_store
from .local_agent_quota_day import _policy,_capture,assess_quota_day,MAX_DAYS

MAX_INDEX=65536
MAX_ARCHIVE_DAYS=96
MAX_GAP_DAYS=32
_FIXED={'contract','schema','timezone','policy','currentDay','entries','pending'}
_RETAINED=[]


class QuotaIndexError(ValueError):
    pass


class _Refused(QuotaIndexError):
    pass


def contract_status():
    return dict(persistentDayIndexImplemented=True,explicitAdjacentDaySwitchImplemented=True,
        boundedArchiveImplemented=True,boundedGapRecoveryImplemented=True,
        automaticCalendarRolloverImplemented=False,runtimeAdmissionAllowed=False,productionReady=False,
        inventoryComplete=False,wholeDayAccountUsageVerified=False,antiRollbackGuaranteed=False,
        providerExitObserved=False,applicationCoverageComplete=False,formalAgentConnected=False)


def _day(value):
    if type(value) is not str or date.fromisoformat(value).isoformat()!=value:raise ValueError()
    return value


def _file_info(info,maximum):
    if (not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or info.st_size>maximum
            or getattr(info,'st_file_attributes',0)&0x400):raise ValueError()
    return [info.st_dev,info.st_ino]


def _checkpoint(_owner,_stage):
    """Private fault seam for owned tests; never a public recovery instruction."""


def open_quota_index(*,enabled=False,contract=None,host_root=None,policy=None,timezone=None,
                     day_source=None,mode='recover',clock=time.monotonic):
    if type(enabled) is not bool:raise QuotaIndexError('enablement_invalid')
    if not enabled:return None
    if len(_RETAINED)>=64:raise QuotaIndexError('index_close_capacity')
    owner=_Index()
    try:
        owner._start(contract,host_root,policy,timezone,day_source,mode,clock)
        return owner
    except Exception as error:
        pending=bool(getattr(error,'cleanup_pending',False))
        owner._foreign_pending=owner._foreign_pending or pending
        owner.close()
        result=QuotaIndexError('index_open_unproven')
        result.reason_code=owner._stage
        result.cleanup_pending=not owner._closed
        raise result from None


class _Index:
    def __init__(self):
        self._thread,self._pid=threading.get_ident(),os.getpid()
        self._lease=None;self._stores=[];self._raw=None;self._state=None
        self._closed=False;self._failed=False;self._busy=False;self._foreign_pending=False
        self._close_requested=False;self._metadata_fds=set()
        self._attachment=None
        self._lease_close_attempted=False;self._stage='index_arguments_invalid';self._last_day=None

    def __repr__(self):return '<private crash-only day index>'

    def _start(self,contract,root,policy,timezone,day_source,mode,clock):
        if (os.name!='nt' or contract!=CONTRACT or type(contract) is not str
                or type(mode) is not str or mode not in {'create','recover'}
                or timezone!='Asia/Hong_Kong' or type(timezone) is not str
                or not callable(day_source) or not callable(clock) or not isinstance(root,(str,Path))):raise ValueError()
        p=_policy(policy)
        self._policy={k:v for k,v in p.items() if k!='day'}
        self._day_source,self._clock=day_source,clock
        self._root=Path(root)
        if (not self._root.is_absolute() or str(self._root).startswith('\\\\') or ':' in str(self._root)[2:]
                or not self._root.name or '..' in self._root.parts):raise ValueError()
        self._stage='index_day_source_unproven'
        today=self._sample_day()
        if today!=p['day']:raise ValueError()
        if mode=='create' and today!=p['cutoverDay']:raise ValueError()
        self._stage='index_root_unproven'
        self._check_parents()
        if mode=='create':os.mkdir(self._root)  # exclusive NEW namespace; never adopt a user directory
        info=self._root.lstat()
        if not stat.S_ISDIR(info.st_mode) or getattr(info,'st_file_attributes',0)&0x400:raise ValueError()
        self._root_id=(info.st_dev,info.st_ino)
        self._stage='index_lease_unavailable'
        lease=self._root/'owner.lock'
        if mode=='recover':_file_info(lease.lstat(),1)
        flags=os.O_RDWR|os.O_BINARY|os.O_NOINHERIT
        if mode=='create':flags|=os.O_CREAT|os.O_EXCL
        self._lease=os.open(lease,flags,0o600)
        os.set_inheritable(self._lease,False)
        self._lease_id=_file_info(os.fstat(self._lease),1)
        import msvcrt
        msvcrt.locking(self._lease,msvcrt.LK_NBLCK,1)
        self._stage='index_manifest_unproven'
        if mode=='create':
            s=self._open_day(today,'create');entry=self._entry(s,today,None)
            if not self._close_stores():raise ValueError()
            _checkpoint(self,'initialized_ledger')
            self._publish(dict(contract=CONTRACT,schema='quota-index-v1',timezone=timezone,
                policy=dict(self._policy),currentDay=today,entries=[entry],pending=None),'initial')
        else:
            raw,_identity=self._read('index.json',MAX_INDEX)
            self._state=self._decode(raw);self._raw=raw
        self._validate_state()
        if today<self._state['currentDay']:raise ValueError()
        self._inventory()
        if self._state['pending'] is not None:self._resume_pending()
        else:self._open_entries()
        self._stage='index_ready'

    def _check_parents(self):
        for p in self._root.parents:
            info=p.lstat()
            if not stat.S_ISDIR(info.st_mode) or getattr(info,'st_file_attributes',0)&0x400:raise ValueError()

    def _live_root(self):
        if (self._closed or self._lease is None or self._lease_close_attempted
                or self._thread!=threading.get_ident() or self._pid!=os.getpid()):raise ValueError()
        self._check_parents();info=self._root.lstat()
        if ((info.st_dev,info.st_ino)!=self._root_id or not stat.S_ISDIR(info.st_mode)
                or getattr(info,'st_file_attributes',0)&0x400
                or _file_info(os.fstat(self._lease),1)!=self._lease_id
                or _file_info((self._root/'owner.lock').lstat(),1)!=self._lease_id):raise ValueError()

    def _read(self,name,maximum):
        self._live_root();p=self._root/name
        expected=_file_info(p.lstat(),maximum)
        fd=os.open(p,os.O_RDONLY|os.O_BINARY|os.O_NOINHERIT)
        self._metadata_fds.add(fd)
        try:
            if _file_info(os.fstat(fd),maximum)!=expected:raise ValueError()
            chunks=[];remaining=maximum+1
            while remaining:
                chunk=os.read(fd,remaining)
                if not chunk:break
                chunks.append(chunk);remaining-=len(chunk)
            raw=b''.join(chunks)
            if len(raw)>maximum or os.fstat(fd).st_size!=len(raw) or _file_info(p.lstat(),maximum)!=expected:raise ValueError()
            return raw,expected
        finally:self._close_metadata(fd)

    def _close_metadata(self,fd):
        try:os.close(fd);self._metadata_fds.remove(fd)
        except Exception:
            self._foreign_pending=True
            raise

    def _sample_day(self):
        value=_day(self._day_source())
        if self._last_day is not None and value<self._last_day:
            self._stage='index_clock_backwards';self._failed=True;raise QuotaIndexError('index_clock_backwards')
        self._last_day=value
        return value

    def _decode(self,raw):
        envelope=json.loads(raw,object_pairs_hook=_pairs,parse_constant=_invalid_constant)
        if type(envelope) is not dict or set(envelope)!={'payload','sha256'} or _canonical(envelope)!=raw:raise ValueError()
        value=envelope['payload']
        if envelope['sha256']!=hashlib.sha256(_canonical(value)).hexdigest():raise ValueError()
        return value

    def _validate_state(self):
        v=self._state
        archived=self._archived()
        if (type(v) is not dict or v.get('schema') not in {'quota-index-v1','quota-index-v2'}
                or set(v)!=(_FIXED if v['schema']=='quota-index-v1' else _FIXED|{'archive'})
                or v['contract']!=CONTRACT or v['timezone']!='Asia/Hong_Kong'
                or _canonical(v['policy'])!=_canonical(self._policy)
                or type(archived) is not list or len(archived)>MAX_ARCHIVE_DAYS
                or type(v['entries']) is not list or not 1<=len(v['entries'])<=MAX_DAYS):raise ValueError()
        combined=archived+v['entries']
        for i,e in enumerate(combined):
            expected=(date.fromisoformat(self._policy['cutoverDay'])+timedelta(days=i)).isoformat()
            if (type(e) is not dict or set(e)!={'day','fileId','sealedHead'} or e['day']!=expected
                    or type(e['fileId']) is not list or len(e['fileId'])!=2
                    or not all(_int(n,maximum=2**128-1) for n in e['fileId'])):raise ValueError()
            if i==len(combined)-1:
                if e['sealedHead'] is not None:raise ValueError()
            elif type(e['sealedHead']) is not str or not _HASH.fullmatch(e['sealedHead']):raise ValueError()
        if v['currentDay']!=v['entries'][-1]['day']:raise ValueError()
        pending=v['pending']
        if pending is not None:
            if (type(pending) is not dict or set(pending)!={'nextDay','previousHead'} or len(v['entries'])>=MAX_DAYS
                    or pending['nextDay']!=(date.fromisoformat(v['currentDay'])+timedelta(days=1)).isoformat()
                    or type(pending['previousHead']) is not str or not _HASH.fullmatch(pending['previousHead'])):raise ValueError()

    def _inventory(self):
        allowed={'owner.lock','index.json','index.tmp'}|{f'day-{e["day"]}.bin' for e in self._archived()+self._state['entries']}
        if self._state['pending'] is not None:allowed.add('day-'+self._state['pending']['nextDay']+'.bin')
        # Bounded enumeration of ONLY the explicitly owned namespace; no parent/user scan.
        with os.scandir(self._root) as entries:
            for i,e in enumerate(entries):
                if i>=MAX_DAYS+MAX_ARCHIVE_DAYS+3 or e.name not in allowed:raise ValueError()

    def _publish(self,value,tag):
        self._live_root()
        if self._raw is not None and self._read('index.json',MAX_INDEX)[0]!=self._raw:raise ValueError()
        body=_canonical(value);raw=_canonical(dict(payload=value,sha256=hashlib.sha256(body).hexdigest()))
        if len(raw)>MAX_INDEX:raise ValueError()
        temp=self._root/'index.tmp'
        if temp.exists():
            self._read('index.tmp',MAX_INDEX)  # bounded stale metadata staging slot, never a day file
            os.unlink(temp)
        fd=os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_BINARY|os.O_NOINHERIT,0o600)
        self._metadata_fds.add(fd)
        try:
            if os.write(fd,raw)!=len(raw):raise ValueError()
            os.fsync(fd)
        finally:self._close_metadata(fd)
        _checkpoint(self,tag+'_staged')
        os.replace(temp,self._root/'index.json')
        _checkpoint(self,tag+'_published')
        if self._read('index.json',MAX_INDEX)[0]!=raw:raise ValueError()
        self._state,self._raw=value,raw

    def _binding(self,day):
        p=self._policy
        return dict(domainId=p['domainId'],epoch=p['epoch'],usageDay=day,configuredLimit=p['limit'],
            initialUsed=p['initialUsed'] if day==p['cutoverDay'] else 0,revision=CONTRACT)

    def _open_day(self,day,mode):
        try:
            s=open_crash_store(enabled=True,contract=CONTRACT,host_path=self._root/f'day-{day}.bin',
                binding=self._binding(day),mode=mode,clock=self._clock)
        except Exception as error:
            self._foreign_pending=self._foreign_pending or bool(getattr(error,'cleanup_pending',False));raise
        self._stores.append(s);return s

    def _entry(self,s,day,sealed):
        return dict(day=day,fileId=list(s._file_id),sealedHead=sealed)

    def _archived(self):
        return self._state.get('archive',[]) if type(self._state) is dict else []

    def _assessment(self):
        count=len(self._archived());history=[_capture(s.ledger) for s in self._stores[:count]]
        p=self._policy|dict(day=self._state['currentDay'])
        if count:p|=dict(cutoverDay=self._state['entries'][0]['day'],initialUsed=0)
        result=assess_quota_day(enabled=True,policy=p,ledgers=tuple(s.ledger for s in self._stores[count:]))
        seen=set();receipts=set()
        captures=history+[_capture(s.ledger) for s in self._stores[count:]]
        for capture in captures:
            if seen.intersection(capture[2]):result['state']='attempt_reused_across_days';result['remainingTokens']=None
            if receipts.intersection(capture[3]):result['state']='receipt_reused_across_days';result['remainingTokens']=None
            seen.update(capture[2]);receipts.update(capture[3])
        for e,capture in zip(self._archived(),history):
            if capture[1]['head']!=e['sealedHead'] or capture[1]['held'] or capture[1]['unknown']:raise ValueError()
        for s,capture in zip(self._stores,captures):
            s.ledger._live()
            if s.ledger._data!=capture[4]:raise ValueError()
        result['days']=[dict(c[1]) for c in history]+result['days']
        result['archiveDays']=count
        return result

    def _open_entries(self):
        for e in self._archived()+self._state['entries']:
            s=self._open_day(e['day'],'recover');capture=_capture(s.ledger)
            if list(s._file_id)!=e['fileId']:raise ValueError()
            if e['sealedHead'] is not None and (capture[1]['head']!=e['sealedHead'] or capture[1]['held'] or capture[1]['unknown']):raise ValueError()
        result=self._assessment()
        if result['state'] not in {'observed_candidate_ready','day_exhausted','capacity_blocked','unknown_usage'}:raise ValueError()

    def _close_stores(self):
        okay=True
        for s in reversed(self._stores):
            try:okay=s.close() and okay
            except Exception:okay=False
        if okay:self._stores=[]
        return okay and not self._foreign_pending

    def _resume_pending(self):
        self._stage='index_pending_unproven'
        pending=self._state['pending'];target=pending['nextDay']
        if self._sample_day()<target:raise ValueError()
        self._open_entries()
        current=_capture(self._stores[-1].ledger)[1]
        if current['head']!=pending['previousHead'] or current['held'] or current['unknown']:raise ValueError()
        path=self._root/f'day-{target}.bin'
        s=self._open_day(target,'recover' if path.exists() else 'create')
        capture=_capture(s.ledger)[1]
        if capture['records']!=1 or capture['attempts'] or capture['used'] or capture['held'] or capture['unknown']:raise ValueError()
        entry=self._entry(s,target,None)
        _checkpoint(self,'next_created')
        if not self._close_stores():raise ValueError()
        # Closed original handles retire old tickets before exposing the new day.
        value=json.loads(_canonical(self._state))
        value['entries'][-1]['sealedHead']=pending['previousHead']
        value['entries'].append(entry);value['currentDay']=target;value['pending']=None
        if self._sample_day()<target:raise ValueError()
        self._publish(value,'active')
        self._validate_state();self._inventory();self._open_entries()

    @contextmanager
    def _operation(self):
        if self._busy or self._failed or self._closed or self._close_requested or self._thread!=threading.get_ident() or self._pid!=os.getpid():
            raise QuotaIndexError('index_owner_unavailable')
        self._busy=True
        try:
            self._live_root()
            if self._read('index.json',MAX_INDEX)[0]!=self._raw:raise ValueError()
            self._inventory()
            yield
        except _Refused:raise
        except Exception:
            self._failed=True;error=QuotaIndexError('index_operation_unproven');error.reason_code=self._stage
            raise error from None
        finally:self._busy=False

    @property
    def ledger(self):
        with self._operation():
            self._unattached()
            if self._sample_day()!=self._state['currentDay']:raise _Refused('index_day_switch_required')
            if self._assessment()['state'] not in {'observed_candidate_ready','day_exhausted','capacity_blocked','unknown_usage'}:
                raise ValueError()
            return self._stores[-1].ledger  # private ORIGINAL object, not a model permission

    def advance_day(self):
        with self._operation():
            self._unattached()
            target=self._sample_day();current=self._state['currentDay']
            if target==current:return False
            if target!=(date.fromisoformat(current)+timedelta(days=1)).isoformat():raise _Refused('index_day_gap')
            if len(self._state['entries'])>=MAX_DAYS:raise _Refused('index_archive_required')
            self._advance_target(target)
            return True

    def _unattached(self):
        if self._attachment is not None:raise _Refused('index_backend_active')

    def _quiet(self):
        result=self._assessment()
        if result['state'] not in {'observed_candidate_ready','day_exhausted','capacity_blocked'}:
            raise _Refused('index_unresolved_usage')
        if result['observedHeld']:raise _Refused('index_unresolved_hold')
        return result

    def _advance_target(self,target):
        result=self._quiet();head=result['days'][-1]['head']
        if not self._close_stores():raise ValueError()
        _checkpoint(self,'old_retired')
        value=json.loads(_canonical(self._state));value['pending']=dict(nextDay=target,previousHead=head)
        self._publish(value,'intent');self._resume_pending();self._stage='index_ready'

    def _archive_history(self):
        result=self._quiet()
        count=min(len(self._state['entries'])-1,MAX_ARCHIVE_DAYS-len(self._archived()))
        if count<=0:
            if len(self._state['entries'])>1:raise _Refused('index_retention_capacity')
            return False
        captures=[_capture(s.ledger) for s in self._stores]
        if any(c[1]['held'] or c[1]['unknown'] or c[1]['head']!=d['head'] for c,d in zip(captures,result['days'])):raise ValueError()
        if not self._close_stores():raise ValueError()
        value=json.loads(_canonical(self._state));archive=list(self._archived())
        moving=value['entries'][:count]
        for e,c in zip(moving,captures[len(archive):]):e['sealedHead']=c[1]['head']
        value['schema']='quota-index-v2';value['archive']=archive+moving;value['entries']=value['entries'][count:]
        self._publish(value,'archive');self._validate_state();self._inventory();self._open_entries()
        self._stage='index_ready';return True

    def archive_history(self):
        with self._operation():
            self._unattached();self._sample_day();return self._archive_history()

    def catch_up_days(self):
        with self._operation():
            self._unattached();target=self._sample_day()
            gap=(date.fromisoformat(target)-date.fromisoformat(self._state['currentDay'])).days
            # Complete preflight BEFORE writing: no unlimited calendar loop or silent pruning.
            if gap>MAX_GAP_DAYS or len(self._archived())+len(self._state['entries'])+gap>MAX_DAYS+MAX_ARCHIVE_DAYS:
                raise _Refused('index_gap_capacity')
            self._quiet()
            for _ in range(gap):
                if len(self._state['entries'])>=MAX_DAYS:self._archive_history()
                next_day=(date.fromisoformat(self._state['currentDay'])+timedelta(days=1)).isoformat()
                self._advance_target(next_day)
            return gap

    def _attach_backend(self,backend):
        from .local_agent_crash_backend import _Backend
        with self._operation():
            self._unattached()
            if (type(backend) is not _Backend or backend._index is not self or backend._store is not None
                    or self._sample_day()!=self._state['currentDay']):raise _Refused('index_backend_denied')
            self._assessment();store=self._stores[-1]
            if (_canonical(backend._pin['binding'])!=_canonical(self._binding(self._state['currentDay']))
                    or os.path.normcase(str(store._path))!=backend._pin['host_path']):raise _Refused('index_backend_source_mismatch')
            self._attachment=_IndexLease(self,backend,store)
            return self._attachment

    def _check_backend(self,lease):
        with self._operation():
            if self._attachment is not lease:raise ValueError()
            if self._sample_day()!=self._state['currentDay']:raise _Refused('index_day_switch_required')

    def snapshot(self):
        result=None
        if not self._closed and not self._failed and not self._close_requested:
            with self._operation():
                self._sample_day();result=self._assessment()
        return dict(contract=CONTRACT,currentDay=self._state['currentDay'] if self._state else None,
            observedDay=self._last_day,daySwitchRequired=self._state is not None and self._last_day!=self._state['currentDay'],
            reasonCode=self._stage,
            backendAttached=self._attachment is not None,
            closed=self._closed,failed=self._failed,cleanupPending=not self._closed and self._close_requested,
            assessment=result,**contract_status())

    def close(self):
        if self._thread!=threading.get_ident() or self._pid!=os.getpid() or self._busy:raise QuotaIndexError('index_owner_denied')
        if self._closed:return True
        self._close_requested=True
        if self._attachment is not None:
            if self not in _RETAINED:_RETAINED.append(self)
            return False
        okay=self._close_stores()
        if okay and not self._lease_close_attempted:
            self._lease_close_attempted=True
            try:
                if self._lease is not None:os.close(self._lease)
                self._lease=None;self._closed=True
            except Exception:okay=False
        if not self._closed and self not in _RETAINED:_RETAINED.append(self)
        return okay and self._closed


class _IndexLease:
    """Private original-object retirement; never reconstructed from wire claims."""
    def __init__(self,index,backend,store):
        self._index,self._backend,self.store=index,backend,store
        self._host=None;self._retired=False;self._released=False

    def bind(self,host,ledger):
        from .local_agent_dynamic_host import _Host
        self._index._live_root()
        if (type(host) is not _Host or self._host is not None or self._index._attachment is not self
                or ledger is not self.store.ledger or self._backend._store is not self.store):raise ValueError()
        self._host=host

    def retire(self,host):
        self._index._live_root()
        if (self._released or host is not self._host or self._backend._host is not host
                or self._index._attachment is not self or not host._closing or host._failed
                or host._ledger is not self.store.ledger):raise ValueError()
        state=host.snapshot()
        if not state['roots']['closed'] or state['roots']['cleanupFailed'] or state['pending']:raise ValueError()
        for row in host._producer._rows.values():
            if row and row['budget'] and row['budget'].snapshot()['modelCallsOutstanding']:raise ValueError()
        self._retired=True;return True  # original index keeps the file; host/IO alone is retired

    def release(self):
        if not self._retired or self._host is None or not self._host._closed:raise ValueError()
        self.retire(self._host)
        self._index._attachment=None;self._released=True
        return True
