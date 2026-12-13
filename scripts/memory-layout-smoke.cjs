'use strict';
// Hidden synthetic renderer: never starts the real backend or sends input.
const { app, BrowserWindow } = require('electron');
const path = require('node:path'), fs = require('node:fs'), os = require('node:os');
const { pathToFileURL } = require('node:url');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'whale-memory-layout-')));
app.disableHardwareAcceleration(); app.commandLine.appendSwitch('disable-gpu');
app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, webPreferences: { preload: path.join(__dirname, 'relation-layout-preload.cjs'), sandbox: false, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  const errors = []; window.webContents.on('console-message', (_event, level, message) => { if (level >= 3) errors.push(message); });
  try {
    await window.loadURL(pathToFileURL(path.resolve(__dirname, '..', 'ui', 'index.html')).href);
    const results = [];
    for (const [width, height, zoom] of [[1100,700,1],[900,620,1],[1100,700,1.25],[900,620,1.25]]) {
      window.setContentSize(width, height); window.webContents.setZoomFactor(zoom);
      results.push(await window.webContents.executeJavaScript(`(async () => {
        await loadHistory(); setPage('chat');
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const rect = id => document.getElementById(id).getBoundingClientRect();
        const head = rect('chat-mode'), button = rect('open-memory'), list = rect('message-list');
        const noChatOverlap = button.right <= head.left + 1 || head.right <= button.left + 1 || button.bottom <= head.top + 1 || head.bottom <= button.top + 1;
        document.getElementById('open-memory').click();
        for (let i=0;i<80 && document.getElementById('memory-facts').children.length !== 20;i++) await new Promise(resolve => setTimeout(resolve,10));
        const page = document.getElementById('page-memory'); page.style.animation='none'; page.scrollTop=page.scrollHeight;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const jobs = rect('memory-jobs'); const pageRect = page.getBoundingClientRect();
        const bottomReachable = jobs.bottom <= pageRect.bottom + 1;
        page.scrollTop=0; document.getElementById('memory-text').value='我喜欢咖啡'; document.getElementById('memory-confirmed').checked=true;
        document.getElementById('memory-save').click(); await new Promise(resolve => setTimeout(resolve,20));
        const failurePreservesDraft = document.getElementById('memory-text').value==='我喜欢咖啡' && !document.getElementById('memory-save').disabled && document.getElementById('memory-status').textContent.includes('未确认保存');
        return { width:innerWidth,height:innerHeight,zoom:${zoom},noChatOverlap,chatHeight:list.height,
          pageScrollable:page.scrollHeight>page.clientHeight,bottomReachable,noHorizontalOverflow:page.scrollWidth<=page.clientWidth+1,
          safeSource:document.querySelectorAll('#memory-facts script, #memory-recall script').length===0, failurePreservesDraft,
          recallRendered:document.getElementById('memory-recall').children.length===6,
          ok:noChatOverlap && list.height>100 && bottomReachable && failurePreservesDraft && document.getElementById('memory-recall').children.length===6 && page.scrollWidth<=page.clientWidth+1 };
      })()`));
    }
    const dir=path.resolve(__dirname,'..','.runtime-cache'); fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'memory-layout-report.json'),JSON.stringify({results,errors},null,2));
    fs.writeFileSync(path.join(dir,'memory-layout-smoke.png'),(await window.webContents.capturePage()).toPNG());
    const diagnosticView = await window.webContents.executeJavaScript("(async()=>{const page=document.getElementById('page-memory');const target=document.getElementById('memory-recall-status');page.scrollTop+=target.getBoundingClientRect().top-page.getBoundingClientRect().top-80;await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));return {scrollTop:page.scrollTop,targetTop:target.getBoundingClientRect().top,pageTop:page.getBoundingClientRect().top};})()");
    await new Promise(resolve => setTimeout(resolve, 200)); // Hidden compositor, not a UI interaction.
    fs.writeFileSync(path.join(dir,'memory-recall-smoke.png'),(await window.webContents.capturePage()).toPNG());
    process.stdout.write(JSON.stringify({results,errors,diagnosticView})+'\n'); process.exitCode=results.every(row=>row.ok)&&!errors.length?0:1;
  } catch(error) { process.stderr.write(error.stack+'\n'); process.exitCode=1; }
  finally {window.destroy();app.exit(process.exitCode||0);}
});
