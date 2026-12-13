from pathlib import Path
import difflib,shutil
root=Path.cwd();base=root/'.runtime-cache/r26-source-before';target=root/'.runtime-cache/companion-ph1/candidate-ph1-r26-natural-capabilities';app=target/'stage/app';eng=target/'bundle/win-unpacked/resources/engine'
for rel in ['core/natural_capability_router.py','core/desktop_daily_delivery.py','core/r26_capability_host.py']:
 shutil.copyfile(root/'engine'/rel,eng/rel)
for rel in ['desktop/r26-capability-ipc.js','desktop/r26-dsh-session.js','desktop/r26-dsh-router.js','desktop/r26-dsh-result.js','desktop/r26-dsh-chat-bridge.js','ui/r26-capabilities.js']:
 shutil.copyfile(root/rel,app/rel)
def delta(rel,dest):
 old=(base/rel).read_text(encoding='utf-8').splitlines(True);new=(root/rel).read_text(encoding='utf-8').splitlines(True);value=dest.read_text(encoding='utf-8');count=0
 for tag,a,b,c,d in difflib.SequenceMatcher(None,old,new,autojunk=False).get_opcodes():
  if tag=='equal':continue
  done=False
  for context in (2,1,0):
   before=''.join(old[max(0,a-context):a]);after=''.join(old[b:b+context]);needle=before+''.join(old[a:b])+after;replace=before+''.join(new[c:d])+after
   if needle and value.count(needle)==1:
    value=value.replace(needle,replace,1);done=True;count+=1;break
  assert done,(rel,tag,a,b)
 dest.write_text(value,encoding='utf-8');print(rel,count)
for rel in ['engine/plugins/desktop_app.py','desktop/ipc-app.js','desktop/preload.js','ui/app.js']:
 delta(rel,(eng/rel[7:]) if rel.startswith('engine/') else app/rel)
p=app/'ui/index.html';s=p.read_text(encoding='utf-8');assert '<script src="app.js"></script>' in s;s=s.replace('<script src="app.js"></script>','<script src="r26-capabilities.js"></script><script src="app.js"></script>',1);p.write_text(s,encoding='utf-8')
print('R26 module/chat/UI deltas integrated')
