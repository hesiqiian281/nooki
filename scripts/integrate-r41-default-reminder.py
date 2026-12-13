"""Only reminder presentation, its original status/setting entry, and transport."""
from pathlib import Path
import ast
import hashlib
import json

root=Path(__file__).resolve().parents[1]
prior=root/'.runtime-cache/companion-ph1/candidate-ph1-r40-reminder-voice'
candidate=root/'.runtime-cache/companion-ph1/candidate-ph1-r41-default-reminder'
engine=candidate/'bundle/win-unpacked/resources/engine';app=candidate/'stage/app'
old_engine=prior/'bundle/win-unpacked/resources/engine';old_app=prior/'stage/app'
e=root/'.runtime-cache/r41-default-reminder-20261114'
assert not (candidate/'manifest.json').exists(),'sealed candidate immutable'

def replace(code,old,new):
    assert code.count(old)==1,('anchor',old[:85],code.count(old))
    return code.replace(old,new)

(engine/'core/receipt_narration.py').write_bytes((root/'engine/core/receipt_narration.py').read_bytes())
(app/'desktop/r37-native-consent.js').write_bytes((root/'desktop/r37-native-consent.js').read_bytes())
code=(old_engine/'core/r28_runtime.py').read_text(encoding='utf-8')
tree=ast.parse(code);node=next(n for n in tree.body if isinstance(n,ast.AsyncFunctionDef) and n.name=='receipt_provider')
old=''.join(code.splitlines(keepends=True)[node.lineno-1:node.end_lineno])
code=replace(code,old,"async def receipt_provider(identity,request):\n    from .receipt_narration import model_provider\n    return await model_provider(identity,request)\n")
code=replace(code,"'generation':state,'note':","'generation':state,'reminderNarration':self.narrator.status(identity),'note':")
code=replace(code,'        async def shutdown():\n','        async def shutdown():\n            await _daily.narrator.close()\n')
code=replace(code,"if action=='receipt':return host.narrator.configure(identity,body['enabled'],body['limits'])",
    "if action=='receipt':return JSONResponse({'ok':False,'error':'receipt_uses_existing_settings'},status_code=410)")
(engine/'core/r28_runtime.py').write_text(code,encoding='utf-8',newline='\n');ast.parse(code)

code=(old_engine/'core/llm.py').read_text(encoding='utf-8')
start=code.index("    receipt_only = kw.get('r40_receipt') is True")
end=code.index('    if kw.get("r24_raw")',start)
code=code[:start]+'''    receipt_raw=kw.get('receipt_raw') is True
    if 'receipt_raw' in kw and (not receipt_raw or not callable(kw.get('receipt_guard'))
            or not callable(kw.get('receipt_observer')) or model != config.MODEL
            or type(kw.get('retry_limit')) is not int or kw['retry_limit'] != 0
            or kw.get('max_tokens') != config.MAX_TOKENS
            or kw.get('response_format') != {'type':'json_object'} or kw.get('tools') is not None):
        raise LLMError('receipt_transport_contract')
'''+code[end:]
code=replace(code,'    def assert_recipient():\n','    def assert_recipient():\n        if receipt_raw:kw[\'receipt_guard\']()\n')
code=replace(code,'pinned_headers = _headers() if expected_revision is not None or policy is not None else None',
    'pinned_headers = _headers() if expected_revision is not None or policy is not None or receipt_raw else None')
code=replace(code,'        if receipt_only:payload.update(thinking={"type":"disabled"})\n        else:payload.update(thinking={"type":"enabled"}, reasoning_effort="max", parallel_tool_calls=False)',
    '        payload.update(thinking={"type":"enabled"}, reasoning_effort="max", parallel_tool_calls=False)')
# Keep the real send observer immediately adjacent to the existing single POST.
lines=code.splitlines(keepends=True)
indices=[i for i,line in enumerate(lines) if 'resp = await client.post(url, json=payload,' in line]
assert len(indices)==1
i=indices[0];indent=lines[i][:len(lines[i])-len(lines[i].lstrip())]
lines.insert(i,indent+"if receipt_raw:kw['receipt_observer']('http_started')\n")
code=''.join(lines)
code=code.replace('if policy is not None else e','if policy is not None or receipt_raw else e')
code=code.replace('if policy is not None:\n            logger.exception', 'if policy is not None or receipt_raw:\n            logger.exception')
code=replace(code,'        if policy is not None:\n            logger.warning("自然记忆候选传输或响应格式失败，没有自动重试。")',
    '        if policy is not None or receipt_raw:\n            logger.warning("有界表达传输或响应格式失败，没有自动重试。")')
code=replace(code,'        if policy is not None:\n            logger.debug("候选用量记录失败，未输出异常正文。")',
    '        if policy is not None or receipt_raw:\n            logger.debug("用量记录失败，未输出异常正文。")')
code=replace(code,'    if kw.get("r24_raw"):\n        return data','    if kw.get("r24_raw") or receipt_raw:\n        return data')
(engine/'core/llm.py').write_text(code,encoding='utf-8',newline='\n');ast.parse(code)

code=(old_engine/'plugins/reminder_cmd.py').read_text(encoding='utf-8')
code=replace(code,"""            from core import persona_memory_link
            identity=persona_memory_link.for_qq(scope)
            if identity:
                from dataclasses import replace
                identity=replace(identity,scope=scope)
                text=receipt_narration.bound_due_text(identity,it,str(it.get('occurrence') or when).replace('T',' '),text)
""","""            try:identity=receipt_narration.qq_identity(scope)
            except receipt_narration.VoiceUnavailable:identity=None
            if identity:
                text=receipt_narration.bound_due_text(identity,it,str(it.get('occurrence') or when).replace('T',' '),text)
""")
code=replace(code,"spoken=await receipt_narration.qq_registered(scope,item,'')",
    "spoken=await receipt_narration.qq_registered(scope,item,'',persona_id=ctx.state.get('chat_persona_id',''),route_text=ctx.text)")
(engine/'plugins/reminder_cmd.py').write_text(code,encoding='utf-8',newline='\n');ast.parse(code)

code=(old_app/'desktop/r27-daily-ipc.js').read_text(encoding='utf-8')
old=next(line for line in code.splitlines() if line.startswith('function settings('))
new="""function reminderStatus(raw){
 const reasons=new Set(['none','entered','provider_started','http_started','complete','cached_expression','provider_unavailable','model_not_configured','global_disabled','global_budget','item_changed','identity_changed','source_changed','configuration_changed','event_inflight','event_already_attempted','timeout','revoked','client_failure','reply_invalid','usage_unknown','shutdown','fallback','group_unchanged']);
 if(raw?.mode!=='automatic'||raw.processOnly!==true||!reasons.has(raw.lastReason)||!['entered','providerStarted','httpStarted','completed'].every(k=>Number.isSafeInteger(raw[k])&&raw[k]>=0))return null;
 return {mode:'automatic',processOnly:true,entered:raw.entered,providerStarted:raw.providerStarted,httpStarted:raw.httpStarted,completed:raw.completed,lastReason:raw.lastReason};
}
function settings(raw,pid){const p=raw?.policy,voice=reminderStatus(raw?.reminderNarration);return raw?.ok===true && raw.personaId===pid && p && typeof p.enabled==='boolean' && Number.isSafeInteger(p.epoch) && p.epoch>=0 ? {ok:true,settings:{personaId:pid,enabled:p.enabled,epoch:p.epoch,runtimeAuthorized:raw.generation?.runtime_permit===true,...(voice?{reminderNarration:voice}:{})}}:error();}"""
code=replace(code,old,new)
(app/'desktop/r27-daily-ipc.js').write_text(code,encoding='utf-8',newline='\n')

code=(old_app/'ui/app.js').read_text(encoding='utf-8').replace('r40-reminder-voice','r41-default-reminder').replace('R40 · 角色提醒','R41 · 默认提醒表达')
start=code.index("const r37Voice=document.createElement('button')")
end=code.index("$('page-settings').append(r37Settings);",start)+len("$('page-settings').append(r37Settings);")
code=code[:start]+"""const r41VoiceNote=document.createElement('p'),r41VoiceRead=document.createElement('button'),r41VoiceStatus=document.createElement('p');
r41VoiceNote.textContent='提醒创建结果默认交当前角色与现有模型表达，不使用独立许可、次数或金额门槛，也不借主动消息额度。遵循原提醒总开关和模型全局设置；失败或超时回原事实，不重复创建。到点复用预备说法，不新增调用。';
r41VoiceRead.type='button';r41VoiceRead.className='text-button';r41VoiceRead.textContent='核对提醒表达状态';
r41VoiceRead.addEventListener('click',async()=>{
 const pid=state.personaId;if(r41VoiceRead.disabled||!/^p_[a-f0-9]{8}$/.test(pid||''))return;r41VoiceRead.disabled=true;
 try{const value=await window.whaleApp.getProactiveSettings(pid);if(state.personaId!==pid)return;const v=value?.settings?.reminderNarration;
  r41VoiceStatus.textContent=v?.mode==='automatic'?'当前角色本进程：进入表达 '+v.entered+'，模型函数 '+v.providerStarted+'，运输开始 '+v.httpStarted+'，完成 '+v.completed+'；最近代码：'+v.lastReason+'。计数不等于供应商送达或扣费证明。':'当前状态未核实，不能据此判断是否调用。';
 }catch{if(state.personaId===pid)r41VoiceStatus.textContent='当前状态未核实；未自动重试，不代表程序退出。';}finally{r41VoiceRead.disabled=false;}
});r37Settings.append(r41VoiceNote,r41VoiceRead,r41VoiceStatus);$('page-settings').append(r37Settings);"""+code[end:]
(app/'ui/app.js').write_text(code,encoding='utf-8',newline='\n')

result={'revision':'ph1-r41-default-reminder','onlyReminderChanges':True,'R40Preserved':True,
    'independentReminderPermit':False,'independentReminderMoneyOrCountGate':False,'oldGeneratorLedgerModified':False,
    'newPrivateMemoryPermission':False,'groupRouteExpanded':False,'realApiCalls':0,'keyReads':0}
(e/'integration.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
print(json.dumps(result))
