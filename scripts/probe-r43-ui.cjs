'use strict';
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const original=path.join(__dirname,'probe-r41-ui.cjs');
const code=fs.readFileSync(original,'utf8').replaceAll('candidate-ph1-r41-default-reminder','candidate-ph1-r43-reminder-replies').replaceAll('r41-default-reminder-20261114','r43-reminder-replies-20261114').replaceAll('ui-r41','ui-r43');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(code,original);
