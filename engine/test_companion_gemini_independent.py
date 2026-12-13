"""Four isolated frozen cases, fake native transport and one fresh batch guard."""
import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts/lib'))
import companion_ab_experiment as ab
import companion_gemini_independent as entry
from test_companion_gemini_native import response, envelope

NOW = 1794207600
KEY = 'OWNED_INDEPENDENT_KEY_NOT_REAL_123456'


class IndependentTests(unittest.TestCase):
    def setUp(self):
        parent = ROOT/'.runtime-cache/companion-gemini-independent'; parent.mkdir(parents=True, exist_ok=True)
        temp = tempfile.TemporaryDirectory(prefix='owned-test-', dir=parent); self.addCleanup(temp.cleanup)
        self.storage = Path(temp.name); self.new_plan()
        self.origin_hashes = entry.materials(ROOT)[1]
        self.addCleanup(self.origin_unchanged)

    def origin_unchanged(self):
        for n,h in self.origin_hashes.items(): self.assertEqual(entry.sha(ROOT/n), h)

    def new_plan(self):
        self.folder = entry.prepare(ROOT, storage=self.storage, now=NOW)
        self.calls, self.reads = [], []
        self.jobs = ab.read_json(self.folder/'jobs.frozen.json')

    def save(self, name, value):
        (self.folder/name).write_text(json.dumps(value), encoding='utf-8')

    def grant(self):
        a = ab.read_json(self.folder/'approval.json'); r = ab.read_json(self.folder/'cost-review.json')
        r.update(reviewed=True, expires_at=NOW+1800, boundStatus='unverified_user_monitored')
        a.update(approved=True, authorized_at=NOW, expires_at=NOW+3600, acceptUnverifiedNativeParameters=True,
            billingUncertaintyAccepted=True, costReviewSHA256=ab.digest(r), maxCostMicrounits=8000000,
            credential=dict(environmentVariable=entry.ENV,scope='this_plan_only',label='OWNED_FAKE_KEY'))
        self.save('approval.json', a); self.save('cost-review.json', r)
        return a,r

    def reader(self):
        self.reads.append('owned_read'); return KEY

    def post(self, endpoint, body, key):
        index = len(self.calls); self.calls.append(copy.deepcopy(body))
        self.assertEqual(endpoint, entry.native.ENDPOINT); self.assertEqual(key, KEY)
        self.assertEqual(body, self.jobs[index]['request'])
        for i in range(index): self.assertNotIn(f'OWNED_NEW_REPLY_{i}', json.dumps(body))
        value = response(json.dumps(envelope(f'OWNED_NEW_REPLY_{index}\n\n  literal\n\n[表情: 自然]'), ensure_ascii=False))
        value['candidates'][0]['content']['parts'].append(dict(thoughtSignature=f'OWNED_SIG_{index}'))
        return json.dumps(value, ensure_ascii=False).encode()

    def execute(self, post=None, clock=None):
        with patch.object(ab.socket, 'getaddrinfo', side_effect=AssertionError('real DNS denied')), \
             patch.object(ab.socket, 'socket', side_effect=AssertionError('real socket denied')):
            return entry.run(ROOT, self.folder, transport=post or self.post, reader=self.reader, clock=clock or (lambda: NOW))

    def test_unapproved_has_no_key_network_or_started_state(self):
        with self.assertRaisesRegex(ab.Denied, 'fresh_native_independent_authorization_required'): self.execute()
        self.assertEqual((self.calls,self.reads),([],[]))
        self.assertFalse((self.folder/'started.json').exists())

    def test_native_requests_preserve_every_source_message_and_current_input(self):
        self.assertEqual(len(self.jobs),4)
        self.assertEqual(tuple(j['materialId'] for j in self.jobs),entry.CASES)
        for j in self.jobs:
            self.assertEqual(j['request'],entry.native.to_native(j['sourceChatRequest'],
                independent_user_prefix=j['materialId']=='resolved-coaster/desktop'))
            self.assertEqual(j['request']['systemInstruction']['parts'][0]['text'],j['sourceChatRequest']['messages'][0]['content'])
            self.assertEqual(j['request']['contents'][-1]['parts'][0]['text'],j['sourceChatRequest']['messages'][-1]['content'])
            self.assertEqual(ab.decode(j['sourceChatRequest']['messages'][-1]['content'])['current_request'],j['userText'])
        resolved=self.jobs[2]
        self.assertEqual([c['role'] for c in resolved['request']['contents']],['user','user'])
        self.assertEqual([c['parts'][0]['text'] for c in resolved['request']['contents']],
                         [m['content'] for m in resolved['sourceChatRequest']['messages'][1:]])
        with self.assertRaises(ab.Denied):entry.native.to_native(resolved['sourceChatRequest'])

    def test_four_successes_are_independent_once_saved_reloaded_and_hidden_exported(self):
        self.grant(); self.assertEqual(self.execute(),dict(state='completed_stop_for_review',attempts=4,completed=4))
        self.assertEqual((len(self.calls),len(self.reads)),(4,1))
        self.assertEqual(ab.read_json(self.folder/'receipt.json'),dict(attempts=4,responsesReceived=4,completed=4,credentialReads=1,retries=0))
        rows=ab.read_json(self.folder/'review/items.json'); self.assertEqual(len(rows),8)
        self.assertTrue(all(r['status']=='completed' and r['assessment'] is None for r in rows))
        self.assertNotIn('gemini-3.8-flash',json.dumps(rows)); self.assertNotIn('deepseek-flash',json.dumps(rows))
        mapping=ab.read_json(self.folder/'group-mapping.private-to-review.json')
        for label in mapping:
            r=next(r for r in rows if r['label']==label['label'])
            if label['service']=='baseline':
                j=next(j for j in self.jobs if j['id']==label['case'])
                self.assertEqual(r['fullVisibleContent'],j['baselineResult']['content'])
            else:self.assertIn('\n\n  literal\n\n',r['reply'])
        with self.assertRaisesRegex(ab.Denied,'native_independent_already_started_no_resume'):self.execute()
        self.assertEqual((len(self.calls),len(self.reads)),(4,1))

    def test_third_http_failure_stops_fourth_and_keeps_all_missing_states(self):
        self.grant()
        def post(*args):
            if len(self.calls)==2:
                self.calls.append('FAILED')
                raise ab.HttpStatusDenied(dict(httpStatus=429,requestId='req-owned_failure'))
            return self.post(*args)
        result=self.execute(post);self.assertEqual((result['attempts'],result['completed']),(3,2))
        self.assertEqual(len(self.reads),1);self.assertFalse((self.folder/'request-I4.json').exists())
        self.assertEqual(ab.read_json(self.folder/'failure-I3.json')['diagnostic']['httpStatus'],429)
        mapping=ab.read_json(self.folder/'group-mapping.private-to-review.json');rows=ab.read_json(self.folder/'review/items.json')
        for case,status in [('I3','attempted_no_saved_response'),('I4','not_attempted')]:
            label=next(x['label'] for x in mapping if x['case']==case and x['service']=='native')
            row=next(x for x in rows if x['label']==label);self.assertEqual(row['status'],status);self.assertIsNone(row['reply'])
        with self.assertRaises(ab.Denied):self.execute(post)
        self.assertEqual(len(self.calls),3)

    def test_timeout_first_is_typed_and_no_retry(self):
        self.grant()
        def post(*_):self.calls.append('ONE');raise TimeoutError(KEY)
        self.assertEqual(self.execute(post)['state'],'stopped_no_retry')
        saved=ab.read_json(self.folder/'failure-I1.json')
        self.assertEqual(saved['localDiagnostic']['exceptionType'],'TimeoutError')
        self.assertNotIn(KEY,json.dumps(saved));self.assertEqual(len(self.calls),1)

    def test_truncation_usage_bad_json_memory_and_combined_cap_stop_batch(self):
        for mode in ('truncated','usage','json','memory','cap'):
            with self.subTest(mode=mode):
                self.new_plan();self.grant()
                def post(*args):
                    raw=self.post(*args)
                    if len(self.calls)!=2:return raw
                    value=json.loads(raw)
                    if mode=='truncated':value['candidates'][0]['finishReason']='MAX_TOKENS'
                    if mode=='usage':value['usageMetadata'].pop('thoughtsTokenCount')
                    if mode=='json':value=response('INVALID_JSON')
                    if mode=='memory':
                        obj=envelope('OWNED');obj['memory']['intent']='remember';value=response(json.dumps(obj))
                    if mode=='cap':value['usageMetadata'].update(candidatesTokenCount=1200,thoughtsTokenCount=1,totalTokenCount=1301)
                    return json.dumps(value).encode()
                result=self.execute(post);self.assertEqual((result['attempts'],result['completed']),(2,1))
                self.assertTrue((self.folder/'response-I2.http.bin').exists());self.assertFalse((self.folder/'request-I3.json').exists())

    def test_four_call_budget_expiry_and_acceptance_guards_before_key(self):
        for mutate in (lambda a:a.update(maxCostMicrounits=7909319),lambda a:a.update(maxCostMicrounits=8000001),
                lambda a:a.update(billingUncertaintyAccepted=False),lambda a:a.update(acceptUnverifiedNativeParameters=False),
                lambda a:a.update(expires_at=NOW+3601),lambda a:a['credential'].update(environmentVariable='WHALE_NATIVE_C4_KEY')):
            a,_=self.grant();mutate(a);self.save('approval.json',a)
            with self.subTest(mutation=mutate),self.assertRaises(ab.Denied):self.execute()
        self.assertEqual((self.calls,self.reads),([],[]))
        self.grant();self.assertEqual(entry.context(ROOT,self.folder,NOW)[3]['ticket']*4,7909320)

    def test_cancel_and_expiry_do_not_read_key(self):
        self.grant()
        with self.assertRaises(ab.Denied):self.execute(clock=lambda:NOW+3601)
        (self.folder/'CANCEL').write_text('OWNED_CANCEL')
        with self.assertRaises(ab.Denied):self.execute()
        self.assertEqual((self.calls,self.reads),([],[]))

    def test_tampered_request_cannot_inject_other_case_reply(self):
        self.grant();jobs=ab.read_json(self.folder/'jobs.frozen.json')
        jobs[1]['request']['contents'].insert(0,dict(role='model',parts=[dict(text='INJECTED_PREVIOUS_REPLY')]))
        self.save('jobs.frozen.json',jobs)
        with self.assertRaises(ab.Denied):self.execute()
        self.assertEqual((self.calls,self.reads),([],[]))

    def test_mapping_tamper_and_old_grant_are_rejected(self):
        self.grant();mapping=ab.read_json(self.folder/'group-mapping.private-to-review.json');mapping[0]['service']='native'
        self.save('group-mapping.private-to-review.json',mapping)
        with self.assertRaises(ab.Denied):self.execute()
        self.new_plan()
        old=ab.read_json(ROOT/'.runtime-cache/companion-ab-experiment/native-c4-b1210b458f814307b32e84102d926beb/approval.json')
        self.save('approval.json',old)
        with self.assertRaises(ab.Denied):self.execute()
        self.assertEqual((self.calls,self.reads),([],[]))

    def test_revocation_after_first_response_stops_before_next_case(self):
        self.grant()
        def post(*args):
            raw=self.post(*args);a=ab.read_json(self.folder/'approval.json');a['approved']=False;self.save('approval.json',a);return raw
        result=self.execute(post);self.assertEqual((result['attempts'],result['completed']),(1,0))
        self.assertEqual(len(self.calls),1);self.assertTrue((self.folder/'response-I1.http.bin').exists())
        self.assertFalse((self.folder/'request-I2.json').exists())

    def test_key_echo_not_saved_and_no_old_plan_id_or_path_escape(self):
        self.grant()
        def post(*_):self.calls.append('ONE');return KEY.encode()
        self.assertEqual(self.execute(post)['state'],'stopped_no_retry')
        self.assertFalse((self.folder/'response-I1.http.bin').exists())
        for value in ('../native-independent-'+'a'*32,'native-c4-'+'a'*32):
            with self.subTest(value=value),self.assertRaises(ab.Denied):entry.plan_folder(ROOT,value)


if __name__ == '__main__':unittest.main()
