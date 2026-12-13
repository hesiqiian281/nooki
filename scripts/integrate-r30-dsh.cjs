'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..'), app = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r30-daily-integration/stage/app');
const changes = new Map();
function edit(name, before, after) {
  if (!changes.has(name)) { const original = fs.readFileSync(path.join(app, name), 'utf8'); changes.set(name, { before: original, after: original.replace(/\r\n/g, '\n') }); }
  const value = changes.get(name); assert.equal(value.after.split(before).length, 2, name + ': ' + before.slice(0, 60)); value.after = value.after.replace(before, after);
}
edit('ui/r28-work-progress-ui.js', 'api.cancelReadonlyWork()', 'api.cancelReadonlyWork({taskId:value.id,personaId:value.personaId})');
edit('desktop/preload.js', "cancelReadonlyWork: () => ipcRenderer.invoke('r24:cancel-work'),", "cancelReadonlyWork: value => ipcRenderer.invoke('r24:cancel-work', value),");
edit('desktop/ipc-chat.js', "  ipcMain.handle('r24:cancel-work', async event => { if(!deps.isTrustedMainFrame(event)) return {ok:false}; try{await dshBridge.invalidate();return await readonlyWork.cancel();}catch{return {ok:false,error:'任务清理尚未确认完成，请保留窗口。'};} });", `  ipcMain.handle('r24:cancel-work', async (event, payload) => {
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
  });`);
edit('desktop/r24-readonly-task.js', 'cleanupUncertain = false, generation = 0;', 'cleanupUncertain = false, generation = 0, currentTask = null;');
edit('desktop/r24-readonly-task.js', "    const finishActivity=deps.r28BeginActivity?.(payload.personaId);", "    currentTask=handle ? Object.freeze({taskId:handle.id,personaId:payload.personaId,requestId:payload.requestId}) : null;\n    const finishActivity=deps.r28BeginActivity?.(payload.personaId);");
edit('desktop/r24-readonly-task.js', 'finally { if(handle && !progressCompleted)', 'finally { if(currentTask?.taskId===handle?.id)currentTask=null; if(handle && !progressCompleted)');
edit('desktop/r24-readonly-task.js', "  invoke.cancel = async () => { generation++; await activeBridge?.close(); await pending; if (cleanupUncertain) throw Error('dsh_cleanup_uncertain'); return { ok: true, cancelled: true }; };", `  invoke.current = () => currentTask;
  invoke.cancel = async expectedId => {
    if (expectedId !== undefined && (!currentTask || currentTask.taskId !== expectedId)) return { ok: false, stale: true };
    generation++;
    const results = await Promise.allSettled([activeBridge?.close(), pending]);
    if (results.some(result => result.status === 'rejected')) cleanupUncertain = true;
    if (cleanupUncertain) throw Error('dsh_cleanup_uncertain');
    return { ok: true, cancelled: true };
  };`);
edit('desktop/r24-readonly-task.js', "  invoke.close = async () => { stopped = true; const closing = activeBridge?.close(); await Promise.all([closing, pending]); if (cleanupUncertain) throw Error('dsh_cleanup_uncertain'); };", `  invoke.close = async () => {
    stopped = true;
    const results = await Promise.allSettled([activeBridge?.close(), pending]);
    if (results.some(result => result.status === 'rejected')) cleanupUncertain = true;
    if (cleanupUncertain) throw Error('dsh_cleanup_uncertain');
  };`);
edit('ui/index.html', '<summary>DSH 后台任务（独立通道）</summary>', '<summary>旧版 DSH 后台任务（独立记录）</summary>');
edit('ui/app.js', "$('background-task-title').textContent = `后台任务 · ${statusLabel}`;", "$('background-task-title').textContent = `旧版 DSH 任务 · ${statusLabel}`;");
if (!process.argv.includes('--apply')) { console.log(JSON.stringify({ dryRun: true, files: [...changes.keys()] })); process.exit(0); }
const evidence = path.join(root, '.runtime-cache/r30-daily-integration-20261112/dsh-stage-first'); fs.mkdirSync(evidence);
for (const [name, row] of changes) {
  const backup = path.join(evidence, name); fs.mkdirSync(path.dirname(backup), { recursive: true }); fs.writeFileSync(backup, row.before, { flag: 'wx' });
  fs.writeFileSync(path.join(app, name), row.before.includes('\r\n') ? row.after.replace(/\r?\n/g, '\r\n') : row.after);
}
console.log(JSON.stringify({ changed: changes.size, newToolPermission: false, oldTaskMigration: false }));
