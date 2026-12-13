"""Default-off private metadata-only worker. No HTTP/config/Agent imports."""
import json
import re

PROTOCOL = 'local-agent-audit-io-v1'
_ID = re.compile(r'[a-f0-9]{48}\Z')
_EVENTS = {'accepted', 'config_pinned', 'model_prepared', 'dispatch_intent', 'model_settled',
           'host_read', 'stop', 'actual_settlement', 'terminal'}
_REASONS = {'cancelled', 'expired', 'configuration_changed', 'owner_gone', 'failed', 'uncertain'}


def _unique(pairs):
    value = {}
    for key, item in pairs:
        if key in value:
            raise ValueError('duplicate')
        value[key] = item
    return value


def _json(value):
    return json.dumps(value, ensure_ascii=True, separators=(',', ':'), allow_nan=False)


def _decode(text):
    value = json.loads(text, object_pairs_hook=_unique)
    if type(value) is not dict or _json(value) != text:
        raise ValueError('protocol')
    return value


def _record(text, run_id, sequence):
    if type(text) is not str or len(text.encode('utf-8')) + 1 > 512:
        raise ValueError('record')
    value = _decode(text)
    event = value.get('event')
    expected = ['version', 'runId', 'seq', 'event', 'model']
    if event == 'stop':
        expected += ['reason']
    elif event in {'model_settled', 'actual_settlement'}:
        expected += ['outcome']
    elif event == 'terminal':
        expected += ['result']
    if (list(value) != expected or value['version'] != 'local-agent-audit-v2' or value['runId'] != run_id
            or type(value['seq']) is not int or value['seq'] != sequence or event not in _EVENTS
            or type(value['model']) is not int or not 0 <= value['model'] <= 2):
        raise ValueError('record')
    if event == 'stop' and value['reason'] not in _REASONS:
        raise ValueError('record')
    if event in {'model_settled', 'actual_settlement'} and value['outcome'] not in {'valid', 'withheld', 'unknown'}:
        raise ValueError('record')
    if event == 'terminal' and value['result'] not in {'uncertain', 'stopped', 'sequence_settled'}:
        raise ValueError('record')
    return (text + '\n').encode('ascii')


def run_worker(reader, writer, *, enabled=False, host_path=None, run_id=None, nonce=None):
    if type(enabled) is not bool:
        raise ValueError('enablement_invalid')
    if not enabled:
        return 0
    if type(run_id) is not str or not _ID.fullmatch(run_id) or type(nonce) is not str or not _ID.fullmatch(nonce):
        return 2
    from . import local_agent_audit_windows as native
    root = record = None
    sequence = total = 0

    def reply(ok, code):
        frame = {'protocol': PROTOCOL, 'nonce': nonce, 'sequence': sequence,
                 'ok': ok, 'code': code, 'committedBytes': total}
        writer.write(_json(frame) + '\n')
        writer.flush()

    def close():
        # Always attempt both owned objects. A failed close is never retried by
        # the native layer; actual process close remains the final owner proof.
        file_ok = record is None or record.close()
        root_ok = root is None or root.close()
        return file_ok and root_ok and not native.cleanup_state()['cleanupPending']

    try:
        root = native.capture_root(enabled=True, host_path=host_path)
        record = root.create_file(run_id)
        reply(True, 'ready')
        for _ in range(13):  # at most 12 records plus close, no unbounded protocol loop
            raw = reader.readline(4097)
            if raw == '':
                return 0 if close() else 2
            if not raw.endswith('\n') or len(raw.encode('utf-8')) > 4096:
                raise ValueError('frame')
            frame = _decode(raw[:-1])
            if (set(frame) != {'protocol', 'nonce', 'sequence', 'operation', 'row'}
                    or frame['protocol'] != PROTOCOL or frame['nonce'] != nonce
                    or type(frame['sequence']) is not int or frame['sequence'] != sequence + 1):
                raise ValueError('frame')
            sequence += 1
            if frame['operation'] == 'close' and frame['row'] is None:
                clean = close()
                reply(clean, 'closed' if clean else 'cleanup_pending')
                return 0 if clean else 2
            if frame['operation'] != 'append' or sequence > 12:
                raise ValueError('operation')
            data = _record(frame['row'], run_id, sequence)
            record.commit(data)
            total += len(data)
            reply(True, 'committed')
        raise ValueError('frames_exhausted')
    except Exception:
        try:
            reply(False, 'audit_unavailable')
        except Exception:
            pass  # broken output is not an acknowledgement
        return 2
    finally:
        close()
