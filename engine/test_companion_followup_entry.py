"""New two-call scope only: fake credentials/transports in owned temporary stores."""
import asyncio
import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

import companion_ab_experiment as ab
import companion_continuous_experiment as continuous
import companion_followup_experiment as followup
from test_companion_continuous_entry import reply

ROOT = Path(__file__).resolve().parents[1]
KEY = 'followup-synthetic-key-only'


def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')


def authorize(folder, plan):
    expires = min(plan['expires_at'], int(time.time()) + 3600)
    review = dict(reviewed=True, planSHA256=plan['planSHA256'], model=followup.MODEL, endpoint=followup.ENDPOINT,
        currency='CNY', expires_at=expires, maxInputTokens=1048576,
        inputRateMicrounitsPerMillion=2000000, outputRateMicrounitsPerMillion=8000000,
        fixedFeeMicrounitsPerRequest=0, inputBoundVerified=True, outputCapCoversAllBillableOutput=True,
        evidence='OFFLINE SYNTHETIC authorization, not user approval.')
    approval = dict(approved=True, planSHA256=plan['planSHA256'], channel='desktop', model=followup.MODEL,
        endpoint=followup.ENDPOINT, currency='CNY', expires_at=expires, maxCostMicrounits=5000000,
        credential=dict(environmentVariable=followup.ENV_NAME, label='fake key only', scope='this_plan_only'),
        costReviewSHA256=ab.digest(review))
    save(folder / 'cost-review.json', review)
    save(folder / 'approval.json', approval)
    return approval, review


class FollowupEntryTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='followup-owned-', dir=ROOT / '.runtime-cache/companion-ab-experiment')
        self.addCleanup(self.temp.cleanup)
        self.calls, self.reads = [], []
        self.make_plan()

    def make_plan(self):
        self.folder, self.plan = followup.prepare(ROOT, storage=Path(self.temp.name))

    def reader(self, name):
        self.reads.append(name)
        return KEY

    def sender(self, endpoint, payload, key):
        self.assertEqual((endpoint, key), (followup.ENDPOINT, KEY))
        self.calls.append(payload)
        return reply('EXTERNAL_FAKE_' + str(len(self.calls)) + '\n\n  preserve indentation')

    async def execute(self, sender=None):
        return await followup.execute(ROOT, self.folder, transport=sender or self.sender, credential_reader=self.reader)

    def test_unapproved_live_and_direct_runtime_read_nothing(self):
        with patch.object(continuous, 'read_approved_credential', side_effect=AssertionError('no key')) as reader:
            with self.assertRaisesRegex(ab.Denied, 'approval_required'):
                followup.live(ROOT, self.folder)
        reader.assert_not_called()
        self.assertFalse((self.folder / 'live-attempt.json').exists())
        self.assertFalse((self.folder / 'journal.jsonl').exists())
        spec = importlib.util.spec_from_file_location('followup_bypass_probe', ROOT / 'scripts/companion-controlled-review.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        with self.assertRaises(SystemExit) as caught:
            module.main(argv=['--scope', 'continuous-w4-w5-runtime'])
        self.assertEqual(caught.exception.code, 2)

    def test_budget_proposal_and_no_approved_default(self):
        cost = ab.read_json(self.folder / 'cost-proposal.json')
        self.assertEqual(cost['reservationTotalMicrounits'], 4213504)
        self.assertEqual(cost['reservationMicrounitsPerRequest'], 2106752)
        self.assertEqual(self.plan['limits'], followup.LIMITS)
        self.assertFalse(ab.read_json(self.folder / 'approval.json')['approved'])
        self.assertFalse(ab.read_json(self.folder / 'cost-review.json')['reviewed'])

    def test_rehashed_plan_cannot_add_turn_change_policy_or_source(self):
        for key, value in [('jobIds', ['W4', 'W5', 'W6']), ('thinking', {'type': 'enabled'}),
                           ('temperature', .7), ('limits', dict(followup.LIMITS, maxOutputTokens=1536)),
                           ('policy', 'B'), ('sourceSHA256', {}), ('origin', 'other'), ('dynamicHistory', False)]:
            with self.subTest(key=key):
                changed = copy.deepcopy(self.plan)
                changed[key] = value
                changed['planSHA256'] = ab.digest({k: v for k, v in changed.items() if k != 'planSHA256'})
                save(self.folder / 'plan.json', changed)
                authorize(self.folder, changed)
                with self.assertRaises(ab.Denied):
                    followup.context(ROOT, self.folder)

    def test_budget_credentials_endpoint_expiry_and_cost_rates_fail_closed(self):
        approval, review = authorize(self.folder, self.plan)
        edits = [lambda a: a.update(maxCostMicrounits=4213503), lambda a: a.update(maxCostMicrounits=5000001),
                 lambda a: a.update(endpoint='https://other.invalid/chat/completions'),
                 lambda a: a.update(model='other'), lambda a: a['credential'].update(scope='old_batch'),
                 lambda a: a['credential'].update(environmentVariable='OTHER_KEY')]
        for edit in edits:
            changed = copy.deepcopy(approval)
            edit(changed)
            save(self.folder / 'approval.json', changed)
            with self.assertRaises(ab.Denied):
                followup.context(ROOT, self.folder)
        save(self.folder / 'approval.json', approval)
        with self.assertRaises(ab.Denied):
            followup.context(ROOT, self.folder, self.plan['expires_at'])
        review['maxInputTokens'] = 10000
        approval['costReviewSHA256'] = ab.digest(review)
        save(self.folder / 'cost-review.json', review)
        save(self.folder / 'approval.json', approval)
        with self.assertRaisesRegex(ab.Denied, 'cost_assumptions'):
            followup.context(ROOT, self.folder)

    def test_current_user_material_and_origin_binding_cannot_drift(self):
        authorize(self.folder, self.plan)
        turns = ab.read_json(self.folder / 'user-turns.synthetic.json')
        turns[0]['userText'] += 'ALTERED'
        save(self.folder / 'user-turns.synthetic.json', turns)
        with self.assertRaisesRegex(ab.Denied, 'material_changed'):
            followup.context(ROOT, self.folder)

    def test_extra_W4_variables_denied_before_key_or_reservation(self):
        authorize(self.folder, self.plan)
        gateway = followup.Gateway(ROOT, self.folder, transport=self.sender, credential_reader=self.reader)
        gateway.begin_turn(0, gateway.state['followupStartRows'])
        gateway.current_clock_text = gateway.frozen_values['preparation-context.json']['frozenClockText']
        original = copy.deepcopy(gateway.frozen_values['W4.request.synthetic.json'])
        current = ab.decode(original['messages'][-1]['content'])
        sid = hashlib.sha256(('desktop:local-user:persona:p_12345678\0' + self.plan['id'] + '-W4').encode()).hexdigest()[:32]
        current['current_source_id'] = current['sources'][0]['id'] = sid
        original['messages'][-1]['content'] = json.dumps(current, ensure_ascii=False)
        edits = [lambda p: p.update(max_tokens=1536), lambda p: p.update(top_p=.92),
                 lambda p: p.update(tools=[]), lambda p: p['messages'][0].update(content=p['messages'][0]['content'] + 'extra'),
                 lambda p: p['messages'][2].update(content=p['messages'][2]['content'].replace('\\n', ' ')),
                 lambda p: p['messages'][-1].update(content='ALTERED'),
                 lambda p: p['messages'][0].update(content='x' * 131073)]
        for edit in edits:
            changed = copy.deepcopy(original)
            edit(changed)
            with self.assertRaises((ab.Denied, ValueError, KeyError)):
                gateway.send('https://fixture.invalid/chat/completions', changed,
                    dict(retry_limit=0, naturalMemoryPolicyPresent=True))
        with self.assertRaises(ab.Denied):
            gateway.send('https://fixture.invalid/chat/completions', original,
                dict(retry_limit=2, naturalMemoryPolicyPresent=True))
        self.assertFalse(self.reads)
        self.assertFalse(self.calls)
        self.assertFalse((self.folder / 'journal.jsonl').exists())

    async def test_actual_host_two_turns_preserve_six_rows_and_reload_W4(self):
        authorize(self.folder, self.plan)
        result = await self.execute()
        self.assertEqual((result['state'], result['attempts'], result['completed']), ('completed', 2, 2))
        self.assertEqual(len(self.calls), 2)
        records = ab.read_json(self.folder / 'outputs.synthetic.json')
        self.assertEqual([r['turnId'] for r in records], ['W4', 'W5'])
        self.assertEqual([len(r['historyBefore']) for r in records], [6, 8])
        self.assertEqual(records[0]['historyAfter'], records[1]['historyBefore'])
        self.assertEqual(ab.decode(self.calls[1]['messages'][-2]['content'])['reply'], records[0]['hostResult']['text'])
        self.assertIn('EXTERNAL_FAKE_1', records[0]['hostResult']['text'])
        journal = [json.loads(l) for l in (self.folder / 'journal.jsonl').read_text().splitlines()]
        self.assertEqual(sum(r.get('costMicrounits', 0) for r in journal), 4213504)
        cold = await followup.execute(ROOT, self.folder, transport=lambda *_: self.fail('extra call'),
                                      credential_reader=lambda *_: self.fail('extra key read'))
        self.assertEqual(cold['callsThisRun'], 0)
        self.demo = dict(kind='offline_two_turn_transport_only', approved=False, neverExecutablePlan=True,
                         realModelOutputs=0, requests=self.calls, turns=records, journal=journal, coldRead=cold)

    async def test_counterfactual_transport_reply_is_actual_W5_history(self):
        for marker in ('COUNTERFACTUAL_ALPHA', 'COUNTERFACTUAL_BETA'):
            self.make_plan()
            authorize(self.folder, self.plan)
            calls = []
            def sender(endpoint, payload, key):
                calls.append(payload)
                return reply(marker + '\n  literal second line')
            result = await self.execute(sender)
            self.assertEqual(result['state'], 'completed')
            self.assertEqual(ab.decode(calls[1]['messages'][-2]['content'])['reply'], marker + '\n  literal second line')

    async def test_all_W4_failures_retain_reservation_without_W5_or_resume(self):
        for failure in ('timeout', 'length', 'invalid-json', 'memory', 'empty', 'usage', 'over-cap', 'cancel', 'key-echo'):
            with self.subTest(failure=failure):
                self.make_plan()
                authorize(self.folder, self.plan)
                calls = []
                def sender(*args):
                    calls.append(args[1])
                    if failure == 'timeout':
                        raise TimeoutError('fake only')
                    if failure == 'cancel':
                        raise asyncio.CancelledError()
                    result = reply(KEY if failure == 'key-echo' else 'FAILURE_MARKER')
                    if failure == 'length': result['finish_reason'] = 'length'
                    if failure == 'invalid-json': result['content'] = 'INVALID_JSON'
                    if failure == 'empty': result['content'] = ''
                    if failure == 'usage': result['prompt_tokens'] = 1048577
                    if failure == 'over-cap': result['completion_tokens'] = 1201
                    if failure == 'memory':
                        body = ab.decode(result['content'])
                        body['memory']['intent'] = 'remember'
                        result['content'] = json.dumps(body)
                    return result
                result = await self.execute(sender)
                self.assertEqual((result['state'], result['attempts'], result['completed']), ('stopped_no_retry', 1, 0))
                self.assertEqual(len(calls), 1)
                events = [json.loads(l) for l in (self.folder / 'journal.jsonl').read_text().splitlines()]
                self.assertEqual(sum(v.get('costMicrounits', 0) for v in events), 2106752)
                self.assertFalse((self.folder / 'request-W5.json').exists())
                with self.assertRaises(ab.Denied):
                    await self.execute(sender)
                self.assertEqual(len(calls), 1)

    def test_expired_W4_write_source_does_not_remove_ordinary_history(self):
        authorize(self.folder, self.plan)
        g = followup.Gateway(ROOT, self.folder, transport=self.sender, credential_reader=self.reader)
        initial = copy.deepcopy(g.state['followupStartRows'])
        g.before = initial + [dict(role='user', content=g.turns[0]['userText'], ts=time.time() - 121,
            meta={'desktop_message_id': 'a' * 32}), dict(role='assistant', content='OFFLINE_ONLY')]
        self.assertEqual(g.expected_sources(1, 'b' * 32), [dict(id='b' * 32, text=g.turns[1]['userText'], origin='current')])
        self.assertEqual(len(g.before), 8)
        self.assertEqual(g.before[:6], initial)

    async def test_W5_failure_keeps_two_reservations_and_one_commit(self):
        for failure in ('timeout', 'length'):
            with self.subTest(failure=failure):
                self.make_plan()
                authorize(self.folder, self.plan)
                calls = []
                def sender(endpoint, payload, key):
                    calls.append(payload)
                    if len(calls) == 2 and failure == 'timeout':
                        raise TimeoutError('fake W5 only')
                    result = reply('FAKE_W4_COMMITTED')
                    if len(calls) == 2:
                        result['finish_reason'] = 'length'
                    return result
                result = await self.execute(sender)
                self.assertEqual((result['state'], result['attempts'], result['completed']), ('stopped_no_retry', 2, 1))
                self.assertEqual(len(calls), 2)
                events = [json.loads(l) for l in (self.folder / 'journal.jsonl').read_text().splitlines()]
                self.assertEqual(sum(v.get('costMicrounits', 0) for v in events), 4213504)
                self.assertEqual(sum(v['kind'] == 'committed' for v in events), 1)
                with self.assertRaises(ab.Denied):
                    await self.execute(sender)
                self.assertEqual(len(calls), 2)

    async def test_revocation_after_W4_transport_stops_before_W5(self):
        approval, _review = authorize(self.folder, self.plan)
        calls = []
        def sender(*args):
            calls.append(args[1])
            approval['approved'] = False
            save(self.folder / 'approval.json', approval)
            return reply('FAKE_RETURN_BEFORE_REVOCATION_CHECK')
        result = await self.execute(sender)
        self.assertEqual(result['state'], 'stopped_no_retry')
        self.assertEqual(len(calls), 1)
        self.assertFalse((self.folder / 'request-W5.json').exists())

    def test_old_completion_is_not_new_authority(self):
        authorize(self.folder, self.plan)
        policy = followup.context(ROOT, self.folder)[3]
        save(self.folder / 'completed.json', ab.read_json(ROOT / followup.ORIGIN / 'completed.json'))
        with self.assertRaises(ab.Denied):
            continuous.completed_read(self.folder, policy, expected=2)

    def test_approved_bootstrap_uses_fake_key_and_transport_then_zero_call_cold_read(self):
        authorize(self.folder, self.plan)
        with patch.object(continuous, 'read_approved_credential', return_value=KEY) as reader, \
                patch.object(ab, 'post_once', side_effect=self.sender):
            result = followup.live(ROOT, self.folder)
        self.bootstrap_receipt = result
        self.assertEqual(result['state'], 'completed', result)
        self.assertEqual(len(self.calls), 2)
        reader.assert_called_once()
        with patch.object(continuous, 'read_approved_credential', side_effect=AssertionError('no cold key')):
            cold = followup.live(ROOT, self.folder)
        self.assertEqual(cold['callsThisRun'], 0)
