'use strict';
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const original=path.join(__dirname,'run-r32-ui-probe.cjs');
const source=fs.readFileSync(original,'utf8').replaceAll('probe-r32-chat.cjs','probe-r36-identity.cjs').replaceAll('r32-chat-repairs-20261112','r36-build-identity-20261113');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
