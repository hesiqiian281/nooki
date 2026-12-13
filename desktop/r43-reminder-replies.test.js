'use strict';
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),{test}=require('node:test'),assert=require('node:assert/strict');
const original=path.join(__dirname,'r42-reply-diagnostics.test.js');
const source=fs.readFileSync(original,'utf8').replaceAll('candidate-ph1-r42-reply-diagnostics','candidate-ph1-r43-reminder-replies').replaceAll('ph1-r42-reply-diagnostics','ph1-r43-reminder-replies');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
test('settings describe separate result adoption and host facts, not a new permit',()=>{
 const code=fs.readFileSync(path.join(__dirname,'../.runtime-cache/companion-ph1/candidate-ph1-r43-reminder-replies/stage/app/ui/app.js'),'utf8');
 for(const text of ['创建与到点分别校验、分别回退','短表达由主机补齐事实','至少一侧可用'])assert(code.includes(text));
});
