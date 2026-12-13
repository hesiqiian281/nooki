'use strict';
// Existing sealed renderer/preload fixture, with R46 metadata and local facts.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'probe-r44-ui.cjs');
let source=fs.readFileSync(original,'utf8').replaceAll('candidate-ph1-r44-shared-services','candidate-ph1-r46-shared-settings-dsh')
 .replaceAll('r44-shared-services-20261114','r46-completion-20261115').replaceAll('ui-r44','ui-r46');
source=source.replace('policy = { enabled: false','policy = { enabled: true').replaceAll('共用主动消息已关闭','共用主动消息已开启');
source=source.replace("idle: 1800, max_per_day: 2 };","idle: 1800, max_per_day: 2, diagnostics:{reason:'quiet_hours',checkedAt:10000,nextAt:12000,todayCount:1,qqState:'disconnected',desktopState:'unfocused',lastEvent:{status:'declined',destination:'qq_private',created:9500}} };");
const anchor='      await evaluate("setPage(\'chat\');refreshBackgroundTasks(true)");';assert.equal(source.split(anchor).length,2);
source=source.replace(anchor,`      assert.equal(await evaluate("document.getElementById('proactive-settings').textContent.includes('主机判定')"),true);
      assert.equal(await evaluate("document.getElementById('proactive-settings').textContent.includes('当前在共用静默时段')"),true);
      window.webContents.send('r28:work-progress',{id:'11111111-1111-1111-1111-111111111111',requestId:'owned-r46',personaId:A,operation:'directory_list',status:'completed',calls:2,events:[{phase:'approved',at:1},{phase:'completed',at:2}],result:{verified:true,facts:{count:1,total:2,entries:[{name:'合成目录-a.txt',kind:'file'},{name:'合成子目录',kind:'directory'}],truncated:false}}});
      await until("document.getElementById('message-list').textContent.includes('合成目录-a.txt')",'real sandbox preload local directory result');
      assert.equal(await evaluate("document.querySelector('#message-list ul')?.textContent.includes('合成子目录')"),true);
      await evaluate("(()=>{setPage('chat');const item=Array.from(document.querySelectorAll('#message-list li')).find(e=>e.textContent.includes('合成目录-a.txt'));item.scrollIntoView({block:'center'});})()");
      assert.equal(await evaluate("(()=>{const item=Array.from(document.querySelectorAll('#message-list li')).find(e=>e.textContent.includes('合成目录-a.txt'));const r=item.getBoundingClientRect();return r.width>0&&r.height>0&&r.top>=0&&r.top<innerHeight;})()"),true);
      await capture('local-directory-list.png');
`+anchor);
source=source.replace('relationManagementActualScript: true,','relationManagementActualScript: true, sharedDecisionActualIpc:true, directoryResultActualSandboxPreload:true,');
const shot="        await capture('shared-settings-' + width + '.png');";assert.equal(source.split(shot).length,2);
// The owned window stays hidden: its smooth-scroll animation does not advance
// with visible-window timing. Capture a settled location without altering CSS.
const scroll="pace.scrollIntoView({block:'center'});";assert.equal(source.split(scroll).length,2);
source=source.replace(scroll,"pace.scrollIntoView({block:'center',behavior:'instant'});");
source=source.replace(shot,`
        const scene=()=>evaluate("(()=>{const pace=Array.from(document.querySelectorAll('summary')).find(x=>x.textContent==='主动消息节奏');const nodes=[];for(let e=pace;e;e=e.parentElement){const r=e.getBoundingClientRect();nodes.push({id:e.id,tag:e.tagName,hidden:e.hidden,open:e.open,display:getComputedStyle(e).display,top:r.top,left:r.left,width:r.width,height:r.height,scrollTop:e.scrollTop,scrollHeight:e.scrollHeight,clientHeight:e.clientHeight});}const r=pace.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return{page:state.page,title:document.getElementById('page-title').textContent,innerWidth,innerHeight,dpr:devicePixelRatio,nodes,hit:hit?.tagName,paceVisible:r.width>0&&r.height>0&&r.top>=0&&r.bottom<=innerHeight&&hit===pace};})()");
        const immediate=await scene();fs.writeFileSync(path.join(profile,'settings-immediate-'+width+'.json'),JSON.stringify(immediate,null,2));
        await capture('shared-settings-' + width + '-immediate.png');
        await delay(250);
        const settled=await scene();fs.writeFileSync(path.join(profile,'settings-settled-'+width+'.json'),JSON.stringify(settled,null,2));
        assert.equal(settled.page,'settings');assert.equal(settled.paceVisible,true,'actual summary must be visible and hit-testable');
        await capture('shared-settings-' + width + '-settled.png');
`);
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(source,original);
