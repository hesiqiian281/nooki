"""Default-OFF public-metadata source and explicit weak-quota initialization.

No config import, getenv, credential/usage/chat reader or provider. The trusted
boot supplies the ORIGINAL config module and policy authority. A private ticket
is an explicit host operation, NOT evidence of native human consent.
"""
from contextlib import contextmanager
import copy
from datetime import datetime,timezone,timedelta
import hashlib
import math
import os
from pathlib import Path
import secrets
import stat
import sys
import threading
import time
from types import ModuleType

from . import local_agent_runtime_contract as wire
from .local_agent_policy_epoch import is_authority
from .local_agent_quota_day import _policy
from .local_agent_quota_index import _Index,_file_info,MAX_INDEX,open_quota_index
from .local_agent_append_ledger import _canonical,_int
from .local_agent_crash_store import CONTRACT

LEAF='local-agent-quota-v1'
_RETAINED=[]


class QuotaSourceError(ValueError):
    pass


def contract_status():
    return dict(publicMetadataSourceImplemented=True,explicitInitializationImplemented=True,
        productionReady=False,actualAppStartupEnabled=False,runtimeAuthorizationIssued=False,
        nativeHumanConsentVerified=False,productionProfileAllowed=False,
        accountGlobalCoverage=False,antiRollbackGuaranteed=False)


def create_quota_source(*,enabled=False,config_module=None,policy=None,wall=time.time,monotonic=time.monotonic):
    if type(enabled) is not bool:raise QuotaSourceError('enablement_invalid')
    if not enabled:return None
    if len(_RETAINED)>=64:raise QuotaSourceError('quota_source_close_capacity')
    if (type(config_module) is not ModuleType or config_module.__dict__.get('__name__')!='core.config'
            or sys.modules.get('core.config') is not config_module or not is_authority(policy)
            or not callable(wall) or not callable(monotonic)):raise QuotaSourceError('quota_source_ports_invalid')
    return _Source(config_module,policy,wall,monotonic)


class _InitTicket:
    def __init__(self,owner,spec,metadata,day,expires):
        self.owner=owner;self.spec=_canonical(spec);self.metadata=_canonical(metadata)
        self.day,self.expires,self.used=day,expires,False
    def __repr__(self):return '<private quota initialization ticket>'


class _Source:
    def __init__(self,config,policy,wall,monotonic):
        self._config,self._authority,self._wall,self._mono=config,policy,wall,monotonic
        self._thread,self._pid=threading.get_ident(),os.getpid()
        self._pin=self._ticket=self._index=None
        self._reading=self._busy=self._attempted=self._failed=self._closed=self._close_requested=False
        self._last_wall=self._last_mono=None;self._fds=set();self._fd_failed=False
        self._open_pending=False
        self._phase='not_open'

    def __repr__(self):return '<private quota metadata source>'

    @contextmanager
    def _operation(self):
        if (self._busy or self._failed or self._closed or self._close_requested
                or self._thread!=threading.get_ident() or self._pid!=os.getpid()):raise QuotaSourceError('quota_source_unavailable')
        self._busy=True
        try:yield
        except QuotaSourceError:raise
        except Exception:
            self._failed=True;raise QuotaSourceError('quota_source_operation_unproven') from None
        finally:self._busy=False

    def _capture(self):
        if self._reading:raise QuotaSourceError('quota_source_reentrant')
        self._reading=True
        try:
            if sys.modules.get('core.config') is not self._config:raise ValueError()
            # EXACT public names only. Never copy/enumerate the real module dict.
            data=self._config.__dict__['DATA_DIR'];epoch=self._config.__dict__['OWNED_DRAFT_CONFIG_EPOCH']
            if (not isinstance(data,Path) or not data.is_absolute() or len(str(data))>4096
                    or str(data).startswith('\\\\') or ':' in str(data)[2:] or '..' in data.parts
                    or not _int(epoch,1)):raise ValueError()
            identities=[]
            for p in (data,*data.parents):
                info=p.lstat()
                if not stat.S_ISDIR(info.st_mode) or getattr(info,'st_file_attributes',0)&0x400:raise ValueError()
                identities.append([os.path.normcase(str(p)),info.st_dev,info.st_ino])
            limits=self._authority.snapshot()
            if limits['dailyLimit'] is None:raise QuotaSourceError('quota_limit_not_configured')
            now,mono=self._wall(),self._mono()
            if any(type(n) not in (int,float) or not math.isfinite(n) or n<0 for n in (now,mono)):raise ValueError()
            if (self._last_wall is not None and now<self._last_wall
                    or self._last_mono is not None and mono<self._last_mono):raise ValueError()
            # Application contract uses a FIXED UTC+08 day boundary, not machine local TZ.
            day=datetime.fromtimestamp(now,timezone.utc).astimezone(timezone(timedelta(hours=8))).date().isoformat()
            self._last_wall,self._last_mono=now,mono
            return dict(dataDir=str(data),identities=identities,configEpoch=epoch,limits=limits),day,mono
        except QuotaSourceError:raise
        except Exception:
            self._failed=True;raise QuotaSourceError('quota_source_metadata_unproven') from None
        finally:self._reading=False

    def _guard(self):
        if self._failed or self._close_requested or self._closed:raise QuotaSourceError('quota_source_unavailable')
        value,day,mono=self._capture()
        if self._pin is None:self._pin=_canonical(value)
        elif self._pin!=_canonical(value):
            self._failed=True;raise QuotaSourceError('quota_source_changed')
        return value,day,mono

    def _root(self,value):return Path(value['dataDir'])/LEAF

    def _day_for_index(self):
        return self._guard()[1]

    def preview_initialization(self,*,initial_used):
        with self._operation():
            if self._ticket is not None or self._attempted:raise QuotaSourceError('quota_initialization_already_prepared')
            if not _int(initial_used,maximum=10**9):raise QuotaSourceError('quota_baseline_required')
            metadata,day,mono=self._guard();root=self._root(metadata)
            try:root.lstat()
            except FileNotFoundError:pass
            else:raise QuotaSourceError('quota_root_exists')
            spec=dict(domainId=secrets.token_hex(24),epoch=1,day=day,limit=metadata['limits']['dailyLimit'],
                cutoverDay=day,cutoverId=secrets.token_hex(24),initialUsed=initial_used)
            _policy(spec)
            ticket=_InitTicket(self,spec,metadata,day,mono+30.)
            self._ticket=ticket
            self._phase='initialization_preview'
            view=dict(root=str(root),policy=copy.deepcopy(spec),timezone='Asia/Hong_Kong',dayBoundary='fixed-UTC+08:00',
                scope='managed_since_explicit_cutover',configEpoch=metadata['configEpoch'],expiresInSeconds=30,
                nativeHumanConsentVerified=False,runtimeAuthorizationIssued=False)
            view['previewHash']=hashlib.sha256(_canonical(view)).hexdigest()
            return view,ticket

    def initialize(self,ticket):
        with self._operation():
            if type(ticket) is not _InitTicket or ticket is not self._ticket or ticket.owner is not self or ticket.used or self._attempted:
                raise QuotaSourceError('quota_initialization_ticket_denied')
            ticket.used=True;self._attempted=True  # one attempt, even failure/lost result
            self._phase='initializing'
            metadata,day,mono=self._guard()
            if _canonical(metadata)!=ticket.metadata or day!=ticket.day or mono>ticket.expires:
                raise QuotaSourceError('quota_initialization_stale')
            import json
            spec=json.loads(ticket.spec)
            try:
                self._index=open_quota_index(enabled=True,contract=CONTRACT,host_root=self._root(metadata),policy=spec,
                    timezone='Asia/Hong_Kong',day_source=self._day_for_index,mode='create',clock=self._mono)
            except Exception as error:
                self._open_pending=getattr(error,'cleanup_pending',False) is True
                raise
            self._phase='ready'
            return self._index

    def _close_fd(self,fd):
        try:os.close(fd);self._fds.remove(fd)
        except Exception:
            self._fd_failed=True
            if self not in _RETAINED:_RETAINED.append(self)
            raise

    def _read_policy(self,root):
        path=root/'index.json';before=_file_info(path.lstat(),MAX_INDEX)
        fd=os.open(path,os.O_RDONLY|os.O_BINARY|os.O_NOINHERIT);self._fds.add(fd)
        try:
            if _file_info(os.fstat(fd),MAX_INDEX)!=before:raise ValueError()
            parts=[];remaining=MAX_INDEX+1
            while remaining:
                part=os.read(fd,remaining)
                if not part:break
                parts.append(part);remaining-=len(part)
            raw=b''.join(parts)
            if len(raw)>MAX_INDEX or os.fstat(fd).st_size!=len(raw) or _file_info(path.lstat(),MAX_INDEX)!=before:raise ValueError()
            value=_Index()._decode(raw)  # original bounded/canonical envelope decoder, not authorization
            if value['contract']!=CONTRACT:raise ValueError()
            return value['policy']
        finally:self._close_fd(fd)

    def recover(self,*,expected_domain_id=None):
        with self._operation():
            if self._attempted:raise QuotaSourceError('quota_source_open_already_attempted')
            self._attempted=True
            self._phase='recovering'
            metadata,day,_mono=self._guard();root=self._root(metadata)
            info=root.lstat()
            if not stat.S_ISDIR(info.st_mode) or getattr(info,'st_file_attributes',0)&0x400:raise ValueError()
            spec=_policy(self._read_policy(root)|dict(day=day))
            if spec['limit']!=metadata['limits']['dailyLimit'] or expected_domain_id is not None and spec['domainId']!=expected_domain_id:
                raise QuotaSourceError('quota_recovery_policy_mismatch')
            self._guard()
            try:
                self._index=open_quota_index(enabled=True,contract=CONTRACT,host_root=root,policy=spec,
                    timezone='Asia/Hong_Kong',day_source=self._day_for_index,clock=self._mono)
            except Exception as error:
                self._open_pending=getattr(error,'cleanup_pending',False) is True
                raise
            self._phase='ready'
            return self._index  # original file lease/replay validates ALL entries, not just the header

    @property
    def index(self):
        with self._operation():
            self._guard()
            if self._index is None or self._index._closed:raise QuotaSourceError('quota_source_not_open')
            return self._index

    def backend_source(self,configuration_reader):
        if not callable(configuration_reader):raise QuotaSourceError('quota_configuration_reader_invalid')
        admission=None
        def read():
            nonlocal admission
            with self._operation():
                metadata,day,_mono=self._guard()
                if self._index is None or self._index._closed:raise QuotaSourceError('quota_source_not_open')
                if day!=self._index._state['currentDay']:raise QuotaSourceError('quota_source_day_transition_required')
                try:
                    value=configuration_reader()
                    if type(value) is not dict:raise ValueError()
                    wire.configuration(value);config=dict(value)  # validated flat public values only
                except Exception:
                    raise QuotaSourceError('quota_configuration_unproven') from None
                limits=metadata['limits']
                if (any(config[k]!=limits[k] for k in ('policyRevision','networkRevision','dailyLimit','maxOutputTokens'))
                        or config['epoch']!=metadata['configEpoch']):raise QuotaSourceError('quota_configuration_mismatch')
                if admission is None:
                    if self._index._attachment is not None:raise QuotaSourceError('quota_backend_already_attached')
                    state=self._index._stores[-1].ledger.snapshot()
                    if state['usageUnknown'] or state['reservedTokens']:raise QuotaSourceError('quota_admission_unresolved')
                    remaining=None if limits['dailyLimit']==0 else max(0,limits['dailyLimit']-state['committedTokens'])
                    if remaining==0:raise QuotaSourceError('quota_admission_exhausted')
                    admission=(day,remaining)  # original parent's frozen admission, not a changing configuration
                if admission[0]!=day:raise QuotaSourceError('quota_backend_new_boot_required')
                config['dailyLimit']=admission[1]
                self._guard()
                return dict(contract=CONTRACT,host_path=str(self._root(metadata)/f'day-{day}.bin'),
                    binding=self._index._binding(day),configuration=config)
        return read

    def snapshot(self):
        report=None
        if self._index is not None:
            try:report=self._index.snapshot()
            except Exception:
                self._failed=True
                report=dict(closed=self._index._closed,failed=True,unavailable=True)
        closed=self._closed or report is not None and report['closed'] and not self._fd_failed and not self._open_pending
        return dict(openAttempted=self._attempted,failed=self._failed or self._attempted and self._index is None,closed=closed,
            phase='closed' if closed else self._phase,
            cleanupPending=self._close_requested and not closed or self._fd_failed or self._open_pending,
            index=report,**contract_status())

    def close(self):
        if self._busy or self._thread!=threading.get_ident() or self._pid!=os.getpid():raise QuotaSourceError('quota_source_owner_denied')
        self._close_requested=True
        self._closed=not self._fd_failed and not self._open_pending and (self._index is None or self._index.close())
        self._phase='closed' if self._closed else 'closing'
        if not self._closed and self not in _RETAINED:_RETAINED.append(self)
        return self._closed
