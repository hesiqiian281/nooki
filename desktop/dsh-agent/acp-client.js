'use strict';

const fs = require('node:fs');
const { spawn } = require('node:child_process');
const path = require('node:path');

const MAX_STDERR_CHARS = 8000;
const RPC_DEFAULT_TIMEOUT_MS = 120000;
const PROMPT_IDLE_TIMEOUT_MS = 0;
const PROMPT_MAX_TOTAL_MS = 0;
const PROMPT_STALL_WARN_MS = 3 * 60 * 1000;
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const CANONICAL_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const MAX_PROMPT_IMAGES = 4;
const MAX_PROMPT_IMAGE_BYTES = 10 * 1024 * 1024;

function normalizeImageMime(mime) {
  const low = String(mime || '').trim().toLowerCase();
  if (low === 'image/jpg') return 'image/jpeg';
  return ALLOWED_IMAGE_MIMES.has(low) ? low : '';
}

function normalizePromptImages(images) {
  if (!Array.isArray(images) || !images.length) return [];
  const out = [];
  for (const item of images) {
    if (out.length >= MAX_PROMPT_IMAGES) break;
    if (!item || typeof item !== 'object') continue;
    let mimeType = '';
    let b64 = '';
    const rawUrl = String(item.dataUrl || item.data_url || '').trim();
    if (rawUrl) {
      const m = /^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/i.exec(rawUrl);
      if (!m) continue;
      mimeType = normalizeImageMime(m[1]);
      b64 = m[2];
    } else {
      mimeType = normalizeImageMime(item.mimeType || item.mime);
      b64 = String(item.data || '').trim();
    }
    if (!mimeType || !b64 || !CANONICAL_BASE64_RE.test(b64)) continue;
    let buf;
    try {
      buf = Buffer.from(b64, 'base64');
    } catch {
      continue;
    }
    if (!buf.length || buf.length > MAX_PROMPT_IMAGE_BYTES || buf.toString('base64') !== b64) continue;
    out.push({ type: 'image', data: b64, mimeType });
  }
  return out;
}

function truncate(text, limit = 1200) {
  const s = String(text || '');
  return s.length <= limit ? s : `${s.slice(0, limit)}…`;
}

function redactSecret(text, secret) {
  let out = String(text || '');
  if (secret && secret.length >= 6) {
    out = out.split(secret).join('[REDACTED]');
  }
  return out.replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{12,})\b/g, '[REDACTED]');
}

function extractToolText(update) {
  if (!update || typeof update !== 'object') return '';
  if (Array.isArray(update.content)) {
    const parts = [];
    for (const block of update.content) {
      if (block?.type === 'content' && block.content?.type === 'text' && typeof block.content.text === 'string') {
        parts.push(block.content.text);
      } else if (block?.type === 'text' && typeof block.text === 'string') {
        parts.push(block.text);
      }
    }
    if (parts.length) return truncate(parts.join('\n').trim(), 1800);
  }
  if (typeof update.rawOutput === 'string') return truncate(update.rawOutput.trim(), 1800);
  if (update.rawOutput && typeof update.rawOutput === 'object') {
    try { return truncate(JSON.stringify(update.rawOutput, null, 2), 1800); } catch { /* ignore */ }
  }
  return '';
}

function formatInputSummary(rawInput) {
  if (rawInput == null) return '';
  if (typeof rawInput === 'string') return truncate(rawInput, 400);
  try {
    return truncate(JSON.stringify(rawInput, null, 2), 600);
  } catch {
    return '';
  }
}

function shortPathLabel(rawPath) {
  const clean = String(rawPath || '').trim().replace(/\\/g, '/');
  if (!clean) return '';
  const parts = clean.split('/').filter(Boolean);
  if (parts.length <= 2) return parts.join('/');
  return parts.slice(-2).join('/');
}

function inferToolPresentation(title, kind, rawInput) {
  const name = String(title || '').trim();
  const low = name.toLowerCase();
  const obj = rawInput && typeof rawInput === 'object' ? rawInput : null;

  let inferredKind = String(kind || 'other');
  if (inferredKind === 'other' || !inferredKind) {
    if (/^(read|view|ls|list|stat|cat)/.test(low) || low.includes('read_file')) inferredKind = 'read';
    else if (/^(edit|write|create|patch|str_replace|apply_patch)/.test(low) || low.includes('write_file') || low.includes('edit_file')) inferredKind = 'edit';
    else if (/^(delete|remove|rm|unlink)/.test(low)) inferredKind = 'delete';
    else if (/^(move|rename|mv)/.test(low)) inferredKind = 'move';
    else if (/^(pwsh|bash|shell|exec|terminal|run_command|cmd|computer)/.test(low)) inferredKind = 'execute';
    else if (/^(glob|grep|search|find|ripgrep)/.test(low)) inferredKind = 'search';
    else if (/^(web_|fetch|http|browser|navigate)/.test(low)) inferredKind = 'fetch';
    else if (/^(skill|todo|plan|think|goal|ask_user)/.test(low)) inferredKind = 'think';
    else if (/(?:^|_)(?:subagent|delegate|spawn_agent|send_message|interrupt_agent|invoke_subagent)$/.test(low) || low === 'task') inferredKind = 'subagent';
  }

  let summaryText = '';
  if (obj) {
    if (inferredKind === 'subagent' && (typeof obj.role === 'string' || typeof obj.agent_id === 'string')) {
      summaryText = truncate(String(obj.role || obj.agent_id).trim(), 72);
    } else if (typeof obj.description === 'string' && obj.description.trim()) {
      summaryText = truncate(obj.description.trim().replace(/\s+/g, ' '), 84);
    } else if (typeof obj.file_path === 'string' && obj.file_path.trim()) {
      summaryText = shortPathLabel(obj.file_path);
    } else if (typeof obj.path === 'string' && obj.path.trim()) {
      summaryText = shortPathLabel(obj.path);
    } else if (typeof obj.command === 'string' && obj.command.trim()) {
      const firstLine = obj.command.trim().split(/\r?\n/)[0].trim();
      summaryText = truncate(firstLine, 84);
    } else if (typeof obj.pattern === 'string' && obj.pattern.trim()) {
      summaryText = truncate(obj.pattern.trim(), 72);
    } else if (typeof obj.query === 'string' && obj.query.trim()) {
      summaryText = truncate(obj.query.trim(), 72);
    } else if (typeof obj.url === 'string' && obj.url.trim()) {
      summaryText = truncate(obj.url.trim(), 72);
    } else if (typeof obj.name === 'string' && obj.name.trim()) {
      summaryText = truncate(obj.name.trim(), 72);
    } else if (typeof obj.action === 'string' && obj.action.trim()) {
      summaryText = truncate(obj.action.trim(), 72);
    } else if (typeof obj.prompt === 'string' && obj.prompt.trim()) {
      summaryText = truncate(obj.prompt.trim().replace(/\s+/g, ' '), 84);
    } else if (typeof obj.message === 'string' && obj.message.trim()) {
      summaryText = truncate(obj.message.trim().replace(/\s+/g, ' '), 84);
    }
  } else if (typeof rawInput === 'string' && rawInput.trim()) {
    summaryText = truncate(rawInput.trim().split(/\r?\n/)[0], 84);
  }

  return {
    toolKind: inferredKind || 'other',
    summaryText: summaryText || name || '工具调用',
  };
}

function createAcpClient({
  nodeBin,
  dshBin,
  dshHome,
  profileName,
  userPluginsPatch = '',
  cwd,
  permissionMode = 'workspace-write',
  apiKey = '',
  apiKeyEnv = 'WHALE_DSH_API_KEY',
  promptIdleTimeoutMs = PROMPT_IDLE_TIMEOUT_MS,
  promptMaxTotalMs = PROMPT_MAX_TOTAL_MS,
  promptStallWarnMs = PROMPT_STALL_WARN_MS,
  spawnProcess = spawn,
  onUpdate = () => {},
  onPermissionRequest = async () => 'reject-once',
  onExit = () => {},
}) {
  let child = null;
  let sessionId = '';
  let configOptions = [];
  let supportsImagePrompts = false;
  let closed = false;
  let inFlightPrompt = false;
  let promptTimerControl = null;
  let rpcSerial = 0;
  let stdoutBuffer = '';
  let stderrTail = '';
  const pending = new Map();
  const activeTools = new Map();
  const activePermissions = new Map();
  const subagentLogFile = dshHome
    ? path.join(dshHome, `subagent-events-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.ndjson`)
    : '';
  let subagentLogOffset = 0;
  let subagentTail = '';
  let subagentTimer = null;

  function pollSubagentUpdates() {
    if (!subagentLogFile) return;
    let st;
    try {
      st = fs.statSync(subagentLogFile);
    } catch {
      return;
    }
    if (!st || st.size <= subagentLogOffset) return;
    let fd = null;
    try {
      const len = st.size - subagentLogOffset;
      const buf = Buffer.alloc(len);
      fd = fs.openSync(subagentLogFile, 'r');
      const readBytes = fs.readSync(fd, buf, 0, len, subagentLogOffset);
      subagentLogOffset += readBytes;
      subagentTail += buf.slice(0, readBytes).toString('utf8');
      let nl;
      while ((nl = subagentTail.indexOf('\n')) !== -1) {
        const raw = subagentTail.slice(0, nl).trim();
        subagentTail = subagentTail.slice(nl + 1);
        if (!raw.startsWith('{')) continue;
        try {
          const evt = JSON.parse(raw);
          if (!evt || typeof evt !== 'object') continue;
          if (evt.kind === 'thought_delta') {
            if (!sessionId || evt.sessionId === sessionId || evt.sessionId === 'main') {
              const piece = String(evt.text || '');
              if (piece) {
                promptTimerControl?.touch();
                onUpdate({
                  kind: 'thought_delta',
                  text: piece,
                  attemptId: String(evt.attemptId || ''),
                  stepId: Number(evt.stepId || 0),
                  ts: Number(evt.ts || Date.now()),
                });
              }
            }
            continue;
          }
          if (evt.kind === 'usage_stats') {
            if (!sessionId || evt.sessionId === sessionId || evt.parentSession === sessionId || evt.sessionId === 'main') {
              promptTimerControl?.touch();
              onUpdate({ ...evt, kind: 'usage_stats' });
            }
            continue;
          }
          if (sessionId && evt.parentSession && evt.parentSession !== sessionId) continue;
          promptTimerControl?.touch();
          onUpdate({ ...evt, kind: 'subagent', eventKind: evt.kind });
        } catch { /* ignore malformed observer line */ }
      }
    } catch {
      /* ignore transient read races */
    } finally {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch { /* ignore */ }
      }
    }
  }

  let subagentPollMs = 0;

  function syncSubagentWatcher() {
    if (!subagentLogFile || closed) return;
    const wantedMs = inFlightPrompt ? 150 : 400;
    if (subagentTimer && subagentPollMs === wantedMs) return;
    if (subagentTimer) {
      clearInterval(subagentTimer);
      subagentTimer = null;
    }
    subagentPollMs = wantedMs;
    subagentTimer = setInterval(pollSubagentUpdates, wantedMs);
    subagentTimer.unref?.();
  }

  function stopSubagentWatcher() {
    if (subagentTimer) {
      clearInterval(subagentTimer);
      subagentTimer = null;
    }
    subagentPollMs = 0;
    pollSubagentUpdates();
    if (subagentLogFile) {
      try { fs.unlinkSync(subagentLogFile); } catch { /* ignore */ }
    }
  }

  function rejectAllPending(error) {
    promptTimerControl?.clear();
    promptTimerControl = null;
    inFlightPrompt = false;
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
  }

  function writeFrame(frame) {
    if (!child || closed || !child.stdin || child.stdin.destroyed || child.stdin.writableEnded) {
      throw new Error('DSH ACP 连接已断开');
    }
    child.stdin.write(JSON.stringify(frame) + '\n', 'utf8');
  }

  function callRpc(method, params, timeoutMs = RPC_DEFAULT_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      const id = ++rpcSerial;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`DSH ACP 调用超时：${method}`));
      }, timeoutMs);
      pending.set(id, { method, resolve, reject, timer });
      try {
        writeFrame({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err);
      }
    });
  }

  function notifyRpc(method, params) {
    try {
      writeFrame({ jsonrpc: '2.0', method, params });
    } catch { /* ignore when closing */ }
  }

  function replyPermission(id, outcome) {
    try {
      const payload = outcome === 'cancelled'
        ? { outcome: { outcome: 'cancelled' } }
        : { outcome: { outcome: 'selected', optionId: outcome } };
      writeFrame({ jsonrpc: '2.0', id, result: payload });
    } catch { /* ignore */ }
  }

  async function handlePermission(id, params) {
    const toolCallId = String(params?.toolCall?.toolCallId || '');
    const toolMeta = activeTools.get(toolCallId) || {};
    const options = Array.isArray(params?.options) ? params.options : [];
    const controller = new AbortController();
    activePermissions.set(id, controller);
    promptTimerControl?.pause();
    try {
      const decision = await onPermissionRequest({
        requestId: id,
        sessionId: String(params?.sessionId || sessionId),
        toolCallId,
        title: toolMeta.title || String(params?.toolCall?.title || '未知工具'),
        kind: toolMeta.kind || String(params?.toolCall?.kind || 'other'),
        summaryText: toolMeta.summaryText || '',
        rawInput: toolMeta.rawInput ?? params?.toolCall?.rawInput ?? null,
        inputSummary: toolMeta.inputSummary || formatInputSummary(params?.toolCall?.rawInput),
        options,
        signal: controller.signal,
      });
      if (!activePermissions.has(id)) return;
      activePermissions.delete(id);
      if (decision === 'allow-once' || decision === 'reject-once' || decision === 'cancelled') {
        replyPermission(id, decision);
      } else {
        replyPermission(id, 'reject-once');
      }
    } catch {
      if (activePermissions.has(id)) {
        activePermissions.delete(id);
        replyPermission(id, 'cancelled');
      }
    } finally {
      if (activePermissions.size === 0) {
        promptTimerControl?.resume();
      }
    }
  }

  function handleUpdate(params) {
    const update = params?.update;
    if (!update || typeof update !== 'object') return;
    promptTimerControl?.touch();
    const type = update.sessionUpdate;
    if (type === 'agent_message_chunk') {
      const text = update.content?.type === 'text' ? String(update.content.text || '') : '';
      if (text) onUpdate({ kind: 'delta', text });
      return;
    }
    if (type === 'agent_thought_chunk') {
      pollSubagentUpdates();
      const text = update.content?.type === 'text' ? String(update.content.text || '') : '';
      if (text) onUpdate({ kind: 'thought', text: truncate(text, 12000) });
      return;
    }
    if (type === 'tool_call') {
      const callId = String(update.toolCallId || `tool-${activeTools.size + 1}`);
      const rawTitle = String(update.title || '工具调用');
      const pres = inferToolPresentation(rawTitle, update.kind, update.rawInput);
      const meta = {
        toolCallId: callId,
        title: rawTitle,
        kind: pres.toolKind,
        summaryText: pres.summaryText,
        status: String(update.status || 'in_progress'),
        rawInput: update.rawInput ?? null,
        inputSummary: formatInputSummary(update.rawInput),
        outputText: '',
        startedAt: Date.now(),
      };
      activeTools.set(callId, meta);
      onUpdate({ ...meta, toolKind: meta.kind, kind: 'tool' });
      return;
    }
    if (type === 'tool_call_update') {
      const callId = String(update.toolCallId || '');
      const prev = activeTools.get(callId) || {
        toolCallId: callId || `tool-${activeTools.size + 1}`,
        title: String(update.title || '工具调用'),
        kind: String(update.kind || 'other'),
        summaryText: String(update.title || '工具调用'),
        inputSummary: '',
        outputText: '',
        startedAt: Date.now(),
      };
      const nextTitle = update.title ? String(update.title) : prev.title;
      const pres = inferToolPresentation(nextTitle, update.kind || prev.kind, update.rawInput ?? prev.rawInput);
      const next = {
        ...prev,
        title: nextTitle,
        kind: pres.toolKind,
        summaryText: prev.summaryText || pres.summaryText,
        rawInput: update.rawInput ?? prev.rawInput ?? null,
        inputSummary: prev.inputSummary || formatInputSummary(update.rawInput),
        status: update.status ? String(update.status) : prev.status,
        outputText: extractToolText(update) || prev.outputText,
      };
      if (callId) activeTools.set(callId, next);
      onUpdate({ ...next, toolKind: next.kind, kind: 'tool' });
      return;
    }
    if (type === 'usage_update') {
      onUpdate({ kind: 'usage', used: Number(update.used) || 0, size: Number(update.size) || 0 });
      return;
    }
    if (type === 'config_option_update' && Array.isArray(update.configOptions)) {
      configOptions = update.configOptions;
      onUpdate({ kind: 'config', configOptions });
    }
  }

  function handleLine(line) {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith('{')) return;
    let frame;
    try {
      frame = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (!frame || frame.jsonrpc !== '2.0') return;

    // Peer request (permission)
    if (typeof frame.method === 'string' && Object.hasOwn(frame, 'id')) {
      if (frame.method === 'session/request_permission') {
        void handlePermission(frame.id, frame.params);
      } else {
        writeFrame({ jsonrpc: '2.0', id: frame.id, error: { code: -32601, message: 'Method not supported' } });
      }
      return;
    }

    // Notification
    if (typeof frame.method === 'string') {
      if (frame.method === 'session/update') {
        handleUpdate(frame.params);
      }
      return;
    }

    // Response to our RPC call
    if (Object.hasOwn(frame, 'id') && pending.has(frame.id)) {
      const entry = pending.get(frame.id);
      pending.delete(frame.id);
      clearTimeout(entry.timer);
      if (frame.error) {
        const message = redactSecret(frame.error.message || 'DSH 执行失败', apiKey);
        entry.reject(new Error(message));
      } else {
        entry.resolve(frame.result);
      }
    }
  }

  async function start({ resumeSessionId = '' } = {}) {
    if (!dshBin) {
      throw new Error('未检测到本机 @deepseek-ai/dsh，请确认已全局安装 dsh CLI。');
    }
    if (!cwd || !path.isAbsolute(cwd)) {
      throw new Error('请先为 Agent 选择一个有效的本机工作目录。');
    }
    const args = [dshBin, '--profile', profileName];
    if (userPluginsPatch) {
      args.push('--patch', userPluginsPatch);
    }
    const env = {
      ...process.env,
      DSH_HOME: dshHome,
      DSH_TELEMETRY_DISABLED: '1',
      ...(subagentLogFile ? { WHALE_SUBAGENT_LOG: subagentLogFile } : {}),
      ...(permissionMode ? { DSH_PERMISSION_MODE: permissionMode } : {}),
      ...(apiKey ? { [apiKeyEnv]: apiKey } : {}),
    };
    syncSubagentWatcher();
    child = spawnProcess(nodeBin, args, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    child.stdout.on('data', chunk => {
      stdoutBuffer += chunk;
      let idx;
      while ((idx = stdoutBuffer.indexOf('\n')) !== -1) {
        const line = stdoutBuffer.slice(0, idx);
        stdoutBuffer = stdoutBuffer.slice(idx + 1);
        handleLine(line);
      }
    });

    child.stderr.on('data', chunk => {
      const clean = redactSecret(chunk, apiKey);
      stderrTail = (stderrTail + clean).slice(-MAX_STDERR_CHARS);
    });

    child.on('error', err => {
      closed = true;
      rejectAllPending(new Error(`无法启动 DSH 进程：${err.message}`));
    });

    child.on('exit', (code, signal) => {
      closed = true;
      stopSubagentWatcher();
      for (const ctrl of activePermissions.values()) ctrl.abort();
      activePermissions.clear();
      const tail = stderrTail.trim();
      const reason = tail
        ? `DSH 进程已退出（code=${code ?? 'null'}）：${truncate(tail, 400)}`
        : `DSH 进程已退出（code=${code ?? 'null'}，signal=${signal ?? 'none'}）`;
      rejectAllPending(new Error(reason));
      onExit({ code, signal, stderrTail: tail });
    });

    const initRes = await callRpc('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'whalebuddy-agent', version: '1.0.0' },
    }, 45000);
    supportsImagePrompts = Boolean(initRes?.agentCapabilities?.promptCapabilities?.image);

    let resumed = false;
    let resumeError = '';
    const candidateResume = String(resumeSessionId || '').trim();
    if (candidateResume) {
      try {
        const resumedRes = await callRpc('session/resume', {
          sessionId: candidateResume,
          cwd,
          mcpServers: [],
        }, 45000);
        sessionId = candidateResume;
        configOptions = Array.isArray(resumedRes?.configOptions) ? resumedRes.configOptions : [];
        resumed = true;
      } catch (err) {
        resumeError = redactSecret(err?.message || 'session/resume 失败', apiKey);
        resumed = false;
      }
    }

    if (!resumed) {
      const created = await callRpc('session/new', { cwd, mcpServers: [] }, 45000);
      sessionId = String(created?.sessionId || '');
      if (!sessionId) throw new Error('DSH 未返回有效会话 ID');
      configOptions = Array.isArray(created?.configOptions) ? created.configOptions : [];
    }
    return {
      sessionId,
      configOptions,
      resumed,
      resumeFallback: Boolean(candidateResume && !resumed),
      resumeError,
    };
  }

  async function prompt(text, options = {}) {
    if (!sessionId || closed) throw new Error('DSH 会话尚未就绪');
    const normalizedImages = normalizePromptImages(options?.images);
    const promptBlocks = [{ type: 'text', text: String(text || '') }];
    if (supportsImagePrompts && normalizedImages.length) {
      for (const img of normalizedImages) {
        promptBlocks.push({ type: 'image', data: img.data, mimeType: img.mimeType });
      }
    }
    inFlightPrompt = true;
    syncSubagentWatcher();
    return new Promise((resolve, reject) => {
      const id = ++rpcSerial;
      let idleTimer = null;
      let maxTimer = null;
      let stallTimer = null;
      let lastActivityAt = Date.now();
      let stallWarned = false;
      let paused = activePermissions.size > 0;
      let settled = false;

      const clearTimers = () => {
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
        if (maxTimer) { clearTimeout(maxTimer); maxTimer = null; }
        if (stallTimer) { clearInterval(stallTimer); stallTimer = null; }
      };

      const onTimeout = (reason) => {
        if (settled) return;
        settled = true;
        clearTimers();
        if (promptTimerControl === control) promptTimerControl = null;
        pending.delete(id);
        // Keep inFlightPrompt = true so manager knows DSH may still have an active turn and recycles the process.
        cancel();
        const err = new Error(reason);
        err.code = 'PROMPT_TIMEOUT';
        reject(err);
      };

      const scheduleIdle = () => {
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
        if (settled || paused || !Number.isFinite(promptIdleTimeoutMs) || promptIdleTimeoutMs <= 0) return;
        idleTimer = setTimeout(() => {
          onTimeout('DSH ACP 调用超时：长时间未收到执行进度更新');
        }, promptIdleTimeoutMs);
      };

      const findRunningTool = () => {
        let latest = null;
        for (const item of activeTools.values()) {
          if (item && (item.status === 'in_progress' || item.status === 'running' || item.status === 'pending')) {
            latest = item;
          }
        }
        return latest ? {
          title: latest.title || '工具调用',
          summaryText: latest.summaryText || latest.title || '工具调用',
          kind: latest.kind || 'other',
          startedAt: latest.startedAt || lastActivityAt,
        } : null;
      };

      const checkStall = () => {
        if (settled || paused || !Number.isFinite(promptStallWarnMs) || promptStallWarnMs <= 0) return;
        const silentMs = Date.now() - lastActivityAt;
        if (silentMs >= promptStallWarnMs) {
          stallWarned = true;
          onUpdate({
            kind: 'stall_warning',
            silentMs,
            runningTool: findRunningTool(),
          });
        }
      };

      if (Number.isFinite(promptStallWarnMs) && promptStallWarnMs > 0) {
        const intervalMs = Math.max(50, Math.min(15000, Math.floor(promptStallWarnMs / 2)));
        stallTimer = setInterval(checkStall, intervalMs);
        stallTimer.unref?.();
      }

      const control = {
        touch() {
          lastActivityAt = Date.now();
          if (stallWarned) {
            stallWarned = false;
            onUpdate({ kind: 'stall_cleared' });
          }
          if (!settled && !paused) scheduleIdle();
        },
        pause() {
          paused = true;
          if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
        },
        resume() {
          paused = false;
          lastActivityAt = Date.now();
          if (!settled) scheduleIdle();
        },
        clear() {
          clearTimers();
        },
      };
      promptTimerControl = control;

      if (Number.isFinite(promptMaxTotalMs) && promptMaxTotalMs > 0) {
        maxTimer = setTimeout(() => {
          onTimeout('DSH ACP 调用超时：单次任务超过最长运行上限');
        }, promptMaxTotalMs);
      }
      scheduleIdle();

      pending.set(id, {
        method: 'session/prompt',
        resolve(res) {
          if (settled) return;
          settled = true;
          clearTimers();
          if (promptTimerControl === control) promptTimerControl = null;
          inFlightPrompt = false;
          pollSubagentUpdates();
          syncSubagentWatcher();
          resolve(res);
        },
        reject(err) {
          if (settled) return;
          settled = true;
          clearTimers();
          if (promptTimerControl === control) promptTimerControl = null;
          inFlightPrompt = false;
          pollSubagentUpdates();
          syncSubagentWatcher();
          reject(err);
        },
        timer: null,
      });

      try {
        writeFrame({
          jsonrpc: '2.0',
          id,
          method: 'session/prompt',
          params: {
            sessionId,
            prompt: promptBlocks,
          },
        });
      } catch (err) {
        if (!settled) {
          settled = true;
          clearTimers();
          if (promptTimerControl === control) promptTimerControl = null;
          pending.delete(id);
          inFlightPrompt = false;
          reject(err);
        }
      }
    });
  }

  function cancel() {
    for (const [id, ctrl] of activePermissions.entries()) {
      ctrl.abort();
      activePermissions.delete(id);
      replyPermission(id, 'cancelled');
    }
    if (sessionId && !closed) {
      notifyRpc('session/cancel', { sessionId });
    }
  }

  async function close() {
    if (closed && !child) return;
    promptTimerControl?.clear();
    promptTimerControl = null;
    inFlightPrompt = false;
    cancel();
    if (sessionId && !closed) {
      try {
        await callRpc('session/close', { sessionId }, 5000);
      } catch { /* ignore */ }
    }
    closed = true;
    stopSubagentWatcher();
    rejectAllPending(new Error('DSH 连接已关闭'));
    const proc = child;
    child = null;
    if (!proc) return;
    try {
      if (proc.stdin && !proc.stdin.destroyed && !proc.stdin.writableEnded) {
        proc.stdin.end();
      }
    } catch { /* ignore */ }
    await new Promise(resolve => {
      if (proc.exitCode !== null || proc.signalCode !== null) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        if (process.platform === 'win32' && Number.isInteger(proc.pid) && proc.pid > 0) {
          try {
            const killer = spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
              windowsHide: true,
              stdio: 'ignore',
            });
            killer.on('error', () => {});
            killer.unref?.();
          } catch { /* ignore */ }
        }
        try { proc.kill('SIGTERM'); } catch { /* ignore */ }
        setTimeout(() => {
          try { if (proc.exitCode === null) proc.kill('SIGKILL'); } catch { /* ignore */ }
          resolve();
        }, 1200);
      }, 2500);
      proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  return Object.freeze({
    start,
    prompt,
    cancel,
    close,
    get sessionId() { return sessionId; },
    get configOptions() { return configOptions; },
    get supportsImagePrompts() { return supportsImagePrompts; },
    get isClosed() { return closed; },
    get inFlightPrompt() { return inFlightPrompt; },
    get stderrTail() { return stderrTail; },
  });
}

module.exports = Object.freeze({
  createAcpClient,
  inferToolPresentation,
  redactSecret,
  formatInputSummary,
  extractToolText,
  normalizePromptImages,
  PROMPT_IDLE_TIMEOUT_MS,
  PROMPT_MAX_TOTAL_MS,
  PROMPT_STALL_WARN_MS,
});
