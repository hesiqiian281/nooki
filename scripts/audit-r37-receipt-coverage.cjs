'use strict';
// Static sealed-package evidence only. No application, model, logs, config or user data.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto'),asar=require('@electron/asar'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),candidate=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r37-natural-background'),bundle=path.join(candidate,'bundle/win-unpacked');
const out=path.join(root,'.runtime-cache/r37-receipt-coverage-audit-20261113');assert(!fs.existsSync(path.join(out,'sealed-source-evidence.json')));fs.mkdirSync(out,{recursive:true});
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const manifest=read(path.join(candidate,'manifest.json')),proof=read(path.join(candidate,'asar-stage-proof.json'));
for(const [n,h]of Object.entries(manifest))assert.equal(hash(fs.readFileSync(path.join(bundle,n))),h,n);
const references={};
function capture(name,source,needles){const lines=source.split(/\r?\n/);const found={};for(const needle of needles){const indexes=lines.flatMap((v,i)=>v.includes(needle)?[i]:[]);assert(indexes.length,name+': '+needle);found[needle]=indexes.map(i=>({line:i+1,excerpt:lines.slice(Math.max(0,i-2),Math.min(lines.length,i+4)).join('\n')}));}references[name]={sha256:hash(Buffer.from(source)),locations:found};return source;}
function js(name,needles){const bytes=asar.extractFile(path.join(bundle,'resources/app.asar'),name.split('/').join(path.sep));assert.equal(hash(bytes),proof[name]);return capture('app.asar/'+name,bytes.toString('utf8'),needles);}
function py(name,needles){const n='resources/engine/'+name,bytes=fs.readFileSync(path.join(bundle,n));assert.equal(hash(bytes),manifest[n]);return capture(n,bytes.toString('utf8'),needles);}
js('desktop/r37-native-consent.js',['仅可信登记/限制回执','最多2次','没有许可或超过3秒','群聊不借用许可']);
py('core/receipt_narration.py',['class Narrator','async def registered','async def qq_registered','async def limited','def due_text','request=ReceiptRequest','generator._finish']);
py('core/r28_runtime.py',['receipt_narration.registered','line=await limited','due_text(item','due_text(row','async def receipt_provider']);
py('plugins/reminder_cmd.py',['receipt_narration.qq_registered','receipt_narration.due_text']);
py('core/r26_capability_host.py',['async def _list','async def _search','async def observe','async def decision','已取消，没有保存','执行结果不确定']);
py('core/r24_dsh.py',['async def model','async def finish','len(broker.rows)!=2','summary=','append_verified']);
js('desktop/r24-readonly-task.js',['仅把 QQ.exe','最多2次请求','saved?.text || text','catch { return']);
js('desktop/r26-dsh-result.js',['function receipt','narrative: statement','summaryContext:']);
js('desktop/r26-dsh-router.js',["text: '本鲸查到了：'"]);
js('desktop/r26-dsh-chat-bridge.js',['function takeSummary','summaries.set','const fail =']);
js('desktop/r28-work-progress.js',['function complete',"narrative:'本鲸查到了：'"]);
js('desktop/preload.js',['function r28WorkProgress',"narrative: '本鲸查到了：'"]);
js('ui/r28-work-progress-ui.js',['const LABELS','value.result.narrative','可能已经发生模型调用']);
js('ui/app.js',['function renderBackgroundTasks','task.result ?','const message = task.status','const labels = {']);
js('ui/computer-task-ui.js',['读取授权候选失败','授权']);
js('ui/r26-capabilities.js', ['const labels=','status.textContent=labels[next.status]']);
js('ui/r28-daily-ui.js',['表情未能显示，文字回复已保留']);
py('plugins/deepseek_chat.py',["if delivered_text and delivery_complete:","表情发送未确认，文字回复已保留"]);
const protocol=py('core/desktop_reply_protocol.py',["set(obj)!={'version','reply','memory','action','sticker'}",'def failure_note','本轮未执行提醒']);
assert(!protocol.includes("'receipt_template'"));
const summaryUses=[];for(const name of Object.keys(proof).filter(n=>/^(desktop|ui)\/.*\.(js|mjs)$/.test(n))){const s=asar.extractFile(path.join(bundle,'resources/app.asar'),name.split('/').join(path.sep)).toString('utf8');for(const m of s.matchAll(/\b(?:[A-Za-z_$][\w$]*\.)?takeSummary\s*\(/g)){summaryUses.push({file:name,line:s.slice(0,m.index).split('\n').length,declaration:s.slice(Math.max(0,m.index-10),m.index).endsWith('function ')});}}
assert.equal(summaryUses.length,1);assert.equal(summaryUses[0].declaration,true);
const status=spawnSync('git',['status','--short','--untracked-files=all'],{cwd:root,encoding:'utf8',windowsHide:true});assert.equal(status.status,0);fs.writeFileSync(path.join(out,'git-before.txt'),status.stdout,{flag:'wx'});
fs.writeFileSync(path.join(out,'sealed-source-evidence.json'),JSON.stringify({revision:'ph1-r37-natural-background',manifestSha256:hash(fs.readFileSync(path.join(candidate,'manifest.json'))),verifiedArtifacts:Object.keys(manifest).length,references,summaryUses,
 codeChanged:false,candidateChanged:false,testsRun:0,staticInspectionOnly:true,realApiCalls:0,credentialReads:0,privateDataReads:0,qqOperations:0,old319LedgerReadOrWritten:false},null,2),{flag:'wx'});
console.log(JSON.stringify({revision:'ph1-r37-natural-background',verifiedArtifacts:Object.keys(manifest).length,sourceReferences:Object.keys(references).length,takeSummaryConsumers:0,testsRun:0,staticInspectionOnly:true,codeChanged:false,candidateChanged:false,realApiCalls:0,out}));
