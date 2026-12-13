'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
function intent(text) {
  if (typeof text !== 'string' || text.length > 500 || /[\n"'“”‘’`]|不要|别|假如|如果|他说|她说|举例|比如|删除|修改|打开QQ|启动QQ/.test(text)) return null;
  if (/^(?:请|帮我|请帮我)?(?:看看|检查|查看|查一下).*(?:QQ|qq).*(?:开了|开着|运行|启动了)/.test(text)) return 'qq';
  if (/^(?:请|帮我|请帮我)?(?:看看|检查|查看|统计|数一下).*(?:文件夹|目录).*(?:多少|数量|几个)/.test(text)) return 'count';
  if (/^(?:请|帮我|请帮我)?(?:列出|列一下|查看|显示).*(?:文件夹|目录).*(?:内容|文件|清单|列表)/.test(text)) return 'list';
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
  let busy = false, stopped = false, activeBridge = null, pending = null, cleanupUncertain = false, generation = 0, currentTask = null;
  const io = adapters.fs || fs;
  const qq = adapters.qq || (() => new Promise((resolve, reject) => {
    execFile(path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tasklist.exe'), ['/FI', 'IMAGENAME eq QQ.exe', '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 5000, maxBuffer: 128 * 1024 }, (error, stdout) => error ? reject(error) : resolve(/^"QQ\.exe",/im.test(stdout)));
  }));
  const handle = async payload => {
    if (Array.isArray(payload.userParts) && payload.userParts.some(part => intent(part))) return {ok:false,error:'只读任务请单独发送，不要合并多条消息。'};
    const kind = adapters.resolveIntent ? adapters.resolveIntent(payload) : intent(payload.text);
    if (!kind) return null;
    if (payload.userParts || payload.quoteId || payload.attachments?.length || payload.attachmentIds?.length) return { ok: false, error: '只读任务请单独发送一条纯文本，不要合并、引用或附带文件。' };
    if (stopped) return { ok: false, error: "退出处理中，不再接收任务。" };
    if (busy) return { ok: false, error: '上一个只读检查还没结束。' };
    busy = true;
    const operation=kind==='qq'?'qq_process':kind==='list'?'directory_list':'directory_count';
    const currentGeneration = generation;
    const progress=deps.r28WorkProgress;
    const handle=progress?.begin({personaId:payload.personaId,requestId:payload.requestId,operation});
    currentTask=handle ? Object.freeze({taskId:handle.id,personaId:payload.personaId,requestId:payload.requestId}) : null;
    const finishActivity=deps.r28BeginActivity?.(payload.personaId);
    let approvedForProgress=false,bridgeStarted=false,progressCompleted=false,modelFailure=null;
    const win = deps.mainWindow;
    const valid = () => (!adapters.isRequestValid || adapters.isRequestValid(payload)) && !stopped && currentGeneration === generation && win && !win.isDestroyed() && deps.mainWindow === win && win.isVisible?.() !== false && (kind!=='list'||deps.systemScreenLocked===false);
    try {
      if (!valid()) throw Error('window_closed');
      let target = 'QQ.exe 进程';
      let directoryIdentity,localListing;
      const directoryList=require('./dsh-directory-list');
      if (kind === 'count' || kind === 'list') {
        const selected = await deps.dialog.showOpenDialog(win, { title: kind==='list'?'请选择这次要列举的明确文件夹（仅当前层）':'请选择这次要统计的文件夹（只数当前层文件）', properties: ['openDirectory'] });
        if (selected.canceled || selected.filePaths.length !== 1) return { ok: false, error: '已取消，没有读取文件夹。' };
        target = canonicalDirectory(selected.filePaths[0], io);
        if(kind==='list')directoryIdentity=directoryList.capture(target,canonicalDirectory,io);
      }
      if (!valid()) throw Error('window_closed');
      const listingNotice=kind==='list'?'本次还会在本机检查进度中列出所选目录当前层名称与类型，最多100个名称/12000字；超出明确标为节选。名称仅显示于当前本机结果，不写入模型请求或聊天/任务存档；关闭或重载后仅保留数量回执。链接只标记、不跟随。':'';
      const approved = await deps.dialog.showMessageBox(win, { type: 'question', title: '批准本次只读检查', message: `只读检查：${target}`, detail: listingNotice+'仅本次。本机读取后，仅把 QQ.exe 是否存在的布尔结果或当前层普通文件数量发送给官方 DeepSeek（api.deepseek.com），用于 DSH 完成检查并汇报。文件名、文件路径和内容不发送。不修改文件、不操作 QQ。目录只检查当前层，不读内容、不递归，最多 10000 项。经 DSH 任务调用本机只读工具。模型通道未配置时不执行。官方 DeepSeek / deepseek-flash / MAX / 每次100000输出上限；最多2次请求、零自动重试、2分钟、共享预算¥5.8。单次保守预留¥2.897152，成功按usage结算，未知失败保留风险。这不是实际每条收费。', buttons: ['取消', '批准检查'], defaultId: 0, cancelId: 0 });
      if (approved.response !== 1 || !valid()) return { ok: false, error: '已取消，没有执行检查。' };
      approvedForProgress=true;progress?.advance(handle,'approved');
      const bridgeOptions = deps.readonlyDshOptions;
      if (!bridgeOptions || typeof bridgeOptions.modelCall !== 'function') return { ok: false, error: 'DSH 模型尚未完成配置/验收，未执行只读检查。' };
      const executeTool = async ({ signal, permit: toolPermit }) => {
      if (signal?.aborted || !toolPermit.check()) throw Error("task_cancelled");
      if (kind === 'qq') return { running: await qq() };
      else if(kind==='list'){
        localListing=await directoryList.list(directoryIdentity,{canonical:canonicalDirectory,io,permit:toolPermit,signal});
        return {count:localListing.count}; // Existing DSH wire remains count-only.
      }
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
      const ReadonlyBridge = adapters.ReadonlyBridge || require('./dsh-readonly-bridge').ReadonlyBridge;
      const taskId = handle?.id || crypto.randomUUID();
      const deadline = Date.now() + 120000;
      const permit = { check: () => valid() && Date.now() < deadline };
      const options = typeof bridgeOptions.forTask === 'function' ? await bridgeOptions.forTask(taskId, kind, deadline, {...payload,r28ProgressHandle:handle}) : bridgeOptions;
      const bridge = new ReadonlyBridge({ ...options, modelCall: async (...args)=>{try{return await options.modelCall(...args);}catch(error){modelFailure=error;throw error;}}, executeTool, onProgress:event=>{
        const phase=({executor_started:'starting',reading:'reading',read_completed:'read_completed'})[event?.phase];
        if(phase)progress?.advance(handle,phase);
      } });
      activeBridge = bridge;
      let result, saved;
      try { bridgeStarted=true; result = await bridge.run({ id: taskId, deadline, operation: kind === 'qq' ? 'qq_process' : 'directory_count' }, { id: kind === 'qq' ? 'approved_qq' : 'approved_directory' }, permit); }
      finally { try { await bridge.close(); activeBridge = null; } catch (error) { cleanupUncertain = true; throw error; } finally { saved = await options.dispose?.(result?.facts); } }
      if (!valid()) throw Error('window_closed');
      if(kind==='list' && (!localListing||result?.facts?.count!==localListing.count))throw Error('unverified_tool_result');
      const text = kind === 'qq' ? (result.facts.running ? '本鲸看到了 QQ.exe 正在运行 但不代表已经登录' : '没找到 QQ.exe 进程 其他 QQ 版本未检查') : `本鲸数了 当前这一层有 ${result.facts.count} 个普通文件 不含子文件夹里的文件`;
      const completed = { ok: true, text: saved?.text || text, created_at: saved?.created_at || Date.now()/1000, message_id: saved?.message_id || crypto.randomUUID(), user_message_id:saved?.user_message_id, work_receipt: { executor: 'DSH ACP + 主机只读工具', operation, facts: kind==='list'?localListing:result.facts, target, events: ['approved', 'read_completed', 'completed'], persisted: false }, memory_notice: 'trial:readonly' };
      if(handle && !progress.complete(handle,completed))throw Error('public_receipt_mismatch');
      progressCompleted=true;return completed;
    } catch(error) { return require('./dsh-readonly-errors').failure(error?.message==='dsh_cleanup_uncertain'?error:modelFailure||error,bridgeStarted); }
    finally { if(currentTask?.taskId===handle?.id)currentTask=null; if(handle && !progressCompleted)progress.advance(handle,bridgeStarted?'unknown':approvedForProgress?'failed':'cancelled');finishActivity?.();busy = false; }
  };
  const invoke = payload => { const run = handle(payload); pending = run; return run.finally(() => { if (pending === run) pending = null; }); };
  invoke.current = () => currentTask;
  invoke.cancel = async expectedId => {
    if (expectedId !== undefined && (!currentTask || currentTask.taskId !== expectedId)) return { ok: false, stale: true };
    generation++;
    const bridge = activeBridge;
    const results = await Promise.allSettled([Promise.resolve().then(() => bridge?.close()), pending]);
    if (results.some(result => result.status === 'rejected')) cleanupUncertain = true;
    if (cleanupUncertain) throw Error('dsh_cleanup_uncertain');
    return { ok: true, cancelled: true };
  };
  invoke.close = async () => {
    stopped = true;
    const bridge = activeBridge;
    const results = await Promise.allSettled([Promise.resolve().then(() => bridge?.close()), pending]);
    if (results.some(result => result.status === 'rejected')) cleanupUncertain = true;
    if (cleanupUncertain) throw Error('dsh_cleanup_uncertain');
  };
  return invoke;
}
module.exports = { intent, canonicalDirectory, create };
