"""Pinned official transport. Construction alone never makes a request."""
import json
from decimal import Decimal
import httpx
from .full_trial_broker import BrokerDenied
MODEL = 'deepseek-flash'
ENDPOINT = 'https://api.deepseek.com/chat/completions'
INPUT_BOUND = 1048576
INPUT_RATE = Decimal('0.000002')
OUTPUT_RATE = Decimal('0.000008')


def prepare(payload):
    if not isinstance(payload, dict) or payload.get('model') != MODEL:
        raise BrokerDenied('model_mismatch')
    thinking = payload.get('thinking')
    if thinking not in ({'type':'disabled'}, {'type':'enabled'}):
        raise BrokerDenied('thinking_invalid')
    if thinking == {'type':'enabled'} and payload.get('reasoning_effort') != 'max':
        raise BrokerDenied('reasoning_configuration_invalid')
    if set(payload) - {'model','thinking','max_tokens','messages','tools','tool_choice','parallel_tool_calls','reasoning_effort'}:
        raise BrokerDenied('request_field_not_allowed')
    limit = payload.get('max_tokens')
    if type(limit) is not int or not 1 <= limit <= 100000:
        raise BrokerDenied('output_limit')
    if not isinstance(payload.get('messages'), list) or not payload['messages']:
        raise BrokerDenied('messages_invalid')
    frozen = json.loads(json.dumps(payload, ensure_ascii=False, allow_nan=False))
    if len(json.dumps(frozen, ensure_ascii=False).encode()) > 96000:
        raise BrokerDenied('request_size')
    return frozen, INPUT_BOUND * INPUT_RATE + limit * OUTPUT_RATE


class OfficialTransport:
    def __init__(self, *, http_transport=None):
        self.http_transport = http_transport

    async def __call__(self, payload, key):
        frozen, _ = prepare(payload)
        async with httpx.AsyncClient(trust_env=False, follow_redirects=False,
                timeout=httpx.Timeout(120, connect=30),
                transport=self.http_transport or httpx.AsyncHTTPTransport(retries=0)) as client:
            async with client.stream('POST', ENDPOINT, json=frozen,
                    headers={'Authorization': 'Bearer '+key}) as response:
                if response.status_code != 200:
                    raise BrokerDenied('upstream_failed')
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    body.extend(chunk)
                    if len(body) > 1000000:
                        raise BrokerDenied('response_size')
                raw = json.loads(body)
        usage = raw['usage']
        counts = [usage[k] for k in ('prompt_tokens','completion_tokens','total_tokens')]
        if (raw['model'] != MODEL or len(raw['choices']) != 1
                or not all(type(n) is int and n > 0 for n in counts)
                or counts[0]+counts[1] != counts[2] or counts[0] > INPUT_BOUND
                or counts[1] > frozen['max_tokens']
                or type(usage.get('completion_tokens_details',{}).get('reasoning_tokens',0)) is not int
                or not 0 <= usage.get('completion_tokens_details',{}).get('reasoning_tokens',0) <= counts[1]
                or (frozen['thinking']['type']=='disabled' and usage.get('completion_tokens_details',{}).get('reasoning_tokens',0) != 0)):
            raise BrokerDenied('usage_invalid')
        choice=raw['choices'][0]
        message=choice['message']
        if choice['finish_reason'] not in ('stop','tool_calls') or message.get('role') != 'assistant':
            raise BrokerDenied('response_invalid')
        clean={'role':'assistant','content':message.get('content') or ''}
        if choice['finish_reason']=='tool_calls':
            calls=message.get('tool_calls')
            allowed={t['function']['name'] for t in frozen.get('tools',[])}
            if not isinstance(calls,list) or len(calls)!=1 or calls[0].get('type')!='function' or calls[0]['function']['name'] not in allowed:
                raise BrokerDenied('tool_invalid')
            clean['tool_calls']=calls
        elif message.get('tool_calls') or not clean['content'].strip():
            raise BrokerDenied('empty_or_conflicting_response')
        private_message = dict(clean)
        if frozen['thinking']['type']=='enabled':
            reasoning=message.get('reasoning_content')
            if not isinstance(reasoning,str): raise BrokerDenied('reasoning_missing')
            private_message['reasoning_content']=reasoning
        if key in json.dumps(private_message,ensure_ascii=False):
            raise BrokerDenied('credential_echo')
        return {'cost_cny':str(counts[0]*INPUT_RATE+counts[1]*OUTPUT_RATE),
                'response':{'choices':[{'message':private_message,'finish_reason':choice['finish_reason']}], 'message':clean,'finish':choice['finish_reason'],
                            'usage':dict(zip(('prompt_tokens','completion_tokens','total_tokens'),counts))}}