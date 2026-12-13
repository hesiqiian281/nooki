'use strict';
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const original=path.join(__dirname,'probe-r40-backend.cjs');
const source=fs.readFileSync(original,'utf8').replaceAll('candidate-ph1-r40-reminder-voice','candidate-ph1-r43-reminder-replies').replaceAll('r40-reminder-voice-20261114','r43-reminder-replies-20261114').replaceAll('r40_backend_offline.py','r43_backend_offline.py').replaceAll('ph1-r40-reminder-voice','ph1-r43-reminder-replies');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
