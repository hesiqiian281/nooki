"""Narrow display-policy and fresh four-call scope tests; all transports owned/fake."""
import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts/lib'))
import companion_ab_experiment as ab
import companion_gemini_four as entry
import companion_gemini_display_compare as display
from test_companion_gemini_native import response,envelope

NOW=1794193200
KEY='OWNED_FOUR_FAKE_KEY_NEVER_REAL'


class DisplayTests(unittest.TestCase):
    def test_real_entry_rejects_paths_and_owned_test_plan_locations(self):
        for value in ('../native-four-'+'a'*32,str(ROOT/('native-four-'+'a'*32)),
                      'owned-test','native-c1-'+'a'*32):
            with self.subTest(value=value),self.assertRaises(ab.Denied):entry.plan_folder(ROOT,value)
        self.assertEqual(entry.plan_folder(ROOT,'native-four-'+'a'*32),
                         ROOT/'.runtime-cache/companion-ab-experiment'/('native-four-'+'a'*32))

    def test_exact_and_five_terminal_expression_labels(self):
        self.assertEqual(display.compare('OWNED','OWNED')['kind'],'exact')
        for label in display.LABELS:
            for gap in ('',' ','\n','\n\n'):
                raw='正文'+gap+f'[表情: {label}]\n'
                with self.subTest(label=label,gap=gap):
                    result=display.compare(raw,'正文')
                    self.assertEqual(result['kind'],'terminal_expression_removed')
                    self.assertEqual(raw[:result['removedSpan'][0]],'正文')

    def test_closed_code_block_body_keeps_indent_and_blank_lines(self):
        text='说明\n\n```python\ndef f():\n    n = 1\n\n    return n\n```'
        self.assertEqual(display.compare(text+'\n[表情: 自然]',text)['visibleReply'],text)
        with self.assertRaises(ab.Denied):display.compare(text+'[表情: 自然]',text.replace('    n','n'))

    def test_code_literal_quote_and_middle_marker_deletion_not_allowed(self):
        pairs=[('```text\n[表情: 自然]','```text'),
            ('~~~text\n[表情: 自然]','~~~text'),
            ('`[表情: 自然]','`'),
            ('```text\nX\n```[表情: 自然]','```text\nX\n```'),
            ('> [表情: 自然]','>'),('    [表情: 自然]',''),
            ('正文 [表情: 自然] 后面还有正文','正文  后面还有正文'),
            ('“[表情: 自然]”','“”')]
        for raw,visible in pairs:
            with self.subTest(raw=raw),self.assertRaises(ab.Denied):display.compare(raw,visible)

    def test_other_actions_multiple_markers_and_whitespace_changes_stop(self):
        pairs=[('正文[语音: hi]','正文'),('正文<好感变化:+1>','正文'),
            ('正文[记住: X]','正文'),('正文[表情: 未知]','正文'),
            ('正文[表情: 自然][表情: 开心]','正文'),
            (' A[表情: 自然]','A'),('A\n\n\nB[表情: 自然]','A\n\nB'),
            ('A\r\nB[表情: 自然]','A\nB'),('A[表情: 自然]','B')]
        for raw,visible in pairs:
            with self.subTest(raw=raw),self.assertRaises(ab.Denied):display.compare(raw,visible)


def fake_grant(folder):
    a=ab.read_json(folder/'approval.json');r=ab.read_json(folder/'cost-review.json')
    r.update(reviewed=True,expires_at=NOW+1800,inputBoundVerified=True,outputCapCoversAllBillableOutput=True,
             evidence='OWNED_FAKE_REVIEW_ONLY')
    a.update(approved=True,authorized_at=NOW,expires_at=NOW+3600,acceptUnverifiedNativeParameters=True,
             acceptDisplayPolicy=display.POLICY,costReviewSHA256=ab.digest(r))
    for n,v in [('approval.json',a),('cost-review.json',r)]:
        (folder/n).write_text(json.dumps(v),encoding='utf-8')
    return a,r


class FourGuardTests(unittest.TestCase):
    def setUp(self):
        parent=ROOT/'.runtime-cache/companion-gemini-four';parent.mkdir(parents=True,exist_ok=True)
        self.temp=tempfile.TemporaryDirectory(prefix='owned-test-',dir=parent);self.addCleanup(self.temp.cleanup)
        self.folder=entry.prepare(ROOT,storage=Path(self.temp.name),now=NOW)

    def test_unapproved_before_key_reader_or_started_marker(self):
        with patch.object(entry.single,'read_key',side_effect=AssertionError('real key denied')) as reader:
            with self.assertRaises(ab.Denied):entry.Session(ROOT,self.folder,clock=lambda:NOW)
            reader.assert_not_called()
        self.assertFalse((self.folder/'started.json').exists())

    def test_scope_display_budget_expiry_and_key_label_rejected(self):
        mutations=[lambda a:a.update(acceptDisplayPolicy=None),
            lambda a:a.update(acceptDisplayPolicy='all-production-cleanup'),
            lambda a:a.update(maxCostMicrounits=7909319),
            lambda a:a.update(maxCostMicrounits=8000001),
            lambda a:a.update(expires_at=NOW+3601),lambda a:a.update(expires_at=NOW-1),
            lambda a:a.update(planSHA256='OLD_EXHAUSTED'),
            lambda a:a['credential'].update(environmentVariable='WHALE_NATIVE_C1_KEY')]
        for mutation in mutations:
            a,_=fake_grant(self.folder);mutation(a)
            (self.folder/'approval.json').write_text(json.dumps(a))
            with self.subTest(mutation=mutation),self.assertRaises(ab.Denied):entry.context(ROOT,self.folder,NOW)

    def test_inputs_and_code_hashes_remain_bound(self):
        fake_grant(self.folder)
        turns=ab.read_json(self.folder/'user-turns.pending.json');turns[0]['userText']='OWNED_TAMPER'
        (self.folder/'user-turns.pending.json').write_text(json.dumps(turns))
        with self.assertRaises(ab.Denied):entry.context(ROOT,self.folder,NOW)

    def test_cancellation_and_monitored_billing_need_explicit_fresh_acceptance(self):
        a,r=fake_grant(self.folder);r.update(inputBoundVerified=False,outputCapCoversAllBillableOutput=False,
            boundStatus='unverified_user_monitored')
        a['costReviewSHA256']=ab.digest(r)
        for n,v in [('approval.json',a),('cost-review.json',r)]: (self.folder/n).write_text(json.dumps(v))
        with self.assertRaises(ab.Denied):entry.context(ROOT,self.folder,NOW)
        a['billingUncertaintyAccepted']=True;(self.folder/'approval.json').write_text(json.dumps(a))
        self.assertEqual(entry.context(ROOT,self.folder,NOW)[3]['ticket']*4,7909320)
        (self.folder/'CANCEL').write_text('OWNED_CANCEL')
        with self.assertRaises(ab.Denied):entry.context(ROOT,self.folder,NOW)

    def test_unknown_received_shape_exports_all_slots_without_filling_reply(self):
        fake_grant(self.folder)
        session=entry.Session(ROOT,self.folder,transport=lambda *_:None,reader=lambda:KEY,clock=lambda:NOW)
        session.raws[0]=b'{"candidates":[{"content":{"parts":[null]}}]}'
        session.export_review()
        rows=ab.read_json(self.folder/'review/items.json')
        self.assertEqual(len(rows),4)
        self.assertEqual(rows[0]['status'],'received_not_committed')
        self.assertIsNone(rows[0]['rawReply'])
        self.assertTrue(all(r['status']=='missing' for r in rows[1:]))


async def verify(stage):
    suite=unittest.TestSuite([*unittest.defaultTestLoader.loadTestsFromTestCase(DisplayTests),
                              *unittest.defaultTestLoader.loadTestsFromTestCase(FourGuardTests)])
    with (stage/'four-unit.log').open('w',encoding='utf-8') as log:
        result=unittest.TextTestRunner(stream=log,verbosity=2).run(suite)
    ab.require(result.wasSuccessful() and not result.skipped,'native_four_unit_failed')
    cases=[]
    modes=(None,'saved-C1','timeout','truncated','invalid-json','usage','body-change','code-literal','cancel')
    for index,mode in enumerate(modes):
        folder=entry.prepare(ROOT,storage=stage,now=NOW);fake_grant(folder);calls=[];reads=[]
        def reader():reads.append('OWNED_READ');return KEY
        def post(endpoint,body,key):
            calls.append(copy.deepcopy(body))
            assert endpoint==entry.native.ENDPOINT and key==KEY
            n=len(calls)
            if mode=='saved-C1' and n==1:
                return (ROOT/'.runtime-cache/companion-ab-experiment/native-c1-e6ef4bd74d8a4976ae7fa00c8ae3ba16/response.http.bin').read_bytes()
            if n==2 and mode=='timeout':raise TimeoutError('OWNED_TIMEOUT')
            text=f'OWNED_FOUR_{n}\n\n```python\ndef owned_probe():\n    value = 1\n    return value\n```\n[表情: 自然]'
            if n==2 and mode=='body-change':text='OWNED\n\n\nCHANGED[表情: 自然]'
            if n==2 and mode=='code-literal':text='```text\n[表情: 自然]'
            raw=response(json.dumps(envelope(text),ensure_ascii=False))
            raw['candidates'][0]['content']['parts'].append(dict(thoughtSignature=f'OWNED_SIG_{index}_{n}'))
            if n==2 and mode=='truncated':raw['candidates'][0]['finishReason']='MAX_TOKENS'
            if n==2 and mode=='invalid-json':raw=response('bad-json')
            if n==2 and mode=='usage':raw['usageMetadata'].pop('thoughtsTokenCount')
            if n==1 and mode=='cancel':(folder/'CANCEL').write_text('OWNED_CANCEL')
            return json.dumps(raw,ensure_ascii=False).encode()
        session=entry.Session(ROOT,folder,transport=post,reader=reader,clock=lambda:NOW)
        outcome=await session.run(stage)
        expected=4 if mode in (None,'saved-C1') else 1 if mode=='cancel' else 2
        assert len(calls)==expected and len(reads)==1,(mode,outcome,len(calls),len(reads))
        assert outcome['state']==('completed_stop_for_review' if mode in (None,'saved-C1') else 'stopped_no_retry'),(mode,outcome)
        with unittest.TestCase().assertRaises(ab.Denied):await session.run(stage)
        assert len(calls)==expected and len(reads)==1
        review=ab.read_json(folder/'review/items.json');assert len(review)==4
        if mode in (None,'saved-C1'):
            host=ab.read_json(folder/'host.offline-or-live.json')
            assert [len(r['historyBefore']) for r in host]==[0,2,4,6]
            assert all(r['comparison']['policy']==display.POLICY for r in review)
            if mode=='saved-C1':
                source=ab.decode((folder/'response-C1.http.bin').read_bytes())
                assert calls[1]['contents'][1]==source['candidates'][0]['content']
                assert review[0]['rawReply'].endswith('[表情: 自然]')
                assert not review[0]['visibleReply'].endswith('[表情: 自然]')
        cases.append(dict(mode=mode,folder=str(folder),calls=len(calls),reads=len(reads),outcome=outcome))
    ab.write_new(stage/'native-four-verification.json',dict(unitTests=result.testsRun,cases=cases,
        realCalls=0,actualCredentialReads=0,firstFailurePreserved=True))
    print('native-four-verification:'+str(stage/'native-four-verification.json'),flush=True)
    return dict(state='completed',offlineOnly=True,realCalls=0,unitTests=result.testsRun,lifecycleCases=len(cases),stage=str(stage))
