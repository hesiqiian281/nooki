"""Read only an explicit list of frozen source files. Never import the app."""
from pathlib import Path
import ast
import hashlib
import json
import re

root=Path(__file__).resolve().parents[1]
candidate=root/'.runtime-cache/companion-ph1/candidate-ph1-r40-reminder-voice'
engine=candidate/'bundle/win-unpacked/resources/engine'
app=candidate/'stage/app'
manifest=json.loads((candidate/'manifest.json').read_text(encoding='utf-8'))
proof=json.loads((candidate/'asar-stage-proof.json').read_text(encoding='utf-8'))
engine_files=('core/config.py','core/desktop_relation.py','core/relation.py','core/personas.py',
    'core/desktop_memory.py','core/desktop_recall.py','core/memory.py','core/persona_memory_link.py',
    'core/persona_chat_context.py','core/chatlog.py','core/memes.py','core/sticker_retrieval.py',
    'core/r29_gallery_host.py','core/r29_legacy_gallery.py','core/qq_sticker_selection.py',
    'core/reminders.py','core/r28_delivery_contract.py','core/r28_runtime.py','core/receipt_narration.py',
    'core/r28_proactive_generation.py','core/desktop_proactive_outbox.py','core/chat_service.py','core/llm.py',
    'core/r24_dsh.py','plugins/desktop_app.py','plugins/deepseek_chat.py','plugins/reminder_cmd.py',
    'plugins/proactive.py','plugins/memory_cmd.py','plugins/sticker_cmd.py','plugins/dsh_bridge.py')
app_files=('desktop/daily-release.js','desktop/r27-daily-ipc.js','desktop/r28-host-view.js',
    'desktop/r37-native-consent.js','desktop/r37-background.js','desktop/computer-notify.js',
    'desktop/r26-dsh-chat-bridge.js','desktop/ipc-chat.js','desktop/runtime-status-export.js','desktop/preferences.js','ui/app.js')
rows={}
for kind,folder,names,mapping,prefix in [('E',engine,engine_files,manifest,'resources/engine/'),('A',app,app_files,proof,'')]:
    for name in names:
        p=folder/name;raw=p.read_bytes();sha=hashlib.sha256(raw).hexdigest()
        assert sha==mapping[prefix+name],('frozen source mismatch',name)
        code=raw.decode('utf-8');definitions=[]
        if name.endswith('.py'):
            tree=ast.parse(code)
            def walk(nodes,parent=''):
                for node in nodes:
                    if isinstance(node,(ast.FunctionDef,ast.AsyncFunctionDef,ast.ClassDef)):
                        qualified=parent+node.name;definitions.append({'name':qualified,'line':node.lineno})
                        if isinstance(node,ast.ClassDef):walk(node.body,qualified+'.')
            walk(tree.body)
        else:
            definitions=[{'name':m[1],'line':code.count('\n',0,m.start())+1} for m in re.finditer(r'\bfunction\s+(\w+)\s*\(',code)]
        rows[kind+'/'+name]={'sha256':sha,'lines':len(code.splitlines()),'definitions':definitions}
result={'revision':'ph1-r40-reminder-voice','candidateManifestSha256':hashlib.sha256((candidate/'manifest.json').read_bytes()).hexdigest(),
    'sourceFiles':rows,'privateDataRead':False,'appImported':False,'networkCalls':0,'runtimeSettingsIndependentlyRead':False,
    'runtimeEvidenceSource':'user supplied finite diagnostic summary; not a process-exit assertion'}
out=root/'.runtime-cache/r41-default-reminder-20261114/audit-source-map.json'
out.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps({'sourceFiles':len(rows),'hashesMatchFrozenR40':True,'appImported':False,'privateReads':0,'networkCalls':0}))
