"""Explicit owned process fixture; never an application startup path."""
import json
import os
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parent.parent
sys.path.insert(0,str(ROOT/'engine'))
from core.local_agent_crash_store import CONTRACT,open_crash_store  # noqa: E402

BINDING=dict(domainId='d'*48,epoch=1,usageDay='2026-10-29',configuredLimit=100,initialUsed=0,revision=CONTRACT)


def main():
    if len(sys.argv)!=4 or sys.argv[1]!='--owned-crash-store':return 2
    path=Path(sys.argv[2]).resolve();stage=sys.argv[3]
    if (path.parent.parent!=ROOT/'.runtime-cache' or not path.parent.name.startswith('crash-store-owned-')
            or path.name!='ledger.bin' or stage not in {'hold','reserve','dispatch','settle','settle_lost_ack'}):return 2
    store=open_crash_store(enabled=True,contract=CONTRACT,host_path=path,binding=BINDING)
    try:
        if stage!='hold':
            ticket=store.ledger.reserve(parent_id='a'*48,attempt_id='b'*48,participant='local_candidate',
                input_bound=20,output_cap=40,expires_at_ms=store.now_ms()+10000,request_hash='c'*64)
            if stage!='reserve':store.ledger.dispatch(ticket)
            if stage in {'settle','settle_lost_ack'}:
                store.ledger.settle(ticket,request_hash='c'*64,usage_day=BINDING['usageDay'],receipt_id='e'*64,
                    prompt_tokens=10,completion_tokens=5,total_tokens=15)
            if stage=='settle_lost_ack':os._exit(7)  # actual durable settle, no application ACK or finally
        print(json.dumps(dict(ownedCrashFixture=True,stage=stage,pid=os.getpid(),state=store.snapshot())),flush=True)
        sys.stdin.readline()  # parent deliberately kills ONLY this owned child
    finally:
        if not store.close():return 3
    return 0


if __name__=='__main__':sys.exit(main())
