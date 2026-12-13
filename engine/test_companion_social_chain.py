"""Fixed-A social S1-S5: actual desktop lifecycle with fake HTTP only."""
import copy
import hashlib
import json
from pathlib import Path
import sys

from core import chatlog, desktop_relation, memory, prompt
from test_companion_continuous import ContinuousDesktopTests, INPUT_HASHES
from test_desktop_relation import A, SCOPE, Request

ROOT = Path(__file__).resolve().parents[1]
ORIGINAL = ROOT / '.runtime-cache/companion-continuous-review/r18-new-topics-20261108'
MATERIAL = ROOT / '.runtime-cache/companion-continuous-review/s-chain-fixed-a-20261108'


class SocialChainPreparationTests(ContinuousDesktopTests):
    def setUp(self):
        super().setUp()
        original = json.loads((ORIGINAL / 'runtime-inputs/chains.json').read_text(encoding='utf-8'))
        expected = next(c for c in original['chains'] if c['id'] == 'share-sun')
        actual = json.loads((MATERIAL / 'runtime-inputs/user-chain.pending.json').read_text(encoding='utf-8'))
        self.assertEqual(actual, expected)
        self.assertEqual(hashlib.sha256((MATERIAL / 'runtime-inputs/initial-state.json').read_bytes()).hexdigest(),
                         INPUT_HASHES['runtime-inputs/initial-state.json'])
        self.assertEqual(actual['initialHistory'], [])
        self.turns = copy.deepcopy(actual['userTurns'])
        self.assertEqual([t['id'] for t in self.turns], ['S1', 'S2', 'S3', 'S4', 'S5'])
        self.assertTrue(all(t['assistantReply'] is None and not t['dependsOnSpecificAssistantClaim'] for t in self.turns))
        context = json.loads((MATERIAL / 'runtime-inputs/preparation-context.json').read_text(encoding='utf-8'))
        self.assertFalse(context['approved'])
        self.assertFalse(context['sendable'])
        self.app.clock.context.return_value = context['frozenClockText']
        self.chain_id = 'offline-social-prep'
        self.assertEqual(self.history(), [])
        self.assertEqual(memory.facts(SCOPE, A), [])

    def make_raw(self, turn_id):
        # Protocol markers only. Never a natural/reference answer to the user's scene.
        text = f'OFFLINE_TRANSPORT_ONLY {self.variant} {turn_id}\n\n  literal line\n\tlast literal line.'
        return json.dumps(dict(version=1, reply=text, memory=dict(intent='none', source_id='',
            quote='', text='', target_id='', question='')), ensure_ascii=False)

    async def fake_post(self, url, **kwargs):
        try:
            return await super().fake_post(url, **kwargs)
        finally:
            if self.wires:
                self.wires[-1]['turnId'] = self.turns[len(self.wires) - 1]['id']

    def assert_request(self, wire, turn, before):
        q = wire['request']
        self.assertEqual(wire['endpoint'], 'https://fixture.invalid/chat/completions')
        self.assertEqual(wire['transport'], dict(retry_limit=0, naturalMemoryPolicyPresent=True))
        self.assertEqual(wire['taskBoundaryEntry'], dict(handler='_send_chat', generation='_generate_watching_client', scope=SCOPE))
        self.assertTrue({'generate', 'chat_with_history', '_post'} <= {f['function'] for f in wire['frames']})
        self.assertEqual({k: v for k, v in q.items() if k != 'messages'}, dict(model='deepseek-flash',
            temperature=1.05, max_tokens=1200, stream=False, thinking={'type': 'disabled'},
            response_format={'type': 'json_object'}))
        for block in (*self.original_rules.values(), self.original_examples):
            self.assertEqual(q['messages'][0]['content'].count(block), 1)
        self.assertIn(self.state['persona']['text'], q['messages'][0]['content'])
        self.assertEqual([m['role'] for m in q['messages']], ['system'] + [r['role'] for r in before] + ['user'])
        self.assertEqual(len(q['messages'][1:-1]), len(before))
        for incoming, stored in zip(q['messages'][1:-1], before):
            value = json.loads(incoming['content'])['reply'] if incoming['role'] == 'assistant' else incoming['content']
            self.assertEqual(value, stored['content'])
        current = json.loads(q['messages'][-1]['content'])
        self.assertEqual(current['current_request'], turn['userText'])
        self.assertEqual(current['targets'], [])
        # All S inputs are direct material; only the most recent two completed user turns are sources.
        expected = [dict(id=r['meta']['desktop_message_id'], text=r['content'], origin='history')
                    for r in before[::2][-2:]]
        expected.append(dict(id=current['current_source_id'], text=turn['userText'], origin='current'))
        self.assertEqual(current['sources'], expected)

    def assert_success(self, record, turn, index):
        before, after, host = record['historyBefore'], record['historyAfter'], record['hostResult']
        self.assert_request(record['wire'], turn, before)
        self.assertEqual(len(before), index * 2)
        self.assertEqual(len(after), (index + 1) * 2)
        self.assertEqual(after[:-2], before)
        self.assertEqual(after[-2]['content'], turn['userText'])
        self.assertEqual(after[-1]['content'], host['text'])
        self.assertEqual(host['text'], json.loads(record['wire']['rawFakeContent'])['reply'])
        self.assertIn(f'OFFLINE_TRANSPORT_ONLY {self.variant} {turn["id"]}', host['text'])
        self.assertIn('\n\n  literal line\n\tlast literal line.', host['text'])
        self.assertEqual(chatlog.turn_count(SCOPE), index + 1)
        request_id = record['body']['request_id']
        self.assertEqual(after[-2]['meta']['desktop_message_id'], host['user_message_id'])
        self.assertEqual(after[-1]['meta']['desktop_message_id'], host['message_id'])
        self.assertNotIn('desktop_input_pending', after[-2]['meta'])
        for row in after[-2:]:
            self.assertEqual(row['meta']['desktop_memory_source'], 'eligible:' + request_id)

    async def test_capture_S1_complete_request_without_reply(self):
        original = self.fake_post
        async def capture_only(url, **kwargs):
            await original(url, **kwargs)
            raise self.Captured()
        self.http.post.side_effect = capture_only
        before = self.history()
        with self.assertRaises(self.Captured):
            await self.app._send_chat(Request(dict(persona_id=A, mode='hybrid', text=self.turns[0]['userText'],
                request_id=self.chain_id + '-S1')))
        self.assertEqual(len(self.wires), 1)
        self.assert_request(self.wires[0], self.turns[0], before)
        self.first_capture = dict(kind='offline_request_only', actualAssistantReply=None, realApiCalls=0,
            historyBefore=before, wire=copy.deepcopy(self.wires[0]),
            preparation=copy.deepcopy(self.preparations[-1]),
            initialRelationship=desktop_relation.snapshot(desktop_relation.capture(SCOPE), 'hybrid'))

    async def test_five_fake_replies_commit_reload_and_feed_next_request(self):
        await self.run_prefix()
        self.assertEqual(self.completed, 5)
        self.assertEqual([len(r['historyBefore']) for r in self.records], [0, 2, 4, 6, 8])
        for previous, current in zip(self.records, self.records[1:]):
            self.assertEqual(previous['historyAfter'], current['historyBefore'])
        self.assertEqual(len(self.history()), 10)
        self.assertEqual({n: getattr(prompt, n) for n in self.original_rules}, self.original_rules)

    async def test_changed_fake_transport_content_is_carried_not_ideal_text(self):
        self.variant = 'COUNTERFACTUAL'
        await self.run_prefix()
        for record in self.records[1:]:
            value = json.loads(record['wire']['request']['messages'][-2]['content'])['reply']
            self.assertIn('OFFLINE_TRANSPORT_ONLY COUNTERFACTUAL', value)
        self.assertEqual(self.completed, 5)

    async def test_failures_stop_without_retry_or_later_turn(self):
        self.failure = 'timeout'
        await self.run_prefix()
        self.assertEqual(self.completed, 1)
        self.assertEqual(len(self.wires), 2)
        self.assertEqual(self.stop['unattempted'], ['S3', 'S4', 'S5'])

    async def test_memory_proposal_is_not_written_and_stops(self):
        self.failure = 'memory-proposal'
        await self.run_prefix()
        self.assertEqual(self.completed, 1)
        self.assertEqual(len(self.wires), 2)
        self.assertEqual(self.stop['unattempted'], ['S3', 'S4', 'S5'])
        self.mutate.assert_not_called()

    async def test_review_and_old_experiment_inputs_are_denied(self):
        for path in [MATERIAL / 'review-only/RUBRIC.md',
                     ROOT / '.runtime-cache/companion-ab-experiment/followup-ed07b3ba7b7b4e0e955b65066cef88f2/approval.json',
                     ROOT / '.runtime-cache/companion-ab-experiment/followup-ed07b3ba7b7b4e0e955b65066cef88f2/turn-W4.json']:
            with self.subTest(path=path.name), self.assertRaises(RuntimeError):
                sys.audit('open', str(path), 'r', 0)
