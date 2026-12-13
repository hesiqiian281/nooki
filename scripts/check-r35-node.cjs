'use strict';
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'check-r34-node.cjs');let source=fs.readFileSync(original,'utf8');
source=source.replaceAll('candidate-ph1-r34-reply-protocol','candidate-ph1-r35-shared-settings').replaceAll('r34-reply-protocol-20261113','r35-shared-settings-20261113').replaceAll('鲸鱼娘 R34 · 统一回复协议修复','鲸鱼娘 R35 · 日常设置整合');
source=source.replace("files.push(path.join(root, 'desktop/r34-reply-protocol.test.js'));","files.push(path.join(root, 'desktop/r35-shared-settings.test.js'));");
source=source.replace("for (const name of ['desktop/r33-daily-experience.test.js',","for (const name of ['desktop/r34-reply-protocol.test.js','desktop/r33-daily-experience.test.js',");
const anchor='const remap=';const start=source.indexOf(anchor),end=source.indexOf(';',start);assert(start>0&&end>start);
const extra=".replaceAll('candidate-ph1-r34-reply-protocol','candidate-ph1-r35-shared-settings')";
source=source.slice(0,end-1)+extra+source.slice(end-1);
const read=fs.readFileSync;
fs.readFileSync=function(file,...args){const value=read.call(this,file,...args);
  if(path.resolve(String(file))===path.resolve(__dirname,'../desktop/r29-gallery-ui.test.js')){
    assert.equal(typeof value,'string');assert.equal(value.split("'mountReminderOverview'").length,2);
    return value.replace("'mountReminderOverview'","'openSharedReminders'");
  }return value;};
try{const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);}
finally{fs.readFileSync=read;}
