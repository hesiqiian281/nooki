"""Default-off V4.1 text-subset diagnostic, not a production request meter.

Data only: no file/config reader, tokenizer import, network, sender, permit or
budget. The optional batch encoder is supplied by an offline test caller and
is always UNVERIFIED. Pinned recipe 0.2.0 rules are restricted as documented;
this is not an implementation of the complete recipe conversion protocol.
"""
from dataclasses import dataclass
import hashlib

from . import llm_deepseek_text as codec

RULE_REVISION = 'ds-v41-text-subset-v1'
TOKENIZER_SHA256 = '81f64d1248a68ce3663e07ab3ee48b851e5df0e32d27cb98e4c9a268151e8d99'
MAX_PROMPT_BYTES = 32768
MAX_SPECIAL_RANGES = 128
MAX_DIAGNOSTIC_IDS = 32768
_BOS, _EOS = '<｜begin▁of▁sentence｜>', '<｜end▁of▁sentence｜>'
_SYSTEM, _USER, _ASSISTANT, _END = '<｜System｜>', '<｜User｜>', '<｜Assistant｜>', '</think>'
# Membership in the added vocabulary, not its `special` boolean, defines IDs.
_CONTROL_ROWS = ((_BOS, 0), (_EOS, 1), (_SYSTEM, 128799),
                 (_USER, 128803), (_ASSISTANT, 128804), (_END, 128822))
_GROUNDING = ('<｜ref｜>', '<｜/ref｜>', '<｜box｜>', '<｜/box｜>',
              '<｜point｜>', '<｜/point｜>', '<｜polygon｜>', '<｜/polygon｜>')
_IMAGES = ('<｜deepseek_image｜>', '<｜image｜>')


class DeepSeekPromptError(ValueError):
    pass


def _enabled(value):
    if type(value) is not bool:
        raise DeepSeekPromptError('enablement_invalid')
    return value


@dataclass(frozen=True, slots=True, repr=False)
class _Rendered:
    request: bytes
    prompt: bytes
    special_ranges: tuple

    def __repr__(self):
        return '<offline text prompt data; no runtime authority>'


def _request(raw):
    try:
        body = codec._json(raw, 16384)
        if codec.encode_text_request(enabled=True, body=body) != raw:
            raise ValueError()
    except (ValueError, TypeError, KeyError, UnicodeError, RecursionError, OverflowError):
        raise DeepSeekPromptError('prompt_request_denied') from None
    messages = body['messages']
    offset = 0
    if messages[0]['role'] == 'system':
        content = messages[0]['content']
        if not content or content.startswith('x-anthropic-billing-header'):
            raise DeepSeekPromptError('prompt_system_unsupported')
        offset = 1
    if offset == len(messages):
        raise DeepSeekPromptError('prompt_sequence_unsupported')
    for index, message in enumerate(messages):
        role, content = message['role'], message['content']
        if any(image in content for image in _IMAGES):
            raise DeepSeekPromptError('prompt_image_spelling_unsupported')
        if role == 'assistant' and any(token in content for token in _GROUNDING):
            raise DeepSeekPromptError('prompt_assistant_grounding_unsupported')
        if index < offset:
            continue
        expected = 'user' if (index-offset) % 2 == 0 else 'assistant'
        if role != expected:
            raise DeepSeekPromptError('prompt_sequence_unsupported')
    if messages[-1]['role'] != 'user':
        raise DeepSeekPromptError('prompt_sequence_unsupported')
    return messages


def _render(raw):
    messages = _request(raw)
    prompt = bytearray()
    ranges = []

    def append(text, special=False):
        encoded = text.encode('utf-8')
        start = len(prompt)
        if start + len(encoded) > MAX_PROMPT_BYTES:
            raise DeepSeekPromptError('prompt_render_limit')
        prompt.extend(encoded)
        if special:
            ranges.append((start, len(prompt)))

    append(_BOS, True)
    for message in messages:
        role = message['role']
        append({'system': _SYSTEM, 'user': _USER, 'assistant': _ASSISTANT}[role], True)
        if role == 'assistant':
            append(_END, True)
        append(message['content'])
        if role == 'assistant':
            append(_EOS, True)
    append(_ASSISTANT, True)
    append(_END, True)
    result = _Rendered(raw, bytes(prompt), tuple(ranges))
    _regions(result.prompt, result.special_ranges)
    return result


def render_text_request(*, enabled=False, request=None):
    """Return immutable diagnostic prompt data for the strict supported subset."""
    if not _enabled(enabled):
        return None
    return _render(request)


def _regions(prompt, ranges):
    """Validate before slicing; preserve adjacent specials and empty gaps."""
    try:
        if (type(prompt) is not bytes or len(prompt) > MAX_PROMPT_BYTES
                or type(ranges) is not tuple or len(ranges) > MAX_SPECIAL_RANGES):
            raise ValueError()
        prompt.decode('utf-8', errors='strict')
        control = {text.encode('utf-8'): token for text, token in _CONTROL_ROWS}
        plain, ids, previous = [], [], 0
        for pair in ranges:
            if (type(pair) is not tuple or len(pair) != 2
                    or any(type(x) is not int for x in pair)):
                raise ValueError()
            start, end = pair
            if not previous <= start < end <= len(prompt):
                raise ValueError()
            plain.append(prompt[previous:start].decode('utf-8', errors='strict'))
            spelling = prompt[start:end].decode('utf-8', errors='strict').encode('utf-8')
            ids.append(control[spelling])
            previous = end
        plain.append(prompt[previous:].decode('utf-8', errors='strict'))
        return tuple(plain), tuple(ids)
    except (ValueError, TypeError, KeyError, UnicodeError):
        raise DeepSeekPromptError('prompt_ranges_denied') from None


def _verified(rendered):
    if (type(rendered) is not _Rendered or type(rendered.request) is not bytes
            or type(rendered.prompt) is not bytes or type(rendered.special_ranges) is not tuple):
        raise DeepSeekPromptError('prompt_data_denied')
    # A data object, copied hash or well-formed injected range is not provenance.
    if _render(rendered.request) != rendered:
        raise DeepSeekPromptError('prompt_data_changed')
    return _regions(rendered.prompt, rendered.special_ranges)


def encode_diagnostic_prompt(*, enabled=False, rendered=None, plain_encoder=None):
    """One unverified batch callback, no native loading or production bound.

    plain_encoder(tuple[str, ...]) must return list[list[int]] using base-vocab
    IDs 0..127999. Tests use fake encoders. Re-rendering binds ranges to the exact
    original request; this creates no authorization or trusted usage evidence.
    """
    if not _enabled(enabled):
        return None
    regions, special_ids = _verified(rendered)
    if not callable(plain_encoder):
        raise DeepSeekPromptError('prompt_plain_encoder_unavailable')
    try:
        rows = plain_encoder(regions)
        if type(rows) is not list or len(rows) != len(regions):
            raise ValueError()
        total = len(special_ids)
        for index, row in enumerate(rows):
            if type(row) is not list or len(row) > MAX_DIAGNOSTIC_IDS:
                raise ValueError()
            if not regions[index] and row:
                raise ValueError()
            total += len(row)
            if total > MAX_DIAGNOSTIC_IDS or any(type(i) is not int or not 0 <= i < 128000 for i in row):
                raise ValueError()
        ids = []
        for index, row in enumerate(rows):
            ids.extend(row)
            if index < len(special_ids):
                ids.append(special_ids[index])
    except Exception:
        raise DeepSeekPromptError('prompt_plain_encoding_failed') from None
    return dict(scope='offline_text_subset_diagnostic', ruleRevision=RULE_REVISION,
                serializer=codec.SERIALIZER, requestHash=hashlib.sha256(rendered.request).hexdigest(),
                tokenizerSourceSha256=TOKENIZER_SHA256, promptSha256=hashlib.sha256(rendered.prompt).hexdigest(),
                specialRanges=[list(pair) for pair in rendered.special_ranges],
                localPromptTokenCount=len(ids), tokenIds=ids, encoderEvidence='caller_supplied_unverified',
                outputCap=codec._json(rendered.request,16384)['max_tokens'],
                productionReady=False, trustedInputBoundAvailable=False, runtimeAuthorizationIssued=False,
                billingReceiptIssued=False, formalAgentConnected=False, nativeTokenizerVerified=False)


def contract_status():
    return dict(scope='offline_text_subset_diagnostic', ruleRevision=RULE_REVISION,
                renderingImplemented=True, diagnosticAssemblyImplemented=True,
                nativeTokenizerVerified=False, completeRecipeEquivalent=False,
                trustedInputBoundAvailable=False, productionProfileSupported=False,
                productionReady=False, formalAgentConnected=False,
                runtimeAuthorizationIssued=False, billingReceiptIssued=False,
                parentBudgetBound=False, httpDispatchImplemented=False)
