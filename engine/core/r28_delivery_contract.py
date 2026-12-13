"""New reminders only: host-owned contracts and conservative durable delivery.

No scheduler, QQ client, bot lookup, migration or model calls.  SQLite is the
same installed transaction mechanism used by the existing capability journal;
the DesktopInbox-compatible adapter reuses its Principal/time/text contracts.
The authenticated host verifies a current explicit local request or native
review and constructs fresh Context values. JSON/model booleans are not permits.
"""
from __future__ import annotations

import copy
import hashlib
import json
import re
import sqlite3
import time
import uuid
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

from .desktop_daily_delivery import Principal, LATE_SECONDS, _stamp, _text, preview_reminder

_TAG = re.compile(r'[A-Za-z0-9_.:-]{1,160}')
_SOURCE = re.compile(r'[A-Za-z0-9_-]{1,80}')
_SHA = re.compile(r'[a-f0-9]{64}')
_CHANNELS = {'desktop', 'qq_private'}
_FINAL = {'accepted', 'presented', 'unknown', 'cancelled', 'expired', 'failed'}


def _json(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)


def _digest(value):
    return hashlib.sha256(_json(value).encode('utf-8')).hexdigest()


def _tag(value):
    if not isinstance(value, str) or not _TAG.fullmatch(value):
        raise ValueError('invalid host identity tag')
    return value


def fixed_timezone(value):
    """Frozen offset, not a runtime-local reinterpretation or an unverified IANA alias."""
    if not isinstance(value, str):
        raise ValueError('explicit fixed timezone required')
    if value == 'UTC':
        return timezone.utc
    match = re.fullmatch(r'UTC([+-])(\d{2}):(\d{2})', value or '')
    if not match or int(match[2]) > 14 or int(match[3]) > 59 or int(match[2]) == 14 and int(match[3]):
        raise ValueError('explicit fixed timezone required')
    minutes = (int(match[2]) * 60 + int(match[3])) * (1 if match[1] == '+' else -1)
    return timezone(timedelta(minutes=minutes))


def local_timezone_label():
    offset = datetime.now().astimezone().utcoffset() or timedelta()
    minutes = int(offset.total_seconds() // 60)
    return 'UTC' if not minutes else f"UTC{'+' if minutes >= 0 else '-'}{abs(minutes)//60:02}:{abs(minutes)%60:02}"


@dataclass(frozen=True)
class Target:
    channel: str
    endpoint: str
    bot: str | None = None

    def checked(self):
        if self.channel not in _CHANNELS:
            raise ValueError('unsupported delivery channel')
        _tag(self.endpoint)
        if self.channel == 'qq_private':
            _tag(self.bot)
        elif self.bot is not None:
            raise ValueError('desktop cannot choose QQ bot')
        return self


@dataclass(frozen=True)
class Context:
    owner: str
    persona: str
    creation_channel: str
    creation_endpoint: str
    time_zone: str
    permission_revision: str
    binding_revision: str
    scheduler_owner: str
    creation_bot: str | None = None

    def checked(self):
        for field in ('owner', 'permission_revision', 'binding_revision', 'scheduler_owner'):
            _tag(getattr(self, field))
        if not re.fullmatch(r'p_[a-f0-9]{8}', self.persona or ''):
            raise ValueError('stable role required')
        fixed_timezone(self.time_zone)
        self.default_target().checked()
        return self

    def default_target(self):
        return Target(self.creation_channel, self.creation_endpoint, self.creation_bot)


@dataclass(frozen=True)
class Proposal:
    task_id: str
    nonce: str


class ReceiptUncertain(RuntimeError):
    """An effect may exist; its sending row remains for unknown recovery, never replay."""


class DeliveryCoordinator:
    def __init__(self, path, *, scheduler_owner='r28-desktop', clock=time.time,
                 live=lambda context: True, target_allowed=None, boot_id=None):
        self.path = Path(path)
        if self.path.is_symlink() or self.path.parent.is_symlink() or getattr(self.path.parent, 'is_junction', lambda: False)():
            raise ValueError('delivery store alias rejected')
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.scheduler_owner = _tag(scheduler_owner)
        self.clock, self.live = clock, live
        # A host's explicit recipient permission callback, NOT a memory binding.
        self.target_allowed = target_allowed or (lambda context, target: target == context.default_target())
        self.boot_id = _tag(boot_id or uuid.uuid4().hex)
        self._pending = {}
        self._poisoned = False
        with self._connect() as db:
            db.executescript('''
                CREATE TABLE IF NOT EXISTS tasks (
                    task_id TEXT PRIMARY KEY, source_key TEXT NOT NULL UNIQUE,
                    request_fingerprint TEXT NOT NULL, body TEXT NOT NULL,
                    state TEXT NOT NULL, proposal_boot TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS deliveries (
                    delivery_id TEXT PRIMARY KEY, task_id TEXT NOT NULL,
                    target TEXT NOT NULL, part_index INTEGER NOT NULL,
                    payload TEXT NOT NULL, state TEXT NOT NULL,
                    claim_token TEXT, claim_boot TEXT, receipt TEXT,
                    FOREIGN KEY(task_id) REFERENCES tasks(task_id));
            ''')
        # There is one production scheduling owner. A later boot never retries
        # its predecessor's in-flight rows. A still-valid late business receipt
        # may reconcile the exact old claim, but cannot cause a second send.
        with self._tx() as db:
            db.execute("UPDATE deliveries SET state='unknown' WHERE state='sending' AND claim_boot != ?", (self.boot_id,))
            db.execute("UPDATE tasks SET state='expired' WHERE state='pending' AND proposal_boot != ?", (self.boot_id,))

    def _open(self):
        if self.path.is_symlink() or self.path.parent.is_symlink() or getattr(self.path.parent, 'is_junction', lambda: False)():
            raise ValueError('delivery store alias rejected')
        db = sqlite3.connect(self.path, timeout=5, isolation_level=None)
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA foreign_keys=ON')
        db.execute('PRAGMA synchronous=FULL')
        return db

    @contextmanager
    def _connect(self):
        db = self._open()
        try:
            yield db
        finally:
            db.close()

    @contextmanager
    def _tx(self):
        db = self._open()
        try:
            db.execute('BEGIN IMMEDIATE')
            yield db
            db.execute('COMMIT')
        except BaseException:
            if db.in_transaction:
                db.execute('ROLLBACK')
            raise
        finally:
            db.close()

    def _identity(self, context):
        if type(context) is not Context:
            raise ValueError('host context required')
        context.checked()
        if context.scheduler_owner != self.scheduler_owner or self.live(context) is not True:
            raise ValueError('scheduler or current identity rejected')
        return context

    @staticmethod
    def _belongs(body, context):
        saved = body['context']
        return saved['owner'] == context.owner and saved['persona'] == context.persona

    def _current(self, body, context, *, pending=False):
        if not self._belongs(body, context):
            return False
        saved = body['context']
        if (saved['permission_revision'] != context.permission_revision
                or saved['scheduler_owner'] != context.scheduler_owner):
            return False
        dependent = pending or any(t['channel'] == 'qq_private' or t['channel'] != saved['creation_channel'] for t in body['targets'])
        if dependent and saved['binding_revision'] != context.binding_revision:
            return False
        return all(self.target_allowed(context, Target(**target)) is True for target in body['targets'])

    def prepare(self, context, source_id, source_proof, business, *, now=None,
                targets=None, due_snapshot=None, sticker_id=None, source_kind='host_request'):
        context = self._identity(context)
        now = _stamp(self.clock() if now is None else now)
        if (not isinstance(source_id, str) or not _SOURCE.fullmatch(source_id)
                or not isinstance(source_proof, str) or not _SHA.fullmatch(source_proof)
                or source_kind not in {'host_request', 'legacy_operation'}):
            raise ValueError('host source identity required')
        if type(business) is not dict or set(business) != {'when', 'text'}:
            raise ValueError('model may supply only when and text')
        when = business['when']; text = _text(business['text'])
        if not isinstance(when, str) or not 1 <= len(when) <= 80:
            raise ValueError('invalid reminder phrase')
        targets = list(targets) if targets is not None else [context.default_target()]
        if not 1 <= len(targets) <= 2 or any(type(t) is not Target for t in targets):
            raise ValueError('host target list required')
        for target in targets:
            target.checked()
            if self.target_allowed(context, target) is not True:
                raise ValueError('no explicit target permission')
        encoded_targets = [asdict(target) for target in targets]
        if len({_json(t) for t in encoded_targets}) != len(targets):
            raise ValueError('duplicate endpoint')
        parts = [{'kind': 'reminder', 'text': text}]
        if sticker_id is not None:
            if not isinstance(sticker_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,80}', sticker_id):
                raise ValueError('opaque host sticker id required')
            parts.append({'kind': 'sticker', 'asset_id': sticker_id})
        source_key = _digest([context.owner, context.persona, context.creation_channel, context.creation_endpoint, source_id])
        fingerprint = _digest([asdict(context), source_id, source_proof, source_kind, business, encoded_targets, due_snapshot, parts])
        task_id = 'r_' + source_key[:24]
        with self._tx() as db:
            old = db.execute('SELECT * FROM tasks WHERE source_key=?', (source_key,)).fetchone()
            if old:
                if old['request_fingerprint'] != fingerprint:
                    raise ValueError('same source changed after freeze')
                # No new approval authority, deadline or relative-time parsing.
                for value in self._pending.values():
                    if value.task_id == old['task_id']:
                        return value
                return {'task_id': old['task_id'], 'status': old['state'], 'duplicate': True}
            if db.execute('SELECT COUNT(*) FROM tasks').fetchone()[0] >= 2048:
                raise ValueError('new reminder capacity')
            frozen = preview_reminder(when, now=now) if due_snapshot is None else copy.deepcopy(due_snapshot)
            if type(frozen) is not dict or set(frozen) != {'due_at', 'occurrence'}:
                raise ValueError('invalid frozen occurrence')
            due = _stamp(frozen['due_at'])
            if (not isinstance(frozen['occurrence'], str)
                    or datetime.fromtimestamp(due, fixed_timezone(context.time_zone)).strftime('%Y-%m-%dT%H:%M') != frozen['occurrence']
                    or not now < due <= now + 366 * 86400):
                raise ValueError('frozen timezone or due time mismatch')
            body = {'schema': 1, 'task_id': task_id, 'context': asdict(context),
                    'source_id': source_id, 'source_proof': source_proof, 'source_kind': source_kind,
                    'when': when, 'text': text, 'targets': encoded_targets, 'parts': parts,
                    **frozen, 'created_at': now, 'approval_deadline': min(now + 120, due), 'expires_at': due + LATE_SECONDS}
            db.execute('INSERT INTO tasks VALUES (?,?,?,?,?,?)',
                       (task_id, source_key, fingerprint, _json(body), 'pending', self.boot_id))
        proposal = Proposal(task_id, uuid.uuid4().hex)
        self._pending[proposal.nonce] = proposal
        return proposal

    def review(self, proposal, context):
        self._identity(context)
        if type(proposal) is not Proposal or self._pending.get(proposal.nonce) is not proposal:
            raise ValueError('no live host proposal')
        with self._connect() as db:
            row = db.execute('SELECT * FROM tasks WHERE task_id=?', (proposal.task_id,)).fetchone()
        if not row or row['state'] != 'pending':
            raise ValueError('proposal no longer pending')
        body = json.loads(row['body'])
        if not self._current(body, context, pending=True):
            raise ValueError('proposal identity changed')
        return copy.deepcopy(body)

    def approve(self, proposal, context, *, now=None):
        """Trusted native-consent owner calls this; a copied JSON proposal is rejected."""
        context = self._identity(context)
        body = self.review(proposal, context)
        now = _stamp(self.clock() if now is None else now)
        self._pending.pop(proposal.nonce, None)
        if now >= body['approval_deadline']:
            with self._tx() as db:
                db.execute("UPDATE tasks SET state='expired' WHERE task_id=? AND state='pending'", (proposal.task_id,))
            return {'status': 'expired', 'source': proposal.task_id}
        with self._tx() as db:
            changed = db.execute("UPDATE tasks SET state='scheduled' WHERE task_id=? AND state='pending'", (proposal.task_id,)).rowcount
            if changed != 1:
                raise ValueError('proposal already consumed')
            for target in body['targets']:
                for index, payload in enumerate(body['parts']):
                    delivery_id = _digest([body['task_id'], body['occurrence'], target, index])
                    db.execute('INSERT INTO deliveries VALUES (?,?,?,?,?,?,?,?,?)',
                               (delivery_id, body['task_id'], _json(target), index, _json(payload), 'queued', None, None, None))
        return {'status': 'scheduled', 'source': proposal.task_id, 'due_at': body['due_at']}

    def _get_delivery(self, db, delivery_id):
        return db.execute('SELECT deliveries.*, tasks.body, tasks.state AS task_state FROM deliveries JOIN tasks USING(task_id) WHERE delivery_id=?', (delivery_id,)).fetchone()

    def claim(self, delivery_id, context, *, now=None):
        context = self._identity(context)
        now = _stamp(self.clock() if now is None else now)
        if self._poisoned:
            raise ReceiptUncertain('delivery receipt persistence previously failed')
        with self._tx() as db:
            row = self._get_delivery(db, delivery_id)
            if not row:
                return {'status': 'not_found'}
            body = json.loads(row['body']); target = json.loads(row['target'])
            if not self._belongs(body, context):
                return {'status': 'not_found'}
            if row['state'] != 'queued':
                return {'status': row['state'], 'delivery_id': delivery_id}
            if not self._current(body, context):
                db.execute("UPDATE deliveries SET state='cancelled' WHERE delivery_id=?", (delivery_id,))
                return {'status': 'cancelled', 'delivery_id': delivery_id}
            if now < body['due_at']:
                return {'status': 'not_due'}
            if now >= body['expires_at']:
                db.execute("UPDATE deliveries SET state='expired' WHERE delivery_id=?", (delivery_id,))
                return {'status': 'expired', 'delivery_id': delivery_id}
            if target['channel'] == 'qq_private':
                # There is deliberately no real sender switch or first-bot fallback.
                return {'status': 'qq_disabled', 'delivery_id': delivery_id}
            token = uuid.uuid4().hex
            db.execute("UPDATE deliveries SET state='sending',claim_token=?,claim_boot=? WHERE delivery_id=? AND state='queued'", (token, self.boot_id, delivery_id))
            return {'status': 'claimed', 'delivery_id': delivery_id, 'claim_token': token,
                    'task_id': row['task_id'], 'target': target, 'payload': json.loads(row['payload']),
                    'due_at': body['due_at'], 'occurrence': body['occurrence'], 'late': now - body['due_at'] >= 1800}

    def _write_receipt(self, delivery_id, token, state, receipt):
        with self._tx() as db:
            row = self._get_delivery(db, delivery_id)
            if not row or row['claim_token'] != token:
                raise ValueError('receipt claim mismatch')
            if row['state'] not in {'sending', 'unknown'} and not (row['state'] == 'accepted' and state == 'presented'):
                return {'status': row['state'], 'delivery_id': delivery_id}
            db.execute('UPDATE deliveries SET state=?,receipt=? WHERE delivery_id=?', (state, _json(receipt), delivery_id))
        return {'status': state, 'delivery_id': delivery_id}

    def record_receipt(self, delivery_id, token, *, state, receipt_id=None):
        if state not in {'accepted', 'presented', 'unknown', 'failed'}:
            raise ValueError('receipt state is not business evidence')
        if receipt_id is not None:
            _tag(receipt_id)
        try:
            return self._write_receipt(delivery_id, token, state, {'id': receipt_id, 'at': self.clock()})
        except (OSError, sqlite3.Error):
            self._poisoned = True
            # The previously durable sending claim is the recovery evidence.
            raise ReceiptUncertain('effect may exist; no replay') from None

    def dispatch(self, delivery_id, context, sender, *, now=None):
        claim = self.claim(delivery_id, context, now=now)
        if claim['status'] != 'claimed':
            return claim
        try:
            receipt = sender(copy.deepcopy(claim))
            if type(receipt) is not dict or set(receipt) - {'status', 'receipt_id'} or receipt.get('status') not in {'accepted', 'presented'}:
                raise ValueError('unverified transport receipt')
            return self.record_receipt(delivery_id, claim['claim_token'], state=receipt['status'], receipt_id=receipt.get('receipt_id'))
        except ReceiptUncertain:
            raise
        except Exception:
            return self.record_receipt(delivery_id, claim['claim_token'], state='unknown')

    def list_tasks(self, context):
        context = self._identity(context)
        with self._connect() as db:
            rows = db.execute('SELECT * FROM tasks ORDER BY rowid DESC LIMIT 2048').fetchall()
            output = []
            for row in rows:
                body = json.loads(row['body'])
                if not self._belongs(body, context):
                    continue
                parts = db.execute('SELECT delivery_id,target,part_index,state FROM deliveries WHERE task_id=? ORDER BY target,part_index', (row['task_id'],)).fetchall()
                states = [p['state'] for p in parts]
                state = row['state']
                if states and state == 'scheduled':
                    known = any(s in {'accepted', 'presented'} for s in states)
                    if known and any(s not in {'accepted', 'presented'} for s in states): state = 'partial'
                    elif all(s == 'presented' for s in states): state = 'presented'
                    elif known and all(s in {'accepted', 'presented'} for s in states): state = 'accepted'
                    elif 'unknown' in states: state = 'unknown'
                    elif 'sending' in states: state = 'sending'
                    elif all(s == 'cancelled' for s in states): state = 'cancelled'
                    elif all(s == 'expired' for s in states): state = 'expired'
                    elif all(s == 'failed' for s in states): state = 'failed'
                output.append({'source': row['task_id'], 'text': body['text'], 'due_at': body['due_at'],
                               'status': state, 'time_zone': body['context']['time_zone'],
                               'creation_channel': body['context']['creation_channel'], 'source_kind': body['source_kind'],
                               'targets': body['targets'], 'deliveries': [dict(p) for p in parts],
                               'revision':_digest([row['task_id'],body['due_at'],body['text'],body.get('edit_revision',0)])[:32]})
        return output[:200]

    def edit(self,context,source,when,text,expected_revision,*,now=None):
        """Edit one current queued local task in the existing transaction/store.

        No replacement create, migration, QQ target permission or replay.
        Revision is bound to the displayed exact task; duplicate saves conflict.
        """
        context=self._identity(context);now=_stamp(self.clock() if now is None else now)
        if not isinstance(expected_revision,str) or not re.fullmatch(r'[a-f0-9]{32}',expected_revision):raise ValueError('exact edit revision required')
        text=_text(text);due=preview_reminder(when,now=now)
        with self._tx() as db:
            row=db.execute('SELECT * FROM tasks WHERE task_id=?',(source,)).fetchone()
            if not row:return {'status':'not_current'}
            body=json.loads(row['body'])
            if (not self._belongs(body,context) or not self._current(body,context)
                or row['state']!='scheduled' or body['due_at']<=now
                or body['targets']!=[asdict(context.default_target())]
                or context.creation_channel!='desktop' or len(body['parts'])!=1
                or _digest([source,body['due_at'],body['text'],body.get('edit_revision',0)])[:32]!=expected_revision):return {'status':'not_current'}
            parts=db.execute('SELECT * FROM deliveries WHERE task_id=?',(source,)).fetchall()
            if not parts or any(part['state']!='queued' for part in parts):return {'status':'not_current'}
            body.update(due,text=text,when=when,parts=[{'kind':'reminder','text':text}],expires_at=due['due_at']+LATE_SECONDS,
                        edited_at=now,edit_revision=body.get('edit_revision',0)+1)
            db.execute('UPDATE tasks SET body=? WHERE task_id=?',(_json(body),source))
            db.execute('UPDATE deliveries SET payload=? WHERE task_id=?',(_json(body['parts'][0]),source))
        return {'status':'updated','source':source,'due_at':body['due_at']}

    def cancel(self, context, source):
        context = self._identity(context)
        with self._tx() as db:
            row = db.execute('SELECT * FROM tasks WHERE task_id=?', (source,)).fetchone()
            if not row or not self._belongs(json.loads(row['body']), context):
                return {'status': 'not_found'}
            if row['state'] not in {'pending', 'scheduled'}:
                return {'status': 'not_found'}
            states = [r[0] for r in db.execute('SELECT state FROM deliveries WHERE task_id=?', (source,))]
            if any(state != 'queued' for state in states):
                # Existing UI cancellation never claims to retract an in-flight effect.
                return {'status': 'not_found'}
            db.execute("UPDATE tasks SET state='cancelled' WHERE task_id=?", (source,))
            db.execute("UPDATE deliveries SET state='cancelled' WHERE task_id=? AND state='queued'", (source,))
        return {'status': 'cancelled', 'source': source}

    def invalidate(self, context, *, reason, source_id=None):
        """Invalidate pending permissions; never equate history clearing with cancelling promises."""
        context.checked()
        if reason not in {'recall', 'clear', 'role_switch', 'unbind', 'permission_changed'}:
            raise ValueError('invalid lifecycle reason')
        with self._tx() as db:
            for row in db.execute('SELECT * FROM tasks').fetchall():
                body = json.loads(row['body'])
                if not self._belongs(body, context) or source_id is not None and body['source_id'] != source_id:
                    continue
                if row['state'] == 'pending':
                    db.execute("UPDATE tasks SET state='invalidated' WHERE task_id=?", (row['task_id'],))
                if reason in {'unbind', 'permission_changed'} and row['state'] == 'scheduled':
                    for part in db.execute('SELECT delivery_id,target,state FROM deliveries WHERE task_id=?', (row['task_id'],)).fetchall():
                        target = json.loads(part['target'])
                        dependent = reason == 'permission_changed' or target['channel'] == 'qq_private' or target['channel'] != body['context']['creation_channel']
                        if dependent and part['state'] == 'queued':
                            db.execute("UPDATE deliveries SET state='cancelled' WHERE delivery_id=?", (part['delivery_id'],))
        return {'status': 'invalidated_pending', 'reason': reason}


class UnifiedDesktopInbox:
    """R26 host-compatible adapter for NEW R28 schedules only, no old-store access.

    Root's trusted _create should pass source_id=turn.request_id and
    source_proof=SHA256(turn.source). Omitted values are explicitly marked
    legacy_operation; this fallback does not pretend to prove original speech.
    """
    def __init__(self, path, *, coordinator=None, context_provider=None, clock=time.time,
                 scheduler_owner='r28-desktop', presentation_limit=1):
        if type(presentation_limit) is not int or not 1 <= presentation_limit <= 50:
            raise ValueError('bounded presentation limit required')
        # Existing toast polling presents at most one item per response. Never
        # claim a larger batch and silently strand items its UI skips.
        self.presentation_limit = presentation_limit
        self.clock = clock
        from . import reminders
        from .desktop_daily_delivery import DesktopInbox
        self.shared = reminders.shared_enabled()
        # Original local presentation outbox; schedules themselves now belong
        # to reminders.json. Never copy old SQL tasks or send them again.
        self.shared_inbox = DesktopInbox(Path(path).parent.parent/'r26-capabilities'/'daily-inbox.json') if self.shared else None
        self.coordinator = coordinator or DeliveryCoordinator(path, scheduler_owner=scheduler_owner, clock=clock)
        self.context_provider = context_provider or (lambda p: Context(p.actor, p.persona, 'desktop', 'desktop:local-user',
            local_timezone_label(), 'desktop-v1', 'not-dependent', scheduler_owner))

    def context(self, principal):
        if type(principal) is not Principal:
            raise ValueError('trusted desktop principal required')
        principal.key(); context = self.context_provider(principal)
        if type(context) is not Context or context.owner != principal.actor or context.persona != principal.persona or context.creation_channel != 'desktop':
            raise ValueError('principal/context mismatch')
        return context.checked()

    def create_reminder(self, principal, when, content, operation_id, *, now, due_snapshot=None,
                        source_id=None, source_proof=None, targets=None):
        if not isinstance(operation_id, str) or not _SOURCE.fullmatch(operation_id):
            raise ValueError('host operation required')
        explicit = source_id is not None or source_proof is not None
        if explicit and (source_id is None or source_proof is None):
            raise ValueError('source pair required')
        source_id = source_id if explicit else operation_id
        source_proof = source_proof if explicit else _digest(['legacy-host-operation', operation_id, when, content])
        context = self.context(principal)
        if self.shared:
            if targets is not None:raise ValueError('no implicit cross-channel target')
            from . import reminders
            return reminders.create_local(principal,when,content,operation_id,now=now,due_snapshot=due_snapshot)
        proposal = self.coordinator.prepare(context, source_id, source_proof, {'when': when, 'text': content}, now=now,
            targets=targets, due_snapshot=due_snapshot, source_kind='host_request' if explicit else 'legacy_operation')
        if type(proposal) is dict:
            rows = self.list_reminders(principal)
            old = next(row for row in rows if row['source'] == proposal['task_id'])
            return {'status': old['status'], 'source': old['source'], 'due_at': old['due_at']}
        # Caller is the authorized host callback: explicit local request or
        # native review. A renderer/model-supplied bool is never permission.
        return self.coordinator.approve(proposal, context, now=now)

    def list_reminders(self, principal):
        old=self.coordinator.list_tasks(self.context(principal))
        if not self.shared:return old
        from . import reminders
        current=reminders.local_rows(principal)
        if set(r['source'] for r in old)&set(r['source'] for r in current):raise ValueError('reminder source conflict')
        return old+current

    def poll_due(self, principal, *, now):
        context = self.context(principal); now = _stamp(now)
        output = []
        for task in sorted(self.coordinator.list_tasks(context), key=lambda row: row['due_at']):
            for part in task['deliveries']:
                # Existing R26 endpoint renders reminder text only. A future
                # image adapter must explicitly claim its separate subevent.
                if task['due_at'] > now or part['state'] != 'queued' or part['part_index'] != 0:
                    continue
                if len(output) >= self.presentation_limit:
                    return output
                claim = self.coordinator.claim(part['delivery_id'], context, now=now)
                if claim['status'] == 'claimed':
                    output.append({'event_id': claim['delivery_id'], 'source': claim['task_id'],
                        'occurrence': claim['occurrence'], 'payload': claim['payload'], 'due_at': claim['due_at'],
                        'late': claim['late'], 'status': 'sending'})
        return sorted(output, key=lambda row: row['due_at'])[:self.presentation_limit]

    def pending(self, principal, *, now):
        return self.poll_due(principal, now=now)

    def acknowledge_presented(self, principal, event_id, *, now):
        context = self.context(principal); now = _stamp(now)
        with self.coordinator._connect() as db:
            row = self.coordinator._get_delivery(db, event_id)
        if not row or not self.coordinator._belongs(json.loads(row['body']), context):
            return {'status': 'not_found'}
        body = json.loads(row['body'])
        if row['state'] == 'presented':
            return {'status': 'presented', 'source': row['task_id'], 'occurrence': body['occurrence']}
        if row['state'] not in {'sending', 'accepted'}:
            return {'status': row['state']}
        if not self.coordinator._current(body, context) or now >= body['expires_at']:
            return {'status': 'unknown'}
        result = self.coordinator.record_receipt(event_id, row['claim_token'], state='presented', receipt_id='trusted-desktop-presentation')
        return {**result, 'source': row['task_id'], 'occurrence': body['occurrence']}

    def cancel_reminder(self, principal, source):
        if self.shared:
            from . import reminders
            if any(r['source']==source for r in reminders.local_rows(principal)):
                return reminders.edit_local(principal,source,cancel=True,now=self.clock())
        return self.coordinator.cancel(self.context(principal), source)

    def edit_reminder(self,principal,source,when,text,revision):
        if self.shared:
            from . import reminders
            if any(r['source']==source for r in reminders.local_rows(principal)):
                return reminders.edit_local(principal,source,when=when,text=text,revision=revision,now=self.clock())
        return self.coordinator.edit(self.context(principal),source,when,text,revision,now=self.clock())

    def shared_due(self,principal,*,now):
        if not self.shared:return []
        from . import reminders
        scope=principal.key();out=[]
        for item in reminders.due(datetime.fromtimestamp(now),scope=scope):
            if item.get('delivery_channel')!='desktop' or item.get('persona_id')!=principal.persona:continue
            receipt=self.shared_inbox.enqueue_reminder(principal,item,now=now)
            if receipt['status']not in {'queued','presented'}:continue
            out.append({'event_id':receipt['event_id'],'source':item['id'],'due_at':datetime.strptime(item['occurrence'],'%Y-%m-%dT%H:%M').timestamp(),
                'occurrence':item['occurrence'],'payload':{'kind':'reminder','text':'提醒：'+item['text']},'status':receipt['status']})
        return out[:20]

    def cancel_source(self, principal, source):
        return self.cancel_reminder(principal, source)
