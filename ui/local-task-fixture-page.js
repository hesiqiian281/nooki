'use strict';
(function () {
  const buttons = Object.fromEntries(['start', 'cancel', 'clear', 'query', 'reload'].map(key => [key, document.getElementById(key)]));
  const status = document.getElementById('status'), detail = document.getElementById('detail');
  let activated = false, stopped = false, loaded = false;
  const phrases = { ready: '可以检查固定合成夹具', running: '正在检查固定合成夹具', stopping: '正在停止并等待清理',
    succeeded: '固定合成夹具读取已核验', failed: '检查失败', uncertain: '读取或清理状态不完整', stopped: '诊断已停止',
    cleared: '摘要已清除，本页检查机会已使用', unavailable: '当前窗口或诊断资格不可用', disabled: '本地夹具诊断未启用' };
  const reasons = { cancelled: '已停止；已发生的读取无法撤回，不会自动重试。', expired: '原期限已到，不会延长或重试。',
    cleanup_failed: '清理未确认完成。', audit_failed: '审计未完成。', config_changed: '配置已变化。',
    process_limit: '本次进程已达到 8 次上限。', busy: '仍有读取或清理在途。', document_used: '本页检查机会已使用。',
    source_invalid: '页面来源无效。', scope_invalid: '许可或时钟无效。', host_failed: '固定夹具读取失败。',
    result_invalid: '返回结果未通过核验。', publish_failed: '结果交付未确认。', unavailable: '窗口或诊断资格不可用。' };
  const notices = { response_unconfirmed: '响应尚未确认，可查询状态；不会重复读取。', deadline: '原期限已到，轮询已停止。',
    clock_invalid: '时钟异常，已停止。', unavailable: '当前诊断不可用，请检查状态或刷新页面。' };
  const client = window.createLocalFixtureDiagnostic({ api: window.localFixture,
    isActive: () => !stopped && document.visibilityState === 'visible',
    onView(view, notice) {
      status.textContent = notice ? notices[notice] || '状态尚未确认'
        : view?.reason === 'process_limit' ? '本次进程的检查次数已用完' : phrases[view?.phase] || '状态尚未确认';
      detail.textContent = view?.phase === 'succeeded' && !notice ? `${view.byteCount} 字节；审计完成，清理完成。`
        : reasons[view?.reason] || '';
      const disabled = stopped || client.diagnostics().blocked || Boolean(notice);
      buttons.start.disabled = disabled || client.diagnostics().spent || view?.phase !== 'ready' || view?.reason !== 'none';
      buttons.cancel.disabled = stopped || !['running', 'stopping'].includes(view?.phase);
      buttons.clear.disabled = disabled || !['succeeded', 'failed', 'uncertain', 'stopped'].includes(view?.phase);
    } });
  buttons.start.addEventListener('click', () => void client.start());
  buttons.cancel.addEventListener('click', () => void client.cancel());
  buttons.clear.addEventListener('click', () => void client.clear());
  buttons.query.addEventListener('click', () => void client.refresh());
  buttons.reload.addEventListener('click', () => window.location.reload());
  document.addEventListener('visibilitychange', () => {
    if (!loaded) return;
    if (document.visibilityState === 'visible' && !activated) { activated = true; void client.refresh(); }
    else if (document.visibilityState !== 'visible' && activated) {
      stopped = true; client.stop(); status.textContent = '窗口已隐藏，诊断已停止；刷新页面可查询新的可用状态。';
      for (const key of ['start', 'cancel', 'clear', 'query']) buttons[key].disabled = true;
    }
  });
  window.addEventListener('pagehide', () => client.dispose(), { once: true });
  window.addEventListener('beforeunload', () => client.dispose(), { once: true });
  window.addEventListener('load', () => {
    loaded = true;
    if (document.visibilityState === 'visible' && !activated) { activated = true; void client.refresh(); }
  }, { once: true });
})();
