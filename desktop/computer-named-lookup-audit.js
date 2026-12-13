'use strict';

// Per-request sweep costs only. Never retain the name, field values or native error text.
// These measurements describe work already attempted; they grant no recovery or input rights.
function createNamedLookupAudit(log, { now = () => performance.now(), runId, requestId } = {}) {
  const phases = Object.fromEntries(['lookup', 'scroll', 'search', 'dismiss', 'settle']
    .map(name => [name, { calls: 0, completed: 0, ms: 0 }]));
  let finished = false;
  const diagnosticId = value => typeof value === 'string' && /^[a-f0-9]{12,64}$/i.test(value) ? value : 'unavailable';
  const scope = 'run=' + diagnosticId(runId) + '; request=' + diagnosticId(requestId);
  const clock = () => {
    try { const value = now(); return Number.isFinite(value) ? value : 0; } catch { return 0; }
  };
  return {
    async track(name, operation) {
      const phase = phases[name];
      if (!phase) throw new Error('Unknown named lookup phase');
      phase.calls += 1;
      const start = clock();
      try {
        const result = await operation();
        if (name === 'settle' || result === true || (name === 'lookup' && result?.ok === true)) phase.completed += 1;
        return result;
      } finally { phase.ms += Math.max(0, clock() - start); }
    },
    recoveryDescription() {
      const scroll = phases.scroll, search = phases.search;
      return '上下滚动查找 ' + scroll.completed + ' 次（尝试 ' + scroll.calls + ' 次）；'
        + (search.completed ? '已在窗口自己的搜索框查询一次' : search.calls
          ? '已尝试窗口搜索，但未取得查询投递回执' : '未尝试窗口搜索');
    },
    finish() {
      if (finished) return;
      finished = true;
      const fields = Object.entries(phases).map(([name, value]) => name + '=' + value.calls
        + '/' + value.completed + '/' + Math.min(2147483647, Math.round(value.ms)) + 'ms');
      try { log('Computer named lookup cost', 'v=1; ' + scope + '; calls/completed/ms; ' + fields.join('; ')); } catch { /* diagnostics cannot change the action result */ }
    },
  };
}

module.exports = { createNamedLookupAudit };
