"""Execute actual NoneBot/FastAPI startup in a separate, empty profile.

Tests importing plugins without running their startup hooks missed UI5's crash.
This test uses the actual driver lifespan and ASGI requests; no model or QQ.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


PROBE = r'''
import asyncio, json
import nonebot, httpx
from unittest.mock import patch
nonebot.init(driver='~fastapi')
from plugins import desktop_app
from core import napcat_runtime_logs
driver = nonebot.get_driver()
app = driver.server_app
started = asyncio.Event()
closed = asyncio.Event()
async def own_stream(self):
    started.set()
    try:
        await asyncio.Event().wait()
    finally:
        closed.set()
async def run():
    async with driver._lifespan_manager(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url='http://owned.invalid') as client:
            response = await client.get('/app/api/status', headers={'Authorization':'Bearer owned-test-auth'})
            assert response.status_code == 200 and response.json()['service'] == 'desktop-chat'
            assert response.json()['model_configured'] is False
            denied = await client.post('/app/api/napcat/runtime-logs', json={'action':'poll'})
            assert denied.status_code == 401, (denied.status_code, denied.text)
            disabled = await client.post('/app/api/napcat/runtime-logs', json={'action':'start'}, headers={'Authorization':'Bearer owned-test-auth'})
            assert disabled.status_code == 200 and disabled.json()['state'] == 'channel_disabled', disabled.text
            with patch.object(napcat_runtime_logs.chat_channels, 'qq_channel_enabled', return_value=True):
                active = await client.post('/app/api/napcat/runtime-logs', json={'action':'start'}, headers={'Authorization':'Bearer owned-test-auth'})
                assert active.status_code == 200 and active.json()['state'] == 'connecting', active.text
                await asyncio.wait_for(started.wait(), 2)
                assert not closed.is_set()
    assert closed.is_set(), 'actual driver shutdown did not close owned log stream'
    assert not any(task is not asyncio.current_task() and not task.done() for task in asyncio.all_tasks())
    print(json.dumps({'startup':True,'status200':True,'logs401':True,'logs200':True,'driverShutdownClosedStream':True,'realQQ':False,'apiCalls':0}), flush=True)
with patch.object(napcat_runtime_logs.RuntimeLogs, '_stream', own_stream):
    asyncio.run(run())
'''


class StartupTests(unittest.TestCase):
    def test_actual_driver_startup_http_routes_and_shutdown(self):
        with tempfile.TemporaryDirectory(prefix='owned-napcat-startup-') as directory:
            root = Path(directory)
            env = {k: v for k, v in os.environ.items() if k.upper() in (
                'SYSTEMROOT', 'WINDIR', 'PATH', 'COMSPEC', 'PATHEXT', 'OS',
                'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS')}
            for name in ('BOT_DATA_DIR', 'BOT_LOG_DIR', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'TEMP', 'TMP'):
                target = root / name.lower()
                target.mkdir()
                env[name] = str(target)
            empty = root / 'empty.env'
            empty.write_text('', encoding='utf-8')
            env.update(BOT_ENV_FILE=str(empty), PYTHONPATH=str(Path(__file__).resolve().parent),
                       PYTHONUTF8='1', DESKTOP_APP_MODE='1', DESKTOP_QQ_ENABLED='0',
                       DESKTOP_APP_TOKEN='owned-test-auth')
            result = subprocess.run([sys.executable, '-c', PROBE], cwd=root, env=env,
                                    capture_output=True, text=True, encoding='utf-8', timeout=30)
            self.assertEqual(result.returncode, 0, (result.stdout + result.stderr)[-6000:])
            receipt = json.loads(next(line for line in result.stdout.splitlines() if line.startswith('{"startup"')))
            self.assertTrue(receipt['driverShutdownClosedStream'])


if __name__ == '__main__':
    unittest.main()
