"""Five-call fixed-A scope: owned synthetic approvals, fake keys and fake transports."""
import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

import companion_ab_experiment as ab
import companion_continuous_experiment as continuous
import companion_social_experiment as social
from test_companion_continuous_entry import reply

ROOT = Path(__file__).resolve().parents[1]
KEY = 'social-synthetic-key-only'


def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')


def authorize(folder, plan):
    expires = min(plan['expires_at'], int(time.time()) + 3600)
    review = dict(reviewed=True, planSHA256=plan['planSHA256'], model=social.MODEL, endpoint=social.ENDPOINT,
        currency='CNY', expires_at=expires, maxInputTokens=1048576,
        inputRateMicrounitsPerMillion=2000000, outputRateMicrounitsPerMillion=8000000,
        fixedFeeMicrounitsPerRequest=0, inputBoundVerified=True, outputCapCoversAllBillableOutput=True,
        evidence='OFFLINE SYNTHETIC ONLY; not user permission.')
    approval = dict(approved=True, planSHA256=plan['planSHA256'], channel='desktop', model=social.MODEL,
        endpoint=social.ENDPOINT, currency='CNY', expires_at=expires, maxCostMicrounits=11000000,
        credential=dict(environmentVariable=social.ENV_NAME, label='fake key only', scope='this_plan_only'),
        costReviewSHA256=ab.digest(review))
    save(folder / 'cost-review.json', review)
    save(folder / 'approval.json', approval)
    return approval, review


class SocialEntryTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='social-entry-owned-', dir=ROOT / '.runtime-cache/companion-ab-experiment')
        self.addCleanup(self.temp.cleanup)
        self.calls, self.reads = [], []
        self.make_plan()

    def make_plan(self):
        self.folder, self.plan = social.prepare(ROOT, storage=Path(self.temp.name))

    def reader(self, name):
        self.reads.append(name)
        return KEY

    def sender(self, endpoint, payload, key):
        self.assertEqual((endpoint, key), (social.ENDPOINT, KEY))
        self.calls.append(payload)
        return reply('EXTERNAL_SOCIAL_FAKE_' + str(len(self.calls)) + '\n\n  literal line\n\tlast line.')

    async def execute(self, sender=None):
        return await social.execute(ROOT, self.folder, transport=sender or self.sender, credential_reader=self.reader)

    def test_unapproved_and_direct_runtime_do_not_read_key_or_start(self):
        with patch.object(continuous, 'read_approved_credential', side_effect=AssertionError('no key')) as key:
            with self.assertRaisesRegex(ab.Denied, 'approval_required'):
                social.live(ROOT, self.folder)
        key.assert_not_called()
        self.assertFalse((self.folder / 'live-attempt.json').exists())
        self.assertFalse((self.folder / 'journal.jsonl').exists())
        spec = importlib.util.spec_from_file_location('social_direct_probe', ROOT / 'scripts/companion-controlled-review.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        with self.assertRaises(SystemExit) as caught:
            module.main(argv=['--scope', 'social-chain-runtime'])
        self.assertEqual(caught.exception.code, 2)

    def test_default_budget_proposal_is_not_approval(self):
        cost = ab.read_json(self.folder / 'cost-proposal.json')
        self.assertEqual(cost['reservationTotalMicrounits'], 10533760)
        self.assertEqual(cost['reservationMicrounitsPerRequest'], 2106752)
        self.assertEqual(self.plan['limits'], social.LIMITS)
        self.assertFalse(ab.read_json(self.folder / 'approval.json')['approved'])
        self.assertFalse(ab.read_json(self.folder / 'cost-review.json')['reviewed'])
        self.assertFalse((self.folder / 'request-S2.json').exists())

    def test_rehashed_scope_cannot_add_sixth_turn_change_rules_or_history(self):
        for name, value in [('jobIds', list(social.TURNS) + ['S6']), ('thinking', {'type': 'enabled'}),
                            ('temperature', .7), ('policy', 'B'), ('sourceSHA256', {}),
                            ('initialHistory', [{'role': 'assistant', 'content': 'old W chain'}]),
                            ('limits', dict(social.LIMITS, maxOutputTokens=1536)), ('dynamicHistory', False)]:
            with self.subTest(name=name):
                changed = copy.deepcopy(self.plan)
                changed[name] = value
                changed['planSHA256'] = ab.digest({k: v for k, v in changed.items() if k != 'planSHA256'})
                save(self.folder / 'plan.json', changed)
                authorize(self.folder, changed)
                with self.assertRaises(ab.Denied):
                    social.context(ROOT, self.folder)

    def test_budget_recipient_expiry_and_cost_assumptions_fail_closed(self):
        approval, review = authorize(self.folder, self.plan)
        for edit in [lambda a: a.update(maxCostMicrounits=10533759), lambda a: a.update(maxCostMicrounits=11000001),
                     lambda a: a.update(model='other'), lambda a: a.update(endpoint='https://other.invalid/chat/completions'),
                     lambda a: a['credential'].update(scope='old_batch'),
                     lambda a: a['credential'].update(environmentVariable='OTHER_KEY')]:
            changed = copy.deepcopy(approval)
            edit(changed)
            save(self.folder / 'approval.json', changed)
            with self.assertRaises(ab.Denied):
                social.context(ROOT, self.folder)
        save(self.folder / 'approval.json', approval)
        with self.assertRaises(ab.Denied):
            social.context(ROOT, self.folder, self.plan['expires_at'])
        review['maxInputTokens'] = 10000
        approval['costReviewSHA256'] = ab.digest(review)
        save(self.folder / 'cost-review.json', review)
        save(self.folder / 'approval.json', approval)
        with self.assertRaisesRegex(ab.Denied, 'cost_assumptions'):
            social.context(ROOT, self.folder)
        for field, value in [('prompt_tokens', 1048577), ('completion_tokens', 1201)]:
            result = reply()
            result[field] = value
            with self.assertRaises(ab.Denied):
                ab.validate_result(result, 1048576, max_output=1200)

    def test_user_material_cannot_add_no_advice_hint(self):
        authorize(self.folder, self.plan)
        turns = ab.read_json(self.folder / 'user-turns.synthetic.json')
        turns[0]['userText'] += '不用建议。'
        save(self.folder / 'user-turns.synthetic.json', turns)
        with self.assertRaisesRegex(ab.Denied, 'material_changed'):
            social.context(ROOT, self.folder)

    def payload(self, gateway):
        value = copy.deepcopy(gateway.frozen_values['S1.request.synthetic.json'])
        current = ab.decode(value['messages'][-1]['content'])
        sid = hashlib.sha256(('desktop:local-user:persona:p_12345678\0' + self.plan['id'] + '-S1').encode()).hexdigest()[:32]
        current['current_source_id'] = current['sources'][0]['id'] = sid
        value['messages'][-1]['content'] = json.dumps(current, ensure_ascii=False)
        gateway.current_clock_text = gateway.frozen_values['preparation-context.json']['frozenClockText']
        return value

    def test_wire_drift_and_duplicate_call_are_denied_before_extra_budget(self):
        authorize(self.folder, self.plan)
        g = social.Gateway(ROOT, self.folder, transport=self.sender, credential_reader=self.reader)
        g.begin_turn(0, [])
        original = self.payload(g)
        for edit in [lambda p: p.update(max_tokens=1536), lambda p: p.update(tools=[]), lambda p: p.update(top_p=.92),
                     lambda p: p['messages'][0].update(content=p['messages'][0]['content']+'extra'),
                     lambda p: p['messages'][0].update(content='x'*131073),
                     lambda p: p['messages'][-1].update(content='ALTERED')]:
            value = copy.deepcopy(original)
            edit(value)
            with self.assertRaises((ab.Denied, ValueError, KeyError)):
                g.send('https://fixture.invalid/chat/completions', value, dict(retry_limit=0, naturalMemoryPolicyPresent=True))
        self.assertFalse(self.reads)
        self.assertFalse(self.calls)
        self.assertFalse((self.folder / 'journal.jsonl').exists())
        g.send('https://fixture.invalid/chat/completions', original, dict(retry_limit=0, naturalMemoryPolicyPresent=True))
        with self.assertRaises(ab.Denied):
            g.send('https://fixture.invalid/chat/completions', original, dict(retry_limit=0, naturalMemoryPolicyPresent=True))
        self.assertEqual(len(self.calls), 1)
        events = [json.loads(l) for l in (self.folder / 'journal.jsonl').read_text().splitlines()]
        self.assertEqual(sum(v.get('costMicrounits', 0) for v in events), 2106752)

    async def test_actual_five_turns_commit_reload_history_and_integer_cold_counts(self):
        authorize(self.folder, self.plan)
        result = await self.execute()
        self.assertEqual((result['state'], result['attempts'], result['completed']), ('completed', 5, 5))
        self.assertEqual(len(self.calls), 5)
        records = ab.read_json(self.folder / 'outputs.synthetic.json')
        self.assertEqual([r['turnId'] for r in records], list(social.TURNS))
        self.assertEqual([len(r['historyBefore']) for r in records], [0,2,4,6,8])
        self.assertEqual(len(records[-1]['historyAfter']), 10)
        for previous, current, request in zip(records, records[1:], self.calls[1:]):
            self.assertEqual(previous['historyAfter'], current['historyBefore'])
            self.assertEqual(ab.decode(request['messages'][-2]['content'])['reply'], previous['hostResult']['text'])
        events = [json.loads(l) for l in (self.folder / 'journal.jsonl').read_text().splitlines()]
        self.assertEqual(sum(v.get('costMicrounits', 0) for v in events), 10533760)
        cold = await social.execute(ROOT, self.folder, transport=lambda *_: self.fail('cold send'),
            credential_reader=lambda *_: self.fail('cold key'))
        self.assertEqual(cold, dict(state='completed', attempts=5, completed=5, callsThisRun=0))
        self.demo = dict(kind='offline_five_turn_transport_only', approved=False, neverExecutablePlan=True,
            realModelOutputs=0, requests=self.calls, turns=records, journal=events, coldRead=cold)

    async def test_changed_transport_content_is_actual_next_history(self):
        authorize(self.folder, self.plan)
        calls = []
        def sender(endpoint, payload, key):
            calls.append(payload)
            return reply('COUNTERFACTUAL_SOCIAL_RETURN\n  literal line')
        result = await self.execute(sender)
        self.assertEqual(result['state'], 'completed')
        for q in calls[1:]:
            self.assertEqual(ab.decode(q['messages'][-2]['content'])['reply'], 'COUNTERFACTUAL_SOCIAL_RETURN\n  literal line')

    async def test_second_turn_failures_stop_without_later_turn_or_resume(self):
        for failure in ('timeout','length','invalid-json','memory'):
            with self.subTest(failure=failure):
                self.make_plan()
                authorize(self.folder, self.plan)
                calls = []
                def sender(endpoint, payload, key):
                    calls.append(payload)
                    result = reply('OFFLINE_FAILURE_SCOPE_ONLY')
                    if len(calls) == 2:
                        if failure == 'timeout': raise TimeoutError('fake timeout')
                        if failure == 'length': result['finish_reason'] = 'length'
                        if failure == 'invalid-json': result['content'] = 'INVALID_JSON'
                        if failure == 'memory':
                            outer = ab.decode(result['content']); outer['memory']['intent'] = 'remember'
                            result['content'] = json.dumps(outer)
                    return result
                result = await self.execute(sender)
                self.assertEqual((result['state'],result['attempts'],result['completed']), ('stopped_no_retry',2,1))
                self.assertEqual(len(calls), 2)
                self.assertFalse((self.folder / 'request-S3.json').exists())
                events = [json.loads(l) for l in (self.folder / 'journal.jsonl').read_text().splitlines()]
                self.assertEqual(sum(v.get('costMicrounits',0) for v in events), 4213504)
                with self.assertRaises(ab.Denied): await self.execute(sender)
                self.assertEqual(len(calls),2)

    async def test_fifth_turn_unknown_keeps_five_reservations_no_sixth_call(self):
        authorize(self.folder, self.plan)
        calls = []
        def sender(endpoint, payload, key):
            calls.append(payload)
            if len(calls) == 5: raise TimeoutError('fake S5 only')
            return reply('OFFLINE_PREVIOUS_TURN')
        result = await self.execute(sender)
        self.assertEqual((result['state'],result['attempts'],result['completed']), ('stopped_no_retry',5,4))
        events = [json.loads(l) for l in (self.folder / 'journal.jsonl').read_text().splitlines()]
        self.assertEqual(sum(v.get('costMicrounits',0) for v in events),10533760)
        with self.assertRaises(ab.Denied): await self.execute(sender)
        self.assertEqual(len(calls),5)

    async def test_revocation_blocks_next_turn(self):
        approval, _review = authorize(self.folder, self.plan)
        calls = []
        def sender(*args):
            calls.append(args[1]); approval['approved'] = False; save(self.folder/'approval.json',approval)
            return reply('OFFLINE_BEFORE_REVOCATION_CHECK')
        result = await self.execute(sender)
        self.assertEqual(result['state'],'stopped_no_retry')
        self.assertEqual(len(calls),1)
        self.assertFalse((self.folder/'request-S2.json').exists())

    def test_old_records_and_review_material_cannot_be_loaded(self):
        for path in [ROOT / social.MATERIAL / 'review-only/RUBRIC.md',
                     ROOT / '.runtime-cache/companion-ab-experiment/followup-ed07b3ba7b7b4e0e955b65066cef88f2/approval.json',
                     ROOT / '.runtime-cache/companion-ab-experiment/followup-ed07b3ba7b7b4e0e955b65066cef88f2/turn-W4.json']:
            with self.assertRaises(RuntimeError): sys.audit('open',str(path),'r',0)

    def test_reviewed_parser_exception_is_only_pinned_readonly_code(self):
        path=ROOT/continuous.shared.LOADER
        self.assertEqual(continuous.sha(path),social.PARSER_SHA)
        with self.assertRaises(RuntimeError): sys.audit('open',str(path),'w',0)
        with self.assertRaises(RuntimeError): sys.audit('open',str(path.parent/'approval.json'),'r',0)
        with self.assertRaises(RuntimeError): sys.audit('open',str(path.parent/'journal.jsonl'),'r',0)

    def test_fake_approved_bootstrap_five_calls_then_zero_call_cold_read(self):
        authorize(self.folder,self.plan)
        with patch.object(continuous,'read_approved_credential',return_value=KEY) as reader, \
                patch.object(ab,'post_once',side_effect=self.sender):
            result=social.live(ROOT,self.folder)
        self.assertEqual(result['state'],'completed',result)
        self.assertEqual(len(self.calls),5)
        reader.assert_called_once()
        with patch.object(continuous,'read_approved_credential',side_effect=AssertionError('no cold key')):
            cold=social.live(ROOT,self.folder)
        self.assertEqual(cold,dict(state='completed',attempts=5,completed=5,callsThisRun=0))
        # The nested audit hook remains restricted after completion; no sibling plan is opened.
        with self.assertRaises(RuntimeError):
            sys.audit('open',str(Path(self.temp.name)/'sibling-plan/plan.json'),'x',0)
