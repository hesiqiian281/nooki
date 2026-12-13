"""Eight desktop model-service draws; no application/config imports or default action.

Literal relay compatibility is unverified. Preparation never grants sending permission.
The existing single-model ledger is retained separately for each four-draw arm.
An outer one-shot marker prevents resuming either arm after any incomplete batch.
"""
from __future__ import annotations

import copy
import hashlib
import json
import os
from pathlib import Path
import re
import time
import uuid

import companion_ab_experiment as ab
from companion_ab_desktop_rules import validate_response

CATALOG = '.runtime-cache/companion-model-feasibility/20261108/source-materials.catalog.json'
CATALOG_SHA = 'a1efaba61156914dbfcb36360388b5eafd0b0b62b4e0f34ff1848ac04c6f09fc'
CASES = ('daily-coaster/desktop', 'daily-calendar/desktop',
         'resolved-coaster/desktop', 'help-calendar/desktop')
PROFILES = {
    'M0': dict(model='deepseek-flash', endpoint='https://api.deepseek.com/chat/completions',
               environmentVariable='WHALE_DESKTOP_M0_KEY'),
    'M1': dict(model='gemini-3.8-flash', endpoint='https://code0.ai/v1/chat/completions',
               environmentVariable='WHALE_DESKTOP_M1_KEY'),
}
LIMITS = dict(maxRequests=8, perModel=4, maxOutputTokens=1200,
              maxTotalOutputTokens=9600, retries=0, failureStopsWholeBatch=True)
UNKNOWN = [
    'Code0 exact model availability and upstream identity',
    'response_format json_object and desktop envelope support',
    'thinking disabled accepted and effective',
    'temperature 1.05 accepted without ignoring or clamping',
    'max_tokens covers all billable generation including hidden reasoning',
    'input bound and usage semantics',
    'user supplied prices include account/group multiplier and all fees',
    'relay internal retry/fallback behavior (client retry is zero)',
]
CODE = ('scripts/lib/companion_desktop_models.py', 'scripts/lib/companion_ab_experiment.py',
        'scripts/lib/companion_ab_desktop_rules.py', 'scripts/companion-ab-experiment.py')


def hashes(root):
    return {p: hashlib.sha256((Path(root) / p).read_bytes()).hexdigest() for p in CODE}


def source_rows(root):
    raw = (Path(root) / CATALOG).read_bytes()
    ab.require(hashlib.sha256(raw).hexdigest() == CATALOG_SHA, 'source_catalog_changed')
    rows = {r['materialId']: r for r in ab.decode(raw)['rows']}
    return [rows[c] for c in CASES]


def materialize(root):
    rows = []
    for i, source in enumerate(source_rows(root)):
        for arm in (('M0', 'M1') if i % 2 == 0 else ('M1', 'M0')):
            payload = copy.deepcopy(source['sourcePayload'])
            payload['model'] = PROFILES[arm]['model']
            ab.require(set(payload) == {'model', 'messages', 'temperature', 'max_tokens',
                                       'stream', 'response_format', 'thinking'}, 'source_protocol_changed')
            ab.require(payload['max_tokens'] == 1200 and payload['temperature'] == 1.05
                       and payload['stream'] is False
                       and payload['thinking'] == {'type': 'disabled'}
                       and payload['response_format'] == {'type': 'json_object'}, 'source_protocol_changed')
            rows.append(dict(id=f'{i}/{arm}', arm=arm, materialId=source['materialId'],
                             request=payload, requestSHA256=ab.digest(payload)))
    return rows


def prepare(root, storage=None, now=None):
    root = Path(root)
    storage = ab.contained(root, storage or root / '.runtime-cache/companion-ab-experiment')
    rows = materialize(root)
    mapping, blanks = [], []
    for row in rows:
        label = 'sample-' + uuid.uuid4().hex[:12]
        mapping.append(dict(label=label, job=row['id'], arm=row['arm'], materialId=row['materialId']))
        blanks.append(dict(label=label, currentUser=row['request']['messages'][-1]['content'],
                           actualOutput=None, observations=None))
    blanks.sort(key=lambda r: r['label'])
    stamp = int(time.time() if now is None else now)
    plan = dict(schema='desktop-model-services-v1', id='desktop-models-' + uuid.uuid4().hex,
                channel='desktop', created_at=stamp, expires_at=stamp + 86400,
                profiles=copy.deepcopy(PROFILES), limits=LIMITS.copy(), unknowns=UNKNOWN[:],
                comparison='model-service configuration; effective relay parameters unverified',
                sourceCatalogSHA256=CATALOG_SHA, codeHashes=hashes(root),
                jobIds=[r['id'] for r in rows], requestsSHA256=ab.digest(rows),
                mappingSHA256=ab.digest(mapping), blankReviewSHA256=ab.digest(blanks))
    folder = ab.contained(storage, storage / plan['id'])
    plan['directory'] = folder.relative_to(root).as_posix()
    plan['planSHA256'] = ab.digest(plan)
    folder.mkdir(parents=True, exist_ok=False)
    ab.write_new(folder / 'plan.json', plan)
    ab.write_new(folder / 'requests.json', rows)
    approvals, reviews = {}, {}
    for arm, profile in PROFILES.items():
        approvals[arm] = dict(approved=False, planSHA256=plan['planSHA256'], channel='desktop',
            model=profile['model'], endpoint=profile['endpoint'], expires_at=None,
            credential=dict(environmentVariable=profile['environmentVariable'],
                            label=None, scope='this_plan_only'),
            currency='CNY', maxCostMicrounits=None, costReviewSHA256=None)
        reviews[arm] = dict(reviewed=False, inputBoundVerified=False,
            outputCapCoversAllBillableOutput=False, planSHA256=plan['planSHA256'],
            model=profile['model'], endpoint=profile['endpoint'], currency='CNY', expires_at=None,
            maxInputTokens=1048576, inputRateMicrounitsPerMillion=2000000,
            outputRateMicrounitsPerMillion=9375000, fixedFeeMicrounitsPerRequest=0,
            evidence='CONDITIONAL only: user Code0 prices; multiplier, hidden output and input bound unresolved')
    ab.write_new(folder / 'approval.json', dict(arms=approvals, relayUnknownsAccepted=False))
    ab.write_new(folder / 'cost-review.json', reviews)
    review_dir = folder / 'review'
    review_dir.mkdir()
    # Labels conceal arm and future send order, not the case or unique wording of a reply.
    ab.write_new(review_dir / 'blank-review.json', blanks)
    ab.write_new(folder / 'group-mapping.private-to-review.json', mapping)
    return folder, plan


def context(root, folder, now):
    root, folder = Path(root), ab.contained(root, folder)
    plan, rows = ab.read_json(folder / 'plan.json'), ab.read_json(folder / 'requests.json')
    ab.require(plan.get('schema') == 'desktop-model-services-v1', 'plan_schema_invalid')
    ab.require(folder.name == plan['id'] and plan['directory'] == folder.relative_to(root).as_posix(),
               'plan_directory_invalid')
    ab.require(plan['planSHA256'] == ab.digest({k: v for k, v in plan.items() if k != 'planSHA256'}),
               'plan_hash_invalid')
    ab.require(plan['created_at'] <= now < plan['expires_at'] == plan['created_at'] + 86400,
               'plan_expired')
    ab.require(plan['profiles'] == PROFILES and plan['limits'] == LIMITS
               and plan['unknowns'] == UNKNOWN and plan['codeHashes'] == hashes(root)
               and plan['sourceCatalogSHA256'] == CATALOG_SHA, 'plan_scope_changed')
    ab.require(rows == materialize(root) and plan['requestsSHA256'] == ab.digest(rows)
               and plan['jobIds'] == [r['id'] for r in rows], 'frozen_requests_changed')
    ab.require(plan['mappingSHA256'] == ab.digest(ab.read_json(folder / 'group-mapping.private-to-review.json'))
               and plan['blankReviewSHA256'] == ab.digest(ab.read_json(folder / 'review/blank-review.json')),
               'review_mapping_changed')
    grant, reviews = ab.read_json(folder / 'approval.json'), ab.read_json(folder / 'cost-review.json')
    ab.require(set(grant) in ({'arms', 'relayUnknownsAccepted'},
                              {'arms', 'relayUnknownsAccepted', 'userMonitoredBilling'})
               and set(grant['arms']) == set(PROFILES)
               and set(reviews) == set(PROFILES), 'approval_arms_invalid')
    monitored = grant.get('userMonitoredBilling')
    if monitored is not None:
        ab.require(isinstance(monitored, dict) and monitored.get('accepted') is True
                   and monitored.get('planSHA256') == plan['planSHA256']
                   and monitored.get('maxRequests') == 8 and monitored.get('maxCostMicrounits') == 17000000
                   and monitored.get('scope') == 'this_plan_only'
                   and isinstance(monitored.get('userStatement'), str) and monitored['userStatement'].strip()
                   and now < monitored.get('expires_at', 0), 'monitored_billing_scope_invalid')
    policies = {}
    for arm, profile in PROFILES.items():
        approval, review = grant['arms'][arm], reviews[arm]
        ab.require(approval.get('model') == profile['model'] and approval.get('endpoint') == profile['endpoint']
                   and approval.get('credential', {}).get('environmentVariable') == profile['environmentVariable'],
                   'route_credential_scope_changed')
        use_monitored = monitored is not None and arm == 'M1'
        if monitored is not None:
            ab.require(approval.get('maxCostMicrounits') == 17000000
                       and approval.get('expires_at') == monitored['expires_at'], 'monitored_billing_scope_invalid')
        policies[arm] = ab.validate_approval(plan, approval, review, now, max_requests=8, max_output=1200,
                                            user_monitored_billing=use_monitored)
        ab.require(approval['expires_at'] <= now + 3600, 'approval_window_exceeds_hour')
    ab.require(grant['relayUnknownsAccepted'] is True, 'relay_uncertainty_review_required')
    # A single conservative ticket is used by both original single-model ledgers.
    ab.require(policies['M0']['ticket'] == policies['M1']['ticket']
               and policies['M0']['ceiling'] == policies['M1']['ceiling']
               and policies['M0']['inputBound'] == policies['M1']['inputBound'], 'shared_budget_mismatch')
    binding = ab.digest(dict(plan=plan['planSHA256'], grant=grant, reviews=reviews))
    return plan, rows, grant, policies, binding


def _states(folder, plan, rows, grant, policies):
    result = {}
    for arm in PROFILES:
        arm_dir = folder / arm
        arm_dir.mkdir(exist_ok=True)
        subset = {r['id']: r for r in rows if r['arm'] == arm}
        arm_plan = dict(plan, jobIds=list(subset))
        done = ab.journal_state(arm_dir, arm_plan, policies[arm], subset, grant['arms'][arm],
                                max_requests=4, max_output=1200)
        result[arm] = done
    return result


def _review(folder, rows):
    """Visible original content, no arm/model/usage/order in the reviewer artifact."""
    results = {}
    for arm in PROFILES:
        for line in (folder / arm / 'journal.jsonl').read_bytes().splitlines():
            event = ab.decode(line)
            if event.get('kind') == 'completed':
                results[event['sample']] = event['result']
    mapping = ab.read_json(folder / 'group-mapping.private-to-review.json')
    by_job = {r['id']: r for r in rows}
    out = [dict(label=m['label'], currentUser=by_job[m['job']]['request']['messages'][-1]['content'],
                fullVisibleContent=results[m['job']]['content'],
                reply=validate_response(results[m['job']])['reply'], observations=None) for m in mapping]
    return sorted(out, key=lambda r: r['label'])


def run(root, folder, *, transport=None, credential_reader=None, clock=None):
    """Fresh exact approvals + both cost reviews required before any key read.

    Only process-local batch env slots are supported; no config/key-file discovery.
    The transport defaults to the existing strict single HTTPS POST implementation.
    """
    clock = time.time if clock is None else clock
    folder = ab.contained(root, folder)
    plan, rows, grant, policies, binding = context(root, folder, clock())
    transport = ab.post_once if transport is None else transport
    credential_reader = os.environ.get if credential_reader is None else credential_reader
    with ab.exclusive(folder):
        if (folder / 'completed.json').exists():
            states = _states(folder, plan, rows, grant, policies)
            ab.require(all(len(v) == 4 for v in states.values()), 'completed_counts_invalid')
            ab.require(ab.read_json(folder / 'completed.json') == dict(binding=binding, attempts=8, completed=8),
                       'completed_receipt_invalid')
            ab.require(ab.read_json(folder / 'review/actual-review.json') == _review(folder, rows),
                       'completed_review_invalid')
            return dict(attempts=8, completed=8, coldRead=True)
        ab.require(not (folder / 'started.json').exists(), 'batch_incomplete_no_resume')
        ab.require(all(not (folder / a).exists() for a in PROFILES), 'unexpected_arm_state')
        ab.write_new(folder / 'started.json', dict(binding=binding))
        ab.require(not (folder / 'CANCEL').exists(), 'batch_cancelled_or_changed')
        keys = {}
        for arm, profile in PROFILES.items():
            key = credential_reader(profile['environmentVariable'])
            ab.require(isinstance(key, str) and key.strip() == key and 8 <= len(key) <= 1000,
                       'credential_missing_or_invalid')
            ab.require(key not in keys.values(), 'credentials_must_be_route_isolated')
            keys[arm] = key
        for row in rows:
            # Revalidate all frozen content, prices, authorization and expiry before each draw.
            _plan, _rows, _grant, _policies, current = context(root, folder, clock())
            ab.require(current == binding and not (folder / 'CANCEL').exists(), 'batch_cancelled_or_changed')
            arm, profile = row['arm'], PROFILES[row['arm']]
            state = _states(folder, plan, rows, grant, policies)
            ab.require(sum(map(len, state.values())) < 8, 'request_limit_exhausted')
            # Key readers cannot extend the grant or silently mutate the batch.
            _plan, _rows, _grant, _policies, current = context(root, folder, clock())
            ab.require(current == binding and not (folder / 'CANCEL').exists(), 'batch_cancelled_or_changed')
            journal = folder / arm / 'journal.jsonl'
            ab.append_event(journal, dict(kind='reserved', sample=row['id'],
                payloadSHA256=row['requestSHA256'], costMicrounits=policies[arm]['ticket'], outputTokens=1200))
            result = None
            try:
                result = transport(profile['endpoint'], copy.deepcopy(row['request']), keys[arm])
                ab.validate_result(result, policies[arm]['inputBound'], max_output=1200)
                ab.require(result['finish_reason'] == 'stop', 'truncation_no_retry')
                ab.require(not any(k in result['content'] for k in keys.values()), 'credential_echo_denied')
                validate_response(result)
                ab.append_event(journal, dict(kind='completed', sample=row['id'], result=result))
            except Exception as exc:
                # Keep bounded failed observations only after checking both route secrets.
                reason = str(exc) if isinstance(exc, ab.Denied) else 'transport_or_local_failure'
                if not re.fullmatch(r'[a-z_]{1,100}', reason) or any(k in reason for k in keys.values()):
                    reason = 'failure_details_withheld'
                observation = dict(sample=row['id'], reason=reason, responseRetained=False)
                if isinstance(result, dict):
                    try:
                        encoded = json.dumps(result, ensure_ascii=False, allow_nan=False)
                    except (TypeError, ValueError):
                        encoded = ''
                    if encoded and len(encoded.encode('utf-8')) <= 128000 and not any(k in encoded for k in keys.values()):
                        observation.update(responseRetained=True, unvalidatedResult=result)
                ab.write_new(folder / ('failed-' + row['id'].replace('/', '-') + '.json'), observation)
                ab.append_event(journal, dict(kind='stopped_unknown', sample=row['id']))
                raise ab.Denied('draw_failed_whole_batch_stopped_no_retry') from None
        states = _states(folder, plan, rows, grant, policies)
        ab.require(all(len(v) == 4 for v in states.values()), 'completed_counts_invalid')
        ab.write_new(folder / 'review/actual-review.json', _review(folder, rows))
        ab.write_new(folder / 'completed.json', dict(binding=binding, attempts=8, completed=8))
        return dict(attempts=8, completed=8, coldRead=False)
