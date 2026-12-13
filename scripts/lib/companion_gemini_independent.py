"""Four independent native checks of frozen A/E0 desktop cases; no old resume."""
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
from companion_continuous_experiment import source_hashes

ORIGIN = '.runtime-cache/companion-ab-experiment/desktop-models-4f10fb65642d4762878ba5813d2f9d0e'
SOURCE_HASHES = {
    'requests.json': '6ec177c70aa8d2825eb7c357053ef7120f931c2eced1b036bf0cccabac8543b0',
    'group-mapping.private-to-review.json': '6329cec7b59067776266fac9147e4c9cf020aef3436823e0454fafee7c125136',
    'remaining-unattempted-v1/review/actual-review.json': 'e9ba071233d4e499949d21ee99e1f94cd3c6db2b7f3ef4ee705c01cfbe0bf0e1',
}
CASES = ('daily-coaster/desktop', 'daily-calendar/desktop', 'resolved-coaster/desktop', 'help-calendar/desktop')
LIMITS = dict(maxRequests=4, maxOutputTokens=1200, maxPayloadBytes=131072, retries=0)
ENV = 'WHALE_NATIVE_INDEPENDENT_KEY'
CODE = (*single.CODE, 'scripts/lib/companion_continuous_experiment.py',
        'scripts/lib/companion_gemini_independent.py', 'scripts/gemini-native-independent.py',
        'engine/test_companion_gemini_independent.py')


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def plan_folder(root, plan_id):
    ab.require(isinstance(plan_id, str) and re.fullmatch(r'native-independent-[0-9a-f]{32}', plan_id),
               'native_independent_plan_id')
    root = Path(root)
    return ab.contained(root, root/'.runtime-cache/companion-ab-experiment'/plan_id)


def materials(root):
    origin = Path(root)/ORIGIN
    for name, expected in SOURCE_HASHES.items():
        ab.require(sha(origin/name) == expected, 'native_independent_source_changed')
    rows = ab.read_json(origin/'requests.json')
    mapping = ab.read_json(origin/'group-mapping.private-to-review.json')
    reviews = {r['label']: r for r in ab.read_json(origin/'remaining-unattempted-v1/review/actual-review.json')}
    completed = {}; reserved = {}; origin_hashes = {ORIGIN+'/'+n: h for n,h in SOURCE_HASHES.items()}
    for name in ('M0/journal.jsonl', 'remaining-unattempted-v1/M0/journal.jsonl'):
        origin_hashes[ORIGIN+'/'+name] = sha(origin/name)
        for line in (origin/name).read_text(encoding='utf-8').splitlines():
            event = ab.decode(line)
            if event['kind'] == 'reserved': reserved[event['sample']] = event['payloadSHA256']
            if event['kind'] == 'completed':
                ab.require(event['sample'] not in completed, 'native_independent_baseline_duplicate')
                completed[event['sample']] = event['result']
    jobs = []
    for index, case in enumerate(CASES):
        row = next(r for r in rows if r['arm'] == 'M0' and r['materialId'] == case)
        source = row['request']; baseline = completed[row['id']]
        label = next(r['label'] for r in mapping if r['job'] == row['id'])
        old_review = reviews[label]
        ab.require(ab.digest(source) == row['requestSHA256'] == reserved[row['id']]
            and baseline['content'] == old_review['fullVisibleContent']
            and ab.decode(baseline['content'])['reply'] == old_review['reply']
            and baseline['finish_reason'] == 'stop', 'native_independent_baseline_changed')
        body = native.to_native(source, independent_user_prefix=case == 'resolved-coaster/desktop')
        jobs.append(dict(id=f'I{index+1}', materialId=case, sourceChatRequest=source,
            request=body, requestSHA256=ab.digest(body), baselineResult=baseline,
            userText=ab.decode(source['messages'][-1]['content'])['current_request']))
    return jobs, origin_hashes


def pins(root):
    return {n: sha(Path(root)/n) for n in dict.fromkeys(CODE)}


def prepare(root, storage=None, now=None):
    root = Path(root); now = int(time.time() if now is None else now)
    jobs, hashes = materials(root)
    folder = ab.contained(root, storage or root/'.runtime-cache/companion-ab-experiment')/('native-independent-'+uuid.uuid4().hex)
    mapping = [dict(label='sample-'+uuid.uuid4().hex[:12], case=job['id'], service=service,
                    materialId=job['materialId']) for job in jobs for service in ('baseline', 'native')]
    plan = dict(id=folder.name, directory=folder.relative_to(root).as_posix(), channel='desktop',
        created_at=now, expires_at=now+86400, limits=LIMITS, model=native.MODEL, endpoint=native.ENDPOINT,
        sourceHashes=pins(root), productionHashes=source_hashes(root), originHashes=hashes,
        jobsSHA256=ab.digest(jobs), mappingSHA256=ab.digest(mapping), temperature=1.05,
        thinking='service_default_unverified_not_disabled', protocol='native_schema_nonstream_independent',
        purpose='new_four_native_cases_with_reused_old_baseline_not_model_only_causality')
    plan['planSHA256'] = ab.digest(plan)
    approval = dict(approved=False, planSHA256=plan['planSHA256'], channel='desktop', model=native.MODEL,
        endpoint=native.ENDPOINT, currency='CNY', authorized_at=None, expires_at=None, maxCostMicrounits=8000000,
        acceptUnverifiedNativeParameters=False, billingUncertaintyAccepted=False,
        credential=dict(environmentVariable=ENV, scope='this_plan_only', label='Code0 file'), costReviewSHA256=None)
    review = dict(reviewed=False, planSHA256=plan['planSHA256'], model=native.MODEL, endpoint=native.ENDPOINT,
        currency='CNY', expires_at=None, maxInputTokens=1048576, inputRateMicrounitsPerMillion=1875000,
        outputRateMicrounitsPerMillion=9375000, fixedFeeMicrounitsPerRequest=0, inputBoundVerified=False,
        outputCapCoversAllBillableOutput=False, boundStatus='unverified', evidence='Prior user rates only; relay billing cap unverified')
    folder.mkdir(parents=True, exist_ok=False)
    for name, value in {'plan.json': plan, 'approval.json': approval, 'cost-review.json': review,
                        'jobs.frozen.json': jobs, 'group-mapping.private-to-review.json': mapping}.items():
        ab.write_new(folder/name, value)
    export_review(folder, jobs, mapping, {}, {}, set(), directory='review.prepared')
    return folder


def context(root, folder, now):
    root = Path(root); folder = ab.contained(root, folder); p = ab.read_json(folder/'plan.json')
    ab.require(re.fullmatch(r'native-independent-[0-9a-f]{32}', folder.name) and p['id'] == folder.name
        and p['directory'] == folder.relative_to(root).as_posix()
        and p['planSHA256'] == ab.digest({k:v for k,v in p.items() if k != 'planSHA256'}), 'native_independent_plan_changed')
    jobs, hashes = materials(root); mapping = ab.read_json(folder/'group-mapping.private-to-review.json')
    ab.require(p['sourceHashes'] == pins(root) and p['productionHashes'] == source_hashes(root)
        and p['originHashes'] == hashes and p['limits'] == LIMITS and p['channel'] == 'desktop'
        and p['model'] == native.MODEL and p['endpoint'] == native.ENDPOINT and p['temperature'] == 1.05
        and p['thinking'] == 'service_default_unverified_not_disabled' and p['protocol'] == 'native_schema_nonstream_independent'
        and p['purpose'] == 'new_four_native_cases_with_reused_old_baseline_not_model_only_causality', 'native_independent_scope_changed')
    ab.require(p['created_at'] <= now < p['expires_at'] == p['created_at']+86400, 'native_independent_plan_expired')
    ab.require(ab.read_json(folder/'jobs.frozen.json') == jobs and ab.digest(jobs) == p['jobsSHA256']
        and ab.digest(mapping) == p['mappingSHA256'], 'native_independent_material_changed')
    a, r = (ab.read_json(folder/n) for n in ('approval.json', 'cost-review.json'))
    ab.require(a.get('approved') is True, 'fresh_native_independent_authorization_required')
    stamp = ab.integer(a.get('authorized_at'), 'native_independent_grant_time')
    ab.require(stamp <= now < a.get('expires_at', 0) <= stamp+3600
        and a.get('acceptUnverifiedNativeParameters') is True
        and a.get('credential', {}).get('environmentVariable') == ENV, 'native_independent_acceptance_scope')
    policy = native.budget_policy(p, a, r, now, max_requests=4,
        user_monitored_billing=a.get('billingUncertaintyAccepted') is True)
    ab.require(not (folder/'CANCEL').exists(), 'native_independent_cancelled')
    return p, a, r, policy, jobs, mapping


def export_review(folder, jobs, mapping, results, raws, attempted, *, directory='review'):
    target = Path(folder)/directory; target.mkdir(exist_ok=False)
    items = []
    for label in mapping:
        job = next(j for j in jobs if j['id'] == label['case'])
        baseline = label['service'] == 'baseline'
        result = job['baselineResult'] if baseline else results.get(job['id'])
        raw_visible = result['content'] if result else None
        if not result and job['id'] in raws:
            try:
                parts = ab.decode(raws[job['id']])['candidates'][0]['content']['parts']
                raw_visible = ''.join(p['text'] for p in parts if isinstance(p, dict) and isinstance(p.get('text'), str)
                    and ('thought' not in p or p['thought'] is False))
            except (ab.Denied, KeyError, IndexError, TypeError): pass
        status = 'completed' if result else 'received_not_committed' if job['id'] in raws else \
                 'attempted_no_saved_response' if job['id'] in attempted else 'not_attempted'
        items.append(dict(label=label['label'], case=job['id'], userText=job['userText'],
            syntheticHistory=copy.deepcopy(job['sourceChatRequest']['messages'][1:-1]),
            fullVisibleContent=raw_visible, reply=ab.decode(result['content'])['reply'] if result else None,
            status=status, assessment=None))
    items.sort(key=lambda r: r['label'])
    ab.write_new(target/'items.json', items)
    lines = ['# Full synthetic outputs; model mapping stored separately', '',
        'Preparation knows identities; not independent blind review. Cases are independent, not one conversation.', '']
    for item in items:
        lines.extend([f'## {item["label"]} / {item["case"]}', '', item['userText'], '', 'Status: '+item['status'], '',
                      item['reply'] if item['reply'] is not None else 'NO COMMITTED REPLY', '',
                      'Full visible envelope:', '', item['fullVisibleContent'] or 'NO SAVED VISIBLE CONTENT', ''])
    with (target/'full-transcript.md').open('x', encoding='utf-8') as f: f.write('\n'.join(lines))


def run(root, folder, *, transport=None, reader=None, clock=None, ticket=None):
    root, folder = Path(root), Path(folder); clock = time.time if clock is None else clock
    bound = context(root, folder, clock()); transport = ab.post_bytes_once if transport is None else transport
    reader = single.read_key if reader is None else reader
    def fresh(): ab.require(context(root, folder, clock()) == bound, 'native_independent_binding_changed')
    with ab.exclusive(folder):
        ab.require(not any((folder/n).exists() for n in ('started.json', 'journal.jsonl', 'receipt.json')),
                   'native_independent_already_started_no_resume')
        ab.write_new(folder/'started.json', dict(binding=bound[3]['binding']))
        reads = 0; key = None; attempted = set(); raws = {}; results = {}; phase = 'preflight'; name = 'batch'
        try:
            fresh(); phase = 'credential'; reads = 1; key = reader()
            ab.require(isinstance(key, str) and 8 <= len(key) <= 1000 and key.isascii()
                       and not any(c.isspace() for c in key), 'native_independent_key_invalid')
            for job in bound[4]:
                name = job['id']; fresh(); phase = 'request_persist'
                ab.require(len(attempted) < 4 and (len(attempted)+1)*bound[3]['ticket'] <= bound[3]['ceiling'],
                           'native_independent_budget_or_count')
                body = copy.deepcopy(job['request'])
                ab.require(ab.digest(body) == job['requestSHA256'], 'native_independent_payload_changed')
                ab.write_new(folder/f'request-{name}.json', body)
                ab.append_event(folder/'journal.jsonl', dict(kind='reserved', sample=name,
                    payloadSHA256=job['requestSHA256'], costMicrounits=bound[3]['ticket'], outputTokens=1200))
                attempted.add(name); phase = 'transport'
                token = ticket.set(True) if ticket is not None else None
                try: raw = transport(native.ENDPOINT, body, key)
                finally:
                    if ticket is not None: ticket.reset(token)
                phase = 'raw_response'
                ab.require(isinstance(raw, bytes) and len(raw) <= 1000000, 'native_independent_raw_invalid')
                ab.require(key.encode() not in raw, 'native_independent_key_echo_denied')
                try: outer = ab.decode(raw)
                except ab.Denied: outer = None
                ab.require(outer is None or key not in json.dumps(outer, ensure_ascii=False), 'native_independent_key_echo_denied')
                with (folder/f'response-{name}.http.bin').open('xb') as f: f.write(raw)
                raws[name] = raw; fresh(); phase = 'native_decode'; metadata = {}
                result = native.from_native(raw, bound[3]['inputBound'], native_metadata=metadata)
                phase = 'result_persist'
                ab.write_new(folder/f'result-{name}.json', result)
                ab.write_new(folder/f'native-metadata-{name}.json', metadata)
                reloaded = {}; again = native.from_native((folder/f'response-{name}.http.bin').read_bytes(),
                    bound[3]['inputBound'], native_metadata=reloaded)
                ab.require(again == ab.read_json(folder/f'result-{name}.json') == result
                    and reloaded == ab.read_json(folder/f'native-metadata-{name}.json') == metadata,
                    'native_independent_reload_changed')
                fresh(); results[name] = result
                ab.append_event(folder/'journal.jsonl', dict(kind='committed', sample=name, resultSHA256=ab.digest(result)))
            ab.write_new(folder/'completed.json', dict(attempts=4, completed=4))
            return dict(state='completed_stop_for_review', attempts=4, completed=4)
        except BaseException as error:
            failure = ab.failure_record(error, phase, secret=key)
            ab.write_new(folder/f'failure-{name}.json', failure)
            ab.append_event(folder/'journal.jsonl', dict(kind='stopped_batch', attempts=len(attempted), completed=len(results), code=failure['code']))
            return dict(state='stopped_no_retry', attempts=len(attempted), completed=len(results), code=failure['code'])
        finally:
            key = None
            ab.write_new(folder/'receipt.json', dict(attempts=len(attempted), responsesReceived=len(raws),
                completed=len(results), credentialReads=reads, retries=0))
            export_review(folder, bound[4], bound[5], results, raws, attempted)
