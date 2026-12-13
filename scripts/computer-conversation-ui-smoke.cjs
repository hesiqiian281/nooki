'use strict';
// Actual renderer + synthetic API only. All network requests are denied. No user windows/input/model.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-conversation-ui-'));
app.setPath('userData', temporary); app.commandLine.appendSwitch('disable-gpu');
const watchdog = setTimeout(() => { process.stderr.write('Owned renderer test timed out\n'); app.exit(1); }, 90000);
app.whenReady().then(async () => {
  const window = new BrowserWindow({ show:false, width:1100, height:700,
    webPreferences:{ preload:path.join(__dirname, 'relation-layout-preload.cjs'), contextIsolation:true,
      nodeIntegration:false, sandbox:false, backgroundThrottling:false } });
  // Permit only the local source document/assets; no backend, model or website can be reached.
  window.webContents.session.webRequest.onBeforeRequest((details, callback) => callback({ cancel:! /^(file:|data:)/.test(details.url) }));
  const errors = [], results = [], screenshots = path.join(temporary, 'renders'); let exitCode = 0;
  window.webContents.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
  try {
    await window.loadFile(path.join(__dirname, '..', 'ui', 'index.html')); fs.mkdirSync(screenshots);
    for (const theme of ['deepsea', 'pearl']) for (const [width, height, zoom] of [[1100,700,1],[960,600,1],[1280,800,1.25]]) {
      process.stdout.write(`case ${theme} ${width}x${height} zoom=${zoom}\n`);
      window.setContentSize(width,height); window.webContents.setZoomFactor(zoom);
      const receipt = await window.webContents.executeJavaScript(`(async()=>{
        const get=id=>document.getElementById(id), tick=()=>new Promise(r=>setTimeout(r,80));
        document.documentElement.dataset.theme=${JSON.stringify(theme)};document.querySelector('[data-page="computer"]').click();
        const task='帮我搜索 Playwright 官方文档 <b>合成文本</b>', before=window.whaleLayoutFixture.preparationCalls();
        get('computer-work-input').value=task;get('computer-work-input').dispatchEvent(new Event('input'));get('computer-work-send').click();
        await tick();
        const user=[...document.querySelectorAll('.computer-message-user')].at(-1);
        if(!user||!user.textContent.includes(task)||user.querySelector('b'))throw Error('Missing immediate inert user echo');
        if(window.whaleLayoutFixture.preparationCalls()!==before+1||!get('computer-work-send').disabled)throw Error('Missing one pending preparation');
        if(get('computer-work-input').value!==''||!get('computer-work-input').readOnly)throw Error('Sent text did not leave the composer');
        get('computer-work-send').click();await tick();
        if(window.whaleLayoutFixture.preparationCalls()!==before+1)throw Error('Duplicate preparation');
        window.whaleLayoutFixture.emit('ComputerAssistStatus',{status:'running',targetDisplayName:'后台受控浏览器（静态只读）',message:'正在读取搜索结果',step:1,maxSteps:23,remainingSeconds:200,
          events:[{message:'思考：先读取结果摘要，再判断证据是否足够。'},{message:'web_read_search_results · 已调用',elapsedMs:120}]});
        window.whaleLayoutFixture.emit('ComputerWebTaskView',{version:1,phase:'partial',goalVerified:false,planRevision:1,nextDecision:'finish',missingInformation:[],
          subgoals:[{id:'search',title:'读取本次结果',tool:'web_read_search_results',status:'search_results_read',goalVerified:false}],
          answer:{kind:'bing-search-results',coverage:'visible-bing-organic-results',untrustedContent:true,goalVerified:false,externalNavigation:false,
            source:{title:'合成搜索结果',url:'https://www.bing.com/search?q=Playwright',generation:1,capturedAtMs:Date.now()},expiresAtMs:Date.now()+100,query:'Playwright',
            results:[{rank:1,title:'Playwright 官方文档（离线夹具）',url:'https://playwright.dev/docs/intro',snippet:'合成摘要，未请求网站或调用真实模型。'}]}});
        window.whaleLayoutFixture.emit('ComputerAssistStatus',{status:'partial',message:'摘要已返回，源站未打开；目标未全部验证。',step:2,maxSteps:23,remainingSeconds:0});
        if(get('computer-task-count').textContent!=='2/23 步 · 本次任务已结束')throw Error('Terminal counter lost or misleading timeout');
        window.whaleLayoutFixture.finishPreparation({ok:true,outcome:'partial',goalVerified:false,text:'摘要已返回，源站未打开；目标未全部验证。'});
        await tick();await tick();
        // Host strips operation evidence at expiry. The already accepted reading copy must survive.
        window.whaleLayoutFixture.emit('ComputerWebTaskView',{version:1,phase:'partial',goalVerified:false,planRevision:1,nextDecision:'finish',missingInformation:[],
          subgoals:[{id:'search',title:'读取本次结果',tool:'web_read_search_results',status:'search_results_read',goalVerified:false}]});await tick();
        const source=get('computer-work-live').parentElement.querySelector('.computer-retained-search');
        if(!source||!get('computer-source-answer').hidden)throw Error('Search reading copy missing or transient view returned');
        if(!source.querySelector('.computer-result-outcome').hidden)throw Error('Duplicated current final explanation');
        if([...document.querySelectorAll('.computer-retained-search')].slice(0,-1).some(node=>node.querySelector('.computer-result-outcome').hidden))throw Error('Archived explanation missing');
        const r=source.getBoundingClientRect(),content=get('computer-work-content').getBoundingClientRect();
        if(!source.checkVisibility()||r.top<content.top-1||r.top>=content.bottom)throw Error('Result not automatically revealed '+JSON.stringify({source:r.toJSON(),content:content.toJSON(),hidden:source.hidden,parent:source.parentElement.id,liveHidden:get('computer-work-live').hidden,html:get('computer-work-messages').textContent.slice(0,500)}));
        if(get('computer-events-details').open||get('computer-public-plan').open)throw Error('Verbose process expanded by default');
        get('computer-events-details').open=true;await tick();
        if(!get('computer-task-events').textContent.includes('web_read_search_results'))throw Error('Missing tool call');
        get('computer-events-details').open=false;
        const input=get('computer-work-input').getBoundingClientRect(),send=get('computer-work-send').getBoundingClientRect();
        if(input.bottom>innerHeight||send.bottom>innerHeight||send.right>innerWidth)throw Error('Composer clipped');
        const ratio=content.height/get('page-computer').getBoundingClientRect().height;
        if(ratio<.55)throw Error('Too little space for messages: '+ratio);
        return {theme:${JSON.stringify(theme)},width:${width},height:${height},zoom:${zoom},messageRatio:ratio,sourceVisible:true,
          userCount:document.querySelectorAll('.computer-message-user').length,toolRecords:get('computer-task-events').children.length};
      })()`);
      results.push(receipt);
      process.stdout.write(JSON.stringify(receipt)+'\n');
      if (width===1100) {
        window.webContents.invalidate(); await window.webContents.capturePage(undefined,{stayHidden:true});
        await new Promise(resolve=>setTimeout(resolve,150));
        fs.writeFileSync(path.join(screenshots, theme+'.png'),(await window.webContents.capturePage(undefined,{stayHidden:true})).toPNG());
      }
    }
    // A wall-clock check, not only a shortened fixture expiry: reading copies must outlive 15s.
    await new Promise(resolve=>setTimeout(resolve,16000));
    const afterSixteenSeconds=await window.webContents.executeJavaScript("document.querySelectorAll('.computer-retained-search').length===6 && [...document.querySelectorAll('.computer-retained-search')].every(node=>node.textContent.includes('合成摘要')&&node.textContent.includes('摘要已返回'))");
    assert.equal(afterSixteenSeconds,true);
    const question = await window.webContents.executeJavaScript(`(async()=>{
      const get=id=>document.getElementById(id),tick=()=>new Promise(r=>setTimeout(r,80));
      get('computer-work-input').value='合成目标选择任务';get('computer-work-input').dispatchEvent(new Event('input'));get('computer-work-send').click();await tick();
      const userCount=document.querySelectorAll('.computer-message-user').length;
      get('computer-work-settings-open').click();
      window.whaleLayoutFixture.askTarget();await tick();
      const panel=get('computer-question'),r=panel.getBoundingClientRect(),content=get('computer-work-content').getBoundingClientRect();
      const shown=panel.checkVisibility()&&r.top>=content.top-1&&r.top<content.bottom&&!get('computer-work-settings').open;
      get('computer-target-choice').value='a'.repeat(48);get('computer-target-choice').dispatchEvent(new Event('change'));
      get('computer-question-authorize').click();await tick();
      return {shown,answered:window.whaleLayoutFixture.answerCalls()===1,noSecondEcho:document.querySelectorAll('.computer-message-user').length===userCount,
        composerEmpty:get('computer-work-input').value==='',questionHidden:panel.hidden};
    })()`);
    assert.deepEqual(question,{shown:true,answered:true,noSecondEcho:true,composerEmpty:true,questionHidden:true});
    const expiry = await window.webContents.executeJavaScript(`(async()=>{
      const get=id=>document.getElementById(id), now=Date.now();
      window.whaleLayoutFixture.emit('ComputerWebTaskView',{version:1,phase:'partial',goalVerified:false,planRevision:1,nextDecision:'finish',missingInformation:[],
        subgoals:[],answer:{kind:'source-excerpts',coverage:'visible-main-blocks',untrustedContent:true,goalVerified:false,
          source:{title:'临时来源',url:'https://playwright.dev/docs/intro',generation:1,capturedAtMs:now},expiresAtMs:now+100,excerpts:[{blockIndex:0,text:'TRANSIENT-DO-NOT-ARCHIVE'}]}});
      await new Promise(r=>setTimeout(r,250));
      const gone=!get('computer-source-answer-excerpts').textContent.includes('TRANSIENT-DO-NOT-ARCHIVE');
      const expired=get('computer-source-answer-source').textContent.includes('已过期');
      get('computer-work-input').value='下一项合成任务';get('computer-work-input').dispatchEvent(new Event('input'));get('computer-work-send').click();
      await new Promise(r=>setTimeout(r,80));
      const noLeak=!get('computer-work-messages').textContent.includes('TRANSIENT-DO-NOT-ARCHIVE');
      window.whaleLayoutFixture.finishPreparation({ok:false,cancelled:true});return {gone,expired,noLeak};
    })()`);
    assert.deepEqual(expiry,{gone:true,expired:true,noLeak:true}); assert.deepEqual(errors,[]);
    const retention=await window.webContents.executeJavaScript(`(async()=>{
      const get=id=>document.getElementById(id),count=()=>document.querySelectorAll('.computer-retained-search').length;
      const historical=count();document.querySelector('.computer-retained-search button').click();const singleCleared=count()===historical-1;
      const now=Date.now(),view={version:1,phase:'partial',goalVerified:false,planRevision:1,nextDecision:'finish',missingInformation:[],subgoals:[],
        answer:{kind:'bing-search-results',coverage:'visible-bing-organic-results',untrustedContent:true,goalVerified:false,externalNavigation:false,
          source:{title:'手动清除夹具',url:'https://www.bing.com/search?q=Playwright',generation:1,capturedAtMs:now},expiresAtMs:now+100,query:'Playwright',
          results:[{rank:1,title:'仅阅读副本',url:'https://playwright.dev/docs/intro',snippet:'CLEAR-ME-NO-REPLAY'}]}};
      window.whaleLayoutFixture.emit('ComputerWebTaskView',view);
      get('computer-work-live').parentElement.querySelector('.computer-retained-search button').click();
      window.whaleLayoutFixture.emit('ComputerWebTaskView',view);
      const noReplay=!get('computer-work-messages').textContent.includes('CLEAR-ME-NO-REPLAY');
      await new Promise(r=>setTimeout(r,250));window.whaleLayoutFixture.emit('ComputerWebTaskView',{...view,answer:{kind:'bing-search-results',expired:true}});
      const noFalseExpiry=get('computer-source-answer').hidden;
      get('computer-clear-results').click();return {historical,singleCleared,noReplay,noFalseExpiry,allCleared:count()===0,buttonDisabled:get('computer-clear-results').disabled};
    })()`);
    assert.deepEqual(retention,{historical:6,singleCleared:true,noReplay:true,noFalseExpiry:true,allCleared:true,buttonDisabled:true});
    const failure=await window.webContents.executeJavaScript(`(async()=>{
      const get=id=>document.getElementById(id),message='普通字段写入已核验，但事务准备未完成；没有提交。';
      get('computer-work-input').value='自有失败消息回放';get('computer-work-input').dispatchEvent(new Event('input'));get('computer-work-send').click();
      await new Promise(r=>setTimeout(r,80));
      window.whaleLayoutFixture.emit('ComputerAssistStatus',{status:'failed',message,step:3,maxSteps:40,remainingSeconds:0});
      window.whaleLayoutFixture.emit('ComputerWebTaskView',{version:1,phase:'stopped',goalVerified:false,planRevision:0,nextDecision:'finish',missingInformation:[],subgoals:[]});
      window.whaleLayoutFixture.finishPreparation({ok:false,code:'site_coordination_incomplete',error:message});
      await new Promise(r=>setTimeout(r,120));
      return {visible:!get('computer-assist-status').hidden&&get('computer-assist-status-text').textContent===message,
        count:get('computer-task-count').textContent,stopped:get('computer-public-plan-summary').textContent.includes('已停止，任务未完成')};
    })()`);
    assert.deepEqual(failure,{visible:true,count:'3/40 步 · 本次任务已结束',stopped:true});
    const business=await window.webContents.executeJavaScript(`(async()=>{
      const get=id=>document.getElementById(id);
      get('computer-work-input').value='合成提交回执显示';get('computer-work-input').dispatchEvent(new Event('input'));get('computer-work-send').click();
      await new Promise(r=>setTimeout(r,80));
      const message='本次业务已核验：记录 record-1。';
      const view={version:1,phase:'partial',goalVerified:false,planRevision:2,nextDecision:'finish',missingInformation:[],
        subgoals:[{id:'fill',title:'填写普通字段',tool:'web_fill_site',status:'site_field_filled',goalVerified:false}],
        transaction:{status:'business-verified',attempted:true,responseStatus:201,goalVerified:false,recordId:'record-1',serverRevision:'v1'}};
      window.whaleLayoutFixture.emit('ComputerAssistStatus',{status:'business_verified',message,targetDisplayName:'本次提交已核验',step:8,maxSteps:40,remainingSeconds:0});
      window.whaleLayoutFixture.emit('ComputerWebTaskView',view);
      window.whaleLayoutFixture.finishPreparation({ok:true,outcome:'partial',code:'site_transaction_business_verified',goalVerified:false,text:message});
      await new Promise(r=>setTimeout(r,120));
      const verified={phase:get('computer-work-phase').textContent,title:get('computer-task-title').textContent,
        summary:get('computer-public-plan-summary').textContent,count:get('computer-task-count').textContent,
        tone:get('computer-assist-status').dataset.phase,receipt:get('computer-site-transaction').textContent.includes('record-1')};
      window.whaleLayoutFixture.emit('ComputerAssistStatus',{status:'partial',message:'HTTP响应，业务未核验',step:8,maxSteps:40,remainingSeconds:0});
      window.whaleLayoutFixture.emit('ComputerWebTaskView',{...view,transaction:{status:'response-received',attempted:true,responseStatus:201,goalVerified:false}});
      await new Promise(r=>setTimeout(r,80));
      return {verified,responseOnly:get('computer-work-phase').textContent==='部分进展'
        &&get('computer-public-plan-summary').textContent.startsWith('部分完成，目标未验证')
        &&!get('computer-site-transaction').textContent.includes('record-1')};
    })()`);
    assert.equal(business.verified.phase,'本次提交已核验');assert.equal(business.verified.title,'电脑协助 · 本次提交已核验');
    assert.equal(business.verified.summary,'本次提交已核验 · 第2版｜临时浏览器会话已关闭');
    assert.equal(business.verified.count,'8/40 步 · 本次任务已结束');assert.equal(business.verified.tone,'success');
    assert.equal(business.verified.receipt,true);assert.equal(business.responseOnly,true);
    assert.deepEqual(errors,[]);
    process.stdout.write(JSON.stringify({status:'passed',cases:results,afterSixteenSeconds,question,expiry,retention,failure,business,screenshots})+'\n');
  } catch(error) { fs.writeFileSync(path.join(screenshots,'failed.png'),(await window.webContents.capturePage()).toPNG()); process.stderr.write(error.stack+'\nScreenshots: '+screenshots+'\n');exitCode=1; }
  finally { clearTimeout(watchdog);window.destroy();app.exit(exitCode); }
});
