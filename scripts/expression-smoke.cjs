'use strict';
// Offline hidden Live2D probe, isolated profile, synthetic states, no backend or input injection.
const { app, BrowserWindow, protocol, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { PET_HOST, PET_SCHEME, petAssetContentType, resolvePetAssetPath } = require('../desktop/pet-assets');
const profile = path.resolve(__dirname, '..', '.runtime-cache', `expression-probe-${process.pid}`);
fs.mkdirSync(profile, { recursive: true }); app.setPath('userData', profile);
protocol.registerSchemesAsPrivileged([{ scheme: PET_SCHEME.slice(0, -1),
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..', 'ui');
  protocol.handle(PET_SCHEME.slice(0, -1), async request => {
    const file = resolvePetAssetPath(root, request.url);
    if (!file) return new Response('Not found', { status: 404 });
    try { return new Response(await fs.promises.readFile(file), { headers: { 'content-type': petAssetContentType(file) } }); }
    catch { return new Response('Not found', { status: 404 }); }
  });
  const window = new BrowserWindow({ width: 320, height: 340, show: false, transparent: true,
    webPreferences: { preload: path.join(__dirname, 'expression-smoke-preload.cjs'), contextIsolation: true,
      sandbox: true, backgroundThrottling: false } });
  const errors = [];
  window.webContents.on('console-message', details => {
    if (details.level === 'error') errors.push(details.message);
  });
  ipcMain.handle('probe:menu', (_event, open) => {
    window.setContentSize(open ? 516 : 320, 340);
    return { open, side: 'right', shift: open ? 196 : 0, menuOverlay: false };
  });
  const evaluate = code => window.webContents.executeJavaScript(code);
  const selected = () => evaluate(`document.querySelector('[data-expression][aria-pressed="true"]')?.dataset.expression`);
  const emit = state => evaluate(`expressionProbe.emit(${JSON.stringify(state)})`);
  const checks = [];
  async function check(name, run) { await run(); checks.push(name); }
  try {
    await window.loadURL(`${PET_SCHEME}//${PET_HOST}/pet.html`);
    const deadline = Date.now() + 20000;
    while (await evaluate(`document.getElementById('pet-window').dataset.live2d`) === 'loading' && Date.now() < deadline) await delay(100);
    assert.equal(await evaluate(`document.getElementById('pet-window').dataset.live2d`), 'ready');
    await evaluate(`window.probeCalls=[]; const original=whaleLive2D.setExpression;
      whaleLive2D.setExpression=value=>{probeCalls.push(value); return original(value)};
      window.probeEnds=[]; addEventListener('whale-live2d-interaction-end',e=>probeEnds.push(e.detail.token)); void 0;`);
    await check('manual holds across activity and does not restart', async () => {
      await evaluate(`document.querySelector('[data-expression="sad"]').click()`); await delay(550);
      assert.equal(await selected(), 'sad');
      const calls = await evaluate('probeCalls.length');
      await emit({ activity: 'thinking', emotion: 'joy' }); await delay(550);
      assert.equal(await selected(), 'sad'); assert.equal(await evaluate('probeCalls.length'), calls);
    });
    await check('error preempts manual and manual recovers', async () => {
      await emit({ activity: 'error' }); await delay(150); assert.equal(await selected(), 'error');
      await emit({ activity: 'idle' }); await delay(500); assert.equal(await selected(), 'sad');
    });
    await check('cancel manual and drag temporarily restores reply', async () => {
      await evaluate(`document.querySelector('[data-expression="neutral"]').click()`);
      const now = Date.now();
      await emit({ activity: 'idle', emotion: 'sad', expression_state: { version: 1,
        scope: 'desktop:local-user:persona:p_12345678', persona_id: 'p_12345678', request_id: 'probe-1',
        phase: 'reply', stage: 'high', mode: 'hybrid', emotion: 'sad', expression: 'sad',
        activity: 'speaking', issued_at: now, expires_at: now + 60000 } });
      await delay(550); assert.equal(await selected(), 'sad');
      await evaluate('expressionProbe.drag()'); await delay(550); assert.equal(await selected(), 'thinking');
      await delay(2200); assert.equal(await selected(), 'sad');
    });
    await check('cosmetic survives reply and one-shot action restores face', async () => {
      await evaluate(`document.querySelector('[data-appearance="hair"]').click()`);
      await evaluate(`document.querySelector('[data-motion="phone"]').click()`);
      await delay(550); assert.equal(await selected(), 'neutral');
      await delay(1400); assert.equal(await selected(), 'sad');
      assert.equal(await evaluate(`document.querySelector('[data-appearance="hair"]').getAttribute('aria-pressed')`), 'true');
    });
    await check('role revoke clears manual and late interaction', async () => {
      await evaluate(`document.querySelector('[data-expression="angry"]').click()`); await delay(500);
      await evaluate(`document.querySelector('[data-motion="selfie"]').click()`);
      await emit({ activity: 'idle', emotion: 'neutral', reset: true, contextId: 'new-context' });
      await delay(3800); assert.equal(await selected(), 'neutral');
    });
    await check('all seven bundled actions finish and restore the selected face', async () => {
      const { PET_INTERACTION_MOTIONS } = await import('../ui/pet-interactions.mjs');
      await evaluate(`document.querySelector('[data-expression="sad"]').click()`); await delay(450);
      for (const action of PET_INTERACTION_MOTIONS) {
        const file = path.join(root, 'assets/live2d/c_0120/motions', action.file);
        const duration = JSON.parse(fs.readFileSync(file, 'utf8')).Meta.Duration;
        await evaluate(`document.querySelector('[data-motion="${action.id}"]').click()`);
        await delay(duration * 1000 + 650);
        const finishDeadline = Date.now() + 2500;
        while (await selected() !== 'sad' && Date.now() < finishDeadline) await delay(100);
        process.stdout.write(JSON.stringify({ action: action.id, selected: await selected(),
          ends: await evaluate('probeEnds'), status: await evaluate(`document.getElementById('pet-menu-status').textContent`) }) + '\n');
        assert.equal(await selected(), 'sad', action.id);
      }
    });
    await check('panel, toolbar and bubble do not overlap', async () => {
      await evaluate(`document.getElementById('pet-expression-toggle').click()`); await delay(550);
      await evaluate(`document.getElementById('pet-expression-toggle').focus();
        document.getElementById('pet-window').classList.add('bubble-visible');
        document.getElementById('bubble').textContent='这个表情保持两分钟；点“自然”恢复自动。';`);
      await delay(300);
      const rectangles = await evaluate(`(()=>{const rect=id=>{const r=document.getElementById(id).getBoundingClientRect();
        return {left:r.left,right:r.right,top:r.top,bottom:r.bottom}};
        return {toolbar:rect('open-chat'),bubble:rect('bubble'),menu:rect('pet-expression-menu'),canvas:rect('live2d-canvas')}})()`);
      assert.ok(rectangles.toolbar.bottom <= rectangles.bubble.top);
      assert.ok(rectangles.bubble.right < rectangles.menu.left);
      assert.ok(rectangles.canvas.right < rectangles.menu.left);
      fs.writeFileSync(path.join(profile, 'expression-panel.png'), (await window.webContents.capturePage()).toPNG());
    });
    assert.deepEqual(errors, []);
    process.stdout.write(JSON.stringify({ ok: true, checks, profile }) + '\n');
    window.destroy(); app.exit(0);
  } catch (error) {
    process.stderr.write(JSON.stringify({ ok: false, checks, error: error.stack, rendererErrors: errors }) + '\n');
    window.destroy(); app.exit(1);
  }
}).catch(error => { process.stderr.write(String(error.stack)); app.exit(1); });
