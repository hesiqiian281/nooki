"""Independent, bounded experiment runner. No imports from the application.

Local reservations depend on a separately reviewed pricing/token upper bound;
they are not a provider billing limit or a tamper-proof accounting service.
"""
from __future__ import annotations

from contextlib import contextmanager, nullcontext
import base64
import copy
import hashlib
import http.client
import ipaddress
import json
import math
import os
from pathlib import Path
import re
import socket
import ssl
import threading
import time
from urllib.parse import urlsplit
import uuid

CHANNELS = ('desktop', 'qq_private', 'qq_group')
SCENES = ('sharing', 'venting', 'resolved', 'work', 'opinion', 'goodbye')
MAX_REQUESTS, MAX_OUTPUT = 24, 1536
FROZEN_DIR = '.runtime-cache/companion-controlled-review/rules-only-75vtrkan'
FROZEN_HASHES = {
    'requests.synthetic.json': '022391efe124c408d2df7198332cbbca5dd9786c7dd006efff0ca19c350597dd',
    'pairs.json': '7e2d7dab14288bf37070b8dc4d36077bf3be670a18e8832f9bd7273d9c56d25c',
    'conditions.json': '4d15b22642c7148850c65af800ac07fc9b00970837a85a983d64f126d60c68a1',
    'rule-differences.json': '0ae350db78fff1cb94534d8e164eafa2d5f8a347bbdd988e67063f35bd2133b4',
    'summary.json': '43b93995e2afa4a39995fbd14e3b5f2972b5620efc12a7ae18ab2c0a5500dbd3',
}


class Denied(Exception):
    """Public error code only; never include credentials or raw HTTP errors."""


class HttpStatusDenied(Denied):
    """Keep the legacy public code; only allowlisted metadata accompanies it."""

    def __init__(self, diagnostic):
        super().__init__('http_status_failed_no_retry')
        self.diagnostic = diagnostic


class TransportDenied(Denied):
    """No raw exception message, host, request or credential in public errors."""

    def __init__(self, diagnostic):
        super().__init__('transport_failed_no_retry')
        self.diagnostic = diagnostic


_DIAGNOSTIC_PHASES = frozenset((
    'preflight', 'credential', 'request_persist', 'transport', 'raw_response', 'native_decode',
    'native_protocol', 'history_commit', 'result_persist', 'finalize', 'runtime',
    'request_serialize', 'dns_lookup', 'connection_setup', 'connection_connect',
    'tcp_connect', 'tls_handshake', 'request_send', 'response_headers', 'http_status',
    'response_body', 'error_body', 'connection_close', 'request_deadline',
))


def exception_diagnostic(error, phase, http_metadata=None):
    """Use constant type labels, never an arbitrary class name or exception args."""
    result = dict(schema=1, phase=phase if phase in _DIAGNOSTIC_PHASES else 'unknown',
                  exceptionType='OtherError', category='unknown', httpStatus=None, requestId=None)
    types = ((ssl.SSLCertVerificationError, 'SSLCertVerificationError', 'tls_certificate'),
             (ssl.SSLEOFError, 'SSLEOFError', 'tls_eof'), (ssl.SSLError, 'SSLError', 'tls'),
             (http.client.RemoteDisconnected, 'RemoteDisconnected', 'http_disconnect'),
             (http.client.IncompleteRead, 'IncompleteRead', 'http_incomplete'),
             (http.client.BadStatusLine, 'BadStatusLine', 'http_protocol'),
             (socket.gaierror, 'gaierror', 'dns'), (TimeoutError, 'TimeoutError', 'timeout'),
             (ConnectionResetError, 'ConnectionResetError', 'connection_reset'),
             (ConnectionRefusedError, 'ConnectionRefusedError', 'connection_refused'),
             (BrokenPipeError, 'BrokenPipeError', 'broken_pipe'), (OSError, 'OSError', 'os'),
             (UnicodeError, 'UnicodeError', 'encoding'), (ValueError, 'ValueError', 'value'),
             (TypeError, 'TypeError', 'type'), (KeyError, 'KeyError', 'key'),
             (RecursionError, 'RecursionError', 'recursion'), (RuntimeError, 'RuntimeError', 'runtime'),
             (TransportDenied, 'TransportDenied', 'transport'), (HttpStatusDenied, 'HttpStatusDenied', 'http_status'),
             (Denied, 'Denied', 'policy'))
    for kind, label, category in types:
        if isinstance(error, kind):
            result.update(exceptionType=label, category=category)
            break
    for name in ('errno', 'winerror'):
        try: value = getattr(error, name, None) if isinstance(error, OSError) else None
        except Exception: value = None
        if type(value) is int and -1000000 <= value <= 1000000:
            result[name] = value
    if http_metadata is not None:
        result.update(copy.deepcopy(http_metadata))
    return result


def _secret_free_text(value, secret):
    if not secret:
        return True
    try:
        raw = secret.encode('utf-8')
        variants = (secret, base64.b64encode(raw).decode().rstrip('='),
                    base64.urlsafe_b64encode(raw).decode().rstrip('='), raw.hex())
        return not any(v.lower() in value.lower() for v in variants if v)
    except (AttributeError, UnicodeError):
        return False


def failure_record(error, phase, *, secret=None):
    code = str(error) if isinstance(error, Denied) else ''
    if (not re.fullmatch(r'[a-z][a-z0-9_]{0,95}', code)
            or not _secret_free_text(code, secret)):
        code = 'experiment_failed_no_retry'
    result = dict(stage=phase if phase in _DIAGNOSTIC_PHASES else 'unknown', code=code,
                  localDiagnostic=exception_diagnostic(error, phase))
    if isinstance(error, (HttpStatusDenied, TransportDenied)):
        result['diagnostic'] = copy.deepcopy(error.diagnostic)
    return result


_HTTP_ERROR_CODES = frozenset((
    'INVALID_ARGUMENT', 'RESOURCE_EXHAUSTED', 'PERMISSION_DENIED', 'UNAUTHENTICATED',
    'UNAVAILABLE', 'INTERNAL', 'DEADLINE_EXCEEDED', 'NOT_FOUND', 'FAILED_PRECONDITION',
    'OUT_OF_RANGE', 'ABORTED', 'ALREADY_EXISTS', 'CANCELLED', 'UNKNOWN',
    'rate_limit_exceeded', 'rate_limit_error', 'insufficient_quota', 'invalid_api_key',
    'invalid_request_error', 'authentication_error', 'permission_error', 'not_found_error',
    'overloaded_error', 'server_error', 'api_error', 'model_not_found', 'context_length_exceeded',
))
_HTTP_REQUEST_ID_HEADERS = ('x-request-id', 'request-id', 'x-goog-request-id', 'x-correlation-id')


def http_failure_diagnostic(response, key, *, read_body=True):
    """Bounded error read; never retain messages, full bodies, URLs or headers.

    Unknown provider codes and unrecognized ID shapes are explicitly redacted.
    This is diagnostic collection after one failed POST, never a retry path.
    """
    result = dict(schema=1, httpStatus=response.status, errorCodes={}, requestId=None,
                  requestIdSource=None, bodyState='unreadable', redactedFields=[])
    if type(result['httpStatus']) is not int or not 100 <= result['httpStatus'] <= 599:
        result['httpStatus'] = None
    def secret_free(value):
        return _secret_free_text(value, key)

    def request_id(value, source):
        if value is None or result['requestId'] is not None:
            return
        if (isinstance(value, str) and len(value) <= 128 and secret_free(value)
                and 'sk-' not in value.lower() and re.fullmatch(
                    r'(?:[0-9a-fA-F]{32}|[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}'
                    r'|(?:req|request|rq|rid)[-_][A-Za-z0-9_-]{1,100})', value)):
            result.update(requestId=value, requestIdSource=source)
        else:
            result['redactedFields'].append(source)

    for name in _HTTP_REQUEST_ID_HEADERS:
        try:
            request_id(response.getheader(name), 'header:'+name)
        except Exception:
            pass  # Never retain exception text from an error/header reader.
    if not read_body:
        result['bodyState'] = 'not_read'
        return result
    try:
        raw = response.read(16385)
        if not isinstance(raw, bytes):
            return result
        if len(raw) > 16384:
            result['bodyState'] = 'too_large'
            return result
        try:
            body = decode(raw)
        except Denied:
            result['bodyState'] = 'non_json'
            return result
        result['bodyState'] = 'json'
        if not isinstance(body, dict):
            return result
        error = body.get('error')
        if not isinstance(error, dict):
            error = {}
        for name in ('code', 'status', 'type'):
            value = error.get(name)
            if value is None:
                continue
            if ((type(value) is int and 0 <= value <= 599)
                    or (isinstance(value, str) and value in _HTTP_ERROR_CODES and secret_free(value))):
                result['errorCodes'][name] = value
            else:
                result['redactedFields'].append('error.'+name)
        for owner, prefix in ((body, 'body'), (error, 'error')):
            for name in ('request_id', 'requestId'):
                request_id(owner.get(name), prefix+':'+name)
    except Exception as error:
        result['bodyReadFailure'] = exception_diagnostic(error, 'error_body')
    return result


def require(value, code):
    if not value:
        raise Denied(code)


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
                                     allow_nan=False).encode('utf-8')).hexdigest()


def _unique(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, 'duplicate_json_key')
        result[key] = value
    return result


def decode(raw):
    try:
        return json.loads(raw, object_pairs_hook=_unique,
                          parse_constant=lambda _value: (_ for _ in ()).throw(Denied('nonfinite_json')))
    except (ValueError, UnicodeError):
        raise Denied('invalid_json') from None


def contained(base, target):
    base, target = Path(base).absolute(), Path(target).absolute()
    require(target.is_relative_to(base), 'path_outside_experiment')
    for item in (target, *target.parents):
        if item == base.parent:
            break
        require(not item.is_symlink() and not (hasattr(item, 'is_junction') and item.is_junction()), 'linked_path_denied')
    require(target.resolve().is_relative_to(base.resolve()), 'resolved_path_outside_experiment')
    return target


def read_json(path, limit=4_000_000):
    with Path(path).open('rb') as stream:
        raw = stream.read(limit + 1)
    require(len(raw) <= limit, 'json_too_large')
    return decode(raw)


def write_new(path, value):
    with Path(path).open('x', encoding='utf-8') as stream:
        json.dump(value, stream, ensure_ascii=False, indent=2, allow_nan=False)
        stream.flush()
        os.fsync(stream.fileno())


def load_materials(root):
    root = Path(root)
    values = {}
    for name, sha in FROZEN_HASHES.items():
        target = contained(root, root / FROZEN_DIR / name)
        raw = target.read_bytes()
        require(hashlib.sha256(raw).hexdigest() == sha, 'frozen_material_changed')
        values[name] = decode(raw)
    rows = values['requests.synthetic.json']
    require(len(rows) == 72 and len(values['pairs.json']) == 36, 'frozen_matrix_invalid')
    by_id = {row['id']: row for row in rows}
    require(len(by_id) == 72, 'duplicate_sample')
    for row in rows:
        require(digest(row['request']) == row['requestSHA256'] and row['examples'] == 'current', 'sample_hash_invalid')
        require(row['request']['model'] == 'fixture' and row['request']['max_tokens'] == MAX_OUTPUT
                and row['request']['stream'] is False, 'frozen_protocol_invalid')
    return by_id


def job_ids(channel):
    require(channel in CHANNELS, 'channel_invalid')
    jobs = []
    for history in ('clean', 'old_advice'):
        for scene in SCENES:
            # Predetermined counterbalancing; no ordering chosen from responses.
            arms = ('A', 'B') if len(jobs) // 2 % 2 == 0 else ('B', 'A')
            jobs.extend(f'{channel}/{history}/{scene}/{arm}' for arm in arms)
    return jobs


def prepare(root, channel='desktop', storage=None, now=None):
    root = Path(root)
    storage = contained(root, storage or root / '.runtime-cache/companion-ab-experiment')
    rows = load_materials(root)
    jobs = job_ids(channel)
    require(len(jobs) == MAX_REQUESTS and all(job in rows for job in jobs), 'selected_matrix_invalid')
    stamp = int(time.time() if now is None else now)
    plan = dict(schema='companion-ab-plan-v1', id='ab-' + uuid.uuid4().hex, channel=channel,
                created_at=stamp, expires_at=stamp + 86400, frozenHashes=dict(FROZEN_HASHES),
                jobIds=jobs, limits=dict(maxRequests=MAX_REQUESTS, maxOutputTokens=MAX_OUTPUT,
                                       maxTotalOutputTokens=MAX_REQUESTS * MAX_OUTPUT, retries=0))
    folder = contained(storage, storage / plan['id'])
    plan['directory'] = folder.relative_to(root).as_posix()
    plan['planSHA256'] = digest(plan)
    folder.mkdir(parents=True, exist_ok=False)
    write_new(folder / 'plan.json', plan)
    write_new(folder / 'approval.json', dict(approved=False, planSHA256=plan['planSHA256'],
        channel=channel, model=None, endpoint=None, expires_at=None,
        credential=dict(environmentVariable=None, label=None, scope='this_plan_only'),
        currency=None, maxCostMicrounits=None, costReviewSHA256=None))
    write_new(folder / 'cost-review.json', dict(reviewed=False, planSHA256=plan['planSHA256'],
        model=None, endpoint=None, currency=None, expires_at=None, maxInputTokens=None,
        inputRateMicrounitsPerMillion=None, outputRateMicrounitsPerMillion=None,
        fixedFeeMicrounitsPerRequest=None, inputBoundVerified=False,
        outputCapCoversAllBillableOutput=False, evidence=None))
    return folder, plan


def integer(value, code, minimum=0, maximum=10**15):
    require(type(value) is int and minimum <= value <= maximum, code)
    return value


def validate_plan(plan, now):
    require(type(plan) is dict and plan.get('schema') == 'companion-ab-plan-v1', 'plan_invalid')
    require(re.fullmatch(r'ab-[0-9a-f]{32}', str(plan.get('id', ''))), 'plan_id_invalid')
    require(plan.get('channel') in CHANNELS and plan.get('jobIds') == job_ids(plan['channel']), 'plan_jobs_invalid')
    require(plan.get('frozenHashes') == FROZEN_HASHES, 'plan_frozen_identity_invalid')
    require(plan.get('limits') == dict(maxRequests=24, maxOutputTokens=1536, maxTotalOutputTokens=36864, retries=0), 'plan_limits_invalid')
    created = integer(plan.get('created_at'), 'plan_time_invalid')
    require(plan.get('expires_at') == created + 86400 and created <= now < plan['expires_at'], 'plan_expired')
    body = {key: value for key, value in plan.items() if key != 'planSHA256'}
    require(plan.get('planSHA256') == digest(body), 'plan_hash_invalid')


def validate_approval(plan, approval, review, now, *, max_requests=MAX_REQUESTS, max_output=MAX_OUTPUT,
                      user_monitored_billing=False, endpoint_protocol='chat'):
    integer(max_requests, 'request_count_invalid', 1, MAX_REQUESTS)
    integer(max_output, 'output_cap_invalid', 1, MAX_OUTPUT)
    require(approval.get('approved') is True, 'approval_required')
    require(approval.get('planSHA256') == plan['planSHA256'] and approval.get('channel') == plan['channel'], 'approval_scope_mismatch')
    model = approval.get('model')
    require(isinstance(model, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}', model), 'model_required')
    endpoint = approval.get('endpoint')
    try:
        url = urlsplit(endpoint or '')
        route_ok = (url.path.endswith('/chat/completions') if endpoint_protocol == 'chat' else
                    endpoint_protocol == 'code0-gemini-native' and endpoint ==
                    'https://code0.ai/v1beta/models/gemini-3.8-flash:generateContent')
        require(url.scheme == 'https' and url.hostname and '.' in url.hostname and not url.username
                and not url.password and not url.query and not url.fragment and url.port in (None, 443)
                and route_ok, 'endpoint_invalid')
        try:
            ipaddress.ip_address(url.hostname)
        except ValueError:
            pass
        else:
            raise Denied('literal_ip_endpoint_denied')
        require(not url.hostname.endswith(('.local', '.localhost', '.internal')), 'endpoint_invalid')
    except (ValueError, TypeError):
        raise Denied('endpoint_invalid') from None
    expires = integer(approval.get('expires_at'), 'approval_expiry_required')
    require(now < expires <= plan['expires_at'], 'approval_expired')
    credential = approval.get('credential') or {}
    require(credential.get('scope') == 'this_plan_only' and isinstance(credential.get('label'), str)
            and 1 <= len(credential['label']) <= 100, 'credential_scope_required')
    env_name = credential.get('environmentVariable')
    require(isinstance(env_name, str) and re.fullmatch(r'[A-Z][A-Z0-9_]{0,79}', env_name)
            and env_name.endswith(('_KEY', '_TOKEN')), 'credential_env_required')
    # Default remains strict. An isolated caller may explicitly record a user's
    # acceptance of uncertain billing; never turn unverified facts into true flags.
    monitored = (user_monitored_billing is True
                 and approval.get('billingUncertaintyAccepted') is True
                 and review.get('boundStatus') == 'unverified_user_monitored')
    require(not user_monitored_billing or monitored, 'billing_uncertainty_acceptance_required')
    require(review.get('reviewed') is True and
            ((review.get('inputBoundVerified') is True
              and review.get('outputCapCoversAllBillableOutput') is True) or monitored),
            'cost_bound_review_required')
    require(approval.get('costReviewSHA256') == digest(review), 'cost_review_hash_mismatch')
    for name in ('planSHA256', 'model', 'endpoint', 'currency'):
        require(review.get(name) == approval.get(name), 'cost_review_identity_mismatch')
    require(review.get('currency') in ('USD', 'CNY') and isinstance(review.get('evidence'), str)
            and 1 <= len(review['evidence']) <= 2000, 'cost_review_evidence_required')
    require(now < integer(review.get('expires_at'), 'cost_review_expiry_required') <= expires, 'cost_review_expired')
    input_bound = integer(review.get('maxInputTokens'), 'input_bound_required', 1, 2_000_000)
    input_rate = integer(review.get('inputRateMicrounitsPerMillion'), 'input_rate_required')
    output_rate = integer(review.get('outputRateMicrounitsPerMillion'), 'output_rate_required')
    fee = integer(review.get('fixedFeeMicrounitsPerRequest'), 'fixed_fee_required')
    ticket = max(1, (input_bound * input_rate + max_output * output_rate + 999999) // 1000000 + fee)
    ceiling = integer(approval.get('maxCostMicrounits'), 'cost_ceiling_required', 1)
    require(ticket * max_requests <= ceiling, 'full_plan_cost_exceeds_ceiling')
    return dict(ticket=ticket, ceiling=ceiling, inputBound=input_bound, environmentVariable=env_name,
                binding=digest(dict(plan=plan['planSHA256'], approval=approval, review=review)))


@contextmanager
def exclusive(folder):
    lock = contained(folder, folder / 'run.lock')
    token = uuid.uuid4().hex
    try:
        descriptor = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        raise Denied('experiment_locked_review_required') from None
    try:
        with os.fdopen(descriptor, 'w', encoding='ascii') as stream:
            stream.write(token)
            stream.flush()
            os.fsync(stream.fileno())
        yield
    finally:
        # Never remove another owner's lock or automatically recover stale locks.
        if lock.is_file() and lock.read_text(encoding='ascii') == token:
            lock.unlink()


def append_event(journal, value):
    line = json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False).encode('utf-8') + b'\n'
    with journal.open('ab') as stream:
        stream.write(line)
        stream.flush()
        os.fsync(stream.fileno())


def journal_state(folder, plan, policy, rows, approval, *, max_requests=MAX_REQUESTS, max_output=MAX_OUTPUT):
    integer(max_requests, 'request_count_invalid', 1, MAX_REQUESTS)
    integer(max_output, 'output_cap_invalid', 1, MAX_OUTPUT)
    require(len(plan['jobIds']) == max_requests, 'journal_plan_count_invalid')
    marker, journal = folder / 'started.json', folder / 'journal.jsonl'
    if not marker.exists() and not journal.exists():
        write_new(marker, dict(binding=policy['binding']))
        append_event(journal, dict(kind='binding', binding=policy['binding']))
    require(marker.exists() and journal.exists(), 'experiment_state_missing_review_required')
    require(read_json(marker) == dict(binding=policy['binding']), 'experiment_binding_changed')
    require(journal.stat().st_size <= 4_000_000, 'journal_too_large')
    raw = journal.read_bytes()
    require(raw.endswith(b'\n'), 'partial_journal_review_required')
    events = [decode(line) for line in raw.splitlines()]
    require(events and events[0] == dict(kind='binding', binding=policy['binding']), 'journal_binding_invalid')
    done, pending = [], None
    for event in events[1:]:
        require(isinstance(event, dict), 'journal_invalid')
        if event.get('kind') == 'reserved':
            require(pending is None and len(done) < max_requests, 'journal_order_invalid')
            job = plan['jobIds'][len(done)]
            expected = payload_for(rows[job], approval['model'], max_output=max_output)
            require(event == dict(kind='reserved', sample=job, payloadSHA256=digest(expected),
                                 costMicrounits=policy['ticket'], outputTokens=max_output), 'journal_reservation_invalid')
            pending = job
        elif event.get('kind') == 'completed':
            require(pending is not None and event.get('sample') == pending, 'journal_completion_invalid')
            validate_result(event.get('result'), policy['inputBound'], max_output=max_output)
            done.append(pending)
            pending = None
        elif event.get('kind') == 'stopped_unknown':
            raise Denied('previous_unknown_no_resume')
        else:
            raise Denied('journal_event_invalid')
    require(pending is None, 'previous_pending_no_resume')
    require(len(done) * policy['ticket'] <= policy['ceiling'], 'cost_ceiling_exhausted')
    return done


def payload_for(sample, model, *, max_output=MAX_OUTPUT):
    integer(max_output, 'output_cap_invalid', 1, MAX_OUTPUT)
    payload = copy.deepcopy(sample['request'])
    payload['model'] = model
    require(type(payload.get('max_tokens')) is int and payload['max_tokens'] == max_output
            and payload.get('stream') is False and not payload.get('tools'), 'payload_output_cap_invalid')
    return payload


def validate_result(result, input_bound, *, max_output=MAX_OUTPUT):
    integer(max_output, 'output_cap_invalid', 1, MAX_OUTPUT)
    require(isinstance(result, dict) and set(result) == {'content', 'prompt_tokens', 'completion_tokens', 'finish_reason'}
            and isinstance(result.get('content'), str) and 0 < len(result['content']) <= 32000
            and len(result['content'].encode('utf-8')) <= 128000, 'response_content_invalid')
    integer(result.get('prompt_tokens'), 'response_usage_missing', 0, input_bound)
    integer(result.get('completion_tokens'), 'response_output_cap_exceeded', 0, max_output)
    require(result.get('finish_reason') in ('stop', 'length'), 'response_finish_reason_invalid')


def _request_bytes_once(endpoint, payload, key, method, connect_timeout, read_timeout, total_timeout=None,send_gate=None):
    """One pinned HTTPS request; shared by POST and the narrow currency GET."""
    phase = 'request_serialize'; connection = None; primary = None; known_http = None
    deadline_timer=None;expired=threading.Event()
    try:
        url = urlsplit(endpoint)
        if send_gate is not None:
            require(callable(send_gate) and method=='POST' and endpoint=='https://api.deepseek.com/chat/completions',
                    'send_gate_scope_invalid')
        require(type(connect_timeout) is int and 1<=connect_timeout<=30,'connect_timeout_invalid')
        read_bound=180
        if total_timeout is not None:
            require(type(total_timeout) is int and 1<=total_timeout<=900 and method=='POST'
                and endpoint=='https://api.deepseek.com/chat/completions','long_timeout_scope_invalid')
            read_bound=600
        require(read_timeout is None or (type(read_timeout) is int and 1<=read_timeout<=read_bound),'read_timeout_invalid')
        body = None if method=='GET' else json.dumps(payload, ensure_ascii=False, allow_nan=False).encode('utf-8')
        if total_timeout is not None:
            def interrupt_own_request():
                expired.set()
                try:
                    if connection is not None and connection.sock is not None:
                        connection.sock.shutdown(socket.SHUT_RDWR)
                except Exception:pass
            deadline_timer=threading.Timer(total_timeout,interrupt_own_request)
            deadline_timer.daemon=True;deadline_timer.start()
        phase = 'dns_lookup'
        addresses = socket.getaddrinfo(url.hostname, 443, type=socket.SOCK_STREAM)
        require(addresses and all(ipaddress.ip_address(row[4][0]).is_global for row in addresses), 'endpoint_dns_not_public')
        family, kind, proto, _name, address = addresses[0]
        if expired.is_set():raise TimeoutError()

        def connect(_address, _timeout, source_address=None):
            nonlocal phase
            require(source_address is None, 'source_address_denied')
            phase = 'tcp_connect'
            sock = socket.socket(family, kind, proto)
            try:
                sock.settimeout(connect_timeout)
                sock.connect(address)  # One validated IP; no address fallback.
                phase = 'tls_handshake'
                return sock
            except BaseException:
                try: sock.close()
                except Exception: pass
                raise

        phase = 'connection_setup'
        connection = http.client.HTTPSConnection(url.hostname, 443, timeout=connect_timeout)
        connection._create_connection = connect
        phase = 'connection_connect'
        connection.connect()  # Same connection request() would lazily open; no extra POST.
        if expired.is_set():raise TimeoutError()
        if read_timeout is not None:
            connection.sock.settimeout(connect_timeout if send_gate is not None else read_timeout)
        phase = 'request_send'
        # Only header/body submission is serialized by a caller's admission gate.
        # DNS/TLS and waiting for the generated response stay outside that lock.
        with send_gate() if send_gate is not None else nullcontext():
            if expired.is_set():raise TimeoutError()
            connection.request(method, url.path, body=body, headers={
                'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'})
        if send_gate is not None and read_timeout is not None:
            connection.sock.settimeout(read_timeout)
        phase = 'response_headers'
        response = connection.getresponse()
        known_http = http_failure_diagnostic(response, key, read_body=False)
        if response.status != 200:
            raise HttpStatusDenied(http_failure_diagnostic(response, key)) from None
        phase = 'response_body'
        raw = response.read(1_000_001)
        require(len(raw) <= 1_000_000, 'response_too_large')
        known_http['bodyState'] = 'complete'
        return raw
    except BaseException as error:
        if expired.is_set() and isinstance(error,Exception) and not isinstance(error,Denied):
            phase='request_deadline';error=TimeoutError()
        primary = error
        if isinstance(error, Denied) or not isinstance(error, Exception):
            raise
        primary = TransportDenied(exception_diagnostic(error, phase, known_http))
        raise primary from None
    finally:
        if deadline_timer is not None:
            try:
                deadline_timer.cancel()
                if deadline_timer.is_alive():deadline_timer.join(timeout=1)
            except Exception:pass  # Never mask primary; only its own socket is closed below.
        if connection is not None:
            try: connection.close()
            except Exception as error:
                diagnostic = exception_diagnostic(error, 'connection_close', known_http)
                if primary is None:
                    raise TransportDenied(diagnostic) from None
                if isinstance(primary, (HttpStatusDenied, TransportDenied)):
                    primary.diagnostic['cleanupFailure'] = diagnostic


def post_bytes_once(endpoint, payload, key, *, connect_timeout=30, read_timeout=None,total_timeout=None,send_gate=None):
    """One POST; legacy callers keep their original 30-second timeout."""
    return _request_bytes_once(endpoint,payload,key,'POST',connect_timeout,read_timeout,total_timeout,send_gate)


def official_currency_bytes_once(key):
    """One official read-only GET. Caller must discard all but currency in memory."""
    return _request_bytes_once('https://api.deepseek.com/user/balance',None,key,'GET',30,30)


def post_once(endpoint, payload, key):
    parsed = decode(post_bytes_once(endpoint, payload, key))
    choices, usage = parsed.get('choices'), parsed.get('usage')
    require(isinstance(choices, list) and len(choices) == 1 and isinstance(usage, dict), 'response_shape_invalid')
    choice = choices[0]
    message = choice.get('message') or {}
    require(not message.get('tool_calls') and not message.get('function_call'), 'response_tools_denied')
    return dict(content=message.get('content'), prompt_tokens=usage.get('prompt_tokens'),
                completion_tokens=usage.get('completion_tokens'), finish_reason=choice.get('finish_reason'))


def run(root, folder, *, transport=None, credential_reader=None, clock=None):
    """Requires explicit plan-bound approval; default preparation never calls this."""
    root, folder = Path(root), contained(root, folder)
    clock = time.time if clock is None else clock
    stamp = clock()
    require(type(stamp) in (int, float) and math.isfinite(stamp), 'clock_invalid')
    plan = read_json(contained(folder, folder / 'plan.json'))
    validate_plan(plan, stamp)
    require(folder.name == plan['id'], 'plan_folder_mismatch')
    require(plan.get('directory') == folder.relative_to(root).as_posix(), 'plan_directory_mismatch')
    approval = read_json(contained(folder, folder / 'approval.json'))
    review = read_json(contained(folder, folder / 'cost-review.json'))
    policy = validate_approval(plan, approval, review, stamp)
    rows = load_materials(root)
    with exclusive(folder):
        for name in ('started.json', 'journal.jsonl'):
            contained(folder, folder / name)
        done = journal_state(folder, plan, policy, rows, approval)
        if len(done) == MAX_REQUESTS:
            return dict(state='completed', attempts=MAX_REQUESTS, callsThisRun=0)
        reader = os.environ.get if credential_reader is None else credential_reader
        key = reader(policy['environmentVariable'])
        require(isinstance(key, str) and 8 <= len(key) <= 4096 and not re.search(r'[\r\n\x00]', key), 'credential_unavailable')
        sender = post_once if transport is None else transport
        calls = 0
        for job in plan['jobIds'][len(done):]:
            validate_plan(plan, clock())
            validate_approval(plan, approval, review, clock())
            require(read_json(contained(folder, folder / 'approval.json')) == approval
                    and read_json(contained(folder, folder / 'cost-review.json')) == review,
                    'approval_changed_during_run')
            rows = load_materials(root)
            require(len(done) < MAX_REQUESTS and (len(done) + 1) * policy['ticket'] <= policy['ceiling'], 'budget_exhausted')
            payload = payload_for(rows[job], approval['model'])
            append_event(folder / 'journal.jsonl', dict(kind='reserved', sample=job,
                payloadSHA256=digest(payload), costMicrounits=policy['ticket'], outputTokens=MAX_OUTPUT))
            try:
                calls += 1
                result = sender(approval['endpoint'], copy.deepcopy(payload), key)
                validate_result(result, policy['inputBound'])
                require(key not in result['content'], 'response_contains_credential')
                append_event(folder / 'journal.jsonl', dict(kind='completed', sample=job, result=result))
                done.append(job)
            except BaseException as error:
                # Keep full reservation even for a timeout, invalid response or cancellation.
                append_event(folder / 'journal.jsonl', dict(kind='stopped_unknown', sample=job))
                if isinstance(error, (KeyboardInterrupt, SystemExit)):
                    raise
                raise Denied('request_unknown_batch_stopped_no_retry') from None
        del key
        return dict(state='completed', attempts=len(done), callsThisRun=calls,
                    reservedCostMicrounits=len(done) * policy['ticket'], currency=approval['currency'])
