'use strict';
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'prepare-companion-r41.cjs');
const values={'r41-default-reminder':'r43-reminder-replies','r40-reminder-voice':'r42-reply-diagnostics',
 'R41 Default Reminder':'R43 Reminder Replies','R40 Reminder Voice':'R42 Reply Diagnostics',
 'R41 · 默认提醒表达':'R43 · 提醒回复修复','R40 · 角色提醒':'R42 · 提醒诊断',
 'R41 default-reminder trial.':'R43 reminder-replies trial.','R40 reminder-voice trial.':'R42 reply-diagnostics trial.'};
let code=fs.readFileSync(original,'utf8').replace(/r41-default-reminder|r40-reminder-voice|R41 Default Reminder|R40 Reminder Voice|R41 · 默认提醒表达|R40 · 角色提醒|R41 default-reminder trial\.|R40 reminder-voice trial\./g,s=>values[s])
 .replaceAll('eddea9e7cd6ca7b089821c0646ec33f89f6b59861017959556eecae6234b24d9','4fcebff087f9f7ebfeaed819f9d941a4c02abefda1f40480394b248176361228');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(code,original);
const root=path.resolve(__dirname,'..'),c=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r43-reminder-replies');
fs.copyFileSync(path.join(root,'engine/core/receipt_narration.py'),path.join(c,'bundle/win-unpacked/resources/engine/core/receipt_narration.py'));
const p=path.join(c,'stage/app/ui/app.js');let text=fs.readFileSync(p,'utf8');
const old='到点复用预备说法，不新增调用。';assert.equal(text.split(old).length,2);
text=text.replace(old,'创建与到点分别校验、分别回退；短表达由主机补齐事实。到点复用预备说法，不新增调用。');
assert(text.includes("，完成 '+v.completed"));text=text.replace("，完成 '+v.completed","，至少一侧可用 '+v.completed");fs.writeFileSync(p,text);
