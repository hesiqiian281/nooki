// No Electron APIs, tokens or arbitrary paths are exposed to this document.
(function () {
  'use strict';
  async function request(operation, body, query = {}) {
    const headers = { 'Content-Type': 'application/json' };
    const csrf = document.cookie.split(';').map(value => value.trim()).find(value => value.startsWith('console_csrf='));
    if (csrf) headers['X-Console-CSRF'] = decodeURIComponent(csrf.slice('console_csrf='.length));
    const response = await fetch('/console/api/desktop/' + operation + '?' + new URLSearchParams(query), {
      method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15000),
    });
    const value = await response.json();
    if (!response.ok || value.ok === false) throw new Error(value.error || '管理请求失败，请刷新核对。');
    return value;
  }
  function fileChoice() {
    return new Promise(resolve => {
      const input = document.createElement('input'); input.type = 'file'; input.accept = '.json,application/json';
      input.addEventListener('change', () => { const file = input.files[0]; input.remove(); resolve(file); }, { once: true });
      input.addEventListener('cancel', () => { input.remove(); resolve(null); }, { once: true });
      document.body.append(input); input.hidden = true; input.click();
    });
  }
  window.whaleApp = Object.freeze({
    personas: () => request('personas'),
    history: (id, mode) => request('history', undefined, { persona_id: id, mode }),
    setRelationTracking: (id, enabled, mode) => request('tracking', { persona_id: id, enabled, mode }),
    deleteMilestone: (id, milestoneId, mode) => request('milestone-delete', { persona_id: id, milestone_id: milestoneId, mode }),
    clearFriction: (id, mode) => request('friction-clear', { persona_id: id, mode }),
    relationEvents: id => request('events', undefined, { persona_id: id }),
    relationEvent: value => request('event', {
      persona_id: value.personaId, mode: value.mode, revision: value.revision, action: value.action,
      source_message_id: value.sourceMessageId, quote: value.quote, kind: value.kind, reason: value.reason,
      confirmed: value.confirmed, event_id: value.eventId,
    }),
    stageProfile: id => request('stage', undefined, { persona_id: id }),
    saveStageProfile: value => request('stage', { persona_id: value.personaId, profile: value.profile, revision: value.revision }),
    previewStageProfile: value => request('stage-preview', { persona_id: value.personaId, profile: value.profile, stage: value.stage, mode: value.mode }),
    stageExample: () => request('stage-example'),
    async importStageProfile() {
      const file = await fileChoice();
      if (!file) return { canceled: true };
      if (file.size > 64 * 1024) throw new Error('阶段文件不能超过 64 KB。');
      let bundle;
      try { bundle = JSON.parse(await file.text()); } catch { throw new Error('请选择有效的阶段 JSON 文件。'); }
      return request('stage-import', bundle);
    },
    async exportStageProfile(id) {
      const value = await request('stage-export', undefined, { persona_id: id });
      const url = URL.createObjectURL(new Blob([JSON.stringify(value.bundle, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a'); link.href = url; link.download = 'stage-' + id + '.json';
      document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      return { ok: true };
    },
  });
})();
