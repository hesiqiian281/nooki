"""Offline W4/W5 preparation from saved synthetic real-model W1-W3, never a sender."""
import copy
import hashlib
import json
from pathlib import Path
import sys
from unittest.mock import patch

from core import chatlog, desktop_relation, memory, relation
from test_companion_continuous import ContinuousDesktopTests, digest
from test_desktop_relation import A, SCOPE, Request

ROOT = Path(__file__).resolve().parents[1]
ORIGIN = ROOT / '.runtime-cache/companion-ab-experiment/continuous-593a7fe98ebf45e7a8dd857950d6e29a'
MATERIAL = ROOT / '.runtime-cache/companion-continuous-review/w4-w5-from-real-prefix-20261108'
COMPLETED_SHA = 'e21e5c1373f7c38e2b8f1c261bb56fbfb7bb0a4b64289e528082720724e43f80'


def require(value, code):
    if not value:
        raise ValueError(code)


def validate_saved(records, responses, requests, journal):
    """Check complete content/provenance against the immutable committed evidence."""
    before = []
    for index, (record, response, request) in enumerate(zip(records, responses, requests)):
        turn = 'W' + str(index + 1)
        commits = [v for v in journal if v.get('kind') == 'committed' and v.get('turn') == turn]
        reservations = [v for v in journal if v.get('kind') == 'reserved' and v.get('turn') == turn]
        require(len(commits) == len(reservations) == 1, 'prefix_journal_shape')
        require(digest(record) == commits[0]['recordSHA256']
                and digest(request) == reservations[0]['payloadSHA256'], 'prefix_evidence_changed')
        after = record['historyAfter']
        require(record['turnId'] == turn and record['historyBefore'] == before
                and after[:-2] == before and len(after) == 2 * (index + 1), 'prefix_order_changed')
        outer = json.loads(response['content'])
        require(response['finish_reason'] == 'stop' and outer['memory']['intent'] == 'none', 'prefix_not_completed')
        require(after[-1]['content'] == record['hostResult']['text'] == outer['reply'], 'prefix_reply_changed')
        require(after[-2]['content'] == record['body']['text']
                == json.loads(request['messages'][-1]['content'])['current_request'], 'prefix_user_changed')
        require(after[-2]['meta']['desktop_message_id'] == record['hostResult']['user_message_id']
                and after[-1]['meta']['desktop_message_id'] == record['hostResult']['message_id'], 'prefix_source_changed')
        expected = 'eligible:' + record['body']['request_id'] if index == 1 else 'ineligible'
        require(after[-2]['meta']['desktop_memory_source'] == after[-1]['meta']['desktop_memory_source'] == expected,
                'prefix_eligibility_changed')
        require(digest(after) == commits[0]['historySHA256'], 'prefix_history_changed')
        before = after
    require(len(records) == len(responses) == len(requests) == 3, 'prefix_count_changed')
    require([r['role'] for r in before] == ['user', 'assistant'] * 3, 'prefix_roles_changed')
    require([r['position'] for r in before] == list(range(6)), 'prefix_positions_changed')
    require(all(a['ts'] <= b['ts'] for a, b in zip(before, before[1:])), 'prefix_times_changed')


def load_saved():
    # Deliberately never read plan approval, credential loader, permit or old deadlines.
    raw = (ORIGIN / 'completed.json').read_bytes()
    require(hashlib.sha256(raw).hexdigest() == COMPLETED_SHA, 'prefix_receipt_changed')
    completed = json.loads(raw)
    require(completed['attempts'] == completed['completed'] == 3, 'prefix_incomplete')
    for name, expected in completed['filesSHA256'].items():
        require(Path(name).name == name, 'prefix_path_changed')
        require(hashlib.sha256((ORIGIN / name).read_bytes()).hexdigest() == expected, 'prefix_file_changed')
    require(hashlib.sha256((ORIGIN / 'journal.jsonl').read_bytes()).hexdigest() == completed['journalSHA256'],
            'prefix_journal_changed')
    records, responses, requests = [], [], []
    for turn in ('W1', 'W2', 'W3'):
        records.append(json.loads((ORIGIN / f'turn-{turn}.json').read_text(encoding='utf-8')))
        responses.append(json.loads((ORIGIN / f'response-{turn}.json').read_text(encoding='utf-8')))
        requests.append(json.loads((ORIGIN / f'request-{turn}.json').read_text(encoding='utf-8')))
    journal = [json.loads(line) for line in (ORIGIN / 'journal.jsonl').read_text(encoding='utf-8').splitlines()]
    validate_saved(records, responses, requests, journal)
    return records, responses, requests, journal


class FollowupPreparationTests(ContinuousDesktopTests):
    def setUp(self):
        super().setUp()
        self.saved = load_saved()
        context = json.loads((MATERIAL / 'runtime-inputs/preparation-context.json').read_text(encoding='utf-8'))
        self.assertFalse(context['approved'])
        self.assertFalse(context['sendable'])
        self.frozen_epoch = context['frozenClockEpoch']
        self.stack.enter_context(patch.object(chatlog.time, 'time', return_value=self.frozen_epoch))
        self.app.clock.context.return_value = context['frozenClockText']
        self.followup_turns = json.loads((ROOT / '.runtime-cache/companion-continuous-review/'
            'r18-new-topics-20261108/runtime-inputs/chains.json').read_text(encoding='utf-8'))['chains']
        self.followup_turns = copy.deepcopy(next(c for c in self.followup_turns if c['id'] == 'work-dedupe')['userTurns'][3:])
        self.assertEqual([t['id'] for t in self.followup_turns], ['W4', 'W5'])
        self.fixture_only = []
        self.restore_prefix()

    def restore_prefix(self):
        """Restore message bytes/times/meta and visible relationship, not old execution authority."""
        saved = self.saved[0][-1]
        rows = [{k: copy.deepcopy(v) for k, v in row.items() if k != 'position' and v is not None}
                for row in saved['historyAfter']]
        chatlog._cache = {SCOPE: dict(messages=rows, summary='', user_turns=3, updated=rows[-1]['ts'])}
        row = dict(conv=SCOPE, persona=A, user='local-user', **copy.deepcopy(self.state['initialRelationship']), history=[])
        row.update({k: saved['stateAfter'][k] for k in ('affection', 'trust', 'mood', 'arousal', 'growth_revision')})
        relation._cache = dict(records=[row], modes={}, group_moods={})
        relation._save()
        relation.reload()
        chatlog._save()
        chatlog.reload()
        self.assertEqual(self.history(), saved['historyAfter'])
        self.assertEqual(chatlog.turn_count(SCOPE), 3)
        self.assertEqual(desktop_relation.snapshot(desktop_relation.capture(SCOPE), 'hybrid'), saved['stateAfter'])
        self.assertEqual(memory.facts(SCOPE, A), [])
        self.preparations.clear()

    def assert_wire(self, wire, turn, before):
        q = wire['request']
        self.assertEqual({k: v for k, v in q.items() if k != 'messages'}, dict(
            model='deepseek-flash', temperature=1.05, max_tokens=1200, stream=False,
            thinking={'type': 'disabled'}, response_format={'type': 'json_object'}))
        self.assertEqual(wire['transport'], dict(retry_limit=0, naturalMemoryPolicyPresent=True))
        self.assertEqual(wire['taskBoundaryEntry'], dict(handler='_send_chat', generation='_generate_watching_client', scope=SCOPE))
        self.assertTrue({'generate', 'chat_with_history', '_post'} <= {x['function'] for x in wire['frames']})
        for value in (*self.original_rules.values(), self.original_examples):
            self.assertEqual(q['messages'][0]['content'].count(value), 1)
        self.assertEqual(len(q['messages'][1:-1]), len(before))
        for incoming, stored in zip(q['messages'][1:-1], before):
            self.assertEqual(incoming['role'], stored['role'])
            text = json.loads(incoming['content'])['reply'] if stored['role'] == 'assistant' else incoming['content']
            self.assertEqual(text, stored['content'])
        current = json.loads(q['messages'][-1]['content'])
        self.assertEqual(current['current_request'], turn['userText'])
        self.assertEqual(current['targets'], [])
        # Old W2 is expired. The newly committed W4 is still an eligible history source at W5.
        expected_sources = [dict(id=current['current_source_id'], text=turn['userText'], origin='current')]
        if turn['id'] == 'W5':
            self.assertEqual(before[-2]['content'], self.followup_turns[0]['userText'])
            self.assertEqual(before[-2]['meta']['desktop_memory_source'], 'eligible:offline-followup-W4')
            expected_sources.insert(0, dict(id=before[-2]['meta']['desktop_message_id'],
                                           text=before[-2]['content'], origin='history'))
        self.assertEqual(current['sources'], expected_sources)

    async def capture(self, turn):
        before = self.history()
        self.wires.clear()
        self.queued_raw = None
        self.http.post.side_effect = self.fake_post
        original = self.fake_post

        async def capture_only(url, **kwargs):
            await original(url, **kwargs)  # Populate the real wire observation; never open a socket.
            raise self.Captured()

        self.http.post.side_effect = capture_only
        with self.assertRaises(self.Captured):
            await self.app._send_chat(Request(dict(persona_id=A, mode='hybrid', text=turn['userText'],
                request_id='offline-followup-' + turn['id'])))
        self.assertEqual(len(self.wires), 1)
        wire = copy.deepcopy(self.wires[0])
        wire['turnId'] = turn['id']
        self.assert_wire(wire, turn, before)
        return dict(turn=turn['id'], before=before, wire=wire, preparation=copy.deepcopy(self.preparations[-1]),
                    realModelResponse=None, actualAssistantReply=None, state='request_captured_no_response')

    async def fake_w4_then_capture_w5(self, marker='ALPHA', failure=None):
        self.restore_prefix()
        w4, w5 = self.followup_turns
        raw = json.dumps(dict(version=1, reply=f'OFFLINE_TRANSPORT_ONLY_{marker}\n\n  second line\n\tthird line',
            memory=dict(intent='none', source_id='', quote='', text='', target_id='', question='')), ensure_ascii=False)
        self.wires.clear()
        self.queued_raw = raw

        async def fixture(url, **kwargs):
            result = await self.fake_post(url, **kwargs)
            if failure == 'invalid-json':
                result._content = json.dumps(dict(choices=[dict(finish_reason='stop',
                    message=dict(role='assistant', content='OFFLINE_NOT_JSON'))],
                    usage=dict(prompt_tokens=30, completion_tokens=20, total_tokens=50))).encode()
            elif failure == 'timeout':
                import httpx
                raise httpx.ReadTimeout('offline no socket')
            elif failure == 'memory-proposal':
                current = kwargs['json']['messages'][-1]['content']
                source = json.loads(current)
                proposed = json.loads(raw)
                proposed['memory'] = dict(intent='remember', source_id=source['current_source_id'],
                    quote=w4['userText'], text=w4['userText'], target_id='', question='')
                result._content = json.dumps(dict(choices=[dict(finish_reason='stop',
                    message=dict(role='assistant', content=json.dumps(proposed, ensure_ascii=False)))],
                    usage=dict(prompt_tokens=30, completion_tokens=20, total_tokens=50)), ensure_ascii=False).encode()
            return result

        self.http.post.side_effect = fixture
        result = await self.app._send_chat(Request(dict(persona_id=A, mode='hybrid', text=w4['userText'],
            request_id='offline-followup-W4')))
        host = result if isinstance(result, dict) else json.loads(result.body)
        w4wire = copy.deepcopy(self.wires[0])
        w4wire['turnId'] = 'W4'
        self.assertEqual(len(self.wires), 1)
        if (host.get('ok') is not True or host.get('memory_notice') == 'chat:failed'
                or host.get('memory_proposal') or host.get('memory_warning')):
            return dict(state='stopped_before_W5', fakeModelOnly=True, failure=failure, wire=w4wire, host=host)
        self.assertEqual(host['text'], json.loads(raw)['reply'])
        after = self.history()
        self.assertEqual(len(after), 8)
        self.assertEqual(after[:6], self.saved[0][-1]['historyAfter'])
        self.assertEqual(after[-1]['content'], host['text'])
        chatlog.flush()
        chatlog.reload()
        self.assertEqual(self.history(), after)
        w5capture = await self.capture(w5)
        self.mutate.assert_not_called()
        self.bot.call_api.assert_not_awaited()
        return dict(state='fake_lifecycle_verified_only', fakeModelOnly=True, actualW4Reply=None,
                    fixtureMarker=marker, w4RawFake=raw, w4Wire=w4wire, w4Host=host,
                    reloadedHistory=after, w5Capture=w5capture, realApiCalls=0)

    async def test_w4_full_request_uses_exact_saved_prefix(self):
        first = await self.capture(self.followup_turns[0])
        self.restore_prefix()
        second = await self.capture(self.followup_turns[0])
        self.assertEqual(first['wire']['request'], second['wire']['request'])
        self.w4_capture = first

    async def test_w5_requires_committed_reloaded_transport_reply(self):
        self.fixture_demo = await self.fake_w4_then_capture_w5()
        self.assertEqual(len(self.fixture_demo['w5Capture']['before']), 8)

    async def test_w5_changes_with_actual_transport_not_ideal_reply(self):
        a = await self.fake_w4_then_capture_w5('ALPHA')
        b = await self.fake_w4_then_capture_w5('BETA')
        qa, qb = a['w5Capture']['wire']['request'], b['w5Capture']['wire']['request']
        self.assertNotEqual(qa['messages'][-2], qb['messages'][-2])
        self.assertEqual(qa['messages'][:-2] + qa['messages'][-1:], qb['messages'][:-2] + qb['messages'][-1:])

    async def test_w4_failure_or_memory_proposal_never_reaches_w5(self):
        self.failure_records = []
        for failure in ('invalid-json', 'timeout', 'memory-proposal'):
            with self.subTest(failure=failure):
                value = await self.fake_w4_then_capture_w5(failure=failure)
                self.assertEqual(value['state'], 'stopped_before_W5')
                self.failure_records.append(value)
                self.assertEqual(len(self.wires), 1)
        self.mutate.assert_not_called()

    async def test_saved_prefix_tampering_is_rejected(self):
        for field in ('content', 'ts', 'meta', 'role', 'position'):
            with self.subTest(field=field):
                altered = copy.deepcopy(self.saved)
                row = altered[0][-1]['historyAfter'][1]
                row[field] = 'ALTERED_PREFIX'
                with self.assertRaises(ValueError):
                    validate_saved(*altered)

    async def test_old_authorization_and_evidence_writes_are_denied(self):
        for name in ('approval.json', 'cost-review.json'):
            with self.subTest(name=name), self.assertRaises(RuntimeError):
                sys.audit('open', str(ORIGIN / name), 'r', 0)
        with self.assertRaises(RuntimeError):
            sys.audit('open', str(ORIGIN / 'journal.jsonl'), 'w', 0)
