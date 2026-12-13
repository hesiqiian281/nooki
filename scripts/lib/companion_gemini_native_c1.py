"""One fresh native C1 compatibility check; no continuation or production imports."""
from contextvars import ContextVar
import hashlib
import ipaddress
from pathlib import Path
import time
import uuid

import companion_ab_experiment as ab
import companion_gemini_native as native

DRAFT = '.runtime-cache/companion-gemini-native/draft-c3879b299a93439fa74b2e19584ae294'
KEY_FILE = Path(r'D:\chengku2\codexxm\api key.txt')
CODE = ('scripts/lib/companion_ab_experiment.py', 'scripts/lib/companion_gemini_native.py',
        'scripts/lib/companion_gemini_native_c1.py', 'scripts/gemini-native-c1.py')
LIMITS = dict(maxRequests=1, maxOutputTokens=1200, maxPayloadBytes=131072, retries=0)


def pins(root):
    paths = [*CODE, DRAFT+'/first-native.request.draft.json', DRAFT+'/first-source.request.json']
    return {p: hashlib.sha256((Path(root)/p).read_bytes()).hexdigest() for p in paths}


def prepare(root, storage=None, now=None):
    root = Path(root)
    now = int(time.time() if now is None else now)
    base = ab.contained(root, storage or root/'.runtime-cache/companion-ab-experiment')
    folder = base/('native-c1-'+uuid.uuid4().hex)
    source = ab.read_json(root/DRAFT/'first-source.request.json')
    request = ab.read_json(root/DRAFT/'first-native.request.draft.json')
    ab.require(native.to_native(source) == request, 'native_c1_source_drift')
    plan = dict(id=folder.name, directory=folder.relative_to(root).as_posix(), channel='desktop',
        created_at=now, expires_at=now+86400, limits=LIMITS, model=native.MODEL,
        endpoint=native.ENDPOINT, sourceHashes=pins(root), requestSHA256=ab.digest(request),
        thinking='service_default_unverified', temperature=1.05, protocol='native_schema_nonstream')
    plan['planSHA256'] = ab.digest(plan)
    folder.mkdir(parents=True, exist_ok=False)
    review = dict(reviewed=False, planSHA256=plan['planSHA256'], model=native.MODEL,
        endpoint=native.ENDPOINT, currency='CNY', expires_at=None, maxInputTokens=1048576,
        inputRateMicrounitsPerMillion=1875000, outputRateMicrounitsPerMillion=9375000,
        fixedFeeMicrounitsPerRequest=0, inputBoundVerified=False,
        outputCapCoversAllBillableOutput=False, boundStatus='unverified',
        evidence='Conditional user-supplied prior prices; native billing and thinking not verified')
    approval = dict(approved=False, planSHA256=plan['planSHA256'], channel='desktop',
        model=native.MODEL, endpoint=native.ENDPOINT, currency='CNY', authorized_at=None, expires_at=None,
        maxCostMicrounits=2000000, acceptUnverifiedNativeParameters=False, billingUncertaintyAccepted=False,
        credential=dict(environmentVariable='WHALE_NATIVE_C1_KEY', scope='this_plan_only', label='Code0 file'),
        costReviewSHA256=None)
    for name, value in {'plan.json': plan, 'request.frozen.json': request,
                        'approval.json': approval, 'cost-review.json': review}.items():
        ab.write_new(folder/name, value)
    return folder


def context(root, folder, now):
    root = Path(root); folder = ab.contained(root, folder)
    p = ab.read_json(folder/'plan.json')
    ab.require(p['id'] == folder.name and p['directory'] == folder.relative_to(root).as_posix()
        and p['planSHA256'] == ab.digest({k:v for k,v in p.items() if k != 'planSHA256'}), 'native_c1_plan_changed')
    ab.require(p['limits'] == LIMITS and p['sourceHashes'] == pins(root)
        and p['model'] == native.MODEL and p['endpoint'] == native.ENDPOINT
        and p['thinking'] == 'service_default_unverified' and p['temperature'] == 1.05
        and p['protocol'] == 'native_schema_nonstream' and p['channel'] == 'desktop', 'native_c1_scope_changed')
    ab.require(p['created_at'] <= now < p['expires_at'] == p['created_at']+86400, 'native_c1_plan_expired')
    request = ab.read_json(folder/'request.frozen.json')
    ab.require(p['requestSHA256'] == ab.digest(request)
        and request == ab.read_json(root/DRAFT/'first-native.request.draft.json'), 'native_c1_payload_changed')
    a, r = (ab.read_json(folder/n) for n in ('approval.json','cost-review.json'))
    ab.require(a.get('approved') is True, 'fresh_native_c1_authorization_required')
    authorized = ab.integer(a.get('authorized_at'), 'native_c1_grant_time')
    ab.require(authorized <= now < a.get('expires_at',0) <= authorized+3600, 'native_c1_grant_window')
    ab.require(a.get('acceptUnverifiedNativeParameters') is True, 'native_c1_parameter_acceptance_required')
    ab.require(a.get('credential',{}).get('environmentVariable') == 'WHALE_NATIVE_C1_KEY', 'native_c1_credential_scope')
    monitored = a.get('billingUncertaintyAccepted') is True
    policy = native.budget_policy(p, a, r, now, max_requests=1, user_monitored_billing=monitored)
    ab.require(not (folder/'CANCEL').exists(), 'native_c1_cancelled')
    return p, a, r, policy, request


def read_key():
    # Called only after fresh scope, billing, source binding and one-shot checks.
    ab.require(KEY_FILE.is_file() and not KEY_FILE.is_symlink() and KEY_FILE.stat().st_size <= 8192,
               'native_c1_key_source_invalid')
    key = KEY_FILE.read_text(encoding='utf-8-sig').strip()
    ab.require(8 <= len(key) <= 1000 and key.isascii() and not any(c.isspace() for c in key),
               'native_c1_key_format_invalid')
    return key


def run(root, folder, *, transport=None, reader=None, clock=None, ticket=None):
    root, folder = Path(root), Path(folder)
    clock = time.time if clock is None else clock
    bound = context(root, folder, clock())
    transport = ab.post_bytes_once if transport is None else transport
    reader = read_key if reader is None else reader
    with ab.exclusive(folder):
        ab.require(not any((folder/n).exists() for n in ('started.json','journal.jsonl','result.json')),
                   'native_c1_already_started_no_resume')
        ab.write_new(folder/'started.json', dict(binding=bound[3]['binding']))
        attempts = reads = 0
        phase = 'preflight'
        key = None
        try:
            ab.require(context(root, folder, clock()) == bound, 'native_c1_binding_changed')
            phase = 'credential'
            reads += 1
            key = reader()
            ab.require(isinstance(key,str) and 8 <= len(key) <= 1000 and key.isascii()
                       and not any(c.isspace() for c in key), 'native_c1_key_invalid')
            ab.require(context(root, folder, clock()) == bound, 'native_c1_changed_before_post')
            phase = 'request_persist'
            ab.append_event(folder/'journal.jsonl', dict(kind='reserved', sample='C1',
                payloadSHA256=bound[0]['requestSHA256'], costMicrounits=bound[3]['ticket'], outputTokens=1200))
            attempts = 1
            token = ticket.set(True) if ticket is not None else None
            try:
                phase = 'transport'
                raw = transport(native.ENDPOINT, bound[4], key)
            finally:
                if ticket is not None: ticket.reset(token)
            phase = 'raw_response'
            ab.require(isinstance(raw,bytes) and len(raw) <= 1000000, 'native_c1_raw_invalid')
            ab.require(key.encode('ascii') not in raw, 'native_c1_key_echo_denied')
            with (folder/'response.http.bin').open('xb') as stream: stream.write(raw)
            metadata = {}
            phase = 'native_decode'
            result = native.from_native(raw, bound[3]['inputBound'], native_metadata=metadata)
            phase = 'result_persist'
            ab.write_new(folder/'native-metadata.json', metadata)
            ab.write_new(folder/'result.json', result)
            ab.require(ab.read_json(folder/'result.json') == result, 'native_c1_reload_changed')
            ab.append_event(folder/'journal.jsonl', dict(kind='completed', sample='C1',
                resultSHA256=ab.digest(result)))
            return dict(state='completed_stop_for_review', attempts=1, completed=1, retries=0)
        except BaseException as error:
            ab.write_new(folder/'failure.json', ab.failure_record(error, phase, secret=key))
            ab.append_event(folder/'journal.jsonl', dict(kind='stopped_unknown', attempts=attempts,
                                                       completed=0, retries=0))
            raise ab.Denied('native_c1_stopped_no_retry') from None
        finally:
            key = None
            ab.write_new(folder/'receipt.json', dict(attempts=attempts, credentialReads=reads,
                         credentialPersisted=False, retries=0))


def network_guard():
    ticket = ContextVar('native_c1_one_post', default=False)
    def audit(event, args):
        if event == 'subprocess.Popen': raise ab.Denied('native_c1_subprocess_denied')
        if event in ('socket.getaddrinfo','socket.connect','socket.sendto'):
            allowed = ticket.get() and ((event == 'socket.getaddrinfo' and args[:2] == ('code0.ai',443))
                or (event == 'socket.connect' and args[1][1] == 443 and ipaddress.ip_address(args[1][0]).is_global))
            ab.require(allowed, 'native_c1_network_denied')
    return ticket, audit
