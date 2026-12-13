'use strict';
// Reuse the actual hidden renderer/preload/native-IPC scaffold, only settings here.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const original=path.join(__dirname,'probe-r37-ui.cjs');
let source=fs.readFileSync(original,'utf8').replaceAll('candidate-ph1-r37-natural-background','candidate-ph1-r40-reminder-voice')
 .replaceAll('r37-natural-background-stickers-20261113','r40-reminder-voice-20261114').replaceAll('ui-r37','ui-r40');
source=source.replace('let dueReady=false,dueAck=false;const saves=[],apiCalls=[];','let dueReady=false,dueAck=false;const saves=[],apiCalls=[],approvedLimits=[];');
source=source.replace("if(route==='/app/api/r28/receipt/config')return", "if(route==='/app/api/r28/receipt/config')approvedLimits.push(JSON.parse(options.body).limits);\n  if(route==='/app/api/r28/receipt/config')return");
source=source.replace('本次许可已确认','本次提醒表达许可已确认');
source=source.replace("   await capture('settings-1100.png');",
 "   await evaluate(\"document.getElementById('r40-maxCalls').scrollIntoView({block:'center'})\");await delay(200);await capture('reminder-controls-1100.png');");
const button="   const voices=()=>";if(source.split(button).length!==2)throw Error('voice fixture anchor');
source=source.replace(button,"   await evaluate(\"document.getElementById('r40-maxCalls').value='2';document.getElementById('r40-budgetMicros').value='4220000';document.getElementById('r40-hours').value='4'\");\n"+button);
const begin=source.indexOf("   deps.preferences={...deps.preferences,r37Notify_reply:true"),end=source.indexOf('   fs.writeFileSync(path.join(profile,\'result.json\')');
if(begin<0||end<begin)throw Error('limited fixture scope anchor');
source=source.slice(0,begin)+`   assert.deepEqual(approvedLimits,[{maxCalls:2,budgetMicros:4220000,hours:4}]);
   assert(nativeDialogs[0].detail.includes('4 小时'));assert(nativeDialogs[0].detail.includes('到点不新增调用'));
   assert.deepEqual(errors,[]);assert.deepEqual(diagnostics,[]);
   const result={ok:true,sealed,actualRenderer:true,actualPreload:true,nativeIpc:true,configurableLimitsVerified:true,
    nativeConfirmationIsFake:true,approvedLimits,settingsSaves:saves.length,errors,diagnostics,blocked,apiCalls,
    realApiCalls:0,keyReads:0,qqOperations:0,userProfileOpened:false,profile};
`+source.slice(end);
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
