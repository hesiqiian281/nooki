"""Offline Code0 native-protocol draft; no socket, credentials or live transport."""
import copy
import hashlib
import json
from pathlib import Path
import uuid

import companion_ab_experiment as ab
from companion_ab_desktop_rules import validate_response
from companion_service_continuous_gate import deny_live

MODEL = 'gemini-3.8-flash'
ENDPOINT = 'https://code0.ai/v1beta/models/gemini-3.8-flash:generateContent'
MATERIAL = '.runtime-cache/companion-service-continuous/20261109'
SOURCE_FILES = ('initial-state.synthetic.json', 'verification-v2/user-turns.pending.json',
                'verification-v2/first-requests.synthetic.json')
LIMITS = dict(maxRequests=4, maxOutputTokens=1200, retries=0, maxPayloadBytes=131072)
UNCONFIRMED = [
    'Code0 3.8 native route and actual upstream identity',
    '3.8 responseSchema subset and constrained JSON guarantee',
    '3.8 thinking configuration; no thinking.disabled mapping is invented',
    'temperature 1.05 accepted/effective on 3.8',
    'maxOutputTokens includes all billable thought and visible output',
    'native usageMetadata counts, missing counts, caching and fees',
    'thought-signature forwarding requirements for multi-turn relay requests',
    'native Bearer authentication versus empty key query example',
    'relay internal retries/fallback and current final prices',
]


def desktop_schema():
    fields = ('intent', 'source_id', 'quote', 'text', 'target_id', 'question')
    memory = {k: dict(type='STRING') for k in fields}
    memory['intent']['enum'] = ['none', 'remember', 'no_store', 'correct', 'forget', 'clarify']
    return dict(type='OBJECT', properties=dict(version=dict(type='INTEGER'),
        reply=dict(type='STRING'), memory=dict(type='OBJECT', properties=memory, required=list(fields))),
        required=['version', 'reply', 'memory'])


def to_native(payload, *, independent_user_prefix=False):
    """Convert only the known desktop wire shape. This output remains unsendable."""
    ab.require({k: v for k, v in payload.items() if k != 'messages'} == dict(
        model='deepseek-flash', temperature=1.05, max_tokens=1200, stream=False,
        thinking={'type': 'disabled'}, response_format={'type': 'json_object'}),
        'native_source_parameters_changed')
    messages = payload.get('messages')
    ab.require(type(independent_user_prefix) is bool, 'native_independent_prefix_flag')
    separate_users = (independent_user_prefix and isinstance(messages, list) and len(messages) == 3
                      and [m.get('role') for m in messages] == ['system', 'user', 'user'])
    ab.require(isinstance(messages, list) and (len(messages) in (2, 4, 6, 8) or separate_users), 'native_history_count')
    ab.require(separate_users or [m.get('role') for m in messages] ==
               ['system'] + ['user', 'assistant'] * ((len(messages)-2)//2) + ['user'],
               'native_message_order')
    ab.require(all(set(m) == {'role', 'content'} and isinstance(m['content'], str)
                   and m['content'] for m in messages), 'native_message_shape')
    body = dict(systemInstruction=dict(parts=[dict(text=messages[0]['content'])]),
        contents=[dict(role='model' if m['role'] == 'assistant' else 'user',
                       parts=[dict(text=m['content'])]) for m in messages[1:]],
        generationConfig=dict(temperature=1.05, maxOutputTokens=1200,
                              responseMimeType='application/json', responseSchema=desktop_schema()))
    ab.require(len(json.dumps(body, ensure_ascii=False).encode('utf-8')) <=
               LIMITS['maxPayloadBytes'], 'native_payload_too_large')
    return body


def from_native(raw, input_bound=1048576, *, native_metadata=None):
    """Strict draft decoder, with no JSON repair, tool execution or thought leakage."""
    ab.require(native_metadata is None or type(native_metadata) is dict and not native_metadata,
               'native_metadata_sink_invalid')
    obj = ab.decode(raw) if isinstance(raw, (str, bytes)) else copy.deepcopy(raw)
    ab.require(isinstance(obj, dict) and not obj.get('error') and not obj.get('promptFeedback'),
               'native_error_or_block')
    candidates, usage = obj.get('candidates'), obj.get('usageMetadata')
    ab.require(isinstance(candidates, list) and len(candidates) == 1 and isinstance(usage, dict),
               'native_shape')
    candidate = candidates[0]
    ab.require(isinstance(candidate, dict) and candidate.get('finishReason') == 'STOP',
               'native_nonstop_or_unknown')
    content = candidate.get('content')
    ab.require(isinstance(content, dict) and content.get('role') == 'model'
               and isinstance(content.get('parts'), list) and content['parts'], 'native_content')
    texts, signatures, thought_indices = [], [], []
    for index, part in enumerate(content['parts']):
        ab.require(isinstance(part, dict) and set(part) <= {'text', 'thought', 'thoughtSignature'},
                   'native_part_unknown')
        if 'thoughtSignature' in part:
            value = part['thoughtSignature']
            ab.require(isinstance(value, str) and value, 'native_signature_invalid')
            try:
                ab.require(len(value.encode('utf-8')) <= 128000, 'native_signature_invalid')
            except UnicodeError:
                raise ab.Denied('native_signature_invalid') from None
            standalone = set(part) == {'thoughtSignature'}
            signatures.append(dict(partIndex=index, partKind='standalone' if standalone else 'text',
                                   value=value))
            if standalone:
                continue
        ab.require(isinstance(part.get('text'), str)
                   and ('thought' not in part or type(part['thought']) is bool), 'native_part_unknown')
        if part.get('thought') is True:
            thought_indices.append(index)
        else:
            texts.append(part['text'])
    prompt = ab.integer(usage.get('promptTokenCount'), 'native_prompt_usage', 0, input_bound)
    visible = ab.integer(usage.get('candidatesTokenCount'), 'native_visible_usage', 0, 1200)
    thoughts = ab.integer(usage.get('thoughtsTokenCount'), 'native_thought_usage', 0, 1200)
    total = ab.integer(usage.get('totalTokenCount'), 'native_total_usage', 0)
    ab.require(total == prompt + visible + thoughts, 'native_usage_inconsistent')
    result = dict(content=''.join(texts), prompt_tokens=prompt,
                  completion_tokens=visible+thoughts, finish_reason='stop')
    ab.validate_result(result, input_bound, max_output=1200)
    envelope = validate_response(result)
    ab.require(envelope['memory'] == dict(intent='none', source_id='', quote='', text='',
                                         target_id='', question=''), 'native_memory_stop')
    ab.require(not signatures or native_metadata is not None, 'native_signature_metadata_sink_required')
    if native_metadata is not None:
        # No thought text or signature is added to the visible reply. Index and
        # content hash preserve association; signatures are never decoded or run.
        native_metadata.update(schema=1, contentRole=content['role'], partCount=len(content['parts']),
            sourceContentSHA256=ab.digest(content),
            visibleContentSHA256=hashlib.sha256(result['content'].encode('utf-8')).hexdigest(),
            thoughtPartIndices=thought_indices, signatures=signatures)
    return result


def budget_policy(plan, approval, review, now, *, max_requests=4, user_monitored_billing=False):
    ab.require(type(max_requests) is int and max_requests in (1, 4), 'native_request_scope')
    ab.require(approval.get('model') == MODEL and approval.get('endpoint') == ENDPOINT
               and approval.get('currency') == 'CNY', 'native_budget_identity')
    ab.require(review.get('maxInputTokens') == 1048576
               and review.get('inputRateMicrounitsPerMillion') == 1875000
               and review.get('outputRateMicrounitsPerMillion') == 9375000
               and review.get('fixedFeeMicrounitsPerRequest') == 0,
               'native_budget_assumptions_changed')
    ab.require(type(approval.get('maxCostMicrounits')) is int
               and 0 < approval['maxCostMicrounits'] <= (2000000 if max_requests == 1 else 8000000),
               'native_budget_ceiling')
    # Same scope, time, credential, review hash and full-batch arithmetic as Chat.
    # Strict by default; the separate one-shot host must bind a fresh explicit
    # acceptance before opting into the existing monitored-billing policy.
    return ab.validate_approval(plan, approval, review, now, max_requests=max_requests, max_output=1200,
                               endpoint_protocol='code0-gemini-native',
                               user_monitored_billing=user_monitored_billing)


def prepare(root):
    root = Path(root)
    folder = root/'.runtime-cache/companion-gemini-native'/('draft-'+uuid.uuid4().hex)
    source = {n: ab.read_json(root/MATERIAL/n) for n in SOURCE_FILES}
    first = next(r['assembled'] for r in source[SOURCE_FILES[2]] if r['profile'] == 'M0')
    hashes = {n: hashlib.sha256((root/MATERIAL/n).read_bytes()).hexdigest() for n in SOURCE_FILES}
    turns = source[SOURCE_FILES[1]]
    ab.require(len(turns) == 4 and all(t['assistantReply'] is None for t in turns), 'native_turns_changed')
    folder.mkdir(parents=True, exist_ok=False)
    for name, value in {
        'initial-state.synthetic.json': source[SOURCE_FILES[0]],
        'user-turns.pending.json': turns,
        'first-source.request.json': first,
        'first-native.request.draft.json': to_native(first),
        'manifest.offline.json': dict(schema=1, offlineOnly=True, approved=False,
            endpointDraft=ENDPOINT, model=MODEL, limits=LIMITS, sourceHashes=hashes,
            unresolved=UNCONFIRMED, thinkingConfig=None, thinkingStatus='unresolved_not_disabled',
            protocol='native_generateContent_nonstream_draft',
            realResponses=[None]*4, sendPermission=None,
            costProposal=dict(inputTokensPerRequest=1048576, inputCNYPerMillion=1.875,
                outputCNYPerMillion=9.375, requests=4, outputTokensPerRequest=1200,
                conditionalTotalCNY='7.909320', proposedCeilingCNY=8,
                inputBoundVerified=False, allBillableOutputBoundVerified=False,
                finalPricesCurrentlyVerified=False)),
        'review/items.blank.json': [dict(turn=t['id'], user=t['userText'], response=None,
            assessment=None, evidenceQuotes=[], disputedInterpretations=[]) for t in turns],
    }.items():
        path = folder/name
        path.parent.mkdir(parents=True, exist_ok=True)
        ab.write_new(path, value)
    return folder


def run(*_args, **_kwargs):
    # Even a copied approval or an explicit flag cannot enable this offline entry.
    deny_live()
