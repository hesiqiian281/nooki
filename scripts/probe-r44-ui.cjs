'use strict';
// Actual sealed renderer/preload and narrow native IPC; finite fake REST only.
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module');
const original = path.join(__dirname, 'probe-r31-history.cjs');
let scaffold = fs.readFileSync(original, 'utf8').split('app.whenReady().then')[0]
  .replaceAll('candidate-ph1-r31-history-startup', 'candidate-ph1-r44-shared-services')
  .replaceAll('r31-history-startup-20261112', 'r44-shared-services-20261114').replaceAll('ui-r31', 'ui-r44')
  .replace("const sealed = process.argv.includes('--sealed');", "const sealed = process.argv.includes('--sealed') || process.argv.includes('--label-only');");
async function exercise() {
  assert(sealed, 'final ASAR only');
  const originalRequest = deps.requestApi, apiCalls = [], policy = { enabled: false, epoch: 1, sharedOwner: true,
    quiet_start: 22, quiet_end: 8, cooldown: 10800, idle: 1800, max_per_day: 2 };
  deps.requestApi = async (route, options) => {
    apiCalls.push({ route, method: options?.method || 'GET' });
    if (route.includes('proactive/state?')) return { ok: true, personaId: A, policy, generation: { runtime_permit: false } };
    if (route.startsWith('/app/api/background/status')) return { ok: true, available: false, reason: '合成离线，仅结果只读', scope: 'owned-fixture', tasks: [{
      task_id: 'f'.repeat(32), origin: 'qq_private', owner_persona_id: A, status: 'completed', prompt: '自有合成任务',
      result: '完整合成结果\n    保留缩进\n\n第二段', result_truncated: false, scope: 'owned-fixture' }] };
    if (route.includes('pending?')) return { ok: true, items: [] };
    assert(!/\/submit|\/cancel|\/config|\/chat$/.test(route), 'no business writes: ' + route);
    return originalRequest(route, options);
  };
  for (const name of [...registered].filter(n => n.startsWith('r27:') || n === 'r37:receipt-config' || n.startsWith('background:') || n.startsWith('napcat:'))) {
    ipcMain.removeHandler(name); registered.delete(name);
  }
  require(path.join(appRoot, 'desktop/r28-host-view')).select(A);
  require(path.join(appRoot, 'desktop/r27-daily-ipc')).registerIpc({ handle }, deps);
  require(path.join(appRoot, 'desktop/ipc-napcat-background')).registerNapcatBackgroundIpc({ handle }, deps);
  const until = async (code, why) => { for (let i = 0; i < 80; i++) { if (await evaluate(code)) return; await delay(100); } throw Error(why); };
  let managementWindow;
  app.whenReady().then(async () => {
    let exit = 1; const timer = setTimeout(() => app.exit(1), 35000);
    try {
      window = new BrowserWindow({ show: false, width: 1100, height: 800, webPreferences: { preload: fixturePreload, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
      window.webContents.session.webRequest.onBeforeRequest((details, cb) => { const deny = !/^(file|data|blob|about|devtools):/.test(details.url); if (deny) blocked.push(new URL(details.url).protocol); cb({ cancel: deny }); });
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); window.webContents.on('will-navigate', e => e.preventDefault());
      window.webContents.on('console-message', event => { if (event.level === 'error' || event.level === 3) errors.push(event.message); });
      window.webContents.on('preload-error', (_e, _p, error) => diagnostics.push(error.message));
      await window.loadFile(path.join(appRoot, 'ui/index.html'));
      await evaluate("void Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'visible'})");
      ready = true; window.webContents.send('app:backend-state', { ready: true }); await evaluate('refreshState()');
      await until("state.personaId==='p_12345678'", 'actual selected role');
      if (process.argv.includes('--label-only')) {
        const expected = 'DSH 共用记录与结果（执行和审批沿用原权限）';
        assert.equal(await evaluate("document.querySelector('#computer-work-background>summary').textContent"), expected);
        await evaluate("setPage('computer');document.getElementById('computer-work-settings-open').click();document.getElementById('computer-work-background').open=true;document.querySelector('#computer-work-background>summary').scrollIntoView({block:'center'})");
        await capture('shared-dsh-label.png');
        assert.equal(await evaluate("(()=>{const r=document.querySelector('#computer-work-background>summary').getBoundingClientRect();return r.width>0&&r.height>0&&r.top>=0&&r.top<innerHeight})()"), true);
        assert.deepEqual(errors, []); assert.deepEqual(diagnostics, []);
        const result = { ok: true, sealed, labelOnly: true, actualRenderer: true, actualPreload: true, labelText: expected,
          businessCodeChanged: false, errors, diagnostics, realApiCalls: 0, keyReads: 0, qqOperations: 0, userProfileOpened: false, profile };
        fs.writeFileSync(path.join(profile, 'result.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result)); exit = 0; return;
      }
      await evaluate("setPage('settings');window.whaleR27Daily.refreshSettings()");
      await until("document.getElementById('page-settings').textContent.includes('共用主动消息已关闭')", 'shared settings from actual IPC');
      assert.equal(await evaluate("Array.from(document.querySelectorAll('summary')).some(x=>x.textContent==='主动消息节奏'&&!x.parentElement.hidden)"), true);
      assert.equal(await evaluate("Array.from(document.querySelectorAll('button')).filter(x=>x.textContent==='批准本次主动生成范围').every(x=>x.hidden)"), true);
      await evaluate("setPage('chat');refreshBackgroundTasks(true)");
      await until("document.getElementById('background-task-title').textContent.includes('DSH 共用任务')", 'shared task result entry');
      assert.equal(await evaluate("document.getElementById('background-task-content').textContent.includes('本人QQ私聊')"), true);
      assert.equal(await evaluate("document.getElementById('background-task-content').textContent.includes('完整合成结果\\n    保留缩进\\n\\n第二段')"), true);
      for (const width of [1100, 900]) {
        window.setSize(width, 800);
        await evaluate("(()=>{setPage('settings');const pace=Array.from(document.querySelectorAll('summary')).find(x=>x.textContent==='主动消息节奏');pace.parentElement.open=true;pace.scrollIntoView({block:'center'});})()");
        await capture('shared-settings-' + width + '.png');
      }
      await evaluate("setPage('computer');document.getElementById('computer-work-settings-open').click();document.getElementById('computer-work-background').open=true;document.querySelector('#background-task-card details').open=true;document.getElementById('background-task-card').scrollIntoView({block:'center'})");
      await delay(100);
      const scene = await evaluate("(()=>{const nodes=[];for(let e=document.getElementById('background-task-title');e;e=e.parentElement){const r=e.getBoundingClientRect();nodes.push({id:e.id,tag:e.tagName,hidden:e.hidden,open:e.open,display:getComputedStyle(e).display,top:r.top,width:r.width,height:r.height});}return{page:state.page,nodes};})()");
      fs.writeFileSync(path.join(profile, 'task-visibility.json'), JSON.stringify(scene, null, 2));
      await capture('shared-task-result.png');
      assert.equal(await evaluate("(()=>{const r=document.getElementById('background-task-title').getBoundingClientRect();return r.width>0&&r.height>0&&r.top>=0&&r.top<innerHeight})()"), true);
      const managementSource = path.join(candidate, 'bundle/win-unpacked/resources/engine/webadmin/index.html');
      const managementBytes = fs.readFileSync(managementSource, 'utf8');
      const shim = `<script>globalThis.fetch=async()=>({ok:true,status:200,json:async()=>({ok:false,error:'owned offline auth fixture',has_admin:false}),text:async()=>''});globalThis.confirm=()=>false;</script>`;
      const ownedHtml = path.join(profile, 'owned-management.html'); fs.writeFileSync(ownedHtml, managementBytes.replace('<head>', '<head>' + shim), { flag: 'wx' });
      managementWindow = new BrowserWindow({ show: false, width: 1000, height: 800, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
      managementWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      await managementWindow.loadFile(ownedHtml);
      await managementWindow.webContents.executeJavaScript(`ST={shared_settings:[{persona_id:'${A}',name:'合成鲸',settings:{desktop_mode:'hybrid',desktop_enabled:true,status:'same',revision:'owned',numeric:{status:'separate',revision:'owned',sources:{desktop:{present:true,values:{affection:0,trust:0}}}}}}]};
        document.getElementById('owned-relation')?.remove();const fixture=document.createElement('div');fixture.id='owned-relation';fixture.append(buildRelationBox());document.body.append(fixture);`);
      assert.equal(await managementWindow.webContents.executeJavaScript("document.getElementById('owned-relation').textContent.includes('采用桌面数值并保留原件')"), true);
      await managementWindow.webContents.executeJavaScript("ST.shared_settings[0].settings.numeric={status:'active',revision:'owned',values:{affection:1,trust:2},post_events:1,desktop_rollback_available:true};document.getElementById('owned-relation').replaceChildren(buildRelationBox())");
      assert.equal(await managementWindow.webContents.executeJavaScript("document.getElementById('owned-relation').textContent.includes('回退到桌面并保留新互动')"), true);
      assert.deepEqual(errors, []); assert.deepEqual(diagnostics, []);
      assert(apiCalls.some(r => r.route.includes('background/status') && r.route.includes('persona_id=' + A)));
      const result = { ok: true, sealed, actualRenderer: true, actualPreload: true, sharedSettingsActualIpc: true, taskResultActualIpc: true,
        relationManagementActualScript: true, onlySyntheticManagementState: true, noAdoptionClicked: true, noBusinessWrites: true, taskResultVisibleInComputerPage: true,
        errors, diagnostics, blocked, apiCalls, realApiCalls: 0, keyReads: 0, qqOperations: 0, userProfileOpened: false, profile };
      fs.writeFileSync(path.join(profile, 'result.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result)); exit = 0;
    } catch (error) { console.error(error.stack); fs.writeFileSync(path.join(profile, 'failure.json'), JSON.stringify({ error: error.stack, errors, diagnostics, apiCalls, ipcCalls }, null, 2)); }
    finally { clearTimeout(timer); managementWindow?.destroy(); window?.destroy(); app.exit(exit); }
  });
}
const compiled = new Module(original, module); compiled.filename = original; compiled.paths = module.paths;
compiled._compile(scaffold + '\n(' + exercise.toString() + ')();', original);
