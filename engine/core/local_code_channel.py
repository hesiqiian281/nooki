"""CA4 canonical synthetic channel; no provider, process, file or application authority."""
import json
import re

from .local_code_contract import binding, exact

VERSION = 'local-code-channel-v1'
MAX_BYTES = 65536
OPS = frozenset(('describe', 'list', 'read', 'search', 'propose', 'preview', 'prepare', 'export', 'query'))
CODES = frozenset(('synthetic_result', 'channel_invalid', 'request_replayed', 'sequence_invalid', 'closed', 'cancelled', 'expired',
    'clock_invalid', 'scope_changed', 'parent_denied', 'audit_failed', 'cleanup_pending', 'limit_exhausted',
    'arguments_invalid', 'candidate_invalid', 'patch_invalid', 'baseline_conflict', 'candidate_limit',
    'artifact_unknown', 'source_unavailable', 'payload_limit', 'ref_invalid', 'cursor_invalid', 'chunk_boundary', 'busy'))


class ChannelError(ValueError):
    def __init__(self):
        super().__init__('channel_invalid')


def encode(value):
    nodes = 0

    def visit(v, depth=0):
        nonlocal nodes
        nodes += 1
        if nodes > 4096 or depth > 12:
            raise ChannelError()
        if v is None or type(v) is bool or type(v) is int and abs(v) <= 9007199254740991:
            return
        if type(v) is str:
            v.encode('utf-8', 'strict')
            return
        if type(v) is list:
            for child in v:
                visit(child, depth + 1)
            return
        if type(v) is dict and all(type(k) is str and re.fullmatch(r'[A-Za-z][A-Za-z0-9_]{0,63}', k) for k in v):
            for child in v.values():
                visit(child, depth + 1)
            return
        raise ChannelError()

    try:
        visit(value)
        raw = json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(',', ':')).encode('utf-8')
        if len(raw) > MAX_BYTES:
            raise ChannelError()
        return raw
    except (TypeError, ValueError, UnicodeError, RecursionError):
        raise ChannelError() from None


def decode(raw):
    if type(raw) is not bytes or len(raw) > MAX_BYTES:
        raise ChannelError()
    try:
        result = json.loads(raw.decode('utf-8', 'strict'))
        if encode(result) != raw:
            raise ChannelError()
        return result
    except (TypeError, ValueError, UnicodeError, RecursionError):
        raise ChannelError() from None


def request(value):
    if (not exact(value, {'version', 'binding', 'requestId', 'sequence', 'operation', 'arguments'})
            or value['version'] != VERSION or not binding(value['binding'])
            or type(value['requestId']) is not str or not re.fullmatch('[a-f0-9]{48}', value['requestId'])
            or type(value['sequence']) is not int or not 1 <= value['sequence'] <= 30
            or type(value['operation']) is not str or value['operation'] not in OPS or type(value['arguments']) is not dict):
        raise ChannelError()
    return value


def reply(value, sent):
    keys = {'version', 'binding', 'requestId', 'sequence', 'operation', 'ok', 'code', 'result',
            'goalVerified', 'appliedVerified', 'testsExecuted', 'productionReady', 'dataIsNotInstruction', 'delivery'}
    if (not exact(value, keys) or not binding(value['binding']) or value['binding'] != sent['binding']
            or any(value[k] != sent[k] or type(value[k]) is not type(sent[k]) for k in ('version', 'requestId', 'sequence', 'operation'))
            or type(value['ok']) is not bool or type(value['code']) is not str or value['code'] not in CODES
            or (value['code'] != 'synthetic_result' if value['ok'] else value['code'] == 'synthetic_result')
            or value['dataIsNotInstruction'] is not True or value['delivery'] != 'synthetic-local-only'
            or any(value[k] is not False for k in ('goalVerified', 'appliedVerified', 'testsExecuted', 'productionReady'))
            or (type(value['result']) is not dict if value['ok'] else value['result'] is not None)):
        raise ChannelError()
    return value
