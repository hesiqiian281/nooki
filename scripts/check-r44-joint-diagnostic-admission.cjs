'use strict';
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const e=path.resolve(__dirname,'../.runtime-cache/r44-joint-diagnostic-20261114');
assert.equal(Number(fs.readFileSync(path.join(e,'diagnostic-first.log.exit'),'utf8').trim()),0);
const original=path.join(__dirname,'check-r44-joint-admission.cjs');
const code=fs.readFileSync(original,'utf8').replaceAll('r44-joint-start-audit-20261114','r44-joint-diagnostic-20261114');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(code,original);
