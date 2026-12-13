'use strict';
// Hidden synthetic Electron UI only; no main.js, backend/model or real input.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-workspace-ui-'));
app.setPath('userData', temporary); app.commandLine.appendSwitch('disable-gpu');
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-workspace-render-'));
app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, width: 1100, height: 700,
    webPreferences: { preload: path.join(__dirname, 'relation-layout-preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false } });
  window.webContents.session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !/^(file:|data:)/.test(details.url) }));
  const results = []; let exitCode = 0;
  try {
    await window.loadFile(path.join(__dirname, '..', 'ui', 'index.html'));
    fs.mkdirSync(output, { recursive: true });
    for (const [width, height, zoom] of [[1100, 700, 1], [960, 600, 1], [1280, 800, 1.25]]) {
      window.setContentSize(width, height); window.webContents.setZoomFactor(zoom);
      for (const status of ['idle', 'authorizing', 'running', 'needs_answer', 'uncertain']) {
        const result = await window.webContents.executeJavaScript(`(async () => {
          document.querySelector('[data-page="computer"]').click();
          window.whaleLayoutFixture.emit('ComputerAssistStatus', {status:${JSON.stringify(status)}, targetDisplayName:${status === 'idle' ? "''" : "'后台受控浏览器（静态只读）'"},
            message:'离线合成状态；未请求真实网站或模型。',step:${status === 'idle' ? 0 : 2},maxSteps:${status === 'idle' ? 0 : 10},remainingSeconds:100,
            events:Array.from({length:40},(_,i)=>({message:'合成步骤 '+i,elapsedMs:200}))});
          const q=document.getElementById('computer-agent-question'); q.hidden=${status !== 'needs_answer'};
          document.getElementById('computer-agent-question-text').textContent='离线合成提问：请选择要查看的文档';
          document.getElementById('computer-agent-question-choices').replaceChildren(new Option('文档一','one'));
          document.getElementById('computer-work-content').scrollTop=10000;
          await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
          const ids=['computer-work-phase','computer-work-input','computer-work-settings-open','computer-work-send'];
          if(['authorizing','running','needs_answer'].includes(${JSON.stringify(status)})) ids.push('stop-computer-assist');
          return {viewport:[innerWidth,innerHeight], phase:document.getElementById('computer-work-phase').textContent,
            pauseHidden:document.getElementById('pause-computer-assist').hidden,
            rects:ids.map(id=>{const r=document.getElementById(id).getBoundingClientRect();return {id,x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:r.width,height:r.height};})};
        })()`);
        assert.equal(result.pauseHidden, true);
        for (const r of result.rects) assert(r.width > 0 && r.height > 0 && r.x >= 0 && r.y >= 0 && r.right <= result.viewport[0]+1 && r.bottom <= result.viewport[1]+1,
          `${r.id} clipped: ${width}x${height} zoom=${zoom} status=${status}`);
        results.push({ width, height, zoom, status, controlsVisible: true });
        if (width === 1100 && ['idle', 'running', 'needs_answer'].includes(status)) {
          await window.webContents.executeJavaScript("(async()=>{document.getElementById('computer-work-content').scrollTop=0;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));})()");
          fs.writeFileSync(path.join(output, status + '.png'), (await window.webContents.capturePage()).toPNG());
        }
      }
      const settings = await window.webContents.executeJavaScript(`(async()=>{
        document.getElementById('computer-work-settings-open').click();
        await new Promise(r=>requestAnimationFrame(r));
        const ids=['computer-max-steps','computer-max-seconds','computer-budget-save','computer-work-settings-close'];
        const visible=ids.every(id=>{const r=document.getElementById(id).getBoundingClientRect();return r.width>0&&r.height>0&&r.x>=0&&r.y>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1;});
        document.getElementById('computer-max-steps').value='23';document.getElementById('computer-max-seconds').value='250';
        document.getElementById('computer-budget-save').click();
        const saved=JSON.parse(localStorage.getItem('whale.computerBudget'));
        document.getElementById('computer-work-settings-close').click();return {visible,saved,closed:!document.getElementById('computer-work-settings').open};
      })()`);
      assert.equal(settings.visible, true); assert.deepEqual(settings.saved, { steps:23, seconds:250 }); assert.equal(settings.closed, true);
    }
    process.stdout.write(JSON.stringify({ status: 'passed', states: results, screenshots: output }) + '\n');
  } catch (error) { process.stderr.write(error.stack + '\n'); exitCode = 1; }
  finally { window.destroy(); app.exit(exitCode); }
});
