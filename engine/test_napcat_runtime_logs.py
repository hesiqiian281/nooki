import asyncio
import json
import unittest
from unittest.mock import AsyncMock, patch
import httpx
from core import napcat_runtime_logs as logs
from core import napcat


class LogTests(unittest.TestCase):
    def test_live_chat_activity_is_redacted_instead_of_disappearing(self):
        for text in ['[INFO] 接收 <- 私聊 (123456789) PRIVATE-CHAT OneBot error token=SECRET',
                     '[INFO] 发送 -> 群聊 (123456789) PRIVATE-CHAT',
                     '[INFO] [Notice] [输入状态] 123456789 对方正在输入...',
                     '[ERROR] result=72 errMsg=inner_error PRIVATE-CHAT']:
            result = logs.classify(text)
            self.assertTrue(result)
            for hidden in ('123456789', 'PRIVATE', 'SECRET', 'token='):
                self.assertNotIn(hidden,result)
        self.assertIn('收到',logs.classify('[INFO] 接收 <- 私聊 (12345) [OneBot] ECONNREFUSED 127.0.0.1:1234'))

    def test_raw_payloads_credentials_html_and_chats_never_forwarded(self):
        for text in ['[OneBot] error token=SECRET https://user:password@x/?key=PRIVATE <script>',
                     '[WebSocket] connected message=PRIVATE-CHAT',
                     '[NapCat] started QR=PRIVATE-QR']:
            result = logs.classify(text)
            self.assertTrue(result)
            for secret in ('SECRET', 'PRIVATE', '<script>', 'password', 'https://'):
                self.assertNotIn(secret, result)
        self.assertEqual(logs.classify('[Message] hello private'), '')
        self.assertEqual(logs.classify('x' * 9000 + '[OneBot] error'), '')
        self.assertIn('18181', logs.classify('[OneBot] connect ECONNREFUSED 127.0.0.1:18181'))


class AsyncLogTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.host = logs.RuntimeLogs()
        self.addCleanup(patch.stopall)
        patch.object(logs.chat_channels, 'qq_channel_enabled', return_value=True).start()
        patch.object(logs.napcat, 'config_directory', return_value='owned').start()

    async def asyncTearDown(self):
        await self.host.action('stop')

    async def test_chunk_boundaries_and_oversized_lines_do_not_leak(self):
        async def chunks():
            for part in [b'dat', b'a: [OneBot] ', b'error\n\n', b'data: ' + b'X' * 9000,
                         b'PRIVATE\ndata: [network] started\n']:
                yield part
        self.assertEqual([value async for value in logs.event_lines(chunks())], ['[OneBot] error', '[network] started'])

    async def test_opt_in_single_stream_bounded_buffer_stop_and_source_change(self):
        ends = []
        async def stream():
            try:
                for n in range(300):
                    self.host.lines.append(str(n))
                await asyncio.Event().wait()
            finally:
                ends.append('closed')
        with patch.object(self.host, '_stream', side_effect=stream):
            self.assertEqual((await self.host.action('poll'))['state'], 'expired')
            await self.host.action('start')
            await asyncio.sleep(0)
            self.assertEqual(len(self.host.snapshot()['lines']), 200)
            await self.host.action('start')
            await asyncio.sleep(0)
            self.assertEqual(len(ends), 1)
            await self.host.action('clear')
            self.assertEqual(self.host.snapshot()['lines'], [])
            with patch.object(logs.napcat, 'config_directory', return_value='different'):
                self.assertEqual((await self.host.action('poll'))['state'], 'expired')
            self.assertEqual(len(ends), 2)
            self.assertIsNone(self.host.task)

    async def test_disabled_channel_never_opens_stream_and_late_poll_does_not_renew(self):
        with patch.object(self.host, '_stream', new=AsyncMock()) as stream:
            with patch.object(logs.chat_channels, 'qq_channel_enabled', return_value=False):
                self.assertEqual((await self.host.action('start'))['state'], 'channel_disabled')
                stream.assert_not_called()
        async def forever():
            await asyncio.Event().wait()
        with patch.object(self.host, '_stream', side_effect=forever):
            await self.host.action('start'); await asyncio.sleep(0)
            self.host.lease = 0
            self.assertEqual((await self.host.action('poll'))['state'], 'expired')
            self.assertIsNone(self.host.task)

    async def test_real_http_client_assembly_stream_only_and_fail_no_reconnect(self):
        calls = []
        def serve(request):
            calls.append((request.method, request.url.path))
            self.assertEqual(request.headers['Authorization'], 'Bearer owned-bearer')
            self.assertEqual(request.headers['Accept'], 'text/event-stream')
            self.assertEqual(request.headers['Accept-Encoding'], 'identity')
            return httpx.Response(200, headers={'content-type': 'text/event-stream'},
                                  content=b'data: [OneBot] error token=PRIVATE\n\n')
        with (patch.object(logs.napcat, '_client', side_effect=lambda: httpx.AsyncClient(transport=httpx.MockTransport(serve))),
              patch.object(logs.napcat, '_login', new=AsyncMock(return_value='owned-bearer')),
              patch.object(logs.napcat, 'webui', return_value=('http://127.0.0.1:6099', 'owned-secret'))):
            await self.host._stream()
        self.assertEqual(calls, [('GET', '/api/Log/GetLogRealTime')])
        self.assertNotIn('PRIVATE', json.dumps(self.host.snapshot()))
        self.assertEqual(self.host.snapshot()['received'], 1)
        self.assertEqual(self.host.state, 'disconnected')
        with patch.object(logs.napcat, '_client', side_effect=RuntimeError('SECRET')) as client:
            await self.host._stream()
            self.assertEqual(client.call_count, 1)
        self.assertEqual(self.host.state, 'unavailable')
        self.assertEqual(self.host.reason, 'login_failed')

    async def test_http200_auth_error_is_explained_redacted_and_not_retried(self):
        def serve(request):
            return httpx.Response(200, json={'code': -1, 'message': 'Unauthorized', 'private': 'SECRET'})
        with (patch.object(logs.napcat, '_client', side_effect=lambda: httpx.AsyncClient(transport=httpx.MockTransport(serve))) as client,
              patch.object(logs.napcat, '_login', new=AsyncMock(return_value='old')),
              patch.object(logs.napcat, '_cred', {'value': 'old', 'ts': 1}),
              patch.object(logs.napcat, 'webui', return_value=('http://127.0.0.1:6099', 'owned'))):
            await self.host._stream()
            self.assertEqual(client.call_count, 1)
            self.assertEqual(logs.napcat._cred['value'], '')
        result = self.host.snapshot()
        self.assertEqual(result['reason'], 'auth_failed')
        self.assertEqual(result['received'], 0)
        self.assertNotIn('SECRET', json.dumps(result))

    async def test_owned_loopback_unbuffered_sse_chat_counts_and_cleanup(self):
        # Reproduce NapCat's exact compression bypass condition and delayed
        # header/event publication over a real socket, not MockTransport.
        disconnected = asyncio.Event()
        headers_seen = []
        async def serve(reader, writer):
            try:
                headers = await reader.readuntil(b'\r\n\r\n')
                headers_seen.append(headers)
                if b'Accept: text/event-stream\r\n' not in headers:
                    await reader.read()  # small compressed messages stay buffered
                    return
                writer.write(b'HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n')
                for piece in [b'data: [INFO] ', '接收 <- 私聊 (12345) PRIVATE'.encode(), b'\n\n']:
                    writer.write(piece)
                    await writer.drain()
                await reader.read()
            finally:
                writer.close()
                await writer.wait_closed()
                disconnected.set()
        server = await asyncio.start_server(serve, '127.0.0.1', 0)
        base = 'http://127.0.0.1:' + str(server.sockets[0].getsockname()[1])
        try:
            with (patch.object(logs.napcat, '_client', side_effect=lambda: httpx.AsyncClient(trust_env=False)),
                  patch.object(logs.napcat, '_login', new=AsyncMock(return_value='owned')),
                  patch.object(logs.napcat, 'webui', return_value=(base, 'owned'))):
                await self.host.action('start')
                for _ in range(100):
                    if self.host.received:
                        break
                    await asyncio.sleep(.01)
                self.assertEqual(self.host.received, 1)
                self.assertIn('收到 QQ 消息', str(self.host.snapshot()['lines']))
                self.assertNotIn('PRIVATE', str(self.host.snapshot()))
                await self.host.action('stop')
                await asyncio.wait_for(disconnected.wait(), 2)
                self.assertIsNone(self.host.task)
                self.assertIsNone(self.host.watchdog)
                self.assertEqual(len(headers_seen), 1)
        finally:
            await self.host.action('stop')
            server.close()
            await server.wait_closed()

    async def test_write_auth_failure_does_not_retry_or_claim_success(self):
        calls = []
        def serve(request):
            calls.append(request.url.path)
            return httpx.Response(401, json={'code': 401, 'message': 'Unauthorized'})
        with (patch.object(napcat, '_client', side_effect=lambda: httpx.AsyncClient(transport=httpx.MockTransport(serve))),
              patch.object(napcat, '_login', new=AsyncMock(return_value='owned-bearer')),
              patch.object(napcat, 'webui', return_value=('http://127.0.0.1:6099', 'owned-secret'))):
            with self.assertRaises(napcat.NapCatError):
                await napcat.set_ob11_config({})
        self.assertEqual(calls, ['/api/OB11Config/SetConfig'])


if __name__ == '__main__':
    unittest.main()
