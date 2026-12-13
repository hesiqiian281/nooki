'use strict';
// R35 actual renderer/preload/IPC scaffold, adding only the read-only build
// button chain. Its fake HTTP response is captured from actual mounted Python.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'probe-r35-settings.cjs');let wrapper=fs.readFileSync(original,'utf8');
wrapper=wrapper.replaceAll('candidate-ph1-r35-shared-settings','candidate-ph1-r36-build-identity')
 .replaceAll('r35-shared-settings-20261113','r36-build-identity-20261113').replaceAll("'ui-r35'","'ui-r36'");
function identity(){
 once("      const ownedOrigin='http://127.0.0.1:18298';",`      const ownedOrigin='http://127.0.0.1:18298';
      const captured=fs.readFileSync(path.join(evidence,'candidate-routes.log'),'utf8').split(/\\r?\\n/).filter(s=>s.startsWith('{"kind": "r36-build-capture"')).map(s=>JSON.parse(s));
      assert.equal(captured.length,1);assert.equal(captured[0].revision,'ph1-r36-build-identity');
      let buildReply=captured[0].response;const buildReceipts=[];
      const priorBuildRequest=deps.requestApi;
      deps.requestApi=async(route,options)=>{if(route==='/app/api/r28/build'){
        assert.equal(options.headers['x-dsh-host-token'],'synthetic-host-token');assert(!options.method);
        buildReceipts.push({route,revision:buildReply.revision});return buildReply;
      }return priorBuildRequest(route,options);};
      for(const name of [...registered].filter(n=>n.startsWith('r28:'))){ipcMain.removeHandler(name);registered.delete(name);}
      require(path.join(appRoot,'desktop/r28-daily-ipc')).registerIpc({handle},{...deps,hostToken:'synthetic-host-token'});
`);
 once('      const layout = await evaluate(',`      await evaluate("document.querySelector('.r29-gallery-header button').click();setPage('settings');document.getElementById('gallery-management').open=true;document.getElementById('gallery-management').scrollIntoView({block:'center'})");
      await until("(() => {const b=Array.from(document.querySelectorAll('#gallery-management button')).find(b=>b.textContent==='核对实际后端'),r=b.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight&&document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===b;})()",'build diagnostic button must be visible in original settings details');
      await evaluate("Array.from(document.querySelectorAll('#gallery-management button')).find(b=>b.textContent==='核对实际后端').click()");
      await until("document.getElementById('gallery-management').textContent.includes('实际后端：ph1-r36-build-identity')",'actual renderer/preload/IPC build chain must confirm its captured mounted backend');
      assert.equal(buildReceipts.length,1);await capture('synthetic-build-confirmed.png');
      buildReply={...captured[0].response,revision:'ph1-r35-shared-settings'};
      await evaluate("Array.from(document.querySelectorAll('#gallery-management button')).find(b=>b.textContent==='核对实际后端').click()");
      await until("document.getElementById('gallery-management').textContent.includes('后端标识未确认')",'wrong backend must remain unconfirmed');
      assert.equal(buildReceipts.length,2);await capture('synthetic-build-mismatch.png');
      await evaluate("setPage('chat');document.getElementById('open-chat-gallery').click()");
      await until("document.querySelectorAll('.r29-gallery-choice').length===64&&document.querySelector('.r29-gallery-choice img')?.naturalWidth>0",'return to original picker after read-only diagnostic');
      const layout = await evaluate(`);
}
const anchor=" once('        diagnosticChats,safeDiagnostic,diagnosticLayout,'";assert.equal(wrapper.split(anchor).length,2);
wrapper=wrapper.replace(anchor,'('+identity.toString()+')();\n'+anchor);
wrapper=wrapper.replace('sharedSettingSaves,originalManagerOnly:true','sharedSettingSaves,buildReceipts,buildIdentityChecked:true,wrongBuildRejected:true,originalManagerOnly:true');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(wrapper,original);
