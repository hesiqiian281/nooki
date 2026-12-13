import json
import os
from unittest.mock import patch
from test_desktop_memory_natural import NaturalMemoryApiTests
from core import r26_capability_host as host

class CapabilityPipelineTests(NaturalMemoryApiTests):
    def setUp(self):
        super().setUp()
        self.stack.enter_context(patch.dict(os.environ,{'WHALE_R26_CAPABILITIES':'1'}))
        self.stack.enter_context(patch.object(host,'_instances',{}))
    async def test_reminder_marker_inside_existing_memory_envelope_is_confirm_only(self):
        marker='<whale_action>'+json.dumps({'tool':'reminder.create','args':{'when':'明天7:00','text':'上课'}},ensure_ascii=False)+'</whale_action>'
        raw=json.dumps({'version':1,'reply':'好的'+marker,'memory':{'intent':'none'}},ensure_ascii=False)
        result=await self.send('明天7:00提醒我上课',raw=raw)
        self.assertEqual(result['capability']['status'],'pending')
        self.assertNotIn('whale_action',result['text'])
        self.generated.assert_awaited_once()
        self.assertIn('whale_action',self.last_request.system)
        self.assertEqual(host.get_host().inbox.list_reminders(host.principal(self.identity)),[])
    async def test_malformed_action_never_leaks_or_auto_repairs(self):
        raw=json.dumps({'version':1,'reply':'<whale_action>SECRET broken</whale_action>','memory':{'intent':'none'}})
        result=await self.send('看看提醒',raw=raw)
        self.assertEqual(result['capability']['status'],'failed')
        self.assertNotIn('SECRET',result['text'])
        self.generated.assert_awaited_once()
