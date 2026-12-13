'use strict';
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const original=path.join(__dirname,'run-r32-ui-probe.cjs');
const code=fs.readFileSync(original,'utf8').replaceAll('probe-r32-chat.cjs','probe-r33-daily.cjs').replaceAll('r32-chat-repairs-20261112','r33-daily-experience-20261112');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(code,original);
