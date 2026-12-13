"""Explicit owned-process broker probe; synthetic parents/DB, no provider."""
import argparse
import asyncio
import json
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
import tempfile
import time

ROOT=Path(__file__).resolve().parent.parent
sys.path.insert(0,str(ROOT/"engine"))
from core.local_agent_domain_broker import create_domain_broker  # noqa: E402
from core.local_agent_domain_broker_wire import Codec, VERSION  # noqa: E402
from core.local_agent_domain_directory import create_domain_directory  # noqa: E402
from core.local_agent_domain_journal import initialize_owned_journal, open_domain_journal  # noqa: E402
from core.local_agent_domain_process_peer import create_process_peer_source  # noqa: E402
from core.local_agent_domain_publication import create_domain_publication  # noqa: E402


def emit(value):
    print(json.dumps(value),flush=True)


async def client():
    print("owned-ready",flush=True)
    boot=json.loads(sys.stdin.buffer.readline(8192))
    assert set(boot)=={"version","host","port","session","key","requests","expiresAtMs"}
    assert boot["version"]==VERSION and boot["host"]=="127.0.0.1"
    codec=Codec(bytes.fromhex(boot["key"]),boot["session"],"caller")
    reader,writer=await asyncio.open_connection(boot["host"],boot["port"])
    async def rpc(kind,payload):
        writer.write((codec.encode(kind,payload)+"\n").encode())
        await writer.drain()
        raw=await asyncio.wait_for(reader.readline(),3)
        if not raw:
            return None
        return codec.decode(raw[:-1].decode())["payload"]
    try:
        assert await rpc("hello",{})==dict(code="ready")
        emit(dict(event="authenticated"))
        command=json.loads(await asyncio.to_thread(sys.stdin.buffer.readline,256))
        assert command==dict(op="run")
        reply=await rpc("request",dict(op="reserve",ref=boot["requests"][0]))
        fake_calls=[]
        def fake_sender():
            fake_calls.append("owned-fake-ack")
        if reply and reply["code"]=="reserved":
            sent=await rpc("request",dict(op="dispatch",ref=reply["ticketRef"]))
            assert sent==dict(code="dispatched")
            fake_sender()
        emit(dict(event="result",code=reply["code"] if reply else "connection_lost",fakeSenderCalls=len(fake_calls)))
        command=json.loads(await asyncio.to_thread(sys.stdin.buffer.readline,256))
        assert command==dict(op="stop")
    finally:
        writer.close()
        await writer.wait_closed()


async def probe():
    owned=Path(tempfile.mkdtemp(prefix="d2-broker-process-owned-",dir=ROOT/".runtime-cache"))
    now=lambda:int(time.monotonic()*1000)
    expiry=now()+20000
    children=[]
    selected=set()
    source=create_process_peer_source(enabled=True,is_current=lambda p:p in selected)
    broker=create_domain_broker(enabled=True,clock_ms=now)
    db=sqlite3.connect(owned/"quota.sqlite",isolation_level=None,timeout=.1)
    policy=dict(usageDay="2026-10-28",configuredLimit=100,initialUsed=0,revision="owned-policy-v1")
    cap,anchor=secrets.token_bytes(32),secrets.token_hex(24)
    initialize_owned_journal(enabled=True,connection=db,owner_cap=cap,anchor=anchor,
        usage_day=policy["usageDay"],configured_limit=100,initial_used=0)
    journal=open_domain_journal(enabled=True,connection=db,owner_cap=cap,anchor=anchor,
        expected_epoch=1,expected_policy=policy,clock_ms=now)
    result=dict(scope="one_owned_host_broker_two_owned_callers",passed=False,watchdogKills=0,
        globalHardLimitGuaranteed=False,ownedDirectory=str(owned),clientExits=[])

    async def spawn(is_client):
        args=[sys.executable,str(Path(__file__).resolve()),"--owned-client"] if is_client else [
            sys.executable,"-I","-c","import sys; print('owned-ready',flush=True);sys.stdin.buffer.readline()"]
        p=subprocess.Popen(args,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,cwd=ROOT,
            creationflags=subprocess.CREATE_NO_WINDOW)
        item=[p,None,is_client]
        children.append(item)
        selected.add(p)
        ready=await asyncio.wait_for(asyncio.to_thread(p.stdout.readline),5)
        assert ready.strip()==b"owned-ready"
        boot=object()
        item[1]=source.register(p,boot)
        return p,item[1],boot

    def write(p,value):
        p.stdin.write((json.dumps(value)+"\n").encode())
        p.stdin.flush()

    async def read(p):
        return json.loads(await asyncio.wait_for(asyncio.to_thread(p.stdout.readline),5))

    try:
        owner_process,owner,boot=await spawn(False)
        clients=[await spawn(True),await spawn(True)]
        key_proof,account,pool,store=(object() for _ in range(4))
        pub=create_domain_publication(enabled=True,key_lookup=lambda p:dict(account=account,pool=pool) if p is key_proof else None,
            peer_lookup=source.lookup)
        domain=pub.publish(key_proof,owner=owner,boot=boot,store=store,epoch=1,revision="pin-v1")
        parents,bounds={},{}
        directory=create_domain_directory(enabled=True,domain_lookup=pub.lookup,peer_lookup=source.lookup,
            parent_lookup=parents.get,bound_lookup=lambda p,r:bounds.get((p,r)),handover_lookup=lambda _:None,
            journal_lookup=lambda s,e:journal if s is store and e==1 else None,clock_ms=now)
        sessions=[]
        for index,(p,subject,caller_boot) in enumerate(clients):
            parent,request=object(),object()
            parents[parent]=dict(parent=parent,domain=domain,caller=subject,callerBoot=caller_boot,
                participant="qq" if index==0 else "desktop_chat",expiresAtMs=expiry,active=True)
            bounds[parent,request]=dict(parent=parent,request=request,inputBound=20,outputCap=40)
            admission=directory.admit(parent)
            def live(subject=subject):
                value=source.lookup(subject)
                return value["alive"] is True and value["closed"] is False
            sessions.append(broker.enroll(admission,(request,),caller_guard=live))
        await broker.start()
        for (p,_,_),session in zip(clients,sessions):
            write(p,broker.bootstrap(session))  # ephemeral credentials via private owned stdin ONLY
        ready=await asyncio.gather(*(read(p) for p,_,_ in clients))
        assert ready==[dict(event="authenticated")]*2
        assert all(p.poll() is None for p,_,_ in clients)
        for p,_,_ in clients:
            write(p,dict(op="run"))
        replies=await asyncio.gather(*(read(p) for p,_,_ in clients))
        assert sorted(r["code"] for r in replies)==["journal_exhausted","reserved"]
        assert sum(r["fakeSenderCalls"] for r in replies)==1
        assert journal.snapshot()["reservedTokens"]==60
        result.update(results=replies,simultaneousLiveCallers=True,reservedTokens=60,authenticated=broker.snapshot()["authenticated"])
        for p,_,_ in clients:
            write(p,dict(op="stop"))
        for p,subject,_ in clients:
            _,errors=await asyncio.to_thread(p.communicate,timeout=5)
            assert p.returncode==0 and not errors
            assert source.close_exited(subject)
            result["clientExits"].append(p.returncode)
        assert await broker.close()
        assert journal.snapshot()["usageUnknown"] and journal.snapshot()["reservedTokens"]==60
        result.update(disconnectUnknownRetained=True,broker=broker.snapshot())
        owner_process.stdin.write(b"stop\n")
        owner_process.stdin.flush()
        owner_process.communicate(timeout=5)
        assert source.close_exited(owner)
        assert source.snapshot()["ownedHandles"]==0 and source.snapshot()["originalHandlesPending"]==0
        assert not source.snapshot()["cleanupPending"]
        result.update(ownerExitCode=owner_process.returncode,peer=source.snapshot(),passed=True)
    finally:
        await broker.close()
        for p,subject,is_client in children:
            if p.poll() is None:
                try:
                    if is_client:
                        write(p,dict(op="stop"))
                        p.communicate(timeout=2)
                    else:
                        p.communicate(input=b"stop\n",timeout=2)
                except (subprocess.TimeoutExpired,BrokenPipeError):
                    p.kill()  # ONLY our exact Popen; a watchdog is not a passing probe
                    p.communicate(timeout=3)
                    result["watchdogKills"]+=1
            else:
                p.communicate(timeout=3)
            if subject is not None and not source.close_exited(subject):
                result["passed"]=False
        db.close()
        (owned/"result.json").write_text(json.dumps(result,indent=2),encoding="utf-8")
    assert result["passed"] and not result["watchdogKills"]
    return result


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    modes=parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--owned-client",action="store_true")
    modes.add_argument("--owned-broker-probe",action="store_true")
    options=parser.parse_args()
    if options.owned_client:
        asyncio.run(client())
    else:
        emit(asyncio.run(probe()))
