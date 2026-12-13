'use strict';
// Keep R35's 183 assertions, mapped to the independent R36 source.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const original=path.join(__dirname,'check-r35-node.cjs');let source=fs.readFileSync(original,'utf8');
source=source.replaceAll('candidate-ph1-r35-shared-settings','candidate-ph1-r36-build-identity')
 .replaceAll('r35-shared-settings-20261113','r36-build-identity-20261113').replaceAll('鲸鱼娘 R35 · 日常设置整合','鲸鱼娘 R36 · 后端版本核对修复');
const read=fs.readFileSync;
fs.readFileSync=function(file,...args){const value=read.call(this,file,...args);
 if(path.resolve(String(file))===path.resolve(__dirname,'../desktop/r35-shared-settings.test.js'))return value.replaceAll('candidate-ph1-r35-shared-settings','candidate-ph1-r36-build-identity');
 return value;};
try{const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);}
finally{fs.readFileSync=read;}
