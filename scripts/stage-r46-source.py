"""Seed an exact, reviewable overlay from frozen R45, never from dirty root code."""
from pathlib import Path
import hashlib
import json
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / '.runtime-cache/companion-ph1/candidate-ph1-r45-startup-log'
REPLAY=any(arg in sys.argv for arg in ('--replay','--replay-final'))
OUT = ROOT / '.runtime-cache/r46-shared-proactive-dsh-20261114' / ('replay-final-source' if '--replay-final' in sys.argv else 'replay-source' if REPLAY else 'stage-source')
ENGINE = ['core/shared_proactive.py', 'core/desktop_proactive_outbox.py',
          'core/r24_dsh.py', 'core/dsh.py', 'core/desktop_reply_protocol.py',
          'core/natural_capability_router.py', 'plugins/proactive.py',
          'webadmin/index.html']
APP = ['desktop/r24-readonly-task.js', 'desktop/r24-work-host.js',
       'desktop/r26-dsh-router.js', 'desktop/r26-dsh-chat-bridge.js',
       'desktop/r26-dsh-result.js', 'desktop/r28-work-progress.js',
       'desktop/preload.js', 'desktop/r27-daily-ipc.js',
       'ui/r27-daily-ui.js', 'ui/r28-work-progress-ui.js', 'ui/app.js']

def main():
    assert not OUT.exists(), 'stage already exists; preserve it and review patches'
    proof = {}
    for rel, source in ([('engine/' + n, BASE/'bundle/win-unpacked/resources/engine'/n) for n in ENGINE]
                        + [(n, BASE/'stage/app'/n) for n in APP]):
        dest = OUT / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        data = source.read_bytes()
        dest.write_bytes(data)
        proof[rel] = hashlib.sha256(data).hexdigest()
    if not REPLAY:(OUT.parent/'source-baseline.json').write_text(json.dumps(proof, indent=2), encoding='utf-8')
    patch=ROOT/'scripts/fixtures/r46-source.patch'
    if patch.exists():
        lines=patch.read_text(encoding='utf-8').splitlines(keepends=True);i=0
        allowed=set(proof)|{'desktop/dsh-directory-facts.js','desktop/dsh-directory-list.js','desktop/dsh-readonly-errors.js'}
        while i<len(lines):
            assert lines[i].startswith('--- ');i+=1
            assert lines[i].startswith('+++ b/');rel=lines[i][6:].strip();i+=1
            assert rel in allowed and '..' not in Path(rel).parts
            file=OUT/rel;old=file.read_text(encoding='utf-8').splitlines(keepends=True) if file.exists() else []
            pos=0;result=[]
            while i<len(lines) and not lines[i].startswith('--- '):
                match=re.match(r'@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@',lines[i]);assert match,lines[i]
                start=max(0,int(match[1])-1);assert start>=pos;result.extend(old[pos:start]);pos=start;i+=1
                while i<len(lines) and not lines[i].startswith(('@@ ','--- ')):
                    marker,line=lines[i][0],lines[i][1:];i+=1
                    if marker in ' -':assert pos<len(old) and old[pos]==line,(rel,pos);pos+=1
                    if marker in ' +':result.append(line)
                    assert marker in ' +-'
            result.extend(old[pos:]);file.parent.mkdir(parents=True,exist_ok=True);file.write_bytes(''.join(result).encode('utf-8'))
        manifest=json.loads((OUT.parent/'source-manifest.json').read_text(encoding='utf-8'))
        for rel,item in manifest.items():assert hashlib.sha256((OUT/rel).read_bytes()).hexdigest()==item['after'],rel
        print('Exact patch replay verified:',len(manifest))
    print('Frozen R45 source overlay:', len(proof), 'files')

if __name__ == '__main__':
    main()
