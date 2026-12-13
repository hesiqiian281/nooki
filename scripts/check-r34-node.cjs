'use strict';
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'check-r33-node.cjs');let source=fs.readFileSync(original,'utf8');
source=source.replaceAll('candidate-ph1-r33-daily-experience','candidate-ph1-r34-reply-protocol').replaceAll('r33-daily-experience-20261112','r34-reply-protocol-20261113').replaceAll('鲸鱼娘 R33 · 提醒与日常体验','鲸鱼娘 R34 · 统一回复协议修复');
// Keep R33 regression assertions, but run their actual UI against R34.
const direct="files.push(path.join(root, 'desktop/r33-daily-experience.test.js'));";assert(source.includes(direct));source=source.replace(direct,"files.push(path.join(root, 'desktop/r34-reply-protocol.test.js'));");
const list="for (const name of ['desktop/r32-chat-parts.test.js',";assert(source.includes(list));source=source.replace(list,"for (const name of ['desktop/r33-daily-experience.test.js', 'desktop/r32-chat-parts.test.js',");
const readStart=source.indexOf('code=code.replace(readStep,readStep+'),readEnd=source.indexOf(';',readStart)+1;assert(readStart>0&&readEnd>readStart);
const remap=".replaceAll('candidate-ph1-r32-chat-repairs','candidate-ph1-r34-reply-protocol').replaceAll('candidate-ph1-r33-daily-experience','candidate-ph1-r34-reply-protocol')";
source=source.slice(0,readStart)+'code=code.replace(readStep,readStep+'+JSON.stringify(remap)+');'+source.slice(readEnd);
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
