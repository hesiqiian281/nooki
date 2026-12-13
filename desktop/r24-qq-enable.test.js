'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {registerAppIpc}=require('./ipc-app');
test('QQ enable cancellation does not write preferences',async()=>{
 const handlers=new Map();let writes=0;const win={isDestroyed:()=>false};
 const deps={isTrustedMainFrame:()=>true,preferences:{qqChannelEnabled:false},mainWindow:win,dialog:{showMessageBox:async()=>({response:0})},writePreferences:()=>{writes++;},app:{isPackaged:false}};
 registerAppIpc({handle:(name,fn)=>handlers.set(name,fn)},deps);
 const result=await handlers.get('app:save-preferences')({}, {qqChannelEnabled:true});assert.equal(result.cancelled,true);assert.equal(writes,0);assert.equal(deps.preferences.qqChannelEnabled,false);
});
