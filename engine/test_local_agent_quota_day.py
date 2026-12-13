"""Actual owned v2 files + read-only day-rule counterexamples; no real usage."""
import copy
from datetime import date,timedelta
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from core import local_agent_quota_day as day
from core import local_agent_append_ledger as append
from core.local_agent_crash_store import CONTRACT,open_crash_store
from test_local_agent_append_ledger import Ports

ROOT=Path(__file__).resolve().parent.parent
BASE=dict(domainId='d'*48,epoch=1,day='2026-10-30',limit=100,cutoverDay='2026-10-30',cutoverId='c'*48,initialUsed=0)


class DayTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='quota-day-owned-',dir=ROOT/'.runtime-cache')
        self.addCleanup(self.temp.cleanup);self.stores=[];self.addCleanup(self.close_all);self.n=0

    def close_all(self):
        for s in reversed(self.stores):s.close()

    def store(self,day_value='2026-10-30',**changes):
        self.n+=1;binding=dict(domainId='d'*48,epoch=1,usageDay=day_value,configuredLimit=100,initialUsed=0,revision=CONTRACT)|changes
        s=open_crash_store(enabled=True,contract=CONTRACT,host_path=Path(self.temp.name)/f'{self.n}.bin',binding=binding,mode='create',clock=lambda:10.)
        self.stores.append(s);return s

    def assess(self,*stores,policy=None,request=None):
        return day.assess_quota_day(enabled=True,policy=dict(BASE) if policy is None else policy,
            ledgers=tuple(s.ledger for s in stores),request=request)

    def reserve(self,s,number=1,**change):
        return s.ledger.reserve(**(dict(parent_id='a'*48,attempt_id=f'{number:048x}',participant='local_candidate',
            input_bound=20,output_cap=40,expires_at_ms=s.now_ms()+10000,request_hash='b'*64)|change))

    def settle(self,s,t,number=1):
        s.ledger.dispatch(t);return s.ledger.settle(t,request_hash='b'*64,usage_day=s._binding['usageDay'],
            receipt_id=f'{number:064x}',prompt_tokens=10,completion_tokens=5,total_tokens=15)

    def test_disabled_and_strict_enable_do_not_touch_sources(self):
        self.assertIsNone(day.assess_quota_day(policy=object(),ledgers=object(),request=object()))
        for flag in (0,1,None,'true'):
            with self.assertRaises(day.QuotaDayError):day.assess_quota_day(enabled=flag)

    def test_policy_requires_explicit_baseline_cutover_identity_day_and_limit(self):
        changes=[dict(initialUsed=None),dict(initialUsed=True),dict(limit=True),dict(epoch=True),dict(cutoverId='bad'),
            dict(day='2026-02-30'),dict(day='2026-10-29'),dict(cutoverDay='2026-10-31'),dict(domainId='x'),dict(limit=-1)]
        for change in changes:
            with self.subTest(change=change),self.assertRaisesRegex(day.QuotaDayError,'policy_invalid'):
                self.assess(policy=BASE|change)
        with self.assertRaises(day.QuotaDayError):self.assess(policy={k:v for k,v in BASE.items() if k!='initialUsed'})

    def test_missing_current_day_never_means_zero_consumption(self):
        r=self.assess(policy=BASE|dict(initialUsed=17))
        self.assertEqual(r['state'],'current_day_missing');self.assertIsNone(r['observedUsed'])
        self.assertIsNone(r['remainingTokens']);self.assertEqual(r['initialUsedRequired'],17)

    def test_actual_genesis_baseline_is_counted_without_double_charging(self):
        s=self.store(initialUsed=17);t=self.reserve(s);self.settle(s,t)
        r=self.assess(s,policy=BASE|dict(initialUsed=17))
        self.assertEqual((r['observedUsed'],r['remainingTokens']),(32,68))
        self.assertEqual(r['scope'],'managed_since_explicit_cutover');self.assertFalse(r['wholeDayAccountUsageVerified'])

    def test_zero_is_explicit_unlimited_not_zero_budget_or_free_usage(self):
        s=self.store(configuredLimit=0);t=self.reserve(s);self.settle(s,t)
        r=self.assess(s,policy=BASE|dict(limit=0))
        self.assertEqual(r['observedUsed'],15);self.assertIsNone(r['remainingTokens'])
        self.assertEqual(r['state'],'observed_candidate_ready')

    def test_current_day_holds_reduce_remaining_and_bound_is_not_a_permit(self):
        s=self.store();self.reserve(s)
        r=self.assess(s,request=dict(inputBound=39,outputCap=1));self.assertEqual((r['observedHeld'],r['remainingTokens']),(60,40))
        self.assertEqual(r['state'],'observed_candidate_ready');self.assertFalse(r['runtimeAdmissionAllowed'])
        self.assertEqual(self.assess(s,request=dict(inputBound=40,outputCap=1))['state'],'day_exhausted')

    def test_day_exhausted_and_initial_above_limit_never_become_available(self):
        s=self.store(initialUsed=100);r=self.assess(s,policy=BASE|dict(initialUsed=100))
        self.assertEqual((r['state'],r['remainingTokens']),('day_exhausted',0))
        more=self.store(initialUsed=101)
        self.assertEqual(self.assess(more,policy=BASE|dict(initialUsed=101))['state'],'day_exhausted')

    def test_unknown_current_and_old_day_never_refunded(self):
        old=self.store();t=self.reserve(old);old.ledger.dispatch(t)
        self.assertEqual(self.assess(old)['state'],'unknown_usage')
        new=self.store('2026-10-31');p=BASE|dict(day='2026-10-31')
        r=self.assess(old,new,policy=p);self.assertEqual(r['state'],'unknown_usage');self.assertIsNone(r['remainingTokens'])
        self.assertEqual(r['days'][0]['held'],60)

    def test_old_reserved_hold_also_blocks_rollover_instead_of_implicit_cancel(self):
        old=self.store();self.reserve(old);new=self.store('2026-10-31')
        self.assertEqual(self.assess(old,new,policy=BASE|dict(day='2026-10-31'))['state'],'old_day_hold')
        self.assertEqual(old.ledger.snapshot()['reservedTokens'],60)

    def test_clean_contiguous_days_observe_new_day_without_carrying_old_charge_twice(self):
        old=self.store();t=self.reserve(old);self.settle(old,t)
        new=self.store('2026-10-31');t=self.reserve(new,2);self.settle(new,t,2)
        r=self.assess(new,old,policy=BASE|dict(day='2026-10-31'))
        self.assertEqual((r['state'],r['observedUsed'],r['remainingTokens']),('observed_candidate_ready',15,85))
        self.assertEqual([s['used'] for s in r['days']],[15,15]);self.assertFalse(r['automaticRolloverImplemented'])

    def test_duplicate_attempt_and_receipt_across_days_are_detected(self):
        old=self.store();t=self.reserve(old);self.settle(old,t)
        new=self.store('2026-10-31');t=self.reserve(new);self.settle(new,t,2)
        self.assertEqual(self.assess(old,new,policy=BASE|dict(day='2026-10-31'))['state'],'attempt_reused_across_days')
        other=self.store('2026-10-31');t=self.reserve(other,2);self.settle(other,t)
        self.assertEqual(self.assess(old,other,policy=BASE|dict(day='2026-10-31'))['state'],'receipt_reused_across_days')

    def test_history_gap_and_absent_cutover_day_are_not_complete_inventory(self):
        current=self.store('2026-11-01');p=BASE|dict(day='2026-11-01')
        self.assertEqual(self.assess(current,policy=p)['state'],'history_gap')
        old=self.store()
        self.assertEqual(self.assess(old,current,policy=p)['state'],'history_gap')

    def test_pool_epoch_limit_baseline_future_day_and_duplicate_day_refused(self):
        for binding,state in [(dict(domainId='e'*48),'pool_mismatch'),(dict(epoch=2),'policy_transition_unproven'),
            (dict(configuredLimit=101),'policy_transition_unproven'),(dict(initialUsed=1),'baseline_mismatch')]:
            self.assertEqual(self.assess(self.store(**binding))['state'],state)
        self.assertEqual(self.assess(self.store('2026-10-31'))['state'],'day_range_mismatch')
        self.assertEqual(self.assess(self.store(),self.store())['state'],'duplicate_day')

    def test_request_and_ledger_shape_reject_json_copies_bool_numbers_and_excess_sources(self):
        s=self.store()
        for request in ({},dict(inputBound=True,outputCap=1),dict(inputBound=0,outputCap=True),dict(inputBound=0,outputCap=32769)):
            with self.assertRaises(day.QuotaDayError):self.assess(s,request=request)
        for sources in ([s.ledger],(s.ledger,s.ledger),tuple(object() for _ in range(33))):
            with self.assertRaises(day.QuotaDayError):day.assess_quota_day(enabled=True,policy=dict(BASE),ledgers=sources)
        with self.assertRaisesRegex(day.QuotaDayError,'source_unproven'):
            day.assess_quota_day(enabled=True,policy=dict(BASE),ledgers=(copy.deepcopy(s.ledger.snapshot()),))

    def test_read_only_assessment_preserves_file_head_and_never_calls_commit(self):
        s=self.store();t=self.reserve(s);self.settle(s,t);raw=s._read();before=s.ledger.snapshot()
        with patch.object(s.ledger,'_commit',side_effect=AssertionError('unexpected write')):
            first=self.assess(s);first['days'][0]['used']=999;second=self.assess(s)
        self.assertEqual(second['observedUsed'],15);self.assertEqual(s._read(),raw);self.assertEqual(s.ledger.snapshot(),before)

    def test_closed_or_changed_source_does_not_return_plausible_balance(self):
        s=self.store();ledger=s.ledger;s.close()
        with self.assertRaisesRegex(day.QuotaDayError,'source_unproven'):
            day.assess_quota_day(enabled=True,policy=dict(BASE),ledgers=(ledger,))

    def test_cross_source_callback_mutating_earlier_head_is_refused(self):
        first=self.store();second=self.store('2026-10-31');original=second.ledger._policy
        def changed():
            first.ledger._data+=b'x'
            return original()
        with patch.object(second.ledger,'_policy',side_effect=changed):
            with self.assertRaisesRegex(day.QuotaDayError,'source_unproven'):
                self.assess(first,second,policy=BASE|dict(day='2026-10-31'))

    def test_request_is_captured_before_original_source_callbacks(self):
        s=self.store();self.reserve(s);request=dict(inputBound=40,outputCap=1);original=s.ledger._policy
        def change():request['inputBound']=0;return original()
        with patch.object(s.ledger,'_policy',side_effect=change):
            self.assertEqual(self.assess(s,request=request)['state'],'day_exhausted')

    def test_cold_recovered_unknown_and_initial_balance_keep_original_day(self):
        s=self.store(initialUsed=17);t=self.reserve(s);s.ledger.dispatch(t);path=s._path;s.close()
        recovered=open_crash_store(enabled=True,contract=CONTRACT,host_path=path,binding=s._binding,clock=lambda:0.)
        self.stores.append(recovered)
        r=self.assess(recovered,policy=BASE|dict(initialUsed=17))
        self.assertEqual((r['state'],r['observedUsed'],r['observedHeld']),('unknown_usage',17,60))
        self.assertEqual(r['days'][0]['day'],'2026-10-30')

    def test_every_output_keeps_inventory_and_runtime_authority_false(self):
        s=self.store();r=self.assess(s)
        for key in ('runtimeAdmissionAllowed','productionReady','inventoryComplete','wholeDayAccountUsageVerified',
                    'antiRollbackGuaranteed','persistentDayIndexImplemented','automaticRolloverImplemented'):
            self.assertIs(r[key],False);self.assertIs(day.contract_status()[key],False)

    def test_original_attempt_capacity_requires_preserving_archive_not_new_empty_pool(self):
        s=self.store()
        for i in range(64):
            t=self.reserve(s,i,input_bound=0,output_cap=1);s.ledger.cancel(t)
        raw=s._read();r=self.assess(s)
        self.assertEqual(r['state'],'capacity_blocked');self.assertIn('preserve_attempt_receipt_dedup',r['archiveRequirements'])
        self.assertEqual(s._read(),raw);self.assertFalse(r['automaticRolloverImplemented'])

    def test_three_future_frames_and_byte_headroom_are_required_before_observing_ready(self):
        s=self.store();self.assertEqual(self.assess(s)['requiredFramesForOneAttempt'],3)
        with patch.object(day,'MAX_RECORDS',3):self.assertEqual(self.assess(s)['state'],'capacity_blocked')
        with patch.object(day,'MAX_BYTES',len(s._read())+3*(append.MAX_FRAME+36)-1):
            self.assertEqual(self.assess(s)['state'],'capacity_blocked')
        with patch.object(day,'MAX_RECORDS',4):self.assertEqual(self.assess(s)['state'],'observed_candidate_ready')

    def test_long_history_requires_bounded_archive_source_not_unbounded_scan(self):
        s=self.store();r=self.assess(s,policy=BASE|dict(day='2026-12-01'))
        self.assertEqual(r['state'],'history_archive_required');self.assertIsNone(r['remainingTokens'])
        self.assertFalse(r['inventoryComplete'])

    def test_full_32_day_boundary_and_33rd_day_never_auto_rotates(self):
        sources=[self.store((date(2026,10,30)+timedelta(days=i)).isoformat()) for i in range(32)]
        self.assertEqual(self.assess(*sources,policy=BASE|dict(day='2026-11-30'))['state'],'observed_candidate_ready')
        self.assertEqual(self.assess(*sources,policy=BASE|dict(day='2026-12-01'))['state'],'history_archive_required')

    def test_v1_and_nonweak_original_v2_are_not_rebranded(self):
        for settlement in (False,True):
            p=Ports();g=append.open_append_ledger(enabled=True,settlement_enabled=settlement,**p.args())
            try:
                with self.assertRaisesRegex(day.QuotaDayError,'source_unproven'):
                    day.assess_quota_day(enabled=True,policy=dict(BASE),ledgers=(g,))
            finally:g.close()
