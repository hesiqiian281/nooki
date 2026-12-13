"""Independent fake-code workflow dialect. Does not widen the CA1 fixture contract."""
import hashlib
import re

from . import local_code_channel as channel
from . import local_code_contract as fixture

VERSION = 'local-code-workflow-v1'
MAX_MODEL_REPLY, MAX_HOST_REPLY, MAX_CONTEXT = 16384, 65536, 65536
TOOLS = ('list', 'read', 'search', 'propose', 'preview', 'prepare', 'export', 'query')
CRITERION = 'channel_observed'
CODES = fixture.CODES | channel.CODES
binding, integer, text, exact = fixture.binding, fixture.integer, fixture.text, fixture.exact


class CodeProtocolError(ValueError):
    def __init__(self, code='invalid_data'):
        self.code = code if type(code) is str and code in CODES else 'invalid_data'
        super().__init__(self.code)


def encode(value, maximum=MAX_CONTEXT):
    try:
        raw = channel.encode(value)
        if len(raw) > maximum:
            raise CodeProtocolError('payload_limit')
        return raw
    except channel.ChannelError:
        raise CodeProtocolError('payload_limit') from None


def decode(raw, maximum=MAX_CONTEXT):
    if type(raw) is not bytes or len(raw) > maximum:
        raise CodeProtocolError('payload_limit')
    try:
        return channel.decode(raw)
    except channel.ChannelError:
        raise CodeProtocolError() from None


def clone(value):
    return decode(encode(value))


def tools(*, fixture=False):
    if type(fixture) is not bool:
        raise CodeProtocolError()
    return [dict(name=name, effect='synthetic-only', criterion=CRITERION) for name in TOOLS] if fixture else []


def turn(value, *, goal, available):
    encode(value, MAX_MODEL_REPLY)
    if type(available) is not tuple or any(t not in TOOLS for t in available):
        raise CodeProtocolError()
    if exact(value, {'kind', 'claim'}) and value['kind'] == 'finish' and text(value['claim'], 512):
        return clone(value)
    if exact(value, {'kind', 'question'}) and value['kind'] == 'need_user' and text(value['question'], 512):
        return clone(value)
    if exact(value, {'kind', 'stepId', 'tool', 'arguments'}) and value['kind'] == 'tool':
        if type(value['tool']) is not str or value['tool'] not in available:
            raise CodeProtocolError('tool_unavailable')
        if type(value['stepId']) is not str or not fixture.NAME.fullmatch(value['stepId']) or type(value['arguments']) is not dict:
            raise CodeProtocolError()
        return clone(value)
    if exact(value, {'kind', 'goal', 'revision', 'steps'}) and value['kind'] == 'plan':
        if value['goal'] != goal or not integer(value['revision'], 3, 1) or type(value['steps']) is not list or not 1 <= len(value['steps']) <= 6:
            raise CodeProtocolError('plan_invalid')
        seen = set()
        for step in value['steps']:
            if (not exact(step, {'id', 'tool', 'criterion'}) or type(step['id']) is not str
                    or not fixture.NAME.fullmatch(step['id']) or step['id'] in seen
                    or type(step['tool']) is not str or step['tool'] not in available or step['criterion'] != CRITERION):
                raise CodeProtocolError('plan_invalid')
            seen.add(step['id'])
        return clone(value)
    raise CodeProtocolError()


def model_reply(raw, request):
    value = decode(raw, MAX_MODEL_REPLY)
    if (not exact(value, {'version', 'requestId', 'sequence', 'turn', 'usage'}) or value['version'] != VERSION
            or value['requestId'] != request['requestId'] or type(value['sequence']) is not int or value['sequence'] != request['sequence']):
        raise CodeProtocolError('model_reply_invalid')
    return value


def host_reply(raw, request):
    try:
        value = channel.reply(channel.decode(raw), request)
    except channel.ChannelError:
        raise CodeProtocolError('host_reply_invalid') from None
    if not value['ok']:
        raise CodeProtocolError(value['code'])
    result = value['result']
    if request['operation'] == 'export':
        if (not exact(result, {'code', 'artifactRef', 'sha256', 'byteCount', 'goalVerified', 'appliedVerified', 'testsExecuted'})
                or result['code'] != 'patch_export_verified' or type(result['artifactRef']) is not str
                or not fixture.ID.fullmatch(result['artifactRef']) or type(result['sha256']) is not str
                or not re.fullmatch('[a-f0-9]{64}', result['sha256']) or not integer(result['byteCount'], 2097152, 1)
                or any(result[k] is not False for k in ('goalVerified', 'appliedVerified', 'testsExecuted'))):
            raise CodeProtocolError('host_reply_invalid')
    return dict(kind=CRITERION, factRef=hashlib.sha256(raw).hexdigest()[:48], operation=request['operation'], result=clone(result))
