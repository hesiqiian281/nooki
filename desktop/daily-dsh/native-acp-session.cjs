'use strict';

const path = require('node:path');
const { projectAcpUpdate, projectLifecycleReceipt, projectTool, projectToolCategory } = require('./acp-public-events.cjs');
const { formatToolConsent } = require('./tool-consent.cjs');

const SESSION_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const TOOL_ID = /^[a-zA-Z0-9._:-]{1,128}$/;
const TITLE = /^[a-zA-Z0-9._:-]{1,96}$/;
const PROFILE_ID = /^[a-z][a-z0-9-]{0,47}$/;
const PROFILE_FINGERPRINT = /^[a-f0-9]{64}$/;
const HOST_PLUGIN_PHASES = new Set([null, 'pending', 'loading', 'active', 'failed', 'unloading']);
const HOST_PLUGIN_MODULE = /^@deepseek-ai\/(?:cordis-plugin-timer|dsh-[a-z0-9-]{1,63})$/;
const STOP = new Set(['end_turn', 'max_tokens', 'max_turn_requests', 'refusal', 'cancelled']);
const TOOL_START = new Set(['pending', 'in_progress']);
const TOOL_TERMINAL = new Set(['completed', 'failed']);
const MAX_RESULT_CALLS = 256;
const MAX_FRAME = 131072;
const MAX_STDOUT = 4194304;
const MAX_STDERR = 524288;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const bounded = (value, limit) => typeof value === 'string' && value.length <= limit && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value);
const peerId = value => Number.isSafeInteger(value) && value >= 0 ||
  (bounded(value, 128) && value.length > 0);
const rpcError = code => new Error(code);
const denyTool = () => false;

function projectHostPluginStatus(raw) {
  if (!Array.isArray(raw) || raw.length > 20) return null;
  const entries = [];
  const ids = new Set();
  for (const row of raw) {
    if (!record(row) || Object.keys(row).length !== 4 || typeof row.entryId !== 'string' || !PROFILE_ID.test(row.entryId) ||
        ids.has(row.entryId) || typeof row.moduleName !== 'string' || !HOST_PLUGIN_MODULE.test(row.moduleName) ||
        typeof row.enabled !== 'boolean' || !HOST_PLUGIN_PHASES.has(row.fiberPhase)) return null;
    ids.add(row.entryId);
    entries.push(Object.freeze({
      entryId: row.entryId, moduleName: row.moduleName, enabled: row.enabled, fiberPhase: row.fiberPhase,
    }));
  }
  return Object.freeze(entries);
}

function projectConfigOptions(raw, provider = null) {
  if (!Array.isArray(raw) || raw.length > 8) throw rpcError('dsh_invalid_config_options');
  const result = [];
  const ids = new Set();
  for (const item of raw) {
    if (!record(item)) throw rpcError('dsh_invalid_config_options');
    if (item.id !== 'model' && item.id !== 'reasoning_effort') continue;
    if (ids.has(item.id) || item.type !== 'select' || !bounded(item.currentValue, 512) ||
        !Array.isArray(item.options) || item.options.length > 64) throw rpcError('dsh_invalid_config_options');
    ids.add(item.id);
    const values = new Set();
    const choices = [];
    const add = (choice, group) => {
      if (choices.length >= 128 || !record(choice) || !bounded(choice.value, 512) || !bounded(choice.name, 128) ||
          !choice.name.length || values.has(choice.value)) throw rpcError('dsh_invalid_model_option');
      if (item.id === 'model' && provider) {
        let selection;
        try { selection = JSON.parse(choice.value); } catch { throw rpcError('dsh_unbound_model_route'); }
        if (!Array.isArray(selection) || selection.length !== 2 || selection[0] !== provider ||
            typeof selection[1] !== 'string' || !selection[1]) throw rpcError('dsh_unbound_model_route');
      }
      values.add(choice.value);
      choices.push(Object.freeze({ value: choice.value, name: choice.name, ...(group ? { group } : {}) }));
    };
    for (const entry of item.options) {
      if (record(entry) && Array.isArray(entry.options)) {
        if (!bounded(entry.name, 128)) throw rpcError('dsh_invalid_model_group');
        for (const choice of entry.options) add(choice, entry.name);
      } else add(entry);
    }
    if (!values.has(item.currentValue)) throw rpcError('dsh_invalid_model_selection');
    result.push(Object.freeze({
      id: item.id, name: item.id === 'model' ? '模型' : '思考档位', category: item.id === 'model' ? 'model' : 'thought_level',
      type: 'select', currentValue: item.currentValue, options: Object.freeze(choices),
    }));
  }
  return Object.freeze(result);
}

function waitFor(promise, limit) {
  let timer;
  return Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve(null), limit); })])
    .finally(() => clearTimeout(timer));
}

// One isolated process and session. Only main-process callbacks can grant a
// bound permission; UI config changes are limited to the exact advertised choices.
function createNativeAcpSession({ spawn, cwd, allowTool = denyTool, approve = async () => false,
  onUpdate = () => {}, onState = () => {}, onLifecycle = () => {}, onDiagnostic = () => {},
  fixtureActivity = false, auditNonce = null, timeoutMs = 12000, personalProfile = null, officialAudit = false,
  resumeId = null, onPromptAccepted = () => {}, allowFixtureResult = false }) {
  if (resumeId !== null && (typeof resumeId !== 'string' || !SESSION_ID.test(resumeId))) throw rpcError('dsh_session_id_invalid');
  if (!path.isAbsolute(cwd || '') || [spawn, allowTool, approve, onUpdate, onState, onLifecycle, onDiagnostic, onPromptAccepted].some(fn => typeof fn !== 'function') ||
      (auditNonce !== null && (typeof auditNonce !== 'string' || !/^[a-f0-9]{32}$/.test(auditNonce))) ||
      typeof allowFixtureResult !== 'boolean' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120000 ||
      (personalProfile !== null && (!auditNonce || !record(personalProfile) ||
        typeof personalProfile.profile !== 'string' || !PROFILE_ID.test(personalProfile.profile) ||
        typeof personalProfile.fingerprint !== 'string' || !PROFILE_FINGERPRINT.test(personalProfile.fingerprint) ||
        (personalProfile.provider !== undefined && !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(personalProfile.provider))))) {
    throw rpcError('dsh_client_settings_invalid');
  }
  const personal = personalProfile && Object.freeze({
    profile: personalProfile.profile, fingerprint: personalProfile.fingerprint, provider: personalProfile.provider,
  });

  let child, exited, resolveExit, outcome, forced = false;
  let phase = 'idle', activeOperation, closePromise, sessionId = null, failure = null, serial = 0;
  let closing = false, currentTurn, approval, configOptions = Object.freeze([]);
  const pending = new Map(), seenPermissions = new Set();
  // Remember previously seen IDs and retain the owner of any displayed result.
  // Saturation leaves subsequent calls at status-only rather than evicting owners.
  const resultCalls = new Map();
  const eof = { stdout: false, stderr: false };
  const audit = { ready: null, closed: null, diagnostics: 0 };
  let resolveReady;
  const ready = new Promise(resolve => { resolveReady = resolve; });
  const snapshot = () => Object.freeze({
    phase, active: phase === 'active' && !failure && !closing, busy: !!activeOperation, sessionId,
    configOptions, hostPluginStatus: phase === 'active' && !failure && !closing ? audit.ready?.hostPluginStatus ?? null : null,
    ...(failure ? { error: failure } : {}),
  });
  const publish = () => { try { onState(snapshot()); } catch { /* UI delivery is not a grant. */ } };
  const update = (row, binding) => { if (row) try { onUpdate(row, binding); } catch { /* Keep the transport owned. */ } };
  const trace = row => { try { onLifecycle(row); } catch { /* Evidence cannot grant authority. */ } };

  function revokeToolResult(callId) {
    const exposed = resultCalls.get(callId);
    if (!exposed) return;
    resultCalls.set(callId, null);
    const { row, binding } = exposed;
    const bound = currentTurn?.requestId === binding.requestId ? binding : Object.freeze({ ...binding, resultRevoked: true });
    update(row, bound);
  }

  function revokeTurnResults(turn) {
    for (const callId of turn.tools.keys()) {
      if (resultCalls.get(callId)?.binding.requestId === turn.requestId) revokeToolResult(callId);
    }
  }

  function fail(code) {
    if (!failure) failure = code;
    phase = 'failed';
    resolveReady(null);
    approval?.controller.abort();
    approval = null;
    for (const job of pending.values()) {
      clearTimeout(job.timer);
      job.reject(rpcError(failure));
    }
    pending.clear();
    if (child?.stdin && !child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end();
    publish();
  }

  function workerAudit(line) {
    if (!auditNonce || !line.startsWith('{')) return;
    const frame = JSON.parse(line);
    if (!['ready', 'closed', 'diagnostic', 'fixture_activity'].includes(frame?.type)) return;
    if (frame.nonce !== auditNonce || frame.pid !== child.pid || frame.ppid !== process.pid) {
      throw rpcError('dsh_worker_identity_mismatch');
    }
    if (frame.type === 'diagnostic') {
      audit.diagnostics++;
      if (audit.diagnostics > 32) throw rpcError('dsh_worker_diagnostic_limit');
      onDiagnostic(frame);
      return;
    }
    if (personal ? frame.mode !== 'personal' || frame.nativeNamedProfile !== personal.profile ||
        frame.profileFingerprint !== personal.fingerprint : frame.mode === 'personal') {
      throw rpcError('dsh_worker_profile_mismatch');
    }
    if (frame.type === 'fixture_activity') {
      if (!fixtureActivity || !audit.ready || !currentTurn || frame.activity !== 'model_waiting' ||
          frame.sessionId !== sessionId) throw rpcError('dsh_fixture_activity_unbound');
      trace({ type: 'model_waiting', sessionId, requestId: currentTurn.requestId });
      return;
    }
    if (frame.type === 'ready') {
      if (audit.ready || audit.closed || frame.version !== '0.2.1-rc.2') throw rpcError('dsh_worker_ready_invalid');
      if (!personal && (frame.nativeNamedProfile !== 'whale-workbench' ||
          frame.provider !== 'whale-offline' || frame.tool !== 'whale_fixture_probe' ||
          !Array.isArray(frame.models) || frame.models.length !== 2 ||
          !frame.models.includes('fixture-fast') || !frame.models.includes('fixture-careful'))) {
        throw rpcError('dsh_worker_ready_invalid');
      }
      const selection = personal ? { mode: 'personal', profileFingerprint: personal.fingerprint }
        : { provider: frame.provider, models: [...frame.models], tool: frame.tool };
      const hostPluginStatus = projectHostPluginStatus(frame.hostPluginStatus);
      audit.ready = Object.freeze({ version: frame.version, nativeNamedProfile: frame.nativeNamedProfile,
        ...selection, pid: frame.pid, ppid: frame.ppid, ...(hostPluginStatus ? { hostPluginStatus } : {}) });
      resolveReady(audit.ready);
      return;
    }
    if (audit.closed) throw rpcError('dsh_worker_close_duplicate');
    const counts = {};
    const names = ['network', 'listen', 'child', 'syntheticModel', 'syntheticTool', 'created', 'disposed'];
    if (officialAudit) names.push('credentialReads', 'officialRequests', 'simulatedRequests');
    if (fixtureActivity) names.push('fixtureDelayStarted', 'fixtureDelayAborted', 'fixtureDelayCompleted');
    for (const name of names) {
      const value = frame.counts?.[name];
      if (!Number.isSafeInteger(value) || value < 0) throw rpcError('dsh_worker_counts_invalid');
      counts[name] = value;
    }
    const nativeHandles = frame.nativeScope?.ownedNativeHandlesRemaining;
    const nativeCloseFailures = frame.nativeScope?.nativeCloseFailures;
    const reason = ['stdio_eof', 'deadline', 'startup_failed', 'acp_app_exit'].includes(frame.reason)
      ? frame.reason : 'unconfirmed';
    audit.closed = Object.freeze({ reason,
      ownerDisposed: frame.ownerDisposed === true, counts: Object.freeze(counts),
      nativeHandles: Number.isSafeInteger(nativeHandles) ? nativeHandles : null,
      nativeCloseFailures: Number.isSafeInteger(nativeCloseFailures) ? nativeCloseFailures : null,
      pid: frame.pid, ppid: frame.ppid });
    if (reason === 'deadline') fail('dsh_worker_deadline');
  }

  function write(frame) {
    if (failure || !child || child.stdin.destroyed || child.stdin.writableEnded || outcome) throw rpcError('dsh_transport_unavailable');
    const line = JSON.stringify(frame) + '\n';
    if (Buffer.byteLength(line) > MAX_FRAME) throw rpcError('dsh_frame_too_large');
    child.stdin.write(line, error => { if (error) fail('dsh_stdin_error'); });
  }

  function call(method, params, limit = timeoutMs) {
    return new Promise((resolve, reject) => {
      const id = ++serial;
      const timer = setTimeout(() => fail('dsh_rpc_timeout'), limit);
      pending.set(id, { method, resolve, reject, timer });
      if (method === 'session/prompt') currentTurn.requestId = id;
      try {
        write({ jsonrpc: '2.0', id, method, params });
        if (method === 'session/prompt') trace({ type: 'prompt_sent', sessionId, requestId: id });
      }
      catch {
        clearTimeout(timer);
        pending.delete(id);
        reject(rpcError('dsh_write_failed'));
        fail('dsh_write_failed');
      }
    });
  }

  function reply(id, optionId, context) {
    try {
      write({ jsonrpc: '2.0', id, result: {
        outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' },
      } });
      if (context) trace({ type: 'permission_reply', requestId: id, sessionId, toolCallId: context.toolCallId,
        outcome: optionId ?? 'cancelled' });
    } catch { fail('dsh_permission_reply_failed'); }
  }

  function revokePermission(context) {
    if (!context || approval !== context) return false;
    approval = null;
    context.controller.abort();
    return true;
  }

  function settlePermission(context, optionId) {
    if (revokePermission(context) && !failure) reply(context.id, optionId, context);
  }

  function handlePermission(id, params) {
    if (!peerId(id) || seenPermissions.size >= 128 || seenPermissions.has(id)) throw rpcError('dsh_permission_id_invalid');
    seenPermissions.add(id);
    const toolCallId = params?.toolCall?.toolCallId;
    const turn = currentTurn;
    if (!turn || turn.cancelled || closing || params?.sessionId !== sessionId || !bounded(toolCallId, 128) ||
        (personal && (!record(params.toolCall) || Object.keys(params.toolCall).length !== 1)) ||
        !Array.isArray(params.options) || params.options.length !== 2 ||
        !params.options.some(option => option?.optionId === 'allow-once' && option.kind === 'allow_once') ||
        !params.options.some(option => option?.optionId === 'reject-once' && option.kind === 'reject_once')) {
      reply(id, null);
      return;
    }
    const tool = turn.tools.get(toolCallId);
    if (tool && allowTool === denyTool) {
      tool.previewEligible = false;
      if (resultCalls.get(toolCallId)?.binding.requestId === turn.requestId) revokeToolResult(toolCallId);
    }
    if (allowTool === denyTool || !tool || tool.finished || tool.permissionRequested || approval) {
      reply(id, 'reject-once');
      return;
    }
    tool.permissionRequested = true;
    const argumentsJson = personal ? formatToolConsent(tool.input) : undefined;
    let allowed = false;
    try {
      allowed = !!tool.title && argumentsJson !== null &&
        allowTool({ title: tool.title, input: tool.input, toolCallId, sessionId }) === true;
    } catch { /* No decision can be inferred. */ }
    if (!allowed) {
      reply(id, 'reject-once');
      return;
    }

    const context = { id, toolCallId, turn, controller: new AbortController() };
    approval = context;
    const timer = setTimeout(() => settlePermission(context, null), Math.min(timeoutMs, personal ? 60000 : 15000));
    void Promise.resolve().then(() => approve(Object.freeze({ title: tool.title, requestId: id, toolCallId, sessionId,
      ...(personal ? { argumentsJson } : {}) }),
      { signal: context.controller.signal })).then(answer => {
      if (approval !== context || context.controller.signal.aborted) return;
      if (currentTurn !== turn || turn.cancelled || closing || tool.finished) settlePermission(context, null);
      else settlePermission(context, answer === true ? 'allow-once' : answer === false ? 'reject-once' : null);
    }, () => settlePermission(context, null)).finally(() => clearTimeout(timer));
    context.controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  }

  function receive(frame) {
    if (failure) return;
    if (!record(frame) || frame.jsonrpc !== '2.0') throw rpcError('dsh_invalid_frame');
    if (Object.hasOwn(frame, 'method')) {
      const { method, id, params } = frame;
      if (Object.hasOwn(frame, 'id')) {
        if (method !== 'session/request_permission' || !record(params) || Object.hasOwn(frame, 'result') ||
            Object.hasOwn(frame, 'error')) throw rpcError('dsh_unexpected_peer_request');
        handlePermission(id, params);
        return;
      }
      if (method !== 'session/update' || !sessionId || params?.sessionId !== sessionId || !record(params.update) ||
          Object.keys(frame).length !== 3 || Object.keys(params).length !== 2) throw rpcError('dsh_unbound_update');
      const row = params.update;
      if (row.sessionUpdate === 'config_option_update') {
        configOptions = projectConfigOptions(row.configOptions, personal?.provider);
        publish();
      }
      const turn = currentTurn;
      const callId = row.toolCallId;
      const terminal = row.sessionUpdate === 'tool_call_update' && TOOL_TERMINAL.has(row.status);
      const exposed = row.sessionUpdate === 'tool_call_update' && resultCalls.get(callId);
      if (exposed && (Object.hasOwn(row, 'content') || Object.hasOwn(row, 'rawOutput') ||
          (terminal && row.status !== exposed.row.status))) {
        revokeToolResult(callId);
        return;
      }
      if (turn && !turn.cancelled && row.sessionUpdate === 'tool_call' && typeof callId === 'string' && TOOL_ID.test(callId)) {
        if (turn.tools.size >= 32 || turn.tools.has(callId)) throw rpcError('dsh_tool_ids_invalid');
        if (resultCalls.get(callId)) revokeToolResult(callId);
        const freshResultId = allowFixtureResult && !resultCalls.has(callId) && resultCalls.size < MAX_RESULT_CALLS;
        if (freshResultId) resultCalls.set(callId, null);
        turn.tools.set(callId, { title: typeof row.title === 'string' && TITLE.test(row.title) ? row.title : '',
          category: projectToolCategory(row.kind), ordinal: 'tool-' + (turn.tools.size + 1),
          ...(allowTool === denyTool ? {} : { input: row.rawInput }), permissionRequested: false, finished: false,
          previewEligible: freshResultId && TOOL_START.has(row.status) });
      }
      const displayedTool = turn?.tools.get(callId);
      const wasFinished = displayedTool?.finished === true;
      if (terminal && displayedTool) displayedTool.finished = true;
      if (turn && !wasFinished && (!turn.cancelled || terminal)) {
        const binding = Object.freeze({ sessionId, requestId: turn.requestId });
        const previewAllowed = displayedTool?.previewEligible === true && !turn.cancelled && !closing &&
          pending.has(turn.requestId) && approval?.toolCallId !== callId;
        const projected = projectAcpUpdate(frame, sessionId, displayedTool, previewAllowed);
        if (projected?.resultText) {
          resultCalls.set(callId, { row: projectTool(displayedTool.ordinal, projected.status, displayedTool.title, displayedTool.category),
            binding });
        }
        update(projected, binding);
      }
      if (turn && terminal && approval?.toolCallId === callId) settlePermission(approval, null);
      return;
    }
    const job = Number.isSafeInteger(frame.id) && pending.get(frame.id);
    if (!job || Object.hasOwn(frame, 'result') === Object.hasOwn(frame, 'error')) throw rpcError('dsh_unknown_reply');
    if (Object.hasOwn(frame, 'error') && !record(frame.error)) throw rpcError('dsh_invalid_peer_error');
    // The JSONL stream may deliver a session-open response and its first
    // queued notification in one read. Bind before processing the next frame.
    if (Object.hasOwn(frame, 'result') && job.method === 'session/new') {
      if (sessionId || typeof frame.result?.sessionId !== 'string' || !SESSION_ID.test(frame.result.sessionId)) {
        throw rpcError('dsh_session_id_invalid');
      }
      sessionId = frame.result.sessionId;
      configOptions = projectConfigOptions(frame.result.configOptions, personal?.provider);
    }
    if (Object.hasOwn(frame, 'result') && job.method === 'session/resume') {
      if (sessionId || !record(frame.result) || Object.keys(frame.result).length !== 1 ||
          !Object.hasOwn(frame.result, 'configOptions')) throw rpcError('dsh_resume_reply_invalid');
      configOptions = projectConfigOptions(frame.result.configOptions, personal?.provider);
      sessionId = resumeId;
    }
    pending.delete(frame.id);
    clearTimeout(job.timer);
    if (Object.hasOwn(frame, 'result')) {
      if (job.method === 'session/close' && record(frame.result) && !Object.keys(frame.result).length) {
        trace({ type: 'close_confirmed', sessionId, requestId: frame.id });
      }
      job.resolve(frame.result);
    } else job.reject(rpcError(job.method === 'session/new' ? 'dsh_session_new_rejected' :
      job.method === 'session/resume' ? 'dsh_session_resume_rejected' : 'dsh_request_failed'));
  }

  function read(stream, name) {
    let buffer = '', bytes = 0;
    stream.setEncoding('utf8');
    stream.on('error', () => fail('dsh_pipe_error'));
    stream.on('data', chunk => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > (name === 'stdout' ? MAX_STDOUT : MAX_STDERR)) { fail('dsh_output_limit'); return; }
      if (name === 'stderr' && !auditNonce) return;
      buffer += chunk;
      let end;
      while ((!failure || name === 'stderr') && (end = buffer.indexOf('\n')) !== -1) {
        const row = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!row.trim()) continue;
        if (Buffer.byteLength(row) > MAX_FRAME) { fail('dsh_frame_too_large'); return; }
        try {
          if (name === 'stdout') receive(JSON.parse(row));
          else workerAudit(row);
        } catch (error) {
          fail(typeof error?.message === 'string' && /^dsh_[a-z_]+$/.test(error.message) ? error.message : 'dsh_invalid_frame');
          return;
        }
      }
      if (Buffer.byteLength(buffer) > MAX_FRAME) fail('dsh_frame_too_large');
    });
    stream.on('end', () => {
      eof[name] = true;
      if (buffer.trim()) fail('dsh_partial_frame');
    });
  }

  function exclusive(operation) {
    if (activeOperation || closing) return Promise.reject(rpcError('dsh_session_busy'));
    activeOperation = Promise.resolve().then(operation).finally(() => { activeOperation = null; publish(); });
    publish();
    return activeOperation;
  }

  function start() {
    if (phase !== 'idle') return Promise.reject(rpcError('dsh_already_started'));
    phase = 'starting';
    return exclusive(async () => {
      try {
        child = spawn();
        if (!child?.stdin || !child.stdout || !child.stderr) throw rpcError('dsh_spawn_contract_invalid');
        exited = new Promise(resolve => { resolveExit = resolve; });
        child.once('error', () => fail('dsh_spawn_failed'));
        child.once('close', (code, signal) => {
          outcome = { code, signal };
          if (!closing || pending.size > 0 || code !== 0 || signal) fail('dsh_process_exited');
          resolveExit(outcome);
        });
        child.stdin.on('error', () => fail('dsh_stdin_error'));
        read(child.stdout, 'stdout');
        read(child.stderr, 'stderr');
        if (auditNonce && !await waitFor(ready, timeoutMs)) throw rpcError('dsh_worker_ready_unconfirmed');
        const initialized = await call('initialize', {
          protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'whale-r47-managed-acp', version: '1' },
        });
        if (initialized?.protocolVersion !== 1 || !record(initialized.agentCapabilities?.sessionCapabilities?.close) ||
            !Array.isArray(initialized.authMethods) || initialized.authMethods.length) throw rpcError('dsh_initialize_invalid');
        update(projectLifecycleReceipt('initialize'));
        if (closing) throw rpcError('dsh_start_cancelled');
        const method = resumeId ? 'session/resume' : 'session/new';
        await call(method, { cwd, mcpServers: [], ...(resumeId ? { sessionId: resumeId } : {}) });
        if (failure || closing) throw rpcError(failure || 'dsh_start_cancelled');
        phase = 'active';
        trace({ type: resumeId ? 'session_resumed' : 'session_created', sessionId });
        update(projectLifecycleReceipt(method));
      } catch (error) {
        fail(typeof error?.message === 'string' && /^dsh_[a-z_]+$/.test(error.message) ? error.message : 'dsh_start_failed');
        throw rpcError(failure);
      }
    }).then(snapshot);
  }

  function requireActive() {
    if (phase !== 'active' || closing || !sessionId || failure) throw rpcError('dsh_session_unavailable');
  }

  function setOption(configId, value) {
    return exclusive(async () => {
      requireActive();
      const selected = configOptions.find(option => option.id === configId);
      if (!selected || !selected.options.some(option => option.value === value)) throw rpcError('dsh_option_not_advertised');
      const result = await call('session/set_config_option', { sessionId, configId, value });
      try {
        const confirmed = projectConfigOptions(result?.configOptions, personal?.provider);
        if (!confirmed.some(option => option.id === configId && option.currentValue === value)) {
          throw rpcError('dsh_selection_unconfirmed');
        }
        configOptions = confirmed;
      } catch (error) { fail(error.message); throw error; }
    }).then(snapshot);
  }

  function prompt(text) {
    return exclusive(async () => {
      requireActive();
      if (typeof text !== 'string' || !text.trim() || text.length > 4000 ||
          /[\p{Cc}]/u.test(text.replace(/[\t\n\r]/g, ''))) throw rpcError('dsh_prompt_invalid');
      try { onPromptAccepted(); }
      catch { fail('dsh_prompt_admission_failed'); throw rpcError('dsh_prompt_admission_failed'); }
      const turn = { cancelled: false, tools: new Map() };
      currentTurn = turn;
      let keepResults = false;
      try {
        const result = await call('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
        if (!STOP.has(result?.stopReason) || (turn.cancelled && result.stopReason !== 'cancelled')) {
          fail('dsh_prompt_outcome_unknown');
          throw rpcError('dsh_prompt_outcome_unknown');
        }
        keepResults = result.stopReason === 'end_turn';
        trace({ type: 'prompt_settled', sessionId, requestId: turn.requestId, stopReason: result.stopReason });
        return { stopReason: result.stopReason };
      } finally {
        if (!keepResults) revokeTurnResults(turn);
        if (approval?.turn === turn) settlePermission(approval, null);
        currentTurn = null;
      }
    });
  }

  function cancel() {
    if (!currentTurn || currentTurn.cancelled || failure) return false;
    currentTurn.cancelled = true;
    revokeTurnResults(currentTurn);
    const revoked = approval?.turn === currentTurn ? approval : null;
    revokePermission(revoked);
    try {
      write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
      trace({ type: 'cancel_sent', sessionId, requestId: currentTurn.requestId });
    }
    catch { fail('dsh_cancel_unconfirmed'); return false; }
    if (revoked) reply(revoked.id, null, revoked);
    return true;
  }

  function close() {
    if (closePromise) return closePromise;
    closing = true;
    publish();
    closePromise = (async () => {
      let sessionClosed = !sessionId;
      cancel();
      if (activeOperation) {
        const settled = await waitFor(activeOperation.then(() => true, () => true), 1400);
        if (!settled) fail('dsh_quiescence_unknown');
      }
      if (!failure && sessionId && !outcome) {
        try {
          const result = await call('session/close', { sessionId }, 4000);
          if (!record(result) || Object.keys(result).length) throw rpcError('dsh_close_unconfirmed');
          sessionClosed = true;
          update(projectLifecycleReceipt('session/close'));
        } catch { fail('dsh_close_unconfirmed'); }
      }
      sessionId = null;
      configOptions = Object.freeze([]);
      if (child?.stdin && !child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end();
      if (exited && !outcome && !await waitFor(exited, 2500)) {
        try { forced = child.kill(); } catch { /* The receipt stays unconfirmed. */ }
        await waitFor(exited, 2500);
      }
      const process = child ? { pid: child.pid ?? null, exitCode: outcome?.code ?? null, signal: outcome?.signal ?? null,
        exitObserved: !!outcome, forced, stdoutEof: eof.stdout, stderrEof: eof.stderr } : null;
      phase = 'closed';
      publish();
      const verifiedAudit = !auditNonce || (!!audit.ready && audit.closed?.reason === 'stdio_eof' &&
        audit.closed.ownerDisposed && audit.closed.counts.created === audit.closed.counts.disposed &&
        audit.closed.counts.network === 0 && audit.closed.counts.listen === 0 && audit.closed.counts.child === 0 &&
        audit.closed.nativeHandles === 0 && audit.closed.nativeCloseFailures === 0);
      return { sessionClosed, process, audit, fault: failure,
        cleanupConfirmed: !failure && sessionClosed && verifiedAudit && (!process || (process.exitObserved && process.exitCode === 0 &&
          !process.signal && !process.forced && process.stdoutEof && process.stderrEof)) };
    })();
    return closePromise;
  }

  return Object.freeze({ start, setOption, prompt, cancel, close, snapshot });
}

module.exports = { createNativeAcpSession, projectConfigOptions };
