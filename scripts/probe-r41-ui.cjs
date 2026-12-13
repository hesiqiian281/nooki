'use strict';
// Original hidden renderer/preload; finite fake status only, no business calls.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const original=path.join(__dirname,'probe-r37-ui.cjs');
let source=fs.readFileSync(original,'utf8').replaceAll('candidate-ph1-r37-natural-background','candidate-ph1-r41-default-reminder').replaceAll('r37-natural-background-stickers-20261113','r41-default-reminder-20261114').replaceAll('ui-r37','ui-r41');
source=source.replace("generation:{runtime_permit:false}};","generation:{runtime_permit:false},reminderNarration:{mode:'automatic',processOnly:true,entered:3,providerStarted:2,httpStarted:1,completed:1,lastReason:'timeout',secret:'MUST-NOT-CROSS-IPC'}};");
const start=source.indexOf('   const voices=()=>'),end=source.indexOf("   fs.writeFileSync(path.join(profile,'result.json')");
if(start<0||end<start)throw Error('exact settings scaffold anchor');
source=source.slice(0,start)+`   await evaluate("Array.from(document.querySelectorAll('#page-settings button')).find(x=>x.textContent==='核对提醒表达状态').click()");
   await until("document.getElementById('page-settings').textContent.includes('运输开始 1')",'actual status IPC');
   assert.equal(nativeDialogs.length,0);assert.equal(apiCalls.filter(x=>x.endsWith('/receipt/config')).length,0);
   assert.equal(await evaluate("document.getElementById('r40-maxCalls')===null"),true);
   assert.equal(await evaluate("document.getElementById('page-settings').textContent.includes('MUST-NOT-CROSS-IPC')"),false);
   for(const width of [1100,900]){window.setSize(width,800);await evaluate("Array.from(document.querySelectorAll('#page-settings button')).find(x=>x.textContent==='核对提醒表达状态').scrollIntoView({block:'center'})");await delay(150);await capture('settings-'+width+'.png');}
   assert.deepEqual(errors,[]);assert.deepEqual(diagnostics,[]);
   const result={ok:true,sealed,actualRenderer:true,actualPreload:true,actualStatusIpc:true,noIndependentReceiptDialog:true,noQuotaControls:true,statusFiltered:true,settingsSaves:saves.length,errors,diagnostics,blocked,apiCalls,realApiCalls:0,keyReads:0,qqOperations:0,userProfileOpened:false,profile};
`+source.slice(end);
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
