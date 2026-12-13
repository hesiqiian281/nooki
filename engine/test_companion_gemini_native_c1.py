"""One-shot native guards: owned bytes, fake HTTPS, no real credentials or network."""
import copy
import json
from pathlib import Path
import socket
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts/lib'))
import companion_ab_experiment as ab
import companion_gemini_native as native
import companion_gemini_native_c1 as entry
from test_companion_gemini_native import response

NOW = 1794193200
KEY = 'OWNED_NATIVE_C1_ONLY_NOT_A_REAL_CREDENTIAL'


class C1Tests(unittest.TestCase):
    def setUp(self):
        parent = ROOT/'.runtime-cache/companion-native-c1'
        parent.mkdir(parents=True, exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(prefix='owned-test-', dir=parent)
        self.addCleanup(self.temp.cleanup)
        self.folder = entry.prepare(ROOT, storage=Path(self.temp.name), now=NOW)
        self.calls, self.reads = [], []

    def save(self, name, data):
        (self.folder/name).write_text(json.dumps(data), encoding='utf-8')

    def authorize(self, monitored=False):
        plan = ab.read_json(self.folder/'plan.json')
        a = ab.read_json(self.folder/'approval.json')
        r = ab.read_json(self.folder/'cost-review.json')
        r.update(reviewed=True, expires_at=NOW+1800, inputBoundVerified=not monitored,
                 outputCapCoversAllBillableOutput=not monitored,
                 boundStatus='unverified_user_monitored' if monitored else 'OWNED_FAKE_VERIFIED')
        a.update(approved=True, planSHA256=plan['planSHA256'], authorized_at=NOW, expires_at=NOW+3600,
                 acceptUnverifiedNativeParameters=True, billingUncertaintyAccepted=monitored,
                 costReviewSHA256=ab.digest(r))
        self.save('approval.json', a); self.save('cost-review.json', r)
        return a, r

    def read(self):
        self.reads.append('OWNED_FAKE_READ')
        return KEY

    def post(self, endpoint, payload, key):
        self.calls.append(dict(endpoint=endpoint, payload=copy.deepcopy(payload)))
        self.assertEqual(endpoint, native.ENDPOINT)
        self.assertEqual(key, KEY)
        return json.dumps(response(), ensure_ascii=False).encode('utf-8')

    def execute(self, post=None, reader=None):
        return entry.run(ROOT, self.folder, transport=post or self.post,
                         reader=reader or self.read, clock=lambda:NOW)

    def test_unapproved_before_real_reader_network_or_ledger(self):
        with patch.object(entry, 'read_key', side_effect=AssertionError('real read forbidden')) as read:
            with self.assertRaises(ab.Denied): entry.run(ROOT, self.folder, clock=lambda:NOW)
            read.assert_not_called()
        self.assertFalse((self.folder/'started.json').exists())
        self.assertFalse((self.folder/'journal.jsonl').exists())

    def test_success_one_post_reload_no_second_round_or_resume(self):
        self.authorize()
        result = self.execute()
        self.assertEqual(result, dict(state='completed_stop_for_review', attempts=1, completed=1, retries=0))
        self.assertEqual((len(self.calls),len(self.reads)), (1,1))
        self.assertEqual(native.from_native((self.folder/'response.http.bin').read_bytes()),
                         ab.read_json(self.folder/'result.json'))
        with self.assertRaises(ab.Denied): self.execute()
        self.assertEqual((len(self.calls),len(self.reads)), (1,1))
        self.assertEqual(self.calls[0]['payload'], ab.read_json(self.folder/'request.frozen.json'))
        self.assertNotIn('thinkingConfig',self.calls[0]['payload']['generationConfig'])

    def test_monitored_acceptance_keeps_unknown_facts_false(self):
        a, r = self.authorize(monitored=True)
        result = self.execute()
        self.assertEqual(result['completed'],1)
        self.assertFalse(ab.read_json(self.folder/'cost-review.json')['outputCapCoversAllBillableOutput'])
        self.assertTrue(a['billingUncertaintyAccepted'])
        self.assertEqual(r['boundStatus'],'unverified_user_monitored')

    def test_signed_fake_response_saves_separate_metadata(self):
        self.authorize()
        raw = response()
        raw['candidates'][0]['content']['parts'].append(dict(thoughtSignature='OWNED_OPAQUE_SIG'))
        def signed(*args):
            self.calls.append('OWNED_POST')
            return json.dumps(raw).encode()
        self.assertEqual(self.execute(post=signed)['completed'],1)
        metadata=ab.read_json(self.folder/'native-metadata.json')
        result=ab.read_json(self.folder/'result.json')
        self.assertEqual(metadata['signatures'],[dict(partIndex=3,partKind='standalone',value='OWNED_OPAQUE_SIG')])
        self.assertNotIn('OWNED_OPAQUE_SIG',result['content'])
        self.assertNotIn('OWNED_FAKE_THOUGHT_NOT_VISIBLE',result['content'])
        self.assertEqual((len(self.calls),len(self.reads)),(1,1))

    def test_unverified_without_fresh_acceptance_blocks_before_key(self):
        a, r = self.authorize(monitored=True)
        a['billingUncertaintyAccepted'] = False
        self.save('approval.json',a)
        with self.assertRaises(ab.Denied): self.execute()
        self.assertEqual(self.reads,[])
        self.assertFalse((self.folder/'started.json').exists())

    def test_budget_expiry_scope_hash_and_parameter_acceptance(self):
        mutations = [lambda a,r:a.update(maxCostMicrounits=1977329),
            lambda a,r:a.update(maxCostMicrounits=2000001),
            lambda a,r:a.update(expires_at=NOW-1),
            lambda a,r:a.update(expires_at=NOW+3601),
            lambda a,r:a.update(acceptUnverifiedNativeParameters=False),
            lambda a,r:a.update(planSHA256='OLD_EXHAUSTED_GRANT'),
            lambda a,r:a.update(costReviewSHA256='wrong'),
            lambda a,r:a['credential'].update(scope='any_batch'),
            lambda a,r:a.update(endpoint='https://code0.ai/v1/chat/completions')]
        for mutation in mutations:
            a,r=self.authorize(); mutation(a,r)
            self.save('approval.json',a);self.save('cost-review.json',r)
            with self.subTest(mutation=mutation),self.assertRaises(ab.Denied):self.execute()
        self.assertEqual(self.reads,[])

    def test_cancellation_and_changed_request_stop_before_key(self):
        self.authorize(); (self.folder/'CANCEL').write_text('owned cancel')
        with self.assertRaises(ab.Denied):self.execute()
        self.assertEqual(self.reads,[])

    def test_rehashed_payload_cannot_expand_frozen_scope(self):
        request=ab.read_json(self.folder/'request.frozen.json')
        request['generationConfig']['maxOutputTokens']=1201
        plan=ab.read_json(self.folder/'plan.json')
        plan['requestSHA256']=ab.digest(request)
        plan['planSHA256']=ab.digest({k:v for k,v in plan.items() if k!='planSHA256'})
        self.save('plan.json',plan);self.save('request.frozen.json',request);self.authorize()
        with self.assertRaises(ab.Denied):self.execute()
        self.assertEqual(self.reads,[])

    def test_failure_preserves_response_and_spent_slot_never_reposts(self):
        self.authorize()
        raw=json.dumps(response('malformed inner JSON')).encode()
        def bad(endpoint,payload,key):
            self.calls.append('OWNED_POST')
            return raw
        with self.assertRaises(ab.Denied):self.execute(post=bad)
        self.assertEqual((self.folder/'response.http.bin').read_bytes(),raw)
        self.assertEqual(ab.read_json(self.folder/'receipt.json')['attempts'],1)
        with self.assertRaises(ab.Denied):self.execute()
        self.assertEqual((len(self.calls),len(self.reads)),(1,1))

    def test_timeout_no_response_no_fallback_or_retry(self):
        self.authorize()
        def timeout(*args):self.calls.append('OWNED_POST');raise TimeoutError('owned fake')
        with self.assertRaises(ab.Denied):self.execute(post=timeout)
        self.assertFalse((self.folder/'response.http.bin').exists())
        with self.assertRaises(ab.Denied):self.execute()
        self.assertEqual(len(self.calls),1)

    def test_key_echo_never_written(self):
        self.authorize()
        def echo(*args):return KEY.encode()
        with self.assertRaises(ab.Denied):self.execute(post=echo)
        self.assertFalse((self.folder/'response.http.bin').exists())
        self.assertFalse(any(KEY.encode() in p.read_bytes() for p in self.folder.iterdir() if p.is_file()))

    def test_revoked_during_reader_stops_before_post(self):
        self.authorize()
        def revoke():
            self.reads.append('OWNED_READ')
            (self.folder/'CANCEL').write_text('owned cancel')
            return KEY
        with self.assertRaises(ab.Denied):self.execute(reader=revoke)
        self.assertEqual(self.calls,[])
        self.assertEqual(ab.read_json(self.folder/'receipt.json')['attempts'],0)

    def test_raw_transport_one_post_exact_path_no_query_no_key_in_body(self):
        raw=json.dumps(response()).encode()
        connection=MagicMock();connection.getresponse.return_value.status=200
        connection.getresponse.return_value.read.return_value=raw
        with patch.object(ab.socket,'getaddrinfo',return_value=[
            (socket.AF_INET,socket.SOCK_STREAM,6,'',('93.184.216.34',443))]),\
             patch.object(ab.http.client,'HTTPSConnection',return_value=connection):
            request=ab.read_json(self.folder/'request.frozen.json')
            self.assertEqual(ab.post_bytes_once(native.ENDPOINT,request,KEY),raw)
        connection.request.assert_called_once()
        args,kwargs=connection.request.call_args
        self.assertEqual(args,('POST','/v1beta/models/gemini-3.8-flash:generateContent'))
        self.assertEqual(kwargs['headers']['Authorization'],'Bearer '+KEY)
        self.assertNotIn(KEY.encode(),kwargs['body'])
        self.assertEqual(json.loads(kwargs['body']),request)
        connection.close.assert_called_once()

    def test_raw_transport_http_failure_no_retry(self):
        connection=MagicMock();connection.getresponse.return_value.status=400
        with patch.object(ab.socket,'getaddrinfo',return_value=[
            (socket.AF_INET,socket.SOCK_STREAM,6,'',('93.184.216.34',443))]),\
             patch.object(ab.http.client,'HTTPSConnection',return_value=connection):
            with self.assertRaises(ab.Denied):ab.post_bytes_once(native.ENDPOINT,{},KEY)
        connection.request.assert_called_once();connection.close.assert_called_once()

    def test_network_ticket_exact_host_public_tls_only(self):
        ticket,audit=entry.network_guard()
        with self.assertRaises(ab.Denied):audit('socket.getaddrinfo',('code0.ai',443))
        token=ticket.set(True)
        try:
            audit('socket.getaddrinfo',('code0.ai',443))
            audit('socket.connect',(None,('93.184.216.34',443)))
            for event,args in [('socket.getaddrinfo',('other.invalid',443)),
                ('socket.connect',(None,('127.0.0.1',443))),
                ('socket.connect',(None,('198.18.0.1',443))),
                ('socket.sendto',(None,b'x',('1.1.1.1',53))),('subprocess.Popen',())]:
                with self.subTest(event=event),self.assertRaises(ab.Denied):audit(event,args)
        finally:ticket.reset(token)
