"""Reuse the proven fake-transport guard cases against the new immutable matrix."""
import copy

from unittest.mock import patch

import companion_ab_experiment as ab
import companion_cross_topic_experiment as cross
import test_companion_small_trouble_experiment as previous_tests


class CrossTopicExperimentTests(previous_tests.SmallTroubleExperimentTests):
    def setUp(self):
        # Test dependency injection only. Production sender modules are unchanged.
        replace=patch.object(previous_tests,'experiment',cross)
        replace.start()
        self.addCleanup(replace.stop)
        super().setUp()

    def test_review_labels_hidden_mapping_and_exact_replication_counts(self):
        rows=ab.read_json(self.folder/'requests.actual.synthetic.json')
        items=ab.read_json(self.folder/'review/items.template.json')
        keys=ab.read_json(self.folder/'mapping/review-key.json')
        self.assertEqual({i['id'] for i in items},{k['id'] for k in keys})
        self.assertTrue(all(not ({'arm','replicate','baseRequestId','requestSHA256','requestFile'} & set(i)) for i in items))
        groups={(r['theme'],r['channel'],r['scene'],r['arm']) for r in rows}
        self.assertEqual(len(groups),24)
        self.assertEqual({r['replicate'] for r in rows},{1})
        self.assertTrue(all(i['response'] is None and i['status']=='not_run' for i in items))
        self.assertEqual(rows,cross.materials(previous_tests.ROOT))

    def test_failure_at_qq_stops_entire_batch_without_replacement_or_resume(self):
        self.authorize()
        def send(endpoint,payload,key):
            if 'response_format' not in payload:
                self.calls.append(copy.deepcopy(payload))
                raise TimeoutError('synthetic timeout')
            return self.sender(endpoint,payload,key)
        with self.assertRaisesRegex(ab.Denied,'request_unknown_batch_stopped_no_retry'):
            self.execute(transport=send)
        self.assertEqual(len(self.calls),3)
        with self.assertRaisesRegex(ab.Denied,'previous_unknown_no_resume'):self.execute()
        self.assertEqual(len(self.calls),3)
        events=[ab.decode(line) for line in (self.folder/'journal.jsonl').read_bytes().splitlines()]
        self.assertEqual(sum(e['kind']=='reserved' for e in events),3)
        self.assertEqual(sum(e['kind']=='completed' for e in events),2)

    def test_request_parameters_and_user_cannot_drift(self):
        self.authorize()
        original=ab.read_json(self.folder/'requests.actual.synthetic.json')
        for index in (0,2):
            for change in ('cap','thinking','user','history'):
                rows=copy.deepcopy(original)
                payload=rows[index]['request']
                if change=='cap':payload['max_tokens']=1536
                if change=='thinking':payload['thinking']={'type':'enabled'}
                if change=='user':payload['messages'][-1]['content']='changed current user'
                if change=='history':payload['messages'].insert(1,dict(role='assistant',content='invented history'))
                previous_tests.save(self.folder/'requests.actual.synthetic.json',rows)
                with self.assertRaises(ab.Denied):self.execute()
        self.assertEqual(self.reads,[])

    def test_frozen_matrix_cannot_use_old_authorization_or_rehashed_replacement(self):
        self.authorize()
        self.approval['planSHA256']='an-old-plan-hash'
        self.authorize()
        with self.assertRaisesRegex(ab.Denied,'approval_scope_mismatch'):self.execute()
        self.assertEqual(self.reads,[])

    def test_mapping_swap_is_rejected_even_if_local_plan_is_rehashed(self):
        self.authorize()
        keys=ab.read_json(self.folder/'mapping/review-key.json')
        keys[0]['arm']='E1' if keys[0]['arm']=='E0' else 'E0'
        previous_tests.save(self.folder/'mapping/review-key.json',keys)
        plan=copy.deepcopy(self.plan)
        plan['filesSHA256']['mapping/review-key.json']=ab.digest(keys)
        plan['planSHA256']=ab.digest({k:v for k,v in plan.items() if k!='planSHA256'})
        previous_tests.save(self.folder/'plan.json',plan)
        with self.assertRaisesRegex(ab.Denied,'cross_topic_request_or_mapping_changed'):self.execute()
        self.assertEqual(self.reads,[])
