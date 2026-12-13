"""Prepare/run the single bounded O/N1 three-mode study, never production QQ."""
import argparse
import ipaddress
import json
import os
from pathlib import Path
import sys
import threading

ROOT=Path(__file__).resolve().parents[1]
sys.dont_write_bytecode=True;sys.path.insert(0,str(ROOT/'scripts/lib'))
import companion_ab_experiment as ab
import companion_scale_entry as entry
import companion_scale_materials as material


def install_audit(folder,*,carry=None):
    counters=dict(keyFileOpens=0,modelDNS=0,currencyDNS=0,connections=0)
    lock=threading.Lock()
    reads={(ROOT/n).resolve() for n in (*entry.SOURCE_FILES,
        *(material.MATERIAL+'/'+x for x in entry.INPUTS),entry.CURRENCY_SOURCE,entry.PRIOR_METADATA,*entry.PERSONA_INPUTS)}
    if carry:
        reads.add((ROOT/entry.profile(carry).INTAKE).resolve())
        reads.update((ROOT/carry['parent']/n).resolve() for n in carry['parentFilesSHA256'])
        reads.update((ROOT/n).resolve() for n in carry.get('ancestorFilesSHA256',{}))
    key=entry.credential.KEY_PATH.resolve()
    claim=(folder.parent/((entry.profile(carry).AUTH_ID if carry else material.AUTH_ID)+'.claim.json')).resolve()
    def audit(event,args):
        if event in ('subprocess.Popen','os.system','os.exec','os.posix_spawn'):
            raise ab.Denied('scale_subprocess_denied')
        if event=='socket.getaddrinfo':
            ticket=entry.NETWORK_TICKET
            with lock:
                kind=getattr(ticket,'kind',None)
                ab.require(kind in ('model','currency') and not ticket.dnsUsed
                    and args[0]=='api.deepseek.com' and args[1]==443,'scale_network_ticket')
                field='modelDNS' if kind=='model' else 'currencyDNS'
                bound=min(1152-carry['attempts'],carry['maxNewAttempts']) if carry and kind=='model' else (1152 if kind=='model' else 1)
                if carry and entry.profile_kind(carry)=='continuous500' and kind=='currency':bound=0
                ab.require(counters[field]<bound,'scale_network_count')
                ticket.dnsUsed=True;counters[field]+=1
        if event=='socket.connect':
            ticket=entry.NETWORK_TICKET;address=args[1]
            with lock:
                ab.require(getattr(ticket,'kind',None) in ('model','currency') and ticket.dnsUsed
                    and not ticket.connectUsed and address[1]==443
                    and ipaddress.ip_address(address[0]).is_global,'scale_connection_ticket')
                ticket.connectUsed=True;counters['connections']+=1
        if event in ('socket.sendto','socket.sendmsg'):raise ab.Denied('scale_datagram_denied')
        if event=='open' and isinstance(args[0],(str,bytes,os.PathLike)):
            path=Path(os.fsdecode(args[0])).resolve()
            mode=args[1] if isinstance(args[1],str) else '';flags=args[2] if isinstance(args[2],int) else 0
            write=any(c in mode for c in 'wax+') or flags&(os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC|os.O_APPEND)
            if path==key:
                with lock:
                    ab.require(not write and counters['keyFileOpens']==0,'scale_key_open_once')
                    counters['keyFileOpens']+=1
                return
            if path.is_relative_to(folder.resolve()) or path==claim:return
            ab.require(not write,'scale_write_outside_owned')
            if path in reads:return
            if any(path.is_relative_to(Path(p).resolve()) for p in (sys.prefix,sys.base_prefix)):return
            raise ab.Denied('scale_private_or_unlisted_read')
    sys.addaudithook(audit)
    return counters


def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('command',choices=['prepare','run'])
    args=parser.parse_args();folder=ROOT/'.runtime-cache/companion-ab-experiment'/material.RUN_NAME
    if args.command=='prepare':
        plan=entry.prepare(ROOT,folder)
        print(json.dumps(dict(state='unapproved_prepared',planSHA256=plan['planSHA256'])));return 0
    entry.context(ROOT,folder,entry.time.time())
    counters=install_audit(folder)
    result=entry.run(ROOT,folder)
    ab.write_new(folder/'process-audit.json',counters)
    print(json.dumps(result))
    return 0 if result['completed']==1152 else 2


if __name__=='__main__':
    try:raise SystemExit(main())
    except BaseException as error:
        if isinstance(error,SystemExit):raise
        print(json.dumps(dict(state='blocked_or_stopped',diagnostic=ab.failure_record(error,'runtime'))))
        raise SystemExit(2) from None
