"""DSH current-disk-v1 offline request audits; no credential loader or sender."""
import copy
import re

import companion_ab_experiment as ab

MODEL = 'deepseek-flash'
ENDPOINT = 'https://api.deepseek.com/chat/completions'
ARMS = ('O', 'VA', 'VB')
MAX_REQUESTS, MAX_OUTPUT = 18, 1200
MAX_INPUT = 1048576


def audit_pair(left, right, original, replacement):
    ab.require(left['messages'][0]['role'] == right['messages'][0]['role'] == 'system', 'system_role_changed')
    a, b = left['messages'][0]['content'], right['messages'][0]['content']
    ab.require(a.count(original) == 1 and b.count(replacement) == 1, 'persona_slot_count')
    expected = copy.deepcopy(left)
    expected['messages'][0]['content'] = a.replace(original, replacement, 1)
    ab.require(expected == right, 'outside_persona_fragment_changed')
    normalized = copy.deepcopy(left)
    normalized['messages'][0]['content'] = a.replace(original, '<fixed-persona-fragment-slot>', 1)
    return dict(onlyPersonaFragmentChanges=True, nonexperimentalSHA256=ab.digest(normalized),
                fields=['messages[0].content'], oldOffset=a.index(original), newOffset=b.index(replacement))


def response_audit(raw, *, expected_model=MODEL, max_output=MAX_OUTPUT, input_bound=MAX_INPUT):
    """Keep independent anomaly codes and partial visible output, never reasoning text.

    reportedModel is the service's declaration, not proof of physical routing.
    This does not call the legacy post_once that discards model metadata.
    """
    record = dict(accepted=False, errors=[], requestedModel=expected_model, reportedModel=None,
                  content=None, finishReason=None, usage=None, reasoningContentPresent=False)
    def error(code):
        if code not in record['errors']: record['errors'].append(code)
    try:
        data = ab.decode(raw)
    except ab.Denied:
        error('response_json_invalid'); return record
    if not isinstance(data, dict):
        error('response_shape_invalid'); return record
    model = data.get('model')
    if model is None: error('model_missing')
    elif not isinstance(model, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}', model):
        error('model_invalid')
    else:
        record['reportedModel'] = model
        if model != expected_model: error('model_mismatch')
    choices = data.get('choices')
    if not isinstance(choices, list) or len(choices) != 1 or not isinstance(choices[0], dict):
        error('choices_invalid')
    else:
        choice = choices[0]; message = choice.get('message')
        if not isinstance(message, dict):
            error('message_invalid')
        else:
            content = message.get('content')
            if isinstance(content, str): record['content'] = content
            if not isinstance(content, str) or not content.strip(): error('visible_content_empty_or_invalid')
            elif len(content.encode('utf-8')) > 128000: error('visible_content_oversize')
            if message.get('tool_calls') or message.get('function_call'): error('unexpected_tool_call')
            record['reasoningContentPresent'] = bool(message.get('reasoning_content'))
        finish = choice.get('finish_reason'); record['finishReason'] = finish
        if finish == 'length': error('output_truncated')
        elif finish != 'stop': error('finish_reason_invalid')
    usage = data.get('usage')
    if not isinstance(usage, dict): error('usage_missing')
    else:
        record['usage'] = {key: usage.get(key) for key in ('prompt_tokens', 'completion_tokens', 'total_tokens')}
        if any(type(record['usage'][key]) is not int or record['usage'][key] < 0 for key in record['usage']):
            error('usage_fields_missing_or_invalid')
        else:
            p, c, t = (record['usage'][k] for k in ('prompt_tokens', 'completion_tokens', 'total_tokens'))
            if p + c != t: error('usage_total_inconsistent')
            if p > input_bound: error('input_bound_exceeded')
            if c > max_output: error('output_bound_exceeded')
    record['accepted'] = not record['errors']
    return record


def approval_policy(plan, approval, review, now):
    """Reuse common budget/expiry guards. This function never reads a credential."""
    ab.require(plan.get('limits') == dict(maxRequests=MAX_REQUESTS, maxOutputTokens=MAX_OUTPUT,
        maxTotalOutputTokens=MAX_REQUESTS * MAX_OUTPUT, retries=0), 'dsh_limits_changed')
    ab.require(len(plan.get('jobIds', [])) == MAX_REQUESTS and len(set(plan['jobIds'])) == MAX_REQUESTS,
               'dsh_job_count_changed')
    ab.require(approval.get('model') == MODEL and approval.get('endpoint') == ENDPOINT, 'dsh_route_changed')
    return ab.validate_approval(plan, approval, review, now,
                               max_requests=MAX_REQUESTS, max_output=MAX_OUTPUT)


def transport_audit(error):
    """Use existing redacted transport diagnostics; never export raw exceptions."""
    if isinstance(error, ab.HttpStatusDenied):
        return dict(accepted=False, errors=['http_status_failed'], diagnostic=copy.deepcopy(error.diagnostic))
    if isinstance(error, ab.TransportDenied):
        return dict(accepted=False, errors=['transport_failed'], diagnostic=copy.deepcopy(error.diagnostic))
    return dict(accepted=False, errors=['transport_unknown'], diagnostic=ab.exception_diagnostic(error,'transport'))


def audit_fixture_stream(stream):
    """Offline stop/count proof only; not a live sending or credential entry."""
    records=[]; iterator=iter(stream)
    while len(records)<MAX_REQUESTS:
        try: raw=next(iterator)
        except StopIteration:
            return dict(stopped=False,records=records,attempts=len(records))
        result=response_audit(raw); records.append(result)
        if not result['accepted']:
            return dict(stopped=True,records=records,attempts=len(records))
    return dict(stopped=True,reason='quota_exhausted',records=records,attempts=len(records))
