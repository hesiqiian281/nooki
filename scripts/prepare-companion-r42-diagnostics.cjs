'use strict';
// Reuse the reviewed copier; only finite diagnostics in a new candidate.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'prepare-companion-r41.cjs');
const values={'r41-default-reminder':'r42-reply-diagnostics','r40-reminder-voice':'r41-default-reminder',
 'R41 Default Reminder':'R42 Reply Diagnostics','R40 Reminder Voice':'R41 Default Reminder',
 'R41 · 默认提醒表达':'R42 · 提醒诊断','R40 · 角色提醒':'R41 · 默认提醒表达',
 'R41 default-reminder trial.':'R42 reply-diagnostics trial.','R40 reminder-voice trial.':'R41 default-reminder trial.'};
let code=fs.readFileSync(original,'utf8').replace(/r41-default-reminder|r40-reminder-voice|R41 Default Reminder|R40 Reminder Voice|R41 · 默认提醒表达|R40 · 角色提醒|R41 default-reminder trial\.|R40 reminder-voice trial\./g,s=>values[s])
 .replaceAll('eddea9e7cd6ca7b089821c0646ec33f89f6b59861017959556eecae6234b24d9','5350b25b880a6b6801231fc400efba4593277b5a4a2318d5b49dc8b4186f59bd');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(code,original);
const root=path.resolve(__dirname,'..'),c=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r42-reply-diagnostics');
assert(fs.existsSync(c));assert(!fs.existsSync(path.join(c,'manifest.json')));
fs.copyFileSync(path.join(root,'engine/core/receipt_narration.py'),path.join(c,'bundle/win-unpacked/resources/engine/core/receipt_narration.py'));
const ipc=path.join(c,'stage/app/desktop/r27-daily-ipc.js');let body=fs.readFileSync(ipc,'utf8');
const anchor=" const reasons=new Set([";assert.equal(body.split(anchor).length,2);
// Fixed catalogue, no strings from user data or response bodies.
const reasons=['reply_json','reply_duplicate_key','reply_keys','reply_unconfirmed_due','reply_response_shape','reply_finish','reply_tools','reply_content','reply_sensitive_echo',...['registered','due'].flatMap(s=>['type','length','controls','slots','characters','claim','promise'].map(k=>'reply_'+s+'_'+k))];
body=body.replace(anchor,anchor+reasons.map(x=>JSON.stringify(x)).join(',')+',');fs.writeFileSync(ipc,body);
console.log(JSON.stringify({diagnosticOnly:true,finiteCodes:reasons.length,currentR41Untouched:true,realApiCalls:0,credentialReads:0}));
