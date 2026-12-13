'use strict';
(() => {
  const api = window.ownedProjectRead, $ = id => document.getElementById(id);
  let doc = null, state = null, dir = null, cursor = null, file = null, offset = 0, working = false;
  const phases = { idle: '尚未建立自有源', selecting: '正在核对元数据', awaiting_confirmation: '元数据已核对，尚未读取正文',
    reading: '正在按原限额读取', ready: '自有源读取已核验，可本地只读浏览', closed: '已关闭并回收', stopped: '已停止', failed: '失败，未发布可用来源' };
  function render(s) {
    state = s; doc = s.documentRef || doc;
    if (s.fileSelectionRequired) $('select').textContent = '选择本次样例文件';
    $('status').textContent = `${phases[s.phase] || s.phase}；原因：${s.uiReason || s.reason}；剩余 ${Math.ceil(s.remainingMs/1000)} 秒`;
    $('facts').textContent = `动作 ${s.actionsUsed}/30；已知物理读取 ${s.io?.readBytes || 0} 字节；未知读取 ${s.io?.readBytesUnknown ? '是' : '否'}；资源 ${s.cleanup}；原生 worker ${s.native?.exited ? '已退出' : s.native?.started ? '持有中' : '未启动'}。\n真实目录／模型回传／生产接入：未开放。`;
    if (s.confirmation) $('facts').textContent += `\n本次合作式合同：${s.confirmation.contractVersion}；清单摘要：${s.confirmation.metadataDigest}\n`
      + s.confirmation.files.map(f => `${f.relative} (${f.byteCount} 字节)`).join('\n');
    if (s.sourceSelection) $('facts').textContent += `\n文件选择：${s.sourceSelection.phase}；${s.sourceSelection.reason}；已选 ${s.sourceSelection.selectedFiles}；选择器${s.sourceSelection.pending ? '尚未结束' : '已结算'}。`;
    $('select').disabled = working || s.phase !== 'idle'; $('confirm').disabled = working || s.phase !== 'awaiting_confirmation';
    for (const id of ['root', 'search']) $(id).disabled = working || s.phase !== 'ready';
    $('more').disabled = working || !cursor || s.phase !== 'ready'; $('next').disabled = working || !file || s.phase !== 'ready';
    if (s.phase !== 'ready') { $('entries').replaceChildren(); $('text').textContent = ''; $('matches').textContent = ''; file = null; cursor = null; }
  }
  async function call(operation, args = {}) {
    if (!doc) return null;
    if (working && operation !== 'cancel') return null;
    working = true; if (state) render(state);
    try {
      const reply = await api.action(doc, operation, args);
      if (reply.state) render(reply.state);
      if (!reply.ok) $('status').textContent = `请求未完成：${reply.code}。`;
      return reply.result || null;
    } catch { $('status').textContent = '独立主机连接已结束；不自动重试。'; return null; }
    finally { working = false; if (state) render(state); }
  }
  async function list(ref, next = null) {
    const answer = await call('list', { dirRef: ref, pageSize: 32, cursor: next });
    if (!answer?.ok) return;
    dir = ref; cursor = answer.result.nextCursor;
    if (next === null) $('entries').replaceChildren();
    for (const row of answer.result.entries) {
      const item = document.createElement('li'), button = document.createElement('button');
      button.textContent = `${row.kind === 'directory' ? '目录' : '文件'}  ${row.path || row.name}`;
      button.onclick = () => row.kind === 'directory' ? list(row.ref) : read(row.ref, row.path || row.name, 0);
      item.append(button); $('entries').append(item);
    }
    render(state);
  }
  async function read(ref, name, at) {
    const answer = await call('read', { fileRef: ref, offset: at, maxBytes: 4096 });
    if (!answer?.ok) return;
    file = ref; offset = answer.result.nextOffset;
    $('filename').textContent = name; $('text').textContent = answer.result.text;
    render(state); $('next').disabled = answer.result.eof === true;
  }
  $('select').onclick = () => call('select'); $('confirm').onclick = () => call('confirm');
  $('clear').onclick = () => call('clear'); $('cancel').onclick = () => call('cancel');
  $('root').onclick = () => list(state.root.rootDirRef); $('more').onclick = () => list(dir, cursor);
  $('next').onclick = () => read(file, $('filename').textContent, offset);
  $('search').onclick = async () => {
    const result = await call('search', { dirRef: state.root.rootDirRef, query: $('query').value, maxMatches: 16, cursor: null });
    $('matches').textContent = result?.ok ? JSON.stringify(result.result, null, 2) : '搜索未完成。';
  };
  api.state().then(reply => { if (reply.ok) render(reply.state); }).catch(() => {});
  setInterval(async () => { try { const reply = await api.state(); if (reply.ok) render(reply.state); } catch { /* no auto-start/retry */ } }, 1000);
})();
