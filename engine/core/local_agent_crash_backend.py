"""Default-off private backend lifecycle: original dynamic host + crash store.

Constructor-only trusted ports. No routes, config/credential loader, provider,
new budget factory, automatic initialization, retry or takeover. OWN1 only.
"""
import asyncio
import copy
import os
from pathlib import Path
import threading
import time

from . import local_agent_runtime_contract as wire
from .local_agent_crash_store import CONTRACT, open_crash_store, CrashStoreError
from .local_agent_dynamic_host import create_dynamic_host
from .local_agent_request_meter import MODEL


class CrashBackendError(ValueError):
    pass


def create_crash_backend(*, enabled=False, **ports):
    if type(enabled) is not bool:raise CrashBackendError('enablement_invalid')
    return _Backend(**ports) if enabled else None


def contract_status():
    return dict(privateLifecycleImplemented=True, productionReady=False, formalAgentConnected=False,
        actualAppStartupEnabled=False, trustedRealInputBoundAvailable=False, applicationCoverageComplete=False,
        antiRollbackGuaranteed=False, strongProfileSupported=False)


class _Backend:
    def __init__(self, *, source, key, boot_ref, shared_lock, parent_ports, model_call, send,
                 clock=time.monotonic, wall=time.time, quota_owner=None):
        if (not all(callable(p) for p in (source,parent_ports,model_call,send,clock,wall))
                or type(key) is not bytes or len(key)!=32 or type(boot_ref) is not str or not wire.ID.fullmatch(boot_ref)
                or not all(callable(getattr(shared_lock,k,None)) for k in ('acquire','release'))):
            raise CrashBackendError('crash_backend_ports_invalid')
        self._source,self._key,self._boot,self._lock=source,key,boot_ref,shared_lock
        self._parents,self._model,self._send,self._clock,self._wall=parent_ports,model_call,send,clock,wall
        self._thread,self._pid=threading.get_ident(),os.getpid()
        self._loop=None;self._pin=self._store=self._host=None
        self._startup=self._shutdown=None
        self._started=self._stopping=self._closed=self._failed=False
        self._reason='';self._reading=False
        self._open_cleanup_pending=False;self._open_failure=None
        self._index,self._index_lease=quota_owner,None
        if quota_owner is not None:
            from .local_agent_quota_index import _Index
            if type(quota_owner) is not _Index:raise CrashBackendError('crash_backend_index_denied')

    def __repr__(self):return '<private crash backend>'

    def _same_loop(self):
        loop=asyncio.get_running_loop()
        if self._pid!=os.getpid() or self._thread!=threading.get_ident() or self._loop is not None and self._loop is not loop:
            raise CrashBackendError('crash_backend_owner_denied')
        self._loop=loop

    def _stop(self,reason):
        self._stopping=True
        self._reason=self._reason or reason

    def _read_source(self):
        if self._reading:raise CrashBackendError('crash_backend_source_reentrant')
        self._reading=True
        try:
            value=self._source()
            if not wire.exact(value,{'contract','host_path','binding','configuration'}):raise ValueError()
            if value['contract']!=CONTRACT or type(value['host_path']) is not str or not Path(value['host_path']).is_absolute():raise ValueError()
            config=copy.deepcopy(value['configuration']);wire.configuration(config)
            if config['model']!=MODEL:raise ValueError()  # no real provider profile is admitted
            binding=copy.deepcopy(value['binding'])
            wire.canonical(binding)
            return dict(contract=CONTRACT,host_path=os.path.normcase(os.path.normpath(value['host_path'])),
                binding=binding,configuration=config)
        except Exception:
            self._stop('source_unavailable')
            raise CrashBackendError('crash_backend_source_unavailable') from None
        finally:self._reading=False

    def _guard(self):
        if self._stopping:raise CrashBackendError('crash_backend_stopping')
        current=self._read_source()
        if self._stopping or wire.canonical(current)!=wire.canonical(self._pin):
            self._stop('source_changed')
            raise CrashBackendError('crash_backend_source_changed')
        if self._index is not None:
            try:self._index._check_backend(self._index_lease)
            except Exception:
                self._stop('index_day_or_source_changed')
                raise CrashBackendError('crash_backend_index_unavailable') from None

    def _configuration(self):
        self._guard();return copy.deepcopy(self._pin['configuration'])

    def _parent_ports(self,budget,binding):
        self._guard()
        result=self._parents(budget,dict(binding),self._store.ledger,self._store.now_ms)
        self._guard()
        return result  # original host checks original meter/budget/ledger identity

    def _mono(self):return self._store.now_ms()/1000

    @staticmethod
    def _observe(task):
        if not task.cancelled():task.exception()  # no late exception becomes a permission

    async def start(self):
        self._same_loop()
        if self._started or self._stopping:raise CrashBackendError('crash_backend_start_denied')
        self._started=True  # startup is single-shot, including any lost result
        try:
            self._pin=self._read_source()
            if self._stopping:raise CrashBackendError('crash_backend_stopping')
            if self._index is None:
                self._store=open_crash_store(enabled=True,contract=CONTRACT,host_path=self._pin['host_path'],
                    binding=self._pin['binding'],clock=self._clock)  # RECOVER ONLY; no create fallback
            else:
                self._index_lease=self._index._attach_backend(self)
                self._store=self._index_lease.store  # EXACT original object, no second open/copy
            self._guard()
            self._host=create_dynamic_host(enabled=True,key=self._key,boot_ref=self._boot,ledger=self._store.ledger,
                shared_lock=self._lock,configuration=self._configuration,parent_ports=self._parent_ports,
                model_call=self._model,send=self._send,clock=self._mono,wall=self._wall,ledger_owner=self._index_lease)
            self._startup=asyncio.create_task(self._host.start())
            self._startup.add_done_callback(self._observe)
            await asyncio.shield(self._startup)
            self._guard()
        except asyncio.CancelledError:
            self._stop('startup_cancelled')
            raise
        except Exception as error:
            if self._store is None and type(error) is CrashStoreError:
                self._open_cleanup_pending=getattr(error,'cleanup_pending',False) is True
                self._failed=self._failed or self._open_cleanup_pending
                stage=getattr(error,'reason_code',None)
                if stage in {'crash_arguments_invalid','crash_clock_invalid','crash_path_unproven',
                        'crash_file_open_unavailable','crash_lock_unavailable','crash_read_unproven',
                        'crash_recovery_empty','crash_recovery_invalid','crash_v2_replay_unproven'}:
                    self._open_failure=stage
            self._stop('startup_failed')
            await self.close()
            raise CrashBackendError('crash_backend_start_unproven') from None
        return self.snapshot()

    async def receive(self,raw):
        self._same_loop()
        if self._host is None or self._startup is None or not self._startup.done():
            raise CrashBackendError('crash_backend_not_ready')
        self._guard()
        await self._host.receive(raw)  # original signed codec/live grant/budget; no new wire operations

    async def reload(self):
        self._same_loop()
        self._stop('configuration_changed')  # caller must create a NEW private boot after real close
        return await self.close()

    async def _close_original(self):
        try:
            if self._host is not None:
                report=await self._host.close()
                self._failed=self._failed or report['failed'] or report['roots']['cleanupFailed'] or self._store.snapshot()['cleanupFailed']
                if report['closed']:
                    if self._index_lease is not None:self._closed=self._index_lease.release()
                    elif self._store.snapshot()['closed']:self._closed=True
            elif self._store is not None:
                if self._index_lease is not None:
                    self._failed=True  # unattested constructor failure retains the original lease
                else:
                    self._closed=self._store.close()
                    self._failed=not self._closed
            elif self._open_cleanup_pending:self._failed=True
            else:self._closed=True
        except Exception:
            self._failed=True  # keep original store/host; NEVER replace or force-close

    async def close(self):
        self._same_loop();self._stop('shutdown')
        # Ready-send/startup IO belongs to its original Task even if start's caller vanished.
        if self._startup is not None and not self._startup.done():return self.snapshot()
        if not self._closed and (self._shutdown is None or self._shutdown.done()):
            self._shutdown=asyncio.create_task(self._close_original())
            self._shutdown.add_done_callback(self._observe)
        if self._shutdown is not None:await asyncio.shield(self._shutdown)
        return self.snapshot()

    async def prepare_next_day(self):
        """Explicit retirement then metadata catch-up. NEVER starts a new boot/task."""
        self._same_loop()
        if self._index is None:raise CrashBackendError('crash_backend_index_required')
        report=await self.close()
        if not report['closed'] or report['cleanupFailed']:
            return dict(prepared=False,reason='original_retirement_pending',backend=report)
        try:
            advanced=self._index.catch_up_days()
            return dict(prepared=True,advancedDays=advanced,newBootRequired=True,index=self._index.snapshot())
        except Exception as error:
            reason=str(error) if type(error).__name__=='_Refused' else 'index_transition_unproven'
            if reason not in {'index_gap_capacity','index_unresolved_usage','index_unresolved_hold','index_backend_active',
                    'index_retention_capacity','index_archive_required'}:reason='index_transition_unproven'
            return dict(prepared=False,reason=reason,index=self._index.snapshot())

    def snapshot(self):
        startup_pending=self._startup is not None and not self._startup.done()
        shutdown_pending=self._shutdown is not None and not self._shutdown.done()
        return dict(started=self._started,stopping=self._stopping,closed=self._closed,
            reason=self._reason or ('ready' if self._host is not None and not startup_pending else 'not_started'),
            startupPending=startup_pending,shutdownPending=shutdown_pending,
            cleanupPending=self._stopping and not self._closed,cleanupFailed=self._failed,
            openFailureStage=self._open_failure,
            host=self._host.snapshot() if self._host is not None else None,
            store=self._store.snapshot() if self._store is not None else None,
            storeOwnedByIndex=self._index is not None,
            indexLeaseReleased=self._index_lease is not None and self._index_lease._released,
            productionReady=False,formalAgentConnected=False,actualAppStartupEnabled=False,
            antiRollbackGuaranteed=False,applicationCoverageComplete=False)
