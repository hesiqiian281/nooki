"""Synthetic only: current 1200-token JSON scope plus immutable old defaults."""
import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts/lib'))
import companion_ab_experiment as ab
import companion_ab_desktop_rules as desktop
from test_companion_ab_tail import NOW, KEY, save, authorization


def result(content='Synthetic reply only.'):
    return dict(content=json.dumps(dict(version=1, reply=content, memory=dict(intent='none',
        source_id='', quote='', text='', target_id='', question=''))), prompt_tokens=3000,
        completion_tokens=100, finish_reason='stop')


class DesktopRulesTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='test-desktop-owned-', dir=ROOT / '.runtime-cache/companion-ab-experiment')
        self.addCleanup(self.temp.cleanup)
        self.folder, self.plan = desktop.prepare(ROOT, storage=Path(self.temp.name), now=NOW)
        self.approval, self.review = authorization(self.plan)
        self.approval['maxCostMicrounits'] = 51000000
        self.approval['credential']['environmentVariable'] = desktop.ENV_NAME
        self.calls, self.reads = [], []

    def authorize(self):
        save(self.folder / 'approval.json', self.approval)
        save(self.folder / 'cost-review.json', self.review)

    def reader(self, name):
        self.reads.append(name)
        return KEY

    def sender(self, endpoint, payload, key):
        self.assertEqual((endpoint, key), (desktop.ENDPOINT, KEY))
        self.assertEqual(payload['max_tokens'], 1200)
        self.assertEqual(payload['thinking'], {'type': 'disabled'})
        event = ab.decode((self.folder / 'journal.jsonl').read_bytes().splitlines()[-1])
        self.assertEqual(event['outputTokens'], 1200)
        self.assertEqual(event['payloadSHA256'], ab.digest(payload))
        self.calls.append(copy.deepcopy(payload))
        return result()

    def execute(self, **kwargs):
        return desktop.run(ROOT, self.folder, transport=kwargs.get('transport', self.sender),
            credential_reader=self.reader, clock=kwargs.get('clock', lambda: NOW))

    def test_unapproved_run_and_live_do_not_read_or_send(self):
        with self.assertRaisesRegex(ab.Denied, 'approval_required'):
            self.execute()
        with self.assertRaisesRegex(ab.Denied, 'approval_required'):
            desktop.live(ROOT, self.folder)
        self.assertEqual((self.calls, self.reads), ([], []))
        self.assertFalse((self.folder / 'live-attempt.json').exists())

    def test24_exact_draws_cold_read_no_credentials_and_1200_cost(self):
        self.authorize()
        out = self.execute()
        self.assertEqual((out['attempts'], out['reservedCostMicrounits']), (24, 50562048))
        rows = ab.read_json(self.folder / 'requests.actual.synthetic.json')
        self.assertEqual(self.calls, [r['request'] for r in rows])
        for base in desktop.materials(ROOT):
            self.assertEqual(sum(r['baseRequestId'] == base for r in rows), 3)
        with patch.object(self, 'reader', side_effect=AssertionError('no second credential read')):
            self.assertEqual(self.execute()['callsThisRun'], 0)
        self.assertEqual(len(self.reads), 1)

    def test_mappings_and_presentation_order_are_bound_and_labels_hidden(self):
        mapping = ab.read_json(self.folder / 'mapping/review-key.json')
        items = ab.read_json(self.folder / 'review/items.template.json')
        self.assertEqual({r['id'] for r in mapping}, {r['id'] for r in items})
        self.assertTrue(all(not ({'arm', 'condition', 'requestSHA256', 'baseRequestId'} & set(r)) for r in items))
        self.authorize()
        save(self.folder / 'review/items.template.json', list(reversed(items)))
        with self.assertRaises(ab.Denied):
            self.execute()
        self.assertEqual(self.reads, [])

    def test_budget_endpoint_model_and_credential_scope(self):
        original = copy.deepcopy(self.approval)
        for edit in [lambda a: a.update(maxCostMicrounits=50562047), lambda a: a.update(maxCostMicrounits=51000001),
                     lambda a: a.update(model='other'), lambda a: a.update(endpoint='https://other.invalid/chat/completions'),
                     lambda a: a['credential'].update(scope='other'),
                     lambda a: a['credential'].update(environmentVariable='OTHER_KEY')]:
            self.approval = copy.deepcopy(original)
            edit(self.approval)
            self.authorize()
            with self.assertRaises(ab.Denied):
                self.execute()
        self.assertEqual(self.reads, [])

    def test_plan_rehash_does_not_expand_or_reorder_scope(self):
        self.authorize()
        for k, v in [('limits', dict(desktop.LIMITS, maxOutputTokens=1536)), ('jobIds', self.plan['jobIds'][::-1]),
                     ('channel', 'qq_private'), ('runnerSHA256', {}), ('stopOnAnyNonStop', False)]:
            p = copy.deepcopy(self.plan)
            p[k] = v
            p['planSHA256'] = ab.digest({k: v for k, v in p.items() if k != 'planSHA256'})
            save(self.folder / 'plan.json', p)
            with self.assertRaises(ab.Denied):
                self.execute()
        self.assertEqual(self.reads, [])

    def test_request_copy_cannot_change_json_or_history(self):
        self.authorize()
        rows = ab.read_json(self.folder / 'requests.actual.synthetic.json')
        rows[0]['request']['thinking'] = {'type': 'enabled'}
        save(self.folder / 'requests.actual.synthetic.json', rows)
        with self.assertRaises(ab.Denied):
            self.execute()
        self.assertEqual(self.reads, [])

    def test_timeout_one_reservation_no_resume(self):
        self.authorize()
        def timeout(*args):
            self.calls.append(None)
            raise TimeoutError('not persisted')
        with self.assertRaises(ab.Denied):
            self.execute(transport=timeout)
        with self.assertRaisesRegex(ab.Denied, 'previous_unknown_no_resume'):
            self.execute()
        self.assertEqual(len(self.calls), 1)

    def test_nonstop_invalid_json_empty_reply_and_over1200_each_stop(self):
        # Each failure has its own isolated plan. No attempt or allowance is reset.
        for mode in ('length', 'json', 'empty', 'over'):
            with self.subTest(mode=mode):
                folder, plan = desktop.prepare(ROOT, storage=Path(self.temp.name), now=NOW)
                approval, review = authorization(plan)
                approval['maxCostMicrounits'] = 51000000
                approval['credential']['environmentVariable'] = desktop.ENV_NAME
                save(folder / 'approval.json', approval)
                save(folder / 'cost-review.json', review)
                calls = []
                def send(*args):
                    calls.append(args[1])
                    value = result()
                    if mode == 'length':
                        value.update(finish_reason='length', completion_tokens=1200)
                    if mode == 'json':
                        value['content'] = 'not json'
                    if mode == 'empty':
                        value = result(' ')
                    if mode == 'over':
                        value['completion_tokens'] = 1201
                    return value
                with self.assertRaises(ab.Denied):
                    desktop.run(ROOT, folder, transport=send, credential_reader=self.reader, clock=lambda: NOW)
                with self.assertRaises(ab.Denied):
                    desktop.run(ROOT, folder, transport=send, credential_reader=self.reader, clock=lambda: NOW)
                self.assertEqual(len(calls), 1)
                self.assertTrue((folder / 'transport-observations.jsonl').is_file())

    def test_secret_echo_is_not_persisted(self):
        self.authorize()
        with self.assertRaises(ab.Denied):
            self.execute(transport=lambda *args: result(KEY))
        for n in ('journal.jsonl', 'transport-observations.jsonl'):
            self.assertNotIn(KEY, (self.folder / n).read_text(encoding='utf-8'))

    def test_revocation_expiry_and_cancel(self):
        self.authorize()
        with self.assertRaises(ab.Denied):
            self.execute(clock=lambda: NOW + 86400)
        def revoke(*args):
            self.calls.append(args[1])
            self.approval['approved'] = False
            self.authorize()
            return result()
        with self.assertRaises(ab.Denied):
            self.execute(transport=revoke)
        self.assertEqual(len(self.calls), 1)

    def test_default1536_still_rejects1200_unless_explicit(self):
        row = next(iter(desktop.materials(ROOT).values()))
        with self.assertRaises(ab.Denied):
            ab.payload_for(row, desktop.MODEL)
        self.assertEqual(ab.payload_for(row, desktop.MODEL, max_output=1200), row['request'])
