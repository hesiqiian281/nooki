'use strict';
(function (root) {
  const labels = { available: '接口可用（非端到端验收）', disabled: '已关闭', offline: 'QQ 离线', failed: '读取失败',
    unverified: '已注册·运行未验证', separate: '独立实现·未统一', not_integrated: '未接入 QQ 插件通路' };
  function install(document, read) {
    const page = document.getElementById('page-settings');
    if (!page) return null;
    const host = typeof page.querySelector === 'function'
      ? (page.querySelector('[data-settings-pane="system"]') || page)
      : page;
    const panel = document.createElement('div');
    panel.className = host !== page ? 'settings-sub-section' : 'settings-card';
    const title = document.createElement('h3'); title.textContent = '功能连通状态'; panel.appendChild(title);
    const button = document.createElement('button'); button.type = 'button'; button.className = 'window-button';
    button.textContent = '检查功能状态'; panel.appendChild(button);
    const status = document.createElement('p'); status.setAttribute('role', 'status');
    status.textContent = '按需只读检查，不调用模型、不发 QQ 消息。'; panel.appendChild(status);
    const output = document.createElement('div'); panel.appendChild(output); host.appendChild(panel);
    let busy = false;
    button.addEventListener('click', async () => {
      if (busy) return; busy = true; button.disabled = true; output.replaceChildren(); status.textContent = '正在检查…';
      try {
        const result = await read();
        if (!result?.ok || !result.snapshot) { status.textContent = result?.error || '当前版本不支持诊断'; return; }
        const s = result.snapshot;
        status.textContent = `${result.appName} ${result.version} · ${result.packaged ? '打包版' : '源码版'} · 服务：${labels[s.backend] || '未知'} · QQ：${s.qq_enabled === false ? '通道关闭' : s.qq_connected === true ? '已连接' : s.qq_connected === false ? '离线' : '未验证'}`;
        for (const note of s.limitations) { const p = document.createElement('p'); p.className = 'muted'; p.textContent = note; output.appendChild(p); }
        for (const row of s.features) {
          const item = document.createElement('p');
          item.textContent = `${row.title}（${row.id}）｜桌面：${labels[row.desktop]}｜QQ：${labels[row.qq]}。${row.note}`;
          output.appendChild(item);
        }
        if (!s.features.length) { const p = document.createElement('p'); p.textContent = '没有取得已注册插件，不能据此判断全部功能可用。'; output.appendChild(p); }
      } catch { status.textContent = '读取失败；没有执行操作，可稍后重试。'; }
      finally { busy = false; button.disabled = false; }
    });
    return { panel, button, status, output };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { install };
  else install(root.document, () => root.whaleApp.featureDiagnostics());
})(typeof window !== 'undefined' ? window : globalThis);
