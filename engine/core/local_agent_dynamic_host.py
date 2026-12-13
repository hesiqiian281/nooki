"""Default-off private dynamic-root dispatcher on the existing signed codec.

Owns no socket/file/provider. Bootstrap, approved source ports and original
ledger are constructor-owned. A root proof triggers a live Node owner check;
only then can the original backend root producer create its one budget.
"""
import asyncio
import secrets
import time

from . import local_agent_runtime_contract as wire
from .local_agent_acceptance import _decode
from .local_agent_append_ledger import _Ledger
from .local_agent_boot_wire import Codec
from .local_agent_root_tasks import create_root_tasks


def create_dynamic_host(*, enabled=False, **ports):
    if type(enabled) is not bool:
        raise wire.PortError('enablement_invalid')
    return _Host(**ports) if enabled else None


class _Host:
    def __init__(self, *, key, boot_ref, ledger, shared_lock, configuration, parent_ports, model_call, send,
                 clock=time.monotonic, wall=time.time, ledger_owner=None):
        if type(ledger) is not _Ledger or not ledger._settlement or not callable(send):
            raise wire.PortError('root_host_ports_denied')
        self._codec = Codec(key, boot_ref, 'backend')
        self._key, self._boot, self._ledger, self._send = key, boot_ref, ledger, send
        self._ledger_owner=ledger_owner
        if ledger_owner is not None:
            from .local_agent_quota_index import _IndexLease
            if type(ledger_owner) is not _IndexLease:raise wire.PortError('root_ledger_owner_denied')
            ledger_owner.bind(self,ledger)
        self._rows, self._current = {}, None
        self._processing = None
        self._closing = self._closed = self._failed = False
        self._producer = create_root_tasks(enabled=True, key=key, boot_ref=boot_ref, shared_lock=shared_lock,
            configuration=configuration, approve=self._approve, parent_ports=parent_ports, model_call=model_call,
            clock=clock, wall=wall)

    async def _emit(self, kind, payload):
        await self._send(self._codec.encode(kind, payload))

    async def start(self):
        if self._closing:
            raise wire.PortError('root_host_closed')
        self._ledger._live()
        await self._emit('ready', dict(rootMode='fixed-local-text-v1'))

    async def _approve(self, request):
        row = self._current
        if row is None or row['id'] != request['requestId'] or row['check'] is not None or self._closing:
            return False
        row['challenge'] = secrets.token_hex(24)
        row['check'] = asyncio.get_running_loop().create_future()
        try:
            await self._emit('root_check', dict(requestSequence=row['sequence'], runId=row['id'],
                challenge=row['challenge'], recipientRevision=request['recipient']['revision'],
                expiresAtMs=request['expiresAtMs'], policyRevision=row['claim']['policyRevision'],
                networkRevision=row['claim']['networkRevision']))
            return await row['check']
        finally:
            row['checkFinished'] = True

    async def receive(self, raw):
        if self._closing:
            raise wire.PortError('root_host_closed')
        frame = self._codec.decode(raw)
        payload = frame['payload']
        if frame['kind'] == 'root_stop':
            if not wire.exact(payload, {'runId'}) or type(payload['runId']) is not str or not wire.ID.fullmatch(payload['runId']):
                raise wire.PortError('root_control_denied')
            await self._producer.cancel(payload['runId'])
            return
        if frame['kind'] == 'root_authority':
            if not wire.exact(payload, {'requestSequence', 'runId', 'challenge', 'allowed', 'expiresAtMs', 'remainingMs'}):
                raise wire.PortError('root_control_denied')
            row = self._rows.get(payload['runId']) if type(payload['runId']) is str else None
            if (row is None or row['sequence'] != payload['requestSequence'] or row['challenge'] != payload['challenge']
                    or not wire.integer(payload['requestSequence'], 1024, 1)
                    or row['check'] is None or type(payload['allowed']) is not bool):
                raise wire.PortError('root_control_denied')
            # Exact late receipts from a stopped original task never resurrect it.
            original = self._producer._rows.get(row['id'])
            if row['check'].done() or original is None or original['reason']:
                if not row['check'].done():
                    row['check'].set_result(False)
                return
            if payload['allowed']:
                self._producer.shorten_original(row['id'], expires_at_ms=payload['expiresAtMs'], remaining_ms=payload['remainingMs'])
            elif payload['expiresAtMs'] != 0 or payload['remainingMs'] != 0:
                raise wire.PortError('root_control_denied')
            row['check'].set_result(payload['allowed'])
            return
        if (frame['kind'] != 'request' or not wire.exact(payload, {'operation', 'payload'})
                or self._processing is not None and not self._processing.done()):
            raise wire.PortError('root_request_denied')
        self._processing = asyncio.create_task(self._request(frame))

    async def _request(self, frame):
        try:
            result = await self._dispatch(frame['sequence'], frame['payload']['operation'], frame['payload']['payload'])
        except Exception:
            result = dict(error='root_operation_denied')
        try:
            await self._emit('reply', dict(requestSequence=frame['sequence'], result=result))
        except Exception:
            self._failed = True
            await self._producer.shutdown()

    async def _dispatch(self, sequence, operation, payload):
        if self._closing:
            raise wire.PortError('root_host_closed')
        if operation == 'root_accept':
            if not wire.exact(payload, {'proof'}):
                raise wire.PortError('root_request_denied')
            claim = _decode(payload['proof'], self._key, self._boot)
            ident = claim['runId']
            if ident in self._rows or len(self._rows) >= 64:
                raise wire.PortError('root_request_reused')
            if self._current is not None and not self._producer.snapshot()['closed']:
                raise wire.PortError('root_busy')
            self._ledger._live()
            if self._ledger.snapshot()['usageUnknown']:
                raise wire.PortError('root_usage_unknown')
            row = dict(id=ident, sequence=sequence, claim=claim, challenge=None, check=None, checkFinished=False, cap=None)
            self._rows[ident] = self._current = row
            cap = await self._producer.accept_original(payload['proof'])
            row['cap'] = cap
            await self._producer.admit_child(cap)
            parent = self._producer._owned(cap)
            original_meter = self._producer._registry._row(parent['ref'])['request_meter']
            if original_meter._ledger is not self._ledger or not original_meter._settlement:
                await self._producer.close(cap, reason='root_admission_failed')
                self._failed = True
                raise wire.PortError('root_ledger_denied')
            return dict(code='admitted', binding=dict(parent['binding']))
        expected = {'rpc': {'parentRef', 'raw'}, 'revoke': {'parentRef'}, 'retire': {'parentRef'}}
        if type(operation) is not str or operation not in expected or not wire.exact(payload, expected[operation]):
            raise wire.PortError('root_operation_denied')
        row = self._rows.get(payload['parentRef']) if type(payload['parentRef']) is str else None
        if row is None:
            raise wire.PortError('root_reference_denied')
        if operation == 'revoke':
            state = await self._producer.cancel(row['id'])
            return dict(code='revoked', cleanupPending=not state['closed'])
        if row['cap'] is None:
            state = self._producer.snapshot()
            if operation != 'retire':
                raise wire.PortError('root_not_admitted')
            budget = None
        else:
            if operation == 'rpc':
                try:
                    # The original producer/registry already returns {raw}.
                    return await self._producer.rpc(row['cap'], payload['raw'])
                except wire.PortError:
                    frame = wire.decode(payload['raw'])
                    reason = self._producer.snapshot(row['cap'])['reason']
                    if (frame['operation'] == 'execute' and all(frame[k] == row['claim'][k]
                            for k in ('bootRef', 'runId', 'generation'))
                            and reason in {'expired', 'clock_invalid', 'configuration_changed', 'configuration_unavailable', 'cancelled'}):
                        # A host refusal is an exact failure ACK, never success
                        # or a reason to replay an earlier provider operation.
                        return dict(raw=wire.canonical({k:v for k,v in frame.items() if k != 'payload'}
                            | dict(code=reason, payload={})))
                    raise
            state = self._producer.snapshot(row['cap'])
            budget = self._producer._owned(row['cap'])['budget']
        return dict(binding={k:row['claim'][k] for k in ('bootRef', 'runId', 'generation')},
            closed=state['closed'], cleanupFailed=state['cleanupFailed'],
            outstanding=budget.snapshot()['modelCallsOutstanding'] if budget else 0)

    async def close(self):
        self._closing = True
        await self._producer.shutdown()
        task = self._processing
        if task is not None and task is not asyncio.current_task() and not task.done():
            await asyncio.wait({task}, timeout=.05)
        if self._producer.snapshot()['closed'] and (task is None or task.done()) and not self._failed:
            self._closed = self._ledger.close() if self._ledger_owner is None else self._ledger_owner.retire(self)
        return self.snapshot()

    def snapshot(self):
        return dict(closing=self._closing, closed=self._closed, failed=self._failed,
            registered=len(self._rows), pending=self._processing is not None and not self._processing.done(),
            roots=self._producer.snapshot(), ledger=self._ledger.snapshot(),
            budgetsCreated=sum(row is not None and row['budget'] is not None for row in self._producer._rows.values()),
            productionReady=False, formalAgentConnected=False)
