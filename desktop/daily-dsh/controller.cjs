'use strict';

const { BrowserWindow, dialog, ipcMain, powerMonitor, session } = require('electron');
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { pathToFileURL, fileURLToPath } = require('node:url');
const fs = require('node:fs');
const path = require('node:path');
const { createAppWindows } = require('../app-windows');
const { isTrustedWebContentsFrame } = require('../ipc-trust');
const { createNativeAcpSession } = require('./native-acp-session.cjs');
const { createNativeDshProfile } = require('./native-dsh-profile.cjs');
const { createPolicy, MODELS, DEEPSEEK_MODELS, PROFILE, SCOPE, keyFor } = require('./policy.cjs');
const { createSessionStore, UUID } = require('./session-store.cjs');

const choices = [{ id: 'fixture-fast', label: '本地模拟 · 快速' }, { id: 'fixture-careful', label: '本地模拟 · 仔细' }];
const officialChoices = DEEPSEEK_MODELS.map(id => ({ id, label: id }));
const signature = scope => createHash('sha256').update(JSON.stringify(scope)).digest('hex');
const fail = code => ({ ok: false, code });
const boundedError = error => /^dsh_[a-z_]{1,65}$/.test(error?.message ?? '') ? error.message : 'dsh_operation_failed';

function protect(rendererSession) {
  const ui = path.resolve(__dirname, '../../ui');
  rendererSession.webRequest.onBeforeRequest((details, done) => {
    let allow = false;
    try {
      const url = new URL(details.url);
      if (details.method === 'GET' && details.resourceType !== 'subFrame' && url.protocol === 'file:' && !url.host && !url.search && !url.hash) {
        const relative = path.relative(ui, fileURLToPath(url));
        allow = !!relative && !path.isAbsolute(relative) && !relative.split(path.sep).includes('..') &&
          !relative.includes(':') && (details.resourceType !== 'mainFrame' || relative === 'index.html');
      }
    } catch { /* fail closed */ }
    done({ cancel: !allow });
  });
  rendererSession.setPermissionCheckHandler(() => false);
  rendererSession.setPermissionRequestHandler((_contents, _name, done) => done(false));
  rendererSession.setDevicePermissionHandler(() => false);
  rendererSession.setDisplayMediaRequestHandler((_request, done) => done({}));
  rendererSession.on('will-download', event => event.preventDefault());
}

function startDaily({ app, root, data, evidence, verify }) {
  const verifyKit = verify ? require('./verify.cjs').prepareVerification(data, verify, evidence) : null;
  const fixtureScopeKey = keyFor({ mode: 'local', profilePath: PROFILE.relativePath });
  const policy = createPolicy(data), store = createSessionStore(data, { fixtureScopeKey }), profiles = createNativeDshProfile(data);
  const { createManagedRc2Launcher } = require(path.join(root, 'support/rc2-owned.cjs'));
  let window, current, slot = null, operation, pending, quitting = false, finalizing, allowQuit = false, lockedByEvent = false;
  let blocked = false, ownedStarts = 0, replayStarts = 0, visible = 0, focus = 0, verification, firstFailure, confirmations = 0;
  const receipts = [], trace = [], activity = [];
  const locked = () => !verify && (lockedByEvent || powerMonitor.getSystemIdleState(1) === 'locked');
  const record = row => {
    if (verify && trace.length < 150) trace.push(row);
  };
  function sendToPage(channel, detail) {
    if (window && !window.isDestroyed()) window.webContents.send('daily-dsh:' + channel, detail);
  }
  function state() {
    const acp = current?.acp.snapshot();
    const selection = policy.readSelection();
    const modelChoices = selection?.mode === 'official' ? officialChoices : choices;
    const options = offeredOptions(acp, current?.provider);
    const activeOption = options.find(row => row.id === 'model')?.currentValue;
    const active = !blocked && !quitting && acp?.active && acp.sessionId === current?.id ? current : null;
    const selectionKey = keyFor(selection);
    return { selection, authorized: policy.hasGrant(), modelChoices,
      hostPluginStatus: active?.selected.key === selectionKey ? acp?.hostPluginStatus ?? null : null,
      history: store.sidebar(selectionKey, active), selectedSlot: slot, phase: blocked ? 'failed' : quitting ? 'closing' : operation ?
        (operation.kind === 'send' && !current?.id ? 'starting' : 'busy') : current?.id ? 'active' : 'idle',
      session: current?.id ? { slot: current.selected.token, id: current.id,
        model: modelChoices.find(row => JSON.stringify([current.provider, row.id]) === activeOption)?.id ?? null, options } : null };
  }
  function offeredOptions(acp, provider) {
    const permitted = (provider === 'deepseek-official' ? DEEPSEEK_MODELS : MODELS)
      .map(id => JSON.stringify([provider, id]));
    return (acp?.configOptions ?? []).flatMap(row => {
      if (row.id === 'reasoning_effort') return [row];
      if (row.id !== 'model' || !permitted.includes(row.currentValue)) return [];
      return [{ ...row, options: row.options.filter(value => permitted.includes(value.value)) }];
    });
  }
  const publish = () => sendToPage('state-changed', state());
  function emit(row, binding = null) {
    if (binding?.resultRevoked) {
      const turnId = current && current.id === binding.sessionId && Number.isSafeInteger(binding.requestId)
        ? current.resultTurns.get(binding.requestId) : null;
      if (turnId && row.kind === 'tool') {
        sendToPage('activity', { kind: 'tool-result-revoked', toolCallId: row.toolCallId, turnId });
      }
      return;
    }
    const owner = operation;
    const turnId = binding && owner?.kind === 'send' && binding.sessionId === current?.id &&
      Number.isSafeInteger(binding.requestId) ? owner.turnId : null;
    if (['tool', 'usage', 'output'].includes(row.kind) && !turnId) return;
    if (row.kind === 'output' && turnId) owner.outputSeen = true;
    if (row.kind === 'tool' && turnId && row.resultText) current.resultTurns.set(binding.requestId, turnId);
    if (verify && activity.length < 100) activity.push({ kind: row.kind, status: row.status ?? null,
      ...(turnId ? { turnBound: true } : {}) });
    sendToPage('activity', turnId ? { ...row, turnId } : row);
  }
  function exclusive(kind, work) {
    if (quitting || blocked || locked() || operation) return fail(blocked ? 'dsh_cleanup_unconfirmed' : 'dsh_not_available');
    const owner = { kind, cancelled: false, abort: new AbortController() };
    operation = owner;
    publish();
    pending = Promise.resolve().then(() => work(owner)).catch(error => fail(boundedError(error))).finally(() => {
      if (operation === owner) { operation = null; pending = null; }
      publish();
    });
    return pending;
  }
  const intact = owner => !owner.cancelled && !owner.abort.signal.aborted && !quitting && !locked() && operation === owner;
  async function authorize(owner, resolved) {
    if (policy.hasGrant(resolved)) return intact(owner);
    const official = resolved.scope.provider === 'deepseek-official';
    const options = { type: 'question', title: '允许 DSH 用于桌面聊天？',
      message: official ? '允许这个 profile 用于 DeepSeek 官方桌面聊天？' : '只允许这个应用的本地 DSH 配置用于桌面聊天。',
      detail: official ? `服务：DeepSeek 官方 https://api.deepseek.com/anthropic。\n模型范围：${DEEPSEEK_MODELS.join('、')}。\n所选 profile：${resolved.profileDir}\n\n仅在你发送后按需启动。DSH 将只读打开所选 profile 所属 home 中的整个 .credentials.yaml，用于本次服务认证；不会复制或写回。外发内容包括此条消息、当前会话相关历史、模型和请求选项，以及 DSH 生成的客户端与会话标识。不同模型可能按量计费，取消不能撤回已发送内容。无用户插件或工具执行。此用途许可与路径分开保存；范围变化须重新确认。` :
        '固定本地模拟模型；无外网、无凭据读取、无用户插件、无工具执行。此许可与所选模型分开保存。范围变化须重新确认。',
      buttons: ['拒绝', '允许此范围'], defaultId: 0, cancelId: 0, noLink: true, signal: owner.abort.signal };
    let answer;
    if (verify) {
      if (options.defaultId !== 0 || options.cancelId !== 0 || owner.abort.signal.aborted) return false;
      const allowed = ++confirmations > 1 || verify === 'failure' || verify === 'tool';
      record({ type: 'synthetic_scope_confirmation', allowed, official });
      answer = { response: allowed ? 1 : 0 };
    } else answer = await dialog.showMessageBox(window, options);
    if (answer.response !== 1 || !intact(owner)) return false;
    const after = policy.resolveScope();
    if (!after || signature(after.scope) !== signature(resolved.scope)) throw Error('dsh_profile_changed');
    return policy.grant(after) === true;
  }
  async function closeCurrent() {
    if (!current) return !blocked;
    const item = current;
    const receipt = await item.acp.close();
    receipts.push(receipt);
    current = null;
    if (!receipt.cleanupConfirmed || !receipt.sessionClosed || !item.id) { blocked = true; return false; }
    try { store.finish(item.selected, item.id, receipt); }
    catch { blocked = true; return false; }
    slot = item.selected.token;
    return true;
  }
  function startWorker(selected, selection, resolved, binding) {
    const nonce = randomBytes(16).toString('hex');
    const delayed = verify === 'reopen';
    const official = selection.mode === 'official';
    const replay = verify === 'tool';
    if (replay && (official || selected.id)) throw Error('dsh_verification_scope_invalid');
    const launcher = replay ? null : createManagedRc2Launcher({ data, job: (delayed ? 'delay-' : 'job-') + randomUUID(), nonce });
    let admitted = false;
    const identity = official ? {
      profile: 'whale-personal', fingerprint: launcher.referenceFingerprint(binding.reference, selection.model),
      provider: 'deepseek-official',
    } : null;
    const acp = createNativeAcpSession({ cwd: selected.cwd, resumeId: selected.id, auditNonce: replay ? null : nonce, timeoutMs: 36000,
      fixtureActivity: delayed, ...(identity ? { personalProfile: identity, officialAudit: true } : {}),
      allowFixtureResult: !official && resolved.scope === SCOPE && selected.key === fixtureScopeKey,
      spawn() {
        if (replay) {
          const channel = require('./verify-tools.cjs').createToolReplay({ data, evidence, selected });
          replayStarts++;
          return channel;
        }
        if (official) {
          const fresh = policy.resolveScope();
          if (signature(fresh.scope) !== signature(resolved.scope) || !policy.hasGrant(fresh)) throw Error('dsh_profile_changed');
        }
        const child = launcher.start(binding, selected); ownedStarts++; return child;
      },
      onPromptAccepted() { if (official || selected.id && !admitted) { launcher.allowPrompt(); admitted = true; } },
      onUpdate: emit, onLifecycle: record, onState: publish,
      onDiagnostic(frame) {
        if (frame.gate === 'managed_reference_credential_not_ready') {
          record({ type: 'official_credential_unavailable' });
          emit({ kind: 'status', label: '未找到可用的已选文件凭据，DSH 未提交消息。' });
        }
      },
    });
    return { selected, acp, model: selection.model, provider: resolved.scope.provider,
      revokePrompt: official ? () => launcher.revokePrompt() : () => {},
      scopeSignature: signature(resolved.scope), id: null, resultTurns: new Map() };
  }
  async function send(text, requested, turnId, owner) {
    owner.turnId = turnId;
    if (requested !== slot) return fail('dsh_history_unavailable');
    const selection = policy.readSelection();
    if (!selection) return fail('dsh_profile_not_selected');
    let resolved;
    try { resolved = policy.resolveScope(); }
    catch { return fail('dsh_profile_incompatible'); }
    if (!resolved) return fail('dsh_profile_incompatible');
    if (current && current.scopeSignature !== signature(resolved.scope) && !await closeCurrent()) return fail('dsh_cleanup_unconfirmed');
    if (!await authorize(owner, resolved) || !intact(owner)) return fail(owner.cancelled ? 'dsh_cancelled_before_prompt' : 'dsh_scope_declined');
    if (!intact(owner)) return fail('dsh_cancelled_before_prompt');
    if (!current) {
      let binding;
      if (selection.mode === 'official') {
        binding = { reference: { profileDir: resolved.profileDir, manifestSha256: resolved.scope.metadata.manifestSha256,
          patchSha256: resolved.scope.metadata.patchSha256 }, model: selection.model };
      } else {
        const prepared = profiles.status();
        if (prepared.state !== 'ready') return fail('dsh_profile_unavailable');
        const route = profiles.saveModelRoute('whale-offline', selection.model);
        if (!route.ok) return fail('dsh_profile_unavailable');
        binding = { profileDir: prepared.profileDir, overlayPath: route.overlayPath };
      }
      let selected;
      try { selected = store.begin(keyFor(selection), slot, path.basename(evidence) + '-' + randomUUID()); }
      catch { return fail('dsh_history_unavailable'); }
      try {
        current = startWorker(selected, selection, resolved, binding);
        const opened = await current.acp.start();
        current.id = opened.sessionId;
        slot = selected.token;
        publish();
      } catch (error) {
        if (current) await closeCurrent();
        else blocked = true;
        return fail(boundedError(error));
      }
    }
    if (!intact(owner)) { await closeCurrent(); return fail('dsh_cancelled_before_prompt'); }
    const item = current;
    let result, fault;
    try { result = await item.acp.prompt(text); }
    catch (error) { fault = error; }
    try { item.revokePrompt(); }
    catch {
      blocked = true;
      await closeCurrent();
      return fail('dsh_prompt_admission_revoke_failed');
    }
    if (fault) { await closeCurrent(); return fail(boundedError(fault)); }
    if (result.stopReason === 'end_turn' && !owner.outputSeen) return fail('dsh_no_confirmed_reply');
    return { ok: true, ...result };
  }
  function cancel() {
    if (operation?.kind !== 'send') return fail('dsh_no_prompt');
    operation.cancelled = true;
    operation.abort.abort();
    current?.acp.cancel();
    return { ok: true };
  }
  function register(owner, mainFile) {
    const url = pathToFileURL(mainFile).href;
    function handle(name, valid, act) {
      ipcMain.handle('daily-dsh:' + name, (event, ...args) => {
        if (!isTrustedWebContentsFrame(event, owner) || event.sender.id !== owner.webContents.id ||
            event.senderFrame !== owner.webContents.mainFrame || event.senderFrame.url !== url) return fail('dsh_untrusted_page');
        if (!valid(args)) return fail('dsh_bad_request');
        return act(...args);
      });
    }
    const empty = args => args.length === 0;
    handle('state', empty, state);
    handle('select-model', a => a.length === 1 && [...MODELS, ...officialChoices.map(row => row.id)].includes(a[0]), model => exclusive('model', async () => {
      if (current) return fail('dsh_not_available');
      if (policy.readSelection()?.mode !== 'official') {
        const prepared = profiles.prepare();
        if (prepared.state !== 'ready') return fail('dsh_profile_unavailable');
      }
      return { ok: true, selection: policy.saveSelection(model) };
    }));
    handle('choose-official', empty, () => exclusive('choose', async owner => {
      if (current) return fail('dsh_not_available');
      const picked = verifyKit ? { canceled: false, filePaths: [verifyKit.pickOfficialProfile()] } :
        await dialog.showOpenDialog(window, {
          title: '选择 DeepSeek 官方 DSH profile 文件夹（不读取凭据）',
          properties: ['openDirectory', 'dontAddToRecent'],
        });
      if (!intact(owner) || picked.canceled) return fail('dsh_scope_declined');
      if (picked.filePaths.length !== 1) return fail('dsh_profile_incompatible');
      try {
        const result = policy.selectOfficial(picked.filePaths[0]);
        slot = null;
        return { ok: true, selection: result };
      } catch { return fail('dsh_profile_incompatible'); }
    }));
    handle('use-local', empty, () => exclusive('choose', async () => {
      if (current || profiles.prepare().state !== 'ready') return fail('dsh_not_available');
      const result = policy.selectLocal(MODELS[0]);
      slot = null;
      return { ok: true, selection: result };
    }));
    handle('open', a => a.length === 1 && typeof a[0] === 'string' && UUID.test(a[0]), requested => exclusive('open', async () => {
      let found;
      try { found = store.inspect(keyFor(policy.readSelection()), requested); } catch { return fail('dsh_history_unavailable'); }
      if (current && !await closeCurrent()) return fail('dsh_cleanup_unconfirmed');
      slot = requested;
      return { ok: true, ...found };
    }));
    handle('set-option', a => a.length === 2 && ['model', 'reasoning_effort'].includes(a[0]) &&
      typeof a[1] === 'string' && a[1].length <= 512, (id, value) => exclusive('option', async owner => {
      const item = current;
      if (!item?.id || !intact(owner) || !offeredOptions(item.acp.snapshot(), item.provider)
        .some(row => row.id === id && row.options.some(option => option.value === value))) return fail('dsh_option_not_advertised');
      const updated = await item.acp.setOption(id, value);
      if (updated.sessionId !== item.id || !offeredOptions(updated, item.provider)
        .some(row => row.id === id && row.currentValue === value)) return fail('dsh_selection_unconfirmed');
      record({ type: 'session_option_confirmed', id, sessionId: item.id, value });
      return { ok: true };
    }));
    handle('send', a => a.length === 3 && typeof a[0] === 'string' && a[0].trim().length > 0 && a[0].length <= 4000 &&
      !/[\p{Cc}]/u.test(a[0].replace(/[\t\n\r]/g, '')) && (a[1] === null || typeof a[1] === 'string' && UUID.test(a[1])) &&
      typeof a[2] === 'string' && UUID.test(a[2]),
    (text, requested, turnId) => exclusive('send', owner => send(text, requested, turnId, owner)));
    handle('cancel', empty, cancel);
    handle('new', empty, () => exclusive('new', async () => {
      if (!await closeCurrent()) return fail('dsh_cleanup_unconfirmed');
      slot = null;
      return { ok: true };
    }));
    handle('quit', empty, () => { setImmediate(() => app.quit()); return { ok: true }; });
  }

  protect(session.defaultSession);
  if (!verify) {
    powerMonitor.on('lock-screen', () => { lockedByEvent = true; cancel(); });
    powerMonitor.on('unlock-screen', () => { lockedByEvent = false; });
  }
  const deadline = verify ? setTimeout(() => { firstFailure ??= 'daily_verification_deadline'; app.quit(); }, 75000) : null;
  app.on('before-quit', event => {
    if (allowQuit) return;
    event.preventDefault();
    if (finalizing) return;
    quitting = true;
    cancel();
    finalizing = (async () => {
      await pending;
      const cleanupConfirmed = await closeCurrent();
      const passed = verify ? verification?.passed === true && cleanupConfirmed && !firstFailure && visible === 0 && focus === 0 : cleanupConfirmed;
      clearTimeout(deadline);
      fs.writeFileSync(path.join(evidence, 'app-result.json'), JSON.stringify({
        pid: process.pid, runId: path.basename(evidence), passed, cleanupConfirmed, firstFailure: firstFailure ?? null,
        ownedStarts, visible, focus, receipts, ...(verify ? { replayStarts, verification, trace, activity,
          mainCredentialAccess: verifyKit.credentialAccess() } : {}),
      }, null, 2) + '\n', { flag: 'wx' });
      allowQuit = true;
      if (passed) app.quit(); else app.exit(1);
    })().catch(() => { clearTimeout(deadline); app.exit(1); });
  });
  app.on('window-all-closed', () => app.quit());

  createAppWindows({ app, BrowserWindow, path, pathToFileURL, dailyDshWindow: true, hiddenMainWindow: !!verify,
    get mainWindow() { return window; }, set mainWindow(value) { window = value; },
    get quitting() { return allowQuit; }, set quitting(_value) { /* before-quit owns disposition */ },
    preferences: { closeBehavior: 'exit' }, computerOwnedDraftHost: { invalidate() {} },
    computerV2Entry: { isBusy: () => false }, cancelActiveDesktopToolRequest() {}, clearActiveScreenCapture() {},
    revokePetPresentation() {},
    configureMainWindow(owner, mainFile) {
      register(owner, mainFile);
      owner.on('show', () => visible++);
      owner.on('focus', () => focus++);
      owner.webContents.on('render-process-gone', () => { firstFailure ??= 'daily_renderer_gone'; app.quit(); });
      if (verify) owner.webContents.once('did-finish-load', async () => {
        try {
          verification = await verifyKit.run({ owner, verify, evidence, data, state,
            facts: () => ({ trace, receipts, activity, ownedStarts, replayStarts, slot, mainCredentialAccess: verifyKit.credentialAccess() }) });
        } catch (error) { firstFailure = String(error.message).slice(0, 240); }
        finally { app.quit(); }
      });
    },
  }).createMainWindow();
}

module.exports = { startDaily };
