"""Original outbox's shared owner policy: all files/transport are synthetic."""
import tempfile
import unittest
from pathlib import Path
from core.desktop_daily_delivery import Principal
from core import desktop_proactive_outbox as module

class SharedOutboxChecks(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.box=module.ProactiveOutbox(Path(self.temp.name)/'original-proactive.json',session_id='owned-one')
        self.p=Principal('local-user','p_12345678','desktop:local-user:persona:p_12345678');self.binding='a'*64
        self.now=1800000000.;self.day='2026-11-14'
        self.box.shared_setup(self.p,self.binding,qq_previously_enabled=True)
    def claim(self,**kw):
        args=dict(now=self.now,local_hour=12,day=self.day,desktop_present=True,qq_authorized=True)
        args.update(kw);return self.box.shared_claim(self.p,self.binding,**args)
    def finish(self,event,**kw):
        args=dict(now=self.now+1,worth=True,text='合成主动接话，不要求回应。');args.update(kw)
        return self.box.shared_finish(self.p,self.binding,event['event_id'],**args)
    def test_two_ticks_get_only_one_claim(self):
        one=self.claim();two=self.claim();self.assertEqual(one['status'],'reserved');self.assertEqual(two['status'],'inflight')
    def test_focus_preference_and_authorized_qq_only(self):
        self.assertEqual(self.claim()['destination'],'desktop')
        other=module.ProactiveOutbox(Path(self.temp.name)/'other.json');other.shared_setup(self.p,self.binding,qq_previously_enabled=True)
        self.assertEqual(other.shared_claim(self.p,self.binding,now=self.now,local_hour=12,day=self.day,desktop_present=False,qq_authorized=False)['status'],'suppressed')
        self.assertEqual(other.shared_claim(self.p,self.binding,now=self.now,local_hour=12,day=self.day,desktop_present=False,qq_authorized=True)['destination'],'qq_private')
    def test_recent_either_channel_activity_blocks_and_invalidates(self):
        one=self.claim();self.box.activity(self.p,now=self.now+1)
        self.assertFalse(self.box.shared_guard(self.p,self.binding,one['event_id'],now=self.now+2))
        self.assertEqual(self.finish(one)['status'],'discarded')
        self.assertEqual(self.claim(now=self.now+1700)['status'],'suppressed')
    def test_quiet_hours_and_no_visible_only_presence(self):
        self.assertEqual(self.claim(local_hour=23)['status'],'suppressed')
        self.assertEqual(self.claim(desktop_present=False,qq_authorized=False)['status'],'suppressed')
    def test_daily_two_and_three_hour_gap(self):
        for i in range(2):
            now=self.now+i*10800;one=self.claim(now=now)
            self.finish(one,now=now+1)
            self.box.shared_settle(self.p,self.binding,one['event_id'],now=now+2,status='presented')
            self.assertEqual(self.claim(now=now+10799)['status'],'cooldown_or_changed')
        self.assertEqual(self.claim(now=self.now+21600)['status'],'suppressed')
    def test_unknown_does_not_reroute_or_retry_old_event(self):
        one=self.claim(desktop_present=False);self.finish(one)
        self.box.shared_settle(self.p,self.binding,one['event_id'],now=self.now+2,status='unknown')
        self.assertEqual(self.finish(one)['status'],'unknown')
        self.assertEqual(self.claim(desktop_present=True,now=self.now+30)['status'],'cooldown_or_changed')
    def test_restart_drops_unsent_conversation_never_replays(self):
        one=self.claim();self.finish(one)
        restarted=module.ProactiveOutbox(self.box.path,session_id='owned-two')
        self.assertEqual(restarted.shared_pending(self.p,self.binding,now=self.now+2,local_hour=12,desktop_present=True),[])
        # shared_pending itself must not treat a foreign session as delivered.
        self.assertEqual(restarted.shared_guard(self.p,self.binding,one['event_id'],now=self.now+2),False)
    def test_late_generation_is_discarded(self):
        one=self.claim();self.assertEqual(self.finish(one,now=self.now+121)['status'],'discarded')
    def test_model_can_decide_nothing_worth_saying(self):
        one=self.claim();self.assertEqual(self.finish(one,worth=False,text=None)['status'],'declined')
        self.assertEqual(self.box.shared_pending(self.p,self.binding,now=self.now+2,local_hour=12,desktop_present=True),[])
    def test_binding_role_and_state_transitions_are_not_claimed_by_model(self):
        one=self.claim()
        self.assertEqual(self.box.shared_setup(self.p,'b'*64)['status'],'binding_changed')
        self.assertEqual(self.box.shared_settle(self.p,self.binding,one['event_id'],now=self.now+1,status='delivered')['status'],'not_ready')
        with self.assertRaises(ValueError):self.finish(one,worth='true')
    def test_unfocused_pending_is_discarded_without_qq_fallback(self):
        one=self.claim();self.finish(one)
        self.assertEqual(self.box.shared_pending(self.p,self.binding,now=self.now+2,local_hour=12,desktop_present=False),[])
        self.assertFalse(self.box.shared_guard(self.p,self.binding,one['event_id'],now=self.now+2))
    def test_expired_unsent_event_does_not_block_all_future_events(self):
        one=self.claim();self.finish(one)
        later=self.claim(now=self.now+10800)
        self.assertEqual(later['status'],'reserved')
        self.assertNotEqual(later['event_id'],one['event_id'])
        stored=module.jsonstore.load(self.box.path,{})
        log=stored['scopes'][self.p.key()]['shared']['events']
        self.assertEqual(log[0]['status'],'expired')
    def test_original_policy_operation_adjusts_only_owner_and_validates(self):
        policy={'quiet_start':21,'quiet_end':9,'cooldown':14400,'idle':2400,'max_per_day':3}
        self.box.shared_configure(self.p,self.binding,enabled=True,policy=policy)
        state=self.box.shared_policy(self.p,self.binding)
        self.assertEqual({k:state[k] for k in policy},policy)
        with self.assertRaises(ValueError):
            self.box.shared_configure(self.p,self.binding,enabled=True,policy={**policy,'cooldown':3600})
        self.assertEqual({k:self.box.shared_policy(self.p,self.binding)[k] for k in policy},policy)
