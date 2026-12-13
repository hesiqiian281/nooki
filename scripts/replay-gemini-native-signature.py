"""Offline saved-response replay only; cannot read keys, send or rewrite old records."""
import hashlib
import json
import os
from pathlib import Path
import sys
import uuid

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT/'.runtime-cache/companion-ab-experiment/native-c1-e6ef4bd74d8a4976ae7fa00c8ae3ba16/response.http.bin'
SOURCE_SHA = 'ba7c8e8cb795a4701f61045517a67b083e8d77b17186381c8856a242fe626920'
sys.dont_write_bytecode = True


def audit(event, args):
    if event.startswith('socket.') or event == 'subprocess.Popen':
        raise RuntimeError('signature_replay_external_io_denied')
    if event == 'open' and isinstance(args[0], (str, bytes, os.PathLike)):
        path = Path(os.fsdecode(args[0])).resolve()
        mode = args[1] if len(args)>1 and isinstance(args[1],str) else ''
        flags = args[2] if len(args)>2 and isinstance(args[2],int) else 0
        if path.name.lower() == 'api key.txt' or path.name.startswith('.env') or path.is_relative_to(ROOT/'engine/data'):
            raise RuntimeError('signature_replay_private_read_denied')
        writing = any(c in mode for c in 'wax+') or flags & (os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC|os.O_APPEND)
        if writing and path.is_relative_to(SOURCE.parent):
            raise RuntimeError('signature_replay_old_record_write_denied')


def main():
    sys.addaudithook(audit)
    probes = {}
    for label, event, args in (
        ('networkDenied','socket.getaddrinfo',('code0.ai',443,0,0,0)),
        ('keyReadDenied','open',(str(ROOT.parent/'api key.txt'),'r',0)),
        ('oldLedgerWriteDenied','open',(str(SOURCE.parent/'journal.jsonl'),'w',os.O_WRONLY))):
        try:sys.audit(event,*args)
        except RuntimeError:probes[label]=True
        else:raise AssertionError(label)
    sys.path.insert(0,str(ROOT/'scripts/lib'))
    import companion_ab_experiment as ab
    import companion_gemini_native as native
    raw=SOURCE.read_bytes()
    ab.require(hashlib.sha256(raw).hexdigest()==SOURCE_SHA,'signature_replay_source_changed')
    metadata={}
    result=native.from_native(raw,native_metadata=metadata)
    obj=ab.decode(raw);parts=obj['candidates'][0]['content']['parts']
    assert len(metadata['signatures'])==1
    for signature in metadata['signatures']:
        assert signature['value']==parts[signature['partIndex']]['thoughtSignature']
    target=ROOT/'.runtime-cache/companion-gemini-signature'/('replay-'+uuid.uuid4().hex)
    target.mkdir(parents=True,exist_ok=False)
    ab.write_new(target/'normalized-result.offline.json',result)
    ab.write_new(target/'native-metadata.offline.json',metadata)
    assert ab.read_json(target/'native-metadata.offline.json')==metadata
    assert ab.read_json(target/'normalized-result.offline.json')==result
    assert hashlib.sha256(SOURCE.read_bytes()).hexdigest()==SOURCE_SHA
    ab.write_new(target/'replay-evidence.json',dict(offlineOnly=True,
        source=SOURCE.relative_to(ROOT).as_posix(),sourceRawSHA256=SOURCE_SHA,
        originalBatchState='stopped_no_retry',originalCompleted=0,originalReclassified=False,
        signatureCount=len(metadata['signatures']),signatureLengths=[len(s['value']) for s in metadata['signatures']],
        signatureSHA256=[hashlib.sha256(s['value'].encode()).hexdigest() for s in metadata['signatures']],
        visibleContentSHA256=metadata['visibleContentSHA256'],fullVisibleBodyPreserved=True,
        savedReloadEqual=True,thoughtTextInReview=False,automaticFollowupPrepared=False,
        realCalls=0,credentialReads=0,guards=probes))
    print(json.dumps(dict(state='offline_replay_passed',directory=str(target),signatureCount=1,
        originalCompleted=0,realCalls=0,credentialReads=0)))
    return 0


if __name__=='__main__':
    raise SystemExit(main())
