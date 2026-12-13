"""Fresh one-call C4 check of an exact saved native request, not an old resume."""
import copy
import hashlib
import json
from pathlib import Path
import re
import time
import uuid

import companion_ab_experiment as ab
import companion_gemini_native as native
import companion_gemini_native_c1 as single
import companion_gemini_display_compare as display
from companion_gemini_native_history import NativeHistory
from companion_continuous_experiment import source_hashes

ORIGIN = '.runtime-cache/companion-ab-experiment/native-four-02a20a73548e46c6b52c24b2eb7e5aaa'
EVIDENCE = 'docs/evidence/companion-gemini-native-four-stopped_2026-11-09.json'
EVIDENCE_SHA = '9c85bea42048002a3496647a1f67ec3709bb317e555a043b3d1052817dc475f0'
LIMITS = dict(maxRequests=1, maxOutputTokens=1200, maxPayloadBytes=131072, retries=0)
ENV = 'WHALE_NATIVE_C4_KEY'
CODE = (*single.CODE, 'scripts/lib/companion_gemini_native_history.py',
        'scripts/lib/companion_gemini_display_compare.py', 'scripts/lib/companion_continuous_experiment.py',
        'scripts/lib/companion_gemini_c4.py', 'scripts/gemini-native-c4.py', 'engine/test_companion_gemini_c4.py')


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def plan_folder(root, plan_id):
    ab.require(isinstance(plan_id, str) and re.fullmatch(r'native-c4-[0-9a-f]{32}', plan_id), 'native_c4_plan_id')
    root = Path(root)
    return ab.contained(root, root/'.runtime-cache/companion-ab-experiment'/plan_id)


def inputs(root):
    root = Path(root)
    ab.require(sha(root/EVIDENCE) == EVIDENCE_SHA, 'native_c4_origin_evidence_changed')
    evidence = ab.read_json(root/EVIDENCE)
    origin = ab.contained(root, root/ORIGIN)
    hashes = {EVIDENCE: EVIDENCE_SHA}
    for name, expected in evidence['originalExecutionFilesSHA256'].items():
        target = ab.contained(origin, origin/name)
        ab.require(sha(target) == expected, 'native_c4_origin_file_changed')
        hashes[target.relative_to(root).as_posix()] = expected
    ab.require(ab.read_json(origin/'receipt.json') == dict(
        attempts=4, responsesReceived=3, completed=3, credentialReads=1, retries=0), 'native_c4_origin_receipt')
    history = NativeHistory(origin/'native-history', origin.name, display_policy=display.POLICY)
    records = history.load()
    request = ab.read_json(origin/'request-C4.json')
    visible = ab.read_json(origin/'host.offline-or-live.json')[2]['historyAfter']
    ab.require(len(records) == 3 and len(visible) == 6 and len(request['contents']) == 7
        and request['contents'][:-1] == NativeHistory._prefix(records), 'native_c4_prefix_changed')
    for i, record in enumerate(records):
        ab.require(visible[2*i]['role'] == 'user' and visible[2*i]['content'] == record['userText']
            and visible[2*i+1]['role'] == 'assistant'
            and visible[2*i+1]['content'] == record['displayComparison']['visibleReply'], 'native_c4_visible_prefix')
    ab.require(request['generationConfig'] == records[-1]['request']['generationConfig']
        and len(json.dumps(request, ensure_ascii=False).encode()) <= LIMITS['maxPayloadBytes'], 'native_c4_parameters')
    return request, visible, records, hashes


def pins(root):
    return {name: sha(Path(root)/name) for name in dict.fromkeys(CODE)}


def prepare(root, storage=None, now=None):
    root = Path(root); now = int(time.time() if now is None else now)
    request, visible, records, origin_hashes = inputs(root)
    folder = ab.contained(root, storage or root/'.runtime-cache/companion-ab-experiment')/('native-c4-'+uuid.uuid4().hex)
    plan = dict(id=folder.name, directory=folder.relative_to(root).as_posix(), channel='desktop',
        created_at=now, expires_at=now+86400, limits=LIMITS, model=native.MODEL, endpoint=native.ENDPOINT,
        sourceHashes=pins(root), productionHashes=source_hashes(root), originHashes=origin_hashes,
        requestSHA256=ab.digest(request), visiblePrefixSHA256=ab.digest(visible), recordsSHA256=ab.digest(records),
        displayPolicy=display.POLICY, thinking='service_default_unverified_not_disabled', temperature=1.05,
        purpose='new_single_C4_exact_saved_request_not_resume')
    plan['planSHA256'] = ab.digest(plan)
    approval = dict(approved=False, planSHA256=plan['planSHA256'], channel='desktop', model=native.MODEL,
        endpoint=native.ENDPOINT, currency='CNY', authorized_at=None, expires_at=None, maxCostMicrounits=2000000,
        acceptUnverifiedNativeParameters=False, acceptDisplayPolicy=None, billingUncertaintyAccepted=False,
        credential=dict(environmentVariable=ENV, scope='this_plan_only', label='Code0 file'), costReviewSHA256=None)
    review = dict(reviewed=False, planSHA256=plan['planSHA256'], model=native.MODEL, endpoint=native.ENDPOINT,
        currency='CNY', expires_at=None, maxInputTokens=1048576, inputRateMicrounitsPerMillion=1875000,
        outputRateMicrounitsPerMillion=9375000, fixedFeeMicrounitsPerRequest=0, inputBoundVerified=False,
        outputCapCoversAllBillableOutput=False, boundStatus='unverified',
        evidence='Prior user rates only; native billing and hidden thinking caps unverified')
    folder.mkdir(parents=True, exist_ok=False)
    for name, value in {'plan.json': plan, 'approval.json': approval, 'cost-review.json': review,
                        'request.frozen.json': request, 'start.visible.json': visible,
                        'start.native-records.json': records,
                        'review.pending.json': dict(turn='C4', reply=None, assessment=None)}.items():
        ab.write_new(folder/name, value)
    return folder


def context(root, folder, now):
    root = Path(root); folder = ab.contained(root, folder); p = ab.read_json(folder/'plan.json')
    ab.require(re.fullmatch(r'native-c4-[0-9a-f]{32}', folder.name) and p['id'] == folder.name
        and p['directory'] == folder.relative_to(root).as_posix()
        and p['planSHA256'] == ab.digest({k:v for k,v in p.items() if k != 'planSHA256'}), 'native_c4_plan_changed')
    request, visible, records, origin_hashes = inputs(root)
    ab.require(p['sourceHashes'] == pins(root) and p['productionHashes'] == source_hashes(root)
        and p['originHashes'] == origin_hashes and p['limits'] == LIMITS and p['channel'] == 'desktop'
        and p['model'] == native.MODEL and p['endpoint'] == native.ENDPOINT
        and p['thinking'] == 'service_default_unverified_not_disabled' and p['temperature'] == 1.05
        and p['displayPolicy'] == display.POLICY and p['purpose'] == 'new_single_C4_exact_saved_request_not_resume',
        'native_c4_scope_changed')
    ab.require(p['created_at'] <= now < p['expires_at'] == p['created_at']+86400, 'native_c4_plan_expired')
    for name, value, digest_name in [('request.frozen.json', request, 'requestSHA256'),
            ('start.visible.json', visible, 'visiblePrefixSHA256'), ('start.native-records.json', records, 'recordsSHA256')]:
        ab.require(ab.read_json(folder/name) == value and ab.digest(value) == p[digest_name], 'native_c4_material_changed')
    a, r = (ab.read_json(folder/n) for n in ('approval.json', 'cost-review.json'))
    ab.require(a.get('approved') is True, 'fresh_native_c4_authorization_required')
    authorized = ab.integer(a.get('authorized_at'), 'native_c4_grant_time')
    ab.require(authorized <= now < a.get('expires_at', 0) <= authorized+3600, 'native_c4_grant_window')
    ab.require(a.get('acceptUnverifiedNativeParameters') is True and a.get('acceptDisplayPolicy') == display.POLICY
        and a.get('credential', {}).get('environmentVariable') == ENV, 'native_c4_acceptance_scope')
    policy = native.budget_policy(p, a, r, now, max_requests=1,
        user_monitored_billing=a.get('billingUncertaintyAccepted') is True)
    ab.require(not (folder/'CANCEL').exists(), 'native_c4_cancelled')
    return p, a, r, policy, request, visible


def run(root, folder, *, transport=None, reader=None, clock=None, ticket=None):
    root, folder = Path(root), Path(folder)
    clock = time.time if clock is None else clock
    bound = context(root, folder, clock())
    transport = ab.post_bytes_once if transport is None else transport
    reader = single.read_key if reader is None else reader
    def fresh():
        ab.require(context(root, folder, clock()) == bound, 'native_c4_binding_changed')
    with ab.exclusive(folder):
        ab.require(not any((folder/n).exists() for n in ('started.json', 'journal.jsonl', 'receipt.json')),
                   'native_c4_already_started_no_resume')
        ab.write_new(folder/'started.json', dict(binding=bound[3]['binding']))
        attempts = reads = received = completed = 0; key = None; phase = 'preflight'
        try:
            fresh(); phase = 'credential'; reads = 1; key = reader()
            ab.require(isinstance(key, str) and 8 <= len(key) <= 1000 and key.isascii()
                       and not any(c.isspace() for c in key), 'native_c4_key_invalid')
            fresh()
            phase = 'request_persist'
            ab.write_new(folder/'request-C4.json', bound[4])
            ab.append_event(folder/'journal.jsonl', dict(kind='reserved', sample='C4',
                payloadSHA256=bound[0]['requestSHA256'], costMicrounits=bound[3]['ticket'], outputTokens=1200))
            attempts = 1
            token = ticket.set(True) if ticket is not None else None
            try:
                phase = 'transport'
                raw = transport(native.ENDPOINT, copy.deepcopy(bound[4]), key)
            finally:
                if ticket is not None: ticket.reset(token)
            phase = 'raw_response'
            ab.require(isinstance(raw, bytes) and len(raw) <= 1000000, 'native_c4_raw_invalid')
            ab.require(key.encode() not in raw, 'native_c4_key_echo_denied')
            try: outer = ab.decode(raw)
            except ab.Denied: outer = None
            ab.require(outer is None or key not in json.dumps(outer, ensure_ascii=False), 'native_c4_key_echo_denied')
            with (folder/'response-C4.http.bin').open('xb') as stream: stream.write(raw)
            received = 1; fresh(); metadata = {}
            phase = 'native_decode'
            result = native.from_native(raw, bound[3]['inputBound'], native_metadata=metadata)
            reply = ab.decode(result['content'])['reply']
            # This frozen-wire check preserves reply exactly; no UI cleaner is run.
            comparison = display.compare(reply, reply)
            visible = copy.deepcopy(bound[5])+[dict(role='user', content=NativeHistory._current(bound[4])),
                                              dict(role='assistant', content=reply)]
            phase = 'history_commit'
            history_dir = folder/'native-history'; history_dir.mkdir()
            for i in range(1, 4):
                (history_dir/f'turn-{i:02}.json').write_bytes((root/ORIGIN/'native-history'/f'turn-{i:02}.json').read_bytes())
            history = NativeHistory(history_dir, Path(ORIGIN).name, display_policy=display.POLICY)
            history.append(bound[4], raw, visible)
            ab.require(len(history.load()) == 4, 'native_c4_reload_failed')
            phase = 'result_persist'
            ab.write_new(folder/'result-C4.json', result)
            ab.write_new(folder/'native-metadata-C4.json', metadata)
            ab.write_new(folder/'end.visible.json', visible)
            ab.write_new(folder/'review-C4.json', dict(turn='C4', rawVisibleContent=result['content'], rawReply=reply,
                comparison=comparison, assessment=None, historyProjection='experimental_native_not_desktop_commit'))
            phase = 'finalize'; fresh()
            ab.append_event(folder/'journal.jsonl', dict(kind='committed', sample='C4', historyCount=8))
            completed = 1
            ab.write_new(folder/'completed.json', dict(attempts=1, completed=1))
            return dict(state='completed_stop_for_review', attempts=1, completed=1)
        except BaseException as error:
            failure = ab.failure_record(error, phase, secret=key)
            failure['stage'] = 'single_C4'
            ab.write_new(folder/'failure-C4.json', failure)
            ab.append_event(folder/'journal.jsonl', dict(kind='stopped_batch', attempts=attempts, completed=0, code=failure['code']))
            return dict(state='stopped_no_retry', attempts=attempts, completed=0, code=failure['code'])
        finally:
            key = None
            ab.write_new(folder/'receipt.json', dict(attempts=attempts, responsesReceived=received,
                completed=completed, credentialReads=reads, retries=0))
