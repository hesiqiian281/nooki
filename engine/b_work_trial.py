"""Dedicated loopback N1 trial entry; no bot/plugin/NapCat bootstrap."""
import asyncio
import ipaddress
import json
import os
from pathlib import Path
import socket
import sys
import threading


def main():
    settings = json.loads(sys.stdin.readline())
    if settings.get('schema') != 1 or len(settings.get('auth', '')) != 64:
        raise ValueError('trial_bootstrap_invalid')
    engine = Path(__file__).resolve().parent
    data = Path(settings['dataRoot']).resolve()
    expected = engine.parents[3] if (engine.parent / 'app.asar').exists() else None
    if expected is not None and not data.is_relative_to(expected):
        raise ValueError('trial_profile_outside_candidate')
    data.mkdir(parents=True, exist_ok=True)
    # The launcher passes only OS runtime vars. Pin empty/isolated configuration
    # BEFORE importing core modules; no dotenv load or old config migration.
    for key in list(os.environ):
        if any(word in key.upper() for word in ('KEY', 'TOKEN', 'PROXY')):
            os.environ.pop(key, None)
    os.environ.update(BOT_DATA_DIR=str(data), BOT_ENV_FILE=str(data / 'unused-settings.env'),
                      BOT_STICKER_DIR=str(data / 'stickers'), DESKTOP_QQ_ENABLED='0',
                      DESKTOP_MEMORY_INTENT_ENABLED='0', LLM_RETRIES='0',
                      USERPROFILE=str(data / 'home'), HOME=str(data / 'home'))
    from core.b_work_trial_session import TrialError, BWorkSession
    from fastapi import FastAPI, Request
    from fastapi.responses import JSONResponse
    import uvicorn
    session = BWorkSession(data, engine / 'n1-persona.txt', engine / 'b-short-style.txt')

    def guard(event, args):
        if event in ('subprocess.Popen', 'os.system', 'os.startfile'):
            raise RuntimeError('trial_external_action_denied')
        if event == 'socket.getaddrinfo':
            host = args[0].decode('ascii') if isinstance(args[0], bytes) else args[0]
            if not session.outbound or host != 'api.deepseek.com':
                raise RuntimeError('trial_dns_denied')
        if event == 'socket.connect':
            address = args[1]
            frame = sys._getframe(1)
            while frame:
                if frame.f_code is getattr(socket.socketpair, '__code__', None):
                    listener = frame.f_locals.get('lsock')
                    if listener is not None and listener.getsockname()[:2] == address[:2]:
                        return
                frame = frame.f_back
            if isinstance(address, tuple):
                if not session.outbound or address[1] != 443 or not ipaddress.ip_address(address[0]).is_global:
                    raise RuntimeError('trial_connection_denied')
        if event == 'open' and isinstance(args[0], (str, bytes, os.PathLike)):
            path = Path(os.fsdecode(args[0])).resolve()
            mode = args[1] if isinstance(args[1], str) else ''
            flags = args[2] if isinstance(args[2], int) else 0
            write = any(c in mode for c in 'wax+') or flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND)
            if path.is_relative_to(data):
                return
            if write:
                raise RuntimeError('trial_write_outside_profile')
            if path.is_relative_to(engine) and not any(p.lower() in ('data', 'logs', '.env') for p in path.relative_to(engine).parts):
                return
            if any(path.is_relative_to(Path(p).resolve()) for p in (sys.prefix, sys.base_prefix)):
                return
            raise RuntimeError('trial_private_read_denied')
    sys.addaudithook(guard)
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware('http')
    async def authenticate(request: Request, call_next):
        if request.headers.get('x-n1-auth') != settings['auth']:
            return JSONResponse({'error': 'unauthorized'}, status_code=401)
        if request.headers.get('content-length', '0').isdigit() and int(request.headers.get('content-length', '0')) > 40000:
            return JSONResponse({'error': 'body_limit'}, status_code=413)
        try:
            return await call_next(request)
        except Exception:
            return JSONResponse({'error': '试用请求失败，未自动重试。'}, status_code=500)

    @app.get('/state')
    async def state():
        return session.state()

    @app.post('/credential')
    async def credential(request: Request):
        try:
            body = await request.json()
            return session.set_key(body.get('key'))
        except TrialError as error:
            return JSONResponse({'error': error.public_message}, status_code=400)

    @app.post('/chat')
    async def chat(request: Request):
        try:
            body = await request.json()
            return await session.send(body.get('text'))
        except TrialError as error:
            return JSONResponse({'error': error.public_message}, status_code=400)

    @app.post('/work/grant')
    async def work_grant(request: Request):
        try:
            body = await request.json()
            return {'token': session.grant_work(body.get('taskId'), body.get('deadline'))}
        except TrialError as error:
            return JSONResponse({'error': error.public_message}, status_code=400)

    @app.post('/work/model')
    async def work_model(request: Request):
        try:
            body = await request.json()
            return await session.work_call(body.get('token'), body.get('messages'), body.get('tools'))
        except TrialError as error:
            return JSONResponse({'error': error.public_message}, status_code=400)

    @app.post('/work/revoke')
    async def work_revoke(request: Request):
        body = await request.json()
        session.revoke_work(body.get('token'))
        return {'revoked': True}

    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.bind(('127.0.0.1', 0))
    listener.listen(128)
    port = listener.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app, host='127.0.0.1', port=port,
                            access_log=False, log_level='error', timeout_graceful_shutdown=3))

    def parent_pipe():
        while sys.stdin.buffer.read(1):
            pass
        session._key = ''
        server.should_exit = True
    threading.Thread(target=parent_pipe, daemon=True).start()

    async def run():
        task = asyncio.create_task(server.serve(sockets=[listener]))
        while not server.started and not task.done():
            await asyncio.sleep(.02)
        if server.started:
            print(json.dumps({'kind': 'ready', 'port': port, 'revision': session.state()['revision']}), flush=True)
        await task
    asyncio.run(run())


if __name__ == '__main__':
    try:
        main()
    except BaseException as error:
        if not isinstance(error, (KeyboardInterrupt, SystemExit)):
            print(json.dumps({'kind': 'failed', 'code': type(error).__name__}), flush=True)
        raise SystemExit(1) from None
