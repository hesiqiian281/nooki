"""Apply reviewed narrow root changes to the exact R38-derived code stage."""
from pathlib import Path
import ast
import hashlib
import json

root=Path(__file__).resolve().parents[1]
e=root/'.runtime-cache/r39-inline-receipts-20261114'
candidate=root/'.runtime-cache/companion-ph1/candidate-ph1-r39-inline-receipts'
engine=candidate/'bundle/win-unpacked/resources/engine'
before=json.loads((e/'source-before.json').read_text(encoding='utf-8'))
def sha(value):return hashlib.sha256(value).hexdigest()
for name in ('engine/core/desktop_reply_protocol.py','engine/core/r26_capability_host.py',
             'desktop/r26-capability-ipc.js','ui/r26-capabilities.js'):
    target=engine/name[7:] if name.startswith('engine/') else candidate/'stage/app'/name
    assert sha(target.read_bytes()) in {before[name],sha((root/name).read_bytes())}, ('root/candidate baseline mismatch',name)
    target.write_bytes((root/name).read_bytes())
new=engine/'core/inline_receipt.py'
assert not new.exists() or new.read_bytes()==(root/'engine/core/inline_receipt.py').read_bytes()
new.write_bytes((root/'engine/core/inline_receipt.py').read_bytes())

def method(source,classname,name):
    tree=ast.parse(source)
    cls=next(node for node in tree.body if isinstance(node,ast.ClassDef) and node.name==classname)
    node=next(n for n in cls.body if isinstance(n,(ast.FunctionDef,ast.AsyncFunctionDef)) and n.name==name)
    return ''.join(source.splitlines(keepends=True)[node.lineno-1:node.end_lineno])

runtime=engine/'core/r28_runtime.py';code=runtime.read_text(encoding='utf-8')
old=method(code,'CapabilityHost','observe')
replacement=method((root/'engine/core/r28_runtime.py').read_text(encoding='utf-8'),'CapabilityHost','observe')
anchor='                return (line,self._card('
assert replacement.count(anchor)==1
legacy=('                if not r26_capability_host.inline_receipt.is_context(receipt):\n'
        '                    from .receipt_narration import limited\n'
        '                    line=await limited(identity,request_id,text,line)\n')
replacement=replacement.replace(anchor,legacy+anchor)
assert code.count(old)==1
code=code.replace(old,replacement)
anchor='        if self.inbox.shared:\n            from . import reminders, receipt_narration'
guarded='        if self.inbox.shared and not r26_capability_host.inline_receipt.is_context(rec.get(\'inline_receipt\')):\n            from . import reminders, receipt_narration'
assert code.count(anchor)+code.count(guarded)==1
code=code.replace(anchor,guarded)
runtime.write_text(code,encoding='utf-8',newline='\n')

app=engine/'plugins/desktop_app.py';code=app.read_text(encoding='utf-8')
anchor='                        from core import desktop_reply_protocol\n                        chat_request = desktop_reply_protocol.prepare'
assert code.count(anchor)==1
code=code.replace(anchor,'                        from core import desktop_reply_protocol, inline_receipt\n'
    '                        receipt_offer = (inline_receipt.capture(identity, request_id, user_message_id, text,\n'
    '                            now=time.time(), deadline=natural_snapshot.context.deadline) if capability_eligible else None)\n'
    '                        chat_request = desktop_reply_protocol.prepare')
anchor='                            allow_action=capability_eligible,catalog=r28_catalog,'
assert code.count(anchor)==1
code=code.replace(anchor,'                            allow_action=capability_eligible,catalog=r28_catalog,receipt_offer=receipt_offer,')
anchor='                            allow_action=capability_eligible,catalog=r28_catalog)'
assert code.count(anchor)==1
code=code.replace(anchor,'                            allow_action=capability_eligible,catalog=r28_catalog,receipt_offer=receipt_offer)')
anchor="**({'action':protocol_reply.action} if natural_snapshot is not None and protocol_reply is not None else {})"
assert code.count(anchor)==1
code=code.replace(anchor,"**({'action':protocol_reply.action,'receipt':protocol_reply.receipt} if natural_snapshot is not None and protocol_reply is not None else {})")
app.write_text(code,encoding='utf-8',newline='\n')
files=['core/inline_receipt.py','core/desktop_reply_protocol.py','core/r26_capability_host.py','core/r28_runtime.py','plugins/desktop_app.py']
for name in files:ast.parse((engine/name).read_text(encoding='utf-8'),filename=name)
result={'candidate':'ph1-r39-inline-receipts','engine':{n:sha((engine/n).read_bytes()) for n in files},
    'stage':['desktop/r26-capability-ipc.js','ui/r26-capabilities.js'],
    'legacyNarratorPreservedOutsideInlineContext':True,'inlinePathUsesNoNarrator':True,
    'rootDesktopAppUnchanged':sha((root/'engine/plugins/desktop_app.py').read_bytes())==before['engine/plugins/desktop_app.py']}
(e/'integration.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
print(json.dumps(result))
