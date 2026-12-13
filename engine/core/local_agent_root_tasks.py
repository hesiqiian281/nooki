"""Default-off backend root producer for one fixed local-text task.

The constructor's approval port must come from the trusted main task owner;
request JSON never supplies that port or a budget. Normal HTTP/QQ/Agent routes
do not call this candidate. Real main consent/deployment remain unverified.
"""
import asyncio
import copy
import hashlib
import hmac
import secrets
import time

from . import local_agent_runtime_contract as wire
from .computer_run_budget import ComputerRunBudget
from .local_agent_acceptance import VERSION, _decode
from .local_agent_parent_registry import create_registry
from .local_agent_root_lock import acquire_root, finish_root, root_snapshot, stop_root

INTENT = {"domain": "local-text", "task": "fixed-fixture-metadata"}
_STOP_CODES = frozenset({
    'closed', 'cancelled', 'expired', 'clock_invalid', 'configuration_changed', 'configuration_unavailable',
    'root_not_approved', 'root_parent_sources_required', 'root_admission_failed', 'root_source_unavailable',
    'root_lock_invalid', 'root_lock_denied', 'shared_lock_busy', 'shared_lock_unavailable',
    'parent_registration_denied', 'parent_meter_denied', 'daily_source_unavailable', 'daily_exhausted',
    'daily_parent_denied', 'daily_parent_required', 'daily_policy_changed', 'daily_revoked', 'channel_closed',
})
_ADMISSION_CODES = _STOP_CODES | frozenset({
    'parent_invalid', 'parent_expired', 'parent_binding_denied', 'parent_already_used',
    'parent_reused', 'admission_replayed', 'acceptance_busy', 'acceptance_unavailable',
    'configuration_invalid', 'daily_parent_uncertain', 'daily_parent_exhausted',
})


def _admission_diagnostic(error, stage):
    # Exact exception type + fixed enum only. Never echo arbitrary exception
    # text, proof/nonce/key, request data or a caller-supplied diagnostic dict.
    code = error.args[0] if type(error) is wire.PortError and len(error.args) == 1 else None
    return dict(stage=stage, code=code if type(code) is str and code in _ADMISSION_CODES else
        'cancelled' if isinstance(error, asyncio.CancelledError) else 'admission_exception')


def create_root_tasks(*, enabled=False, **ports):
    if type(enabled) is not bool:
        raise wire.PortError("enablement_invalid")
    return _RootTasks(**ports) if enabled else None


class _RootTasks:
    def __init__(self, *, key, boot_ref, shared_lock, configuration, approve, parent_ports, model_call,
                 clock=time.monotonic, wall=time.time):
        if not all(callable(p) for p in (configuration, approve, parent_ports, model_call, clock, wall)):
            raise wire.PortError("root_ports_invalid")
        self._registry = create_registry(enabled=True, key=key, boot_ref=boot_ref, shared_lock=shared_lock,
            configuration=configuration, model_call=model_call, clock=clock, wall=wall)
        self._key, self._boot, self._lock = key, boot_ref, shared_lock
        self._configuration, self._approve, self._parent_ports = configuration, approve, parent_ports
        self._clock, self._wall = clock, wall
        self._rows, self._caps, self._current = {}, {}, None
        self._closed = False

    def __repr__(self):
        return "<private local-text root producer>"

    def _now(self):
        return self._registry._receiver._now()

    def _owned(self, cap):
        self._registry._receiver._same_loop()
        try:
            row = self._caps.get(cap)
        except TypeError:
            row = None
        if row is None:
            raise wire.PortError("root_capability_denied")
        return row

    def _reason(self, row):
        if row['reason']:
            return row['reason']
        try:
            mono, wall = self._now()
            if mono < row['mono'] or wall < row['wall']:
                return "clock_invalid"
            row['mono'], row['wall'] = mono, wall
            if mono >= row['deadline'] or wall*1000 >= row['expires']:
                return "expired"
            if wire.configuration(self._configuration()) != row['recipient']:
                return "configuration_changed"
            # A synchronous source read also spends the original window.
            after_mono, after_wall = self._now()
            if after_mono < mono or after_wall < wall:
                return "clock_invalid"
            row['mono'], row['wall'] = after_mono, after_wall
            if after_mono >= row['deadline'] or after_wall*1000 >= row['expires']:
                return "expired"
        except Exception:
            return "configuration_unavailable"
        return ""

    def _stop(self, row, reason):
        reason = reason if type(reason) is str and reason in _STOP_CODES else 'root_source_unavailable'
        row['reason'] = row['reason'] or reason
        row['stop'].set()
        if row['lease'] is not None:
            stop_root(row['lease'])
        watcher = row['watcher']
        if watcher is not None and watcher is not asyncio.current_task() and not watcher.done():
            watcher.cancel()  # own timer only; never count a provider as finished

    @staticmethod
    def _observe_approval(task):
        # Consume late exceptions without treating a late True as permission.
        if not task.cancelled():
            task.exception()

    async def accept(self, request_id, intent):
        return await self._accept(request_id, intent)

    async def accept_original(self, raw):
        """Private signed identity plus mandatory LIVE constructor approval.

        A signature never replaces _approve. This is not a public wire route.
        """
        original = _decode(raw, self._key, self._boot)
        return await self._accept(original['runId'], INTENT, original)

    def shorten_original(self, request_id, *, expires_at_ms, remaining_ms):
        self._registry._receiver._same_loop()
        row = self._rows.get(request_id)
        if (row is None or not row['original'] or row['reason'] or row['budget'] is not None
                or not wire.integer(expires_at_ms, row['expires'], 1)
                or not wire.integer(remaining_ms, 30000, 1)):
            raise wire.PortError('root_authority_denied')
        mono, wall = self._now()
        if mono < row['mono'] or wall < row['wall']:
            self._stop(row, 'clock_invalid')
            raise wire.PortError('root_authority_denied')
        row['deadline'] = min(row['deadline'], mono+remaining_ms/1000)
        row['expires'] = min(row['expires'], expires_at_ms)

    async def _accept(self, request_id, intent, original=None):
        self._registry._receiver._same_loop()
        if (type(request_id) is not str or not wire.ID.fullmatch(request_id)
                or not wire.exact(intent, INTENT) or intent != INTENT):
            raise wire.PortError("root_intent_denied")
        if self._closed or request_id in self._rows or len(self._rows) >= 64:
            raise wire.PortError("root_request_reused")
        if self._current is not None and not self.snapshot()['closed']:
            raise wire.PortError("root_busy")
        mono, wall = self._now()
        remaining = min(30000, original['remainingMs'], original['expiresAtMs']-int(wall*1000)) if original else 30000
        row = dict(request=request_id, recipient=None, mono=mono, wall=wall, original=original,
            deadline=mono+remaining/1000, expires=min(int(wall*1000)+30000, original['expiresAtMs']) if original else int(wall*1000)+30000,
            reason='', admission_failure=None, stop=asyncio.Event(),
            approval=None, lease=None, budget=None, ref=None, failed=False, child=False, watcher=None)
        self._rows[request_id] = row
        self._current = row  # reserve before any external await
        approval = waiter = None
        try:
            config = copy.deepcopy(self._configuration())
            recipient = wire.configuration(config)
            row['recipient'] = recipient
            if original and (recipient['revision'] != original['recipientRevision']
                    or config['policyRevision'] != original['policyRevision']
                    or config['networkRevision'] != original['networkRevision']):
                raise wire.PortError('configuration_changed')
            reason = self._reason(row)
            if reason:
                raise wire.PortError(reason)
            approval = asyncio.create_task(self._approve(dict(requestId=request_id, intent=dict(INTENT),
                recipient=dict(recipient), expiresAtMs=row['expires'])))
            row['approval'] = approval
            waiter = asyncio.create_task(row['stop'].wait())
            await asyncio.wait({approval, waiter}, timeout=max(0, row['deadline']-self._clock()),
                               return_when=asyncio.FIRST_COMPLETED)
            reason = self._reason(row)
            if reason or not approval.done():
                raise wire.PortError(reason or "expired")
            if approval.cancelled() or approval.result() is not True:
                raise wire.PortError("root_not_approved")
            # Only this trusted root producer constructs the original budget.
            # All approval wait/source reads spent the original 30-second window.
            budget = ComputerRunBudget(1, max_output_tokens=config['maxOutputTokens'],
                reported_total_limit=config['dailyLimit'], clock=self._clock, started_at=mono)
            row['budget'] = budget
            binding = dict(bootRef=self._boot, runId=request_id, generation=original['generation'] if original else len(self._rows))
            row['binding'] = binding
            row['lease'] = acquire_root(lock=self._lock, budget=budget, binding=binding)
            ports = self._parent_ports(budget, dict(binding))
            if (not wire.exact(ports, {'daily_guard', 'daily_ticket', 'request_meter'})
                    or any(value is None for value in ports.values())):
                raise wire.PortError("root_parent_sources_required")
            reason = self._reason(row)
            if reason:
                raise wire.PortError(reason)
            row['ref'] = self._registry.register(budget, binding=binding, expires_at_ms=row['expires'],
                remaining_ms=max(0, int((row['deadline']-self._clock())*1000)), root_lease=row['lease'], **ports)
            reason = self._reason(row)
            if reason:
                raise wire.PortError(reason)
            cap = object()
            self._caps[cap] = row
            row['watcher'] = asyncio.create_task(self._watch(cap))
            return cap  # private owner identity; never returned by a public route
        except BaseException as error:
            row['admission_failure'] = _admission_diagnostic(error, 'root_prepare')
            code = str(error) if type(error) is wire.PortError and str(error) in _STOP_CODES else 'root_source_unavailable'
            self._stop(row, 'cancelled' if isinstance(error, asyncio.CancelledError) else code)
            if row['lease'] is not None:
                finish_root(row['lease'])
            elif code == 'shared_lock_unavailable':
                row['failed'] = True  # uncertain physical acquire retained by original owner
            if isinstance(error, asyncio.CancelledError):
                raise
            raise wire.PortError(row['reason']) from None
        finally:
            if waiter is not None:
                waiter.cancel()
            if approval is not None and not approval.done():
                approval.cancel()
                approval.add_done_callback(self._observe_approval)

    async def _watch(self, cap):
        row = self._owned(cap)
        while not row['reason']:
            await asyncio.sleep(.02)
            reason = self._reason(row)
            if reason:
                await self.close(cap, reason=reason)
                return  # original borrowed owner retains any still-pending IO

    async def admit_child(self, cap):
        row = self._owned(cap)
        reason = self._reason(row)
        if reason:
            await self.close(cap, reason=reason)
            raise wire.PortError(reason)
        if row['child']:
            raise wire.PortError("root_child_reused")
        row['child'] = True
        config = self._configuration()
        claim = dict(admissionVersion=VERSION, **row['binding'], nonce=secrets.token_hex(24),
            recipientRevision=row['recipient']['revision'], policyRevision=config['policyRevision'],
            networkRevision=config['networkRevision'], expiresAtMs=row['expires'],
            remainingMs=max(0, int((row['deadline']-self._clock())*1000)), localSteps=1, modelSlots=2)
        proof = wire.canonical({'payload':claim, 'mac':hmac.new(self._key,
            (VERSION+'\n'+wire.canonical(claim)).encode(), hashlib.sha256).hexdigest()})
        try:
            return await self._registry.dispatch('admit', dict(parentRef=row['ref'], proof=proof))
        except BaseException as error:
            row['admission_failure'] = _admission_diagnostic(error, 'registry_admit')
            await self.close(cap, reason='root_admission_failed')
            raise

    async def rpc(self, cap, raw):
        row = self._owned(cap)
        reason = self._reason(row)
        if reason:
            await self.close(cap, reason=reason)
            if wire.decode(raw)['operation'] == 'execute':
                raise wire.PortError(reason)
        return await self._registry.dispatch('rpc', dict(parentRef=row['ref'], raw=raw))

    async def close(self, cap, *, reason='closed'):
        row = self._owned(cap)
        self._stop(row, reason)
        watcher = row['watcher']
        if watcher is not None and watcher is not asyncio.current_task():
            try:
                await watcher
            except asyncio.CancelledError:
                pass
        finish_root(row['lease'])  # cannot release while the original child is in flight
        if row['ref'] is not None:
            # shutdown() already revokes every registry row before closing its
            # channel. Later shutdown/transport-failure cleanup must observe
            # that SAME original child, not send on the closed wire or pretend
            # channel closure settled its provider/borrowed physical lock.
            if not self._registry.snapshot()['closed']:
                await self._registry.dispatch('revoke', dict(parentRef=row['ref']))
            await self._registry.observe_retirement(row['ref'])
        return self.snapshot(cap)

    async def cancel(self, request_id):
        self._registry._receiver._same_loop()
        if type(request_id) is not str or not wire.ID.fullmatch(request_id):
            raise wire.PortError("root_intent_denied")
        row = self._rows.get(request_id)
        if row is None:
            if request_id in self._rows:
                return dict(closed=True, cleanupPending=False, cleanupFailed=False)
            if len(self._rows) >= 64:
                raise wire.PortError("root_capacity")
            self._rows[request_id] = None  # cancellation before delivery is a tombstone
            return dict(closed=True, cleanupPending=False, cleanupFailed=False)
        self._stop(row, 'cancelled')
        cap = next((key for key,value in self._caps.items() if value is row), None)
        return await self.close(cap, reason='cancelled') if cap is not None else self.snapshot()

    async def shutdown(self):
        self._closed = True
        row = self._current
        if row is not None:
            await self.cancel(row['request'])
        await self._registry.close()
        return self.snapshot()

    def snapshot(self, cap=None):
        row = self._owned(cap) if cap is not None else self._current
        approval_pending = bool(row and row['approval'] is not None and not row['approval'].done())
        watcher_pending = bool(row and row['watcher'] is not None and not row['watcher'].done())
        lock = root_snapshot(row['lease']) if row and row['lease'] is not None else None
        failed = bool(row and row['failed'] or lock and lock['cleanupFailed'])
        closed = row is None or bool(row['reason'] and not approval_pending and not watcher_pending and not failed
            and (lock is None or lock['closed']))
        return dict(closed=closed, cleanupPending=not closed, cleanupFailed=failed,
            approvalPending=approval_pending, watcherPending=watcher_pending, reason=row['reason'] if row else '',
            budgetCreated=bool(row and row['budget'] is not None),
            admissionFailure=dict(row['admission_failure']) if row and row['admission_failure'] else None,
            productionReady=False, formalAgentConnected=False)
