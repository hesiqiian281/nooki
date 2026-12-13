import json
import os
from unittest.mock import Mock, patch
from test_desktop_memory_natural import NaturalMemoryApiTests
from core import r27_daily_host, memes


class ActivityPipelineTests(NaturalMemoryApiTests):
    def setUp(self):
        super().setUp()
        self.stack.enter_context(patch.object(memes, "_roots", return_value=[]))
        self.stack.enter_context(patch.object(memes, "_loaded", False))
        self.stack.enter_context(patch.object(memes, "_index", {}))

    async def test_candidate_captures_activity_before_fake_generation(self):
        host=Mock()
        with patch.dict(os.environ,{'WHALE_R27_DAILY':'1'}), patch.object(r27_daily_host,'get_host',return_value=host):
            raw=json.dumps({'version':1,'reply':'ok','memory':{'intent':'none'}})
            result=await self.send('hello',raw=raw)
            self.assertTrue(result['ok'])
            host.activity.assert_called_once()
            self.assertEqual(host.activity.call_args.args[0].persona_id,self.identity.persona_id)
            self.generated.assert_awaited_once()

    async def test_old_profiles_do_not_initialize_r27_host(self):
        with patch.dict(os.environ,{'WHALE_R27_DAILY':'0'}), patch.object(r27_daily_host,'get_host') as factory:
            raw=json.dumps({'version':1,'reply':'ok','memory':{'intent':'none'}})
            result=await self.send('hello',raw=raw)
            self.assertTrue(result['ok'])
            factory.assert_not_called()
