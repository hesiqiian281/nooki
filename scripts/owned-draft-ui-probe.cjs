'use strict';
// Own hidden synthetic renderer only. Real preload/IPC/ledger, fake consent.
// No bot, real model, user window capture, OS input, clipboard or user file writes.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs'), path = require('node:path');
const { pathToFileURL } = require('node:url');
const { DEFAULT_PREFERENCES } = require('../desktop/preferences');
const { createComputerOwnedDraftHost } = require('../desktop/computer-owned-draft-host');
const { registerComputerOwnedDraftIpc } = require('../desktop/computer-owned-draft-ipc');
const { isTrustedWebContentsFrame } = require('../desktop/ipc-trust');
const { createComputerClarifications } = require('../desktop/computer-clarification');
const { createComputerActionReviews } = require('../desktop/computer-action-review');
const root = path.resolve(__dirname, '..');
const candidate = process.env.WHALE_OWNED_DRAFT_CANDIDATE;
let appRoot = root;
if (candidate) {
  const resolved = path.resolve(root, candidate);
  if (!/^(?:archive[\\/]legacy-tests-20261011[\\/])?release-b7-candidate-[^\\/]+[\\/]win-unpacked$/.test(path.relative(root, resolved))) throw Error('invalid_candidate');
  appRoot = path.join(resolved, 'resources/app.asar');
}
const probeId = process.env.WHALE_OWNED_DRAFT_PROBE_ID || String(Date.now());
if (!/^[a-zA-Z0-9-]{1,64}$/.test(probeId)) throw Error('invalid_probe_id');
const profile = path.resolve(__dirname, '..', '.runtime-cache', `owned-draft-probe-${probeId}`);
fs.mkdirSync(profile, { recursive: true });
let computerFixtureApproved = false, computerFixtureStarts = 0, computerFixtureApprovals = 0;
let computerFixtureTask;
let questionWindow;
const questions = createComputerClarifications({ publish: value => questionWindow?.webContents.send('computer:question', value) });
const reviews = createComputerActionReviews({ publish: value => questionWindow?.webContents.send('computer:action-review', value) });
ipcMain.handle('computer:action-review-state', event => {
  if (!isTrustedWebContentsFrame(event, questionWindow)) throw Error('untrusted_review');
  return { ok: true, review: reviews.state() };
});
ipcMain.handle('computer:ack-action-review', (event, value) => {
  if (!isTrustedWebContentsFrame(event, questionWindow)) throw Error('untrusted_review_ack');
  return reviews.acknowledge(value);
});
ipcMain.handle('computer:question-state', event => {
  if (!isTrustedWebContentsFrame(event, questionWindow)) throw Error('untrusted_question');
  return { ok: true, question: questions.state() };
});
ipcMain.handle('computer:answer-question', (event, value) => {
  if (!isTrustedWebContentsFrame(event, questionWindow)) throw Error('untrusted_answer');
  return questions.answer(value);
});
app.setPath('userData', profile); app.disableHardwareAcceleration(); app.commandLine.appendSwitch('disable-gpu');
if (process.env.WHALE_SMOKE_GPU_DIAGNOSTIC === '1') app.commandLine.appendSwitch('disable-gpu-sandbox');
const replies = {
  'app:state': { backendReady: false, baseUrl: '', error: '隔离草稿探针' }, 'app:model-status': { ok: false },
  'chat:history': { ok: true, messages: [] }, 'chat:personas': { ok: true, personas: [] },
  'app:preferences': { ok: true, ...DEFAULT_PREFERENCES }, 'background:status': { ok: true, tasks: [], available: false },
  'computer:status': { ok: true, status: 'idle', seq: 0, events: [] },
  'screen:displays': { ok: true, displays: [] }, 'screen:clear-capture': true, 'computer:clear-capture': true,
  'napcat:status': { ok: true, logged_in: false, configured: false }, 'pet:set-expression-context': true,
};
for (const [key, value] of Object.entries(replies)) ipcMain.handle(key, () => value);
ipcMain.handle('computer:v2-settings', () => ({ ok: true, enabled: computerFixtureApproved, ready: computerFixtureApproved,
  apps: computerFixtureApproved ? [{ name: '测试编辑器', canLaunch: true }] : [], recipient: 'https://fixture.invalid', model: 'fixture' }));
ipcMain.handle('computer:v2-discover', () => ({ ok: true, candidates: [{ ref: 'a'.repeat(48), name: '测试编辑器',
  kind: 'installed', windowTitle: '合成候选，尚未核验' }] }));
ipcMain.handle('computer:v2-configure', (_event, value) => {
  if (value?.ref !== 'a'.repeat(48) || value.allowLaunch !== true || value.alias !== '') throw Error('fixture_invalid_grant');
  computerFixtureApprovals++; computerFixtureApproved = true; return { ok: true };
});
ipcMain.handle('computer:v2-start', (_event, value) => {
  if (!computerFixtureApproved || value?.task !== '打开测试编辑器' || value.protocolVersion !== 2) throw Error('fixture_invalid_task');
  computerFixtureStarts++; return { ok: true, text: '合成任务完成；未执行任何真实输入' };
});
ipcMain.handle('computer:v2-prepare-task', (_event, value) => {
  if (!/^[a-f0-9]{48}$/.test(value?.requestId) || value.request?.task !== '打开测试编辑器') throw Error('fixture_invalid_preparation');
  computerFixtureTask = value;
  return { ok: false, code: 'preparation_question', question: { requestId: value.requestId, ref: 'b'.repeat(48),
    expiresAtMs: Date.now() + 30000, message: '合成目标提问；原任务由主进程保留，确认后只续接一次。',
    choices: [{ ref: 'a'.repeat(48), name: '测试编辑器', kind: 'installed', requiresAuthorization: true, windowTitle: '合成候选，尚未核验' }] } };
});
ipcMain.handle('computer:v2-answer-preparation', (_event, value) => {
  if (value?.requestId !== computerFixtureTask?.requestId || value.questionRef !== 'b'.repeat(48) || value.candidateRef !== 'a'.repeat(48)
      || value.task !== computerFixtureTask.request.task || value.allowLaunch !== true) throw Error('fixture_invalid_continuation');
  computerFixtureTask = null; computerFixtureApproved = true; computerFixtureApprovals++; computerFixtureStarts++;
  return { ok: true, text: '原任务合成续接完成；未执行任何真实输入' };
});
ipcMain.handle('computer:v2-cancel-preparation', (_event, requestId) => {
  if (computerFixtureTask?.requestId === requestId) computerFixtureTask = null;
  return { ok: true };
});
app.whenReady().then(async () => {
  let window, host, exitCode = 1; const errors = [], diagnostics = [];
  const timeout = setTimeout(() => { process.stderr.write('Synthetic draft UI probe timed out\n'); app.exit(1); }, 30000);
  try {
    window = new BrowserWindow({ show: false, width: 1100, height: 760,
      webPreferences: { preload: path.join(appRoot, 'desktop/preload.js'), contextIsolation: true, nodeIntegration: false,
        sandbox: true, backgroundThrottling: false } });
    questionWindow = window;
    window.webContents.on('console-message', event => { if (event.level === 'error' || event.level === 3) errors.push(event.message); });
    window.webContents.on('did-fail-load', (_event, code, description, url, mainFrame) =>
      diagnostics.push({ kind: 'load', code, description, url, mainFrame }));
    window.webContents.on('render-process-gone', (_event, details) => diagnostics.push({ kind: 'renderer', ...details }));
    window.webContents.on('preload-error', (_event, file, error) => diagnostics.push({ kind: 'preload', file, message: error.message }));
    app.on('child-process-gone', (_event, details) => diagnostics.push({ kind: 'child', ...details }));
    host = createComputerOwnedDraftHost({ trusted: event => isTrustedWebContentsFrame(event, window),
      available: () => !window.isDestroyed(), busy: () => false, confirm: () => true,
      getModelRecipient: () => ({ configured: true, recipient: 'https://fixture.example', model: 'fixture-text', revision: 'b'.repeat(64) }),
      confirmModel: () => true, modelBusy: () => false,
      callModel: request => request.draft.version === 0
        ? { tool: 'owned_draft_append', arguments: { expectedVersion: 0, text: '合成AI文稿<script>window.__draftUnsafe=true</script>' } }
        : { tool: 'owned_draft_finish', arguments: { expectedVersion: request.draft.version } },
      selectDestination: () => 'D:\\synthetic-only\\fixture.txt',
      inspectDestination: args => ({ kind: 'new-local-text', path: args.filePath, parentIdentity: 'a'.repeat(64), exists: false, reparse: false }),
      confirmSave: () => true,
      selectWriteDestination: () => 'D:\\synthetic-only\\write-fixture.txt', confirmWrite: () => true,
      write: async args => { if (await args.authorizeCommit() !== true) return { status: 'uncertain', saved: false };
        return { status: 'saved', saved: true, textSha256: args.draft.textSha256, utf8Bytes: args.draft.utf8Bytes }; },
      publish: value => window.webContents.send('computer:owned-draft-state', value) });
    registerComputerOwnedDraftIpc(ipcMain, host);
    await window.loadURL(pathToFileURL(path.join(appRoot, 'ui/index.html')).href);
    const rows = [];
    for (const width of [1100, 800]) {
      computerFixtureApproved = false;
      window.setSize(width, 760);
      rows.push(await window.webContents.executeJavaScript(`(async () => {
        const $ = id => document.getElementById(id);
        const wait = async fn => { for (let i=0;i<100;i++) { if (fn()) return; await new Promise(r=>setTimeout(r,20)); } throw Error('fixture_timeout'); };
        setPage('chat');
        const chatOnly = !$('page-chat').contains($('owned-draft-panel'))
          && !$('page-chat').contains($('computer-assist-status')) && !$('page-chat').contains($('computer-input-mode'))
          && $('chat-input').maxLength === 8000 && $('send-button').querySelector('span').textContent === '发送'
          && $('message-list').clientHeight >= 200;
        setPage('computer');
        $('owned-draft-panel').open = true;
        $('owned-draft-start').click(); await wait(() => !$('owned-draft-text').disabled);
        const text = '<img src=x onerror="window.__draftUnsafe=true">合成文稿🐳\\n' + 'x'.repeat(60000);
        $('owned-draft-text').value = text; $('owned-draft-text').dispatchEvent(new Event('input'));
        $('owned-draft-apply').click(); await wait(() => $('owned-draft-apply').disabled && $('owned-draft-message').textContent.includes('已应用'));
        $('owned-draft-reload').click(); await wait(() => $('owned-draft-message').textContent.includes('已重新读取'));
        $('owned-draft-select-save').click(); await wait(() => !$('owned-draft-check').hidden);
        const reviewComplete = $('owned-draft-check-text').value === text && $('owned-draft-check-text').readOnly;
        const uncheckedByDefault = !$('owned-draft-check-ack').checked && $('owned-draft-confirm-check').disabled;
        const body = $('computer-work-content'), panel=$('owned-draft-panel'), messages=body, composer=$('computer-work-form');
        body.scrollTop = body.scrollHeight;
        const a=panel.getBoundingClientRect(), b=messages.getBoundingClientRect(), c=composer.getBoundingClientRect();
        const row = { width: innerWidth, chatOnly, mainFrameEditing: $('owned-draft-text').value === text,
          inertText: !window.__draftUnsafe && !$('owned-draft-panel').querySelector('img'), reviewComplete, uncheckedByDefault,
          inline: getComputedStyle(panel).position !== 'absolute' && getComputedStyle(panel).position !== 'fixed',
          panelHeight: Math.round(a.height), messageHeight: Math.round(b.height),
          separate: body.contains(panel) && b.bottom <= c.top + 1,
          bounded: body.clientHeight < innerHeight && getComputedStyle(body).overflowY === 'auto',
          scrollable: body.scrollHeight > body.clientHeight && body.scrollTop > 0,
          inViewport: c.bottom <= innerHeight + 1, previewVersion: (await window.whaleApp.ownedDraftState()).steps === 1 };
        $('owned-draft-check-ack').checked = true; $('owned-draft-check-ack').dispatchEvent(new Event('change'));
        $('owned-draft-confirm-check').click(); await wait(() => $('owned-draft-message').textContent.includes('检查通过'));
        row.checkOnly = $('owned-draft-message').textContent.includes('没有保存任何文件') && $('owned-draft-check-text').value === ''
          && (await window.whaleApp.ownedDraftState()).saveState === 'checked';
        $('owned-draft-end').click(); await wait(() => $('owned-draft-text').disabled);
        row.cleared = $('owned-draft-text').value === '' && (await window.whaleApp.ownedDraftState()).active === false;
        $('owned-draft-start').click(); await wait(() => !$('owned-draft-text').disabled);
        $('owned-draft-text').value = text; $('owned-draft-text').dispatchEvent(new Event('input'));
        $('owned-draft-apply').click(); await wait(() => $('owned-draft-message').textContent.includes('已应用'));
        $('owned-draft-save-file').click(); await wait(() => !$('owned-draft-check').hidden);
        row.writeFullReview = $('owned-draft-check-text').value === text && !$('owned-draft-check-ack').checked
          && $('owned-draft-confirm-check').disabled && $('owned-draft-ack-text').textContent.includes('真实写盘确认');
        $('owned-draft-check-ack').checked = true; $('owned-draft-check-ack').dispatchEvent(new Event('change'));
        $('owned-draft-confirm-check').click(); await wait(() => $('owned-draft-message').textContent.includes('已保存并回读'));
        const savedState = await window.whaleApp.ownedDraftState();
        row.writeReceipt = savedState.steps === 2 && savedState.saveState === 'saved' && savedState.writeAvailable === false
          && $('owned-draft-save-file').disabled && $('owned-draft-check-text').value === '';
        $('owned-draft-end').click(); await wait(() => $('owned-draft-text').disabled && $('owned-draft-message').textContent.includes('已保存文件仍保留'));
        row.savedMessageSurvivesEnd = $('owned-draft-message').textContent.includes('已保存文件仍保留');
        $('owned-draft-task').value = '仅合成模型写稿';
        $('owned-draft-start-model').click(); await wait(() => $('owned-draft-message').textContent.includes('AI 生成完成'));
        const generatedState = await window.whaleApp.ownedDraftState();
        row.modelGeneration = $('owned-draft-text').value === '合成AI文稿<script>window.__draftUnsafe=true</script>'
          && !window.__draftUnsafe && generatedState.mode === 'model' && generatedState.steps === 2
          && generatedState.generationStatus === 'completed' && !generatedState.modelSettling;
        row.modelNoAutomaticSave = generatedState.saveState !== 'saved' && $('owned-draft-check').hidden;
        $('owned-draft-end').click(); await wait(() => $('owned-draft-text').disabled);
        row.modelCleared = $('owned-draft-text').value === '' && (await window.whaleApp.ownedDraftState()).active === false;
        await computerTaskUI.refresh();
        $('computer-work-input').value = '打开测试编辑器';
        await computerTaskUI.submit();
        row.firstGrantInWorkspace = !$('computer-question').hidden && !$('computer-question-grant').hidden
          && $('computer-question-continue').hidden && !$('computer-question-launch').checked
          && $('computer-question').parentElement === body && state.computerRunning === false;
        $('computer-target-choice').value = '${'a'.repeat(48)}';
        $('computer-question-authorize').click(); await new Promise(r=>setTimeout(r,30));
        row.launchOptInRequired = !computerTaskUI.active && !$('computer-question').hidden;
        $('computer-question-launch').checked = true;
        $('computer-question-authorize').click(); await wait(() => $('computer-assist-status-text').textContent.includes('原任务合成续接完成') && !computerTaskUI.active);
        row.grantContinuesOriginalTask = $('computer-question').hidden && $('computer-work-input').value === '';
        row.singleAnswerNoResend = !computerTaskUI.active;
        return row;
      })()`));
      // Real main-owned question ledger and preload; no model or user-app IO.
      const waiting = questions.ask({ question: '<img src=x onerror=unsafe>填写在哪？', choices: ['标题', '正文'] }, {
        sessionId: 'e'.repeat(48), requestId: 'f'.repeat(48), observationToken: '1'.repeat(48), generation: 0,
        signal: new AbortController().signal, current: () => true, expiresAtMs: Date.now() + 30000,
      });
      await window.webContents.executeJavaScript(`(async()=>{
        for(let i=0;i<100 && document.getElementById('computer-agent-question').hidden;i++) await new Promise(r=>setTimeout(r,20));
        document.getElementById('computer-work-content').scrollTop=0;
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
      })()`);
      fs.writeFileSync(path.join(profile, `agent-question-${width}.png`), (await window.webContents.capturePage()).toPNG());
      const questionChecks = await window.webContents.executeJavaScript(`(async()=>{
        const $=id=>document.getElementById(id);
        for(let i=0;i<100 && $('computer-agent-question').hidden;i++) await new Promise(r=>setTimeout(r,20));
        const panel=$('computer-agent-question'), choice=$('computer-agent-question-choices'), button=$('computer-agent-question-answer');
        const checks={agentQuestionInWorkspace: $('computer-work-content').contains(panel) && !$('page-chat').contains(panel),
          questionDefaultNoSelection: !panel.hidden && button.disabled && choice.value==='',
          finiteNoSecretInput: choice.options.length===3 && !panel.querySelector('input,textarea'),
          inertQuestion: !panel.querySelector('img') && $('computer-agent-question-text').textContent.startsWith('<img'),
          questionLayout: getComputedStyle(panel).position !== 'absolute' && getComputedStyle(panel).position !== 'fixed'
            && $('computer-work-content').getBoundingClientRect().bottom <= $('computer-work-form').getBoundingClientRect().top + 1
            && $('computer-work-form').getBoundingClientRect().bottom <= innerHeight + 1};
        $('computer-work-content').scrollTop=0;
        choice.value=choice.options[2].value; choice.dispatchEvent(new Event('change')); button.click();
        for(let i=0;i<100 && !panel.hidden;i++) await new Promise(r=>setTimeout(r,20));
        checks.questionCleared = panel.hidden && $('computer-agent-question-text').textContent==='' && choice.options.length===0;
        return checks;
      })()`);
      const answered = await waiting;
      Object.assign(rows.at(-1), questionChecks, { privateInformationalAnswer: answered.ok === true && answered.selected === '正文'
        && answered.status === 'answered' && !Object.hasOwn(answered, 'approved') && questions.state() === null });
      const proposedText = '完整拟输入正文\n<img onerror=unsafe>' + '文'.repeat(250);
      const reviewScope = { sessionId: '2'.repeat(48), requestId: '3'.repeat(48), observationToken: '4'.repeat(48), generation: 0,
        evidenceKey: '5'.repeat(64), signal: new AbortController().signal, current: () => true, expiresAtMs: Date.now() + 30000 };
      const waitingReview = reviews.review({ action: '输入文本', windowTitle: '合成编辑器', controlLabel: '<img onerror=unsafe>',
        sourceLabel: '仅合成数据', proposedText }, reviewScope);
      await window.webContents.executeJavaScript(`(async()=>{
        for(let i=0;i<100 && document.getElementById('computer-action-review').hidden;i++) await new Promise(r=>setTimeout(r,20));
        document.getElementById('computer-work-content').scrollTop=0;
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
      })()`);
      fs.writeFileSync(path.join(profile, `action-review-${width}.png`), (await window.webContents.capturePage()).toPNG());
      const reviewChecks = await window.webContents.executeJavaScript(`(async()=>{
        const $=id=>document.getElementById(id), panel=$('computer-action-review'), text=$('computer-action-review-text');
        const button=$('computer-action-review-continue'), ack=$('computer-action-review-ack');
        const checks={reviewInWorkspace: !$('page-chat').contains(panel) && $('computer-work-content').contains(panel),
          reviewDefaultNoAck: !panel.hidden && !ack.checked && button.disabled,
          reviewFullLiteralProposal: text.value===${JSON.stringify(proposedText)} && text.readOnly && !panel.querySelector('img'),
          reviewExplicitUnknown: $('computer-action-review-notice').textContent.includes('未核实收件人、已有输入框全文或保存路径'),
          reviewLayout: !['absolute','fixed'].includes(getComputedStyle(panel).position)
            && $('computer-work-content').getBoundingClientRect().bottom <= $('computer-work-form').getBoundingClientRect().top+1
            && $('computer-work-form').getBoundingClientRect().bottom <= innerHeight+1};
        button.click(); await new Promise(r=>setTimeout(r,20)); checks.reviewNoAutomaticAck=!panel.hidden;
        ack.checked=true; ack.dispatchEvent(new Event('change')); button.click(); button.click();
        for(let i=0;i<100 && !panel.hidden;i++) await new Promise(r=>setTimeout(r,20));
        checks.reviewCleared=panel.hidden && text.value==='' && $('computer-action-review-notice').textContent==='';
        return checks;
      })()`);
      const receipt = await waitingReview;
      Object.assign(rows.at(-1), reviewChecks, { workspaceAckNotInputGrant: !!receipt && reviews.state() === null
        && !Object.hasOwn(receipt, 'approved') && !reviews.consume({ ...receipt }, reviewScope.evidenceKey)
        && reviews.consume(receipt, reviewScope.evidenceKey) && !reviews.consume(receipt, reviewScope.evidenceKey) });
    }
    const result = { kind: 'synthetic-owned-draft-only', appRoot, rows, errors, diagnostics,
      computerFixtureApprovals, computerFixtureStarts,
      ok: rows.every(row => row.chatOnly && row.mainFrameEditing && row.inertText && row.reviewComplete && row.uncheckedByDefault && row.checkOnly && row.inline && row.separate && row.bounded
        && row.scrollable && row.inViewport && row.messageHeight >= 100 && row.previewVersion && row.cleared
        && row.writeFullReview && row.writeReceipt && row.savedMessageSurvivesEnd
        && row.modelGeneration && row.modelNoAutomaticSave && row.modelCleared
        && row.firstGrantInWorkspace && row.launchOptInRequired && row.grantContinuesOriginalTask && row.singleAnswerNoResend
        && row.agentQuestionInWorkspace && row.questionDefaultNoSelection && row.finiteNoSecretInput && row.inertQuestion
        && row.questionCleared && row.privateInformationalAnswer && row.questionLayout
        && row.reviewInWorkspace && row.reviewDefaultNoAck && row.reviewFullLiteralProposal && row.reviewExplicitUnknown
        && row.reviewLayout && row.reviewNoAutomaticAck && row.reviewCleared && row.workspaceAckNotInputGrant)
        && computerFixtureApprovals === 2 && computerFixtureStarts === 2 && errors.length === 0 };
    fs.mkdirSync(profile, { recursive: true });
    fs.writeFileSync(path.join(profile, 'result.json'), JSON.stringify(result, null, 2));
    // Captures only this probe's own synthetic page, never a user window.
    for (const page of ['chat', 'computer']) {
      await window.webContents.executeJavaScript(`(async()=>{setPage('${page}'); document.getElementById('owned-draft-panel').open=false; await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));})()`);
      fs.writeFileSync(path.join(profile, `${page}.png`), (await window.webContents.capturePage()).toPNG());
    }
    computerFixtureApproved = false;
    await window.webContents.executeJavaScript(`(async()=>{
      setPage('computer'); await computerTaskUI.refresh(); document.getElementById('computer-work-input').value='打开测试编辑器';
      await computerTaskUI.submit(); document.getElementById('computer-work-content').scrollTop=0;
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    })()`);
    fs.writeFileSync(path.join(profile, 'computer-question.png'), (await window.webContents.capturePage()).toPNG());
    process.stdout.write(JSON.stringify({ ...result, profile }) + '\n'); exitCode = result.ok ? 0 : 1;
  } catch (error) {
    fs.mkdirSync(profile, { recursive: true }); fs.writeFileSync(path.join(profile, 'result.json'), JSON.stringify({ ok: false, phase: 'probe_error', message: String(error.message), errors, diagnostics }));
    process.stderr.write(String(error.stack) + '\n');
  }
  finally { clearTimeout(timeout); questions.cancel(); reviews.cancel(); questionWindow = null; host?.cancel(); window?.destroy(); app.exit(exitCode); }
});
