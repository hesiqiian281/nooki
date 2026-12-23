'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');

const ALLOWED_PROTOCOLS = new Set(['openai-completions', 'anthropic-messages', 'openai-responses']);
const ALLOWED_PERMISSION_MODES = new Set(['read-only', 'workspace-write', 'danger-full-access']);
const ALLOWED_THOUGHT_DISPLAY_MODES = new Set(['zh', 'bilingual', 'raw']);
const PROVIDER_ID = 'whale-api';
const PROFILE_NAME = 'whale-agent';
const API_KEY_ENV = 'WHALE_DSH_API_KEY';

const DEFAULT_CONFIG = Object.freeze({
  protocol: 'openai-completions',
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  cwd: '',
  permissionMode: 'workspace-write',
  autoDispatchFromChat: true,
  autoApproveReadOnly: true,
  supportsImageInput: true,
  promptIdleTimeoutMin: 0,
  maxTokens: 0,
  translateThought: true,
  thoughtDisplayMode: 'zh',
  dshBinPath: '',
});

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

function resolveDshBinary(explicitPath = '', runtimeDir = '') {
  const candidates = [];
  if (typeof explicitPath === 'string' && explicitPath.trim()) {
    candidates.push(explicitPath.trim());
  }
  if (process.env.WHALE_DSH_BIN) {
    candidates.push(process.env.WHALE_DSH_BIN.trim());
  }
  if (typeof runtimeDir === 'string' && runtimeDir.trim()) {
    candidates.push(path.join(runtimeDir.trim(), 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'));
  }
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  candidates.push(path.join(appData, 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'));
  candidates.push(path.resolve(__dirname, '../../node_modules/@deepseek-ai/dsh/lib/bin.js'));

  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return path.resolve(candidate);
      }
    } catch { /* try next */ }
  }
  return '';
}

function resolveNodeBinary() {
  const candidates = [];
  if (process.env.WHALE_NODE_BIN) candidates.push(process.env.WHALE_NODE_BIN.trim());
  const pathEntries = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const exeName = process.platform === 'win32' ? 'node.exe' : 'node';
  for (const entry of pathEntries) {
    candidates.push(path.join(entry, exeName));
  }
  if (process.platform === 'win32') {
    candidates.push('C:\\Program Files\\nodejs\\node.exe');
    candidates.push('D:\\chengku2\\node\\node.exe');
  }
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return path.resolve(candidate);
      }
    } catch { /* try next */ }
  }
  return 'node';
}

const _nodeVersionCache = new Map();

function readNodeVersion(nodeBin) {
  const key = String(nodeBin || 'node');
  if (_nodeVersionCache.has(key)) return _nodeVersionCache.get(key);
  let ver = '';
  try {
    const res = spawnSync(key, ['-v'], { timeout: 2000, windowsHide: true, encoding: 'utf8' });
    if (res.status === 0 && typeof res.stdout === 'string') {
      ver = res.stdout.trim().replace(/^v/i, '');
    }
  } catch { /* ignore */ }
  _nodeVersionCache.set(key, ver);
  return ver;
}

function parseSemver(raw) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(raw || '').trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

function compareSemver(a, b) {
  if (!a || !b) return 0;
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

function evaluateDshCompatibility(dshVersion, nodeVersion) {
  const dsh = parseSemver(dshVersion);
  const node = parseSemver(nodeVersion);
  if (!dsh) {
    return { level: 'unknown', message: '' };
  }
  if (dsh.major > 0 || dsh.minor >= 3) {
    const nodeTooOld = node && (
      node.major < 24
      || (node.major === 24 && compareSemver(node, { major: 24, minor: 22, patch: 3 }) < 0)
      || (node.major === 25)
      || (node.major === 26 && compareSemver(node, { major: 26, minor: 13, patch: 1 }) < 0)
    );
    if (nodeTooOld) {
      return {
        level: 'warn',
        message: `检测到 DSH ${dshVersion}（0.3+ 要求 Node ≥ 24.22.3，当前 Node ${nodeVersion}，且 0.3 插件接口已调整）`,
      };
    }
    return {
      level: 'warn',
      message: `检测到 DSH ${dshVersion}（跨大版本，若启动异常建议暂留 0.2.x 或等待栖隅 0.3 正式适配）`,
    };
  }
  return { level: 'ok', message: '版本兼容' };
}

function readDshVersion(dshBinPath) {
  if (!dshBinPath) return '';
  try {
    const pkgPath = path.resolve(path.dirname(dshBinPath), '../package.json');
    const pkg = readJsonSafe(pkgPath, null);
    return typeof pkg?.version === 'string' ? pkg.version : '';
  } catch {
    return '';
  }
}

function sanitizeConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const protocol = ALLOWED_PROTOCOLS.has(input.protocol) ? input.protocol : DEFAULT_CONFIG.protocol;
  const baseUrl = typeof input.baseUrl === 'string'
    ? input.baseUrl.trim().replace(/\/+$/, '')
    : DEFAULT_CONFIG.baseUrl;
  const model = typeof input.model === 'string' && input.model.trim()
    ? input.model.trim().slice(0, 160)
    : DEFAULT_CONFIG.model;
  const cwd = typeof input.cwd === 'string' ? input.cwd.trim() : '';
  const permissionMode = ALLOWED_PERMISSION_MODES.has(input.permissionMode)
    ? input.permissionMode
    : DEFAULT_CONFIG.permissionMode;
  const dshBinPath = typeof input.dshBinPath === 'string' ? input.dshBinPath.trim() : '';
  const rawTimeout = Number(input.promptIdleTimeoutMin);
  const promptIdleTimeoutMin = Number.isFinite(rawTimeout) ? Math.max(0, Math.min(240, Math.round(rawTimeout))) : DEFAULT_CONFIG.promptIdleTimeoutMin;
  const rawMaxTokens = Number(input.maxTokens);
  const maxTokens = Number.isFinite(rawMaxTokens) && rawMaxTokens > 0
    ? Math.max(1024, Math.min(524288, Math.round(rawMaxTokens)))
    : 0;
  const thoughtDisplayMode = ALLOWED_THOUGHT_DISPLAY_MODES.has(input.thoughtDisplayMode)
    ? input.thoughtDisplayMode
    : DEFAULT_CONFIG.thoughtDisplayMode;
  return {
    protocol,
    baseUrl: baseUrl || DEFAULT_CONFIG.baseUrl,
    model,
    cwd,
    permissionMode,
    autoDispatchFromChat: input.autoDispatchFromChat !== false,
    autoApproveReadOnly: input.autoApproveReadOnly !== false,
    supportsImageInput: input.supportsImageInput !== false,
    promptIdleTimeoutMin,
    maxTokens,
    translateThought: input.translateThought !== false,
    thoughtDisplayMode,
    dshBinPath,
  };
}

function maskKey(secret) {
  const text = String(secret || '').trim();
  if (!text) return '';
  if (text.length <= 8) return '****';
  return `${text.slice(0, 4)}...${text.slice(-4)}`;
}

function validPluginSpec(spec) {
  const text = String(spec || '').trim();
  if (!text || text.length > 260) return '';
  if (/[\x00-\x1f\x7f;&|`$<>]/.test(text)) return '';
  if (text.startsWith('-')) return '';
  return text;
}

function createProfileStore({ rootDir, safeStorage = null, defaultCwd = '' }) {
  const baseDir = ensureDir(path.resolve(rootDir));
  const runtimeDir = path.join(baseDir, 'dsh-runtime');
  const configFile = path.join(baseDir, 'config.json');
  const secretEncFile = path.join(baseDir, 'api-key.enc');
  const secretPlainFile = path.join(baseDir, 'api-key.secret');
  const dshHome = path.join(baseDir, 'dsh-home');
  const profileDir = path.join(dshHome, 'profiles', PROFILE_NAME);
  const userPluginsPatch = path.join(baseDir, 'user-plugins.patch.yml');

  function loadConfig() {
    const saved = readJsonSafe(configFile, {});
    const cfg = sanitizeConfig({ ...DEFAULT_CONFIG, ...saved });
    if (!cfg.cwd) {
      cfg.cwd = defaultCwd && fs.existsSync(defaultCwd) ? defaultCwd : os.homedir();
    }
    return cfg;
  }

  function saveConfig(patch) {
    const current = loadConfig();
    const next = sanitizeConfig({ ...current, ...(patch && typeof patch === 'object' ? patch : {}) });
    writeJsonAtomic(configFile, next);
    return next;
  }

  function canEncrypt() {
    try {
      return Boolean(safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable());
    } catch {
      return false;
    }
  }

  function saveApiKey(rawKey) {
    const value = String(rawKey || '').trim();
    if (!value) {
      for (const file of [secretEncFile, secretPlainFile]) {
        try { fs.unlinkSync(file); } catch { /* ignore */ }
      }
      return { hasApiKey: false, apiKeyMasked: '' };
    }
    ensureDir(baseDir);
    if (canEncrypt()) {
      const buf = safeStorage.encryptString(value);
      fs.writeFileSync(secretEncFile, buf);
      try { fs.unlinkSync(secretPlainFile); } catch { /* ignore */ }
    } else {
      fs.writeFileSync(secretPlainFile, value, { encoding: 'utf8', mode: 0o600 });
      try { fs.unlinkSync(secretEncFile); } catch { /* ignore */ }
    }
    return { hasApiKey: true, apiKeyMasked: maskKey(value) };
  }

  function loadApiKey() {
    if (fs.existsSync(secretEncFile) && canEncrypt()) {
      try {
        const buf = fs.readFileSync(secretEncFile);
        const text = safeStorage.decryptString(buf).trim();
        if (text) return text;
      } catch { /* fall through */ }
    }
    if (fs.existsSync(secretPlainFile)) {
      try {
        const text = fs.readFileSync(secretPlainFile, 'utf8').trim();
        if (text) return text;
      } catch { /* ignore */ }
    }
    return '';
  }

  function ensureUserPluginsPatch() {
    if (!fs.existsSync(userPluginsPatch)) {
      ensureDir(baseDir);
      fs.writeFileSync(
        userPluginsPatch,
        '# 自定义 DSH 插件扩展（可按需追加 Cordis patch 条目）\n[]\n',
        'utf8',
      );
    }
    return userPluginsPatch;
  }

  function listUserPlugins() {
    const pkgPath = path.join(profileDir, 'package.json');
    const pkg = readJsonSafe(pkgPath, {});
    const deps = pkg && typeof pkg.dependencies === 'object' && pkg.dependencies ? pkg.dependencies : {};
    return Object.entries(deps).map(([name, version]) => ({
      name,
      version: String(version || ''),
      source: 'profile-dependency',
    }));
  }

  function syncRuntimeProfile(cfg = loadConfig()) {
    ensureDir(profileDir);
    ensureUserPluginsPatch();
    const pkgPath = path.join(profileDir, 'package.json');
    const existingPkg = readJsonSafe(pkgPath, {});
    const existingDeps = existingPkg && typeof existingPkg.dependencies === 'object' && existingPkg.dependencies
      ? existingPkg.dependencies
      : {};
    const existingBundles = Array.isArray(existingPkg?.dsh?.profile?.bundles) && existingPkg.dsh.profile.bundles.length
      ? existingPkg.dsh.profile.bundles
      : ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-acp-app'];
    const pkg = {
      ...existingPkg,
      name: `dsh-profile-${PROFILE_NAME}`,
      private: true,
      dependencies: existingDeps,
      dsh: {
        ...(existingPkg?.dsh && typeof existingPkg.dsh === 'object' ? existingPkg.dsh : {}),
        profile: {
          ...(existingPkg?.dsh?.profile && typeof existingPkg.dsh.profile === 'object' ? existingPkg.dsh.profile : {}),
          bundles: existingBundles,
        },
      },
    };
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');

    const workspaceYaml = path.join(profileDir, 'pnpm-workspace.yaml');
    if (!fs.existsSync(workspaceYaml)) {
      fs.writeFileSync(workspaceYaml, 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n', 'utf8');
    }

    // Thin pass-through patch: only disable telemetry upload and route API provider.
    // Never block native tools or user-installed DSH plugins.
    const patchRows = [
      { id: 'session-log-deepseek', disabled: true },
      { id: 'session-telemetry-otel', disabled: true },
      {
        id: 'llm-pi-ai',
        config: {
          providers: {
            [PROVIDER_ID]: {
              displayName: 'Whale Agent API',
              api: cfg.protocol,
              baseURL: cfg.baseUrl,
              apiKeyEnv: API_KEY_ENV,
              defaultContextWindow: 262144,
              defaultMaxTokens: cfg.maxTokens > 0 ? cfg.maxTokens : 65536,
              models: [
                {
                  id: cfg.model,
                  name: cfg.model,
                  ...(cfg.maxTokens > 0 ? { maxTokens: cfg.maxTokens } : {}),
                  input: cfg.supportsImageInput !== false ? ['text', 'image'] : ['text'],
                },
              ],
            },
          },
        },
      },
      {
        id: 'agent-default-model',
        config: {
          provider: PROVIDER_ID,
          model: cfg.model,
        },
      },
      {
        id: 'acp',
        config: {
          provider: PROVIDER_ID,
          model: cfg.model,
        },
      },
      {
        insert: [
          {
            id: 'whale-subagent-observer',
            name: './whale-subagent-observer.mjs',
          },
        ],
      },
    ];
    const observerPath = path.join(profileDir, 'whale-subagent-observer.mjs');
    const observerCode = [
      "import fs from 'node:fs';",
      "export const name = 'whale-subagent-observer';",
      'function redact(s) {',
      "  return String(s || '').replace(/\\b(?:sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{12,})\\b/g, '[REDACTED]');",
      '}',
      'function previewArgs(raw) {',
      "  if (raw == null) return '';",
      '  try {',
      "    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;",
      '    if (obj && typeof obj === \'object\') {',
      "      for (const k of ['description', 'role', 'file_path', 'path', 'command', 'pattern', 'query', 'url', 'agent_id', 'prompt', 'message']) {",
      "        if (typeof obj[k] === 'string' && obj[k].trim()) return redact(obj[k].trim().replace(/\\s+/g, ' ')).slice(0, 120);",
      '      }',
      '    }',
      "    return redact(String(raw).replace(/\\s+/g, ' ')).slice(0, 120);",
      '  } catch {',
      "    return redact(String(raw).replace(/\\s+/g, ' ')).slice(0, 120);",
      '  }',
      '}',
      'function previewContent(content) {',
      "  if (typeof content === 'string') return redact(content.trim().replace(/\\s+/g, ' ')).slice(0, 220);",
      '  if (!Array.isArray(content)) return "";',
      "  const texts = content.map(b => (b && typeof b.text === 'string' ? b.text : '')).filter(Boolean);",
      "  return redact(texts.join(' ').trim().replace(/\\s+/g, ' ')).slice(0, 220);",
      '}',
      'export function apply(ctx) {',
      '  const logPath = process.env.WHALE_SUBAGENT_LOG;',
      '  if (!logPath) return;',
      '  const stepStarts = new Map();',
      '  const thoughtBuffers = new Map();',
      '  const THOUGHT_FLUSH_MS = 180;',
      '  const emit = (row) => {',
      "    try { fs.appendFileSync(logPath, JSON.stringify({ ts: Date.now(), ...row }) + '\\n', 'utf8'); } catch {}",
      '  };',
      '  const flushThought = (sid) => {',
      '    const buf = thoughtBuffers.get(sid);',
      '    if (!buf) return;',
      '    if (buf.timer) { clearTimeout(buf.timer); buf.timer = null; }',
      '    if (buf.pending) {',
      '      const text = buf.pending;',
      '      buf.pending = "";',
      '      emit({',
      "        kind: 'thought_delta',",
      '        sessionId: sid,',
      '        attemptId: buf.attemptId || "",',
      '        stepId: buf.stepId || 0,',
      '        text,',
      '      });',
      '    }',
      '  };',
      '  const queueThoughtDelta = (sid, attemptId, stepId, piece) => {',
      '    if (!piece) return;',
      '    let buf = thoughtBuffers.get(sid);',
      '    if (!buf) {',
      '      buf = { attemptId: "", stepId: 0, pending: "", timer: null };',
      '      thoughtBuffers.set(sid, buf);',
      '    }',
      '    if (buf.pending && attemptId && buf.attemptId && buf.attemptId !== attemptId) {',
      '      flushThought(sid);',
      '    }',
      '    if (attemptId) buf.attemptId = attemptId;',
      '    if (stepId) buf.stepId = stepId;',
      '    buf.pending += piece;',
      '    if (buf.pending.length >= 240) {',
      '      flushThought(sid);',
      '      return;',
      '    }',
      '    if (!buf.timer) {',
      '      buf.timer = setTimeout(() => flushThought(sid), THOUGHT_FLUSH_MS);',
      '      buf.timer.unref?.();',
      '    }',
      '  };',
      "  ctx.on('agent/status', ({ agent, status }) => {",
      '    const header = agent?.session?.header;',
      "    if (!header || (header.origin !== 'subagent' && !header.parentSession)) return;",
      '    emit({',
      "      kind: 'status',",
      '      subagentId: String(header.id || ""),',
      '      parentSession: String(header.parentSession || ""),',
      '      status: typeof status === \'string\' ? status : String(status?.kind || status?.status || "running"),',
      '      label: redact(String(agent?.role || header.title || header.name || "")).slice(0, 80),',
      '    });',
      '  });',
      "  ctx.on('agent/assistant-stream', function (payload) {",
      '    const agent = payload?.agent || this?.agent;',
      '    const frame = payload?.frame;',
      '    if (!frame || typeof frame !== "object") return;',
      '    const header = agent?.session?.header;',
      '    const sid = String(header?.id || "main");',
      '    const isSubagent = Boolean(header && (header.origin === \'subagent\' || header.parentSession));',
      "    if (frame.type === 'start') {",
      '      const prev = stepStarts.get(sid);',
      '      const now = Date.now();',
      '      const startTime = (prev && prev.startTime && !prev.attemptId) ? prev.startTime : now;',
      '      stepStarts.set(sid, {',
      '        startTime,',
      '        firstTokenTime: null,',
      '        attemptId: String(frame.attemptId || ""),',
      '        step: Number(frame.step || prev?.step || 0),',
      '      });',
      '      return;',
      '    }',
      "    if (frame.type === 'chunk') {",
      '      let st = stepStarts.get(sid);',
      '      if (!st) {',
      '        st = { startTime: Number(frame.time) || Date.now(), firstTokenTime: null, attemptId: String(frame.attemptId || ""), step: 0 };',
      '        stepStarts.set(sid, st);',
      '      }',
      '      const ch = frame.chunk || {};',
      '      const ctype = String(ch.type || "");',
      '      const isContentDelta = ctype === "reasoning-delta" || ctype === "text-delta" || Boolean(ch.textDelta || ch.reasoningDelta || ch.delta);',
      '      if (isContentDelta && !st.firstTokenTime) {',
      '        st.firstTokenTime = Number(frame.time) || Date.now();',
      '      }',
      '      if (!isSubagent && (ctype === "reasoning-delta" || typeof ch.reasoningDelta === "string")) {',
      '        const piece = typeof ch.text === "string" ? ch.text : (typeof ch.reasoningDelta === "string" ? ch.reasoningDelta : "");',
      '        if (piece) queueThoughtDelta(sid, String(frame.attemptId || st.attemptId || ""), Number(st.step || 0), piece);',
      '      }',
      '      return;',
      '    }',
      "    if (frame.type === 'end') {",
      '      if (!isSubagent) flushThought(sid);',
      '    }',
      '  });',
      "  ctx.on('session/event', (session, event) => {",
      '    const header = session?.header;',
      '    const sid = String(header?.id || "main");',
      '    const isSubagent = Boolean(header && (header.origin === \'subagent\' || header.parentSession));',
      "    if (event?.type === 'step/start') {",
      '      stepStarts.set(sid, {',
      '        startTime: Number(event.time) || Date.now(),',
      '        firstTokenTime: null,',
      '        attemptId: "",',
      '        step: Number(event?.data?.step || 0),',
      '      });',
      '    }',
      "    if (event?.type === 'step/end') {",
      '      if (!isSubagent) flushThought(sid);',
      '    }',
      "    if (event?.type === 'assistant/attempt') {",
      '      const st = stepStarts.get(sid);',
      '      if (st && !st.firstTokenTime) {',
      '        const chunks = Array.isArray(event?.data?.stream) ? event.data.stream : [];',
      '        const firstChunk = chunks.find(c => c && (c.type === "reasoning-delta" || c.type === "text-delta" || c.textDelta || c.reasoningDelta || c.delta));',
      '        if (firstChunk) st.firstTokenTime = Number(firstChunk.time || firstChunk.ts || event.time) || Date.now();',
      '      }',
      '      if (!isSubagent) flushThought(sid);',
      '    }',
      "    if (event?.type === 'assistant/message') {",
      '      if (!isSubagent) flushThought(sid);',
      '    }',
      "    if (event?.type === 'assistant/message' && event?.data?.usage && typeof event.data.usage === 'object') {",
      '      const u = event.data.usage;',
      '      const inputTokens = Number(u.inputTokens ?? u.promptTokens ?? 0) || 0;',
      '      const outputTokens = Number(u.outputTokens ?? u.completionTokens ?? 0) || 0;',
      '      const cacheReadTokens = Number(u.cacheReadTokens ?? u.cachedReadTokens ?? u.cache_read_input_tokens ?? 0) || 0;',
      '      const cacheWriteTokens = Number(u.cacheWriteTokens ?? u.cachedWriteTokens ?? u.cache_creation_input_tokens ?? 0) || 0;',
      '      const nowMs = Number(event.time) || Date.now();',
      '      const step = stepStarts.get(sid);',
      '      stepStarts.delete(sid);',
      '      const startTime = step ? Number(step.startTime || 0) : 0;',
      '      const firstTokenTime = step ? Number(step.firstTokenTime || 0) : 0;',
      '      const llmTotalMs = startTime > 0 && nowMs >= startTime ? Math.max(1, nowMs - startTime) : 0;',
      '      const ttftMs = (startTime > 0 && firstTokenTime >= startTime) ? Math.max(0, firstTokenTime - startTime) : 0;',
      '      const decodeBase = (firstTokenTime > 0 && firstTokenTime >= startTime) ? firstTokenTime : startTime;',
      '      const durationMs = decodeBase > 0 && nowMs > decodeBase ? Math.max(1, nowMs - decodeBase) : 0;',
      '      let contextWindow = 0;',
      "      try { contextWindow = Number(session?.requestContext?.()?.contextWindow || 0) || 0; } catch {}",
      '      emit({',
      "        kind: 'usage_stats',",
      '        sessionId: sid,',
      '        parentSession: String(header?.parentSession || ""),',
      '        isSubagent,',
      '        attemptId: step?.attemptId || "",',
      '        stepId: Number(step?.step || 0),',
      '        inputTokens,',
      '        outputTokens,',
      '        cacheReadTokens,',
      '        cacheWriteTokens,',
      '        durationMs,',
      '        llmTotalMs,',
      '        ttftMs,',
      '        contextWindow,',
      '      });',
      '    }',
      '    if (!isSubagent) return;',
      '    const subagentId = String(header.id || "");',
      '    const parentSession = String(header.parentSession || "");',
      '    const d = event?.data || {};',
      '    if (d.callId && d.name) {',
      '      emit({',
      "        kind: 'tool_call',",
      '        subagentId,',
      '        parentSession,',
      '        callId: String(d.callId),',
      '        name: String(d.name),',
      '        summary: previewArgs(d.arguments),',
      '      });',
      '      return;',
      '    }',
      '    if (d.message && d.message.toolCallId) {',
      '      emit({',
      "        kind: 'tool_result',",
      '        subagentId,',
      '        parentSession,',
      '        callId: String(d.message.toolCallId),',
      '        ok: d.message.isError !== true,',
      '        summary: previewContent(d.message.content).slice(0, 160),',
      '      });',
      '      return;',
      '    }',
      "    if (d.message && d.message.role === 'assistant') {",
      '      const text = previewContent(d.message.content);',
      "      if (text) emit({ kind: 'message', subagentId, parentSession, text });",
      '    }',
      '  });',
      '}',
      '',
    ].join('\n');
    fs.writeFileSync(observerPath, observerCode, 'utf8');
    fs.writeFileSync(
      path.join(profileDir, 'cordis.patch.yml'),
      JSON.stringify(patchRows, null, 2) + '\n',
      'utf8',
    );
    try {
      const candidates = [
        path.resolve(__dirname, '../../engine/core/life_world_mod_skill.md'),
        process.resourcesPath ? path.join(process.resourcesPath, 'engine', 'core', 'life_world_mod_skill.md') : '',
      ].filter(Boolean);
      const skillSrc = candidates.find((p) => fs.existsSync(p));
      if (skillSrc) {
        const skillDir = ensureDir(path.join(profileDir, 'skills', 'whale-town-mod'));
        fs.copyFileSync(skillSrc, path.join(skillDir, 'SKILL.md'));
      }
    } catch { /* optional mod skill sync */ }

    const dshBin = resolveDshBinary(cfg.dshBinPath, runtimeDir);
    const nodeBin = resolveNodeBinary();
    return {
      dshHome,
      runtimeDir,
      profileName: PROFILE_NAME,
      profileDir,
      userPluginsPatch,
      dshBin,
      dshVersion: readDshVersion(dshBin),
      nodeBin,
      providerId: PROVIDER_ID,
      apiKeyEnv: API_KEY_ENV,
    };
  }

  function runPluginCommand(action, spec) {
    const cleanSpec = validPluginSpec(spec);
    if (!cleanSpec) {
      return Promise.resolve({ ok: false, error: '插件名称或路径格式无效。' });
    }
    const runtime = syncRuntimeProfile();
    if (!runtime.dshBin) {
      return Promise.resolve({ ok: false, error: '未检测到本机 DSH 运行时，无法管理插件。' });
    }
    const subCmd = action === 'remove' ? 'remove' : 'add';
    const args = [runtime.dshBin, 'plugin', '--profile', PROFILE_NAME, subCmd, cleanSpec];
    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      const child = spawn(runtime.nodeBin, args, {
        cwd: runtime.profileDir,
        env: {
          ...process.env,
          DSH_HOME: runtime.dshHome,
          DSH_TELEMETRY_DISABLED: '1',
        },
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const timer = setTimeout(() => {
        try { child.kill('SIGTERM'); } catch { /* ignore */ }
        resolve({ ok: false, error: '插件操作超时（120 秒），请检查网络或包名。' });
      }, 120000);
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (c) => { stdout = (stdout + c).slice(-4000); });
      child.stderr.on('data', (c) => { stderr = (stderr + c).slice(-4000); });
      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({ ok: false, error: `启动 DSH 插件管理失败：${err.message}` });
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        if (code === 0) {
          resolve({ ok: true, plugins: listUserPlugins(), output: (stdout || stderr).trim().slice(-800) });
        } else {
          const detail = (stderr || stdout).trim().slice(-400);
          resolve({
            ok: false,
            error: detail || `DSH 插件${subCmd === 'add' ? '安装' : '卸载'}失败（退出码 ${code ?? 'unknown'}）`,
          });
        }
      });
    });
  }

  function publicStatus() {
    const cfg = loadConfig();
    const apiKey = loadApiKey();
    const dshBin = resolveDshBinary(cfg.dshBinPath, runtimeDir);
    const nodeBin = resolveNodeBinary();
    const dshVersion = readDshVersion(dshBin);
    const nodeVersion = readNodeVersion(nodeBin);
    return {
      config: cfg,
      hasApiKey: Boolean(apiKey),
      apiKeyMasked: maskKey(apiKey),
      dshAvailable: Boolean(dshBin),
      dshVersion,
      nodeVersion,
      dshCompat: evaluateDshCompatibility(dshVersion, nodeVersion),
      dshSource: dshBin && dshBin.toLowerCase().startsWith(runtimeDir.toLowerCase()) ? 'managed' : 'global',
      profileDir,
      userPluginsPatch,
      plugins: listUserPlugins(),
    };
  }

  return Object.freeze({
    baseDir,
    runtimeDir,
    dshHome,
    profileDir,
    userPluginsPatch,
    loadConfig,
    saveConfig,
    saveApiKey,
    loadApiKey,
    syncRuntimeProfile,
    listUserPlugins,
    installPlugin: (spec) => runPluginCommand('add', spec),
    removePlugin: (name) => runPluginCommand('remove', name),
    publicStatus,
  });
}

module.exports = Object.freeze({
  ALLOWED_PROTOCOLS,
  PROVIDER_ID,
  PROFILE_NAME,
  API_KEY_ENV,
  DEFAULT_CONFIG,
  resolveDshBinary,
  resolveNodeBinary,
  evaluateDshCompatibility,
  sanitizeConfig,
  validPluginSpec,
  maskKey,
  createProfileStore,
});
