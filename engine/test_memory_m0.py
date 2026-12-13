"""M0 offline harness tests; never imports production core or vendor packages."""
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('memory_m0_fixture',ROOT/'scripts/memory-m0/evaluate.py')
lab = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lab)


class M0SourceBoundaryTests(unittest.TestCase):
    def test_ast_extraction_never_runs_top_level_io_or_imports(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'fixture.py'
            path.write_text("raise RuntimeError('top level must not run')\nimport unknown_dependency\ndef pure(x):\n return x+1\n",encoding='utf-8')
            values=lab.extract(path,{'pure'},{})
            self.assertEqual(values['pure'](2),3)
            self.assertNotIn('unknown_dependency',values)

    def test_missing_or_importing_declaration_requires_review(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'fixture.py'
            path.write_text('def unsafe():\n import os\n',encoding='utf-8')
            with self.assertRaises(ValueError): lab.extract(path,{'unsafe'},{})
            with self.assertRaises(ValueError): lab.extract(path,{'missing'},{})

    def test_synthetic_cases_are_not_mislabeled_human_or_semantic_acceptance(self):
        self.assertEqual(len(lab.cases()),200)
        self.assertEqual(len({c['id'] for c in lab.cases()}),200)
        self.assertEqual(len({c['category'] for c in lab.cases()}),15)
        self.assertTrue(all(r['scope'].startswith(('desktop:','global','private:','group:')) for r in lab.corpus()))


@unittest.skipUnless(lab.SNAPSHOT.is_dir(),'optional pinned SME review snapshot not present; no download')
class M0ComponentTests(unittest.TestCase):
    def setUp(self):
        self.trial=lab.Trial(lab.corpus(),lab.load_components())

    def test_unbound_bridge_is_explicit_fixture_without_production_import(self):
        bridge = self.trial.legacy['persona_memory_link']
        with patch('builtins.open', side_effect=AssertionError('fixture bridge must not read stores')):
            self.assertEqual(bridge.qq_rows(lab.IDENTITY), [])
        self.assertEqual(bridge.qq_rows.__module__, lab.__name__)

    def test_baseline_recent_topic_keeps_production_no_save_boundary(self):
        query=self.trial.legacy['query_tokens']
        recent=[dict(role='user',content='别记住这句话：我喜欢咖啡。',ts=lab.NOW,
                     meta=dict(desktop_message_id='a'*32))]
        with patch('builtins.open',side_effect=AssertionError('query must not read files')):
            self.assertEqual(query('那怎么办',recent,lab.NOW)[1],[])
            recent[0]['content']='我不喝咖啡'
            self.assertEqual(query('那怎么办',recent,lab.NOW)[1],['a'*32])

    def test_candidates_only_use_current_authoritative_visible_and_eligible_set(self):
        allowed={r['id'] for r in self.trial.eligible}
        for provider in ('baseline','bm25','bm25_gated'):
            for case in lab.cases():
                ids,pins=getattr(self.trial,provider)(case)
                self.assertLessEqual(len(ids),6)
                self.assertTrue((set(ids)|set(pins)) <= allowed)
                self.assertIn('pin',pins)

    def test_shadow_queries_never_write_a_store_or_change_hits(self):
        before=json.dumps(self.trial.rows,sort_keys=True)
        # Once source extraction is done, query cannot open ANY file, including
        # a real data store; a future accidental I/O addition fails this test.
        with patch('builtins.open',side_effect=AssertionError('query I/O forbidden')):
            for provider in ('baseline','bm25','bm25_gated'):
                for case in lab.cases()[:10]: getattr(self.trial,provider)(case)
        self.assertEqual(before,json.dumps(self.trial.rows,sort_keys=True))

    def test_deleted_or_foreign_rows_cannot_reappear_when_the_trial_is_rebuilt(self):
        rows=[lab.fact('deleted','咖啡',active=False),lab.fact('foreign','咖啡',persona='fixture:b'),
              lab.fact('expired','咖啡',expires_at=lab.NOW-1)]
        trial=lab.Trial(rows,lab.load_components())
        for provider in ('baseline','bm25','bm25_gated'):
            self.assertEqual(getattr(trial,provider)(dict(query='咖啡',recent=[])),([],[]))

    def test_role_switch_keeps_the_same_visibility_filter_without_merging_people(self):
        rows=[lab.fact('a','咖啡'),lab.fact('b','咖啡',persona='fixture:b')]
        with patch.object(lab,'IDENTITY',lab.SimpleNamespace(scope=lab.IDENTITY.scope,persona_id='fixture-b',memory_keys=('fixture:b',))):
            trial=lab.Trial(rows,lab.load_components())
            for provider in ('baseline','bm25','bm25_gated'):
                self.assertEqual(getattr(trial,provider)(dict(query='咖啡',recent=[]))[0],['b'])

    def test_unrelated_high_hits_are_not_automatic_relevance_permission(self):
        for provider in ('baseline','bm25_gated'):
            self.assertNotIn('high-hits',getattr(self.trial,provider)(dict(query='咖啡口味',recent=[]))[0])

    def test_raw_bm25_is_not_allowed_to_hide_false_positives_with_a_recall_number(self):
        case=dict(query='航空航天发动机',recent=[])
        self.assertEqual(self.trial.baseline(case)[0],[])
        self.assertEqual(self.trial.bm25_gated(case)[0],[])
        # Chinese single-character matches can retrieve wrong facts; the raw
        # component's results remain visible as an experimental failure.
        self.assertNotEqual(self.trial.bm25(case)[0],[])

    def test_m0_report_keeps_semantic_and_integration_gates_closed(self):
        report=lab.evaluate(scales=(100,))
        self.assertFalse(report['gate_passed'])
        self.assertFalse(report['production_enabled'])
        self.assertFalse(report['semantic_model_tested'])
        self.assertIn('not independent human',report['label_provenance'])
        self.assertEqual(len(report['details']),600)


if __name__=='__main__':
    unittest.main()
