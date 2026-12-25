'use strict';
// chat:* 通道（14 个）从 main.js 搬出（批次 4 · 步 4 续）。
// 依赖约定与其它 ipc-*.js 一致：模块级状态走 deps.X（main.js 用 getter 传，调用时才读）。
// 这批处理器只读模块状态（activeAttachmentUploads 是 Map，原地 set/delete，不重赋值），故无需 setter。
function registerChatIpc(ipcMain, deps) {
  let currentPersonaId = '';
  let selectionGeneration = 0;
  const hostView = require('./r28-host-view');
  const workProgress = require('./r28-work-progress').create({currentPersona:()=>hostView.current().personaId,
    onEvent:value=>{const win=deps.mainWindow;if(win && !win.isDestroyed())win.webContents.send('r28:work-progress',value);}});
  const r37Background = require('./r37-background').create({
    window:()=>deps.mainWindow, ready:()=>deps.backendReady, locked:()=>deps.systemScreenLocked,
    view:hostView, preferences:()=>deps.preferences || {}, remember:key=>deps.r37Remember(key),
    notifier:require('./computer-notify').createComputerNotifier({Notification:deps.Notification,log:deps.log}),
    request:(route,options)=>deps.requestApi(route,{timeoutMs:10000,...options}),
    postView:body=>deps.requestApi('/app/api/r28/view',{method:'POST',timeoutMs:10000,
      headers:{'x-dsh-host-token':require('./r24-host-secret').token},body:JSON.stringify({...body,chatting:body.chatting || deps.systemScreenLocked===true})}),
    tick:personaId=>deps.requestApi('/app/api/r28/proactive/tick',{method:'POST',timeoutMs:130000,
      headers:{'x-dsh-host-token':require('./r24-host-secret').token},body:JSON.stringify({personaId})}),
    every:setInterval,clear:clearInterval,
  });
  let lifeWorldAbort = null;
  const stopLifeWorldStream = () => {
    if (lifeWorldAbort) {
      try { lifeWorldAbort.abort(); } catch { /* ignore */ }
      lifeWorldAbort = null;
    }
  };
  r37Background.start();deps.app.on?.('will-quit',()=>{r37Background.stop();stopLifeWorldStream();});
  const {
    powerMonitor: electronPowerMonitor,
    shell: electronShell,
    desktopCapturer: electronDesktopCapturer,
    globalShortcut: electronGlobalShortcut,
  } = require('electron');
  const screenPeek = require('./screen-peek');
  const proactiveNotifier = require('./computer-notify').createComputerNotifier({ Notification: deps.Notification, log: deps.log });
  const presenceScheduler = require('./presence-scheduler').createPresenceScheduler({
    getMainWindow: () => deps.mainWindow,
    getPetWindow: () => deps.petWindow,
    isBackendReady: () => Boolean(deps.backendReady),
    isScreenLocked: () => Boolean(deps.systemScreenLocked),
    isChatBusy: () => Boolean(hostView.current().busy),
    getAgentActivity: () => deps.getAgentActivity?.() || { running: false, phase: 'idle', lastFinishedAt: 0 },
    getPersonaId: () => currentPersonaId,
    getPreferences: () => deps.preferences || {},
    requestApi: (route, options) => deps.requestApi(route, options),
    powerMonitor: electronPowerMonitor,
    desktopCapturer: electronDesktopCapturer,
    globalShortcut: electronGlobalShortcut,
    notifier: proactiveNotifier,
    screenPeek,
  });
  const deliverProactiveMessage = (payload, opts) => presenceScheduler.deliverProactive(payload, opts);
  const syncPeekSettingsFromHost = (next) => presenceScheduler.syncPeekSettings(next);
  presenceScheduler.start({ appWhenReady: deps.app?.whenReady?.() });
  deps.app.on?.('will-quit', () => {
    presenceScheduler.stop();
  });
  const observedWindows = new WeakSet();
  async function syncHostView() {
    const win=deps.mainWindow,view=hostView.current();
    if(!/^p_[a-f0-9]{8}$/.test(view.personaId))return;
    if(win && !observedWindows.has(win)){
      observedWindows.add(win);
      for(const name of ['hide','minimize','closed'])win.on?.(name,()=>{hostView.touch();void syncHostView();});
    }
    try{return await deps.requestApi('/app/api/r28/view',{method:'POST',timeoutMs:10000,
      headers:{'x-dsh-host-token':require('./r24-host-secret').token},body:JSON.stringify({personaId:view.personaId,
        viewEpoch:view.epoch,visible:!!win && !win.isDestroyed() && win.isVisible()===true,chatting:view.busy})});}catch{return {ok:false};}
  }
  function beginHostWork(pid){const end=hostView.begin(pid);void syncHostView();return()=>{end();void syncHostView();};}
  const workDeps=Object.create(deps);
  Object.defineProperties(workDeps,{r28WorkProgress:{value:workProgress},r28BeginActivity:{value:beginHostWork}});
  require('./r28-daily-ipc').registerIpc(ipcMain,deps);
  require('./r29-gallery-ipc').registerIpc(ipcMain,deps,{configuredGallery:true});
  const dshBridge = require('./r26-dsh-chat-bridge').create({
    createLegacy: adapters => require('./r24-work-host').create(workDeps, adapters),
    currentPersonaId: () => currentPersonaId,
    legacyIntent: require('./r24-readonly-task').intent,
  });
  require('./r26-dsh-session').bind(dshBridge);
  const readonlyWork = dshBridge.handleLegacy;
  ipcMain.handle('r24:cancel-work', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false };
    try {
      if (payload !== undefined) {
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)
            || Object.keys(payload).length !== 2 || !Object.hasOwn(payload, 'taskId') || !Object.hasOwn(payload, 'personaId')
            || typeof payload.taskId !== 'string' || !/^[a-f0-9-]{36}$/.test(payload.taskId)
            || typeof payload.personaId !== 'string' || !/^p_[a-f0-9]{8}$/.test(payload.personaId)) return { ok: false };
        const current = readonlyWork.current();
        if (!current || current.taskId !== payload.taskId || current.personaId !== payload.personaId
            || hostView.current().personaId !== payload.personaId) return { ok: false, stale: true };
        return await readonlyWork.cancel(payload.taskId);
      }
      // Original global stop remains the explicit legacy current-task action.
      await dshBridge.invalidate(); return await readonlyWork.cancel();
    } catch { return { ok: false, error: '任务清理尚未确认完成，请保留窗口。' }; }
  });
  require('./trial-model-quit').install(deps.app, dshBridge, message=>deps.dialog.showErrorBox('DSH退出未完成',message));
  ipcMain.handle('chat:history', async (event, personaId, modeValue) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '聊天记录请求来源无效。' };
    const id = String(personaId || '');
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    const mode = String(modeValue || 'hybrid');
    if (!['work', 'companion', 'hybrid'].includes(mode)) return { ok: false, error: '聊天模式无效。' };
    const selection = ++selectionGeneration;
    const selected = () => selection === selectionGeneration && currentPersonaId === id
      && hostView.current().personaId === id;
    const stale = () => ({ ok: false, cancelled: true, error: '角色选择已变化，旧记录未加载。' });
    if (currentPersonaId !== id) {
      currentPersonaId = id; hostView.select(id);
      await Promise.all([dshBridge.invalidate(),readonlyWork.cancel()]);
    }
    if (!selected()) return stale();
    await syncHostView();
    if (!selected()) return stale();
    const result = await deps.requestApi(`/app/api/history?persona_id=${encodeURIComponent(id)}&mode=${encodeURIComponent(mode)}`, { timeoutMs: 15000 });
    return selected() ? result : stale();
  });
  ipcMain.handle('chat:companion-life', async (event, personaId) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const id = String(personaId || '');
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    try {
      return await deps.requestApi(`/app/api/companion/life?persona_id=${encodeURIComponent(id)}`, { timeoutMs: 8000 });
    } catch {
      return { ok: false };
    }
  });
  ipcMain.handle('chat:companion-memory-overview', async (event, personaId) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const id = String(personaId || '');
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    try {
      return await deps.requestApi(`/app/api/companion/memory/overview?persona_id=${encodeURIComponent(id)}`, { timeoutMs: 10000 });
    } catch {
      return { ok: false, error: '读取印象与日记概览失败。' };
    }
  });
  ipcMain.handle('chat:companion-memory-action', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || body.persona_id || '');
    const action = String(body.action || '').trim().toLowerCase();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    if (!['extract', 'reflect', 'write_diary', 'settings'].includes(action)) {
      return { ok: false, error: '操作类型无效。' };
    }
    const reqBody = { persona_id: id, action };
    if (action === 'settings') {
      if (typeof body.auto_memory === 'boolean') reqBody.auto_memory = body.auto_memory;
      if (typeof body.utility_model === 'string') reqBody.utility_model = body.utility_model.slice(0, 120);
    }
    try {
      return await deps.requestApi('/app/api/companion/memory/action', {
        method: 'POST',
        timeoutMs: action === 'settings' ? 10000 : 90000,
        body: JSON.stringify(reqBody),
      });
    } catch {
      return { ok: false, error: '操作超时或服务暂不可用，请稍后重试。' };
    }
  });
  ipcMain.handle('companion:proactive-status', async (event, personaId) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const id = String(personaId || currentPersonaId || '');
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    try {
      return await deps.requestApi(`/app/api/companion/proactive/status?persona_id=${encodeURIComponent(id)}`, { timeoutMs: 8000 });
    } catch {
      return { ok: false };
    }
  });
  ipcMain.handle('companion:proactive-settings', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const safe = {};
    if (typeof body.enabled === 'boolean') safe.enabled = body.enabled;
    if (typeof body.focus_mute === 'boolean') safe.focus_mute = body.focus_mute;
    if (body.cooldown_min != null) safe.cooldown_min = Number(body.cooldown_min);
    if (typeof body.quiet_hours === 'string') safe.quiet_hours = body.quiet_hours.slice(0, 20);
    if (typeof body.persona_id === 'string') {
      const pid = body.persona_id.trim();
      if (!pid || /^p_[a-f0-9]{8}$/.test(pid)) safe.persona_id = pid;
    }
    if (typeof body.style === 'string' && ['auto', 'quiet', 'balanced', 'lively'].includes(body.style)) {
      safe.style = body.style;
    }
    try {
      return await deps.requestApi('/app/api/companion/proactive/settings', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify(safe),
      });
    } catch {
      return { ok: false, error: '保存主动陪伴设置失败。' };
    }
  });
  ipcMain.handle('companion:proactive-test', async (event, personaId) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const id = String(personaId || currentPersonaId || '');
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    try {
      const agentActivity = deps.getAgentActivity?.() || null;
      const res = await deps.requestApi('/app/api/companion/proactive/tick', {
        method: 'POST',
        timeoutMs: 20000,
        body: JSON.stringify({
          persona_id: id,
          trigger: 'manual_test',
          focus_active: false,
          locked: false,
          deliver_to_chat: true,
          ...(agentActivity?.running ? { agent_activity: agentActivity } : {}),
        }),
      });
      if (res?.ok && res.action === 'speak' && res.text) {
        const payload = {
          thoughtId: String(res.thought_id || ''),
          messageId: String(res.message_id || ''),
          createdAt: Number(res.created_at || Date.now() / 1000),
          text: String(res.text || ''),
          emotion: String(res.emotion || 'neutral'),
          trigger: 'manual_test',
          personaId: id,
        };
        deliverProactiveMessage(payload, { allowNotify: false });
        if (deps.petWindow && !deps.petWindow.isDestroyed() && deps.petWindow.isVisible?.()) {
          deps.petWindow.webContents.send('pet:proactive-bubble', payload);
        }
      }
      return res;
    } catch {
      return { ok: false, error: '测试内心独白失败。' };
    }
  });
  ipcMain.handle('companion:proactive-feedback', async (event, payload) => {
    if (!deps.isTrustedPetFrame?.(event) && !deps.isTrustedMainFrame(event)) return { ok: false };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || body.persona_id || currentPersonaId || '');
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false };
    const outcome = ['engaged', 'ignored', 'dismissed'].includes(body.outcome) ? body.outcome : 'ignored';
    try {
      return await deps.requestApi('/app/api/companion/proactive/feedback', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify({
          persona_id: id,
          thought_id: String(body.thoughtId || '').slice(0, 40),
          outcome,
        }),
      });
    } catch {
      return { ok: false };
    }
  });
  ipcMain.handle('companion:set-focus-mode', (event, enabled) => {
    if (!deps.isTrustedPetFrame?.(event) && !deps.isTrustedMainFrame(event)) return false;
    return presenceScheduler.setManualFocus(Boolean(enabled));
  });
  ipcMain.handle('system-monitor:status', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    try {
      const res = await deps.requestApi('/app/api/system/monitor/status', { timeoutMs: 8000 });
      if (res?.settings) syncPeekSettingsFromHost(res.settings);
      return res;
    } catch {
      return { ok: false, error: '读取电脑监测状态失败。' };
    }
  });
  ipcMain.handle('system-monitor:settings', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const safe = {};
    if (typeof body.enabled === 'boolean') safe.enabled = body.enabled;
    if (body.mem_pct != null) safe.mem_pct = Number(body.mem_pct);
    if (body.cpu_pct != null) safe.cpu_pct = Number(body.cpu_pct);
    if (body.disk_gb != null) safe.disk_gb = Number(body.disk_gb);
    if (body.battery_pct != null) safe.battery_pct = Number(body.battery_pct);
    if (Array.isArray(body.whitelist)) safe.whitelist = body.whitelist.map(x => String(x || '').slice(0, 64)).filter(Boolean).slice(0, 40);
    if (typeof body.add_whitelist === 'string') safe.add_whitelist = body.add_whitelist.slice(0, 64);
    if (typeof body.remove_whitelist === 'string') safe.remove_whitelist = body.remove_whitelist.slice(0, 64);
    if (body.mute_minutes != null) safe.mute_minutes = Number(body.mute_minutes);
    if (body.unmute === true) safe.unmute = true;
    if (typeof body.activity_awareness === 'boolean') safe.activity_awareness = body.activity_awareness;
    if (typeof body.screen_peek_on_mention === 'boolean') safe.screen_peek_on_mention = body.screen_peek_on_mention;
    if (typeof body.screen_peek_hotkey === 'string') safe.screen_peek_hotkey = body.screen_peek_hotkey.trim().slice(0, 32);
    if (typeof body.game_watch_enabled === 'boolean') safe.game_watch_enabled = body.game_watch_enabled;
    try {
      const saved = await deps.requestApi('/app/api/system/monitor/settings', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify(safe),
      });
      if (saved?.settings) syncPeekSettingsFromHost(saved.settings);
      return saved;
    } catch {
      return { ok: false, error: '保存电脑监测设置失败。' };
    }
  });
  ipcMain.handle('web-search:settings-get', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    try {
      return await deps.requestApi('/app/api/web-search/settings', { timeoutMs: 8000 });
    } catch {
      return { ok: false, error: '读取联网搜索设置失败。' };
    }
  });
  ipcMain.handle('web-search:settings-save', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const safe = {};
    if (typeof body.enabled === 'boolean') safe.enabled = body.enabled;
    if (typeof body.chat_lookup === 'boolean') safe.chat_lookup = body.chat_lookup;
    if (typeof body.provider === 'string' && ['duckduckgo_html', 'deepseek', 'tavily'].includes(body.provider)) {
      safe.provider = body.provider;
    }
    if (typeof body.deepseek_paid_enabled === 'boolean') safe.deepseek_paid_enabled = body.deepseek_paid_enabled;
    if (typeof body.self_trigger === 'boolean') safe.self_trigger = body.self_trigger;
    if (typeof body.allow_proxy === 'boolean') safe.allow_proxy = body.allow_proxy;
    if (typeof body.deepseek_api_key === 'string' && body.deepseek_api_key.trim()) {
      safe.deepseek_api_key = body.deepseek_api_key.trim().slice(0, 4096);
    }
    if (body.clear_deepseek_key === true) safe.clear_deepseek_key = true;
    if (typeof body.tavily_api_key === 'string' && body.tavily_api_key.trim()) {
      safe.tavily_api_key = body.tavily_api_key.trim().slice(0, 4096);
    }
    if (body.clear_tavily_key === true) safe.clear_tavily_key = true;
    try {
      return await deps.requestApi('/app/api/web-search/settings', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify(safe),
      });
    } catch {
      return { ok: false, error: '保存联网搜索设置失败。' };
    }
  });
  ipcMain.handle('web-search:test', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const query = String(body.query || 'OpenAI').trim().slice(0, 80) || 'OpenAI';
    try {
      return await deps.requestApi('/app/api/web-search/test', {
        method: 'POST',
        timeoutMs: 15000,
        body: JSON.stringify({ query }),
      });
    } catch {
      return { ok: false, error: '测试搜索失败或超时。' };
    }
  });
  ipcMain.handle('chat:peek-screen', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    if (!deps.backendReady) return { ok: false, error: '服务未就绪。' };
    try {
      const fg = await deps.requestApi('/app/api/system/monitor/foreground', { timeoutMs: 5000 });
      if (fg?.settings) syncPeekSettingsFromHost(fg.settings);
      if (presenceScheduler.getPeekSettings().screen_peek_on_mention === false) {
        return { ok: false, skipped: true, reason: 'disabled' };
      }
      if (!fg?.ok || !fg.eligible || !fg.target) {
        return { ok: false, skipped: true, reason: fg?.reason || 'no_target' };
      }
      const cap = await screenPeek.captureTargetWindow({
        desktopCapturer: electronDesktopCapturer,
        target: fg.target,
      });
      if (!cap?.ok || !cap.dataUrl) {
        return { ok: false, skipped: true, reason: 'capture_unavailable' };
      }
      return {
        ok: true,
        dataUrl: cap.dataUrl,
        label: fg.target.label || fg.target.title || '刚才的窗口',
        title: fg.target.title || '',
        isGaming: Boolean(fg.target.is_gaming),
      };
    } catch {
      return { ok: false, skipped: true, reason: 'error' };
    }
  });
  ipcMain.handle('system-monitor:test', async (event, personaId) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const id = String(personaId || currentPersonaId || '');
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    try {
      const res = await deps.requestApi('/app/api/system/monitor/tick', {
        method: 'POST',
        timeoutMs: 15000,
        body: JSON.stringify({ persona_id: id, force_test: true }),
      });
      if (res?.ok && res.action === 'alert' && res.text) {
        const payload = {
          thoughtId: String(res.alert_id || ''),
          messageId: String(res.message_id || ''),
          createdAt: Number(res.created_at || Date.now() / 1000),
          text: String(res.text || ''),
          emotion: String(res.emotion || 'neutral'),
          trigger: 'system_monitor',
          personaId: id,
          systemAlert: res.system_alert || null,
        };
        deliverProactiveMessage(payload, { allowNotify: false });
      }
      return res;
    } catch {
      return { ok: false, error: '执行电脑体检失败。' };
    }
  });
  ipcMain.handle('chat:relation-tracking', (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '养成设置请求来源无效。' };
    const id = String(payload?.personaId || '');
    const mode = String(payload?.mode || 'hybrid');
    if ((id && !/^p_[a-f0-9]{8}$/.test(id)) || typeof payload?.enabled !== 'boolean'
        || !['work', 'companion', 'hybrid'].includes(mode)) {
      return { ok: false, error: '养成设置格式无效。' };
    }
    return deps.requestApi('/app/api/relation', { method: 'POST', body: JSON.stringify({
      persona_id: id, enabled: payload.enabled, mode,
    }) });
  });
  ipcMain.handle('relation:delete-milestone', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const id = String(payload?.personaId || '');
    const mode = String(payload?.mode || 'hybrid');
    const milestoneId = String(payload?.milestoneId || '').trim();
    if ((id && !/^p_[a-f0-9]{8}$/.test(id)) || !['work', 'companion', 'hybrid'].includes(mode) || !milestoneId) {
      return { ok: false, error: '里程碑参数无效。' };
    }
    try {
      return await deps.requestApi('/app/api/relation/milestones/delete', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify({ persona_id: id, mode, milestone_id: milestoneId.slice(0, 64) }),
      });
    } catch {
      return { ok: false, error: '移除里程碑失败。' };
    }
  });
  ipcMain.handle('chat:personas', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '人设列表请求来源无效。' };
    return deps.requestApi('/app/api/personas');
  });
  ipcMain.handle('chat:speak', async (event, value) => {
    if (!deps.isTrustedMainFrame(event)) {
      return { ok: false, error: '语音请求来源无效。' };
    }
    const payload = typeof value === 'string' ? { text: value } : (value || {});
    const text = String(payload.text || '').trim();
    if (!text || text.length > 1000) return { ok: false, error: '语音文字为空或超过 1000 字。' };
    const emotion = ['auto', 'neutral', 'joy', 'sad', 'angry', 'calm'].includes(payload.emotion)
      ? payload.emotion : 'auto';
    const mode = ['work', 'companion', 'hybrid'].includes(payload.mode) ? payload.mode : 'hybrid';
    const personaId = String(payload.personaId || '');
    if (personaId && !/^p_[a-f0-9]{8}$/.test(personaId)) {
      return { ok: false, error: '所选人设无效。' };
    }
    if (!deps.backendReady || !deps.appToken) return { ok: false, error: '机器人服务还没有启动完成。' };
    try {
      const response = await fetch(`${deps.BASE_URL}/app/api/speech`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${deps.appToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ text, emotion, mode, persona_id: personaId }),
        signal: AbortSignal.timeout(95000),
      });
      if (!response.ok) {
        let body = {};
        try { body = await response.json(); } catch { /* keep the generic error */ }
        return { ok: false, error: body.error || `语音服务返回 ${response.status}` };
      }
      const mime = String(response.headers.get('content-type') || '').split(';', 1)[0].toLowerCase();
      if (!['audio/mpeg', 'audio/wav'].includes(mime)) {
        return { ok: false, error: '语音服务返回了不支持的音频格式。' };
      }
      const declaredSize = Number(response.headers.get('content-length') || 0);
      if (declaredSize > 8 * 1024 * 1024) return { ok: false, error: '语音文件超过 8 MB 限制。' };
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!bytes.length || bytes.length > 8 * 1024 * 1024) {
        return { ok: false, error: '语音文件为空或超过 8 MB 限制。' };
      }
      const resolvedEmotion = deps.normalizePetEmotion(response.headers.get('x-desktop-speech-emotion'));
      return { ok: true, mime, base64: bytes.toString('base64'), emotion: resolvedEmotion };
    } catch (error) {
      deps.log('Desktop speech request failed', error.message);
      return { ok: false, error: '语音生成连接失败，请检查服务和网络后重试。' };
    }
  });
  ipcMain.handle('chat:media', async (event, mediaId) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '媒体请求来源无效。' };
    const id = String(mediaId || '');
    if (!/^[A-Za-z0-9_-]{16}$/.test(id)) return { ok: false, error: '图片标识无效。' };
    return deps.requestApi(`/app/api/media/${id}`);
  });
  ipcMain.handle('chat:attachment-meta', async (event, attachmentId) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '附件请求来源无效。' };
    const id = String(attachmentId || '');
    if (!/^[A-Za-z0-9_-]{22}$/.test(id)) return { ok: false, error: '附件标识无效。' };
    return deps.requestApi(`/app/api/attachments/${id}/meta`);
  });
  ipcMain.handle('chat:preview-video', async (event, attachmentId) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '视频预览请求来源无效。' };
    const id = String(attachmentId || '');
    if (!/^[A-Za-z0-9_-]{22}$/.test(id)) return { ok: false, error: '附件标识无效。' };
    if (!deps.backendReady || !deps.appToken) return { ok: false, error: '机器人服务还没有启动完成。' };
    const metadataResult = await deps.requestApi(`/app/api/attachments/${id}/meta`);
    const metadata = metadataResult?.attachment;
    const mime = deps.inlineVideoMime(metadata);
    if (!metadataResult?.ok || !metadata || metadata.kind !== 'video') {
      return { ok: false, error: metadataResult?.error || '该附件不是可播放的视频。' };
    }
    if (!mime) return { ok: false, error: '该视频格式暂不支持内嵌播放，请下载后打开。' };
    if (Number(metadata.size) > deps.MAX_INLINE_VIDEO_BYTES) return { ok: false, error: '视频超过本机预览上限，请下载后打开。' };
    try {
      const response = await fetch(`${deps.BASE_URL}/app/api/attachments/${id}/download`, {
        headers: { authorization: `Bearer ${deps.appToken}` },
        signal: AbortSignal.timeout(120000),
      });
      if (!response.ok) {
        let body = {};
        try { body = await response.json(); } catch { /* use the status fallback */ }
        return { ok: false, error: body.error || `视频读取失败（${response.status}）` };
      }
      const bytes = await deps.readBoundedVideoBody(response);
      if (Number(metadata.size) !== bytes.byteLength) return { ok: false, error: '视频内容不完整，请重新加载或下载。' };
      return { ok: true, mime, bytes };
    } catch (error) {
      deps.log('Video preview failed', error.message);
      return { ok: false, error: error instanceof RangeError ? error.message : '视频预览失败，请重试或下载。' };
    }
  });
  ipcMain.handle('chat:delete-attachment', async (event, attachmentId) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '删除附件请求来源无效。' };
    const id = String(attachmentId || '');
    if (!/^[A-Za-z0-9_-]{22}$/.test(id)) return { ok: false, error: '附件标识无效。' };
    return deps.requestApi(`/app/api/attachments/${id}`, { method: 'DELETE' });
  });
  ipcMain.handle('chat:download-attachment', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '下载附件请求来源无效。' };
    const id = String(payload?.attachmentId || '');
    if (!/^[A-Za-z0-9_-]{22}$/.test(id)) return { ok: false, error: '附件标识无效。' };
    if (!deps.backendReady || !deps.appToken) return { ok: false, error: '机器人服务还没有启动完成。' };
    const metadataResult = await deps.requestApi(`/app/api/attachments/${id}/meta`);
    const metadata = metadataResult?.attachment;
    if (!metadataResult?.ok || !metadata) return { ok: false, error: metadataResult?.error || '附件已过期。' };
    const maxBytes = metadata.kind === 'video' ? deps.ATTACHMENT_LIMITS.maxVideoBytes : deps.ATTACHMENT_LIMITS.maxFileBytes;
    if (!Number.isSafeInteger(metadata.size) || metadata.size <= 0 || metadata.size > maxBytes) {
      return { ok: false, error: '附件大小超出本机下载上限。' };
    }
    let save;
    try {
      const options = {
        title: '保存聊天附件',
        defaultPath: deps.safeDownloadName(payload?.name),
        buttonLabel: '保存',
      };
      save = deps.mainWindow && !deps.mainWindow.isDestroyed()
        ? await deps.dialog.showSaveDialog(deps.mainWindow, options)
        : await deps.dialog.showSaveDialog(options);
    } catch (error) {
      deps.log('Could not open attachment save dialog', error.message);
      return { ok: false, error: '保存对话框无法打开。' };
    }
    if (save.canceled || !save.filePath) return { ok: false, cancelled: true };
    const tempPath = `${save.filePath}.part-${deps.crypto.randomUUID()}`;
    try {
      const response = await fetch(`${deps.BASE_URL}/app/api/attachments/${id}/download`, {
        headers: { authorization: `Bearer ${deps.appToken}` },
        signal: AbortSignal.timeout(30 * 60 * 1000),
      });
      if (!response.ok) {
        let body = {};
        try { body = await response.json(); } catch { /* use the status fallback */ }
        return { ok: false, error: body.error || `下载失败（${response.status}）` };
      }
      const declaredSize = Number(response.headers.get('content-length') || 0);
      if (declaredSize && declaredSize !== metadata.size) return { ok: false, error: '附件长度与记录不一致。' };
      let receivedSize = 0;
      const reader = response.body?.getReader();
      if (!reader) return { ok: false, error: '服务没有返回可保存的附件内容。' };
      const output = await deps.fs.promises.open(tempPath, 'wx');
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          receivedSize += part.value.byteLength;
          if (receivedSize > maxBytes || receivedSize > metadata.size) {
            await reader.cancel();
            throw new Error('附件超过下载上限或长度不一致');
          }
          await output.write(Buffer.from(part.value));
        }
      } finally {
        await output.close();
      }
      if (receivedSize !== metadata.size) {
        return { ok: false, error: '下载内容不完整或超出大小限制，请重试。' };
      }
      await deps.fs.promises.rename(tempPath, save.filePath);
      return { ok: true, name: deps.path.basename(save.filePath) };
    } catch (error) {
      deps.log('Attachment download failed', error.message);
      return { ok: false, error: '附件下载失败，请检查服务状态和磁盘空间后重试。' };
    } finally {
      await deps.fs.promises.unlink(tempPath).catch(() => {});
    }
  });
  ipcMain.handle('chat:upload-attachment', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '上传附件请求来源无效。' };
    const value = payload?.bytes;
    let bytes;
    if (value instanceof Uint8Array) {
      bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    } else if (value instanceof ArrayBuffer) {
      bytes = Buffer.from(value);
    } else {
      return { ok: false, error: '附件数据格式无效。' };
    }
    if (!bytes.length || bytes.length > deps.ATTACHMENT_LIMITS.maxFileBytes) {
      return { ok: false, error: '单个附件不能为空或超过 20 MB。' };
    }
    const uploadId = String(payload?.uploadId || '');
    if (!/^[0-9a-f-]{36}$/i.test(uploadId)) return { ok: false, error: '上传任务标识无效。' };
    if (deps.activeAttachmentUploads.has(uploadId)) return { ok: false, error: '上传任务已存在。' };
    const controller = new AbortController();
    const senderId = event.sender.id;
    const activeUpload = { controller, senderId, cancelRequested: false };
    const uploadTimeout = setTimeout(() => controller.abort(), 120000);
    deps.activeAttachmentUploads.set(uploadId, activeUpload);
    try {
      const name = String(payload?.name || 'attachment.txt').slice(0, 160);
      const contentType = String(payload?.contentType || 'application/octet-stream')
        .replace(/[\r\n]/g, '').slice(0, 100);
      return await deps.requestAttachmentUpload(bytes, {
        signal: controller.signal,
        onProgress: (loaded, total) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send('chat:attachment-progress', { uploadId, loaded, total });
          }
        },
        headers: {
          'content-type': 'application/octet-stream',
          'x-file-name': encodeURIComponent(name),
          'x-file-content-type': contentType,
        },
      });
    } catch (error) {
      if (activeUpload.cancelRequested) return { ok: false, cancelled: true, error: '上传已取消，可点击重试。' };
      if (controller.signal.aborted) return { ok: false, error: '上传超时，请重试。' };
      deps.log('Attachment upload failed', error.message);
      return { ok: false, error: '附件上传失败，请重试。' };
    } finally {
      clearTimeout(uploadTimeout);
      deps.activeAttachmentUploads.delete(uploadId);
    }
  });
  ipcMain.handle('chat:choose-upload-video', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '视频上传请求来源无效。' };
    const uploadId = String(payload?.uploadId || '');
    if (!/^[0-9a-f-]{36}$/i.test(uploadId) || deps.activeAttachmentUploads.has(uploadId)) {
      return { ok: false, error: '上传任务标识无效。' };
    }
    const selection = await deps.dialog.showOpenDialog(deps.mainWindow, {
      title: '选择要发送的视频（最大 1 GB）', properties: ['openFile'],
      filters: [{ name: '视频', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi'] }],
    });
    if (selection.canceled || !selection.filePaths?.[0]) return { ok: true, canceled: true };
    const filePath = selection.filePaths[0];
    return require('./chat-file-upload').uploadVideoFile(event, payload, filePath, deps);
  });
  ipcMain.handle('chat:upload-dropped-video', (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '上传请求来源无效。' };
    return require('./chat-file-upload').uploadVideoFile(event, payload, payload?.filePath, deps);
  });
  ipcMain.handle('chat:recall', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '撤回请求来源无效。' };
    const personaId = String(payload?.personaId || ''), mode = String(payload?.mode || 'hybrid');
    const id = String(payload?.messageId || '');
    if ((personaId && !/^p_[a-f0-9]{8}$/.test(personaId)) || !['work', 'companion', 'hybrid'].includes(mode)
        || !/^[a-f0-9]{32}$/.test(id)) return { ok: false, error: '撤回消息标识无效。' };
    await dshBridge.invalidate();
    return deps.requestApi('/app/api/chat/recall', { method: 'POST', body: JSON.stringify({ persona_id: personaId, mode, message_id: id }) });
  });
  ipcMain.handle('chat:cancel-upload', async (event, uploadIdValue) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '取消上传请求来源无效。' };
    const uploadId = String(uploadIdValue || '');
    const active = deps.activeAttachmentUploads.get(uploadId);
    if (!active || active.senderId !== event.sender.id) return { ok: false, error: '上传任务不存在。' };
    active.cancelRequested = true;
    active.controller.abort();
    return { ok: true };
  });
  ipcMain.handle('chat:request-status', (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const personaId = String(payload?.personaId || '');
    const requestId = String(payload?.requestId || '');
    if ((personaId && !/^p_[a-f0-9]{8}$/.test(personaId)) || !/^[A-Za-z0-9_-]{1,100}$/.test(requestId)) {
      return { ok: false, error: '请求身份无效。' };
    }
    return deps.requestApi(`/app/api/chat/status?persona_id=${encodeURIComponent(personaId)}&request_id=${encodeURIComponent(requestId)}`);
  });
  ipcMain.handle('chat:send', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '发送消息请求来源无效。' };
    const text = String(payload?.text || '').trim();
    const mode = String(payload?.mode || 'hybrid');
    const personaId = String(payload?.personaId || '');
    if (personaId && !/^p_[a-f0-9]{8}$/.test(personaId)) return { ok: false, error: '人设标识无效。' };
    const attachments = Array.isArray(payload?.attachments) ? payload.attachments : [];
    const attachmentIds = Array.isArray(payload?.attachmentIds) ? payload.attachmentIds : [];
    if (attachments.length + attachmentIds.length > deps.ATTACHMENT_LIMITS.maxAttachments) {
      return { ok: false, error: `每条消息最多发送 ${deps.ATTACHMENT_LIMITS.maxAttachments} 个附件。` };
    }
    if (attachmentIds.some((id) => !/^[A-Za-z0-9_-]{22}$/.test(String(id || '')))) {
      return { ok: false, error: '附件标识无效，请重新添加文件。' };
    }
    if (!text && !attachments.length && !attachmentIds.length && !payload?.surfCard?.title) return { ok: false, error: '先写点内容或添加附件再发送。' };
    if (text.length > 8000) return { ok: false, error: '单条文字最多 8000 个字符。' };
    if (!['work', 'companion', 'hybrid'].includes(mode)) return { ok: false, error: '聊天模式无效。' };
    const userParts = payload?.userParts;
    const grouped = require('../ui/chat-presentation').userGroups(text, userParts,
      [...attachments, ...attachmentIds.map(attachment_id => ({ attachment_id }))]);
    if (userParts !== undefined && ((!grouped && (!Array.isArray(userParts) || userParts.length < 2 || userParts.length > 8
        || userParts.some(part => typeof part !== 'string' || !part || part !== part.trim())
        || userParts.join('\n\n') !== text || attachments.length > 0 || attachmentIds.length > 0))
        || text.length > 4000)) {
      return { ok: false, error: '攒批原文无效；仅支持合计4000字符、2–8段原文及本批附件。' };
    }
    const cleanAttachments = [];
    let totalImageBytes = 0;
    for (const item of attachments) {
      const dataUrl = String(item?.data_url || '');
      const match = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl);
      if (!match) return { ok: false, error: '附件只能是有效的 PNG、JPEG、WebP 或 GIF 图片。' };
      const size = Math.floor(match[2].length * 3 / 4);
      if (size > deps.ATTACHMENT_LIMITS.maxImageBytes) {
        return { ok: false, error: `单张图片不能超过 ${deps.ATTACHMENT_LIMITS.maxImageBytes / (1024 * 1024)} MB。` };
      }
      totalImageBytes += size;
      if (totalImageBytes > deps.ATTACHMENT_LIMITS.maxImageTotalBytes) {
        return { ok: false, error: `图片总大小不能超过 ${deps.ATTACHMENT_LIMITS.maxImageTotalBytes / (1024 * 1024)} MB。` };
      }
      cleanAttachments.push({ data_url: dataUrl });
    }
    selectionGeneration++;
    currentPersonaId = personaId;
    hostView.select(personaId);
    const finishHostActivity=beginHostWork(personaId);
    try {
    await syncHostView();
    await dshBridge.invalidate();
    const dshContext = { text, persona_id: personaId, request_id: String(payload?.requestId || ''),
      quoteId: payload?.quoteId, attachments, attachmentIds, userParts };
    dshBridge.setCurrent(dshContext);
    const workResult = await readonlyWork(payload);
    if (workResult) return workResult;
    const rawSurfCard = payload?.surfCard && typeof payload.surfCard === 'object' ? payload.surfCard : null;
    const cleanSurfCard = rawSurfCard && String(rawSurfCard.title || '').trim()
      ? {
        item_id: String(rawSurfCard.item_id || rawSurfCard.id || '').slice(0, 64),
        title: String(rawSurfCard.title || '').trim().slice(0, 140),
        summary: String(rawSurfCard.summary || '').trim().slice(0, 200),
        source_name: String(rawSurfCard.source_name || '').trim().slice(0, 32),
        source_badge: String(rawSurfCard.source_badge || '').trim().slice(0, 4),
        source_tone: String(rawSurfCard.source_tone || '').trim().slice(0, 16),
        match_label: String(rawSurfCard.match_label || '').trim().slice(0, 32),
        url: String(rawSurfCard.url || '').trim().slice(0, 500),
      }
      : null;
    const rawPeek = payload?.screenPeek && typeof payload.screenPeek === 'object' ? payload.screenPeek : null;
    const cleanScreenPeek = rawPeek
      && typeof rawPeek.dataUrl === 'string'
      && /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(rawPeek.dataUrl)
      && rawPeek.dataUrl.length <= 650_000
      ? { data_url: rawPeek.dataUrl, label: String(rawPeek.label || '当前窗口').slice(0, 80) }
      : null;
    const requestBodyObj = {
      text,
      mode,
      persona_id: personaId,
      request_id: String(payload?.requestId || ''),
      quote_id: String(payload?.quoteId || '').slice(0, 100),
      attachments: cleanAttachments,
      attachment_ids: attachmentIds.map(String),
      ...(cleanSurfCard ? { surf_card: cleanSurfCard } : {}),
      ...(cleanScreenPeek ? { screen_peek: cleanScreenPeek } : {}),
      ...(payload?.agentEnabled === true ? { agent_enabled: true } : {}),
      ...(Array.isArray(payload?.agentSessions) && payload.agentSessions.length
        ? { agent_sessions: payload.agentSessions.slice(0, 8) }
        : {}),
      ...(userParts !== undefined ? { user_parts: userParts.slice() } : {}),
    };
    const sendPlain = () => deps.requestApi('/app/api/chat', {
      method: 'POST',
      timeoutMs: deps.CHAT_SEND_TIMEOUT_MS,
      body: JSON.stringify(requestBodyObj),
    });
    const canStream = Boolean(
      deps.BASE_URL && deps.appToken && deps.backendReady
      && typeof fetch === 'function'
      && event?.sender && typeof event.sender.send === 'function'
      && !event.sender.isDestroyed?.(),
    );
    let chatResult = null;
    if (canStream) {
      try {
        const response = await fetch(`${deps.BASE_URL}/app/api/chat/stream`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${deps.appToken}`,
            'content-type': 'application/json',
            accept: 'text/event-stream',
          },
          body: JSON.stringify(requestBodyObj),
          signal: AbortSignal.timeout(deps.CHAT_SEND_TIMEOUT_MS),
        });
        const ctype = String(response.headers.get('content-type') || '').toLowerCase();
        if (response.ok && ctype.includes('text/event-stream') && response.body) {
          const reader = response.body.getReader();
          const decoder = new TextDecoder('utf-8');
          let buffer = '';
          const emitFrame = (rawFrame) => {
            let evtName = 'message';
            const dataLines = [];
            for (const rawLine of rawFrame.split(/\r?\n/)) {
              if (rawLine.startsWith('event:')) evtName = rawLine.slice(6).trim();
              else if (rawLine.startsWith('data:')) dataLines.push(rawLine.slice(5).trim());
            }
            if (!dataLines.length) return;
            let parsed;
            try { parsed = JSON.parse(dataLines.join('\n')); } catch { return; }
            if (evtName === 'delta' && typeof parsed?.text === 'string' && parsed.text) {
              if (!event.sender.isDestroyed?.()) {
                event.sender.send('chat:stream-delta', {
                  requestId: requestBodyObj.request_id,
                  personaId,
                  delta: parsed.text,
                });
              }
            } else if (evtName === 'status' && typeof parsed?.text === 'string' && parsed.text) {
              if (!event.sender.isDestroyed?.()) {
                event.sender.send('chat:stream-status', {
                  requestId: requestBodyObj.request_id,
                  personaId,
                  text: parsed.text.slice(0, 80),
                });
              }
            } else if (evtName === 'done' || evtName === 'error') {
              chatResult = parsed;
            }
          };
          while (true) {
            const { value, done } = await reader.read();
            if (value) {
              buffer += decoder.decode(value, { stream: !done });
              const frames = buffer.split(/\r?\n\r?\n/);
              buffer = frames.pop() || '';
              for (const frame of frames) emitFrame(frame);
            }
            if (done) {
              if (buffer.trim()) emitFrame(buffer);
              break;
            }
          }
        } else if (!response.ok && response.status !== 404) {
          try { chatResult = await response.json(); } catch { /* fallback below */ }
        }
      } catch (streamError) {
        deps.log?.('Desktop chat stream fallback', streamError?.message || String(streamError));
      }
    }
    if (!chatResult) chatResult = await sendPlain();
    r37Background.reply(personaId,dshContext.request_id,chatResult);
    return dshBridge.observe(dshContext, chatResult);
    } finally { finishHostActivity(); }
  });

  ipcMain.handle('chat:narrate-agent', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '未受信任的页面请求。' };
    const data = payload && typeof payload === 'object' ? payload : {};
    return deps.requestApi('/app/api/chat/narrate-agent', {
      method: 'POST',
      timeoutMs: deps.CHAT_SEND_TIMEOUT_MS,
      body: JSON.stringify({
        persona_id: String(data.personaId || ''),
        mode: String(data.mode || 'hybrid'),
        user_prompt: String(data.userPrompt || '').slice(0, 1000),
        agent_prompt: String(data.agentPrompt || '').slice(0, 2000),
        status: String(data.status || 'completed').slice(0, 40),
        cwd: String(data.cwd || '').slice(0, 420),
        output: String(data.output || '').slice(0, 8000),
        error: String(data.error || '').slice(0, 1000),
        steps: Array.isArray(data.steps) ? data.steps.slice(0, 16) : [],
      }),
    });
  });

  ipcMain.handle('chat:polish-agent-prompt', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '未受信任的页面请求。' };
    const data = payload && typeof payload === 'object' ? payload : {};
    return deps.requestApi('/app/api/chat/polish-agent-prompt', {
      method: 'POST',
      timeoutMs: 45000,
      body: JSON.stringify({
        persona_id: String(data.personaId || ''),
        draft: String(data.draft || '').slice(0, 3000),
        target_label: String(data.targetLabel || '').slice(0, 120),
        cwd: String(data.cwd || '').slice(0, 420),
        attachments: Array.isArray(data.attachments)
          ? data.attachments.slice(0, 8).map((item) => ({
            name: String(item?.name || '').slice(0, 120),
            local_path: String(item?.localPath || item?.local_path || '').slice(0, 300),
          }))
          : [],
      }),
    });
  });

  ipcMain.handle('chat:log-agent-dispatch', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '未受信任的页面请求。' };
    const data = payload && typeof payload === 'object' ? payload : {};
    return deps.requestApi('/app/api/chat/log-agent-dispatch', {
      method: 'POST',
      timeoutMs: 10000,
      body: JSON.stringify({
        persona_id: String(data.personaId || ''),
        text: String(data.text || '').slice(0, 4000),
      }),
    });
  });

  ipcMain.handle('surf:feed', async (event, params) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const q = params && typeof params === 'object' ? params : {};
    const id = String(q.personaId || currentPersonaId || '');
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    const qs = new URLSearchParams({
      persona_id: id,
      day: String(q.day || 'all').slice(0, 16),
      topic: String(q.topic || '').slice(0, 24),
      source: String(q.source || '').slice(0, 32),
      query: String(q.query || '').slice(0, 64),
    });
    try {
      return await deps.requestApi(`/app/api/surf/feed?${qs.toString()}`, { timeoutMs: 8000 });
    } catch {
      return { ok: false, error: '读取冲浪播报失败。' };
    }
  });

  ipcMain.handle('surf:refresh', async (event, personaId) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const id = String(personaId || currentPersonaId || '');
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    try {
      return await deps.requestApi('/app/api/surf/refresh', {
        method: 'POST',
        timeoutMs: 35000,
        body: JSON.stringify({ persona_id: id }),
      });
    } catch {
      return { ok: false, error: '刷新热点失败，请稍后再试。' };
    }
  });

  ipcMain.handle('surf:item', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const itemId = String(body.itemId || body.id || '').trim();
    if (!itemId) return { ok: false, error: '缺少条目 id。' };
    const id = String(body.personaId || currentPersonaId || '');
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    const qs = new URLSearchParams({
      id: itemId,
      persona_id: id,
      fetch_detail: body.fetchDetail ? '1' : '0',
    });
    try {
      return await deps.requestApi(`/app/api/surf/item?${qs.toString()}`, { timeoutMs: 20000 });
    } catch {
      return { ok: false, error: '加载热点详情失败。' };
    }
  });

  ipcMain.handle('surf:comment', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const itemId = String(body.itemId || body.id || '').trim();
    if (!itemId) return { ok: false, error: '缺少条目 id。' };
    const id = String(body.personaId || currentPersonaId || '');
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    try {
      return await deps.requestApi('/app/api/surf/comment', {
        method: 'POST',
        timeoutMs: 30000,
        body: JSON.stringify({ item_id: itemId, persona_id: id, force: Boolean(body.force) }),
      });
    } catch {
      return { ok: false, error: '生成点评失败。' };
    }
  });

  ipcMain.handle('surf:summarize', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const itemId = String(body.itemId || body.id || '').trim();
    if (!itemId) return { ok: false, error: '缺少条目 id。' };
    const id = String(body.personaId || currentPersonaId || '');
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    try {
      return await deps.requestApi('/app/api/surf/summarize', {
        method: 'POST',
        timeoutMs: 35000,
        body: JSON.stringify({ item_id: itemId, persona_id: id, force: Boolean(body.force) }),
      });
    } catch {
      return { ok: false, error: '生成要点总结失败。' };
    }
  });

  ipcMain.handle('surf:reply', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const itemId = String(body.itemId || body.id || '').trim();
    if (!itemId) return { ok: false, error: '缺少条目 id。' };
    const id = String(body.personaId || currentPersonaId || '');
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    try {
      return await deps.requestApi('/app/api/surf/reply', {
        method: 'POST',
        timeoutMs: 30000,
        body: JSON.stringify({ item_id: itemId, persona_id: id, text: String(body.text || '').slice(0, 240) }),
      });
    } catch {
      return { ok: false, error: '评论区回复失败。' };
    }
  });

  ipcMain.handle('surf:settings', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const safe = { persona_id: String(body.personaId || currentPersonaId || '') };
    if (Array.isArray(body.topics)) safe.topics = body.topics.slice(0, 20).map(String);
    if (Array.isArray(body.sources)) safe.sources = body.sources.slice(0, 20).map(String);
    if (Array.isArray(body.custom_keywords)) safe.custom_keywords = body.custom_keywords.slice(0, 24).map(String);
    if (typeof body.custom_keywords === 'string') safe.custom_keywords = body.custom_keywords.slice(0, 400);
    if (Array.isArray(body.custom_feeds)) safe.custom_feeds = body.custom_feeds.slice(0, 12);
    if (typeof body.use_memory_interests === 'boolean') safe.use_memory_interests = body.use_memory_interests;
    if (typeof body.auto_surf_enabled === 'boolean') safe.auto_surf_enabled = body.auto_surf_enabled;
    if (body.auto_surf_interval_min != null) safe.auto_surf_interval_min = Number(body.auto_surf_interval_min);
    if (typeof body.auto_proactive_share === 'boolean') safe.auto_proactive_share = body.auto_proactive_share;
    if (typeof body.quiet_hours === 'string') safe.quiet_hours = body.quiet_hours.slice(0, 20);
    if (body.max_daily_proactive != null) safe.max_daily_proactive = Number(body.max_daily_proactive);
    try {
      return await deps.requestApi('/app/api/surf/settings', {
        method: 'POST',
        timeoutMs: 10000,
        body: JSON.stringify(safe),
      });
    } catch {
      return { ok: false, error: '保存冲浪偏好设置失败。' };
    }
  });

  ipcMain.handle('surf:tick', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '');
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    try {
      const res = await deps.requestApi('/app/api/surf/tick', {
        method: 'POST',
        timeoutMs: 35000,
        body: JSON.stringify({ persona_id: id, force: Boolean(body.force) }),
      });
      if (res?.ok && res.action === 'shared' && res.text) {
        const msgPayload = {
          thoughtId: String(res.item?.id || ''),
          messageId: String(res.message_id || ''),
          createdAt: Number(res.created_at || Date.now() / 1000),
          text: String(res.text || ''),
          emotion: String(res.emotion || 'neutral'),
          trigger: 'surf_share',
          personaId: id,
          surfCard: res.surf_card || null,
        };
        deliverProactiveMessage(msgPayload, { allowNotify: !body.force });
        if (deps.petWindow && !deps.petWindow.isDestroyed() && deps.petWindow.isVisible?.()) {
          deps.petWindow.webContents.send('pet:proactive-bubble', msgPayload);
        }
      }
      return res;
    } catch {
      return { ok: false, error: '冲浪逛一圈失败。' };
    }
  });

  ipcMain.handle('life-world:state', async (event, personaId) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const id = String(personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    try {
      return await deps.requestApi(`/app/api/life-world/state?persona_id=${encodeURIComponent(id)}`, { timeoutMs: 8000 });
    } catch {
      return { ok: false, error: '读取生态瓶状态失败。' };
    }
  });

  ipcMain.handle('life-world:world-brain-toggle', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    try {
      return await deps.requestApi('/app/api/life-world/world-brain', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify({ persona_id: id, enabled: Boolean(body.enabled) }),
      });
    } catch {
      return { ok: false, error: '保存世界实况入脑开关失败。' };
    }
  });

  ipcMain.handle('life-world:tick', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    try {
      return await deps.requestApi('/app/api/life-world/tick', {
        method: 'POST',
        timeoutMs: 20000,
        body: JSON.stringify({ persona_id: id, force: Boolean(body.force) }),
      });
    } catch {
      return { ok: false, error: '推进生活心跳失败。' };
    }
  });

  ipcMain.handle('life-world:action', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    const objectId = String(body.objectId || body.object_id || '').trim().slice(0, 64);
    const actionId = String(body.actionId || body.action_id || '').trim().slice(0, 64);
    const performedBy = body.performedBy === 'player' || body.performed_by === 'player' ? 'player' : 'companion';
    if (!objectId || !actionId) return { ok: false, error: '缺少交互物件或动作。' };
    try {
      return await deps.requestApi('/app/api/life-world/action', {
        method: 'POST',
        timeoutMs: 20000,
        body: JSON.stringify({
          persona_id: id,
          object_id: objectId,
          action_id: actionId,
          performed_by: performedBy,
        }),
      });
    } catch {
      return { ok: false, error: '执行生态瓶交互失败。' };
    }
  });

  ipcMain.handle('life-world:unsubscribe', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    stopLifeWorldStream();
    return { ok: true };
  });

  ipcMain.handle('life-world:subscribe', async (event, personaId) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const id = String(personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    stopLifeWorldStream();
    if (!deps.BASE_URL || !deps.appToken || !deps.backendReady || typeof fetch !== 'function') {
      return { ok: false, streaming: false };
    }
    const ctrl = new AbortController();
    lifeWorldAbort = ctrl;
    const sender = event.sender;
    const emitState = (st) => {
      if (ctrl.signal.aborted || !sender || sender.isDestroyed?.()) return;
      sender.send('life-world:state-update', st);
    };

    void (async () => {
      try {
        const res = await fetch(`${deps.BASE_URL}/app/api/life-world/stream?persona_id=${encodeURIComponent(id)}`, {
          method: 'GET',
          headers: {
            authorization: `Bearer ${deps.appToken}`,
            accept: 'text/event-stream',
          },
          signal: ctrl.signal,
        });
        const ctype = String(res.headers.get('content-type') || '').toLowerCase();
        if (!res.ok || !ctype.includes('text/event-stream') || !res.body) return;
        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        const handleFrame = (rawFrame) => {
          let evt = 'message';
          const lines = [];
          for (const ln of rawFrame.split(/\r?\n/)) {
            if (ln.startsWith('event:')) evt = ln.slice(6).trim();
            else if (ln.startsWith('data:')) lines.push(ln.slice(5).trim());
          }
          if (!lines.length || evt !== 'state') return;
          try {
            const parsed = JSON.parse(lines.join('\n'));
            if (parsed && typeof parsed === 'object') emitState(parsed);
          } catch { /* ignore malformed frame */ }
        };
        while (!ctrl.signal.aborted && sender && !sender.isDestroyed?.()) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() || '';
          for (const frame of frames) {
            if (frame.trim()) handleFrame(frame);
          }
        }
        if (buffer.trim()) handleFrame(buffer);
      } catch { /* aborted or stream closed */ }
    })();
    return { ok: true, streaming: true };
  });

  const ensureTownThemesDir = () => {
    const baseDir = deps.appDataDir || process.cwd();
    const themesDir = deps.path.join(baseDir, 'town_themes');
    deps.fs.mkdirSync(themesDir, { recursive: true });
    const readmePath = deps.path.join(themesDir, 'README.txt');
    if (!deps.fs.existsSync(readmePath)) {
      const readmeText = [
        '【鲸鱼娘像素小镇 · 外置主题包放入指南】',
        '',
        '你可以将自己喜欢或购买的 LimeZu (Modern Interiors / Modern Exteriors / Serene Village)',
        '或 Sprout Lands 拼接导出的像素地图放入此目录下的子文件夹，例如：',
        '  town_themes/my_limezu_town/',
        '    ├── home_bg.png   (建议 480x288 或 16:9 比例，室内小屋背景)',
        '    ├── town_bg.png   (建议 480x288 或 16:9 比例，室外街角小镇背景)',
        '    └── theme.json    (可选，示例：{"name": "我的 LimeZu 咖啡街", "tint": "warm"})',
        '',
        '提示：在“街角小镇”画布右上角点击「画风主题」->「刷新主题」即可切换！',
      ].join('\n');
      try {
        deps.fs.writeFileSync(readmePath, readmeText, 'utf8');
      } catch { /* non-fatal */ }
    }
    return themesDir;
  };

  ipcMain.handle('life-world:objects', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    try {
      return await deps.requestApi('/app/api/life-world/objects', { timeoutMs: 8000 });
    } catch {
      return { ok: false, error: '读取小镇物件列表失败。' };
    }
  });

  ipcMain.handle('life-world:plugins-reload', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    try {
      return await deps.requestApi('/app/api/life-world/plugins/reload', { method: 'POST', timeoutMs: 10000, body: '{}' });
    } catch {
      return { ok: false, error: '重新加载 Mod 物件失败。' };
    }
  });

  ipcMain.handle('life-world:shelf-add', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    const title = String(body.title || '').trim().slice(0, 60);
    if (!title) return { ok: false, error: '请输入小物名称。' };
    const note = String(body.note || '').trim().slice(0, 200);
    const icon = String(body.icon || '').trim().slice(0, 32);
    try {
      return await deps.requestApi('/app/api/life-world/shelf/add', {
        method: 'POST',
        timeoutMs: 10000,
        body: JSON.stringify({
          persona_id: id,
          title,
          note,
          tags: icon ? [icon] : [],
          source: 'manual',
        }),
      });
    } catch {
      return { ok: false, error: '放到置物架失败。' };
    }
  });

  ipcMain.handle('life-world:themes', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const themes = [
      {
        id: 'limezu_cozy',
        name: '暖木现代风（内置 LimeZu 风格）',
        builtin: true,
        hasHomeBg: true,
        hasTownBg: true,
      },
    ];
    try {
      const themesDir = ensureTownThemesDir();
      const entries = deps.fs.readdirSync(themesDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || !/^[a-zA-Z0-9_-]{1,48}$/.test(entry.name)) continue;
        const folder = deps.path.join(themesDir, entry.name);
        const hasHomeBg = deps.fs.existsSync(deps.path.join(folder, 'home_bg.png'));
        const hasTownBg = deps.fs.existsSync(deps.path.join(folder, 'town_bg.png'));
        if (!hasHomeBg && !hasTownBg) continue;
        let displayName = entry.name;
        const metaPath = deps.path.join(folder, 'theme.json');
        if (deps.fs.existsSync(metaPath)) {
          try {
            const stat = deps.fs.statSync(metaPath);
            if (stat.size <= 128 * 1024) {
              const meta = JSON.parse(deps.fs.readFileSync(metaPath, 'utf8'));
              if (meta?.name) displayName = String(meta.name).trim().slice(0, 48) || displayName;
            }
          } catch { /* ignore invalid theme.json */ }
        }
        themes.push({
          id: entry.name,
          name: displayName,
          builtin: false,
          hasHomeBg,
          hasTownBg,
        });
      }
      return { ok: true, dir: themesDir, themes };
    } catch {
      return { ok: true, dir: '', themes };
    }
  });

  ipcMain.handle('life-world:theme-asset', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const themeId = String(body.themeId || '').trim();
    const fileName = String(body.fileName || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,48}$/.test(themeId)) return { ok: false, error: '主题标识无效。' };
    if (!['home_bg.png', 'town_bg.png', 'theme.json'].includes(fileName)) {
      return { ok: false, error: '不允许读取该文件。' };
    }
    try {
      const themesDir = ensureTownThemesDir();
      const rootResolved = deps.path.resolve(themesDir);
      const fullPath = deps.path.resolve(themesDir, themeId, fileName);
      if (!fullPath.startsWith(rootResolved + deps.path.sep)) {
        return { ok: false, error: '主题路径越界。' };
      }
      if (!deps.fs.existsSync(fullPath)) return { ok: false, error: '主题资源不存在。' };
      const stat = deps.fs.statSync(fullPath);
      if (fileName === 'theme.json') {
        if (stat.size > 128 * 1024) return { ok: false, error: 'theme.json 过大。' };
        const config = JSON.parse(deps.fs.readFileSync(fullPath, 'utf8'));
        return { ok: true, config };
      }
      if (stat.size > 6 * 1024 * 1024) return { ok: false, error: '背景图超过 6MB 上限。' };
      const b64 = deps.fs.readFileSync(fullPath).toString('base64');
      return { ok: true, dataUrl: `data:image/png;base64,${b64}` };
    } catch {
      return { ok: false, error: '读取主题素材失败。' };
    }
  });

  ipcMain.handle('life-world:open-themes-dir', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    try {
      const themesDir = ensureTownThemesDir();
      const openErr = await electronShell?.openPath?.(themesDir);
      if (openErr) return { ok: false, error: openErr };
      return { ok: true, dir: themesDir };
    } catch {
      return { ok: false, error: '打开主题目录失败。' };
    }
  });

  ipcMain.handle('life-world:shop', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    try {
      return await deps.requestApi('/app/api/life-world/shop', { timeoutMs: 8000 });
    } catch {
      return { ok: false, error: '读取杂货铺商品失败。' };
    }
  });

  ipcMain.handle('life-world:shop-buy', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    const itemId = String(body.itemId || body.item_id || '').trim().slice(0, 48);
    if (!itemId) return { ok: false, error: '缺少商品标识。' };
    try {
      return await deps.requestApi('/app/api/life-world/shop/buy', {
        method: 'POST',
        timeoutMs: 10000,
        body: JSON.stringify({
          persona_id: id,
          item_id: itemId,
          custom_title: String(body.customTitle || '').trim().slice(0, 40),
        }),
      });
    } catch {
      return { ok: false, error: '购买商品失败。' };
    }
  });

  ipcMain.handle('life-world:shop-gift', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    const invId = String(body.invId || body.inv_id || '').trim().slice(0, 64);
    if (!invId) return { ok: false, error: '缺少背包物品标识。' };
    try {
      return await deps.requestApi('/app/api/life-world/shop/gift', {
        method: 'POST',
        timeoutMs: 10000,
        body: JSON.stringify({
          persona_id: id,
          inv_id: invId,
          note: String(body.note || '').trim().slice(0, 140),
        }),
      });
    } catch {
      return { ok: false, error: '送出礼物失败。' };
    }
  });

  ipcMain.handle('life-world:plugins-create', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const outPayload = { spec: body.spec || body };
    const spriteUrl = String(body.spriteDataUrl || body.sprite_data_url || '').trim();
    if (spriteUrl) outPayload.sprite_data_url = spriteUrl;
    try {
      return await deps.requestApi('/app/api/life-world/plugins/create', {
        method: 'POST',
        timeoutMs: 10000,
        body: JSON.stringify(outPayload),
      });
    } catch {
      return { ok: false, error: '创建 Mod 失败。' };
    }
  });

  ipcMain.handle('life-world:plugins-preview', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    try {
      return await deps.requestApi('/app/api/life-world/plugins/preview', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify({
          spec: body.spec || body,
          persona_id: String(body.personaId || body.persona_id || '').trim(),
        }),
      });
    } catch {
      return { ok: false, error: '试跑 Mod 预览失败。' };
    }
  });

  ipcMain.handle('life-world:plugins-templates', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    try {
      return await deps.requestApi('/app/api/life-world/plugins/templates', { timeoutMs: 8000 });
    } catch {
      return { ok: false, error: '读取官方示例模板失败。' };
    }
  });

  ipcMain.handle('life-world:plugins-install-template', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : { templateId: payload };
    const tplId = String(body.templateId || body.template_id || '').trim();
    if (!/^[a-z0-9_]{2,48}$/.test(tplId)) return { ok: false, error: '模板标识无效。' };
    try {
      return await deps.requestApi('/app/api/life-world/plugins/install-template', {
        method: 'POST',
        timeoutMs: 10000,
        body: JSON.stringify({ template_id: tplId }),
      });
    } catch {
      return { ok: false, error: '安装官方示例玩法失败。' };
    }
  });

  ipcMain.handle('life-world:plugins-toggle', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const modId = String(body.modId || body.mod_id || '').trim();
    if (!/^[a-z0-9_]{2,48}$/.test(modId)) return { ok: false, error: 'Mod ID 无效。' };
    try {
      return await deps.requestApi('/app/api/life-world/plugins/toggle', {
        method: 'POST',
        timeoutMs: 10000,
        body: JSON.stringify({ mod_id: modId, enabled: Boolean(body.enabled) }),
      });
    } catch {
      return { ok: false, error: '切换 Mod 启用状态失败。' };
    }
  });

  ipcMain.handle('life-world:plugins-delete', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : { modId: payload };
    const modId = String(body.modId || body.mod_id || '').trim();
    if (!/^[a-z0-9_]{2,48}$/.test(modId)) return { ok: false, error: 'Mod ID 无效。' };
    try {
      return await deps.requestApi('/app/api/life-world/plugins/delete', {
        method: 'POST',
        timeoutMs: 10000,
        body: JSON.stringify({ mod_id: modId, persona_id: String(body.personaId || '').trim() }),
      });
    } catch {
      return { ok: false, error: '卸载 Mod 失败。' };
    }
  });

  ipcMain.handle('life-world:neighbors', async (event, personaId) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const pid = String(personaId || '').trim();
    try {
      return await deps.requestApi(`/app/api/life-world/neighbors?persona_id=${encodeURIComponent(pid)}`, { timeoutMs: 8000 });
    } catch {
      return { ok: false, error: '读取小镇住民档案失败。' };
    }
  });

  ipcMain.handle('life-world:neighbor-save', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const nid = String(body.neighborId || body.neighbor_id || '').trim().toLowerCase();
    if (!/^[a-z0-9_]{2,24}$/.test(nid)) return { ok: false, error: '住民标识无效。' };
    try {
      return await deps.requestApi('/app/api/life-world/neighbors/persona', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify({ neighbor_id: nid, custom_note: String(body.customNote || body.custom_note || '').slice(0, 240) }),
      });
    } catch {
      return { ok: false, error: '保存住民补充设定失败。' };
    }
  });

  ipcMain.handle('life-world:neighbor-interact', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    const nid = String(body.neighborId || body.neighbor_id || '').trim().toLowerCase();
    if (!['claude', 'qwen', 'grok'].includes(nid)) return { ok: false, error: '住民标识无效。' };
    const kind = String(body.kind || 'signature').trim().toLowerCase();
    if (!['signature', 'gift', 'chat'].includes(kind)) return { ok: false, error: '互动类型无效。' };
    const rawHistory = Array.isArray(body.history) ? body.history.slice(-6) : [];
    const safeHistory = rawHistory
      .filter((item) => item && typeof item === 'object' && ['user', 'assistant'].includes(String(item.role || '').trim().toLowerCase()))
      .map((item) => ({
        role: String(item.role).trim().toLowerCase(),
        content: String(item.content || item.text || '').trim().slice(0, 140),
      }))
      .filter((item) => item.content);
    try {
      return await deps.requestApi('/app/api/life-world/neighbor-interact', {
        method: 'POST',
        timeoutMs: 28000,
        body: JSON.stringify({
          persona_id: id,
          neighbor_id: nid,
          kind,
          action_id: String(body.actionId || body.action_id || '').trim().slice(0, 32),
          text: String(body.text || '').trim().slice(0, 120),
          inv_id: String(body.invId || body.inv_id || '').trim().slice(0, 64),
          location: String(body.location || '').trim().slice(0, 48),
          history: safeHistory,
        }),
      });
    } catch {
      return { ok: false, error: '和邻里互动失败，请稍后重试。' };
    }
  });

  ipcMain.handle('life-world:neighbor-memory-delete', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    const nid = String(body.neighborId || body.neighbor_id || '').trim().toLowerCase();
    if (!['claude', 'qwen', 'grok'].includes(nid)) return { ok: false, error: '住民标识无效。' };
    const memoryId = String(body.memoryId || body.memory_id || '').trim().slice(0, 64);
    const text = String(body.text || '').trim().slice(0, 140);
    if (!memoryId && !text) return { ok: false, error: '缺少要删除的回忆标识。' };
    try {
      return await deps.requestApi('/app/api/life-world/neighbor-memory/delete', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify({
          persona_id: id,
          neighbor_id: nid,
          memory_id: memoryId,
          text,
        }),
      });
    } catch {
      return { ok: false, error: '删除邻里回忆失败。' };
    }
  });

  const mediaControl = require('./media-control');

  ipcMain.handle('media:status', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    return mediaControl.getMediaStatus();
  });

  ipcMain.handle('media:control', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : { action: payload };
    const action = String(body.action || 'toggle').trim().toLowerCase();
    if (!mediaControl.VALID_ACTIONS.has(action)) return { ok: false, error: '不支持的音频控制指令。' };
    return mediaControl.sendMediaCommand(action);
  });

  ipcMain.handle('life-world:vinyl-catalog', async (event, personaId) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const id = String(personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    try {
      return await deps.requestApi(`/app/api/life-world/vinyl/catalog?persona_id=${encodeURIComponent(id)}`, { timeoutMs: 8000 });
    } catch {
      return { ok: false, error: '读取黑胶唱片架失败。' };
    }
  });

  ipcMain.handle('life-world:vinyl-buy', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    const vinylId = String(body.vinylId || body.vinyl_id || '').trim().slice(0, 48);
    if (!/^[a-z0-9_]{3,48}$/.test(vinylId)) return { ok: false, error: '黑胶唱片标识无效。' };
    try {
      return await deps.requestApi('/app/api/life-world/vinyl/buy', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify({ persona_id: id, vinyl_id: vinylId }),
      });
    } catch {
      return { ok: false, error: '购买黑胶唱片失败。' };
    }
  });

  ipcMain.handle('life-world:vinyl-recommend', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    try {
      return await deps.requestApi('/app/api/life-world/vinyl/recommend', {
        method: 'POST',
        timeoutMs: 24000,
        body: JSON.stringify({ persona_id: id, mood: String(body.mood || '').trim().slice(0, 60) }),
      });
    } catch {
      return { ok: false, error: '让 Grok 推歌失败，请稍后重试。' };
    }
  });

  ipcMain.handle('life-world:vinyl-jam', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    const inst = String(body.instrument || 'guitar').trim().toLowerCase();
    if (!['guitar', 'drums', 'synth', 'mic'].includes(inst)) return { ok: false, error: '乐器标识无效。' };
    try {
      return await deps.requestApi('/app/api/life-world/vinyl/jam', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify({ persona_id: id, instrument: inst }),
      });
    } catch {
      return { ok: false, error: '舞台乐器互动失败。' };
    }
  });

  ipcMain.handle('life-world:mcp-status', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    try {
      return await deps.requestApi('/app/api/life-world/mcp', { timeoutMs: 8000 });
    } catch {
      return { ok: false, error: '读取地标数据源状态失败。' };
    }
  });

  ipcMain.handle('life-world:mcp-binding-save', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const bid = String(body.buildingId || body.building_id || '').trim();
    if (!/^[a-z0-9_]+:[a-z0-9_]+$/.test(bid)) return { ok: false, error: '地标建筑标识无效。' };
    try {
      return await deps.requestApi('/app/api/life-world/mcp/binding', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify({
          building_id: bid,
          mode: String(body.mode || 'builtin').trim(),
          enabled: body.enabled !== false,
          rss_url: String(body.rssUrl ?? body.rss_url ?? '').trim(),
          mcp_server_id: String(body.mcpServerId ?? body.mcp_server_id ?? '').trim(),
          mcp_tool: String(body.mcpTool ?? body.mcp_tool ?? '').trim(),
          cache_ttl_min: Number(body.cacheTtlMin ?? body.cache_ttl_min ?? 15),
        }),
      });
    } catch {
      return { ok: false, error: '保存地标数据源绑定失败。' };
    }
  });

  ipcMain.handle('life-world:mcp-binding-test', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : { buildingId: payload };
    const bid = String(body.buildingId || body.building_id || '').trim();
    if (!/^[a-z0-9_]+:[a-z0-9_]+$/.test(bid)) return { ok: false, error: '地标建筑标识无效。' };
    try {
      return await deps.requestApi('/app/api/life-world/mcp/test', {
        method: 'POST',
        timeoutMs: 12000,
        body: JSON.stringify({ building_id: bid, force_refresh: body.forceRefresh !== false }),
      });
    } catch {
      return { ok: false, error: '同步测试地标数据源失败。' };
    }
  });

  const townSkins = require('./town-skins').createTownSkinsStore(deps.appDataDir || process.cwd());

  ipcMain.handle('life-world:skins-list', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    try {
      return townSkins.listSkins();
    } catch {
      return { ok: false, error: '读取自定义皮肤失败。' };
    }
  });

  ipcMain.handle('life-world:skins-save', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    try {
      return townSkins.saveSkin(payload && typeof payload === 'object' ? payload : {});
    } catch {
      return { ok: false, error: '保存自定义皮肤失败。' };
    }
  });

  ipcMain.handle('life-world:skins-remove', async (event, slotKey) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    try {
      return townSkins.removeSkin(typeof slotKey === 'object' ? slotKey?.slotKey : slotKey);
    } catch {
      return { ok: false, error: '还原默认贴图失败。' };
    }
  });

  ipcMain.handle('life-world:skins-open-dir', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    try {
      const dir = townSkins.ensureDir();
      const openErr = await electronShell?.openPath?.(dir);
      if (openErr) return { ok: false, error: openErr };
      return { ok: true, dir };
    } catch {
      return { ok: false, error: '打开皮肤目录失败。' };
    }
  });

  ipcMain.handle('life-world:open-plugins-dir', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    try {
      const baseDir = deps.appDataDir || process.cwd();
      const pluginsDir = deps.path.join(baseDir, 'life_plugins');
      deps.fs.mkdirSync(pluginsDir, { recursive: true });
      const openErr = await electronShell?.openPath?.(pluginsDir);
      if (openErr) return { ok: false, error: openErr };
      return { ok: true, dir: pluginsDir };
    } catch {
      return { ok: false, error: '打开 Mod 目录失败。' };
    }
  });

  ipcMain.handle('life-world:weather-location', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    try {
      return await deps.requestApi('/app/api/life-world/weather/location', { timeoutMs: 8000 });
    } catch {
      return { ok: false, error: '读取天气城市配置失败。' };
    }
  });

  ipcMain.handle('life-world:weather-set-location', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    try {
      return await deps.requestApi('/app/api/life-world/weather/location', {
        method: 'POST',
        timeoutMs: 12000,
        body: JSON.stringify({
          persona_id: id,
          mode: body.mode === 'auto' ? 'auto' : 'manual',
          city: String(body.city || '').trim().slice(0, 48),
          admin: String(body.admin || '').trim().slice(0, 48),
          country: String(body.country || '').trim().slice(0, 48),
          lat: Number(body.lat),
          lon: Number(body.lon),
          timezone: String(body.timezone || 'Asia/Shanghai').trim().slice(0, 64),
          refresh: body.refresh !== false,
        }),
      });
    } catch {
      return { ok: false, error: '保存城市并刷新天气失败。' };
    }
  });

  ipcMain.handle('life-world:weather-search', async (event, query) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const q = String(query || '').trim().slice(0, 64);
    try {
      return await deps.requestApi(`/app/api/life-world/weather/search?q=${encodeURIComponent(q)}`, { timeoutMs: 8000 });
    } catch {
      return { ok: false, error: '搜索城市失败。' };
    }
  });

  ipcMain.handle('life-world:weather-autodetect', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const sysTz = String(body.systemTz || '').trim().slice(0, 64);
    try {
      return await deps.requestApi('/app/api/life-world/weather/autodetect', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify({ system_tz: sysTz }),
      });
    } catch {
      return { ok: false, error: '自动探测城市失败。' };
    }
  });

  ipcMain.handle('life-world:desk-prop-consume', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    const propId = String(body.propId || '').trim().slice(0, 48);
    if (!propId) return { ok: false, error: '缺少饮品标识。' };
    try {
      return await deps.requestApi('/app/api/life-world/desk-prop/consume', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify({ persona_id: id, prop_id: propId }),
      });
    } catch {
      return { ok: false, error: '享用饮品失败。' };
    }
  });

  ipcMain.handle('life-world:focus-start', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    const title = String(body.title || '专注时光').trim().slice(0, 48);
    const durationMin = Math.max(1, Math.min(180, Math.round(Number(body.durationMin) || 25)));
    try {
      return await deps.requestApi('/app/api/life-world/focus/start', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify({ persona_id: id, title, duration_min: durationMin }),
      });
    } catch {
      return { ok: false, error: '开启专注花房失败。' };
    }
  });

  ipcMain.handle('life-world:focus-complete', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    try {
      return await deps.requestApi('/app/api/life-world/focus/complete', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify({ persona_id: id }),
      });
    } catch {
      return { ok: false, error: '完成专注花房失败。' };
    }
  });

  ipcMain.handle('life-world:focus-cancel', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    try {
      return await deps.requestApi('/app/api/life-world/focus/cancel', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify({ persona_id: id }),
      });
    } catch {
      return { ok: false, error: '取消专注花房失败。' };
    }
  });

  ipcMain.handle('life-world:bottles-throw', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    const text = String(body.text || '').trim().slice(0, 200);
    if (!text) return { ok: false, error: '请先写一句想投海的话。' };
    const delayHours = Math.max(0, Math.min(168, Number(body.delayHours) || 0));
    try {
      return await deps.requestApi('/app/api/life-world/bottles/throw', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify({ persona_id: id, text, delay_hours: delayHours }),
      });
    } catch {
      return { ok: false, error: '投出漂流瓶失败。' };
    }
  });

  ipcMain.handle('life-world:bottles-pick', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    try {
      return await deps.requestApi('/app/api/life-world/bottles/pick', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify({ persona_id: id }),
      });
    } catch {
      return { ok: false, error: '捡起漂流瓶失败。' };
    }
  });

  ipcMain.handle('life-world:polaroids-save', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    const dataUrl = String(body.dataUrl || '').trim();
    if (!dataUrl.startsWith('data:image/png;base64,') || dataUrl.length > 3 * 1024 * 1024) {
      return { ok: false, error: '拍立得照片数据无效。' };
    }
    try {
      return await deps.requestApi('/app/api/life-world/polaroids/save', {
        method: 'POST',
        timeoutMs: 12000,
        body: JSON.stringify({
          persona_id: id,
          data_url: dataUrl,
          caption: String(body.caption || '').trim().slice(0, 64),
          scene: ['home', 'town', 'sandbox', 'west_peninsula'].includes(body.scene) ? body.scene : 'home',
          location: String(body.location || '').trim().slice(0, 48),
        }),
      });
    } catch {
      return { ok: false, error: '保存像素拍立得失败。' };
    }
  });

  ipcMain.handle('life-world:polaroids-get', async (event, photoId) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const pid = String(photoId || '').trim();
    if (!/^pol_[a-zA-Z0-9_]{4,40}$/.test(pid)) return { ok: false, error: '照片标识无效。' };
    try {
      return await deps.requestApi(`/app/api/life-world/polaroids/${encodeURIComponent(pid)}`, { timeoutMs: 8000 });
    } catch {
      return { ok: false, error: '读取像素拍立得失败。' };
    }
  });

  ipcMain.handle('life-world:open-polaroids-dir', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    try {
      const baseDir = deps.appDataDir || process.cwd();
      const polDir = deps.path.join(baseDir, 'life_polaroids');
      deps.fs.mkdirSync(polDir, { recursive: true });
      const openErr = await electronShell?.openPath?.(polDir);
      if (openErr) return { ok: false, error: openErr };
      return { ok: true, dir: polDir };
    } catch {
      return { ok: false, error: '打开拍立得目录失败。' };
    }
  });

  ipcMain.handle('life-world:invite', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    const scene = ['home', 'town', 'sandbox', 'west_peninsula', 'teashop', 'library'].includes(body.scene) ? body.scene : 'town';
    const location = String(body.location || 'town:cafe').trim().slice(0, 48);
    const label = String(body.label || '').trim().slice(0, 24);
    try {
      return await deps.requestApi('/app/api/life-world/invite', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify({ persona_id: id, scene, location, label }),
      });
    } catch {
      return { ok: false, error: '邀请 TA 同行失败。' };
    }
  });

  ipcMain.handle('life-world:sandbox-op', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    const op = String(body.op || '').trim().slice(0, 32);
    if (!op) return { ok: false, error: '缺少沙盒建造指令。' };
    const opPayload = body.payload && typeof body.payload === 'object' ? body.payload : {};
    try {
      return await deps.requestApi('/app/api/life-world/sandbox/op', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify({ persona_id: id, op, payload: opPayload }),
      });
    } catch {
      return { ok: false, error: '山谷沙盒建造操作失败。' };
    }
  });

  ipcMain.handle('life-world:theater-trigger', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    const triggerKind = ['auto', 'surf', 'weather', 'sandbox', 'drink', 'banter'].includes(body.triggerKind)
      ? body.triggerKind
      : 'auto';
    const location = String(body.location || '').trim().slice(0, 48);
    const participants = Array.isArray(body.participants)
      ? body.participants.map((x) => String(x || '').trim()).filter((x) => ['deepseek', 'claude', 'qwen', 'grok'].includes(x)).slice(0, 4)
      : undefined;
    const mode = body.mode === 'duo_chat' ? 'duo_chat' : 'standard';
    try {
      return await deps.requestApi('/app/api/life-world/theater/trigger', {
        method: 'POST',
        timeoutMs: 36000,
        body: JSON.stringify({
          persona_id: id,
          trigger_kind: triggerKind,
          location,
          mode,
          ...(participants && participants.length ? { participants } : {}),
          topic_title: String(body.topicTitle || '').trim().slice(0, 72),
          topic_detail: String(body.topicDetail || '').trim().slice(0, 160),
          force: body.force !== false,
        }),
      });
    } catch {
      return { ok: false, error: '发起街角茶话会失败。' };
    }
  });

  ipcMain.handle('life-world:theater-interject-reply', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    const userLine = String(body.userLine || '').trim().slice(0, 100);
    if (!userLine) return { ok: false, error: '先输入一句想插话的话吧~' };
    const playedBeats = Array.isArray(body.playedBeats)
      ? body.playedBeats.slice(0, 6).map((b) => ({
        actor: String(b?.actor || '').trim().slice(0, 24),
        emotion: String(b?.emotion || 'calm').trim().slice(0, 16),
        text: String(b?.text || '').trim().slice(0, 96),
      })).filter((b) => b.text)
      : [];
    const participants = Array.isArray(body.participants)
      ? body.participants.map((x) => String(x || '').trim()).filter((x) => ['deepseek', 'claude', 'qwen', 'grok'].includes(x)).slice(0, 4)
      : undefined;
    try {
      return await deps.requestApi('/app/api/life-world/theater/interject-reply', {
        method: 'POST',
        timeoutMs: 24000,
        body: JSON.stringify({
          persona_id: id,
          scene_id: String(body.sceneId || '').trim().slice(0, 48),
          user_line: userLine,
          played_beats: playedBeats,
          location: String(body.location || '').trim().slice(0, 48),
          ...(participants && participants.length ? { participants } : {}),
        }),
      });
    } catch {
      return { ok: false, error: '茶话会现场接梗失败。' };
    }
  });

  ipcMain.handle('life-world:theater-interject', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    const playedBeats = Array.isArray(body.playedBeats)
      ? body.playedBeats.slice(0, 6).map((b) => ({
        actor: String(b?.actor || '').trim().slice(0, 24),
        emotion: String(b?.emotion || 'calm').trim().slice(0, 16),
        text: String(b?.text || '').trim().slice(0, 96),
      })).filter((b) => b.text)
      : [];
    try {
      return await deps.requestApi('/app/api/life-world/theater/interject', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify({
          persona_id: id,
          scene_id: String(body.sceneId || '').trim().slice(0, 48),
          played_beats: playedBeats,
          note: String(body.note || '').trim().slice(0, 140),
        }),
      });
    } catch {
      return { ok: false, error: '茶话会插话接梗失败。' };
    }
  });

  ipcMain.handle('life-world:theater-dismiss', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    try {
      return await deps.requestApi('/app/api/life-world/theater/dismiss', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify({
          persona_id: id,
          scene_id: String(body.sceneId || '').trim().slice(0, 48),
        }),
      });
    } catch {
      return { ok: false, error: '收起茶话会失败。' };
    }
  });

  ipcMain.handle('life-world:teashop-mix', async (event, payload) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '请求来源无效。' };
    const body = payload && typeof payload === 'object' ? payload : {};
    const id = String(body.personaId || currentPersonaId || '').trim();
    if (id && !/^p_[a-f0-9]{8}$/.test(id)) return { ok: false, error: '人设标识无效。' };
    const baseId = String(body.baseId || 'osmanthus_oolong').trim().slice(0, 32);
    const toppingId = String(body.toppingId || 'boba').trim().slice(0, 32);
    const tasterId = ['deepseek', 'claude', 'qwen', 'grok'].includes(body.tasterId) ? body.tasterId : 'qwen';
    try {
      return await deps.requestApi('/app/api/life-world/teashop/mix', {
        method: 'POST',
        timeoutMs: 8000,
        body: JSON.stringify({
          persona_id: id,
          base_id: baseId,
          topping_id: toppingId,
          taster_id: tasterId,
        }),
      });
    } catch {
      return { ok: false, error: '手摇特调饮品失败。' };
    }
  });
}

module.exports = { registerChatIpc };
