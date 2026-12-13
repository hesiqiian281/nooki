"""Separate loopback broker; no bot imports, no credential discovery, no auto approval."""
import asyncio
import hmac
import json
import socket
import sys
import threading
from pathlib import Path
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from core.full_trial_broker import SharedBroker, BrokerDenied
from core.full_trial_transport import OfficialTransport, prepare


def create_app(broker, token, *, transport=None):
    if not isinstance(token,str) or len(token)!=64:
        raise BrokerDenied('host_token_invalid')
    app=FastAPI(docs_url=None,redoc_url=None,openapi_url=None)
    @app.middleware('http')
    async def guard(request, call_next):
        if not hmac.compare_digest(request.headers.get('x-trial-auth',''),token):
            return JSONResponse({'error':'unauthorized'},status_code=401)
        body=await request.body()
        if len(body)>100000:
            return JSONResponse({'error':'body_limit'},status_code=413)
        try:
            return await call_next(request)
        except Exception:
            return JSONResponse({'error':'broker_request_failed'},status_code=400)
    @app.get('/state')
    async def state():
        return {'enabled':broker.permit is not None,'stopped':broker.stopped,
                'credential_present':bool(broker.key),'attempts':len(broker.rows)}
    @app.post('/credential')
    async def credential(request:Request):
        body=await request.json()
        broker.set_key(body.get('key'))
        return {'ok':True}
    async def send(request,kind):
        body=await request.json()
        payload,reserve=prepare(body.get('payload'))
        result=await broker.send(kind,payload,reserve_cny=reserve,transport=transport)
        if kind=='chat':
            result={k:v for k,v in result.items() if k!='choices'}
        return result
    @app.post('/chat')
    async def chat(request:Request):
        return await send(request,'chat')
    @app.post('/work/model')
    async def work(request:Request):
        return await send(request,'work')
    @app.post('/close')
    async def close():
        return await broker.settle_close()
    return app


def main():
    # One trusted host bootstrap via private stdin; never accepts authorization over HTTP.
    line=sys.stdin.readline(32000)
    settings=json.loads(line)
    if settings.get('schema')!=1 or settings.get('approved') is not True:
        raise BrokerDenied('explicit_host_approval_required')
    root=Path(settings['dataRoot']).resolve()
    if root.exists():
        raise BrokerDenied('fresh_broker_directory_required')
    root.mkdir(parents=False)
    broker=SharedBroker(root/'ledger.json')
    broker.authorize(**settings['permit'])
    # No key in settings or argv; user submits separately after viewing consent.
    if set(settings)-{'schema','approved','dataRoot','permit','auth'}:
        raise BrokerDenied('bootstrap_fields_invalid')
    app=create_app(broker,settings['auth'],transport=OfficialTransport())
    import uvicorn
    listener=socket.socket(socket.AF_INET,socket.SOCK_STREAM)
    listener.bind(('127.0.0.1',0));listener.listen(128)
    port=listener.getsockname()[1]
    server=uvicorn.Server(uvicorn.Config(app,access_log=False,log_level='error',timeout_graceful_shutdown=3))
    loop = None
    def parent_pipe():
        while sys.stdin.buffer.read(1):
            pass
        broker.close()
        asyncio.run_coroutine_threadsafe(stop_after_settlement(), loop)
    async def stop_after_settlement():
        await broker.settle_close()
        server.should_exit=True
    async def run():
        nonlocal loop
        loop=asyncio.get_running_loop()
        threading.Thread(target=parent_pipe,daemon=True).start()
        task=asyncio.create_task(server.serve(sockets=[listener]))
        while not server.started and not task.done():
            await asyncio.sleep(.02)
        if server.started:
            print(json.dumps({'kind':'ready','port':port}),flush=True)
        await task
        await broker.settle_close()
    asyncio.run(run())

if __name__=='__main__':
    try:
        main()
    except BaseException:
        print(json.dumps({'kind':'failed','code':'broker_start_or_runtime_failure'}),flush=True)
        raise SystemExit(1) from None