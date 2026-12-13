"""Owned dynamic-root process. No budgets exist before authenticated requests.

Synthetic unlimited D1 policy plus an additional finite owned v2 ledger;
all actual fake-model costs are recorded. Not a production store/provider.
"""
import asyncio
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import sys
import tempfile
import threading
import time

sys.path.insert(0, str(Path(__file__).resolve().parent.parent/'engine'))
from core import local_agent_boot_wire as channel  # noqa: E402
from core import local_agent_runtime_contract as wire  # noqa: E402
from core.local_agent_append_ledger import open_append_ledger  # noqa: E402
from core.local_agent_daily_guard import create_daily_guard  # noqa: E402
from core.local_agent_dynamic_host import create_dynamic_host  # noqa: E402
from core.local_agent_request_meter import create_request_meter, PROFILE, MODEL  # noqa: E402
from test_local_agent_append_ledger import FilePorts  # noqa: E402


async def main():
    scenarios = {'normal', 'drop_accept', 'drop_execute', 'drop_retire', 'drop_check', 'bad_check', 'late_cancel', 'reload',
                 'source_tick', 'source_future'}
    frozen_mode = len(sys.argv) == 3 and sys.argv[1] == '--owned-frozen-sender'
    args = sys.argv[2:] if frozen_mode else sys.argv[1:]
    if frozen_mode:
        scenarios |= {'frozen_mutation', 'frozen_http_error', 'frozen_usage_error', 'frozen_close_pending', 'frozen_close_fail'}
    if len(args) != 1 or args[0] not in scenarios:
        return 2
    scenario = args[0]
    root = Path(__file__).resolve().parent.parent
    config = json.loads((root/'scripts/fixtures/local-agent-session.fixture.json').read_text('utf-8'))['configuration']
    config.update(model=MODEL, dailyLimit=None)
    port, boot_ref, key = channel.root_boot(sys.stdin.buffer.readline(8193).decode().rstrip('\n'))
    case_ref = os.environ.get('OWNED_ROOT_CASE_REF', secrets.token_hex(8))
    if not re.fullmatch('[a-f0-9]{16}', case_ref):
        return 2
    owned = Path(tempfile.mkdtemp(prefix=f'dynamic-root-owned-{case_ref}-', dir=root/'.runtime-cache'))
    (owned/'case.json').write_text(json.dumps(dict(caseRef=case_ref, scenario=scenario, frozen=frozen_mode)), encoding='utf-8')
    files = FilePorts(owned/'ledger.bin')
    files.b['binding'].update(configuredLimit=50000, initialUsed=0)
    ledger = open_append_ledger(enabled=True, settlement_enabled=True,
        **(files.args() | dict(clock_ms=lambda:int(time.monotonic()*1000))))
    lock = threading.Lock()
    used = calls = 0
    parents, trace = [], []
    model_entered = asyncio.Event()
    close_entered = asyncio.Event()
    contexts, http_entries, checkpoints = [], [], []
    if frozen_mode:
        import httpx
        from core.llm_frozen_send import create_offline_frozen_sender
    reader, writer = await asyncio.open_connection('127.0.0.1', port, limit=16385)

    def parent_ports(budget, binding):
        sample_clock = [1000]
        def source():
            if scenario == 'source_tick': sample_clock[0] += 1
            return dict(configuredDailyLimit=0, usageDay='2026-10-29', observedDailyUsed=used, unknownUsage=False,
                sampleMonotonicMs=sample_clock[0] if scenario == 'source_tick' else
                    int(time.monotonic()*1000)+(10000 if scenario == 'source_future' else 0), policyRevision=config['policyRevision'],
                networkRevision=config['networkRevision'], localMaxOutputTokens=64)
        guard = create_daily_guard(enabled=True, source=source,
            **({'clock':lambda:sample_clock[0]} if scenario == 'source_tick' else {}))
        ticket, remaining = guard.prepare()
        assert remaining is None and budget.reported_total_limit is None
        guard.bind(ticket, budget)
        meter = create_request_meter(enabled=True, settlement_enabled=True, profile=PROFILE,
            budget=budget, binding=binding, ledger=ledger, clock_ms=lambda:int(time.monotonic()*1000))
        parents.append(budget)
        if frozen_mode:
            context = dict(budget=budget, meter=meter, binding=dict(binding))
            async def handle(request):
                nonlocal used, calls
                assert lock.locked() and request.method == 'POST' and 'authorization' not in request.headers
                calls += 1
                model_entered.set()
                number = budget.requests
                meta = next(r for r in meter.snapshot()['requestsMetadata'] if r['number'] == number)
                digest = hashlib.sha256(request.content).hexdigest()
                assert meta['bodyHash'] == digest and context['sender']._budget is budget and context['sender']._meter is meter
                http_entries.append(dict(runId=binding['runId'], generation=binding['generation'], number=number,
                    bodyHash=digest, serializedBytes=len(request.content), usageDay=meter.snapshot()['usageDay']))
                if scenario == 'late_cancel':
                    try:await asyncio.sleep(10)
                    except asyncio.CancelledError:await asyncio.sleep(.12)
                tokens = len(request.content)+4  # OWN1 fake provider only
                used += tokens+1
                if scenario == 'frozen_http_error':return httpx.Response(500,json={})
                if scenario == 'frozen_usage_error':return httpx.Response(200,json={'usage':{'prompt_tokens':True}})
                return httpx.Response(200,json={'usage':dict(prompt_tokens=tokens,completion_tokens=1,total_tokens=tokens+1)})
            transport = httpx.MockTransport(handle)
            if scenario in {'frozen_close_pending', 'frozen_close_fail'}:
                async def close_transport():
                    if scenario == 'frozen_close_fail':raise RuntimeError('owned transport close fault')
                    close_entered.set()
                    checkpoints.append(dict(phase='actual_transport_close_pending', runId=binding['runId'],
                        sender=context['sender'].snapshot(), budget=budget.snapshot(),lockHeld=lock.locked()))
                    try:await asyncio.sleep(10)
                    except asyncio.CancelledError:await asyncio.sleep(.12)
                transport.aclose = close_transport
            context['sender'] = create_offline_frozen_sender(enabled=True,meter=meter,budget=budget,binding=binding,
                configuration=lambda:config,transport=transport)
            contexts.append(context)
        return dict(daily_guard=guard, daily_ticket=ticket, request_meter=meter)

    async def model(body):
        nonlocal used, calls
        assert lock.locked()
        if frozen_mode:
            original = host._producer._current['budget']
            matches = [c for c in contexts if c['budget'] is original]
            assert len(matches) == 1
            task = matches[0]['sender'].send(body)
            if scenario == 'frozen_mutation':
                body['messages'][0]['content'] = 'owned mutation after synchronous capture'
                body['max_tokens'] = 1
            return await task
        calls += 1
        model_entered.set()
        if scenario == 'late_cancel':
            try:
                await asyncio.sleep(10)
            except asyncio.CancelledError:
                await asyncio.sleep(.12)
        tokens = len(json.dumps(body, sort_keys=True, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode())+4
        used += tokens+1
        return dict(usage=dict(prompt_tokens=tokens, completion_tokens=1, total_tokens=tokens+1))

    async def send(raw):
        value = json.loads(raw)
        kind = value['frame']['kind']
        if scenario == 'drop_check' and kind == 'root_check':
            return
        if scenario == 'bad_check' and kind == 'root_check':
            # Authenticated wrong correlation (not a broken HMAC test).
            payload = value['frame']['payload'] | dict(requestSequence=999)
            value['frame']['payload'] = payload
            value['mac'] = hmac.new(key, (channel.VERSION+'\n'+wire.canonical(value['frame'])).encode(), hashlib.sha256).hexdigest()
            raw = wire.canonical(value)
        if kind == 'reply':
            result = value['frame']['payload']['result']
            if 'raw' in result:
                reply = json.loads(result['raw'])
                trace.append(dict(operation=reply['operation'], code=reply['code'], stage=reply['payload'].get('stage', ''),
                    usageState=reply['payload'].get('usageState', ''), budgetRequest=reply['payload'].get('budgetRequest')))
            else:
                trace.append(dict(code=result.get('code', result.get('error', 'retirement'))))
                if result.get('error') == 'root_operation_denied':
                    # Owned diagnostic only: preserve the bounded host reason,
                    # never the signed proof, channel secret or request body.
                    trace.append(dict(rootFailure=host.snapshot()['roots']))
            (owned/'trace.json').write_text(json.dumps(trace), encoding='utf-8')
            if scenario == 'drop_accept' and result.get('code') == 'admitted':
                return
            if scenario == 'drop_execute' and 'raw' in result and json.loads(result['raw'])['operation'] == 'execute':
                return
            if scenario == 'late_cancel' and 'raw' in result and json.loads(result['raw'])['operation'] == 'execute':
                # Synchronize owned cancellation probes with actual model entry,
                # not a timer or an execute-ACK assumption.
                await model_entered.wait()
            if scenario == 'frozen_close_pending' and 'raw' in result and json.loads(result['raw'])['operation'] == 'execute':
                await close_entered.wait()
            if scenario == 'drop_retire' and 'binding' in result and 'closed' in result:
                return
        writer.write((raw+'\n').encode())
        await writer.drain()

    host = create_dynamic_host(enabled=True, key=key, boot_ref=boot_ref, ledger=ledger, shared_lock=lock,
        configuration=lambda:config, parent_ports=parent_ports, model_call=model, send=send)
    assert host.snapshot()['budgetsCreated'] == 0
    await host.start()
    async def inspect_owned_tasks():
        await asyncio.sleep(.2)
        stacks = []
        for task in asyncio.all_tasks():
            stacks.append([dict(function=f.f_code.co_name, line=f.f_lineno) for f in task.get_stack()])
        (owned/'task-stacks.json').write_text(json.dumps(dict(stacks=stacks, snapshot=host.snapshot())), encoding='utf-8')
    inspector = None
    before = None
    transport_end = 'eof'
    try:
        while True:
            raw = await asyncio.wait_for(reader.readline(), 8)
            if not raw:
                break
            meta = json.loads(raw)['frame']
            trace.append(dict(incoming=meta['kind'], operation=meta['payload'].get('operation', ''), sequence=meta['sequence']))
            (owned/'trace.json').write_text(json.dumps(trace), encoding='utf-8')
            if scenario == 'reload' and len(parents) > 0:
                config['networkRevision'] = 'owned_changed'
            try:
                await host.receive(raw.decode().rstrip('\n'))
                if inspector is not None:
                    inspector.cancel()
                inspector = asyncio.create_task(inspect_owned_tasks())
            except (ValueError, ConnectionError):
                transport_end = 'request_denied_or_connection_lost'
                break
    except ConnectionError:
        # A real Node lifecycle exit destroys its owned loopback connection.
        # Preserve the transport failure separately from actual host cleanup;
        # never convert it into an authenticated session-retirement receipt.
        transport_end = 'connection_lost'
    finally:
        if inspector is not None:
            inspector.cancel()
        before = dict(lockHeld=lock.locked(), outstanding=sum(p.snapshot()['modelCallsOutstanding'] for p in parents))
        deadline = time.monotonic()+2
        state = await host.close()
        while not state['closed'] and time.monotonic() < deadline:
            await asyncio.sleep(.02)
            state = await host.close()
        if frozen_mode:
            # All original service/provider work must have settled already.
            # Revoking the diagnostic sender cannot fabricate a host receipt.
            for context in contexts:context['sender'].close()
        writer.close()
        try:
            await writer.wait_closed()
        except ConnectionError:
            pass
        disposed = not files.f.closed
        if disposed:
            files.f.close()  # fixture disposal is NOT a product close receipt
        report = dict(caseRef=case_ref, scenario=scenario, calls=calls, observedUsed=used, budgets=[p.snapshot() for p in parents],
            trace=trace[-8:],
            host=state, beforeCleanup=before, lockHeld=lock.locked(), openWriters=0,
            fixtureDisposedUnverifiedFile=disposed, budgetsBeforeRequests=0,
            transportEnd=transport_end,
            providerImported='core.config' in sys.modules or 'core.llm' in sys.modules)
        if frozen_mode:
            report['frozen'] = dict(enabled=True, httpEntries=http_entries, checkpoints=checkpoints,
                senders=[dict(binding=c['binding'],snapshot=c['sender'].snapshot(),meter=c['meter'].snapshot()) for c in contexts],
                productionReady=False,productionProfileRegistered=False,realNetwork=False)
        (owned/'evidence.json').write_text(json.dumps(report), encoding='utf-8')
        print(wire.canonical(report), flush=True)
    return 0 if state['closed'] else 3


if __name__ == '__main__':
    sys.exit(asyncio.run(main()))
