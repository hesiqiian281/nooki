"""Explicit remaining-only authorization; the original failed ledger stays immutable."""
import copy
import hashlib
import os
import re
import time
from pathlib import Path

import companion_ab_experiment as ab

CHILD = 'remaining-v1'
FINAL_CHILD = 'remaining-v2'
PARENT_FILES = ('plan.json', 'approval.json', 'cost-review.json', 'started.json',
                'journal.jsonl', 'execution-receipt.json', 'live-attempt.json', 'authorization-record.json')


def parent_context(root, folder, now):
    root = Path(root)
    folder = ab.contained(root, folder)
    raw = {name: ab.contained(folder, folder / name).read_bytes() for name in PARENT_FILES}
    ab.require(all(len(value) <= 4_000_000 for value in raw.values()), 'parent_file_too_large')
    plan = ab.decode(raw['plan.json'])
    ab.validate_plan(plan, now)
    ab.require(folder.name == plan['id'] and plan['directory'] == folder.relative_to(root).as_posix()
               and plan['channel'] == 'desktop', 'remaining_parent_identity_invalid')
    approval, review = ab.decode(raw['approval.json']), ab.decode(raw['cost-review.json'])
    # Historical validation is not permission to resume the old execution.
    historical = ab.decode(raw['authorization-record.json'])['authorizedAt']
    old_policy = ab.validate_approval(plan, approval, review, historical)
    rows = ab.load_materials(root)
    events_raw = raw['journal.jsonl']
    ab.require(events_raw.endswith(b'\n'), 'parent_partial_journal')
    events = [ab.decode(line) for line in events_raw.splitlines()]
    first = plan['jobIds'][0]
    expected = dict(kind='reserved', sample=first, costMicrounits=old_policy['ticket'],
                    outputTokens=1536, payloadSHA256=ab.digest(ab.payload_for(rows[first], approval['model'])))
    ab.require(events == [dict(kind='binding', binding=old_policy['binding']), expected,
                          dict(kind='stopped_unknown', sample=first)], 'parent_not_single_failed_attempt')
    ab.require(ab.decode(raw['started.json']) == dict(binding=old_policy['binding']), 'parent_start_binding_invalid')
    receipt = ab.decode(raw['execution-receipt.json'])
    ab.require(receipt.get('plan') == plan['id'] and receipt.get('transportEntries') == 1
               and receipt.get('transportDenial') == 'endpoint_dns_not_public'
               and receipt.get('state') == 'stopped' and receipt.get('retries') == 0,
               'parent_failure_not_reviewed_dns_stop')
    return dict(plan=plan, approval=approval, review=review, oldPolicy=old_policy, rows=rows,
                hashes={name: hashlib.sha256(value).hexdigest() for name, value in raw.items()})


def prepare(root, folder, approval, review, authorization, *, now=None):
    now = int(time.time() if now is None else now)
    context = parent_context(root, folder, now)
    folder = Path(folder)
    child = ab.contained(folder, folder / CHILD)
    ab.require(not child.exists(), 'remaining_already_prepared_no_reset')
    value = dict(schema='companion-ab-remaining-v1', parentPlanSHA256=context['plan']['planSHA256'],
        directory=child.relative_to(root).as_posix(), parentFilesSHA256=context['hashes'],
        created_at=now, authorization=authorization, jobIds=context['plan']['jobIds'][1:],
        inheritedAttempts=1, inheritedReservedCostMicrounits=context['oldPolicy']['ticket'],
        approval=copy.deepcopy(approval), costReview=copy.deepcopy(review))
    value['continuationSHA256'] = ab.digest(value)
    validate(root, folder, value, now)
    child.mkdir(exist_ok=False)
    ab.write_new(child / 'continuation.json', value)
    return child, value


def validate(root, folder, value, now):
    context = parent_context(root, folder, now)
    plan = context['plan']
    child = ab.contained(folder, Path(folder) / CHILD)
    ab.require(value.get('schema') == 'companion-ab-remaining-v1'
               and value.get('directory') == child.relative_to(root).as_posix()
               and value.get('parentPlanSHA256') == plan['planSHA256']
               and value.get('parentFilesSHA256') == context['hashes'], 'remaining_parent_binding_changed')
    ab.require(value.get('continuationSHA256') == ab.digest({k: v for k, v in value.items()
                                                           if k != 'continuationSHA256'}), 'remaining_hash_invalid')
    ab.require(value.get('jobIds') == plan['jobIds'][1:] and len(value['jobIds']) == 23
               and value.get('inheritedAttempts') == 1
               and value.get('inheritedReservedCostMicrounits') == context['oldPolicy']['ticket'],
               'remaining_scope_invalid')
    ab.require(isinstance(value.get('authorization'), str) and 1 <= len(value['authorization']) <= 2000
               and type(value.get('created_at')) is int and plan['created_at'] <= value['created_at'] <= now,
               'remaining_explicit_authorization_required')
    approval, review = value['approval'], value['costReview']
    for name in ('model', 'endpoint', 'channel', 'currency', 'maxCostMicrounits'):
        ab.require(approval.get(name) == context['approval'].get(name), 'remaining_original_scope_changed')
    ab.require(approval.get('credential') == context['approval'].get('credential'), 'remaining_credential_scope_changed')
    for name in ('maxInputTokens', 'inputRateMicrounitsPerMillion', 'outputRateMicrounitsPerMillion',
                 'fixedFeeMicrounitsPerRequest'):
        ab.require(review.get(name) == context['review'].get(name), 'remaining_cost_assumptions_changed')
    policy = ab.validate_approval(plan, approval, review, now)
    ab.require(policy['ticket'] == context['oldPolicy']['ticket']
               and value['inheritedReservedCostMicrounits'] + 23 * policy['ticket'] <= policy['ceiling'],
               'remaining_total_budget_exceeded')
    context.update(policy=policy, child=child)
    return context


def reservation(context, value, index):
    job = value['jobIds'][index]
    return dict(kind='reserved', sample=job, batchAttempt=index + value['inheritedAttempts'] + 1,
        payloadSHA256=ab.digest(ab.payload_for(context['rows'][job], value['approval']['model'])),
        costMicrounits=context['policy']['ticket'], outputTokens=1536)


def ledger(context, value):
    child = context['child']
    marker, journal = (ab.contained(child, child / name) for name in ('started.json', 'journal.jsonl'))
    binding = value['continuationSHA256']
    if not marker.exists() and not journal.exists():
        ab.write_new(marker, dict(binding=binding))
        ab.append_event(journal, dict(kind='binding', binding=binding))
    ab.require(marker.exists() and journal.exists(), 'remaining_state_missing_no_resume')
    ab.require(ab.read_json(marker) == dict(binding=binding), 'remaining_start_binding_changed')
    raw = journal.read_bytes()
    ab.require(len(raw) <= 4_000_000 and raw.endswith(b'\n'), 'remaining_partial_journal')
    events = [ab.decode(line) for line in raw.splitlines()]
    ab.require(events and events[0] == dict(kind='binding', binding=binding), 'remaining_journal_binding_invalid')
    done, pending = [], None
    for event in events[1:]:
        if event.get('kind') == 'reserved':
            ab.require(pending is None and len(done) < len(value['jobIds']) and event == reservation(context, value, len(done)),
                       'remaining_journal_reservation_invalid')
            pending = event['sample']
        elif event.get('kind') == 'completed':
            ab.require(pending is not None and event.get('sample') == pending, 'remaining_journal_order_invalid')
            ab.validate_result(event.get('result'), context['policy']['inputBound'])
            done.append(pending)
            pending = None
        elif event.get('kind') == 'sample_failed_length':
            ab.require(context.get('acceptBoundedLengthFailures') is True and pending is not None
                       and event.get('sample') == pending
                       and bounded_length_failure(event.get('result'), context['policy']['inputBound']),
                       'remaining_failed_sample_invalid')
            done.append(pending)
            pending = None
        elif event.get('kind') == 'stopped_unknown':
            raise ab.Denied('remaining_previous_unknown_no_resume')
        else:
            raise ab.Denied('remaining_journal_invalid')
    ab.require(pending is None, 'remaining_previous_pending_no_resume')
    return done


def observation(result, key):
    """Retain bounded empty/truncated response evidence without persisting a reflected key."""
    value = {}
    if isinstance(result, dict):
        for name in ('prompt_tokens', 'completion_tokens'):
            token_count = result.get(name)
            if type(token_count) is int and 0 <= token_count <= 2_000_000:
                value[name] = token_count
        finish = result.get('finish_reason')
        if finish in ('stop', 'length', 'content_filter', 'tool_calls', 'aborted', 'insufficient_system_resource'):
            value['finish_reason'] = finish
        content = result.get('content')
        if content is None:
            value['content'] = None
        elif isinstance(content, str) and len(content) <= 32000 and key not in content:
            value['content'] = content
        else:
            value['contentWithheld'] = True
    return value


def bounded_length_failure(result, input_bound):
    return (isinstance(result, dict)
        and set(result) == {'content', 'prompt_tokens', 'completion_tokens', 'finish_reason'}
        and result['content'] in ('', None) and result['finish_reason'] == 'length'
        and type(result['prompt_tokens']) is int and 0 <= result['prompt_tokens'] <= input_bound
        and type(result['completion_tokens']) is int and result['completion_tokens'] == 1536)


def reviewed_prior(root, folder, now):
    """Only the saved, known empty-length stop may be reviewed; never edit its ledger."""
    current = parent_context(root, folder, now)
    prior = ab.contained(folder, Path(folder) / CHILD)
    names = ('continuation.json', 'live-attempt.json', 'started.json', 'journal.jsonl',
             'transport-observations.jsonl', 'execution-receipt.json')
    raw = {name: ab.contained(prior, prior / name).read_bytes() for name in names}
    value = ab.decode(raw['continuation.json'])
    historical = validate(root, folder, value, value['created_at'])
    ab.require(ab.decode(raw['started.json']) == dict(binding=value['continuationSHA256']), 'reviewed_prior_binding_invalid')
    ab.require(raw['journal.jsonl'].endswith(b'\n') and raw['transport-observations.jsonl'].endswith(b'\n'),
               'reviewed_prior_partial_file')
    events = [ab.decode(line) for line in raw['journal.jsonl'].splitlines()]
    observations = [ab.decode(line) for line in raw['transport-observations.jsonl'].splitlines()]
    ab.require(len(events) == 13 and len(observations) == 6
               and events[0] == dict(kind='binding', binding=value['continuationSHA256']), 'reviewed_prior_scope_invalid')
    for index in range(6):
        job = value['jobIds'][index]
        ab.require(events[1 + index * 2] == reservation(historical, value, index)
                   and observations[index].get('sample') == job, 'reviewed_prior_reservation_invalid')
        if index < 5:
            ab.validate_result(observations[index]['result'], historical['policy']['inputBound'])
            ab.require(events[2 + index * 2] == dict(kind='completed', sample=job, result=observations[index]['result']),
                       'reviewed_prior_result_invalid')
        else:
            ab.require(events[-1] == dict(kind='stopped_unknown', reason='response_content_invalid', sample=job)
                       and bounded_length_failure(observations[index]['result'], historical['policy']['inputBound']),
                       'reviewed_prior_not_known_length_failure')
    receipt = ab.decode(raw['execution-receipt.json'])
    ab.require(receipt.get('transportEntries') == 6 and receipt.get('state') == 'stopped_no_retry'
               and receipt.get('retries') == 0, 'reviewed_prior_receipt_invalid')
    current['priorHashes'] = {name: hashlib.sha256(value).hexdigest() for name, value in raw.items()}
    return current


def prepare_final(root, folder, approval, review, authorization, *, now=None):
    now = int(time.time() if now is None else now)
    context = reviewed_prior(root, folder, now)
    child = ab.contained(folder, Path(folder) / FINAL_CHILD)
    ab.require(not child.exists(), 'final_remaining_already_prepared_no_reset')
    value = dict(schema='companion-ab-remaining-v2', parentPlanSHA256=context['plan']['planSHA256'],
        directory=child.relative_to(root).as_posix(), parentFilesSHA256=context['hashes'],
        reviewedPriorFilesSHA256=context['priorHashes'], created_at=now, authorization=authorization,
        jobIds=context['plan']['jobIds'][7:], inheritedAttempts=7,
        inheritedReservedCostMicrounits=7 * context['oldPolicy']['ticket'],
        knownLengthFailureHandling='failed_sample_no_retry_continue',
        approval=copy.deepcopy(approval), costReview=copy.deepcopy(review))
    value['continuationSHA256'] = ab.digest(value)
    validate_final(root, folder, value, now)
    child.mkdir(exist_ok=False)
    ab.write_new(child / 'continuation.json', value)
    return child, value


def validate_final(root, folder, value, now):
    context = reviewed_prior(root, folder, now)
    plan = context['plan']
    child = ab.contained(folder, Path(folder) / FINAL_CHILD)
    ab.require(value.get('schema') == 'companion-ab-remaining-v2'
               and value.get('directory') == child.relative_to(root).as_posix()
               and value.get('parentPlanSHA256') == plan['planSHA256']
               and value.get('parentFilesSHA256') == context['hashes']
               and value.get('reviewedPriorFilesSHA256') == context['priorHashes'], 'final_remaining_prior_binding_changed')
    ab.require(value.get('continuationSHA256') == ab.digest({k: v for k, v in value.items() if k != 'continuationSHA256'}),
               'final_remaining_hash_invalid')
    ab.require(value.get('jobIds') == plan['jobIds'][7:] and len(value['jobIds']) == 17
               and value.get('inheritedAttempts') == 7
               and value.get('inheritedReservedCostMicrounits') == 7 * context['oldPolicy']['ticket']
               and value.get('knownLengthFailureHandling') == 'failed_sample_no_retry_continue', 'final_remaining_scope_invalid')
    ab.require(isinstance(value.get('authorization'), str) and 1 <= len(value['authorization']) <= 2000
               and type(value.get('created_at')) is int and plan['created_at'] <= value['created_at'] <= now,
               'final_remaining_authorization_required')
    approval, review = value['approval'], value['costReview']
    for name in ('model', 'endpoint', 'channel', 'currency', 'maxCostMicrounits', 'credential'):
        ab.require(approval.get(name) == context['approval'].get(name), 'final_remaining_original_scope_changed')
    for name in ('maxInputTokens', 'inputRateMicrounitsPerMillion', 'outputRateMicrounitsPerMillion', 'fixedFeeMicrounitsPerRequest'):
        ab.require(review.get(name) == context['review'].get(name), 'final_remaining_cost_assumptions_changed')
    policy = ab.validate_approval(plan, approval, review, now)
    ab.require(policy['ticket'] == context['oldPolicy']['ticket'] and 24 * policy['ticket'] <= policy['ceiling'],
               'final_remaining_total_budget_exceeded')
    context.update(policy=policy, child=child, acceptBoundedLengthFailures=True)
    return context


def run(root, folder, *, transport=None, credential_reader=None, clock=None):
    return _run(root, folder, CHILD, validate, transport, credential_reader, clock)


def run_final(root, folder, *, transport=None, credential_reader=None, clock=None):
    return _run(root, folder, FINAL_CHILD, validate_final, transport, credential_reader, clock)


def _run(root, folder, child_name, validator, transport, credential_reader, clock):
    clock = time.time if clock is None else clock
    folder = ab.contained(root, folder)
    child = ab.contained(folder, folder / child_name)
    spec_path = ab.contained(child, child / 'continuation.json')
    value = ab.read_json(spec_path)
    context = validator(root, folder, value, clock())
    # Same parent lock as the original entry: no parallel old/new execution.
    with ab.exclusive(folder):
        done = ledger(context, value)
        if len(done) == len(value['jobIds']):
            return dict(state='remaining_scope_exhausted', callsThisRun=0, totalAttempts=24)
        reader = os.environ.get if credential_reader is None else credential_reader
        key = reader(context['policy']['environmentVariable'])
        ab.require(isinstance(key, str) and 8 <= len(key) <= 4096 and not re.search(r'[\r\n\x00]', key),
                   'credential_unavailable')
        sender = ab.post_once if transport is None else transport
        calls = 0
        for job in value['jobIds'][len(done):]:
            ab.require(ab.read_json(spec_path) == value, 'remaining_authorization_changed')
            context = validator(root, folder, value, clock())
            count = value['inheritedAttempts'] + len(done)
            ab.require(count < 24 and (count + 1) * context['policy']['ticket'] <= context['policy']['ceiling'],
                       'remaining_total_budget_exceeded')
            ab.append_event(child / 'journal.jsonl', reservation(context, value, len(done)))
            try:
                calls += 1
                payload = ab.payload_for(context['rows'][job], value['approval']['model'])
                result = sender(value['approval']['endpoint'], payload, key)
                ab.append_event(child / 'transport-observations.jsonl', dict(sample=job, result=observation(result, key)))
                if context.get('acceptBoundedLengthFailures') and bounded_length_failure(result, context['policy']['inputBound']):
                    ab.append_event(child / 'journal.jsonl', dict(kind='sample_failed_length', sample=job, result=result))
                else:
                    ab.validate_result(result, context['policy']['inputBound'])
                    ab.require(key not in result['content'], 'response_contains_credential')
                    ab.append_event(child / 'journal.jsonl', dict(kind='completed', sample=job, result=result))
                done.append(job)
            except BaseException as error:
                public_codes = {'endpoint_dns_not_public', 'http_status_failed_no_retry', 'response_shape_invalid',
                                'response_content_invalid', 'response_output_cap_exceeded', 'response_usage_missing',
                                'response_finish_reason_invalid', 'response_contains_credential', 'response_tools_denied'}
                reason = str(error) if isinstance(error, ab.Denied) and str(error) in public_codes else 'transport_or_response_failure'
                ab.append_event(child / 'journal.jsonl', dict(kind='stopped_unknown', sample=job, reason=reason))
                raise ab.Denied('remaining_request_stopped_no_retry') from None
        del key
        return dict(state='remaining_scope_exhausted', callsThisRun=calls, terminalNew=len(done),
                    totalAttempts=value['inheritedAttempts'] + len(done),
                    reservedCostMicrounits=(value['inheritedAttempts'] + len(done)) * context['policy']['ticket'],
                    currency=value['approval']['currency'])
