'use strict';
const buttons = Object.fromEntries(['start', 'cancel', 'clear', 'query'].map(key => [key, document.getElementById(key)]));
// This exact self-owned hidden fixture deliberately exercises polling without showing a window.
// Production visibility/card lifecycle integration is C2-3, not inferred from this harness.
const client = globalThis.createLocalFixtureDiagnostic({ api: globalThis.localFixture, isActive: () => true,
  onView(view, notice) {
    document.getElementById('status').textContent = notice || (view?.phase === 'succeeded'
      ? `固定合成夹具读取已核验：${view.byteCount}字节；审计和清理完成。` : view?.phase || '不可用');
    buttons.start.disabled = view?.phase !== 'ready' || client.diagnostics().spent || Boolean(notice);
    buttons.cancel.disabled = !['running', 'stopping'].includes(view?.phase);
    buttons.clear.disabled = !['succeeded', 'failed', 'uncertain', 'stopped'].includes(view?.phase);
  } });
buttons.start.addEventListener('click', () => void client.start());
buttons.cancel.addEventListener('click', () => void client.cancel());
buttons.clear.addEventListener('click', () => void client.clear());
buttons.query.addEventListener('click', () => void client.refresh());
globalThis.addEventListener('pagehide', () => client.dispose(), { once: true });
globalThis.addEventListener('beforeunload', () => client.dispose(), { once: true });
globalThis.fixtureClient = client; // Own fixture inspection only; no IPC or host capability added.
// Initial query is explicit from the harness after did-finish-load, never automatic start.
