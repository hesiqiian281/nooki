'use strict';
// Hidden synthetic renderer only. No main.js/backend/model/user-window capture.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-form-draft-ui-'));
app.setPath('userData', temporary); app.commandLine.appendSwitch('disable-gpu');
app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, width: 1100, height: 700,
    webPreferences: { preload: path.join(__dirname, 'relation-layout-preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false } });
  window.webContents.session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !/^(file:|data:)/.test(details.url) }));
  const results = []; let exitCode = 0;
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-form-draft-render-'));
  try {
    await window.loadFile(path.join(__dirname, '..', 'ui', 'index.html'));
    for (const [width, height, zoom] of [[1100, 700, 1], [960, 600, 1], [1280, 800, 1.25]]) {
      window.setContentSize(width, height); window.webContents.setZoomFactor(zoom);
      const result = await window.webContents.executeJavaScript(`(async () => {
        document.querySelector('[data-page="computer"]').click();
        window.whaleLayoutFixture.emit('ComputerWebTaskView', {version:1,phase:'partial',goalVerified:false,planRevision:1,nextDecision:'finish',missingInformation:[],
          subgoals:[{id:'fill',title:'填写本地草稿',tool:'web_fill_draft',status:'local_draft_filled',goalVerified:false}],
          draft:{localDraftOnly:true,networkWrites:false,submitted:false,goalVerified:false,expiresAtMs:Date.now()+14000,
            rows:[{label:'标题',text:'合成草稿🐳'},{label:'说明',text:'第一行\\n第二行：仅本地副本，不提交。'}]}});
        const panel=document.getElementById('computer-form-draft'); panel.scrollIntoView({block:'nearest'});
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        const rect=panel.getBoundingClientRect(), rows=document.querySelectorAll('#computer-form-draft-rows li');
        const result={visible:!panel.hidden,rows:rows.length,first:rows[0]?.textContent,whiteSpace:rows[0]&&getComputedStyle(rows[0]).whiteSpace,
          width:innerWidth,left:rect.left,right:rect.right,htmlNodes:panel.querySelectorAll('img,iframe,script').length};
        return result;
      })()`);
      assert.equal(result.visible, true); assert.equal(result.rows, 2); assert.equal(result.first, '标题：合成草稿🐳');
      assert.equal(result.whiteSpace, 'pre-wrap'); assert.equal(result.htmlNodes, 0);
      assert(result.left >= 0 && result.right <= result.width + 1);
      results.push({ width, height, zoom, previewVisible: true, noHorizontalClipping: true });
      if (width === 1100) fs.writeFileSync(path.join(output, 'draft-preview.png'), (await window.webContents.capturePage()).toPNG());
      const site = await window.webContents.executeJavaScript(`(async () => {
        window.whaleLayoutFixture.emit('ComputerWebTaskView',{version:1,phase:'partial',goalVerified:false,planRevision:0,nextDecision:'finish',missingInformation:[],subgoals:[],
          site:{javaScript:true,input:false,submitted:false,modelUpload:false,resources:12,optionalBlocked:3,expiresAtMs:Date.now()+14000}});
        const panel=document.getElementById('computer-site-load');panel.scrollIntoView({block:'nearest'});
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        const r=panel.getBoundingClientRect(), cx=(r.left+r.right)/2,cy=(r.top+r.bottom)/2;
        return {visible:panel.checkVisibility(),text:panel.textContent,left:r.left,right:r.right,width:innerWidth,height:r.height,
          oldDraftHidden:getComputedStyle(document.getElementById('computer-form-draft')).display==='none',hit:document.elementFromPoint(cx,cy)===panel};
      })()`);
      assert.equal(site.visible, true); assert(site.text.includes('12项')); assert(site.text.includes('未回传模型'));
      assert(site.left >= 0 && site.right <= site.width + 1 && site.height > 0);
      assert.equal(site.oldDraftHidden, true); assert.equal(site.hit, true);
      results.at(-1).siteReceiptVisible = true;
      if (width === 1100) {
        window.webContents.invalidate();
        await window.webContents.capturePage(undefined, { stayHidden: true });
        await new Promise(resolve => setTimeout(resolve, 150));
        fs.writeFileSync(path.join(output, 'site-load.png'), (await window.webContents.capturePage(undefined, { stayHidden: true })).toPNG()); }
      const cleared = await window.webContents.executeJavaScript("window.whaleLayoutFixture.emit('ComputerWebTaskView',null);document.getElementById('computer-form-draft').hidden && document.getElementById('computer-form-draft-rows').children.length===0");
      assert.equal(cleared, true);
    }
    process.stdout.write(JSON.stringify({ status: 'passed', scenarios: results, screenshot: path.join(output, 'draft-preview.png'), siteScreenshot: path.join(output, 'site-load.png'),
      boundary: 'Synthetic hidden renderer only; not real-user or installed-build acceptance.' }) + '\n');
  } catch (error) { process.stderr.write(error.stack + '\n'); exitCode = 1; }
  finally { window.destroy(); app.exit(exitCode); }
});
