'use strict';
const { createLocalAgentAudit } = require('./local-agent-audit-v2.contract');
const uncertain = () => Object.freeze({ state: 'uncertain', resumable: false });

// Pure metadata inspection: no file opens, no restored permit or model action.
function inspectLocalAgentAudit(text, runId) {
  if (typeof text !== 'string' || typeof runId !== 'string' || !/^[a-f0-9]{48}$/.test(runId)
      || !text.endsWith('\n') || !text.length || Buffer.byteLength(text, 'utf8') > 8192) return uncertain();
  const lines = text.slice(0, -1).split('\n');
  if (!lines.length || lines.length > 12) return uncertain();
  try {
    const captured = [];
    const audit = createLocalAgentAudit({ enabled: true, runId, commit: row => { captured.push(row); return true; } });
    for (const line of lines) {
      if (Buffer.byteLength(line + '\n', 'utf8') > 512) return uncertain();
      const row = JSON.parse(line);
      if (!row || typeof row !== 'object' || Array.isArray(row)) return uncertain();
      const fields = row.event === 'stop' ? { reason: row.reason }
        : ['model_settled', 'actual_settlement'].includes(row.event) ? { outcome: row.outcome } : {};
      const expected = audit.append(row.event, fields);
      // Exact serialization rejects duplicate keys, unknown fields and reorderings.
      if (JSON.stringify(expected) !== line) return uncertain();
    }
    const state = audit.status();
    if (state.phase !== 'terminal') return uncertain();
    return Object.freeze({ state: 'terminal_recorded', result: captured[captured.length - 1].result, resumable: false });
  } catch { return uncertain(); }
}
module.exports = { inspectLocalAgentAudit };
