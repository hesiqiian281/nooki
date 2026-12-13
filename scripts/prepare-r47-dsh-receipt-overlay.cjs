'use strict';
// Exact two-file derivative; never modifies the candidate or root business code.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r47-dsh-natural-proposal-20261115');
const base=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r47-sticker-protocol/bundle/win-unpacked/resources/engine');
const out=path.join(e,'overlay/engine');assert.equal(fs.existsSync(out),false,'overlay already exists');
const replacements={
 'core/shared_dsh_tasks.py':[[
  "        await desktop_background_tasks.manager.external_finish(task_id,status,result=summary)\n        if status=='completed':_readonly.pop(token,None)",
  "        outcome=await desktop_background_tasks.manager.external_finish(task_id,status,result=summary)\n        if status=='completed' and outcome.get('status')=='completed':_readonly.pop(token,None)\n        return outcome"]],
 'core/r24_dsh.py':[[
  "    await shared_dsh_tasks.readonly_finish(token,'completed' if 'facts' in body else 'unknown',summary if 'facts' in body else '')",
  "    record=await shared_dsh_tasks.readonly_finish(token,'completed' if 'facts' in body else 'unknown',summary if 'facts' in body else '')\n    if 'facts' in body and record is not None and record.get('status')!='completed':\n        raise BrokerDenied('task_record_unconfirmed')"],[
  "'work_not_complete','facts_invalid'} else",
  "'work_not_complete','facts_invalid','task_record_unconfirmed'} else"]]
};
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),files=[];
for(const [rel,changes] of Object.entries(replacements)){
 const bytes=fs.readFileSync(path.join(base,rel)),original=bytes.toString('utf8'),newline=original.includes('\r\n')?'\r\n':'\n';
 let text=original.replaceAll('\r\n','\n');
 for(const [a,b] of changes){assert.equal(text.split(a).length,2,rel+' exact patch anchor');text=text.replace(a,b);}
 const target=path.join(out,rel);fs.mkdirSync(path.dirname(target),{recursive:true});
 const result=Buffer.from(text.replaceAll('\n',newline));fs.writeFileSync(target,result);
 const backup=path.join(e,'baseline',rel);fs.mkdirSync(path.dirname(backup),{recursive:true});fs.writeFileSync(backup,bytes);
 files.push({file:rel,baselineSha256:hash(bytes),overlaySha256:hash(result),changes:changes.length});
}
fs.writeFileSync(path.join(e,'overlay-manifest.json'),JSON.stringify({scope:'isolated_two_file_derivative_only',candidateUnmodified:true,files},null,2));
console.log(JSON.stringify({overlay:out,files}));
