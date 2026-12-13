'use strict';
// Targeted delta on sealed R30's extracted source. Never modifies R30 or user data.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const app = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r31-history-startup/stage/app');
const prior = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r30-daily-integration/stage/app');
assert(!fs.existsSync(path.join(app, '../../manifest.json')), 'R31 is sealed');
const file = path.join(app, 'ui/app.js');
let source = fs.readFileSync(path.join(prior, 'ui/app.js'), 'utf8').replaceAll('R30 · 日常整合修复', 'R31 · 历史加载修复');
function replace(before, after) {
  assert.equal(source.split(before).length, 2, 'exactly one patch target: ' + before.slice(0, 70));
  source = source.replace(before, after);
}
replace('  const ready = Boolean(data?.backendReady ?? data?.ready);', `  const ready = Boolean(data?.backendReady ?? data?.ready);
  state.backendReady = ready;
  if (!ready && !state.historyLoadedScope) {
    $('welcome').hidden = true;
    showHistoryStatus('等待本机服务就绪后读取聊天记录。');
  }`);
replace('    if (current.backendReady) await Promise.all([refreshModelStatus(), refreshPersonas()]);', `    if (current.backendReady) {
      const [, personasReady] = await Promise.all([refreshModelStatus(), refreshPersonas()]);
      if (personasReady) await ensureHistoryLoaded();
    }`);
// Only this function's failure return changes; other callers keep their behavior.
const begin = source.indexOf('async function refreshPersonas()');
const end = source.indexOf("$('open-legacy-default')", begin);
assert(begin > 0 && end > begin);
let personas = source.slice(begin, end);
assert(personas.includes('    if (!result?.ok) return;'));
personas = personas.replace('    if (!result?.ok) return;', `    if (!result?.ok) {
      if (!state.historyLoadedScope) {
        $('welcome').hidden = true;
        showHistoryStatus('角色列表未能读取，稍后自动重试。');
      }
      return false;
    }`).replace('  } catch { /* The backend may still be starting. */ }', `    return true;
  } catch {
    if (!state.historyLoadedScope) {
      $('welcome').hidden = true;
      showHistoryStatus('角色列表未能读取，稍后自动重试。');
    }
    return false;
  }`);
source = source.slice(0, begin) + personas + source.slice(end);
const historyBegin = source.indexOf('async function loadHistory()');
const historyEnd = source.indexOf('function renderMemoryProposal(', historyBegin);
assert(historyBegin > 0 && historyEnd > historyBegin);
source = source.slice(0, historyBegin) + `function historyScope() {
  return JSON.stringify([state.personaId || '', $('chat-mode').value]);
}

function showHistoryStatus(message, retry = false) {
  const status = $('chat-history-status');
  if (!status) return;
  status.hidden = !message;
  $('chat-history-status-text').textContent = message;
  $('chat-history-retry').hidden = !retry;
}

async function ensureHistoryLoaded() {
  const scope = historyScope();
  if (!state.backendReady || state.historyLoadedScope === scope || state.historyErrorScope === scope) return;
  return loadHistory();
}

$('chat-history-retry')?.addEventListener('click', () => {
  if (state.busy || state.chatBurst?.state().count || state.burstSending || state.uploading || state.attachmentDeletions) {
    showToast('请先完成当前发送、上传或处理待发消息，再重新读取记录。');
    return;
  }
  if (state.backendReady === false) { void refreshState(); return; }
  state.historyErrorScope = '';
  void loadHistory();
});

async function loadHistory() {
  if (state.busy || state.chatBurst?.state().count || state.burstSending || state.uploading || state.attachmentDeletions) return;
  if (state.backendReady === false) {
    showHistoryStatus('等待本机服务就绪后读取聊天记录。');
    $('welcome').hidden = true;
    return;
  }
  const scope = historyScope();
  if (state.historyFlight?.scope === scope && state.historyFlight.generation === state.historyGeneration) return state.historyFlight.promise;
  const generation = state.historyGeneration = (state.historyGeneration || 0) + 1;
  const personaId = state.personaId, mode = $('chat-mode').value;
  const flight = { scope, generation, promise: null };
  state.historyFlight = flight;
  flight.promise = (async () => {
    window.whaleChatDelivery?.cancelAll();
    window.whaleR28Daily?.resetMessages();
    window.whaleR29Gallery?.reset();
    window.whaleR28WorkProgress?.clear();
    stopActiveSpeech();
    petExpressionContextId = crypto.randomUUID(); petExpressionRequestId = null;
    if (window.whaleApp.setPetExpressionContext) {
      void window.whaleApp.setPetExpressionContext({ contextId: petExpressionContextId, personaId }).catch(() => {});
    }
    if (state.historyRenderedScope !== scope) {
      renderRelationship(null);
      state.relationSources = [];
      $('message-list').querySelectorAll('.message').forEach(node => node.remove());
      state.historyRenderedScope = scope;
    }
    $('welcome').hidden = true;
    showHistoryStatus('正在读取聊天记录…');
    let result;
    try { result = await window.whaleApp.history(personaId, mode); }
    catch { result = { ok: false, error: '暂时无法读取当前会话，请检查连接后重试。' }; }
    if (generation !== state.historyGeneration || personaId !== state.personaId || mode !== $('chat-mode').value) return;
    if (!result?.ok) {
      state.historyErrorScope = scope;
      const error = result?.error || '暂时无法读取当前会话，请检查连接后重试。';
      $('chat-subtitle').textContent = error;
      showHistoryStatus('聊天记录未加载：' + error, true);
      return;
    }
    $('message-list').querySelectorAll('.message').forEach(node => node.remove());
    state.historyLoadedScope = scope;
    state.historyErrorScope = '';
    showHistoryStatus('');
    const welcome = $('welcome');
    state.relationSources = (result.messages || []).filter(row => row.role === 'user' && row.recalled !== true && /^[a-f0-9]{32}$/.test(row.message_id || '') && !row.attachments?.length && !row.quote).slice(-200);
    renderRelationship(result.relationship);
    if (state.page === 'memory') void window.whaleMemoryPanel?.load();
    welcome.hidden = Boolean(result.messages?.length);
    for (const row of result.messages || []) {
      const historyRow = appendMessage(row.role, row.content, row.ts, row.message_id, row.quote, row.attachments || [], {
        scroll: false, emotion: row.emotion || '', replyParts: row.reply_parts, userParts: row.user_parts,
        memoryNotice: row.memory_notice, webLookup: row.web_lookup, stickerId: row.recalled === true ? null : row.sticker_id,
      });
      if (row.recalled === true) window.whaleMessageInteractions?.recalled(historyRow, chatScope(), row.message_id);
      if (row.role === 'user' && row.reply_missing === true) historyRow.classList.add('reply-missing');
    }
    if (result.messages?.length) $('message-list').scrollTop = $('message-list').scrollHeight;
  })();
  try { return await flight.promise; }
  finally { if (state.historyFlight === flight) state.historyFlight = null; }
}

` + source.slice(historyEnd);
replace('window.whaleApp.onBackendState((next) => updateStatus({ backendReady: next.ready, error: next.error }));', `window.whaleApp.onBackendState((next) => {
  updateStatus({ backendReady: next.ready, error: next.error });
  if (next.ready) void refreshState();
});`);
replace('  await Promise.all([refreshState(), loadHistory(), refreshPreferences()]);', '  await Promise.all([refreshState(), refreshPreferences()]);');
fs.writeFileSync(file, source);
const html = path.join(app, 'ui/index.html');
let markup = fs.readFileSync(path.join(prior, 'ui/index.html'), 'utf8').replaceAll('R30 · 日常整合修复', 'R31 · 历史加载修复');
const target = '          <div id="chat-error" class="inline-error" role="status" hidden></div>';
assert.equal(markup.split(target).length, 2);
markup = markup.replace(target, `          <div id="chat-history-status" class="inline-error" role="status" hidden>
            <span id="chat-history-status-text"></span>
            <button id="chat-history-retry" class="window-button" type="button" hidden>重新读取记录</button>
          </div>
` + target);
fs.writeFileSync(html, markup);
const ipcFile = path.join(app, 'desktop/ipc-chat.js');
let ipc = fs.readFileSync(path.join(prior, 'desktop/ipc-chat.js'), 'utf8');
const before = '    const result = await deps.requestApi(\x60/app/api/history?persona_id=${encodeURIComponent(id)}&mode=${encodeURIComponent(mode)}\x60);';
assert.equal(ipc.split(before).length, 2);
ipc = ipc.replace(before, '    const result = await deps.requestApi(\x60/app/api/history?persona_id=${encodeURIComponent(id)}&mode=${encodeURIComponent(mode)}\x60, { timeoutMs: 15000 });');
fs.writeFileSync(ipcFile, ipc);
console.log(JSON.stringify({ files: ['ui/app.js', 'ui/index.html', 'desktop/ipc-chat.js'], historyTimeoutMs: 15000, schemaOrPrivateDataChanges: false }));
