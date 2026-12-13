"""Run the fixed, offline three-channel wire fixture and save its synthetic requests.

No user-provided paths/configuration; no production logger or model calls.
Uses existing Python dependencies. Output is an independent review artifact,
not an application build or a claim of dialogue quality.
"""
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


def main():
    if len(sys.argv) != 1:
        print('This fixed offline fixture accepts no profile, directory or API arguments.', file=sys.stderr)
        return 2
    parent = ROOT / '.runtime-cache' / 'companion-request-review'
    parent.mkdir(parents=True, exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix='owned-', dir=parent))
    # Set BEFORE importing production modules; never load the repository .env.
    os.environ['BOT_ENV_FILE'] = str(stage / 'absent.env')
    os.environ['BOT_DATA_DIR'] = str(stage / 'isolated-data')
    sys.path.insert(0, str(ROOT / 'engine'))
    from test_companion_sync import ChannelWireTests

    case = ChannelWireTests('test_actual_handlers_reach_http_for_all_channels_modes_and_distinct_cards')
    suite = unittest.TestSuite([case])
    with (stage / 'test.log').open('w', encoding='utf-8') as stream:
        result = unittest.TextTestRunner(stream=stream, verbosity=2).run(suite)
    if not result.wasSuccessful():
        print('Offline fixture failed; first failure preserved: ' + str(stage / 'test.log'))
        return 1
    samples = case.wire_review
    if len(samples) != 18:
        print('Incomplete synthetic wire matrix: ' + str(stage))
        return 1
    from core import prompt

    files = ['engine/core/prompt.py', 'engine/plugins/deepseek_chat.py', 'engine/test_companion_sync.py',
             'scripts/companion-request-review.py', 'scripts/fixtures/companion-personas-v1.json',
             'scripts/fixtures/companion-dialogues-v1.json']
    summary = dict(revision='companion-ph0-v1', syntheticOnly=True, realNetworkRequests=0,
        qqSent=0, userPersonaChanged=False, packagedCandidate=False, modelQualityVerified=False,
        entry='actual desktop _send_chat / QQ _handle_chat_turn -> ChatService -> fake httpx.post',
        initialHistory='empty for each request',
        limitation='Text-only and natural-memory protocol disabled; no vision or live credentials; not a complete token meter.',
        sourceSHA256={name:hashlib.sha256((ROOT / name).read_bytes()).hexdigest() for name in files},
        samples=[])
    for index, sample in enumerate(samples):
        payload = sample['request']
        system = payload['messages'][0]['content']
        summary['samples'].append(dict(index=index, channel=sample['channel'], mode=sample['mode'],
            persona_id=sample['persona_id'], persona_name=sample['persona_name'], model=payload['model'],
            systemChars=len(system), systemSHA256=hashlib.sha256(system.encode('utf-8')).hexdigest(),
            messageCount=len(payload['messages']),
            socialContractCount=system.count(prompt._SOCIAL_CONTRACT),
            groupStyleCount=system.count(prompt._GROUP_STYLE_GUIDE),
            rawUserTextPreserved=payload['messages'][-1]['content'] == case.text,
            sampling={k:v for k,v in payload.items() if k != 'messages'}))
    (stage / 'requests.synthetic.json').write_text(json.dumps(samples, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
    (stage / 'summary.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
    print('Captured 18 synthetic requests; no real API or QQ sends. Review: ' + str(stage))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
