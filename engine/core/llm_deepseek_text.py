"""Default-off DS-TEXT-OFFLINE data codec; no HTTP or receipt authority.

No configuration, credentials, disk, budget, store, sender or statistics writer.
Parsed bytes are untrusted data, NOT proof of provider identity or billing.
The original OWN1 meter and original fixed-message session remain unchanged.
"""
import hashlib
import json
import math

from .llm_frozen_send import SERIALIZER, _bounded_json_bytes

MODEL = 'deepseek-flash'
CONTRACT = 'ds-text-offline-v1'
MAX_RESPONSE_BYTES = 32768
_REQUIRED = {'model','messages','max_tokens','stream','thinking'}
_SAMPLING = {'temperature':(0,2),'top_p':(0,1),'frequency_penalty':(-2,2),'presence_penalty':(-2,2)}


class DeepSeekTextError(ValueError):
    pass


def _integer(value, maximum=1_000_000_000):
    return type(value) is int and 0 <= value <= maximum


def _text(value, maximum):
    return type(value) is str and len(value.encode('utf-8',errors='strict')) <= maximum


def _request(body):
    raw = _bounded_json_bytes(body)  # original serializer/bounds, not a second encoding
    if (type(body) is not dict or not _REQUIRED <= set(body) <= _REQUIRED|set(_SAMPLING)
            or type(body['model']) is not str or body['model'] != MODEL
            or body['stream'] is not False or not _integer(body['max_tokens'],32768) or body['max_tokens'] < 1
            or type(body['thinking']) is not dict or body['thinking'] != {'type':'disabled'}
            or type(body['thinking'].get('type')) is not str
            or type(body['messages']) is not list or not 1 <= len(body['messages']) <= 32):
        raise ValueError()
    for message in body['messages']:
        if (type(message) is not dict or set(message) != {'role','content'}
                or type(message['role']) is not str or message['role'] not in {'system','user','assistant'}
                or not _text(message['content'],16384)):
            raise ValueError()
    for key,(low,high) in _SAMPLING.items():
        # top_p alone has an open lower endpoint; never clamp the frozen input.
        if key in body and (type(body[key]) not in (int,float) or not math.isfinite(body[key])
                or not low <= body[key] <= high or key == 'top_p' and body[key] == 0):
            raise ValueError()
    return raw


def encode_text_request(*, enabled=False, body=None):
    if type(enabled) is not bool:raise DeepSeekTextError('enablement_invalid')
    if not enabled:return None
    try:return _request(body)
    except (ValueError,TypeError,UnicodeError,RecursionError,OverflowError):
        raise DeepSeekTextError('ds_text_request_denied') from None


def _json(raw, maximum):
    if type(raw) is not bytes or not 1 <= len(raw) <= maximum:raise ValueError()
    def pairs(items):
        result = {}
        for key,value in items:
            if key in result:raise ValueError()
            result[key] = value
        return result
    def invalid(_value):raise ValueError()
    value = json.loads(raw.decode('utf-8',errors='strict'),object_pairs_hook=pairs,parse_constant=invalid)
    # Bound nodes/depth and reject invalid strings even in otherwise unused metadata.
    nodes = 0
    def bounded(item, depth=0):
        nonlocal nodes
        nodes += 1
        if nodes > 512 or depth > 12:raise ValueError()
        if type(item) is str:item.encode('utf-8',errors='strict')
        elif type(item) is list:
            for child in item:bounded(child,depth+1)
        elif type(item) is dict:
            for key,child in item.items():key.encode('utf-8',errors='strict'); bounded(child,depth+1)
        elif item is not None and type(item) not in (bool,int,float):raise ValueError()
        elif type(item) is float and not math.isfinite(item):raise ValueError()
    bounded(value)
    return value


def _usage(value, output_cap):
    base = {'prompt_tokens','completion_tokens','total_tokens'}
    optional = {'prompt_cache_hit_tokens','prompt_cache_miss_tokens','prompt_tokens_details','completion_tokens_details'}
    if (type(value) is not dict or not base <= set(value) <= base|optional
            or any(not _integer(value[key]) for key in base)
            or value['total_tokens'] != value['prompt_tokens']+value['completion_tokens']
            or value['completion_tokens'] > output_cap):raise ValueError()
    present = {'prompt_cache_hit_tokens','prompt_cache_miss_tokens'} & set(value)
    hit = miss = None
    if present:
        if len(present) != 2:raise ValueError()
        hit,miss = value['prompt_cache_hit_tokens'],value['prompt_cache_miss_tokens']
        if not _integer(hit) or not _integer(miss) or hit+miss != value['prompt_tokens']:raise ValueError()
    if 'prompt_tokens_details' in value:
        detail = value['prompt_tokens_details']
        if (type(detail) is not dict or set(detail) != {'cached_tokens'} or not _integer(detail['cached_tokens'])
                or detail['cached_tokens'] > value['prompt_tokens']
                or hit is not None and detail['cached_tokens'] != hit):raise ValueError()
    if 'completion_tokens_details' in value:
        detail = value['completion_tokens_details']
        if (type(detail) is not dict or set(detail) != {'reasoning_tokens'}
                or type(detail['reasoning_tokens']) is not int or detail['reasoning_tokens'] != 0):raise ValueError()
    return {key:value[key] for key in base},hit,miss


def decode_text_response(*, enabled=False, request=None, response=None, status_code=None):
    if type(enabled) is not bool:raise DeepSeekTextError('enablement_invalid')
    if not enabled:return None
    try:
        if type(status_code) is not int or status_code != 200:raise ValueError()
        body = _json(request,16384)
        if _request(body) != request:raise ValueError()  # correlate exact canonical request bytes, never authority
        result = _json(response,MAX_RESPONSE_BYTES)
        required = {'id','object','model','choices','usage'}
        if (type(result) is not dict or not required <= set(result) <= required|{'created','system_fingerprint'}
                or result['object'] != 'chat.completion' or type(result['object']) is not str
                or type(result['model']) is not str or result['model'] != MODEL
                or not _text(result['id'],128) or not result['id']
                or any(ord(c)<32 or ord(c)==127 for c in result['id'])
                or 'created' in result and not _integer(result['created'],9_007_199_254_740_991)
                or 'system_fingerprint' in result and result['system_fingerprint'] is not None
                    and not _text(result['system_fingerprint'],128)
                or type(result['choices']) is not list or len(result['choices']) != 1):raise ValueError()
        choice = result['choices'][0]
        if (type(choice) is not dict or not {'index','message','finish_reason'} <= set(choice)
                or not set(choice) <= {'index','message','finish_reason','logprobs'}
                or type(choice['index']) is not int or choice['index'] != 0
                or type(choice['finish_reason']) is not str or choice['finish_reason'] not in {'stop','length'}
                or choice.get('logprobs') is not None):raise ValueError()
        message = choice['message']
        if (type(message) is not dict or not {'role','content'} <= set(message)
                or not set(message) <= {'role','content','reasoning_content','tool_calls'}
                or type(message['role']) is not str or message['role'] != 'assistant'
                or not _text(message['content'],MAX_RESPONSE_BYTES)
                or message.get('reasoning_content') not in (None,'')
                or message.get('tool_calls') not in (None,[])):raise ValueError()
        usage,hit,miss = _usage(result['usage'],body['max_tokens'])
        return dict(contract=CONTRACT,serializer=SERIALIZER,requestHash=hashlib.sha256(request).hexdigest(),
            serializedBytes=len(request),responseHash=hashlib.sha256(response).hexdigest(),
            responseIdHash=hashlib.sha256(result['id'].encode()).hexdigest(),model=MODEL,
            content=message['content'],finishReason=choice['finish_reason'],truncated=choice['finish_reason']=='length',
            usage=usage,cacheHitTokens=hit,cacheMissTokens=miss,
            providerAuthenticated=False,billingSettled=False,goalVerified=False)
    except (ValueError,TypeError,UnicodeError,RecursionError,OverflowError,KeyError):
        raise DeepSeekTextError('ds_text_response_unproven') from None


def contract_status():
    return dict(contract=CONTRACT,encodingImplemented=True,responseParsingImplemented=True,
        httpDispatchImplemented=False,trustedInputBoundAvailable=False,productionProfileSupported=False,
        productionReady=False,formalAgentConnected=False,globalHardLimitGuaranteed=False,
        runtimeAuthorizationIssued=False,billingReceiptIssued=False)
