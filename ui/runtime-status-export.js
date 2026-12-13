'use strict';
(function (root) {
  function install({ document, readSnapshot, copyText }) {
    const panel = document.getElementById('runtime-status-export-panel');
    const button = document.getElementById('runtime-status-export');
    const result = document.getElementById('runtime-status-export-result');
    const copy = document.getElementById('runtime-status-export-copy');
    const status = document.getElementById('runtime-status-export-status');
    let enabled = false, busy = false, text = '', generation = 0;
    function clear() { text = ''; result.textContent = ''; result.hidden = true; copy.disabled = true; }
    button.addEventListener('click', async () => {
      if (!enabled || busy) return;
      const current = ++generation;
      busy = true; button.disabled = true; clear(); status.textContent = '正在读取脱敏状态…';
      try {
        const reply = await readSnapshot();
        if (!enabled || generation !== current) return;
        if (reply?.ok !== true || !reply.snapshot) throw Error('snapshot_unavailable');
        text = JSON.stringify(reply.snapshot, null, 2); result.textContent = text; result.hidden = false; copy.disabled = false;
        status.textContent = reply.snapshot.complete ? '已读取本次加载的白名单字段；未调用模型或更改设置。'
          : '部分字段未知；null表示未导出，未用默认值代填。';
      } catch {
        if (enabled && generation === current) status.textContent = '导出未完成；没有重试或更改设置。';
      } finally {
        busy = false; button.disabled = !enabled;
      }
    });
    copy.addEventListener('click', async () => {
      if (!enabled || !text) return;
      try { await copyText(text); status.textContent = '已复制脱敏JSON。'; }
      catch { status.textContent = '复制未完成，可选中上方JSON手动复制。'; }
    });
    return Object.freeze({ setEnabled(value) {
      enabled = value === true; panel.hidden = !enabled; button.disabled = !enabled || busy;
      if (!enabled) { generation++; clear(); status.textContent = ''; }
    } });
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { install };
  else root.whaleRuntimeStatusExport = install({ document: root.document,
    readSnapshot: () => root.whaleApp.exportRuntimeStatus(), copyText: text => root.navigator.clipboard.writeText(text) });
})(typeof window !== 'undefined' ? window : globalThis);
