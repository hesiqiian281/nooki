"""Owned resident process: fixed pre-created parents, shared ordinary-file v2.

Not a production producer, safe file opener, provider or installed app entry.
"""
import asyncio
import json
from pathlib import Path
import secrets
import sys
import tempfile
import threading
import time

sys.path.insert(0,str(Path(__file__).resolve().parent.parent/'engine'))
from core import local_agent_boot_wire as channel  # noqa: E402
from core import local_agent_runtime_contract as wire  # noqa: E402
from core.computer_run_budget import ComputerRunBudget  # noqa: E402
from core.local_agent_daily_guard import create_daily_guard  # noqa: E402
from core.local_agent_parent_registry import create_registry  # noqa: E402
from core.local_agent_request_meter import create_request_meter, PROFILE, MODEL  # noqa: E402
from core.local_agent_append_ledger import open_append_ledger  # noqa: E402
from core.local_agent_resident_host import create_resident_host  # noqa: E402
from test_local_agent_append_ledger import FilePorts  # noqa: E402


async def main():
    if len(sys.argv)!=2 or sys.argv[1] not in {'normal','preused','drop_admit','drop_execute','drop_retire',
            'late_cancel','reload','settle_fail','duplicate_offer','close_lag','late_old_reply'}:return 2
    scenario=sys.argv[1]
    root=Path(__file__).resolve().parent.parent
    config=json.loads((root/'scripts/fixtures/local-agent-session.fixture.json').read_text('utf-8'))['configuration']
    config.update(model=MODEL,dailyLimit=50000)
    used,calls=0,0
    def source():
        return dict(configuredDailyLimit=50000,usageDay='2026-10-29',observedDailyUsed=used,unknownUsage=False,
            sampleMonotonicMs=int(time.monotonic()*1000),policyRevision=config['policyRevision'],
            networkRevision=config['networkRevision'],localMaxOutputTokens=64)
    parents=[]
    # Original budgets/D1 objects and their deadlines exist BEFORE stdin/Node.
    # No proof, number, parentRef or network operation can mint a replacement.
    for _ in range(2):
        guard=create_daily_guard(enabled=True,source=source);ticket,remaining=guard.prepare()
        budget=ComputerRunBudget(1,max_output_tokens=64,reported_total_limit=remaining);guard.bind(ticket,budget)
        parents.append(dict(budget=budget,guard=guard,ticket=ticket,mono=time.monotonic()+30,expires=int(time.time()*1000)+30000))
    if scenario=='preused':
        b=parents[0]['budget'];n=b.reserve([{'content':'owned prior usage'}],semantic=True)
        b.report_usage(n,dict(prompt_tokens=2,completion_tokens=1,total_tokens=3));b.complete_request(n);used=3
    port,boot_ref,key=channel.resident_boot(sys.stdin.buffer.readline(8193).decode().rstrip('\n'))
    owned=Path(tempfile.mkdtemp(prefix='d4-resident-owned-',dir=root/'.runtime-cache'))
    file_ports=FilePorts(owned/'ledger.bin');file_ports.b['binding'].update(configuredLimit=50000,initialUsed=used)
    ledger=open_append_ledger(enabled=True,settlement_enabled=True,**(file_ports.args()|dict(clock_ms=lambda:int(time.monotonic()*1000))))
    lock=threading.Lock();entered=asyncio.Event()
    async def model(body):
        nonlocal calls,used
        assert lock.locked();calls+=1;entered.set()
        if scenario=='late_cancel':
            try:await asyncio.sleep(10)
            except asyncio.CancelledError:await asyncio.sleep(.12)
        prompt=len(json.dumps(body,sort_keys=True,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode('utf-8'))+4
        used+=prompt+1
        if scenario=='settle_fail':file_ports.fault='advance_after'
        return dict(usage=dict(prompt_tokens=prompt,completion_tokens=1,total_tokens=prompt+1))
    registry=create_registry(enabled=True,key=key,boot_ref=boot_ref,configuration=lambda:config,model_call=model,shared_lock=lock)
    refs=[]
    for i,p in enumerate(parents):
        binding=dict(bootRef=boot_ref,runId=secrets.token_hex(24),generation=i+1)
        meter=create_request_meter(enabled=True,settlement_enabled=True,profile=PROFILE,budget=p['budget'],binding=binding,
            ledger=ledger,clock_ms=lambda:int(time.monotonic()*1000))
        ref=registry.register(p['budget'],binding=binding,expires_at_ms=p['expires'],
            remaining_ms=max(1,min(30000,int((p['mono']-time.monotonic())*1000))),daily_guard=p['guard'],daily_ticket=p['ticket'],request_meter=meter)
        p.update(ref=ref,meter=meter);refs.append(ref)
    host=create_resident_host(enabled=True,registry=registry,ledger=ledger,parent_refs=tuple(refs))
    codec=channel.Codec(key,boot_ref,'backend')
    reader,writer=await asyncio.open_connection('127.0.0.1',port,limit=16385)
    offers=host.offers()
    if scenario=='duplicate_offer':offers[1]=offers[0]
    writer.write((codec.encode('ready',dict(offers=offers))+'\n').encode());await writer.drain()
    before_cleanup=None;old_retirement=None
    try:
        while True:
            raw=await asyncio.wait_for(reader.readline(),8)
            if not raw:break
            frame=codec.decode(raw.decode().rstrip('\n'))
            if frame['kind']!='request' or not wire.exact(frame['payload'],{'operation','payload'}):raise ValueError()
            op,payload=frame['payload']['operation'],frame['payload']['payload']
            if scenario=='reload' and op=='rpc' and wire.decode(payload['raw'])['operation']=='execute':config['networkRevision']='owned_changed'
            try:result=await host.dispatch(op,payload)
            except Exception:result=dict(error='resident_operation_denied')
            if scenario=='late_old_reply':
                if op=='retire' and result.get('closed') is True and old_retirement is None:
                    old_retirement=dict(requestSequence=frame['sequence'],result=result)
                if op=='rpc' and payload['parentRef']==refs[1] and wire.decode(payload['raw'])['operation']=='execute':
                    # Authenticated frame with a STALE A correlation, while B is pending.
                    writer.write((codec.encode('reply',old_retirement)+'\n').encode());await writer.drain();continue
            if scenario=='drop_admit' and op=='admit':continue
            if scenario=='drop_execute' and op=='rpc' and wire.decode(payload['raw'])['operation']=='execute':continue
            if scenario=='drop_retire' and op=='retire':continue
            if scenario=='late_cancel' and op=='rpc' and wire.decode(payload['raw'])['operation']=='execute':await entered.wait()
            writer.write((codec.encode('reply',dict(requestSequence=frame['sequence'],result=result))+'\n').encode());await writer.drain()
    finally:
        before_cleanup=dict(lockHeld=lock.locked(),outstanding=sum(p['budget'].snapshot()['modelCallsOutstanding'] for p in parents))
        deadline=time.monotonic()+2
        snapshot=await host.close()
        while not snapshot['closed'] and time.monotonic()<deadline:
            await asyncio.sleep(.02);snapshot=await host.close()
        writer.close()
        try:await writer.wait_closed()
        except ConnectionError:pass
        if scenario=='close_lag':await asyncio.sleep(.15)
        # Only dispose this owned test file if the intentional fault left the
        # product owner unresolved. Do NOT change its failed/closed flags.
        disposed=not file_ports.f.closed
        if disposed:file_ports.f.close()
        summary=dict(calls=calls,observedUsed=used,budgets=[p['budget'].snapshot() for p in parents],
            beforeCleanup=before_cleanup,host=snapshot,lockHeld=lock.locked(),openWriters=0,
            fixtureDisposedUnverifiedFile=disposed,providerImported='core.config' in sys.modules or 'core.llm' in sys.modules)
        (owned/'evidence.json').write_text(json.dumps(summary),encoding='utf-8')
        print(wire.canonical(summary),flush=True)
    return 0 if snapshot['closed'] else 3


if __name__=='__main__':sys.exit(asyncio.run(main()))
