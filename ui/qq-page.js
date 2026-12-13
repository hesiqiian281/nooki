'use strict';
/* global setPage, showToast, refreshNapcatStatus */
// All provider configuration remains in the backend; only bounded diagnostics reach this page.
(() => {
  const byId = id => document.getElementById(id);
  const api = window.whaleApp;
  let repairId = '';
  byId('settings-open-qq').addEventListener('click', () => setPage('qq'));
  byId('diagnose-napcat').addEventListener('click', async () => {
    const button = byId('diagnose-napcat'); if (button.disabled) return;
    button.disabled = true; repairId = ''; byId('repair-napcat').disabled = true;
    byId('napcat-connection-status').textContent = '正在核对本机 OneBot 目标…';
    byId('napcat-connection-facts').replaceChildren();
    byId('napcat-connection-choices').replaceChildren();
    const codes = {
      channel_disabled: 'QQ 通道未启用，请在设置中启用并重启本机服务。',
      no_local_client: '没有找到对应的本机反向 WebSocket。请在 NapCat 面板核对配置；不会按名称修改远程连接。',
      multiple_local_clients: '存在多个本机目标。请在下方明确选择要切换的一条；其他连接不变。',
      authentication_mismatch: '连接认证不匹配。可选择下方目标，再确认同步当前工作台认证；令牌不会显示。',
      target_mismatch: 'NapCat 目标端口与当前工作台不同，这会导致机器人连不上。',
      client_disabled: '目标地址正确，但这条 OneBot 客户端被禁用。',
      target_ready: '本机地址、启用状态和认证一致；如仍未连入，请在 NapCat 面板查看连接错误。',
    };
    try {
      const result = await api.napcatConnection();
      byId('napcat-connection-status').textContent = codes[result?.code] || result?.error || '未能完成核对。';
      const fact = (label, text) => {
        const term = document.createElement('dt'), value = document.createElement('dd');
        term.textContent = label; value.textContent = text; byId('napcat-connection-facts').append(term, value);
      };
      if (result?.expected_url) fact('本工作台期望', result.expected_url);
      for (const target of result?.targets || []) {
        const description = `端口 ${target.port} · ${target.enabled ? '已启用' : '禁用'} · 认证${target.token_matches ? '一致' : '不一致'}`;
        fact('NapCat 本机目标', description);
        if (!target.repair_id) continue;
        const label = document.createElement('label'), input = document.createElement('input'), text = document.createElement('span');
        input.type = 'radio'; input.name = 'napcat-repair-target';
        text.textContent = '选择这条：' + description;
        input.addEventListener('change', () => { repairId = target.repair_id; byId('repair-napcat').disabled = false; });
        label.append(input, text); byId('napcat-connection-choices').append(label);
      }
    } catch { byId('napcat-connection-status').textContent = '本机服务无法完成诊断，请先检查服务状态。'; }
    finally { button.disabled = false; }
  });
  byId('repair-napcat').addEventListener('click', async () => {
    if (!repairId) return;
    const id = repairId; repairId = ''; byId('repair-napcat').disabled = true;
    byId('napcat-connection-choices').replaceChildren();
    try {
      const result = await api.napcatRepair(id);
      byId('napcat-connection-status').textContent = result?.cancelled ? '已取消，未修改连接。请重新检测后再操作。'
        : result?.message || result?.error || '结果未确认，请重新检测。';
      void refreshNapcatStatus();
    } catch { byId('napcat-connection-status').textContent = '结果未确认，不会自动重试；请检测状态。'; }
  });
  let logging = false, logBusy = false, generation = 0, statusTicks = 0;
  const visible = () => byId('page-qq').classList.contains('active') && !document.hidden;
  const logStates = { stopped: '已暂停日志订阅。', connecting: '正在连接 NapCat 实时日志…', streaming: '正在接收运行日志（仅安全诊断摘要）。',
    unavailable: '实时日志不可用；请检查 NapCat WebUI、登录与权限。不会自动重试。',
    disconnected: '实时日志连接已结束；需要时请手动重新开始。', expired: '日志订阅已到期或来源已变化，请手动重新开始。', channel_disabled: 'QQ 通道未启用。' };
  function renderLogs(result) {
    byId('napcat-log-status').textContent = logStates[result?.state] || result?.error || '日志状态未确认。';
      const reasons = { login_failed: 'WebUI 登录失败，请先检测状态。', auth_failed: '日志凭证已失效；请检测状态后手动开始。',
        stream_transport: '实时连接失败或被中断。', http_error: '日志接口返回 HTTP 错误。', not_event_stream: '接口没有返回实时日志流，请核对 NapCat 版本及登录状态。' };
      if (reasons[result?.reason]) byId('napcat-log-status').textContent += ' ' + reasons[result.reason];
    if (Number.isSafeInteger(result?.received) && Number.isSafeInteger(result?.filtered)) {
        byId('napcat-log-status').textContent += ` 累计接收 ${result.received} 条，隐藏非诊断内容 ${result.filtered} 条。`;
    }
    const output = byId('napcat-log-output');
    output.textContent = (Array.isArray(result?.lines) ? result.lines : []).join('\n') || (result?.received > 0
      ? '已接到实时日志；当前内容已按隐私规则隐藏。可在浏览器面板查看原始日志。'
      : '订阅后尚未收到新日志。这里只接收开始查看后的日志，不读取历史日志文件。');
    if (byId('napcat-log-follow').checked) output.scrollTop = output.scrollHeight;
    logging = ['streaming', 'connecting'].includes(result?.state);
    byId('napcat-log-start').disabled = logging; byId('napcat-log-stop').disabled = !logging;
  }
  async function stopLogs() {
    logging = false; generation++;
    byId('napcat-log-start').disabled = false; byId('napcat-log-stop').disabled = true;
    byId('napcat-log-status').textContent = logStates.stopped;
    try { await api.napcatRuntimeLogs('stop'); } catch {}
  }
  byId('napcat-log-start').addEventListener('click', async () => {
    if (logBusy || !visible()) return;
    logBusy = true; const revision = ++generation;
    try { const result = await api.napcatRuntimeLogs('start'); if (revision === generation && visible()) renderLogs(result); }
    catch { if (revision === generation) renderLogs({ state: 'unavailable' }); }
    finally { logBusy = false; }
  });
  byId('napcat-log-stop').addEventListener('click', () => { void stopLogs(); });
  byId('napcat-log-clear').addEventListener('click', async () => {
    const revision = generation;
    try { const result = await api.napcatRuntimeLogs('clear'); if (revision === generation && visible()) renderLogs(result); }
    catch { showToast('日志清除未确认，请稍后再试。'); }
  });
  const observer = new MutationObserver(() => { if (!visible() && (logging || logBusy)) void stopLogs(); });
  observer.observe(byId('page-qq'), { attributes: true, attributeFilter: ['class'] });
  document.addEventListener('visibilitychange', () => { if (!visible() && (logging || logBusy)) void stopLogs(); });
  const timer = setInterval(async () => {
    if (!visible()) { if (logging) void stopLogs(); return; }
    if (++statusTicks % 2 === 0) void refreshNapcatStatus();
    if (!logging || logBusy) return;
    logBusy = true; const revision = generation;
    try { const result = await api.napcatRuntimeLogs('poll'); if (revision === generation && visible()) renderLogs(result); }
    catch { if (revision === generation) { renderLogs({ state: 'unavailable' }); void stopLogs(); } }
    finally { logBusy = false; }
  }, 3000);
  window.addEventListener('beforeunload', () => { clearInterval(timer); observer.disconnect(); void stopLogs(); }, { once: true });
})();
