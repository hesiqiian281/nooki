"""R45 actual host seams; synthetic identities, clock, model and sender only."""
from unittest.mock import patch
from test_shared_proactive_runtime import SharedRuntimeChecks
from core import config

class R46ProactiveChecks(SharedRuntimeChecks):
    async def test_shared_owner_ignores_legacy_quiet_and_idle_but_not_own_policy(self):
        self.focus()
        with patch.object(self.plugin,'_quiet_now',lambda:True), patch.object(config,'PROACTIVE_SKIP_AFTER_CHAT_MIN',1440), patch.object(self.plugin.dialog,'last_active',lambda *args:self.now-1900):
            self.assertFalse(self.plugin._allowed('user','12345678'))
            self.assertTrue(self.plugin._allowed('user','12345678',shared=True))
            self.assertEqual((await self.host.tick(self.identity))['status'],'queued')
        self.assertEqual(len(self.posts),1)
        self.bot.send_private_msg.assert_not_awaited()

    async def test_shared_quiet_is_the_effective_single_rule(self):
        self.focus();self.now+=11*3600
        self.host.update_view(self.identity,2,True,False,focused=True)
        self.assertEqual(self.host.status(self.identity)['policy']['diagnostics']['reason'],'quiet_hours')
        self.assertEqual((await self.host.tick(self.identity))['reason'],'quiet_hours')
        self.assertEqual(self.posts,[])

    async def test_schedule_and_global_budget_remain_host_restrictions(self):
        self.focus()
        with patch.object(self.plugin.schedule,'is_busy',lambda s:True):
            self.assertEqual((await self.host.tick(self.identity))['reason'],'schedule_busy')
        from core import usage
        with patch.object(usage,'over_budget',lambda:True):
            self.assertEqual((await self.host.tick(self.identity))['reason'],'global_budget')
        self.assertEqual(self.posts,[])

    async def test_diagnostics_distinguish_presence_disconnect_and_recent_chat(self):
        self.focus(False)
        with patch.object(self.plugin,'get_bots',lambda:{}):
            d=self.host.status(self.identity)['policy']['diagnostics']
            self.assertEqual((d['reason'],d['desktopState'],d['qqState']),('no_destination','unfocused','disconnected'))
        self.host.activity(self.identity)
        self.assertEqual(self.host.status(self.identity)['policy']['diagnostics']['reason'],'recent_chat')
        self.assertEqual(self.posts,[])

    async def test_decline_and_cooldown_have_real_prior_event_status(self):
        self.focus()
        from unittest.mock import AsyncMock
        with patch.object(self.plugin,'_compose',AsyncMock(return_value={'worth':False,'text':None})):
            self.assertEqual((await self.host.tick(self.identity))['status'],'declined')
        d=self.host.status(self.identity)['policy']['diagnostics']
        self.assertEqual(d['lastEvent']['status'],'declined')
        self.assertEqual(d['reason'],'cooldown')
        self.assertEqual(self.posts,[])

    async def test_late_quiet_transition_cannot_send(self):
        self.focus(False)
        async def after_post():self.now+=11*3600
        self.during_post=after_post
        self.assertEqual((await self.host.tick(self.identity))['status'],'discarded')
        self.bot.send_private_msg.assert_not_awaited()
        self.assertEqual(len(self.posts),1)

    def test_policy_read_preserves_old_qq_values_and_has_no_content(self):
        before=dict(self.plugin._data)
        d=self.host.status(self.identity)['policy']['diagnostics']
        self.assertEqual(self.plugin._data,before)
        self.assertEqual(set(d),{'reason','checkedAt','nextAt','todayCount','lastEvent','qqState','desktopState'})
        self.assertIsNone(d['lastEvent'])
