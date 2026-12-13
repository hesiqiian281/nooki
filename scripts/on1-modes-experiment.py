"""One reviewed 24-request O/N1 batch. No preparation command grants spending."""
import argparse
import ipaddress
import json
import os
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[1]
sys.dont_write_bytecode=True
sys.path.insert(0,str(ROOT/'scripts/lib'))
import companion_ab_experiment as ab
import companion_on1_modes_entry as entry


def install_live_audit(folder,auth_id=entry.AUTH_ID):
    """Restrict this process to the reviewed inputs, one key open and fixed host."""
    state=dict(keyFileOpens=0,dnsLookups=0,connections=0)
    scopes={entry.AUTH_ID:25,'on1resume20261110firsttls':13}
    ab.require(auth_id in scopes,'audit_scope_unknown')
    reads={(ROOT/name).resolve() for name in (*entry.SOURCE_FILES,
        'scripts/lib/companion_on1_modes_continuation.py','scripts/on1-modes-continuation.py')}
    reads.add((ROOT/entry.SOURCE).resolve())
    if auth_id=='on1resume20261110firsttls':
        parent=ROOT/'.runtime-cache/companion-ab-experiment'/entry.RUN_NAME
        reads.update((parent/name).resolve() for name in (
            'journal.jsonl','receipt.json','binding.json','currency.json','failure.json','jobs.json',
            'materials.json','configuration.nonsecret.json'))
        proof=ROOT/'.runtime-cache/companion-dsh-prompt-review/on1-continuation-check-20261110-0720'
        reads.update((proof/name).resolve() for name in (
            'budget-source.used-by-original-run.py.txt','cli-source.used-by-original-run.py.txt'))
    key=entry.KEY_PATH.resolve()
    claim=(folder.parent/(auth_id+'.claim.json')).resolve()
    def audit(event,args):
        if event=='subprocess.Popen':raise ab.Denied('child_process_denied')
        if event=='socket.getaddrinfo':
            ab.require(args[0]=='api.deepseek.com' and args[1]==443 and state['dnsLookups']<scopes[auth_id],'network_scope_denied')
            state['dnsLookups']+=1
        if event=='socket.connect':
            address=args[1]
            ab.require(isinstance(address,tuple) and address[1]==443 and ipaddress.ip_address(address[0]).is_global
                       and state['connections']<state['dnsLookups'],'connection_scope_denied')
            state['connections']+=1
        if event in ('socket.sendto','socket.sendmsg'):raise ab.Denied('datagram_denied')
        if event=='open' and isinstance(args[0],(str,bytes,os.PathLike)):
            path=Path(os.fsdecode(args[0])).resolve()
            mode=args[1] if len(args)>1 and isinstance(args[1],str) else ''
            flags=args[2] if len(args)>2 and isinstance(args[2],int) else 0
            write=any(c in mode for c in 'wax+') or flags&(os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC|os.O_APPEND)
            if path==key:
                ab.require(not write and state['keyFileOpens']==0,'credential_open_denied')
                state['keyFileOpens']+=1;return
            if path.is_relative_to(folder.resolve()) or path==claim:return
            ab.require(not write,'write_outside_batch_denied')
            if path in reads:return
            if any(path.is_relative_to(Path(prefix).resolve()) for prefix in (sys.prefix,sys.base_prefix)):return
            raise ab.Denied('read_outside_batch_denied')
    sys.addaudithook(audit)
    return state


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command',choices=['run'])
    parser.parse_args()
    folder=ROOT/'.runtime-cache/companion-ab-experiment'/entry.RUN_NAME
    grant=ab.read_json(folder/'grant.json')
    entry.validate(ROOT,folder,grant,entry.time.time())
    install_live_audit(folder)
    receipt=entry.run(ROOT,folder)
    print(json.dumps(receipt,ensure_ascii=False))
    return 0 if receipt['completed']==24 else 2


if __name__=='__main__':
    try:raise SystemExit(main())
    except BaseException as error:
        if isinstance(error,SystemExit):raise
        print(json.dumps(dict(state='blocked_no_retry',diagnostic=ab.failure_record(error,'preflight'))))
        raise SystemExit(2) from None
