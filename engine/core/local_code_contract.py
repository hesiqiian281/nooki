"""CA1 data only: a fake-only protocol, never filesystem or provider authority."""
import json
import re

VERSION = 'local-code-offline-v1'
FIXTURE_TOOL = 'fixture_inspect'
MAX_MODEL_REPLY = 16384
MAX_HOST_REPLY = 4096
MAX_CONTEXT = 65536
ID = re.compile(r'[a-f0-9]{48}\Z')
NAME = re.compile(r'[a-z][a-z0-9_]{0,23}\Z')
BINDING_KEYS = {'runId', 'parentRef', 'rootRef', 'rootVersion', 'recipientVersion', 'generation'}
CODES = frozenset({
    'invalid_data', 'enablement_invalid', 'parent_invalid', 'already_used', 'loop_invalid',
    'cancelled', 'expired', 'clock_invalid', 'scope_changed', 'parent_stopped',
    'budget_exhausted', 'model_failed', 'host_failed', 'model_reply_invalid',
    'host_reply_invalid', 'tool_unavailable', 'plan_required', 'plan_invalid',
    'step_denied', 'step_replayed', 'fact_replayed', 'payload_limit',
})


class CodeProtocolError(ValueError):
    def __init__(self, code='invalid_data'):
        self.code = code if type(code) is str and code in CODES else 'invalid_data'
        super().__init__(self.code)


def exact(value, keys):
    return type(value) is dict and set(value) == set(keys)


def integer(value, maximum, minimum=0):
    return type(value) is int and minimum <= value <= maximum


def text(value, maximum):
    if type(value) is not str or not value.strip():
        return False
    try:
        return len(value.encode('utf-8')) <= maximum and not any(ord(c) < 32 for c in value)
    except UnicodeError:
        return False


def _tree(value, depth=0, count=None):
    count = [0] if count is None else count
    count[0] += 1
    if depth > 8 or count[0] > 1024:
        raise CodeProtocolError('payload_limit')
    if value is None or type(value) is bool:
        return
    if type(value) is int and abs(value) <= 9007199254740991:
        return
    if type(value) is str:
        value.encode('utf-8', 'strict')
        return
    if type(value) is list:
        for item in value:
            _tree(item, depth + 1, count)
        return
    if type(value) is dict and all(type(k) is str for k in value):
        for key, item in value.items():
            _tree(key, depth + 1, count)
            _tree(item, depth + 1, count)
        return
    raise CodeProtocolError()


def encode(value, maximum=MAX_CONTEXT):
    try:
        _tree(value)
        raw = json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True,
                         separators=(',', ':')).encode('utf-8')
    except (TypeError, ValueError, UnicodeError, RecursionError) as error:
        if type(error) is CodeProtocolError:
            raise
        raise CodeProtocolError() from None
    if len(raw) > maximum:
        raise CodeProtocolError('payload_limit')
    return raw


def _pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise CodeProtocolError()
        result[key] = value
    return result


def _invalid_number(_value):
    raise CodeProtocolError()


def decode(raw, maximum=MAX_CONTEXT):
    if type(raw) is not bytes:
        raise CodeProtocolError()
    if len(raw) > maximum:
        raise CodeProtocolError('payload_limit')
    try:
        value = json.loads(raw.decode('utf-8', 'strict'), object_pairs_hook=_pairs,
                           parse_constant=_invalid_number, parse_float=_invalid_number)
        _tree(value)
        return value
    except (TypeError, ValueError, UnicodeError, RecursionError):
        raise CodeProtocolError() from None


def clone(value):
    return decode(encode(value))


def binding(value):
    return (exact(value, BINDING_KEYS)
            and all(type(value[k]) is str and ID.fullmatch(value[k]) for k in
                    ('runId', 'parentRef', 'rootRef'))
            and all(text(value[k], 64) and re.fullmatch(r'[A-Za-z0-9._:-]+', value[k])
                    for k in ('rootVersion', 'recipientVersion'))
            and integer(value['generation'], 1000000))


def tools(*, fixture=False):
    if type(fixture) is not bool:
        raise CodeProtocolError()
    if not fixture:
        return []
    return [{'name': FIXTURE_TOOL, 'parameters': {}, 'effect': 'synthetic-only',
             'criterion': 'fixture_observed'}]


def turn(value, *, goal, available):
    """Validate a single proposal; model fields cannot certify host facts."""
    encode(value, MAX_MODEL_REPLY)
    if not isinstance(available, tuple) or any(t != FIXTURE_TOOL for t in available):
        raise CodeProtocolError()
    if exact(value, {'kind', 'claim'}) and value['kind'] == 'finish' and text(value['claim'], 512):
        return clone(value)
    if exact(value, {'kind', 'question'}) and value['kind'] == 'need_user' and text(value['question'], 512):
        return clone(value)
    if exact(value, {'kind', 'stepId', 'tool', 'arguments'}) and value['kind'] == 'tool':
        if type(value['tool']) is not str or value['tool'] not in available:
            raise CodeProtocolError('tool_unavailable')
        if (type(value['stepId']) is not str or not NAME.fullmatch(value['stepId'])
                or not exact(value['arguments'], set())):
            raise CodeProtocolError()
        return clone(value)
    if exact(value, {'kind', 'goal', 'revision', 'steps'}) and value['kind'] == 'plan':
        if (value['goal'] != goal or not integer(value['revision'], 3, 1)
                or type(value['steps']) is not list or not 1 <= len(value['steps']) <= 6):
            raise CodeProtocolError('plan_invalid')
        seen = set()
        for step in value['steps']:
            if (not exact(step, {'id', 'tool', 'criterion'}) or type(step['id']) is not str
                    or not NAME.fullmatch(step['id']) or step['id'] in seen
                    or type(step['tool']) is not str or step['tool'] not in available
                    or step['criterion'] != 'fixture_observed'):
                raise CodeProtocolError('plan_invalid')
            seen.add(step['id'])
        return clone(value)
    raise CodeProtocolError()


def model_reply(raw, request):
    value = decode(raw, MAX_MODEL_REPLY)
    if (not exact(value, {'version', 'requestId', 'sequence', 'turn', 'usage'})
            or value['version'] != VERSION or value['requestId'] != request['requestId']
            or type(value['sequence']) is not int or value['sequence'] != request['sequence']):
        raise CodeProtocolError('model_reply_invalid')
    return value


def host_reply(raw, request):
    value = decode(raw, MAX_HOST_REPLY)
    keys = {'version', 'binding', 'requestId', 'sequence', 'stepId', 'tool', 'result'}
    if (not exact(value, keys) or not binding(value['binding'])
            or any(value[k] != request[k] for k in keys - {'result'})
            or type(value['sequence']) is not int):
        raise CodeProtocolError('host_reply_invalid')
    result = value['result']
    if (not exact(result, {'kind', 'factRef', 'byteCount'}) or result['kind'] != 'fixture_observed'
            or type(result['factRef']) is not str or not ID.fullmatch(result['factRef'])
            or not integer(result['byteCount'], 8192)):
        raise CodeProtocolError('host_reply_invalid')
    return clone(result)
