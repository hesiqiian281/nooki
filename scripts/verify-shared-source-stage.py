"""Hash/compile source-only delivery; no imports from app/config and no startup."""
import ast
import hashlib
import json
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
E=ROOT/'.runtime-cache/cross-channel-unify-20261114'
BASE=ROOT/'.runtime-cache/companion-ph1/candidate-ph1-r43-reminder-replies'
STAGE=E/'stage-source'
EXPECTED='11460e22ac933c0959245ea889dcd6fb938177f9717205211e3ab72713f82aef'

def sha(path):
    digest=hashlib.sha256()
    with path.open('rb') as stream:
        while block:=stream.read(1024*1024):digest.update(block)
    return digest.hexdigest()

def main():
    manifest_path=BASE/'manifest.json'
    if sha(manifest_path)!=EXPECTED:raise ValueError('frozen R43 manifest changed')
    manifest=json.loads(manifest_path.read_text(encoding='utf-8'))
    payload=(BASE/'bundle/win-unpacked').resolve()
    checked=0
    for rel,expected in manifest.items():
        parts=Path(rel).parts
        normalized=rel.replace('\\','/').lower()
        if normalized.startswith(('resources/engine/data/','resources/engine/logs/')) or any(
                part.lower()=='.env' or part.lower().endswith('.env') for part in parts):
            raise ValueError('manifest includes unapproved private-looking path; not read')
        path=payload/rel
        if not path.resolve(strict=True).is_relative_to(payload) or path.is_symlink():
            raise ValueError('payload identity changed')
        if sha(path)!=expected:raise ValueError('frozen R43 artifact changed')
        checked+=1
    source=json.loads((E/'stage-source-manifest.json').read_text(encoding='utf-8'))
    compiled=0;untouched_base=0
    for rel,item in source['files'].items():
        path=STAGE/rel
        if sha(path)!=item['after']:raise ValueError('staged source changed since freeze')
        if item['base']:
            if sha(ROOT/item['base'])!=item['before']:raise ValueError('retained baseline source changed')
            untouched_base+=1
        if rel.endswith('.py'):
            compile(path.read_text(encoding='utf-8'),str(path),'exec');compiled+=1
    preserved=[]
    for rel,names in (
        ('engine/core/dsh.py',{'DshSession','_dispatch_approval_frame','_approval_guard_loop','_ensure_approval_guard','_check_approval_guard','_approval_response','_events_mux_url'}),
        ('engine/plugins/console.py',{'_console_auth'})):
        before=ast.parse((ROOT/source['files'][rel]['base']).read_text(encoding='utf-8'))
        after=ast.parse((STAGE/rel).read_text(encoding='utf-8'))
        a={n.name:ast.dump(n,include_attributes=False) for n in before.body if isinstance(n,(ast.FunctionDef,ast.AsyncFunctionDef,ast.ClassDef)) and n.name in names}
        b={n.name:ast.dump(n,include_attributes=False) for n in after.body if isinstance(n,(ast.FunctionDef,ast.AsyncFunctionDef,ast.ClassDef)) and n.name in names}
        if a!=b or set(a)!=names:raise ValueError('original permission/transport body changed')
        preserved.extend(rel+':'+name for name in sorted(names))
    result={'schema':1,'delivery':'source_only_not_candidate','retained_r43_manifest':EXPECTED,
        'retained_payload_files':checked,'retained_source_files':untouched_base,
        'staged_source_files':len(source['files']),'compiled_python_files':compiled,
        'runtime_copied':False,'candidate_built':False,'user_profile_started':False,
        'original_permission_transport_bodies_unchanged':preserved,
        'source_manifest_sha256':sha(E/'stage-source-manifest.json')}
    (E/'source-integrity-final.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(result,ensure_ascii=False))

if __name__=='__main__':main()
