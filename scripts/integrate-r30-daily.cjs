'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..'), candidate = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r30-daily-integration');
const app = path.join(candidate, 'stage/app'), evidence = path.join(root, '.runtime-cache/r30-daily-integration-20261112/daily-stage-first');
const changes = new Map();
function edit(name, before, after) {
  const target = path.join(app, name);
  if (!changes.has(target)) { const original = fs.readFileSync(target, 'utf8'); changes.set(target, { before: original, after: original.replace(/\r\n/g, '\n') }); }
  const row = changes.get(target); assert.equal(row.after.split(before).length, 2, name + ':' + before.slice(0, 60)); row.after = row.after.replace(before, after);
}
const target = path.join(app, 'ui/r27-daily-ui.js');
changes.set(target, { before: fs.readFileSync(target, 'utf8'), after: fs.readFileSync(path.join(root, 'ui/r27-daily-ui.js'), 'utf8') });
edit('desktop/r27-daily-ipc.js', 'settings:{personaId:pid,enabled:p.enabled,epoch:p.epoch}',
  "settings:{personaId:pid,enabled:p.enabled,epoch:p.epoch,runtimeAuthorized:raw.generation?.runtime_permit===true && raw.generation?.faulted===false}");
edit('desktop/r27-daily-ipc.js', '?{ok:true,eventId:r.eventId,status:r.status}:error();',
  "?{ok:true,eventId:r.eventId,status:r.status,...(['recorded','disabled','unknown'].includes(r.historyStatus)?{historyStatus:r.historyStatus}:{})}:error();");
edit('ui/app.js', "  isVisible: () => document.visibilityState === 'visible' && !state.busy,\n});", `  isVisible: () => document.visibilityState === 'visible' && !state.busy,
  executionState: true,
  onPresented: value => {
    if (value.personaId !== state.personaId || state.busy || document.visibilityState !== 'visible'
        || !/^[a-f0-9]{32}$/.test(value.messageId)) return false;
    if (!$('message-list').querySelector('[data-message-id="' + value.messageId + '"]')) {
      appendMessage('assistant', value.text, Date.now() / 1000, value.messageId, null, [], { scroll: true });
    }
    return true;
  },
});`);
if (!process.argv.includes('--apply')) { console.log(JSON.stringify({ dryRun: true, files: [...changes.keys()] })); process.exit(0); }
fs.mkdirSync(evidence);
for (const [name, row] of changes) {
  const backup = path.join(evidence, path.relative(app, name)); fs.mkdirSync(path.dirname(backup), { recursive: true });
  fs.writeFileSync(backup, row.before, { flag: 'wx' });
  fs.writeFileSync(name, row.before.includes('\r\n') ? row.after.replace(/\r?\n/g, '\r\n') : row.after);
}
console.log(JSON.stringify({ changed: changes.size, paidAuthorizationExpanded: false, newStore: false }));
