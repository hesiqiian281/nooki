"""Plan-bound three-turn entry guards: synthetic keys, fake transports, owned stores."""
import copy
from contextvars import ContextVar
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

import companion_ab_experiment as ab
import companion_continuous_experiment as cont

ROOT = Path(__file__).resolve().parents[1]
NOW = 1794106800
KEY = 'synthetic-continuous-only-key'


def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')


def authorize(folder, plan):
    expires = plan['created_at'] + 3600
    review = dict(reviewed=True, planSHA256=plan['planSHA256'], model=cont.MODEL, endpoint=cont.ENDPOINT,
        currency='CNY', expires_at=expires, maxInputTokens=1048576,
        inputRateMicrounitsPerMillion=2000000, outputRateMicrounitsPerMillion=8000000,
        fixedFeeMicrounitsPerRequest=0, inputBoundVerified=True, outputCapCoversAllBillableOutput=True,
        evidence='Synthetic offline cost authorization only.')
    approval = dict(approved=True, planSHA256=plan['planSHA256'], channel='desktop', model=cont.MODEL,
        endpoint=cont.ENDPOINT, currency='CNY', expires_at=expires, maxCostMicrounits=7000000,
        credential=dict(environmentVariable=cont.ENV_NAME, label='synthetic only', scope='this_plan_only'),
        costReviewSHA256=ab.digest(review))
    save(folder / 'approval.json', approval)
    save(folder / 'cost-review.json', review)
    return approval, review


def reply(text='SYNTHETIC_DYNAMIC_REPLY'):
    return dict(content=json.dumps(dict(version=1, reply=text, memory=dict(intent='none', source_id='',
        quote='', text='', target_id='', question='')), ensure_ascii=False),
        prompt_tokens=3000, completion_tokens=200, finish_reason='stop')


class Owned:
    def setup_owned(self):
        self.temp = tempfile.TemporaryDirectory(prefix='entry-owned-', dir=ROOT / '.runtime-cache/companion-ab-experiment')
        self.addCleanup(self.temp.cleanup)
        self.folder, self.plan = cont.prepare(ROOT, storage=Path(self.temp.name), now=NOW)
        self.reads, self.calls = [], []

    def reader(self, name):
        self.reads.append(name)
        return KEY

    def authorize(self):
        self.approval, self.review = authorize(self.folder, self.plan)

    def synthetic_payload(self):
        payload = ab.read_json(ROOT / '.runtime-cache/companion-controlled-review/model-history-format-oy58kevp/first-request.synthetic.json')
        current = ab.decode(payload['messages'][-1]['content'])
        scope = 'desktop:local-user:persona:p_12345678'
        current['current_source_id'] = hashlib.sha256((scope + '\0' + self.plan['id'] + '-W1').encode()).hexdigest()[:32]
        payload['messages'][-1]['content'] = json.dumps(current, ensure_ascii=False)
        return payload


class EntryGuardTests(Owned, unittest.TestCase):
    def setUp(self):
        self.setup_owned()

    def test_authorized_live_bootstrap_with_fake_key_and_transport_only(self):
        self.folder, self.plan = cont.prepare(ROOT, storage=Path(self.temp.name), now=int(time.time()))
        self.authorize()
        def sender(endpoint, payload, key):
            self.assertEqual((endpoint, key), (cont.ENDPOINT, KEY))
            self.calls.append(payload)
            return reply('FULL_BOOTSTRAP_FAKE_' + str(len(self.calls)))
        with patch.object(cont, 'read_approved_credential', return_value=KEY) as reader, \
                patch.object(ab, 'post_once', side_effect=sender):
            result = cont.live(ROOT, self.folder)
        self.assertEqual(result['state'], 'completed')
        self.assertEqual(len(self.calls), 3)
        reader.assert_called_once()
        with patch.object(cont, 'read_approved_credential', side_effect=AssertionError('no cold credential')):
            self.assertEqual(cont.live(ROOT, self.folder)['callsThisRun'], 0)

    def test_network_permit_is_off_by_default_and_scope_is_fixed(self):
        ticket = ContextVar('fake_network_permit', default=False)
        self.assertFalse(cont.network_allowed(ticket, 'socket.getaddrinfo', ('api.deepseek.com', 443)))
        token = ticket.set(True)
        try:
            self.assertTrue(cont.network_allowed(ticket, 'socket.getaddrinfo', ('api.deepseek.com', 443)))
            self.assertFalse(cont.network_allowed(ticket, 'socket.getaddrinfo', ('other.invalid', 443)))
            self.assertTrue(cont.network_allowed(ticket, 'socket.connect', (None, ('8.8.8.8', 443))))
            self.assertFalse(cont.network_allowed(ticket, 'socket.connect', (None, ('127.0.0.1', 443))))
            self.assertFalse(cont.network_allowed(ticket, 'socket.connect', (None, ('8.8.8.8', 80))))
            self.assertFalse(cont.network_allowed(ticket, 'subprocess.Popen', ('not-run',)))
        finally:
            ticket.reset(token)

    def test_prepare_is_unapproved_three_turns_without_future_payload_or_key(self):
        self.assertFalse(ab.read_json(self.folder / 'approval.json')['approved'])
        self.assertEqual(self.plan['jobIds'], ['W1', 'W2', 'W3'])
        self.assertEqual(self.plan['limits'], cont.LIMITS)
        self.assertFalse((self.folder / 'request-W2.json').exists())
        self.assertEqual(ab.read_json(self.folder / 'cost-proposal.json')['reservationTotalMicrounits'], 6320256)

    def test_unapproved_live_never_reads_key_or_imports_host(self):
        with patch.object(cont, 'read_approved_credential', side_effect=AssertionError('key read denied')) as reader:
            with self.assertRaisesRegex(ab.Denied, 'approval_required'):
                cont.live(ROOT, self.folder)
        reader.assert_not_called()
        self.assertFalse((self.folder / 'live-attempt.json').exists())

    def test_scope_remains_fixed_even_if_plan_and_approval_are_rehashed(self):
        for name, value in [('jobIds', ['W1', 'W2', 'W3', 'W4']), ('thinking', {'type': 'enabled'}),
                            ('policy', 'B-lean'), ('limits', dict(cont.LIMITS, maxOutputTokens=1536)),
                            ('sourceSHA256', {}), ('dynamicHistory', False)]:
            changed = copy.deepcopy(self.plan)
            changed[name] = value
            changed['planSHA256'] = ab.digest({k: v for k, v in changed.items() if k != 'planSHA256'})
            save(self.folder / 'plan.json', changed)
            authorize(self.folder, changed)
            with self.assertRaises(ab.Denied):
                cont.context(ROOT, self.folder, NOW)

    def test_budget_credential_model_endpoint_and_expiry_fail_closed(self):
        self.authorize()
        original = copy.deepcopy(self.approval)
        for edit in [lambda a: a.update(maxCostMicrounits=6320255), lambda a: a.update(maxCostMicrounits=7000001),
                     lambda a: a.update(model='other'), lambda a: a.update(endpoint='https://other.invalid/chat/completions'),
                     lambda a: a['credential'].update(scope='other_batch'),
                     lambda a: a['credential'].update(environmentVariable='OTHER_KEY')]:
            changed = copy.deepcopy(original)
            edit(changed)
            save(self.folder / 'approval.json', changed)
            with self.assertRaises(ab.Denied):
                cont.context(ROOT, self.folder, NOW)
        save(self.folder / 'approval.json', original)
        with self.assertRaises(ab.Denied):
            cont.context(ROOT, self.folder, NOW + 86400)

    def test_cost_assumptions_and_user_material_cannot_drift(self):
        self.authorize()
        self.review['maxInputTokens'] = 10000
        self.approval['costReviewSHA256'] = ab.digest(self.review)
        save(self.folder / 'approval.json', self.approval)
        save(self.folder / 'cost-review.json', self.review)
        with self.assertRaisesRegex(ab.Denied, 'cost_assumptions'):
            cont.context(ROOT, self.folder, NOW)
        self.authorize()
        turns = ab.read_json(self.folder / 'user-turns.synthetic.json')
        turns[0]['userText'] = 'changed'
        save(self.folder / 'user-turns.synthetic.json', turns)
        with self.assertRaisesRegex(ab.Denied, 'user_turns_changed'):
            cont.context(ROOT, self.folder, NOW)

    def test_wire_drift_and_input_size_denied_before_key_or_reservation(self):
        self.authorize()
        gateway = cont.Gateway(ROOT, self.folder, transport=lambda *a: self.calls.append(a),
                               credential_reader=self.reader, clock=lambda: NOW)
        gateway.begin_turn(0, [])
        original = self.synthetic_payload()
        edits = [lambda p: p.update(max_tokens=1536), lambda p: p.update(temperature=.7),
            lambda p: p.update(thinking={'type': 'enabled'}), lambda p: p.update(tools=[]),
            lambda p: p.update(top_p=.92), lambda p: p.pop('response_format'),
            lambda p: p['messages'][0].update(content=p['messages'][0]['content'] + 'x' * 131072),
            lambda p: p['messages'][-1].update(content='changed')]
        for edit in edits:
            payload = copy.deepcopy(original)
            edit(payload)
            with self.assertRaises((ab.Denied, KeyError, TypeError)):
                gateway.send('https://fixture.invalid/chat/completions', payload,
                    dict(retry_limit=0, naturalMemoryPolicyPresent=True))
        self.assertEqual((self.calls, self.reads), ([], []))
        self.assertFalse((self.folder / 'request-W1.json').exists())

    def test_transport_retry_and_source_identity_are_enforced(self):
        self.authorize()
        gateway = cont.Gateway(ROOT, self.folder, transport=lambda *a: self.calls.append(a),
                               credential_reader=self.reader, clock=lambda: NOW)
        gateway.begin_turn(0, [])
        with self.assertRaises(ab.Denied):
            gateway.send('https://fixture.invalid/chat/completions', self.synthetic_payload(),
                         dict(retry_limit=2, naturalMemoryPolicyPresent=True))
        payload = self.synthetic_payload()
        current = ab.decode(payload['messages'][-1]['content'])
        current['current_source_id'] = 'f' * 32
        payload['messages'][-1]['content'] = json.dumps(current)
        with self.assertRaises(ab.Denied):
            gateway.send('https://fixture.invalid/chat/completions', payload,
                         dict(retry_limit=0, naturalMemoryPolicyPresent=True))
        self.assertEqual((self.calls, self.reads), ([], []))

    def test_second_post_for_one_turn_is_denied_after_one_reservation(self):
        self.authorize()
        def sender(*args):
            self.calls.append(args[1])
            return reply()
        gateway = cont.Gateway(ROOT, self.folder, transport=sender, credential_reader=self.reader, clock=lambda: NOW)
        gateway.begin_turn(0, [])
        payload = self.synthetic_payload()
        observed = dict(retry_limit=0, naturalMemoryPolicyPresent=True)
        gateway.send('https://fixture.invalid/chat/completions', payload, observed)
        with self.assertRaisesRegex(ab.Denied, 'extra_model_call_denied'):
            gateway.send('https://fixture.invalid/chat/completions', payload, observed)
        self.assertEqual((gateway.attempts, len(self.calls), len(self.reads)), (1, 1, 1))

    def test_cancellation_keeps_reservation_and_cannot_repeat(self):
        self.authorize()
        def cancel(*args):
            self.calls.append(args[1])
            raise KeyboardInterrupt()
        gateway = cont.Gateway(ROOT, self.folder, transport=cancel, credential_reader=self.reader, clock=lambda: NOW)
        gateway.begin_turn(0, [])
        observed = dict(retry_limit=0, naturalMemoryPolicyPresent=True)
        with self.assertRaises(KeyboardInterrupt):
            gateway.send('https://fixture.invalid/chat/completions', self.synthetic_payload(), observed)
        with self.assertRaises(ab.Denied):
            gateway.send('https://fixture.invalid/chat/completions', self.synthetic_payload(), observed)
        events = [ab.decode(v) for v in (self.folder / 'journal.jsonl').read_bytes().splitlines()]
        self.assertEqual([v['kind'] for v in events], ['reserved', 'stopped'])
        self.assertEqual(len(self.calls), 1)

    def test_direct_runtime_scope_without_bound_caller_is_denied(self):
        spec = importlib.util.spec_from_file_location('entry_bypass_probe', ROOT / 'scripts/companion-controlled-review.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        with self.assertRaises(SystemExit) as caught:
            module.main(argv=['--scope', 'continuous-w1-w3-runtime'])
        self.assertEqual(caught.exception.code, 2)


class EntryHostTests(Owned, unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.setup_owned()
        self.authorize()

    async def execute(self, sender):
        return await cont.execute(ROOT, self.folder, transport=sender, credential_reader=self.reader, clock=lambda: NOW)

    def sender(self, endpoint, payload, key):
        self.assertEqual((endpoint, key), (cont.ENDPOINT, KEY))
        last = ab.decode((self.folder / 'journal.jsonl').read_bytes().splitlines()[-1])
        self.assertEqual((last['kind'], last['outputTokens'], last['costMicrounits']), ('reserved', 1200, 2106752))
        self.assertEqual(last['payloadSHA256'], ab.digest(payload))
        self.calls.append(copy.deepcopy(payload))
        return reply(f'SYNTHETIC_DYNAMIC_{len(self.calls)}\r\n\r\n```python\ndef own_probe():\n    return 1\n```\n[表情: 开心]')

    async def test_real_handlers_three_dynamic_requests_exact_history_and_completed_cold_read(self):
        result = await self.execute(self.sender)
        self.assertEqual((result['state'], result['attempts'], result['reservedCostMicrounits']), ('completed', 3, 6320256))
        self.assertEqual(len(self.reads), 1)
        for i, payload in enumerate(self.calls):
            self.assertEqual(len(payload['messages'][1:-1]), i * 2)
            self.assertNotIn('OFFLINE_TRANSPORT_ONLY', str(payload))
            if i:
                previous = ab.decode(payload['messages'][2]['content'])['reply']
                self.assertIn('SYNTHETIC_DYNAMIC_1\n\n```python\ndef own_probe():\n    return 1\n```', previous)
                self.assertNotIn('[表情:', previous)
        before = cont.sha(self.folder / 'journal.jsonl')
        cold = await cont.execute(ROOT, self.folder,
            transport=lambda *a: (_ for _ in ()).throw(AssertionError('no cold send')),
            credential_reader=lambda _: (_ for _ in ()).throw(AssertionError('no cold read')), clock=lambda: NOW)
        self.assertEqual(cold['callsThisRun'], 0)
        self.assertEqual(cont.sha(self.folder / 'journal.jsonl'), before)
        self.demo = dict(kind='offline_fake_transport_demonstration_only', realModelOutputs=0,
            neverExecutablePlan=True, approved=False,
            requests=[ab.read_json(self.folder / ('request-' + t + '.json')) for t in cont.TURNS],
            responses=[ab.read_json(self.folder / ('response-' + t + '.json')) for t in cont.TURNS],
            turns=[ab.read_json(self.folder / ('turn-' + t + '.json')) for t in cont.TURNS],
            journal=[ab.decode(v) for v in (self.folder / 'journal.jsonl').read_bytes().splitlines()],
            calls=3, reservedCostMicrounits=6320256, coldReadCalls=0,
            approvalAndCredentialFilesExcluded=True)

    async def test_counterfactual_external_reply_is_carried_without_fixture_replacement(self):
        def alternate(endpoint, payload, key):
            self.calls.append(copy.deepcopy(payload))
            return reply('EXTERNAL_COUNTERFACTUAL_' + str(len(self.calls)))
        result = await self.execute(alternate)
        self.assertEqual(result['state'], 'completed')
        self.assertIn('EXTERNAL_COUNTERFACTUAL_1', self.calls[1]['messages'][2]['content'])
        self.assertIn('EXTERNAL_COUNTERFACTUAL_2', self.calls[2]['messages'][4]['content'])

    async def test_second_turn_failure_preserved_and_no_resume_or_third_call(self):
        for mode in ('timeout', 'length', 'invalid_json', 'memory', 'empty', 'usage', 'over1200'):
            with self.subTest(mode=mode):
                self.folder, self.plan = cont.prepare(ROOT, storage=Path(self.temp.name), now=NOW)
                self.authorize()
                calls = []
                def fail_second(endpoint, payload, key):
                    calls.append(payload)
                    if len(calls) == 1:
                        return reply('FIRST_ACTUAL_RETURN')
                    if mode == 'timeout':
                        raise TimeoutError('DO_NOT_PERSIST_NETWORK_EXCEPTION')
                    value = reply()
                    if mode == 'length': value['finish_reason'] = 'length'
                    if mode == 'invalid_json': value['content'] = 'not json'
                    if mode == 'memory':
                        obj = ab.decode(value['content']); obj['memory']['intent'] = 'remember'
                        value['content'] = json.dumps(obj)
                    if mode == 'empty': value['content'] = ''
                    if mode == 'usage': value.pop('prompt_tokens')
                    if mode == 'over1200': value['completion_tokens'] = 1201
                    return value
                result = await self.execute(fail_second)
                self.assertEqual((result['state'], result['attempts'], result['completed']), ('stopped_no_retry', 2, 1))
                with self.assertRaisesRegex(ab.Denied, 'started_no_resume'):
                    await self.execute(fail_second)
                self.assertEqual(len(calls), 2)
                self.assertFalse((self.folder / 'request-W3.json').exists())
                self.assertNotIn('DO_NOT_PERSIST_NETWORK_EXCEPTION', (self.folder / 'journal.jsonl').read_text())

    async def test_secret_echo_and_mid_chain_revocation_do_not_add_calls(self):
        result = await self.execute(lambda *a: reply(KEY))
        self.assertEqual((result['attempts'], result['completed']), (1, 0))
        for name in ('journal.jsonl', 'observations.jsonl'):
            self.assertNotIn(KEY, (self.folder / name).read_text(encoding='utf-8'))
        self.assertFalse((self.folder / 'response-W1.json').exists())
        self.folder, self.plan = cont.prepare(ROOT, storage=Path(self.temp.name), now=NOW)
        self.authorize()
        def revoke(endpoint, payload, key):
            self.calls.append(payload)
            approval = ab.read_json(self.folder / 'approval.json'); approval['approved'] = False
            save(self.folder / 'approval.json', approval)
            return reply()
        result = await self.execute(revoke)
        self.assertEqual(result['attempts'], 1)
        self.assertEqual(len(self.calls), 1)
