'use strict';
// app:* 通道（15 个）从 main.js 搬出（批次 4 · 步 4 续）。
// 依赖约定与其它 ipc-*.js 一致：模块级状态一律走 deps.X（main.js 用 getter 传，调用时才读）。
// 会被处理器赋值的只有 preferences（保存设置/选 NapCat 目录）、dataMigrationInProgress、
// quitting，这三个另配 setter。
function registerAppIpc(ipcMain, deps) {
  require('./r27-daily-ipc').registerIpc(ipcMain, deps);
  require('./feature-diagnostics').registerIpc(ipcMain, deps);
  const capabilityDeps = Object.create(deps);
  capabilityDeps.r26DshDecision = payload => require('./r26-dsh-session').decision(payload);
  require('./r26-capability-ipc').registerIpc(ipcMain, capabilityDeps);
  const runtimeStatusExport = require('./runtime-status-export');
  runtimeStatusExport.registerIpc(ipcMain, deps);
  require('./app-updater').registerUpdaterIpc(ipcMain, deps);
  ipcMain.handle('app:state', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { backendReady: false, error: '应用状态请求来源无效。' };
    return {
      backendReady: deps.backendReady,
      runtimeStatusExportEnabled: runtimeStatusExport.enabledFor(deps.app, require('../package.json')),
      devProjectReadEnabled: deps.devProjectReadEnabled === true,
      backendPid: deps.backend?.pid || null,
      baseUrl: deps.BASE_URL,
      error: deps.backendReady ? '' : (deps.backendError || '机器人服务尚未就绪。检查 Python 运行环境和应用日志。'),
      dataDir: deps.appDataDir,
      version: deps.app.getVersion(),
      appName: deps.app.getName(),
      // build.productName 取材于 package.json；读不到时给空串，不让状态接口失败。
      productName: (() => {
        try {
          const { build } = require('../package.json');
          return typeof build?.productName === 'string' ? build.productName : '';
        } catch {
          return '';
        }
      })(),
      electron: process.versions.electron,
      packaged: deps.app.isPackaged === true,
      dailyPreview: (deps.app.isPackaged === true && Boolean(require('./daily-release').dailyReleaseState()))
        || (deps.app.isPackaged === false && process.argv.includes('--daily-preview') && process.env.WHALE_DAILY_PREVIEW === '1'),
      signature: deps.appBuildSignature(),
    };
  });
  ipcMain.handle('app:model-status', (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '模型状态请求来源无效。' };
    return deps.requestApi('/app/api/status');
  });
  ipcMain.handle('app:retry', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '重试请求来源无效。' };
    deps.clearBackendRecovery(true);
    const state = await deps.startBackend();
    deps.mainWindow?.webContents.send('app:backend-state', state);
    return state;
  });
  ipcMain.handle('app:restart', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '重启请求来源无效。' };
    deps.computerOwnedDraftHost.invalidate();
    const state = await deps.restartBackend();
    deps.mainWindow?.webContents.send('app:backend-state', state);
    return state;
  });
  ipcMain.handle('app:open-logs', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return '日志目录请求来源无效。';
    return deps.shell.openPath(deps.path.join(deps.appDataDir, 'logs'));
  });
  ipcMain.handle('app:choose-data-dir', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '数据目录请求来源无效。' };
    deps.computerOwnedDraftHost.invalidate();
    if (deps.dataMigrationInProgress) return { ok: false, error: '已有本地数据迁移正在进行，请稍后重试。' };
    deps.dataMigrationInProgress = true;
    try {
      const options = {
        title: '选择新的「栖隅 · Nooki」数据文件夹',
        defaultPath: deps.path.dirname(deps.appDataDir),
        properties: ['openDirectory'],
        buttonLabel: '选择此文件夹',
      };
      const selection = deps.mainWindow && !deps.mainWindow.isDestroyed()
        ? await deps.dialog.showOpenDialog(deps.mainWindow, options)
        : await deps.dialog.showOpenDialog(options);
      if (selection.canceled || !selection.filePaths?.[0]) return { ok: true, canceled: true };
      return await deps.migrateAppDataDirectory(selection.filePaths[0]);
    } catch (error) {
      deps.log('Application data directory migration failed', error.message);
      const detail = String(error?.message || '');
      const userMessage = /[\u3400-\u9fff]/.test(detail)
        ? detail
        : '本地数据目录迁移失败，原数据保持不变。请检查所选文件夹的权限和剩余空间后重试。';
      return { ok: false, error: userMessage };
    } finally {
      deps.dataMigrationInProgress = false;
    }
  });
  ipcMain.handle('app:import-legacy-persona-memory', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '导入请求来源无效。' };
    if (deps.dataMigrationInProgress) return { ok: false, error: '数据目录操作正在进行，请稍后重试。' };
    deps.dataMigrationInProgress = true;
    const names = ['personas.json', 'memory.json'];
    const targetDir = deps.path.join(deps.appDataDir, 'data');
    const copied = [];
    const present = [];
    const staged = [];
    try {
      const selection = await deps.dialog.showOpenDialog(deps.mainWindow, {
        title: '选择旧 QQ 项目的 data 文件夹',
        defaultPath: deps.path.resolve(__dirname, '..', '..', 'qq-deepseek-bot', 'data'),
        properties: ['openDirectory'], buttonLabel: '选择 data 文件夹',
      });
      if (selection.canceled || !selection.filePaths?.[0]) return { ok: true, canceled: true };
      const sourceDir = await deps.fs.promises.realpath(selection.filePaths[0]);
      if (deps.path.resolve(sourceDir).toLowerCase() === deps.path.resolve(targetDir).toLowerCase()) {
        return { ok: false, error: '不能把当前应用数据目录作为旧项目来源。' };
      }
      for (const name of names) {
        const source = deps.path.join(sourceDir, name);
        let stat;
        try { stat = await deps.fs.promises.lstat(source); } catch { continue; }
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 10 * 1024 * 1024) {
          return { ok: false, error: `${name} 不是可导入的普通 JSON 文件。` };
        }
        const value = JSON.parse(await deps.fs.promises.readFile(source, 'utf8'));
        if (!value || typeof value !== 'object' || !Array.isArray(name === 'personas.json' ? value.items : value.facts)) {
          return { ok: false, error: `${name} 的数据结构不符合旧项目格式。` };
        }
        present.push(name);
      }
      if (!present.length) return { ok: false, error: '所选文件夹中没有 personas.json 或 memory.json。' };
      await deps.fs.promises.mkdir(targetDir, { recursive: true });
      const conflicts = [];
      for (const name of present) {
        try { await deps.fs.promises.lstat(deps.path.join(targetDir, name)); conflicts.push(name); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      if (conflicts.length) return { ok: false, error: `当前应用已有 ${conflicts.join('、')}，为保护现有数据，未覆盖。` };
      const answer = await deps.dialog.showMessageBox(deps.mainWindow, {
        type: 'question', buttons: ['取消', '导入副本'], defaultId: 0, cancelId: 0,
        title: '确认导入旧项目数据',
        message: `将 ${present.join('、')} 复制到当前应用`,
        detail: `来源：${sourceDir}\n目标：${targetDir}\n旧项目文件不会被修改；当前已有文件不会被覆盖。`,
      });
      if (answer.response !== 1) return { ok: true, canceled: true };
      for (const name of present) {
        const target = deps.path.join(targetDir, name);
        const stage = deps.path.join(targetDir, `.legacy-import-${deps.crypto.randomUUID()}-${name}`);
        staged.push(stage);
        await deps.fs.promises.copyFile(deps.path.join(sourceDir, name), stage, deps.fs.constants.COPYFILE_EXCL);
        const value = JSON.parse(await deps.fs.promises.readFile(stage, 'utf8'));
        if (!value || typeof value !== 'object' || !Array.isArray(name === 'personas.json' ? value.items : value.facts)) {
          throw new Error('Copied legacy data did not validate');
        }
        await deps.fs.promises.link(stage, target); // same-directory atomic publish; never replace existing data
        copied.push(target);
        await deps.fs.promises.unlink(stage);
      }
      let backendState;
      try {
        backendState = await deps.restartBackend();
        deps.mainWindow?.webContents.send('app:backend-state', backendState);
      } catch (error) {
        deps.log('Legacy data copied, backend restart failed', error.message);
      }
      return { ok: true, imported: present, restarted: Boolean(backendState?.ready) };
    } catch (error) {
      if (copied.length && copied.length < present.length) {
        for (const target of copied) await deps.fs.promises.unlink(target).catch(() => {});
      }
      deps.log('Legacy persona/memory import failed', error.message);
      return { ok: false, error: '导入失败；请检查旧项目文件和目标目录权限。已有数据不会被覆盖。' };
    } finally {
      for (const stage of staged) await deps.fs.promises.unlink(stage).catch(() => {});
      deps.dataMigrationInProgress = false;
    }
  });
  ipcMain.handle('app:preferences', (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '设置请求来源无效。' };
    return deps.getPreferencesPayload();
  });
  ipcMain.handle('app:save-preferences', async (event, value) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: '设置保存请求来源无效。' };
    if (value?.qqChannelEnabled === true && deps.preferences.qqChannelEnabled !== true) {
      const win = deps.mainWindow;
      if (!win || win.isDestroyed()) return { ok:false, error:'请在工作台窗口内启用 QQ。' };
      const approval = await deps.dialog.showMessageBox(win, {type:'warning',title:'启用真实 QQ 通道',message:'启用后将连接真实 QQ，可能向私聊或群聊发送回复。',detail:'本次仅保存启用设置，不代你发送测试消息。请确认当前账号与群聊范围后再开启。',buttons:['取消','确认启用'],defaultId:0,cancelId:0});
      if (approval.response !== 1 || win.isDestroyed() || deps.mainWindow !== win) return {ok:false,cancelled:true,error:'已取消，QQ 设置保持不变。'};
    }
    deps.computerOwnedDraftHost.invalidate();
    try {
      const previousRouting = deps.preferences.computerTaskRoutingEnabled;
      deps.preferences = deps.writePreferences(deps.preferencesPath, { ...value,
        r37NotificationSeen: deps.preferences.r37NotificationSeen,
        computerAssistV2Enabled: deps.preferences.computerAssistV2Enabled,
        computerAssistPolicyVersion: deps.preferences.computerAssistPolicyVersion }, deps.screen.getAllDisplays());
      if (previousRouting !== deps.preferences.computerTaskRoutingEnabled) deps.computerV2Entry.cancel();
      if (deps.petWindow && !deps.petWindow.isDestroyed()) deps.positionPetOnDisplay(deps.preferredPetDisplay());
      if (deps.petWindow && !deps.petWindow.isDestroyed()) deps.petWindow.webContents.send('pet:activity-state', deps.getPetPresentation());
      return deps.getPreferencesPayload();
    } catch (error) {
      deps.log('Preferences save failed', error.message);
      return { ok: false, error: '设置没有保存成功，请检查应用数据目录权限。' };
    }
  });
  ipcMain.handle('app:choose-napcat-dir', async (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: 'NapCat 目录请求来源无效。' };
    const options = {
      title: '选择 NapCat 安装目录',
      properties: ['openDirectory'],
      buttonLabel: '关联此 NapCat',
    };
    const suggested = deps.suggestedNapcatDirectory();
    if (suggested) options.defaultPath = suggested;
    const selection = deps.mainWindow && !deps.mainWindow.isDestroyed()
      ? await deps.dialog.showOpenDialog(deps.mainWindow, options)
      : await deps.dialog.showOpenDialog(options);
    if (selection.canceled || !selection.filePaths?.[0]) {
      return { ok: true, canceled: true, ...deps.getPreferencesPayload() };
    }
    try {
      const previousDirectory = deps.preferences.napcatDir;
      const checked = deps.inspectNapcatDirectory(selection.filePaths[0]);
      deps.preferences = deps.writePreferences(deps.preferencesPath, { ...deps.preferences, napcatDir: checked.directory }, deps.screen.getAllDisplays());
      return {
        ...deps.getPreferencesPayload(),
        requiresRestart: Boolean(previousDirectory !== checked.directory && deps.backend && deps.backend.exitCode === null),
      };
    } catch (error) {
      return { ok: false, error: error.message || 'NapCat 文件夹无法使用。' };
    }
  });
  ipcMain.handle('app:clear-napcat-dir', (event) => {
    if (!deps.isTrustedMainFrame(event)) return { ok: false, error: 'NapCat 设置请求来源无效。' };
    const hadDirectory = Boolean(deps.preferences.napcatDir);
    deps.preferences = deps.writePreferences(deps.preferencesPath, { ...deps.preferences, napcatDir: '' }, deps.screen.getAllDisplays());
    return { ...deps.getPreferencesPayload(), requiresRestart: Boolean(hadDirectory && deps.backend && deps.backend.exitCode === null) };
  });
  ipcMain.handle('app:open-console', (event) => {
    if (!deps.isTrustedMainFrame(event)) return false;
    if (deps.mainWindow && !deps.mainWindow.isDestroyed()) {
      deps.mainWindow.webContents.send('app:navigate', 'console');
      deps.mainWindow.show();
    }
    return true;
  });
  ipcMain.handle('app:open-chat', (event) => {
    if (!deps.isTrustedMainFrame(event) && !deps.isTrustedPetFrame(event)) return false;
    if (deps.mainWindow && !deps.mainWindow.isDestroyed()) {
      deps.mainWindow.webContents.send('app:navigate', 'chat');
      deps.mainWindow.show();
      deps.mainWindow.focus();
    }
    return true;
  });
  ipcMain.handle('app:quit', (event) => {
    if (!deps.isTrustedMainFrame(event)) return false;
    deps.quitting = true;
    deps.app.quit();
    return true;
  });
  ipcMain.handle('app:open-external', async (event, value) => {
    if (!deps.isTrustedMainFrame(event)) return false;
    try {
      const url = new URL(String(value));
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
      await deps.shell.openExternal(url.toString());
      return true;
    } catch { return false; }
  });
}

module.exports = { registerAppIpc };
