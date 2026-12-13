"""Desktop-only durable inbox. No scheduler, provider, QQ sender or file reader.

Host authenticates the request and constructs Principal; model payloads cannot
supply identity or enable proactive policy. Queued is NOT delivered. Presentation
ACK is separate, and consumers must deduplicate on the stable event ID.
"""
from __future__ import annotations
import copy
import hashlib
import json
import math
import re
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from . import jsonstore

LATE_SECONDS = 12 * 3600  # existing reminders.LATE_WINDOW_H policy
MAX_EVENTS = 2048
MAX_CANCELLED = 512
_ID = re.compile(r'[a-zA-Z0-9_-]{1,80}')


@dataclass(frozen=True)
class Principal:
    actor: str
    persona: str
    scope: str

    def key(self):
        if self.actor != 'local-user' or not re.fullmatch(r'p_[a-f0-9]{8}', self.persona):
            raise ValueError('invalid desktop identity')
        if self.scope != 'desktop:local-user:persona:' + self.persona:
            raise ValueError('scope mismatch')
        return self.scope


@dataclass(frozen=True)
class ProactivePolicy:
    enabled: bool = False
    quiet_start: int = 22
    quiet_end: int = 8
    cooldown: int = 7200
    idle_seconds: int = 1800


def _stamp(value):
    if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
        raise ValueError('invalid time')
    return float(value)


def _text(value):
    if not isinstance(value, str) or not value.strip() or len(value) > 500:
        raise ValueError('invalid message')
    return value.strip()


def sticker_payload(asset_id, allowed_ids):
    """Return only an opaque host-catalog ID. Never accept path, URL or data URI."""
    if not isinstance(asset_id, str) or not _ID.fullmatch(asset_id) or asset_id not in allowed_ids:
        raise ValueError('unknown sticker')
    return {'kind': 'sticker', 'asset_id': asset_id}


_CN_DIGITS = {'零':0, '〇':0, '一':1, '二':2, '两':2, '三':3, '四':4, '五':5, '六':6, '七':7, '八':8, '九':9}
_CN_RUN = r'[零〇一二两三四五六七八九十百千万]+'


def _small_number(raw):
    if re.fullmatch(r'[0-9]+', raw):
        return int(raw)
    # Conservative conventional 0..99; do not guess colloquial 一百二 etc.
    if len(raw)==1 and raw in _CN_DIGITS:
        return _CN_DIGITS[raw]
    m=re.fullmatch(r'([一二两三四五六七八九]?)十([一二三四五六七八九]?)',raw)
    if not m:
        raise ValueError('ambiguous or unsupported Chinese number')
    return _CN_DIGITS.get(m[1],1)*10 + _CN_DIGITS.get(m[2],0)


def preview_reminder(when, *, now, source=None):
    from . import reminders
    now=_stamp(now)
    if not isinstance(when,str) or not 1<=len(when)<=80:
        raise ValueError('invalid time phrase')
    value=re.sub(r'\s+', '', when)
    if re.search(r'左右|大概|差不多|一会|稍后|晚点|过会|待会|刻|每|天天|周|星期|昨|去年', value):
        raise ValueError('ambiguous or recurring time')
    # A literal "两分钟" is unambiguous only in the bound current phrase
    # "两分钟提醒我…". Never infer it from history, malformed JSON or prose.
    bare=re.fullmatch(r'([0-9]+|'+_CN_RUN+r')(分钟|小时)',value)
    if (bare and type(source) is str and 0<len(source)<=1000
            and re.match(r'^(?:请|麻烦)?'+re.escape(value)+r'(?:提醒|叫)我',re.sub(r'\s+','',source))):
        value+='后'
    relative=re.fullmatch(r'([0-9]+|'+_CN_RUN+r')(分钟|小时)后',value)
    if relative:
        count=_small_number(relative[1])
        if count<=0:
            raise ValueError('relative duration must be positive')
        seconds=count*(60 if relative[2]=='分钟' else 3600)
        if seconds>366*86400:
            raise ValueError('relative duration exceeds one year')
        # Round UP to minute precision rather than schedule before requested time.
        due_at=math.ceil((now+seconds)/60)*60
        parsed={'at':datetime.fromtimestamp(due_at).strftime('%Y-%m-%dT%H:%M')}
    else:
        # A partial relative expression must not accidentally become a clock.
        if re.search(r'分钟|小时|之后|以后|前',value):
            raise ValueError('unsupported relative time')
        value=re.sub('('+_CN_RUN+r')点',lambda m:str(_small_number(m[1]))+'点',value)
        value=re.sub(r'(?<=点)('+_CN_RUN+r')(?:分)?',lambda m:str(_small_number(m[1]))+'分',value)
        parsed=({'kind':'once','at':value} if re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}',value)
                else reminders.parse_when(value,now=datetime.fromtimestamp(now)))
        if not parsed or parsed.get('kind')!='once':
            raise ValueError('only explicit once reminders supported')
        due_at=datetime.strptime(parsed['at'],'%Y-%m-%dT%H:%M').timestamp()
    if due_at<=now or due_at-now>366*86400:
        raise ValueError('reminder must be in future within one year')
    return {'due_at':due_at,'occurrence':parsed['at']}


class DesktopInbox:
    def __init__(self, path: Path):
        self.path = Path(path)  # caller supplies private app-data path, never renderer path

    def _load(self):
        data = jsonstore.load(self.path, {'version': 1, 'events': {}, 'cancelled': {}, 'schedules': {}})
        if not isinstance(data, dict) or data.get('version') != 1 or not isinstance(data.get('events'), dict) or not isinstance(data.get('cancelled'), dict):
            raise ValueError('invalid inbox; not overwritten')
        data.setdefault('schedules', {})
        if not isinstance(data['schedules'], dict):
            raise ValueError('invalid schedules')
        return data

    def _change(self, action):
        with jsonstore.lock_for(self.path):
            data = self._load()
            result, changed = action(data)
            if changed:
                jsonstore.dump(self.path, data)
            return copy.deepcopy(result)

    def _enqueue(self, principal, source, occurrence, payload, due_at, now, ttl):
        scope = principal.key(); now = _stamp(now); due_at = _stamp(due_at)
        if not isinstance(source, str) or not _ID.fullmatch(source):
            raise ValueError('invalid source id')
        if not isinstance(occurrence, str) or len(occurrence) > 80:
            raise ValueError('invalid occurrence')
        body = {'scope': scope, 'source': source, 'occurrence': occurrence, 'payload': payload, 'due_at': due_at}
        encoded = json.dumps(body, sort_keys=True, ensure_ascii=False)
        event_id = hashlib.sha256((scope+'|'+source+'|'+occurrence).encode()).hexdigest()
        fingerprint = hashlib.sha256(encoded.encode()).hexdigest()
        def operation(data):
            if scope+'|'+source in data['cancelled']:
                return {'status': 'cancelled', 'event_id': event_id}, False
            existing = data['events'].get(event_id)
            if existing:
                if existing.get('fingerprint') != fingerprint:
                    raise ValueError('occurrence changed; cancel old source before replacement')
                return {'status': existing['status'], 'event_id': event_id}, False
            if now < due_at:
                return {'status': 'not_due'}, False
            if now >= due_at+ttl:
                return {'status': 'expired'}, False
            # Event TTL < retention. Expired IDs may be pruned safely because
            # their original occurrence can never enter the eligibility window.
            data['events'] = {k:v for k,v in data['events'].items() if now-v['due_at'] < 14*86400}
            if len(data['events']) >= MAX_EVENTS:
                raise ValueError('inbox full')
            data['events'][event_id] = {**body, 'fingerprint': fingerprint, 'status': 'queued',
                'expires': due_at+ttl, 'queued_at': now, 'late': now-due_at >= 1800}
            return {'status': 'queued', 'event_id': event_id}, True
        return self._change(operation)

    def enqueue_reminder(self, principal, item, *, now):
        """Input is a host-owned reminders.due() row, not model JSON.
        Only desktop scoped items qualify; QQ items are never mirrored implicitly.
        """
        if not isinstance(item, dict) or item.get('scope') != principal.key() or item.get('enabled', True) is not True:
            raise ValueError('reminder identity/enable mismatch')
        occurrence = item.get('occurrence')
        if not isinstance(occurrence, str):
            raise ValueError('missing occurrence')
        due_at = datetime.strptime(occurrence, '%Y-%m-%dT%H:%M').timestamp()
        return self._enqueue(principal, item.get('id'), occurrence,
            {'kind': 'reminder', 'text': _text(item.get('text'))}, due_at, now, LATE_SECONDS)

    def pending(self, principal, *, now):
        scope=principal.key(); now=_stamp(now)
        def operation(data):
            rows=[]; changed=False
            for event_id,e in data['events'].items():
                if e['scope'] != scope or e['status'] != 'queued':
                    continue
                if now >= e['expires']:
                    e['status']='expired'
                    schedule=data['schedules'].get(e['source'])
                    if schedule and schedule['scope']==scope:
                        schedule['status']='expired'
                    changed=True; continue
                rows.append({'event_id':event_id, 'source':e['source'], 'occurrence':e['occurrence'],
                    'payload':e['payload'], 'due_at':e['due_at'], 'late':e['late'], 'status':'queued'})
            return sorted(rows,key=lambda r:r['due_at'])[:50],changed
        return self._change(operation)

    def acknowledge_presented(self, principal, event_id, *, now):
        """Only a trusted main-frame renderer presentation receipt may call this.
        Does not prove user read it, and never authorizes a QQ send.
        """
        scope=principal.key();now=_stamp(now)
        def operation(data):
            event=data['events'].get(event_id)
            if not event or event['scope'] != scope:
                return {'status':'not_found'},False
            if event['status'] != 'queued':
                return {'status':event['status']},False
            if now >= event['expires']:
                event['status']='expired'
                schedule=data['schedules'].get(event['source'])
                if schedule and schedule['scope']==scope:
                    schedule['status']='expired'
            else:
                event['status']='presented';event['presented_at']=now
                schedule=data['schedules'].get(event['source'])
                if schedule and schedule['scope']==scope:
                    schedule['status']='presented'
            return {'status':event['status'],'source':event['source'],'occurrence':event['occurrence']},True
        return self._change(operation)

    def cancel_reminder(self, principal, source):
        """Cancel only an existing, still-active owned schedule atomically.

        Unlike cancel_source, this UI boundary never manufactures tombstones
        for unknown IDs. The cancelled schedule itself prevents future polling.
        """
        scope = principal.key()
        if not isinstance(source, str) or not _ID.fullmatch(source):
            raise ValueError('invalid source')
        def operation(data):
            schedule = data['schedules'].get(source)
            if (not schedule or schedule.get('scope') != scope
                    or schedule.get('status') not in {'scheduled', 'queued'}):
                return {'status': 'not_found'}, False
            schedule['status'] = 'cancelled'
            for event in data['events'].values():
                if (event.get('scope') == scope and event.get('source') == source
                        and event.get('status') == 'queued'):
                    event['status'] = 'cancelled'
            return {'status': 'cancelled', 'source': source}, True
        return self._change(operation)

    def cancel_source(self, principal, source):
        scope=principal.key()
        if not isinstance(source,str) or not _ID.fullmatch(source):
            raise ValueError('invalid source')
        def operation(data):
            key=scope+'|'+source
            if key not in data['cancelled'] and len(data['cancelled']) >= MAX_CANCELLED:
                raise ValueError('cancellation ledger full')
            data['cancelled'][key]=True
            schedule=data['schedules'].get(source)
            if schedule and schedule['scope']==scope:
                schedule['status']='cancelled'
            for event in data['events'].values():
                if event['scope']==scope and event['source']==source and event['status']=='queued':
                    event['status']='cancelled'
            return {'status':'cancelled'},True
        return self._change(operation)

    def enqueue_proactive(self, principal, text, *, now, policy=ProactivePolicy(), last_activity, local_hour):
        principal.key();now=_stamp(now);last_activity=_stamp(last_activity)
        if not isinstance(policy,ProactivePolicy) or policy.enabled is not True:
            return {'status':'disabled'}
        if type(local_hour) is not int or not 0 <= local_hour <= 23:
            raise ValueError('invalid local hour')
        if not 0<=policy.quiet_start<=23 or not 0<=policy.quiet_end<=23 or policy.cooldown<3600 or policy.idle_seconds<600:
            raise ValueError('invalid policy')
        quiet=(policy.quiet_start<=local_hour<policy.quiet_end if policy.quiet_start<policy.quiet_end
               else local_hour>=policy.quiet_start or local_hour<policy.quiet_end)
        if quiet or now-last_activity<policy.idle_seconds:
            return {'status':'quiet_or_active'}
        with jsonstore.lock_for(self.path):
            data=self._load()
            last=max((e['queued_at'] for e in data['events'].values() if e['scope']==principal.scope and e['payload'].get('kind')=='proactive'),default=0)
            if now-last<policy.cooldown:
                return {'status':'cooldown'}
            return self._enqueue(principal,'proactive',str(int(now)),{'kind':'proactive','text':_text(text)},now,now,3600)


    def create_reminder(self, principal, when, content, operation_id, *, now, due_snapshot=None):
        """Call ONLY after host's current operation confirmation. No model boolean
        creates authority. operation_id comes from the consumed host ticket.
        """
        scope=principal.key();now=_stamp(now);content=_text(content)
        if not isinstance(operation_id,str) or not _ID.fullmatch(operation_id):
            raise ValueError('invalid confirmed operation')
        if not isinstance(when,str) or not 1<=len(when)<=80:
            raise ValueError('invalid time phrase')
        request_hash=hashlib.sha256(json.dumps([scope,when,content,due_snapshot],sort_keys=True,ensure_ascii=False).encode()).hexdigest()
        source='r_'+hashlib.sha256((scope+'|'+operation_id).encode()).hexdigest()[:24]
        def operation(data):
            old=data['schedules'].get(source)
            if old:
                if old['request_hash']!=request_hash:
                    raise ValueError('operation arguments changed')
                return {'status':old['status'],'source':source,'due_at':old['due_at']},False
            frozen=preview_reminder(when,now=now) if due_snapshot is None else dict(due_snapshot)
            if set(frozen)!={'due_at','occurrence'}:
                raise ValueError('invalid frozen time')
            due_at=_stamp(frozen['due_at'])
            if due_at != datetime.strptime(frozen['occurrence'],'%Y-%m-%dT%H:%M').timestamp() or due_at<=now or due_at-now>366*86400:
                raise ValueError('frozen time expired or invalid')
            if len(data['schedules'])>=MAX_EVENTS:
                raise ValueError('schedule ledger full')
            data['schedules'][source]={'scope':scope,'text':content,'due_at':due_at,
                'occurrence':frozen['occurrence'],'status':'scheduled','request_hash':request_hash,'created_at':now}
            return {'status':'scheduled','source':source,'due_at':due_at},True
        return self._change(operation)

    def list_reminders(self, principal):
        scope=principal.key()
        with jsonstore.lock_for(self.path):
            return [{'source':source,'text':s['text'],'due_at':s['due_at'],'status':s['status']}
                for source,s in self._load()['schedules'].items() if s['scope']==scope][-200:]

    def poll_due(self, principal, *, now):
        scope=principal.key();now=_stamp(now)
        with jsonstore.lock_for(self.path):
            schedules=copy.deepcopy(self._load()['schedules'])
            for source,s in schedules.items():
                if s['scope']!=scope or s['status'] not in {'scheduled','queued'} or now<s['due_at']:
                    continue
                receipt=self._enqueue(principal,source,s['occurrence'],
                    {'kind':'reminder','text':s['text']},s['due_at'],now,LATE_SECONDS)
                def update(data):
                    current=data['schedules'].get(source)
                    if current and current['status'] in {'scheduled','queued'} and current['status']!=receipt['status']:
                        current['status']=receipt['status']
                        return None,True
                    return None,False
                self._change(update)
            return self.pending(principal,now=now)
