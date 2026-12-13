'use strict';
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'run-r44-joint-isolated.cjs');
let code=fs.readFileSync(original,'utf8').replaceAll('r44-joint-start-audit-20261114','r44-startup-log-fix-20261114');
const anchor='readiness:ready,admission,pythonGuard:python,failure,timedOut,';assert.equal(code.split(anchor).length,2);
code=code.replace(anchor,"attemptNumber:3,purpose:'isolated_startup_logging_fix_verification',ioDiagnostics:own('io-denials.json'),"+anchor);
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(code,original);
