"""Freeze only the reviewed R45 overlay as a replayable source patch."""
from pathlib import Path
import ast
import difflib
import hashlib
import json
ROOT=Path(__file__).resolve().parents[1]
E=ROOT/'.runtime-cache/r46-shared-proactive-dsh-20261114'
BASE=ROOT/'.runtime-cache/companion-ph1/candidate-ph1-r45-startup-log'
OUT=E/'stage-source'
baseline=json.loads((E/'source-baseline.json').read_text(encoding='utf-8'))
new={'desktop/dsh-directory-facts.js','desktop/dsh-directory-list.js','desktop/dsh-readonly-errors.js'}
actual={p.relative_to(OUT).as_posix() for p in OUT.rglob('*') if p.is_file()}
assert actual==set(baseline)|new
patch=[];manifest={}
for rel in sorted(actual):
    dest=OUT/rel
    text=dest.read_text(encoding='utf-8')
    dest.write_bytes(text.encode('utf-8'))
    source=(BASE/'bundle/win-unpacked/resources'/rel if rel.startswith('engine/') else BASE/'stage/app'/rel)
    before=source.read_text(encoding='utf-8') if rel in baseline else ''
    if rel in baseline:assert hashlib.sha256(source.read_bytes()).hexdigest()==baseline[rel]
    assert before!=text,rel+' should be an actual change'
    if rel.endswith('.py'):ast.parse(text,filename=rel)
    patch.extend(difflib.unified_diff(before.splitlines(keepends=True),text.splitlines(keepends=True),
                 fromfile='a/'+rel if before else '/dev/null',tofile='b/'+rel,n=3))
    manifest[rel]={'before':baseline.get(rel),'after':hashlib.sha256(dest.read_bytes()).hexdigest()}
target=ROOT/'scripts/fixtures/r46-source.patch'
assert not target.exists(),'frozen patch already exists; preserve and inspect it'
target.write_bytes(''.join(patch).encode('utf-8'))
(E/'source-manifest.json').write_text(json.dumps(manifest,indent=2),encoding='utf-8')
print('Frozen source files:',len(manifest),'patch bytes:',target.stat().st_size)
