"""Default-off frozen Chat Completions / single-attempt OFFLINE adapter.

No config/secret reader, application import, budget/store constructor or usage
writer. Only the existing synthetic meter AND exact HTTPX MockTransport can
send. Ordinary llm._post, QQ and production provider profiles stay untouched.
"""
import asyncio
import hashlib
import json
import math
import weakref

SERIALIZER = 'frozen-json-utf8-v1'
_FROZEN = weakref.WeakKeyDictionary()
_BOUND = weakref.WeakSet()


class FrozenSendError(ValueError):
    pass


class _FrozenRequest:
    __slots__ = ('__weakref__',)
    def __repr__(self):return '<private frozen request>'


def _bounded_json_bytes(body):
    count = 0
    def visit(v, depth=0):
        nonlocal count
        count += 1
        if count > 512 or depth > 12:raise ValueError()
        if v is None or type(v) is bool:return
        if type(v) is int and abs(v) <= 9007199254740991:return
        if type(v) is float and math.isfinite(v):return
        if type(v) is str:v.encode('utf-8',errors='strict'); return
        if type(v) is list:
            for x in v:visit(x,depth+1)
            return
        if type(v) is dict and all(type(k) is str for k in v):
            for k,x in v.items():k.encode('utf-8',errors='strict'); visit(x,depth+1)
            return
        raise ValueError()
    try:
        visit(body)
        raw = json.dumps(body,sort_keys=True,separators=(',',':'),ensure_ascii=False,allow_nan=False).encode('utf-8')
        if len(raw) > 16384:raise ValueError()
        return raw
    except (ValueError,TypeError,UnicodeError,RecursionError):
        raise FrozenSendError('frozen_request_denied') from None


def _encode(body):
    try:
        raw = _bounded_json_bytes(body)
        base = {'model','messages','max_tokens','stream'}
        optional = {'temperature','top_p','frequency_penalty','presence_penalty','tools','tool_choice','parallel_tool_calls'}
        if (type(body) is not dict or not base <= set(body) <= base|optional
                or type(body['model']) is not str or not 1 <= len(body['model']) <= 80
                or type(body['max_tokens']) is not int or not 1 <= body['max_tokens'] <= 32768
                or body['stream'] is not False or type(body['messages']) is not list
                or not 1 <= len(body['messages']) <= 32
                or any(type(m) is not dict or set(m) != {'role','content'} or type(m['role']) is not str
                    or m['role'] not in {'system','user','assistant'} or type(m['content']) is not str for m in body['messages'])):
            raise ValueError()
        if (any(k in body and type(body[k]) not in (int,float) for k in
                    ('temperature','top_p','frequency_penalty','presence_penalty'))
                or 'tools' in body and (type(body['tools']) is not list or len(body['tools']) > 8
                    or any(type(t) is not dict for t in body['tools']))
                or 'parallel_tool_calls' in body and type(body['parallel_tool_calls']) is not bool):
            raise ValueError()
        return raw
    except (ValueError,TypeError,UnicodeError,RecursionError):
        raise FrozenSendError('frozen_request_denied') from None


def freeze_request(*, enabled=False, body=None):
    if type(enabled) is not bool:raise FrozenSendError('enablement_invalid')
    if not enabled:return None
    raw = _encode(body)
    token = _FrozenRequest()
    _FROZEN[token] = raw
    return token  # serialization identity only, never permission to send


def request_metadata(token):
    try:raw = _FROZEN[token] if type(token) is _FrozenRequest else None
    except (KeyError,TypeError):raw = None
    if raw is None:raise FrozenSendError('frozen_request_unowned')
    return dict(serializer=SERIALIZER,bodyHash=hashlib.sha256(raw).hexdigest(),serializedBytes=len(raw))


def create_offline_frozen_sender(*, enabled=False, **ports):
    if type(enabled) is not bool:raise FrozenSendError('enablement_invalid')
    return _Sender(**ports) if enabled else None


class _Sender:
    def __init__(self, *, meter, budget, binding, configuration, transport):
        import httpx
        from .local_agent_request_meter import _Meter, _BOUND as original_meters
        from . import local_agent_runtime_contract as wire
        if (type(meter) is not _Meter or meter in _BOUND or meter._budget is not budget
                or original_meters.get(budget,lambda:None)() is not meter
                or not wire.binding(binding) or meter._binding != binding or meter._rows
                or meter._stop or meter._expected != budget.requests or not meter._settlement
                or not callable(configuration) or type(transport) is not httpx.MockTransport):
            raise FrozenSendError('offline_sender_ports_denied')
        self._httpx, self._wire = httpx, wire
        self._meter, self._budget, self._binding = meter, budget, dict(binding)
        self._configuration, self._transport = configuration, transport
        _BOUND.add(meter)  # reserve before configuration callbacks can re-enter
        try:
            config = configuration()
            self._pin = wire.canonical(config)
            recipient = wire.configuration(config)
            # Even an accidental future transport change cannot point this
            # owned diagnostic at a real provider. No auth header is accepted.
            from urllib.parse import urlsplit
            host = urlsplit(config['endpoint']).hostname
            if not host or not host.endswith('.invalid'):raise ValueError()
            self._url = config['endpoint'].rstrip('/')+'/chat/completions'
            self._recipient = recipient
        except Exception:raise FrozenSendError('offline_recipient_denied') from None
        if meter._stop or meter._expected != budget.requests or meter._rows:
            raise FrozenSendError('offline_sender_parent_changed')
        self._spent, self._jobs, self._records = set(), set(), []
        self._checking = False
        self._stop, self._cleanup_failed = '', False

    def _live(self, claim, number, body):
        if self._stop:raise FrozenSendError(self._stop)
        if self._wire.canonical(self._configuration()) != self._pin:
            raise FrozenSendError('frozen_configuration_changed')
        self._meter._guard()  # original service/parent, original counters and deadline
        pinned = self._meter.dispatch_body(claim,number,body)  # no callback/await after source reads
        if (self._stop or self._meter._stop or self._meter._budget is not self._budget
                or self._meter._binding != self._binding or self._budget.requests != number
                or self._meter._expected != number or self._meter._rows.get(claim,{}).get('number') != number
                or self._meter._limits != (self._budget.max_requests,self._budget.max_output_tokens,self._budget.reported_total_limit)):
            raise FrozenSendError('frozen_parent_changed')
        return pinned

    def send(self, body):
        # Synchronous capture: mutation before the returned actual Task runs
        # cannot change either its HTTP bytes or the original meter's bodyHash.
        if self._checking:
            self._stop = self._stop or 'frozen_reentrant_send'
            raise FrozenSendError(self._stop)
        self._checking = True
        try:
            if self._stop:raise FrozenSendError(self._stop)
            frozen = freeze_request(enabled=True,body=body)
            raw = _FROZEN[frozen]
            matches = [(c,r) for c,r in self._meter._rows.items() if r['number'] == self._budget.requests
                and r['send_taken'] and not r['finished'] and r['raw'] == raw]
            if len(matches) != 1:raise FrozenSendError('frozen_meter_send_unproven')
            claim, original = matches[0]
            if claim in self._spent:raise FrozenSendError('frozen_send_reused')
            self._spent.add(claim)  # before any constructor source can re-enter
            body = self._live(claim,original['number'],json.loads(raw))
            if self._stop or self._meter._now() >= original['expires']:
                raise FrozenSendError(self._stop or 'frozen_expired')
            if self._meter.dispatch_body(claim,original['number'],body) != json.loads(raw):
                raise FrozenSendError('frozen_body_changed')
            record = dict(**request_metadata(frozen),runId=self._binding['runId'],generation=self._binding['generation'],
                usageDay=self._meter._day,number=original['number'],recipientRevision=self._recipient['revision'],
                endpointHash=hashlib.sha256(self._url.encode()).hexdigest(),sent=False,ioSettled=False,responseUnknown=False)
            record['envelopeHash'] = hashlib.sha256(self._wire.canonical({k:record[k] for k in
                ('serializer','bodyHash','runId','generation','usageDay','number','recipientRevision','endpointHash')}).encode()).hexdigest()
            self._records.append(record)
            task = asyncio.get_running_loop().create_task(self._actual(claim,original,raw,record))
            self._jobs.add(task)
            def settled(actual):
                record['ioSettled'] = True  # includes cancellation before the coroutine starts
                if actual.cancelled():record['responseUnknown'] = record['sent']
                self._jobs.discard(actual)
            task.add_done_callback(settled)
            return task
        except Exception as error:
            self._stop = self._stop or (str(error) if type(error) is FrozenSendError else 'frozen_send_denied')
            raise FrozenSendError(self._stop) from None
        finally:self._checking = False

    async def _actual(self, claim, original, raw, record):
        client = None
        try:
            body = self._live(claim,original['number'],json.loads(raw))
            remaining = original['expires']-self._meter._now()
            if remaining <= 0:raise FrozenSendError('frozen_expired')
            async with asyncio.timeout(remaining/1000):
                client = self._httpx.AsyncClient(transport=self._transport,trust_env=False,follow_redirects=False,
                        timeout=remaining/1000)
                try:
                    self._live(claim,original['number'],body)
                    if self._meter._now() >= original['expires']:raise FrozenSendError('frozen_expired')
                    record['sent'] = True
                    # Exact immutable bytes: no json= rebuild, retry, fallback,
                    # redirect, credentials, statistics writer or second ledger.
                    async with client.stream('POST',self._url,content=raw,headers={'Content-Type':'application/json'}) as response:
                        if response.status_code != 200:raise FrozenSendError('frozen_http_unknown')
                        data = bytearray()
                        async for chunk in response.aiter_bytes():
                            if len(data)+len(chunk) > 32768:raise FrozenSendError('frozen_response_limit')
                            data.extend(chunk)
                    self._live(claim,original['number'],body)
                    if self._meter._now() >= original['expires']:raise FrozenSendError('frozen_expired')
                    def unique(pairs):
                        result = {}
                        for key,value in pairs:
                            if key in result:raise ValueError()
                            result[key] = value
                        return result
                    def invalid(_value):raise ValueError()
                    parsed = json.loads(data,object_pairs_hook=unique,parse_constant=invalid)
                    usage = parsed.get('usage') if type(parsed) is dict else None
                    if (type(usage) is not dict or any(type(usage.get(k)) is not int or not 0 <= usage[k] <= 1000000000
                            for k in ('prompt_tokens','completion_tokens','total_tokens'))
                            or usage['total_tokens'] != usage['prompt_tokens']+usage['completion_tokens']):
                        raise FrozenSendError('frozen_usage_unproven')
                    return {'usage':{k:usage[k] for k in ('prompt_tokens','completion_tokens','total_tokens')}}
                finally:
                    try:await client.aclose()
                    except BaseException:
                        self._cleanup_failed = True
                        self._meter.retain_sender_cleanup_failure(claim)
                        raise
        except asyncio.CancelledError:
            record['responseUnknown'] = record['sent']; self._stop = self._stop or 'frozen_cancelled'; raise
        except Exception as error:
            record['responseUnknown'] = record['sent']
            self._stop = self._stop or (str(error) if type(error) is FrozenSendError else 'frozen_response_unknown')
            raise FrozenSendError(self._stop) from None
        finally:
            record['ioSettled'] = True
            if client is not None and not client.is_closed:self._cleanup_failed = True

    def close(self):
        self._stop = self._stop or 'frozen_sender_closed'
        for task in tuple(self._jobs):
            if not task.done() and not task.cancelling():task.cancel()
        return self.snapshot()

    def snapshot(self):
        return dict(scope='offline_frozen_sender',serializer=SERIALIZER,reason=self._stop,
            pending=sum(not t.done() for t in self._jobs),cleanupFailed=self._cleanup_failed,
            requests=[dict(r) for r in self._records],productionReady=False,productionProfileSupported=False,
            formalAgentConnected=False,globalHardLimitGuaranteed=False)
