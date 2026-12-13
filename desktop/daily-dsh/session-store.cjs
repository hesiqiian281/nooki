'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { projectSafeToolResult, projectTool } = require('./acp-public-events.cjs');
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const HISTORY_KEY = /^[a-f0-9]{64}$/;
const validKey = key => typeof key === 'string' && HISTORY_KEY.test(key);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const LIMIT = 4 * 1024 * 1024;
const HANDLE_LIMIT = 250;
const MAX_TURN_EVENTS = 24;
const TOOL_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const TOOL_RESULT_MESSAGE_FIELDS = new Set(['role', 'source', 'toolCallId', 'content', 'isError', 'id']);
const reject = () => { throw Error('dsh_history_unavailable'); };

function processStatus(reason) {
  switch (reason?.kind) {
    case 'completed':
    case 'max-tokens': return 'completed';
    case 'interrupted': return 'cancelled';
    case 'aborted':
    case 'blocked':
    case 'error': return 'failed';
    default: return null;
  }
}

function exact(location, directory = false, limit = LIMIT) {
  const info = fs.lstatSync(location);
  if (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1 || info.size > limit) ||
      fs.realpathSync.native(location).toLowerCase() !== location.toLowerCase()) reject();
  return info;
}

function read(location, limit) {
  const before = exact(location, false, limit);
  const fd = fs.openSync(location, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (before.ino !== stat.ino || before.dev !== stat.dev || before.size !== stat.size || before.mtimeMs !== stat.mtimeMs) reject();
    const bytes = Buffer.alloc(stat.size + 1);
    if (fs.readSync(fd, bytes, 0, bytes.length, 0) !== stat.size || fs.fstatSync(fd).mtimeMs !== stat.mtimeMs) reject();
    return bytes.subarray(0, stat.size);
  } finally { fs.closeSync(fd); }
}

// rc.2 JSONL project's path key (pinned persistence build). The header also
// must match the exact absolute cwd; this lossy directory key is not identity.
function projectKey(cwd) {
  const readable = cwd.replace(/[/:\\]+/g, '-').replace(/[^A-Za-z0-9._-]/g,
    ch => '~' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0'));
  return '--' + (readable.replace(/^-+/, '') || 'root').slice(0, 251) + '--';
}

function hideToolResult(tool) {
  if (!tool || tool.resultHidden) return;
  tool.resultHidden = true;
  const event = tool.events[tool.index];
  if (event.resultText !== undefined) {
    tool.events[tool.index] = projectTool(tool.ordinal, event.status, tool.name, 'other');
  }
}

function projectNativeToolResult(item, tool) {
  const { message, step } = item.data;
  if (tool.resultHidden || item.surfaceOp !== 'append' || !Number.isSafeInteger(step) || step < 0 ||
      Object.keys(item.data).length !== 3 || Object.keys(message).some(key => !TOOL_RESULT_MESSAGE_FIELDS.has(key)) ||
      step !== tool.step || message.role !== 'tool' || message.source?.kind !== 'tool' ||
      message.source.callId !== message.toolCallId || Object.keys(message.source).length !== 2 ||
      message.isError !== false || !Array.isArray(message.content) || message.content.length !== 1) return undefined;
  return projectSafeToolResult(tool.name, [{ type: 'content', content: message.content[0] }]);
}

function artifact(folder, sessionId, showFixtureResults = false) {
  if (!UUID.test(sessionId || '')) reject();
  const cwd = path.join(folder, 'work');
  const store = path.join(folder, 'sessions');
  const project = path.join(store, projectKey(cwd));
  const leaf = path.join(project, sessionId);
  for (const dir of [folder, cwd, store, project, leaf]) exact(dir, true);
  // DSH searches its persistence root. Require exactly the selected log so
  // a secondary generation, forwarded directory or other session cannot load.
  for (const [dir, name] of [[store, path.basename(project)], [project, sessionId], [leaf, 'session.v4.jsonl']]) {
    const entries = fs.readdirSync(dir);
    if (entries.length !== 1 || entries[0] !== name) reject();
  }
  const bytes = read(path.join(leaf, 'session.v4.jsonl'), LIMIT);
  const lines = new TextDecoder('utf-8', { fatal: true }).decode(bytes).split('\n');
  if (lines.pop() !== '' || lines.length > 10000) reject();
  const header = JSON.parse(lines.shift());
  if (header?.type !== 'session' || header.version !== 4 || header.id !== sessionId || header.cwd !== cwd ||
      header.origin !== undefined || header.parentSession !== undefined || header.delegationDepth !== 0) reject();
  const inbox = { 'next-turn': 0, 'next-step': 0 };
  const messages = [];
  const toolBySeq = new Map(), toolByCall = new Map(), seenResultIds = new Map();
  let active = null, process = null, seq = -1, limited = false;
  for (const line of lines) {
    const item = JSON.parse(line);
    if (typeof item?.type !== 'string' || item.seq !== seq + 1) reject();
    seq = item.seq;
    const sources = Array.isArray(item.sourceEventSeqs) ? item.sourceEventSeqs : [];
    if (showFixtureResults && item.surfaceOp?.op === 'replace') {
      // rc.2 replacement records cite every shadowed surface event, including results from earlier turns.
      for (const source of sources) hideToolResult(toolBySeq.get(source));
      hideToolResult(toolBySeq.get(item.surfaceOp.startSeq));
      hideToolResult(toolBySeq.get(item.surfaceOp.endSeq));
    }
    if (item.type === 'turn/start') {
      if (active !== null || !Number.isSafeInteger(item.data?.turn)) reject();
      active = item.data.turn;
      process = { user: null, seenUsers: 0, events: [], tools: new Map(), ambiguous: false };
    }
    if (item.type === 'tool/call' && Number.isSafeInteger(item.data?.turn) && typeof item.data.callId === 'string' &&
        TOOL_ID.test(item.data.callId)) {
      const { turn, callId, name, step } = item.data;
      const binding = turn + '/' + callId;
      const earlier = toolByCall.get(binding);
      hideToolResult(earlier);
      const reusedId = showFixtureResults && seenResultIds.has(callId);
      if (reusedId) hideToolResult(seenResultIds.get(callId));
      else if (showFixtureResults) seenResultIds.set(callId, null);
      if (process && turn === active && process.seenUsers === 1 && !process.tools.has(callId) &&
          process.events.length < MAX_TURN_EVENTS) {
        const ordinal = 'tool-' + (process.tools.size + 1);
        const tool = { index: process.events.length, events: process.events, seq, name, step, ordinal,
          finished: false, resultHidden: !!earlier || reusedId };
        process.tools.set(callId, tool);
        // rc.2's public ACP conversion gives every durable DSH call the generic kind.
        process.events.push(projectTool(ordinal, 'in_progress', name, 'other'));
        if (showFixtureResults) {
          toolBySeq.set(seq, tool);
          toolByCall.set(binding, tool);
          if (!reusedId) seenResultIds.set(callId, tool);
        }
      }
    }
    if (item.type === 'tool/result' && typeof item.data?.message?.toolCallId === 'string') {
      const { turn, message: { toolCallId, isError } } = item.data;
      const tool = turn === active ? process?.tools.get(toolCallId) : undefined;
      if (tool && !tool.finished && sources.length === 1 && sources[0] === tool.seq &&
          (isError === undefined || typeof isError === 'boolean')) {
        tool.finished = true;
        const resultText = showFixtureResults ? projectNativeToolResult(item, tool) : undefined;
        tool.events[tool.index] = projectTool(tool.ordinal, isError === true ? 'failed' : 'completed',
          tool.name, 'other', resultText);
        if (showFixtureResults) toolBySeq.set(seq, tool);
      } else if (showFixtureResults) {
        if (Number.isSafeInteger(turn) && TOOL_ID.test(toolCallId)) hideToolResult(toolByCall.get(turn + '/' + toolCallId));
        for (const source of sources) hideToolResult(toolBySeq.get(source));
      }
    }
    if (item.type === 'turn/end') {
      if (active === null || item.data?.turn !== active) reject();
      const status = processStatus(item.data.reason);
      if (item.data.reason?.kind !== 'completed') {
        for (const tool of process.tools.values()) hideToolResult(tool);
      }
      if (status && process?.user && process.seenUsers === 1 && !process.ambiguous &&
          (process.events.length || status !== 'completed')) {
        process.user.process = { status, events: process.events };
      }
      active = null;
      process = null;
    }
    if (item.type === 'agent/inbox/spliced') {
      const { target, start, inserted, removedCount = 0 } = item.data ?? {};
      if (!Object.hasOwn(inbox, target) || !Number.isSafeInteger(start) || start < 0 || start > inbox[target] ||
          !Array.isArray(inserted) || !Number.isSafeInteger(removedCount) || removedCount < 0 || start + removedCount > inbox[target]) reject();
      inbox[target] += inserted.length - removedCount;
    }
    const user = item.type === 'user/message' && item.data?.role === 'user' && item.data?.source?.kind === 'user';
    const assistant = item.type === 'assistant/message' && item.data?.message?.role === 'assistant' && item.data?.message?.source?.kind === 'model';
    if (!user && !assistant) continue;
    const content = user ? item.data.content : item.data.message.content;
    if (!Array.isArray(content)) reject();
    if (process && user) process.seenUsers++;
    if (process && assistant && item.data.turn !== active) process.ambiguous = true;
    // Message text excludes reasoning and raw tool payloads.
    const text = content.filter(row => row?.type === 'text' && typeof row.text === 'string').map(row => row.text).join('');
    if (!text) continue;
    if (text.length > 9600) limited = true;
    const row = { role: user ? 'user' : 'assistant', text: text.slice(0, 9600) };
    if (process && user && process.seenUsers === 1) process.user = row;
    messages.push(row);
    if (messages.length > 40) { messages.shift(); limited = true; }
  }
  if (active !== null || Object.values(inbox).some(Boolean)) reject();
  return { digest: sha(bytes), messages, limited };
}

function createSessionStore(root, { hidden = false, fixtureScopeKey = null } = {}) {
  const base = path.join(root, hidden ? 'synthetic-conversations' : 'conversations');
  function ensure() {
    exact(root, true);
    try { fs.mkdirSync(base); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    exact(base, true);
  }
  function manifest(folder) {
    exact(folder, true);
    const row = JSON.parse(read(path.join(folder, 'recoverable.json'), 4096));
    if (row?.schema !== 1 || row.slot !== path.basename(folder) || !UUID.test(row.id || '') ||
        !validKey(row.key) || !/^[a-f0-9]{64}$/.test(row.digest || '') ||
        !Number.isSafeInteger(row.closedAt)) reject();
    return row;
  }
  function list(key) {
    if (!validKey(key)) return [];
    try {
      exact(base, true);
      const result = [];
      const dir = fs.opendirSync(base);
      try {
        for (let n = 0; n < HANDLE_LIMIT; n++) {
          const entry = dir.readSync();
          if (!entry) break;
          if (!entry.isDirectory() || !UUID.test(entry.name)) continue;
          try { const row = manifest(path.join(base, entry.name)); if (row.key === key) result.push({ slot: row.slot, closedAt: row.closedAt }); }
          catch { /* Failed or in-progress slots are retained but not offered. */ }
        }
      } finally { dir.closeSync(); }
      return result.sort((a, b) => b.closedAt - a.closedAt).slice(0, 25);
    } catch { return []; }
  }
  function sidebar(key, active) {
    if (!validKey(key)) return [];
    const closed = list(key);
    const selected = active?.selected;
    if (!selected || selected.key !== key || !UUID.test(active.id || '') || !UUID.test(selected.token || '') ||
        (selected.id !== null && selected.id !== active.id) || selected.folder !== path.join(base, selected.token) ||
        closed.some(row => row.slot === selected.token)) return closed;
    // The controller supplies only an acknowledged, owned live session. Its
    // claim remains unavailable for offline inspection until clean close.
    return [{ slot: selected.token, status: 'active' }, ...closed].slice(0, 25);
  }
  function verified(key, slot) {
    if (typeof slot !== 'string' || !UUID.test(slot)) reject();
    exact(base, true);
    const folder = path.join(base, slot);
    const prior = manifest(folder);
    if (prior.key !== key) reject();
    const saved = artifact(folder, prior.id, key === fixtureScopeKey);
    if (saved.digest !== prior.digest) reject();
    return { prior, saved };
  }
  function inspect(key, slot) {
    const { prior, saved } = verified(key, slot);
    return { id: prior.id, messages: saved.messages, limited: saved.limited };
  }
  function begin(key, slot, runId) {
    ensure();
    if (slot !== null && (typeof slot !== 'string' || !UUID.test(slot))) reject();
    const token = slot ?? randomUUID();
    const folder = path.join(base, token), cwd = path.join(folder, 'work');
    if (slot === null) {
      fs.mkdirSync(folder);
      exact(folder, true);
      fs.mkdirSync(cwd);
      fs.mkdirSync(path.join(folder, 'sessions'));
      return { token, folder, cwd, id: null, messages: [], limited: false, key };
    }
    const { prior, saved } = verified(key, token);
    // Claim before spawning. A failed or unknown cleanup deliberately leaves
    // this session unlisted; no auto retry or rollback.
    const claim = path.join(folder, 'attempt-' + runId + '.json');
    if (fs.existsSync(claim)) reject();
    fs.renameSync(path.join(folder, 'recoverable.json'), claim);
    if (artifact(folder, prior.id).digest !== prior.digest) reject();
    return { token, folder, cwd, id: prior.id, messages: saved.messages, limited: saved.limited, key };
  }
  function finish(selected, id, receipt) {
    if (!receipt?.cleanupConfirmed || !receipt.sessionClosed || !UUID.test(id || '') || selected.id && selected.id !== id) reject();
    const material = artifact(selected.folder, id);
    const row = { schema: 1, slot: selected.token, id, key: selected.key, digest: material.digest, closedAt: Date.now() };
    const file = path.join(selected.folder, 'recoverable.json');
    // Refuse any unexpected file. Interrupted writes fail closed on next launch.
    fs.writeFileSync(file, JSON.stringify(row) + '\n', { flag: 'wx', flush: true });
  }
  return { list, sidebar, inspect, begin, finish };
}

module.exports = { createSessionStore, projectKey, UUID };
