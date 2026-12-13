"""Candidate regressions with fake providers, temporary stores and no meme scan."""
import sys
import unittest
import tempfile
from pathlib import Path
from unittest.mock import patch

root=Path(__file__).resolve().parent.parent
sys.dont_write_bytecode=True
sys.path.insert(0,str(root/'engine'))
sys.path.insert(0,str(root/'.runtime-cache/companion-ph1/candidate-ph1-r27-daily-integration/bundle/win-unpacked/resources/engine'))
import nonebot
original_init=nonebot.init
nonebot.init=lambda *a,**kw:original_init(*a,**dict(kw,_env_file=()))
from core import memes, trash

names=['test_desktop_daily_delivery','test_desktop_r27_daily','test_r27_daily_host',
    'test_r27_reminder_overview','test_r27_reminder_cancel','test_natural_capability_router',
    'test_r26_capability_host','test_cross_channel_archive','test_desktop_chat_recall',
    'test_feature_diagnostics',
    'test_r27_chat_activity.ActivityPipelineTests.test_candidate_captures_activity_before_fake_generation',
    'test_r27_chat_activity.ActivityPipelineTests.test_old_profiles_do_not_initialize_r27_host']
with tempfile.TemporaryDirectory() as trash_temp, patch.object(trash,'FILE',Path(trash_temp)/'trash.json'), patch.object(trash,'_cache',None), patch.object(memes,'_roots',return_value=[]),patch.object(memes,'_index',{}),patch.object(memes,'_loaded',False):
    suite=unittest.defaultTestLoader.loadTestsFromNames(names)
    result=unittest.TextTestRunner(verbosity=1).run(suite)
sys.exit(not result.wasSuccessful())
