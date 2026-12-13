"""Synthetic partial export keeps all missing slots, visible text and separate mapping."""
import copy
import json
from pathlib import Path
import unittest
import uuid

import companion_ab_experiment as ab
import companion_scale_budget as budget
import companion_scale_entry as entry
import companion_scale_export as report
import companion_scale_materials as material
from test_companion_scale_entry import response,KEY

ROOT=None
OWNED_ROOT=None


class ScaleExportTests(unittest.TestCase):
    def test_partial_results_missing_and_mapping_are_preserved_without_sending(self):
        parent=Path(OWNED_ROOT)/uuid.uuid4().hex;parent.mkdir();folder=parent/'run'
        plan=entry.prepare(ROOT,folder)
        templates=ab.read_json(Path(ROOT)/material.MATERIAL/'templates.frozen.json',8_000_000)
        ledger=budget.Ledger(folder,plan['jobs'],plan['pilotIds'],plan['planSHA256'],
            clock=lambda:material.START+1,fixture=True)
        for n,job in enumerate(plan['jobs'][:3]):
            request,history,previous=entry.request_for(folder,job,templates,ledger)
            name=ab.digest(job['id'])[:32]
            ab.write_new(folder/'requests'/(name+'.json'),request)
            ledger.reserve(job,ab.digest(request),previous)
            with ledger.post_admission(job):pass
            if n<2:
                result=entry.audit(response(request),job['mode'],KEY)
                result.update(requestSHA256=ab.digest(request),latencySeconds=n+1.25)
                ab.write_new(folder/'responses'/(name+'.json'),result)
            if n==0:
                sha=entry.commit_history(folder,job,history,request,result);ledger.success(job,result,sha)
            else:
                ledger.fail(job,'fixture_failure')
                break
        ledger.finish()
        before=(folder/'journal.jsonl').read_bytes()
        metrics=report.export(ROOT,folder)
        self.assertEqual((metrics['attempts'],metrics['completed'],metrics['unknown'],metrics['notAttempted']),(2,1,1,1150))
        self.assertEqual(metrics['heldUnknownCNY'],'2.359296')
        output=folder/'export-v1';items=ab.read_json(output/'review/items.json',8_000_000)
        mapping=ab.read_json(output/'mapping.private.json',8_000_000)
        revealed=ab.read_json(output/'revealed.full.json',8_000_000)
        self.assertEqual((len(items),len(mapping),len(revealed)),(432,432,1152))
        rows=[r for item in items for r in item['turns']]
        self.assertEqual(sum(r['status']=='not_attempted' for r in rows),1150)
        self.assertEqual(sum(r['status']=='received_not_committed' for r in rows),1)
        self.assertEqual(sum(r['status']=='completed' for r in rows),1)
        for item in items:
            self.assertNotIn('condition',item);self.assertNotIn('sendOrder',item)
            for row in item['turns']:self.assertNotIn('job',row)
        completed=next(r for r in rows if r['status']=='completed')
        self.assertEqual(completed['completeVisibleOutput'],'FIXTURE ONLY\n    raw code\n\nend')
        self.assertEqual((folder/'journal.jsonl').read_bytes(),before)
        saved=json.dumps(items)
        self.assertNotIn(KEY,saved);self.assertNotIn('PRIVATE_FIXTURE_REASONING',saved)
        self.assertTrue(all(r['assessment'] is None for r in rows))
        self.assertEqual(report.percentile([1,2,3,4],.5),2.5)
        self.assertFalse(metrics['futureCallsAuthorized'])

    def test_export_rejects_unfinished_ledger(self):
        parent=Path(OWNED_ROOT)/uuid.uuid4().hex;parent.mkdir();folder=parent/'run'
        plan=entry.prepare(ROOT,folder)
        ledger=budget.Ledger(folder,plan['jobs'],plan['pilotIds'],plan['planSHA256'],
            clock=lambda:material.START+1,fixture=True)
        ledger.reserve(copy.deepcopy(plan['jobs'][0]),'r','h')
        with self.assertRaisesRegex(ab.Denied,'export_only_after_drain'):
            report.export(ROOT,folder)
        self.assertFalse((folder/'export-v1').exists())
