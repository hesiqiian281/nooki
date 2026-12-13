'use strict';
// Offline candidate UI only: synthetic bridge, separate profile, no real app
// main/backend/models/TTS or native mouse/keyboard injection are started.
const { app, BrowserWindow, protocol, ipcMain } = require('electron');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { PET_HOST, PET_SCHEME, resolvePetAssetPath, petAssetContentType } = require('../desktop/pet-assets');
const root = path.resolve(__dirname, '..');
const profile = path.join(root, '.runtime-cache', `persona-b7-probe-${process.pid}`);
fs.mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);
protocol.registerSchemesAsPrivileged([{ scheme: PET_SCHEME.slice(0, -1),
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const candidate = path.resolve(process.env.WHALE_B7_CANDIDATE || '');
assert(/^(?:archive[\\/]legacy-tests-20261011[\\/])?release-b7-candidate-[^\\/]+[\\/]win-unpacked$/.test(path.relative(root, candidate)), 'Independent candidate required');
const ui = path.join(candidate, 'resources/app.asar/ui');
function metrics(label) {
  const processes = app.getAppMetrics().map(row => ({ pid: row.pid, type: row.type, memory: row.memory }));
  return { label, elapsed_ms: Math.round(performance.now()), unit: 'KiB (Electron workingSetSize)', processes,
    total_working_set_kib: processes.reduce((sum, row) => sum + row.memory.workingSetSize, 0) };
}
app.whenReady().then(async () => {
  protocol.handle(PET_SCHEME.slice(0, -1), async request => {
    const file = resolvePetAssetPath(ui, request.url);
    if (!file) return new Response('Not found', { status: 404 });
    try { return new Response(await fs.promises.readFile(file), { headers: { 'content-type': petAssetContentType(file) } }); }
    catch { return new Response('Not found', { status: 404 }); }
  });
  const windows = [], errors = [], checks = [], samples = [];
  function make(preload, options = {}) {
    const win = new BrowserWindow({ show: false, ...options,
      webPreferences: { preload: path.join(__dirname, preload), contextIsolation: true,
        sandbox: false, nodeIntegration: false, backgroundThrottling: false } });
    win.webContents.on('console-message', details => { if (details.level === 'error') errors.push(details.message); });
    windows.push(win);
    return win;
  }
  try {
    const main = make('relation-layout-preload.cjs', { width: 1100, height: 700 });
    const evaluate = code => main.webContents.executeJavaScript(code);
    await main.loadURL(pathToFileURL(path.join(ui, 'index.html')).href);
    await evaluate('loadHistory()');
    samples.push(metrics('main_idle'));
    await evaluate(`(async()=>{await refreshPersonas();await selectPersona('p_12345678');
      for(let i=0;i<30;i++) appendMessage(i%2?'assistant':'user','合成聊天内容'+i,Date.now()/1000,'b7-'+i);
      return document.querySelectorAll('#message-list .message').length;})()`);
    samples.push(metrics('synthetic_chat_30_messages'));
    const cycles = [];
    for (let block = 0; block < 3; block++) {
      cycles.push(await evaluate(`(async()=>{
        for(let i=0;i<20;i++) {
          await selectPersona(i%2?'p_12345678':'p_87654321');
          setPage('settings'); await whaleStageEditor.show(state.personaId);
          setPage('memory'); await whaleMemoryPanel.load(); setPage('chat');
          // Hidden-window RAF can be indefinitely deferred. Flush layout
          // synchronously per cycle; this is a burst diagnostic, not proof of
          // user-paced frames or a long-running leak-free session.
          document.querySelector('.main').getBoundingClientRect();
        }
        return { nodes:document.querySelectorAll('*').length,
          facts:document.getElementById('memory-facts').children.length,
          personaButtons:document.querySelectorAll('[data-persona-id]').length,
          jsHeap:performance.memory ? {used:performance.memory.usedJSHeapSize,total:performance.memory.totalJSHeapSize}:null,
          heapNote:'Chromium may coarsen performance.memory; not precise allocation/leak proof' };
      })()`));
      samples.push(metrics(`switches_${(block+1)*20}`));
    }
    assert.equal(cycles[0].facts, 20);
    assert(cycles.every(row => row.nodes === cycles[0].nodes && row.personaButtons === cycles[0].personaButtons));
    checks.push('60 persona/settings/memory cycles have stable DOM node counts');
    const geometry = [];
    for (const [width, height, zoom] of [[1100,700,1],[900,620,1],[1100,700,1.25],[900,620,1.25]]) {
      main.setContentSize(width, height); main.webContents.setZoomFactor(zoom);
      geometry.push(await evaluate(`(async()=>{setPage('chat');
        document.getElementById('page-chat').style.animation='none';
        document.getElementById('chat-relationship').open=true;
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        const box=id=>document.getElementById(id).getBoundingClientRect();
        const list=box('message-list'), composer=document.querySelector('.composer-wrap').getBoundingClientRect();
        const chatPageBottom=box('page-chat').bottom;
        const sidebar=document.querySelector('.sidebar');sidebar.scrollTop=sidebar.scrollHeight;
        const settings=document.querySelector('.sidebar-bottom').getBoundingClientRect();
        const sidebarReachable=settings.bottom<=innerHeight+1;
        setPage('memory'); await whaleMemoryPanel.load();
        const page=document.getElementById('page-memory');page.style.animation='none';page.scrollTop=page.scrollHeight;
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        const jobs=box('memory-jobs'), pageBox=page.getBoundingClientRect();
        return {width:innerWidth,height:innerHeight,zoom:${zoom},chatHeight:list.height,
          composerBottom:composer.bottom,chatPageBottom,sidebarReachable,
          listMinHeight:getComputedStyle(document.getElementById('message-list')).minHeight,
          composerInViewport:composer.bottom<=innerHeight+1,
          jobsReachable:jobs.bottom<=pageBox.bottom+1,horizontalOverflow:page.scrollWidth>page.clientWidth+1};})()`));
    }
    assert(geometry.every(row => row.chatHeight > 100 && row.composerInViewport && row.jobsReachable && row.sidebarReachable && !row.horizontalOverflow), JSON.stringify(geometry));
    checks.push('candidate chat/relationship/memory layout at two sizes and 100/125 percent zoom');
    const pet = make('expression-smoke-preload.cjs', { width: 320, height: 340, transparent: true });
    ipcMain.handle('probe:menu', (_event, open) => {
      pet.setContentSize(open ? 516 : 320, 340);
      return { open, side: 'right', shift: open ? 196 : 0, menuOverlay: false };
    });
    await pet.loadURL(`${PET_SCHEME}//${PET_HOST}/pet.html`);
    const deadline = Date.now()+20000;
    while (await pet.webContents.executeJavaScript("document.getElementById('pet-window').dataset.live2d") === 'loading' && Date.now()<deadline) await delay(100);
    assert.equal(await pet.webContents.executeJavaScript("document.getElementById('pet-window').dataset.live2d"), 'ready');
    checks.push('candidate Cubism core/model/textures/bundle load without development SDK');
    samples.push(metrics('main_and_live2d_ready'));
    await delay(2000);
    samples.push(metrics('main_and_live2d_2_second_sample'));
    assert.deepEqual(errors, []);
    const report = { candidate, profile, checks, cycles, geometry, samples, errors,
      boundary: 'Hidden offline candidate UI with synthetic bridge. Short workload, not native mixed DPI, true app launch/exit or long-run leak acceptance.' };
    fs.writeFileSync(path.join(root, '.runtime-cache/persona-b7-ui.json'), JSON.stringify(report, null, 2)+'\n');
    fs.writeFileSync(path.join(profile, 'candidate-memory.png'), (await main.webContents.capturePage()).toPNG());
    // Hidden capturePage can reuse the previous compositor frame after a page
    // switch. Do not publish a misleading "chat screenshot"; geometry above
    // is the evidence for chat layout, not these diagnostic images.
    fs.writeFileSync(path.join(profile, 'candidate-pet.png'), (await pet.webContents.capturePage()).toPNG());
    process.stdout.write(JSON.stringify(report)+'\n');
  } catch (error) { process.stderr.write(error.stack+'\n'); process.exitCode = 1; }
  finally { for (const win of windows) if (!win.isDestroyed()) win.destroy(); app.exit(process.exitCode || 0); }
});
