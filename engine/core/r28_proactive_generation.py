"""Bounded proactive generation over the existing local ProactiveOutbox.

No scheduler, HTTP route, credential reader, QQ sender or default model provider.
The host must inject a provider and a live native-authority closure. A serialized
``approved`` field cannot mint a permit. Amounts are integer risk units supplied
by that host after pricing review; this module never claims a supplier hard cap.
"""
from __future__ import annotations

import asyncio
import copy
from contextlib import contextmanager
from dataclasses import dataclass
import json
import math
import os
from pathlib import Path
import re
import time
import uuid

from . import jsonstore
from .desktop_daily_delivery import Principal, _stamp

WINDOW_SECONDS = 86400
MAX_ATTEMPTS = 4096
CHANNELS = frozenset({'desktop', 'qq_private'})
REASONS = frozenset({'chat', 'task_start', 'task_end', 'switch', 'clear', 'unbind',
                     'recall', 'cancel', 'disable'})


@dataclass(frozen=True)
class HostState:
    principal_key: str
    active_persona: str
    binding_revision: str
    local_hour: int
    sleeping: bool
    chatting: bool


@dataclass(frozen=True)
class GenerationRequest:
    generation_id: str
    model_id: str
    max_output_tokens: int
    deadline: float


@dataclass(frozen=True)
class GenerationResult:
    text: str
    output_tokens: int
    model_id: str
    finish_reason: str = 'stop'


@dataclass(eq=False, frozen=True, repr=False)
class _Permit:
    principal_key: str
    binding_revision: str
    model_id: str
    expires_at: float
    max_calls: int
    max_output_tokens: int
    reserve_micros: int
    budget_micros: int
    authority: object
    nonce: str


class ControlledGenerator:
    """One host-owned controller per ledger. All money risk stays reserved.

    ``snapshot(Principal) -> HostState`` must derive identity, active role,
    binding revision, quiet hour and busy/sleep state from trusted host data.
    ``await provider(Principal, GenerationRequest) -> GenerationResult`` must
    validate transport usage/model/finish metadata; never derive it from model
    prose. Its task context and credential policy remain the host's job.

    Use this controller's pending/acknowledge wrappers, not raw outbox methods,
    so permission and binding are rechecked immediately before presentation.
    ``cancel`` revokes authority but does not pretend in-flight work settled;
    shutdown callers must await ``wait_idle`` before reporting child completion.
    """
    def __init__(self, outbox, ledger_path, *, snapshot, provider=None,
                 clock=time.time, session_id=None):
        self.outbox = outbox
        self.path = Path(ledger_path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        if self.path.is_symlink() or self.path.parent.is_symlink():
            raise ValueError('ledger alias rejected')
        self.snapshot = snapshot
        self.provider = provider
        self.clock = clock
        self.session_id = session_id or uuid.uuid4().hex
        self._permits = {}
        self._pending_permits = {}
        self._running = {}
        self._broken = False

    @contextmanager
    def _locked(self):
        """Short OS/process lock; never held across provider awaits."""
        with jsonstore.lock_for(self.path):
            lock = self.path.with_name(self.path.name + '.lock')
            if lock.is_symlink():
                raise ValueError('ledger lock alias rejected')
            fd = os.open(lock, os.O_CREAT | os.O_RDWR, 0o600)
            acquired = False
            try:
                if os.fstat(fd).st_size == 0:
                    os.write(fd, b'0')
                os.lseek(fd, 0, os.SEEK_SET)
                if os.name == 'nt':
                    import msvcrt
                    msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                acquired = True
                yield
            finally:
                if acquired:
                    os.lseek(fd, 0, os.SEEK_SET)
                    if os.name == 'nt':
                        import msvcrt
                        msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
                    else:
                        import fcntl
                        fcntl.flock(fd, fcntl.LOCK_UN)
                os.close(fd)

    def _read(self):
        # Never fall back to an older backup which may predate a paid reserve.
        if not self.path.exists():
            if any(self.path.with_name(self.path.name + suffix).exists()
                   for suffix in ('.bak', '.tmp', '.corrupt')):
                raise ValueError('ledger recovery requires explicit review')
            return {'schema': 1, 'scopes': {}}
        if self.path.is_symlink() or self.path.stat().st_size > 4_000_000:
            raise ValueError('ledger size or alias rejected')
        data = json.loads(self.path.read_text(encoding='utf-8'))
        if (type(data) is not dict or data.get('schema') != 1
                or type(data.get('scopes')) is not dict or len(data['scopes']) > 128):
            raise ValueError('invalid generation ledger')
        return data

    def _change(self, principal, operation):
        key = principal.key()
        if self._broken:
            raise ValueError('generation ledger unavailable')
        try:
            with self._locked():
                data = self._read()
                if key not in data['scopes'] and len(data['scopes']) >= 128:
                    raise ValueError('generation scope capacity')
                row = data['scopes'].setdefault(key, {
                    'session': self.session_id, 'epoch': 0, 'last_activity': 0,
                    'last_started': 0, 'faulted': False, 'attempts': [],
                    'activity_ids': [], 'busy_until': {}, 'pending': {}})
                if (type(row) is not dict or type(row.get('attempts')) is not list
                        or len(row['attempts']) > MAX_ATTEMPTS
                        or type(row.get('epoch')) is not int
                        or type(row.get('faulted')) is not bool):
                    raise ValueError('invalid generation scope')
                _stamp(row['last_started']); _stamp(row['last_activity'])
                if type(row.get('pending')) is not dict or type(row.get('busy_until')) is not dict or type(row.get('activity_ids')) is not list:
                    raise ValueError('invalid generation metadata')
                for item in row['attempts']:
                    if type(item) is not dict or type(item.get('risk_micros')) is not int or item['risk_micros'] < 0:
                        raise ValueError('invalid generation reservation')
                    _stamp(item['started'])
                for until in row['busy_until'].values():
                    _stamp(until)
                changed = False
                if row.get('session') != self.session_id:
                    row.update(session=self.session_id, pending={}, epoch=row['epoch'] + 1)
                    for item in row['attempts']:
                        if item.get('status') == 'reserved':
                            item['status'] = 'unknown'
                            row['faulted'] = True
                    changed = True
                result, dirty = operation(row)
                if changed or dirty:
                    jsonstore.dump(self.path, data)
                return copy.deepcopy(result)
        except Exception:
            self._broken = True
            raise

    def _policy(self, principal):
        return self.outbox._change(principal, lambda row: ({
            key: row[key] for key in ('enabled', 'epoch', 'quiet_start', 'quiet_end',
                                     'cooldown', 'idle', 'last_activity',
                                     'last_offered', 'pending')}, False))

    def _live(self, principal):
        state = self.snapshot(principal)
        if (type(state) is not HostState or state.principal_key != principal.key()
                or state.active_persona != principal.persona
                or type(state.binding_revision) is not str
                or not 1 <= len(state.binding_revision) <= 160
                or type(state.local_hour) is not int or not 0 <= state.local_hour <= 23
                or type(state.sleeping) is not bool or type(state.chatting) is not bool):
            for permit in list(self._permits.values()):
                if permit.principal_key == principal.key():
                    self.revoke(permit)
            raise ValueError('trusted live identity unavailable')
        return state

    def issue_permit(self, principal, *, authority, expires_at, model_id='deepseek-flash',
                     max_calls=2, max_output_tokens=1200,
                     reserve_micros=2106752, budget_micros=4220000):
        """Host-only call after native confirmation; never register as model tool."""
        state = self._live(principal)
        now = _stamp(self.clock())
        if (not callable(authority) or authority() is not True
                or type(model_id) is not str or not re.fullmatch(r'[a-zA-Z0-9_.-]{1,80}', model_id)
                or type(expires_at) not in (int, float) or not math.isfinite(expires_at)
                or not now < expires_at <= now + WINDOW_SECONDS
                or type(max_calls) is not int or not 1 <= max_calls <= 2
                or type(max_output_tokens) is not int or not 1 <= max_output_tokens <= 4096
                or type(reserve_micros) is not int or not 1 <= reserve_micros <= 10**12
                or type(budget_micros) is not int or not reserve_micros <= budget_micros <= 10**12):
            raise ValueError('invalid host generation authority')
        permit = _Permit(principal.key(), state.binding_revision, model_id, float(expires_at),
                         max_calls, max_output_tokens, reserve_micros, budget_micros,
                         authority, uuid.uuid4().hex)
        self._permits[permit.nonce] = permit
        return permit

    def _permit(self, principal, permit, state, now):
        try:
            return (type(permit) is _Permit and self._permits.get(permit.nonce) is permit
                    and permit.principal_key == principal.key()
                    and permit.binding_revision == state.binding_revision
                    and now < permit.expires_at and permit.authority() is True)
        except Exception:
            return False

    def _capture(self, principal, permit):
        now = _stamp(self.clock())
        state = self._live(principal)
        if not self._permit(principal, permit, state, now):
            return None
        policy = self._policy(principal)
        row = self._change(principal, lambda row: (row, False))
        if row['faulted'] or not policy['enabled']:
            return None
        checked = dict(policy, last_activity=max(policy['last_activity'], row['last_activity']))
        busy = state.chatting or any(until > now for until in row['busy_until'].values())
        if not self.outbox._allowed(checked, now, state.local_hour, state.sleeping, busy):
            return None
        return {'now': now, 'state': state, 'policy': policy, 'row': row,
                'context': (row['epoch'], policy['epoch'], state.binding_revision)}

    async def generate(self, principal, permit):
        """Reserve then make at most one provider call; never automatically retry."""
        principal.key()
        if self.provider is None:
            return {'status': 'provider_unavailable'}
        if principal.key() in self._running:
            return {'status': 'inflight'}
        try:
            captured = self._capture(principal, permit)
            if captured is None:
                return {'status': 'suppressed'}
            if captured['policy']['pending'] is not None:
                if self.pending(principal):
                    return {'status': 'pending'}
                captured = self._capture(principal, permit)
                if captured is None:
                    return {'status': 'suppressed'}
            now = captured['now']
            generation_id = uuid.uuid4().hex
            def reserve(row):
                active = [r for r in row['attempts'] if now - WINDOW_SECONDS < r['started']]
                if (row['faulted'] or row['epoch'] != captured['row']['epoch']
                        or now < row['last_started']
                        or now - max(row['last_started'], captured['policy']['last_offered']) < captured['policy']['cooldown']):
                    return {'status': 'cooldown_or_changed'}, False
                if (len(active) >= permit.max_calls
                        or sum(r['risk_micros'] for r in active) + permit.reserve_micros > permit.budget_micros
                        or len(row['attempts']) >= MAX_ATTEMPTS):
                    return {'status': 'budget_or_calls'}, False
                row['attempts'].append({'id': generation_id, 'session': self.session_id,
                    'started': now, 'status': 'reserved', 'risk_micros': permit.reserve_micros,
                    'max_output_tokens': permit.max_output_tokens, 'model_id': permit.model_id})
                row['last_started'] = now
                return {'status': 'reserved'}, True
            decision = self._change(principal, reserve)
            if decision['status'] != 'reserved':
                return decision
        except Exception:
            return {'status': 'blocked'}
        self._running[principal.key()] = asyncio.current_task()
        try:
            before = self._capture(principal, permit)
            if before is None or before['context'] != captured['context']:
                self._finish(principal, generation_id, 'cancelled_before_send')
                return {'status': 'suppressed'}
            request = GenerationRequest(generation_id, permit.model_id, permit.max_output_tokens,
                                        min(permit.expires_at, now + 120))
            result = await asyncio.wait_for(self.provider(principal, request),
                                            max(.001, request.deadline - self.clock()))
            if (type(result) is not GenerationResult or type(result.text) is not str
                    or not result.text.strip() or len(result.text) > 280
                    or any(ord(c) < 32 and c not in '\n\t' for c in result.text)
                    or type(result.output_tokens) is not int
                    or not 1 <= result.output_tokens <= permit.max_output_tokens
                    or result.model_id != permit.model_id or result.finish_reason != 'stop'):
                raise ValueError('provider result not complete')
            after = self._capture(principal, permit)
            if after is None or after['context'] != captured['context']:
                self._finish(principal, generation_id, 'discarded')
                return {'status': 'discarded'}
            offered = self.outbox.offer(principal, result.text,
                now=after['now'], local_hour=after['state'].local_hour,
                expected_epoch=after['policy']['epoch'], sleeping=after['state'].sleeping,
                chatting=after['state'].chatting)
            if offered['status'] != 'queued':
                self._finish(principal, generation_id, 'discarded')
                return {'status': 'discarded'}
            event_id = offered['event_id']
            self._pending_permits[event_id] = permit
            def queued(row):
                if (row['epoch'] != captured['row']['epoch']
                        or self._permits.get(permit.nonce) is not permit
                        or self.clock() >= permit.expires_at):
                    return False, False
                row['pending'][event_id] = {'generation_id': generation_id,
                    'context': list(captured['context']),
                    'session': self.session_id}
                for item in row['attempts']:
                    if item['id'] == generation_id:
                        item['status'] = 'queued'
                return True, True
            if not self._change(principal, queued):
                self._pending_permits.pop(event_id, None)
                self.outbox.cancel(principal)
                self._finish(principal, generation_id, 'discarded')
                return {'status': 'discarded'}
            return {'status': 'queued', 'event_id': event_id}
        except BaseException as error:
            try:
                self._finish(principal, generation_id, 'unknown', faulted=True)
                self.outbox.cancel(principal)
            except Exception:
                self._broken = True
            if not isinstance(error, Exception):
                raise
            return {'status': 'unknown'}
        finally:
            self._running.pop(principal.key(), None)

    def _finish(self, principal, generation_id, status, *, faulted=False):
        def finish(row):
            for item in row['attempts']:
                if item['id'] == generation_id:
                    if item['status'] != 'unknown':
                        item['status'] = status
            if faulted:
                row['faulted'] = True
            return None, True
        self._change(principal, finish)

    def pending(self, principal):
        """Mandatory last server-side presentation check; no provider call."""
        try:
            row = self._change(principal, lambda row: (row, False))
            policy = self._policy(principal)
            current = policy['pending']
            if current is None:
                return []
            event_id = current['event_id']
            context = row['pending'].get(event_id)
            permit = self._pending_permits.get(event_id) if context else None
            captured = self._capture(principal, permit)
            if (not context or context['session'] != self.session_id or captured is None
                    or tuple(context['context']) != captured['context']):
                self.outbox.cancel(principal)
                self._pending_permits.pop(event_id, None)
                return []
            rows = self.outbox.pending(principal, now=captured['now'],
                local_hour=captured['state'].local_hour, sleeping=captured['state'].sleeping,
                chatting=captured['state'].chatting)
            if not rows:
                self._pending_permits.pop(event_id, None)
            return rows
        except Exception:
            try:
                self.outbox.cancel(principal)
            except Exception:
                pass
            return []

    def acknowledge(self, principal, event_id):
        rows = self.pending(principal)
        if not any(item['event_id'] == event_id for item in rows):
            return {'status': 'not_found'}
        row = self._change(principal, lambda row: (row, False))
        context = row['pending'].get(event_id)
        permit = self._pending_permits.get(event_id) if context else None
        captured = self._capture(principal, permit)
        if not context or captured is None or tuple(context['context']) != captured['context']:
            self.outbox.cancel(principal)
            return {'status': 'not_found'}
        state = captured['state']
        result = self.outbox.acknowledge(principal, event_id, now=captured['now'],
            local_hour=state.local_hour, sleeping=state.sleeping, chatting=state.chatting)
        def remove(row):
            row['pending'].pop(event_id, None)
            return None, True
        self._change(principal, remove)
        self._pending_permits.pop(event_id, None)
        return result

    def activity(self, principal, *, channel, source_id, reason='chat', busy_for=0):
        if (channel not in CHANNELS or reason not in REASONS or type(source_id) is not str
                or not re.fullmatch(r'[a-zA-Z0-9_-]{1,100}', source_id)
                or type(busy_for) not in (int, float) or not math.isfinite(busy_for)
                or not 0 <= busy_for <= 1800):
            raise ValueError('invalid host activity metadata')
        now = _stamp(self.clock())
        event_key = channel + '|' + reason + '|' + source_id
        def record(row):
            if event_key in row['activity_ids']:
                return {'status': 'duplicate'}, False
            row['activity_ids'] = (row['activity_ids'] + [event_key])[-256:]
            row['last_activity'] = max(row['last_activity'], now)
            row['busy_until'][channel] = now + busy_for
            row['epoch'] += 1
            row['pending'] = {}
            return {'status': 'activity_recorded'}, True
        result = self._change(principal, record)
        if result['status'] != 'duplicate':
            self.outbox.activity(principal, now=now)
            for event_id, permit in list(self._pending_permits.items()):
                if permit.principal_key == principal.key():
                    self._pending_permits.pop(event_id, None)
        if reason in {'switch', 'clear', 'unbind', 'recall', 'disable', 'cancel'}:
            for permit in list(self._permits.values()):
                if permit.principal_key == principal.key():
                    self._permits.pop(permit.nonce, None)
        return result

    def revoke(self, permit):
        if type(permit) is _Permit and self._permits.get(permit.nonce) is permit:
            self._permits.pop(permit.nonce)
            for event_id, candidate in list(self._pending_permits.items()):
                if candidate is permit:
                    self._pending_permits.pop(event_id, None)

    def cancel(self, principal, *, reason='cancel'):
        result = self.activity(principal, channel='desktop', source_id=uuid.uuid4().hex, reason=reason)
        self.outbox.cancel(principal)
        return {**result, 'status': 'cancelling' if principal.key() in self._running else 'cancelled',
                'inflight': principal.key() in self._running}

    async def wait_idle(self):
        tasks = [task for task in self._running.values() if task is not asyncio.current_task()]
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        return {'inflight': len(self._running)}

    def status(self, principal: Principal):
        try:
            now = _stamp(self.clock())
            row = self._change(principal, lambda row: (row, False))
            active = [r for r in row['attempts'] if now - WINDOW_SECONDS < r['started']]
            try:
                live = self._live(principal)
            except Exception:
                live = None
            return {'provider_connected': self.provider is not None, 'enabled': self._policy(principal)['enabled'],
                    'inflight': principal.key() in self._running, 'faulted': row['faulted'],
                    'calls_24h': len(active), 'reserved_calls_24h': len(active),
                    'reserved_risk_micros_24h': sum(r['risk_micros'] for r in active),
                    'runtime_permit': live is not None and any(self._permit(principal, p, live, now)
                                          for p in self._permits.values())}
        except Exception:
            return {'provider_connected': self.provider is not None, 'enabled': False,
                    'inflight': principal.key() in self._running, 'faulted': True,
                    'runtime_permit': False}
