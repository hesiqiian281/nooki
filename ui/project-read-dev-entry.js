'use strict';
(() => {
  const api = window.whaleApp, panel = document.getElementById('dev-project-read');
  const button = document.getElementById('dev-project-read-open'), label = document.getElementById('dev-project-read-status');
  if (!api || !panel || !button || !label) return;
  let timer = null, retired = false, opening = false;
  const messages = { idle: '仅限固定自有样例；关闭窗口后在此查看回收结果。', running: '独立窗口运行中；请在该窗口核对并确认。',
    closed: '独立窗口已结束，资源回收证据完整。', failed: '诊断失败或回收证据不完整，请保留资料编号，不要重复启动。' };
  function render(state) {
    if (retired) return;
    button.disabled = opening || state.busy === true || state.evidenceComplete === false;
    label.textContent = (messages[state.phase] || '启动状态未知，请保留诊断资料。') + (state.stageName ? ' 资料编号：' + state.stageName : '');
    if (state.error) label.textContent += ' 原因：' + state.error;
    if (state.busy === true && !timer) timer = setTimeout(() => { timer = null; void poll(); }, 500);
  }
  async function poll() {
    try { render(await api.devProjectReadState()); }
    catch { button.disabled = true; label.textContent = '无法核对诊断状态，请保留测试窗口和资料。'; }
  }
  button.addEventListener('click', async () => {
    if (opening || button.disabled) return;
    opening = true; button.disabled = true;
    let failed = false;
    try { const reply = await api.openDevProjectRead(); if (!reply.ok) throw Error(); }
    catch { failed = true; }
    finally {
      opening = false; await poll();
      if (failed && !retired) { button.disabled = true; label.textContent += ' 启动未获确认，请核对现有窗口，勿重复启动。'; }
    }
  });
  window.addEventListener('pagehide', () => { retired = true; clearTimeout(timer); }, { once: true });
  void api.state().then(state => {
    if (!retired && state.devProjectReadEnabled === true) { panel.hidden = false; void poll(); }
  }).catch(() => {});
})();
