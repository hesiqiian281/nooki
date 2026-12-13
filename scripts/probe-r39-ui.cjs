'use strict';
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const original=path.join(__dirname,'probe-r37-ui.cjs');
let source=fs.readFileSync(original,'utf8').replaceAll('candidate-ph1-r37-natural-background','candidate-ph1-r39-inline-receipts')
 .replaceAll('r37-natural-background-stickers-20261113','r39-inline-receipts-20261114').replaceAll('ui-r37','ui-r39');
const route="  if(route==='/app/api/chat'){";
if(source.split(route).length!==2)throw Error('fixture route anchor changed');
source=source.replace(route,`  if(route==='/app/api/capability/decision'){
   const body=JSON.parse(options.body);assert.deepEqual(body,{proposalId:'owned-inline-cancel',personaId:A,decision:'cancel'});
   return{ok:true,capability:{status:'cancelled',personaId:A,title:'合成回执',detail:'已取消，没有保存。<img src=x onerror=alert(1)>',receiptLead:'嗯，'}};
  }
`+route);
const at='   for(const width of [900,1280])';
if(source.split(at).length!==2)throw Error('fixture renderer anchor changed');
source=source.replace(at,`   for(const n of ['app:capability-decision','app:daily-inbox','app:daily-ack']){ipcMain.removeHandler(n);registered.delete(n);}
   require(path.join(appRoot,'desktop/r26-capability-ipc')).registerIpc({handle},deps);
   await evaluate("(()=>{const row=document.createElement('div');row.id='owned-inline-receipt';document.body.append(row);WhaleCapabilities.render(row,{status:'pending',personaId:'p_12345678',proposalId:'owned-inline-cancel',expiresAt:Date.now()/1000+60,title:'合成审批原字段',detail:'确认后才会保存；不发送QQ。'},'p_12345678');const buttons=row.querySelectorAll('button');buttons[buttons.length-1].click();})()");
   await until("document.getElementById('owned-inline-receipt').textContent.includes('嗯，已取消，没有保存。')",'actual receipt preload/IPC/renderer');
   assert.equal(await evaluate("document.querySelector('#owned-inline-receipt img')===null"),true);
   assert.equal(await evaluate("document.getElementById('owned-inline-receipt').textContent.includes('<img src=x onerror=alert(1)>')"),true);
   assert.equal(await evaluate("Array.from(document.querySelectorAll('#owned-inline-receipt p')).some(p=>p.textContent==='已取消')"),true);
`+at);
source=source.replace('settingsSaves:saves.length','inlineReceiptHardFieldsVerified:true,settingsSaves:saves.length');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
