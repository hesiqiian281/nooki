'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
function intent(text) {
  if (typeof text !== 'string' || text.length > 500 || /[\n"'“”‘’`]|不要|别|假如|如果|他说|她说|举例|比如|删除|修改|打开QQ|启动QQ/.test(text)) return null;
  if (/^(?:请|帮我|请帮我)?(?:看看|检查|查看|查一下).*(?:QQ|qq).*(?:开了|开着|运行|启动了)/.test(text)) return 'qq';
  if (/^(?:请|帮我|请帮我)?(?:看看|检查|查看|统计|数一下).*(?:文件夹|目录).*(?:多少|数量|几个)/.test(text)) return 'count';
  return null;
}
function canonicalDirectory(target, io = fs) {
  if (!/^[a-z]:\\/i.test(target) || target.length > 240) throw Error('directory_invalid');
  const absolute = path.win32.resolve(target);
  let part = path.win32.parse(absolute).root;
  for (const segment of absolute.slice(part.length).split('\\').filter(Boolean)) {
    part = path.win32.join(part, segment);
    const stat = io.lstatSync(part);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw Error('directory_link_denied');
  }
  if (io.realpathSync(absolute).toLowerCase() !== absolute.toLowerCase()) throw Error('directory_changed');
  return absolute;
}
function create(deps, adapters = {}) {
  let busy = false, stopped = false, activeBridge = null, pending = null, cleanupUncertain = false, generation = 0;
  const io = adapters.fs || fs;
  const qq = adapters.qq || (() => new Promise((resolve, reject) => {
    execFile(path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tasklist.exe'), ['/FI', 'IMAGENAME eq QQ.exe', '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 5000, maxBuffer: 128 * 1024 }, (error, stdout) => error ? reject(error) : resolve(/^"QQ\.exe",/im.test(stdout)));
  }));
  const handle = async payload => {
    if (Array.isArray(payload.userParts) && payload.userParts.some(part => intent(part))) return {ok:false,error:'只读任务请单独发送，不要合并多条消息。'};
    const kind = intent(payload.text);
    if (!kind) return null;
    if (payload.userParts || payload.quoteId || payload.attachments?.length || payload.attachmentIds?.length) return { ok: false, error: '只读任务请单独发送一条纯文本，不要合并、引用或附带文件。' };
    if (stopped) return { ok: false, error: "退出处理中，不再接收任务。" };
    if (busy) return { ok: false, error: '上一个只读检查还没结束。' };
    busy = true;
    const currentGeneration = generation;
    const win = deps.mainWindow;
    const valid = () => !stopped && currentGeneration === generation && win && !win.isDestroyed() && deps.mainWindow === win && win.isVisible?.() !== false;
    try {
      if (!valid()) throw Error('window_closed');
      let target = 'QQ.exe 进程';
      if (kind === 'count') {
        const selected = await deps.dialog.showOpenDialog(win, { title: '请选择这次要统计的文件夹（只数当前层文件）', properties: ['openDirectory'] });
        if (selected.canceled || selected.filePaths.length !== 1) return { ok: false, error: '已取消，没有读取文件夹。' };
        target = canonicalDirectory(selected.filePaths[0], io);
      }
      if (!valid()) throw Error('window_closed');
      const approved = await deps.dialog.showMessageBox(win, { type: 'question', title: '批准本次只读检查', message: `只读检查：${target}`, detail: '仅本次。本机读取后，仅把 QQ.exe 是否存在的布尔结果或当前层普通文件数量发送给官方 DeepSeek（api.deepseek.com），用于 DSH 完成检查并汇报。文件名、文件路径和内容不发送。不修改文件、不操作 QQ。目录只统计当前层普通文件，不读内容、不递归，最多 10000 项。经 DSH 任务调用本机只读工具。模型通道未配置时不执行。', buttons: ['取消', '批准检查'], defaultId: 0, cancelId: 0 });
      if (approved.response !== 1 || !valid()) return { ok: false, error: '已取消，没有执行检查。' };
      const bridgeOptions = deps.readonlyDshOptions;
      if (!bridgeOptions || typeof bridgeOptions.modelCall !== 'function') return { ok: false, error: 'DSH 模型尚未完成配置/验收，未执行只读检查。' };
      const executeTool = async ({ signal, permit: toolPermit }) => {
      if (signal?.aborted || !toolPermit.check()) throw Error("task_cancelled");
      if (kind === 'qq') return { running: await qq() };
      else {
        canonicalDirectory(target, io);
        const directory = await io.promises.opendir(target);
        let entries = 0, files = 0;
        try { for await (const item of directory) { if (signal?.aborted || !toolPermit.check()) throw Error("task_cancelled"); if (++entries > 10000) throw Error('directory_limit'); if (item.isFile()) files++; } }
        finally { try { await directory.close(); } catch { /* iterator closes */ } }
        canonicalDirectory(target, io);
        return { count: files };
      }
      };
      const { ReadonlyBridge } = require('./dsh-readonly-bridge');
      const taskId = crypto.randomUUID();
      const deadline = Date.now() + 120000;
      const permit = { check: () => valid() && Date.now() < deadline };
      const options = typeof bridgeOptions.forTask === 'function' ? bridgeOptions.forTask(taskId) : bridgeOptions;
      const bridge = new ReadonlyBridge({ ...options, modelCall: options.modelCall, executeTool });
      activeBridge = bridge;
      let result;
      try { result = await bridge.run({ id: taskId, deadline, operation: kind === 'qq' ? 'qq_process' : 'directory_count' }, { id: kind === 'qq' ? 'approved_qq' : 'approved_directory' }, permit); }
      finally { try { await bridge.close(); activeBridge = null; } catch (error) { cleanupUncertain = true; throw error; } finally { options.dispose?.(); } }
      if (!valid()) throw Error('window_closed');
      const text = kind === 'qq' ? (result.facts.running ? '本鲸看到了 QQ.exe 正在运行 但不代表已经登录' : '没找到 QQ.exe 进程 其他 QQ 版本未检查') : `本鲸数了 当前这一层有 ${result.facts.count} 个普通文件 不含子文件夹里的文件`;
      return { ok: true, text, created_at: Date.now()/1000, message_id: crypto.randomUUID(), work_receipt: { executor: 'DSH ACP + 主机只读工具', target, events: ['本机批准已收到', '只读检查完成'], persisted: false }, memory_notice: 'trial:readonly' };
    } catch { return { ok: false, error: '只读检查没有完成，未修改文件。请检查目标是否仍存在或范围是否过大。' }; }
    finally { busy = false; }
  };
  const invoke = payload => { const run = handle(payload); pending = run; return run.finally(() => { if (pending === run) pending = null; }); };
  invoke.cancel = async () => { generation++; await activeBridge?.close(); await pending; if (cleanupUncertain) throw Error('dsh_cleanup_uncertain'); return { ok: true, cancelled: true }; };
  invoke.close = async () => { stopped = true; const closing = activeBridge?.close(); await Promise.all([closing, pending]); if (cleanupUncertain) throw Error('dsh_cleanup_uncertain'); };
  return invoke;
}
module.exports = { intent, canonicalDirectory, create };
