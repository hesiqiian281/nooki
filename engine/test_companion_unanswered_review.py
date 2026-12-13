"""Pure frozen-request checks; run under the existing controlled-review guard."""
import copy
import json
from pathlib import Path
import tempfile
import unittest

import companion_unanswered_review as review

ROOT = Path(__file__).resolve().parents[1]


class UnansweredReviewTests(unittest.TestCase):
    def setUp(self):
        self.binding=review.load(ROOT)

    def test_baseline_is_exact_actual_qq_request_with_verified_failed_prefix(self):
        self.assertEqual(review.digest(self.binding['request']),review.BASE_REQUEST_SHA)
        self.assertEqual(len(self.binding['history']),3)
        self.assertTrue(self.binding['history'][-1]['content'].startswith('OFFLINE_'))
        self.assertNotIn('thinking',self.binding['request'])
        self.assertNotIn('response_format',self.binding['request'])

    def test_only_first_failed_source_index_line_changes(self):
        before=copy.deepcopy(self.binding)
        base,marked=review.pair(self.binding)
        result=review.validate(self.binding,base,marked)
        self.assertEqual(result['onlyChangedPath'],'messages[0].content')
        self.assertEqual(marked['messages'][0]['content'].replace(review.STATUS,'',1),base['messages'][0]['content'])
        self.assertEqual(base['messages'][1:],marked['messages'][1:])
        self.assertEqual(self.binding,before)

    def test_off_factor_changes_and_wrong_failure_lifecycle_are_rejected(self):
        base,marked=review.pair(self.binding)
        mutations=[lambda q:q.update(thinking={'type':'disabled'}),lambda q:q.update(max_tokens=1536),
            lambda q:q.update(model='another-model'),lambda q:q.update(top_p=.9),lambda q:q.pop('presence_penalty'),
            lambda q:q.update(tools=[]),lambda q:q.update(response_format={'type':'json_object'}),
            lambda q:q['messages'][-1].update(content='changed user'),lambda q:q['messages'].pop(1),
            lambda q:q['messages'][1].update(role='assistant'),lambda q:q['messages'][3].update(content='ideal reply'),
            lambda q:q['messages'][0].update(content=q['messages'][0]['content']+'\n不得补答旧话题'),
            lambda q:q['messages'][0].update(content=q['messages'][0]['content'].replace(review.STATUS,review.STATUS*2)),
            lambda q:q['messages'][0].update(content=q['messages'][0]['content'].replace('2. 用户；','2. 用户；'+review.STATUS))]
        for mutation in mutations:
            altered=copy.deepcopy(marked);mutation(altered)
            with self.assertRaises(ValueError):review.validate(self.binding,base,altered)
        altered=copy.deepcopy(base);altered['temperature']=.5
        with self.assertRaises(ValueError):review.validate(self.binding,altered,marked)
        for change in [lambda s:s[0].update(fail=False),lambda s:s[0].update(failureStatus=400),
                       lambda s:s[0]['historyAfter'][review.QQ].append({'role':'assistant','content':'not actually replied'}),
                       lambda s:s[1].update(historyBefore={}),lambda s:s[2]['historyBefore'][review.QQ][0].update(ts=0)]:
            sequence=copy.deepcopy(self.binding['sequence']);change(sequence)
            with self.assertRaises(ValueError):review.verify_sequence(sequence)

    def test_artifacts_remain_unsendable_and_real_prefix_pending(self):
        with tempfile.TemporaryDirectory() as owned:
            folder=Path(owned)/'materials'
            result=review.write_materials(folder,self.binding)
            read=lambda n:json.loads((folder/n).read_text(encoding='utf-8'))
            self.assertEqual(result,review.validate(self.binding,read('requests/U0.json'),read('requests/U1.json')))
            future=read('future-prefix.pending.json')
            self.assertFalse(future['authorized']);self.assertFalse(future['sendable'])
            self.assertIsNone(future['commonActualPresenceReply']);self.assertIsNone(future['finalRealRequests'])
            self.assertFalse(read('conditions.json')['readyForNaturalnessEvaluation'])
            self.assertTrue(all(i['rawOutput'] is None for i in read('review/pending.json')['items']))
            self.assertFalse(any((folder/n).exists() for n in ('approval.json','plan.json','journal.jsonl','started.json')))
            for name,h in read('manifest.json').items():self.assertEqual(review.sha(folder/name),h)
            repeated=Path(owned)/'repeated'
            review.write_materials(repeated,self.binding)
            self.assertEqual(json.loads((repeated/'manifest.json').read_text(encoding='utf-8')),read('manifest.json'))
            with self.assertRaises(ValueError):review.write_materials(folder,self.binding)
