"""Opt-in, bounded runtime diagnostics. No log-file reads or terminal execution.

Only classifications of runtime lines leave the backend. Raw NapCat lines may
contain chat, credentials or arbitrary payloads, so never forward raw text.
"""
from __future__ import annotations

import asyncio
import re
import time
from collections import deque

import httpx
from starlette.responses import JSONResponse
from starlette.requests import Request
from core import chat_channels, napcat


def classify(line: str) -> str:
    """Fixed messages avoid accidentally echoing payloads in a connection log."""
    if not isinstance(line, str) or len(line) > 8192:
        return ''
    lower = line.lower()
    # Inspect only a logger prefix, never classify based on words inside a
    # received message (which could contain forged error/OneBot text).
    prefix = re.sub(r'\x1b\[[0-9;]*m', '', line).strip()
    if re.match(r'^\[INFO\]\s*(?:接收\s*<-|发送\s*->)', prefix):
        return '收到 QQ 消息（正文与账号已隐藏）。' if re.match(r'^\[INFO\]\s*接收', prefix) else '已向 QQ 发送消息（正文与账号已隐藏）。'
    if re.match(r'^\[INFO\]\s*\[Notice\]\s*\[输入状态\]', prefix):
        return 'QQ 输入状态通知（账号已隐藏）。'
    if re.match(r'^\[(?:ERROR|WARN)\]', prefix) and not any(k in lower for k in ('onebot', 'websocket', '[network]', '[napcat]')):
        return 'NapCat 报告运行异常；详情可在浏览器面板本机查看。'
    if not any(k in lower for k in ('onebot', 'websocket', '[network]', '[napcat]')):
        return ''
    if any(k in lower for k in ('econnrefused', 'connection refused')):
        # Only accept exact numeric loopback endpoint syntax, never an arbitrary URL.
        match = re.search(r'127\.0\.0\.1:(\d{1,5})(?!\d)', line)
        endpoint = f'（127.0.0.1:{match[1]}）' if match and 0 < int(match[1]) <= 65535 else ''
        return '连接被拒绝' + endpoint + '；目标端口可能没有机器人服务。'
    if any(k in lower for k in ('unauthorized', 'forbidden', '401', '403', '认证失败', '鉴权失败')):
        return '连接认证失败；请核对所选 OneBot 客户端与当前工作台认证。'
    if any(k in lower for k in ('重连', '重新连接', 'reconnect', 'retry')):
        return 'NapCat 正在等待或重试连接。'
    if any(k in lower for k in ('连接错误', '连接失败', 'connection error', 'error', 'failed')):
        return 'NapCat 报告连接或运行错误；详情可在浏览器面板本机查看。'
    if any(k in lower for k in ('已连接', '连接成功', 'connected')):
        return 'NapCat 报告连接状态变化；机器人是否接入以工作台 OneBot 状态为准。'
    if any(k in lower for k in ('配置已加载', '配置变更', '启动', 'started', 'loaded')):
        return 'NapCat 已加载或更新运行配置。'
    return ''


async def event_lines(chunks):
    """Bound each line before decoding, including chunks with no newline."""
    buffer = bytearray()
    dropping = False
    async for chunk in chunks:
        for segment in chunk.splitlines(keepends=True):
            ends = segment.endswith(b'\n')
            if not dropping and len(buffer) + len(segment) <= 8192:
                buffer.extend(segment)
            else:
                buffer.clear()
                dropping = True
            if ends:
                if not dropping:
                    value = bytes(buffer).decode('utf-8', errors='replace').strip()
                    if value.startswith('data:'):
                        yield value[5:].lstrip()
                buffer.clear()
                dropping = False


class RuntimeLogs:
    def __init__(self):
        self.lines = deque(maxlen=200)
        self.task = None
        self.watchdog = None
        self.lock = asyncio.Lock()
        self.lease = 0.0
        self.started = 0.0
        self.directory = ''
        self.state = 'stopped'
        self.received = 0
        self.filtered = 0
        self.reason = ''

    def snapshot(self):
        return {'ok': True, 'state': self.state, 'lines': list(self.lines), 'limit': 200,
                'raw_logs': False, 'received': self.received, 'filtered': self.filtered,
                'reason': self.reason}

    async def _stream(self):
        phase = 'login_failed'
        try:
            async with napcat._client() as client:
                credential = await napcat._login(client)
                base, _ = napcat.webui()
                phase = 'stream_transport'
                async with client.stream('GET', base + '/api/Log/GetLogRealTime',
                                         # NapCat's compression middleware explicitly bypasses
                                         # SSE only for this Accept value. Without it, small
                                         # live logs may stay buffered instead of arriving.
                                         headers={'Authorization': 'Bearer ' + credential,
                                                  'Accept': 'text/event-stream',
                                                  'Accept-Encoding': 'identity'},
                                         timeout=httpx.Timeout(3.0, read=None)) as response:
                    if response.status_code != 200 or 'text/event-stream' not in response.headers.get('content-type', ''):
                        self.reason = ('auth_failed' if response.status_code in (401, 403)
                                       else 'http_error' if response.status_code != 200 else 'not_event_stream')
                        # This NapCat also reports Unauthorized as HTTP 200 JSON.
                        # Read only a bounded error envelope; never forward its text.
                        if response.status_code == 200 and 'application/json' in response.headers.get('content-type', ''):
                            body = bytearray()
                            async for chunk in response.aiter_bytes():
                                if len(body) + len(chunk) > 4096:
                                    break
                                body.extend(chunk)
                            if b'Unauthorized' in body or b'Authorization Failed' in body:
                                self.reason = 'auth_failed'
                                napcat._cred.update(value='', ts=0.0)
                        self.state = 'unavailable'
                        return
                    self.reason = ''
                    self.state = 'streaming'
                    async for line in event_lines(response.aiter_bytes()):
                        self.received += 1
                        message = classify(line)
                        if message:
                            self.lines.append(time.strftime('%H:%M:%S ') + message)
                        else:
                            self.filtered += 1
                    self.state = 'disconnected'
        except asyncio.CancelledError:
            raise
        except Exception:
            self.state = 'unavailable'
            self.reason = phase

    async def _watch(self):
        try:
            while True:
                await asyncio.sleep(1)
                if (time.monotonic() >= self.lease or time.monotonic() - self.started >= 600
                        or not chat_channels.qq_channel_enabled()
                        or self.directory != str(napcat.config_directory())):
                    async with self.lock:
                        await self._stop('expired')
                    return
                if self.task is None or self.task.done():
                    return
        except asyncio.CancelledError:
            raise

    async def _stop(self, state='stopped'):
        current = asyncio.current_task()
        tasks = [t for t in (self.task, self.watchdog) if t is not None and t is not current]
        self.task = self.watchdog = None
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self.state = state

    async def action(self, action):
        async with self.lock:
            if action == 'stop':
                await self._stop()
            elif action == 'clear':
                self.lines.clear()
                self.received = self.filtered = 0
            elif action in ('start', 'poll'):
                if not chat_channels.qq_channel_enabled():
                    await self._stop('channel_disabled')
                elif action == 'start':
                    await self._stop()
                    self.directory = str(napcat.config_directory())
                    self.started = time.monotonic()
                    self.lease = self.started + 15
                    self.state = 'connecting'
                    self.reason = ''
                    self.task = asyncio.create_task(self._stream())
                    self.watchdog = asyncio.create_task(self._watch())
                elif self.directory != str(napcat.config_directory()):
                    await self._stop('expired')
                elif self.task and not self.task.done() and time.monotonic() < self.lease:
                    self.lease = time.monotonic() + 15
                elif self.task and not self.task.done():
                    await self._stop('expired')
            else:
                return {'ok': False, 'error': '日志动作无效'}
            return self.snapshot()


def register_routes(app, authorized, read_json_body, on_shutdown):
    logs = RuntimeLogs()

    async def handle(request: Request):
        if not authorized(request):
            return JSONResponse({'ok': False, 'error': '应用会话无效'}, status_code=401)
        body, error = await read_json_body(request, 256)
        if error is not None:
            return error
        return await logs.action(body.get('action') if isinstance(body, dict) else None)

    app.add_api_route('/app/api/napcat/runtime-logs', handle, methods=['POST'])
    async def shutdown():
        await logs.action('stop')
    # NoneBot owns a custom FastAPI lifespan; attach to its driver, not the
    # framework router (whose shutdown callbacks that lifespan does not run).
    on_shutdown(shutdown)
