'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { createProfileStore } = require('./profile');
const { createAcpClient, normalizePromptImages } = require('./acp-client');
const {
  createThoughtTranslator,
  needsChineseTranslation,
  splitLongSegment,
} = require('./thought-translator');

const READ_ONLY_KINDS = new Set(['read', 'search', 'think']);
const MAX_HISTORY_TASKS = 40;
const MAX_PROJECT_SESSIONS = 24;
const MAX_STEPS_PER_TASK = 600;
const MAX_TIMELINE_ITEMS = 1200;
const RECENT_FULL_HISTORY_TASKS = 6;
const OLDER_HISTORY_TIMELINE_ITEMS = 200;
const PERSISTED_STEPS_TAIL = 30;
const MAX_OUTPUT_CHARS = 48000;

function isAlreadyInFlightError(err) {
  return /already in flight/i.test(String(err?.message || ''));
}

function calcCacheHitPct(cacheReadTokens, promptTotalTokens) {
  const cr = Math.max(0, Number(cacheReadTokens) || 0);
  const total = Math.max(0, Number(promptTotalTokens) || 0);
  if (total <= 0) return null;
  if (cr <= 0) return 0;
  if (cr >= total) return 100;
  const floored = Math.floor((cr / total) * 1000) / 10;
  return Math.min(99.9, Math.max(0, floored));
}

function emptyUsage() {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    mainInputTokens: 0,
    mainOutputTokens: 0,
    mainCacheReadTokens: 0,
    mainCacheWriteTokens: 0,
    subagentInputTokens: 0,
    subagentOutputTokens: 0,
    subagentCacheReadTokens: 0,
    subagentCacheWriteTokens: 0,
    lastCacheHitPct: null,
    lastStepPromptTokens: 0,
    lastStepCacheReadTokens: 0,
    lastStepUncachedInputTokens: 0,
    mainAvgCacheHitPct: null,
    mainStepsWithUsage: 0,
    subagentStepsWithUsage: 0,
    decodeMs: 0,
    lastTokensPerSec: 0,
    avgTokensPerSec: 0,
    contextUsed: 0,
    contextSize: 0,
    stepsWithUsage: 0,
  };
}

function emptyTiming() {
  return {
    llmMs: 0,
    toolMs: 0,
    approvalWaitMs: 0,
  };
}

function isTimeoutError(err) {
  return err?.code === 'PROMPT_TIMEOUT' || /调用超时/.test(String(err?.message || ''));
}

function detectStuckLoop(completedSteps, { repeatLimit = 4, failLimit = 3 } = {}) {
  const list = Array.isArray(completedSteps) ? completedSteps : [];
  const normKey = (s) => `${String(s?.title || '').trim().toLowerCase()}|${String(s?.inputSummary || '').trim()}`;

  if (repeatLimit > 0 && list.length >= repeatLimit) {
    const tail = list.slice(-repeatLimit);
    const firstInput = String(tail[0]?.inputSummary || '').trim();
    const firstKey = normKey(tail[0]);
    if (firstInput && tail.every(s => normKey(s) === firstKey)) {
      const last = tail[tail.length - 1];
      return {
        stuck: true,
        kind: 'repeat_loop',
        reason: `检测到 Agent 连续 ${repeatLimit} 次重复执行相同操作（${last.summaryText || last.title || '工具调用'}），已自动暂停以防原地打转。`,
      };
    }
  }

  if (failLimit > 0 && list.length >= failLimit) {
    const failTail = list.slice(-failLimit);
    const firstKey = normKey(failTail[0]);
    if (failTail.every(s => s?.status === 'failed' && normKey(s) === firstKey)) {
      const last = failTail[failTail.length - 1];
      return {
        stuck: true,
        kind: 'error_loop',
        reason: `检测到 Agent 连续失败（${last.summaryText || last.title || '工具调用'}），已自动暂停以防空转。`,
      };
    }
    if (list.length >= failLimit + 1 && list.slice(-(failLimit + 1)).every(s => s?.status === 'failed')) {
      const last = list[list.length - 1];
      return {
        stuck: true,
        kind: 'error_loop',
        reason: `检测到 Agent 连续失败（${last.summaryText || last.title || '工具调用'}），已自动暂停以防空转。`,
      };
    }
  }

  return { stuck: false, reason: '' };
}

const SNAPSHOT_SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', 'dist', 'build', '.next']);
const SNAPSHOT_SECRET_RE = /(?:^|\/|\\)\.env\b|\.(?:key|pem|pfx|p12)$/i;

function collectWorkspaceSnapshot(cwd) {
  const root = String(cwd || '').trim();
  if (!root) return '';
  try {
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) return '';
  } catch {
    return '';
  }

  try {
    const gitRes = spawnSync('git', ['status', '--short'], {
      cwd: root,
      timeout: 2500,
      windowsHide: true,
      encoding: 'utf8',
    });
    if (gitRes.status === 0 && typeof gitRes.stdout === 'string' && gitRes.stdout.trim()) {
      const lines = gitRes.stdout
        .split(/\r?\n/)
        .map(line => line.trimEnd())
        .filter(line => line && !SNAPSHOT_SECRET_RE.test(line))
        .slice(0, 25);
      if (lines.length) {
        return `Git 变更状态：\n${lines.join('\n')}`;
      }
    }
  } catch { /* fallback to directory scan */ }

  const entries = [];
  const walk = (dir, relBase, depth) => {
    if (entries.length >= 150) return;
    let items;
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (entries.length >= 150) break;
      const name = item.name;
      if (SNAPSHOT_SECRET_RE.test(name)) continue;
      if (item.isDirectory() && SNAPSHOT_SKIP_DIRS.has(name)) continue;
      const full = path.join(dir, name);
      const rel = relBase ? `${relBase}/${name}` : name;
      try {
        const st = fs.lstatSync(full);
        if (st.isSymbolicLink()) continue;
        entries.push({ rel: item.isDirectory() ? `${rel}/` : rel, mtimeMs: st.mtimeMs || 0 });
        if (item.isDirectory() && depth < 1) {
          walk(full, rel, depth + 1);
        }
      } catch { /* ignore unreadable entries */ }
    }
  };
  walk(root, '', 0);
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const top = entries.slice(0, 20).map(e => `- ${e.rel}`);
  return top.length ? `最近修改的文件/目录（按时间倒序）：\n${top.join('\n')}` : '';
}

function kindLabel(kind) {
  const labels = {
    read: '读取文件',
    search: '搜索内容',
    edit: '修改文件',
    delete: '删除文件',
    move: '移动/重命名',
    execute: '执行终端命令',
    fetch: '访问网络',
    think: '分析思考',
    subagent: '子代理',
    switch_mode: '切换模式',
    other: '工具操作',
  };
  return labels[kind] || '工具操作';
}

function normPath(p) {
  const clean = path.resolve(String(p || '').trim());
  return process.platform === 'win32' ? clean.toLowerCase() : clean;
}

function deriveTitle(explicitTitle, cwd, prompt) {
  const cleanTitle = String(explicitTitle || '').trim().replace(/\s+/g, ' ').slice(0, 48);
  if (cleanTitle) return cleanTitle;
  const folder = cwd ? path.basename(cwd) : '';
  const firstLine = String(prompt || '').trim().split(/\r?\n/)[0].slice(0, 24);
  if (folder && firstLine) return `${folder} · ${firstLine}`.slice(0, 48);
  return folder || firstLine || '新项目会话';
}

function createDshAgentManager({
  userDataDir,
  defaultCwd = '',
  safeStorage = null,
  showApprovalDialog = null,
  emitEvent = () => {},
  createClient = createAcpClient,
  translateThought = null,
  fetchAttachment = null,
  extractAttachmentText = null,
  log = () => {},
  stopGraceMs = 4000,
  stuckRepeatLimit = 4,
  stuckFailLimit = 3,
  maxStepsPerTask = MAX_STEPS_PER_TASK,
  maxTimelineItems = MAX_TIMELINE_ITEMS,
}) {
  const effectiveMaxSteps = Math.max(10, Math.floor(Number(maxStepsPerTask) || MAX_STEPS_PER_TASK));
  const effectiveMaxTimeline = Math.max(10, Math.floor(Number(maxTimelineItems) || MAX_TIMELINE_ITEMS));
  const rootDir = path.join(userDataDir, 'dsh-agent');
  const stagedFilesDir = path.join(rootDir, 'staged-files');
  const MAX_STAGED_TASK_DIRS = 12;
  const EXTRACTABLE_BINARY_EXTS = new Set(['.pdf', '.docx', '.pptx', '.xlsx']);
  const historyFile = path.join(rootDir, 'history.json');
  const sessionsFile = path.join(rootDir, 'sessions.json');
  const store = createProfileStore({ rootDir, safeStorage, defaultCwd });

  let client = null;
  let clientSignature = '';
  let lastContinuity = null;
  let activeTask = null;
  let activeRunPromise = null;
  let terminalTaskId = '';
  let terminalSteps = [];
  let seenTerminalIds = new Set();
  let seenStepTaskId = '';
  let seenStepIds = new Set();
  let pendingApproval = null;
  let pendingApprovalResolver = null;
  let taskApprovedKinds = new Set();
  let toolApprovalWaits = new Map();
  let pendingMainLlmTiming = null;
  const manualTranslateInFlight = new Set();
  let tasks = loadHistory();
  let sessions = loadSessions();
  let currentSessionId = sessions[0]?.id || '';

  const thoughtTranslator = createThoughtTranslator({
    translateFn: translateThought,
    maxConcurrency: 3,
    maxCharsPerTask: 500000,
    onUpdate({ taskId, thoughtId, translatedText, translating }) {
      const targetTask = (activeTask && activeTask.id === taskId)
        ? activeTask
        : tasks.find(t => t.id === taskId);
      if (!targetTask || !Array.isArray(targetTask.timeline)) return;
      const thItem = targetTask.timeline.find(it => it && it.type === 'thought' && it.id === thoughtId);
      if (!thItem) return;
      thItem.translatedText = String(translatedText || '');
      delete thItem.translatedSegments;
      thItem.translating = Boolean(translating);
      thItem.updatedAt = Date.now();
      if (targetTask !== activeTask && !translating) {
        saveHistory();
      }
      publish('delta', {
        taskId,
        kind: 'thought_translation',
        thoughtId,
        translatedText: thItem.translatedText,
        translating: Boolean(translating),
      });
    },
  });

  function clearTranslatingFlags(taskId = '', { emit = true } = {}) {
    let changed = false;
    const targets = taskId
      ? [activeTask?.id === taskId ? activeTask : null, tasks.find(t => t.id === taskId) || null].filter(Boolean)
      : [activeTask, ...tasks].filter(Boolean);
    const seen = new Set();
    for (const target of targets) {
      if (seen.has(target.id)) continue;
      seen.add(target.id);
      if (!Array.isArray(target.timeline)) continue;
      for (const it of target.timeline) {
        if (it && it.type === 'thought' && it.translating) {
          it.translating = false;
          changed = true;
          if (emit) {
            publish('delta', {
              taskId: target.id,
              kind: 'thought_translation',
              thoughtId: it.id,
              translatedText: String(it.translatedText || ''),
              translating: false,
            });
          }
        }
      }
    }
    if (changed) saveHistory();
    return changed;
  }

  function stripTimelineItem(item) {
    if (!item || typeof item !== 'object') return item;
    if (item.type !== 'thought' || !Object.hasOwn(item, 'translatedSegments')) return item;
    const copy = { ...item };
    delete copy.translatedSegments;
    return copy;
  }

  function maybeTranslateThought(task, thoughtItem, finalized) {
    if (!task || !thoughtItem || !thoughtItem.id || !thoughtItem.text) return;
    if (store.loadConfig().translateThought === false) return;
    thoughtTranslator.feed(task.id, thoughtItem.id, thoughtItem.text, {
      finalized: Boolean(finalized),
      contextHint: task.projectTitle || '',
    });
  }

  function finalizeOpenThoughtTranslation(task) {
    if (!task || !Array.isArray(task.timeline) || !task.timeline.length) return;
    const last = task.timeline[task.timeline.length - 1];
    if (last && last.type === 'thought') {
      maybeTranslateThought(task, last, true);
    }
  }

  function writeJsonAtomic(filePath, data, { compact = false } = {}) {
    try {
      fs.mkdirSync(rootDir, { recursive: true });
      const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
      const payload = compact ? JSON.stringify(data) : (JSON.stringify(data, null, 2) + '\n');
      fs.writeFileSync(tmp, payload, 'utf8');
      fs.renameSync(tmp, filePath);
    } catch { /* non-fatal */ }
  }

  function loadHistory() {
    try {
      if (!fs.existsSync(historyFile)) return [];
      const raw = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
      const list = Array.isArray(raw?.tasks) ? raw.tasks : [];
      return list.slice(0, MAX_HISTORY_TASKS).map(row => ({
        ...row,
        status: ['starting', 'running', 'awaiting_approval'].includes(row?.status) ? 'interrupted' : (row?.status || 'completed'),
        totalSteps: Math.max(Number(row?.totalSteps) || 0, Number(row?.stepCount) || 0, Array.isArray(row?.steps) ? row.steps.length : 0),
        timelineSeq: Math.max(Number(row?.timelineSeq) || 0, Array.isArray(row?.timeline) ? row.timeline.length : 0),
        timelineOmitted: Math.max(0, Number(row?.timelineOmitted) || 0),
        timeline: Array.isArray(row?.timeline)
          ? row.timeline.map(it => {
            if (!it || it.type !== 'thought') return it;
            const copy = stripTimelineItem(it);
            if (copy.translating) copy.translating = false;
            return copy;
          })
          : [],
      }));
    } catch {
      return [];
    }
  }

  function loadSessions() {
    try {
      if (!fs.existsSync(sessionsFile)) return [];
      const raw = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
      const list = Array.isArray(raw?.sessions) ? raw.sessions : [];
      return list
        .filter(item => item && typeof item.id === 'string' && typeof item.cwd === 'string' && item.cwd)
        .slice(0, MAX_PROJECT_SESSIONS);
    } catch {
      return [];
    }
  }

  function sanitizeFileName(rawName) {
    const base = path.basename(String(rawName || '').replace(/\\/g, '/'));
    const cleaned = base.replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 120);
    return cleaned || 'attachment.bin';
  }

  function formatFileSizeCompact(bytes) {
    const n = Math.max(0, Number(bytes) || 0);
    if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    if (n >= 1024) return `${Math.round(n / 1024)} KB`;
    return `${n} B`;
  }

  function pruneStagedFilesDir() {
    try {
      if (!fs.existsSync(stagedFilesDir)) return;
      const dirs = fs.readdirSync(stagedFilesDir, { withFileTypes: true })
        .filter(d => d.isDirectory())
        .map(d => {
          const full = path.join(stagedFilesDir, d.name);
          let mtime = 0;
          try { mtime = fs.statSync(full).mtimeMs; } catch { /* ignore */ }
          return { full, mtime };
        })
        .sort((a, b) => b.mtime - a.mtime);
      for (const stale of dirs.slice(MAX_STAGED_TASK_DIRS)) {
        try { fs.rmSync(stale.full, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    } catch { /* non-fatal cleanup */ }
  }

  function uniquePathInDir(dir, fileName) {
    const ext = path.extname(fileName);
    const stem = ext ? fileName.slice(0, -ext.length) : fileName;
    let candidate = path.join(dir, fileName);
    let idx = 2;
    while (fs.existsSync(candidate) && idx < 50) {
      candidate = path.join(dir, `${stem}_${idx}${ext}`);
      idx += 1;
    }
    return candidate;
  }

  async function prepareTaskAttachments(taskId, rawAttachments) {
    if (!Array.isArray(rawAttachments) || !rawAttachments.length) return [];
    const taskDir = path.join(stagedFilesDir, String(taskId || 'task').slice(0, 12));
    let createdTaskDir = false;
    const ensureTaskDir = () => {
      if (!createdTaskDir) {
        fs.mkdirSync(taskDir, { recursive: true });
        createdTaskDir = true;
      }
      return taskDir;
    };
    const resolved = [];
    for (const raw of rawAttachments.slice(0, 8)) {
      if (!raw || typeof raw !== 'object') continue;
      const attachmentId = String(raw.attachmentId || raw.attachment_id || '').trim();
      const validId = /^[A-Za-z0-9_-]{22}$/.test(attachmentId);
      const rawLocalPath = String(raw.localPath || raw.path || '').trim();
      const kind = String(raw.kind || 'document').trim() || 'document';
      const size = Math.max(0, Number(raw.size) || 0);
      const carriedOver = Boolean(raw.carriedOver);
      const name = sanitizeFileName(raw.name || (rawLocalPath ? path.basename(rawLocalPath) : 'attachment.bin'));
      let readablePath = '';
      let extractedPath = '';

      if (rawLocalPath && path.isAbsolute(rawLocalPath)) {
        try {
          if (fs.existsSync(rawLocalPath) && fs.statSync(rawLocalPath).isFile()) {
            readablePath = path.resolve(rawLocalPath);
          }
        } catch { /* fallback to staged download */ }
      }

      if (!readablePath && validId && typeof fetchAttachment === 'function') {
        try {
          const dl = await fetchAttachment(attachmentId);
          if (dl?.ok && dl.buffer && (Buffer.isBuffer(dl.buffer) || dl.buffer instanceof Uint8Array)) {
            const target = uniquePathInDir(ensureTaskDir(), name);
            fs.writeFileSync(target, dl.buffer);
            readablePath = target;
          }
        } catch (err) {
          log('Failed to stage agent attachment', name, err?.message || String(err));
        }
      }

      const ext = path.extname(name || readablePath).toLowerCase();
      if (EXTRACTABLE_BINARY_EXTS.has(ext) && validId && typeof extractAttachmentText === 'function') {
        try {
          const extRes = await extractAttachmentText(attachmentId);
          const text = extRes?.ok && typeof extRes.text === 'string' ? extRes.text.trim() : '';
          if (text) {
            const target = uniquePathInDir(ensureTaskDir(), `${name}.extracted.txt`);
            fs.writeFileSync(target, text, 'utf8');
            extractedPath = target;
          }
        } catch (err) {
          log('Failed to extract text companion for attachment', name, err?.message || String(err));
        }
      }

      if (readablePath || extractedPath || name) {
        resolved.push({
          name,
          kind,
          size,
          readablePath,
          extractedPath,
          carriedOver,
        });
      }
    }
    if (createdTaskDir) {
      pruneStagedFilesDir();
    }
    return resolved;
  }

  function formatAttachmentsPromptBlock(resolvedFiles) {
    const entries = (Array.isArray(resolvedFiles) ? resolvedFiles : [])
      .filter(f => f && (f.kind !== 'image' || f.readablePath));
    if (!entries.length) return '';
    const lines = ['[用户随消息附带的本地文件 — 请直接读取以下绝对路径，切勿全盘搜索]'];
    for (const f of entries) {
      const meta = [];
      if (f.size > 0) meta.push(formatFileSizeCompact(f.size));
      if (f.carriedOver) meta.push('上一轮聊天刚发送，按需参考');
      const metaSuffix = meta.length ? `（${meta.join(' · ')}）` : '';
      lines.push(`- ${f.name}${metaSuffix}`);
      if (f.readablePath) {
        lines.push(`  可读路径：${f.readablePath}`);
      } else {
        lines.push('  可读路径：暂未解析到本机路径');
      }
      if (f.extractedPath) {
        lines.push(`  已提取纯文本副本：${f.extractedPath}`);
      }
    }
    return lines.join('\n');
  }

  function saveHistory() {
    const slimTasks = tasks.slice(0, MAX_HISTORY_TASKS).map((t, idx) => {
      const cleanedTimeline = Array.isArray(t.timeline) ? t.timeline.map(stripTimelineItem) : [];
      const maxLen = idx < RECENT_FULL_HISTORY_TASKS
        ? effectiveMaxTimeline
        : Math.min(effectiveMaxTimeline, OLDER_HISTORY_TIMELINE_ITEMS);
      const trimmed = trimTimelineToLimit(cleanedTimeline, maxLen, Math.max(0, Number(t.timelineOmitted) || 0));
      const totalSteps = Math.max(Number(t.totalSteps) || 0, Number(t.stepCount) || 0, Array.isArray(t.steps) ? t.steps.length : 0);
      return {
        ...t,
        totalSteps,
        stepCount: totalSteps,
        steps: Array.isArray(t.steps) ? t.steps.slice(-PERSISTED_STEPS_TAIL) : [],
        timeline: trimmed.timeline,
        timelineOmitted: trimmed.omitted,
      };
    });
    writeJsonAtomic(historyFile, { version: 1, tasks: slimTasks }, { compact: true });
  }

  function saveSessions() {
    writeJsonAtomic(sessionsFile, {
      version: 1,
      currentSessionId,
      sessions: sessions.slice(0, MAX_PROJECT_SESSIONS),
    });
  }

  function findSession(id) {
    if (!id) return null;
    return sessions.find(s => s.id === id) || null;
  }

  function touchSession(session) {
    const idx = sessions.findIndex(s => s.id === session.id);
    if (idx !== -1) sessions.splice(idx, 1);
    sessions.unshift(session);
    if (sessions.length > MAX_PROJECT_SESSIONS) sessions = sessions.slice(0, MAX_PROJECT_SESSIONS);
    saveSessions();
  }

  function getActivitySummary() {
    const isRunning = Boolean(activeTask && ['starting', 'running', 'awaiting_approval'].includes(activeTask.status));
    if (!isRunning) {
      return {
        running: false,
        phase: 'idle',
        lastFinishedAt: Number(tasks[0]?.finishedAt || 0),
      };
    }
    const startedAt = Number(activeTask.startedAt || 0);
    const elapsedMin = startedAt > 0 ? Math.max(0, Math.round((Date.now() - startedAt) / 60000)) : 0;
    const stepCount = Math.max(Number(activeTask.totalSteps) || 0, Array.isArray(activeTask.steps) ? activeTask.steps.length : 0);
    return {
      running: true,
      phase: pendingApproval ? 'awaiting_approval' : String(activeTask.status || 'running'),
      taskId: String(activeTask.id || ''),
      projectTitle: String(activeTask.projectTitle || '').slice(0, 48),
      prompt: String(activeTask.prompt || '').replace(/\s+/g, ' ').trim().slice(0, 100),
      stepCount,
      startedAt,
      elapsedMin,
      awaitingApproval: Boolean(pendingApproval),
      approvalSummary: pendingApproval ? String(pendingApproval.summaryText || pendingApproval.title || '').slice(0, 60) : '',
    };
  }

  function listSessionsForRouting() {
    const isBusy = Boolean(activeTask && ['starting', 'running', 'awaiting_approval'].includes(activeTask.status));
    const runningPrompt = isBusy ? String(activeTask.prompt || '').replace(/\s+/g, ' ').slice(0, 140) : '';
    const runningStepCount = isBusy
      ? Math.max(Number(activeTask.totalSteps) || 0, Array.isArray(activeTask.steps) ? activeTask.steps.length : 0)
      : 0;
    const runningElapsedMin = isBusy && activeTask.startedAt
      ? Math.max(0, Math.round((Date.now() - Number(activeTask.startedAt)) / 60000))
      : 0;
    const awaitingApproval = Boolean(isBusy && pendingApproval);
    return sessions.slice(0, 8).map(s => {
      const isRunning = Boolean(isBusy && activeTask.projectSessionId === s.id);
      const taskCount = Number(s.taskCount || 0);
      return {
        id: s.id,
        title: s.title,
        cwd: s.cwd,
        lastSummary: String(s.lastSummary || '').slice(0, 120),
        taskCount,
        hasContext: Boolean(s.dshSessionId && taskCount > 0),
        isCurrent: s.id === currentSessionId,
        isRunning,
        runningPrompt: isRunning ? runningPrompt : '',
        ...(isRunning ? { runningStepCount, runningElapsedMin, awaitingApproval } : {}),
        updatedAt: Number(s.updatedAt || 0),
      };
    });
  }

  function snapshot() {
    const status = store.publicStatus();
    const currentSess = findSession(currentSessionId);
    return {
      ...status,
      phase: pendingApproval
        ? 'awaiting_approval'
        : activeTask
          ? activeTask.status
          : (client && !client.isClosed ? 'ready' : 'idle'),
      sessionId: client && !client.isClosed ? client.sessionId : (currentSess?.dshSessionId || ''),
      continuity: lastContinuity ? { ...lastContinuity } : null,
      currentSessionId,
      currentSession: currentSess ? { ...currentSess } : null,
      sessions: sessions.map(s => ({
        id: s.id,
        title: s.title,
        cwd: s.cwd,
        dshSessionId: s.dshSessionId || '',
        lastSummary: s.lastSummary || '',
        taskCount: s.taskCount || 0,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      })),
      routingSessions: listSessionsForRouting(),
      activeTask: activeTask ? {
        ...activeTask,
        stepCount: Math.max(Number(activeTask.totalSteps) || 0, activeTask.steps.length),
        totalSteps: Math.max(Number(activeTask.totalSteps) || 0, activeTask.steps.length),
        timelineOmitted: Math.max(0, Number(activeTask.timelineOmitted) || 0),
        steps: [...activeTask.steps],
        subagents: Array.isArray(activeTask.subagents)
          ? activeTask.subagents.map(sa => ({ ...sa, steps: [...(sa.steps || [])] }))
          : [],
        timeline: Array.isArray(activeTask.timeline) ? activeTask.timeline.map(stripTimelineItem) : [],
        usage: activeTask.usage ? { ...activeTask.usage } : null,
        timing: activeTask.timing ? { ...activeTask.timing } : null,
      } : null,
      pendingApproval: pendingApproval ? { ...pendingApproval } : null,
      tasks: tasks.slice(0, 20).map((t, idx) => {
        const totalSteps = Math.max(Number(t.totalSteps) || 0, Number(t.stepCount) || 0, Array.isArray(t.steps) ? t.steps.length : 0);
        const maxLen = idx < RECENT_FULL_HISTORY_TASKS
          ? effectiveMaxTimeline
          : Math.min(effectiveMaxTimeline, OLDER_HISTORY_TIMELINE_ITEMS);
        const trimmed = trimTimelineToLimit(
          (Array.isArray(t.timeline) ? t.timeline : []).map(stripTimelineItem),
          maxLen,
          Math.max(0, Number(t.timelineOmitted) || 0),
        );
        return {
          id: t.id,
          projectSessionId: t.projectSessionId || '',
          projectTitle: t.projectTitle || '',
          source: t.source,
          prompt: t.prompt,
          cwd: t.cwd,
          status: t.status,
          stopReason: t.stopReason || '',
          continuityMode: t.continuityMode || '',
          resumeError: t.resumeError || '',
          startedAt: t.startedAt,
          finishedAt: t.finishedAt || null,
          thoughtSummary: t.thoughtSummary || '',
          stepCount: totalSteps,
          totalSteps,
          fileCount: Math.max(0, Number(t.fileCount) || 0),
          imageCount: Math.max(0, Number(t.imageCount) || 0),
          steps: Array.isArray(t.steps) ? t.steps.slice(-24) : [],
          subagents: Array.isArray(t.subagents)
            ? t.subagents.slice(-12).map(sa => ({ ...sa, steps: [...(sa.steps || [])].slice(-20) }))
            : [],
          timeline: trimmed.timeline,
          timelineOmitted: trimmed.omitted,
          usage: t.usage ? { ...t.usage } : null,
          timing: t.timing ? { ...t.timing } : null,
          output: t.output || '',
          error: t.error || '',
        };
      }),
    };
  }

  function publish(eventName = 'state', payload = null) {
    try {
      emitEvent(eventName, payload ?? snapshot());
    } catch { /* ignore */ }
  }

  function upsertTask(task) {
    const idx = tasks.findIndex(item => item.id === task.id);
    if (idx === -1) tasks.unshift(task);
    else tasks[idx] = task;
    if (tasks.length > MAX_HISTORY_TASKS) tasks = tasks.slice(0, MAX_HISTORY_TASKS);
  }

  function ensureTimeline(task) {
    if (!Array.isArray(task.timeline)) task.timeline = [];
    return task.timeline;
  }

  function nextTimelineSeq(task) {
    const cur = Math.max(Number(task.timelineSeq) || 0, Array.isArray(task.timeline) ? task.timeline.length : 0);
    task.timelineSeq = cur + 1;
    return task.timelineSeq;
  }

  function trimTimelineToLimit(items, maxLen, existingOmitted = 0) {
    if (!Array.isArray(items) || items.length <= maxLen) {
      return { timeline: Array.isArray(items) ? items : [], omitted: Math.max(0, Number(existingOmitted) || 0) };
    }
    const kept = items.slice();
    let dropped = 0;
    while (kept.length > maxLen) {
      const evictIdx = kept.findIndex(it => it && it.type !== 'text');
      kept.splice(evictIdx === -1 ? 0 : evictIdx, 1);
      dropped += 1;
    }
    return { timeline: kept, omitted: Math.max(0, Number(existingOmitted) || 0) + dropped };
  }

  function appendTimelineItem(task, item) {
    const tl = ensureTimeline(task);
    while (tl.length >= effectiveMaxTimeline) {
      const evictIdx = tl.findIndex(it => it && it.type !== 'text');
      tl.splice(evictIdx === -1 ? 0 : evictIdx, 1);
      task.timelineOmitted = (Number(task.timelineOmitted) || 0) + 1;
    }
    tl.push(item);
  }

  function applyPendingTimingToThought(item) {
    if (!item || !pendingMainLlmTiming) return;
    if ((Date.now() - pendingMainLlmTiming.at) > 5000) {
      pendingMainLlmTiming = null;
      return;
    }
    if (!item.llmTotalMs) {
      item.llmTotalMs = pendingMainLlmTiming.llmTotalMs;
      item.ttftMs = pendingMainLlmTiming.ttftMs;
      item.decodeMs = pendingMainLlmTiming.decodeMs;
      pendingMainLlmTiming = null;
    }
  }

  function attachTimingToLatestThought(task, timingEntry) {
    if (!task || !timingEntry || !(timingEntry.llmTotalMs > 0)) return false;
    const tl = ensureTimeline(task);
    for (let i = tl.length - 1; i >= 0; i -= 1) {
      const it = tl[i];
      if (it.type === 'tool' || it.type === 'text') break;
      if (it.type === 'thought' && !it.llmTotalMs) {
        it.llmTotalMs = timingEntry.llmTotalMs;
        it.ttftMs = timingEntry.ttftMs;
        it.decodeMs = timingEntry.decodeMs;
        it.updatedAt = Date.now();
        return true;
      }
    }
    return false;
  }

  function pushTimelineThought(task, text, opts = {}) {
    const clean = String(text || '');
    if (!clean) return null;
    const source = opts.source === 'stream' ? 'stream' : 'acp_final';
    const attemptId = String(opts.attemptId || '');
    const stepId = Number(opts.stepId || 0);
    const tl = ensureTimeline(task);
    const last = tl[tl.length - 1];

    if (source === 'stream') {
      if (last && last.type === 'thought' && last.source === 'stream' && (!attemptId || !last.attemptId || last.attemptId === attemptId)) {
        last.text = (String(last.text || '') + clean).slice(0, 12000);
        if (attemptId && !last.attemptId) last.attemptId = attemptId;
        if (stepId && !last.stepId) last.stepId = stepId;
        last.updatedAt = Date.now();
        return { item: last, replace: false };
      }
      const item = {
        type: 'thought',
        id: `th-${nextTimelineSeq(task)}`,
        text: clean.slice(0, 12000),
        source: 'stream',
        attemptId,
        stepId,
        ts: Date.now(),
        updatedAt: Date.now(),
      };
      appendTimelineItem(task, item);
      return { item, replace: false };
    }

    // source === 'acp_final': replace trailing streamed thought node in-place to prevent duplicate bubbles.
    for (let i = tl.length - 1; i >= 0; i -= 1) {
      const candidate = tl[i];
      if (candidate.type === 'tool' || candidate.type === 'text') break;
      if (candidate.type === 'thought' && candidate.source === 'stream') {
        candidate.text = clean.slice(0, 12000);
        candidate.source = 'acp_final';
        candidate.updatedAt = Date.now();
        applyPendingTimingToThought(candidate);
        return { item: candidate, replace: true };
      }
    }

    if (last && last.type === 'thought') {
      last.text = (String(last.text || '') + clean).slice(0, 12000);
      last.source = 'acp_final';
      last.updatedAt = Date.now();
      applyPendingTimingToThought(last);
      return { item: last, replace: false };
    }
    const item = {
      type: 'thought',
      id: `th-${nextTimelineSeq(task)}`,
      text: clean.slice(0, 12000),
      source: 'acp_final',
      ts: Date.now(),
      updatedAt: Date.now(),
    };
    applyPendingTimingToThought(item);
    appendTimelineItem(task, item);
    return { item, replace: false };
  }

  function pushTimelineText(task, text) {
    const clean = String(text || '');
    if (!clean) return;
    const tl = ensureTimeline(task);
    const last = tl[tl.length - 1];
    if (last && last.type === 'text') {
      last.text = (last.text + clean).slice(0, MAX_OUTPUT_CHARS);
      last.updatedAt = Date.now();
    } else {
      appendTimelineItem(task, {
        type: 'text',
        id: `tx-${nextTimelineSeq(task)}`,
        text: clean.slice(0, MAX_OUTPUT_CHARS),
        ts: Date.now(),
        updatedAt: Date.now(),
      });
    }
  }

  function upsertStep(task, step) {
    const idx = task.steps.findIndex(item => item.toolCallId === step.toolCallId);
    const prev = idx === -1 ? null : task.steps[idx];
    const now = Date.now();
    const startedAt = prev?.startedAt || step.startedAt || now;
    const stepKind = step.toolKind || step.kind || prev?.kind || 'other';
    const isTerminal = step.status === 'completed' || step.status === 'failed';
    const approvalWaitMs = Math.max(
      0,
      Number(toolApprovalWaits.get(step.toolCallId) ?? prev?.approvalWaitMs ?? 0) || 0,
    );
    const rawDurationMs = isTerminal
      ? Math.max(0, now - startedAt)
      : (prev?.rawDurationMs ?? null);
    const execDurationMs = isTerminal
      ? Math.max(0, rawDurationMs - approvalWaitMs)
      : (prev?.durationMs ?? null);
    const timingCounted = Boolean(prev?.timingCounted);
    if (isTerminal && !timingCounted) {
      if (!task.timing) task.timing = emptyTiming();
      task.timing.toolMs += execDurationMs;
    }
    const clean = {
      toolCallId: step.toolCallId,
      title: step.title || prev?.title || '工具调用',
      kind: stepKind,
      kindLabel: kindLabel(stepKind),
      summaryText: step.summaryText || prev?.summaryText || step.title || '工具调用',
      status: step.status || prev?.status || 'in_progress',
      inputSummary: step.inputSummary || prev?.inputSummary || '',
      outputText: step.outputText || prev?.outputText || '',
      startedAt,
      updatedAt: now,
      rawDurationMs,
      approvalWaitMs,
      durationMs: execDurationMs,
      timingCounted: timingCounted || isTerminal,
    };
    if (seenStepTaskId !== task.id) {
      seenStepTaskId = task.id;
      seenStepIds = new Set(task.steps.map(item => item?.toolCallId).filter(Boolean));
    }
    const isNewUniqueStep = Boolean(clean.toolCallId) && !seenStepIds.has(clean.toolCallId);
    if (isNewUniqueStep) {
      seenStepIds.add(clean.toolCallId);
      task.totalSteps = Math.max(Number(task.totalSteps) || 0, task.steps.length) + 1;
    }
    if (idx === -1) {
      if (!isNewUniqueStep && !clean.toolCallId) {
        task.totalSteps = Math.max(Number(task.totalSteps) || 0, task.steps.length) + 1;
      }
      while (task.steps.length >= effectiveMaxSteps) task.steps.shift();
      task.steps.push(clean);
    } else {
      task.steps[idx] = { ...prev, ...clean };
    }
    const tl = ensureTimeline(task);
    const tlIdx = tl.findIndex(item => item.type === 'tool' && item.toolCallId === clean.toolCallId);
    if (tlIdx === -1) {
      appendTimelineItem(task, { type: 'tool', ...clean });
    } else {
      tl[tlIdx] = { ...tl[tlIdx], ...clean, type: 'tool' };
    }
  }

  function upsertSubagentEvent(task, evt) {
    const sid = String(evt?.subagentId || '').trim();
    if (!sid) return;
    if (!Array.isArray(task.subagents)) task.subagents = [];
    let entry = task.subagents.find(item => item.id === sid);
    const ts = Number(evt.ts || Date.now());
    if (!entry) {
      if (task.subagents.length >= 12) task.subagents.shift();
      entry = {
        id: sid,
        label: String(evt.label || '').trim() || `子代理 ${sid.slice(0, 6)}`,
        status: 'running',
        steps: [],
        lastMessage: '',
        startedAt: ts,
        updatedAt: ts,
      };
      task.subagents.push(entry);
    }
    entry.updatedAt = ts;
    if (evt.label && String(evt.label).trim()) entry.label = String(evt.label).trim().slice(0, 80);
    const subKind = String(evt.eventKind || evt.kind || '');
    if (subKind === 'status' && evt.status) {
      entry.status = String(evt.status);
    } else if (subKind === 'tool_call') {
      const callId = String(evt.callId || `sa-step-${entry.steps.length + 1}`);
      const existing = entry.steps.find(s => s.callId === callId);
      const stepRow = {
        callId,
        name: String(evt.name || '工具调用'),
        summary: String(evt.summary || ''),
        status: 'in_progress',
      };
      if (existing) Object.assign(existing, stepRow);
      else {
        entry.steps.push(stepRow);
        if (entry.steps.length > 30) entry.steps.shift();
      }
      entry.status = 'running';
    } else if (subKind === 'tool_result') {
      const callId = String(evt.callId || '');
      const existing = entry.steps.find(s => s.callId === callId);
      const nextStatus = evt.ok === false ? 'failed' : 'completed';
      if (existing) {
        existing.status = nextStatus;
        if (evt.summary && !existing.summary) existing.summary = String(evt.summary).slice(0, 120);
      } else {
        entry.steps.push({
          callId: callId || `sa-step-${entry.steps.length + 1}`,
          name: '工具返回',
          summary: String(evt.summary || '').slice(0, 120),
          status: nextStatus,
        });
        if (entry.steps.length > 30) entry.steps.shift();
      }
    } else if (subKind === 'message' && evt.text) {
      entry.lastMessage = String(evt.text || '').slice(0, 240);
    }
  }

  async function requestToolPermission(req) {
    const cfg = store.loadConfig();
    if (cfg.permissionMode === 'danger-full-access') {
      return 'allow-once';
    }
    if (cfg.autoApproveReadOnly && READ_ONLY_KINDS.has(req.kind)) {
      return 'allow-once';
    }
    if (req.kind && taskApprovedKinds.has(req.kind)) {
      return 'allow-once';
    }

    const approvalId = randomUUID();
    const waitStartedAt = Date.now();
    pendingApproval = {
      approvalId,
      toolCallId: req.toolCallId,
      title: req.title,
      kind: req.kind,
      kindLabel: kindLabel(req.kind),
      summaryText: req.summaryText || req.title || '',
      inputSummary: req.inputSummary || '',
      cwd: activeTask?.cwd || cfg.cwd,
      createdAt: waitStartedAt,
    };
    if (activeTask) activeTask.status = 'awaiting_approval';
    publish('state');

    const decisionPromise = new Promise(resolve => {
      pendingApprovalResolver = answer => {
        pendingApprovalResolver = null;
        pendingApproval = null;
        const waitMs = Math.max(0, Date.now() - waitStartedAt);
        if (activeTask && waitMs > 0) {
          if (!activeTask.timing) activeTask.timing = emptyTiming();
          activeTask.timing.approvalWaitMs += waitMs;
          if (req.toolCallId) {
            const totalWait = (toolApprovalWaits.get(req.toolCallId) || 0) + waitMs;
            toolApprovalWaits.set(req.toolCallId, totalWait);
            const stepRow = activeTask.steps?.find(s => s.toolCallId === req.toolCallId);
            if (stepRow) stepRow.approvalWaitMs = totalWait;
            const tlRow = activeTask.timeline?.find(it => it.type === 'tool' && it.toolCallId === req.toolCallId);
            if (tlRow) tlRow.approvalWaitMs = totalWait;
          }
        }
        if (activeTask && activeTask.status === 'awaiting_approval') {
          activeTask.status = 'running';
        }
        publish('state');
        resolve(answer);
      };
    });

    if (req.signal) {
      req.signal.addEventListener('abort', () => {
        if (pendingApprovalResolver) pendingApprovalResolver('cancelled');
      }, { once: true });
    }

    if (typeof showApprovalDialog === 'function') {
      void Promise.resolve().then(() => showApprovalDialog(pendingApproval, req.signal))
        .then(allowed => {
          if (pendingApprovalResolver) {
            pendingApprovalResolver(allowed === true ? 'allow-once' : allowed === false ? 'reject-once' : 'cancelled');
          }
        })
        .catch(() => {
          if (pendingApprovalResolver) pendingApprovalResolver('reject-once');
        });
    }

    return decisionPromise;
  }

  function resolveApproval(approvalId, allow, options = {}) {
    if (!pendingApproval || !pendingApprovalResolver) {
      return { ok: false, error: '当前没有待审批的工具操作。' };
    }
    if (approvalId && pendingApproval.approvalId !== approvalId) {
      return { ok: false, error: '审批单号已过期。' };
    }
    if (allow === true && options?.allowKindForTask === true && pendingApproval.kind) {
      taskApprovedKinds.add(pendingApproval.kind);
    }
    pendingApprovalResolver(allow === true ? 'allow-once' : 'reject-once');
    return { ok: true };
  }

  async function closeClientIfOpen() {
    const current = client;
    client = null;
    clientSignature = '';
    if (current) {
      await current.close();
    }
  }

  async function ensureClient(projectSession) {
    const cfg = store.loadConfig();
    const apiKey = store.loadApiKey();
    if (!apiKey) {
      throw new Error('还没有配置 Agent 的 API Key，请在右侧 Agent 抽屉「设置」里填写后再试。');
    }
    const effectiveCwd = projectSession.cwd;
    if (!effectiveCwd || !fs.existsSync(effectiveCwd)) {
      throw new Error(`项目工作目录不存在：${effectiveCwd || '未设置'}，请重新选择一个有效文件夹。`);
    }
    const sig = JSON.stringify({
      projectSessionId: projectSession.id,
      protocol: cfg.protocol,
      baseUrl: cfg.baseUrl,
      model: cfg.model,
      cwd: normPath(effectiveCwd),
      permissionMode: cfg.permissionMode || 'workspace-write',
      supportsImageInput: cfg.supportsImageInput !== false,
      maxTokens: cfg.maxTokens || 0,
      dshBinPath: cfg.dshBinPath,
      hasKey: Boolean(apiKey),
    });

    if (client && !client.isClosed && clientSignature === sig) {
      lastContinuity = {
        mode: 'warm',
        sessionId: client.sessionId,
        projectSessionId: projectSession.id,
        resumeError: '',
        at: Date.now(),
      };
      return { client, cwd: effectiveCwd, resumed: true, continuity: lastContinuity };
    }
    await closeClientIfOpen();

    const runtime = store.syncRuntimeProfile({ ...cfg, cwd: effectiveCwd });
    const idleMin = Number(cfg.promptIdleTimeoutMin || 0);
    const nextClient = createClient({
      nodeBin: runtime.nodeBin,
      dshBin: runtime.dshBin,
      dshHome: runtime.dshHome,
      profileName: runtime.profileName,
      userPluginsPatch: runtime.userPluginsPatch,
      cwd: effectiveCwd,
      permissionMode: cfg.permissionMode || 'workspace-write',
      promptIdleTimeoutMs: idleMin > 0 ? idleMin * 60 * 1000 : 0,
      apiKey,
      apiKeyEnv: runtime.apiKeyEnv,
      onUpdate(event) {
        if (!activeTask) return;
        if (event.kind === 'stall_warning') {
          activeTask.stallWarning = {
            silentMs: Number(event.silentMs || 0),
            runningTool: event.runningTool || null,
            at: Date.now(),
          };
          publish('state');
          return;
        }
        if (event.kind === 'stall_cleared') {
          if (activeTask.stallWarning) {
            activeTask.stallWarning = null;
            publish('state');
          }
          return;
        }
        if (activeTask.stallWarning) {
          activeTask.stallWarning = null;
        }
        if (event.kind === 'delta') {
          pendingMainLlmTiming = null;
          finalizeOpenThoughtTranslation(activeTask);
          activeTask.output = (activeTask.output + event.text).slice(0, MAX_OUTPUT_CHARS);
          pushTimelineText(activeTask, event.text);
          publish('delta', { taskId: activeTask.id, text: event.text });
        } else if (event.kind === 'thought_delta') {
          const res = pushTimelineThought(activeTask, event.text, {
            source: 'stream',
            attemptId: event.attemptId,
            stepId: event.stepId,
          });
          if (res?.item) {
            activeTask.thoughtSummary = String(res.item.text || event.text || '').slice(-240);
            publish('delta', {
              taskId: activeTask.id,
              kind: 'thought',
              thoughtId: res.item.id,
              text: event.text,
              replace: false,
              finalized: false,
            });
            maybeTranslateThought(activeTask, res.item, false);
          }
        } else if (event.kind === 'thought') {
          const res = pushTimelineThought(activeTask, event.text, { source: 'acp_final' });
          if (res?.item) {
            activeTask.thoughtSummary = String(res.item.text || event.text || '').slice(-240);
            publish('delta', {
              taskId: activeTask.id,
              kind: 'thought',
              thoughtId: res.item.id,
              text: res.replace ? res.item.text : event.text,
              replace: Boolean(res.replace),
              finalized: true,
              ...(res.item.llmTotalMs ? {
                llmTotalMs: res.item.llmTotalMs,
                ttftMs: res.item.ttftMs || 0,
                decodeMs: res.item.decodeMs || 0,
              } : {}),
            });
            maybeTranslateThought(activeTask, res.item, true);
          }
        } else if (event.kind === 'tool') {
          pendingMainLlmTiming = null;
          finalizeOpenThoughtTranslation(activeTask);
          upsertStep(activeTask, event);
          if (event.status === 'completed' || event.status === 'failed') {
            if (terminalTaskId !== activeTask.id) {
              terminalTaskId = activeTask.id;
              terminalSteps = [];
              seenTerminalIds = new Set();
            }
            const callId = String(event.toolCallId || '');
            if (callId && !seenTerminalIds.has(callId)) {
              seenTerminalIds.add(callId);
              const latest = activeTask.steps.find(item => item.toolCallId === callId) || event;
              terminalSteps.push({
                toolCallId: callId,
                title: latest.title,
                summaryText: latest.summaryText,
                inputSummary: latest.inputSummary,
                status: latest.status,
              });
              const check = detectStuckLoop(terminalSteps, {
                repeatLimit: stuckRepeatLimit,
                failLimit: stuckFailLimit,
              });
              if (check.stuck && !activeTask.stuckAborted) {
                activeTask.stuckAborted = true;
                activeTask.stuckReason = check.reason;
                log('DSH stuck loop detected; auto-pausing and recycling client', check.kind);
                void closeClientIfOpen();
              }
            }
          }
          publish('state');
        } else if (event.kind === 'subagent') {
          upsertSubagentEvent(activeTask, event);
          publish('state');
        } else if (event.kind === 'usage') {
          if (!activeTask.usage) activeTask.usage = emptyUsage();
          activeTask.usage.contextUsed = Number(event.used) || 0;
          if (Number(event.size) > 0) activeTask.usage.contextSize = Number(event.size);
          publish('state');
        } else if (event.kind === 'usage_stats') {
          if (!activeTask.usage) activeTask.usage = emptyUsage();
          if (!activeTask.timing) activeTask.timing = emptyTiming();
          const u = activeTask.usage;
          const isSubagent = Boolean(event.isSubagent);
          const inTok = Math.max(0, Number(event.inputTokens) || 0);
          const outTok = Math.max(0, Number(event.outputTokens) || 0);
          const crTok = Math.max(0, Number(event.cacheReadTokens) || 0);
          const cwTok = Math.max(0, Number(event.cacheWriteTokens) || 0);
          const durMs = Math.max(0, Number(event.durationMs) || 0);
          const llmTotalMs = Math.max(0, Number(event.llmTotalMs) || durMs || 0);
          const ttftMs = Math.max(0, Number(event.ttftMs) || 0);

          // Grand totals (main + subagent) for full cost transparency
          u.inputTokens += inTok;
          u.outputTokens += outTok;
          u.cacheReadTokens += crTok;
          u.cacheWriteTokens += cwTok;
          u.totalTokens = u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens + u.outputTokens;
          u.stepsWithUsage += 1;

          if (isSubagent) {
            u.subagentInputTokens = (u.subagentInputTokens || 0) + inTok;
            u.subagentOutputTokens = (u.subagentOutputTokens || 0) + outTok;
            u.subagentCacheReadTokens = (u.subagentCacheReadTokens || 0) + crTok;
            u.subagentCacheWriteTokens = (u.subagentCacheWriteTokens || 0) + cwTok;
            u.subagentStepsWithUsage = (u.subagentStepsWithUsage || 0) + 1;
          } else {
            u.mainInputTokens = (u.mainInputTokens || 0) + inTok;
            u.mainOutputTokens = (u.mainOutputTokens || 0) + outTok;
            u.mainCacheReadTokens = (u.mainCacheReadTokens || 0) + crTok;
            u.mainCacheWriteTokens = (u.mainCacheWriteTokens || 0) + cwTok;
            u.mainStepsWithUsage = (u.mainStepsWithUsage || 0) + 1;

            const stepPrompt = inTok + crTok + cwTok;
            if (stepPrompt > 0) {
              u.lastStepPromptTokens = stepPrompt;
              u.lastStepCacheReadTokens = crTok;
              u.lastStepUncachedInputTokens = inTok + cwTok;
              u.lastCacheHitPct = calcCacheHitPct(crTok, stepPrompt);
            }
            const mainPromptTotal = u.mainInputTokens + u.mainCacheReadTokens + u.mainCacheWriteTokens;
            if (mainPromptTotal > 0) {
              u.mainAvgCacheHitPct = calcCacheHitPct(u.mainCacheReadTokens, mainPromptTotal);
            }
            if (outTok > 0 && durMs > 0) {
              u.decodeMs += durMs;
              u.lastTokensPerSec = Number((outTok / (durMs / 1000)).toFixed(1));
              u.avgTokensPerSec = u.decodeMs > 0 ? Number((u.mainOutputTokens / (u.decodeMs / 1000)).toFixed(1)) : u.lastTokensPerSec;
            }
            if (Number(event.contextWindow) > 0 && !u.contextSize) {
              u.contextSize = Number(event.contextWindow);
            }
            if (llmTotalMs > 0) {
              activeTask.timing.llmMs += llmTotalMs;
              const timingEntry = {
                llmTotalMs,
                ttftMs,
                decodeMs: durMs || Math.max(0, llmTotalMs - ttftMs),
                attemptId: String(event.attemptId || ''),
                at: Date.now(),
              };
              if (!attachTimingToLatestThought(activeTask, timingEntry)) {
                pendingMainLlmTiming = timingEntry;
              }
            }
          }
          publish('state');
        }
      },
      onPermissionRequest: requestToolPermission,
      onExit() {
        if (client === nextClient) {
          client = null;
          clientSignature = '';
        }
        publish('state');
      },
    });

    const opened = await nextClient.start({ resumeSessionId: projectSession.dshSessionId || '' });
    const mode = opened.resumed ? 'resumed' : (opened.resumeFallback ? 'fallback' : 'new');
    if (opened.resumeFallback) {
      log('DSH session/resume failed; started fresh session', opened.resumeError || 'unknown');
    }
    lastContinuity = {
      mode,
      sessionId: opened.sessionId,
      projectSessionId: projectSession.id,
      resumeError: opened.resumeError || '',
      at: Date.now(),
    };
    projectSession.dshSessionId = opened.sessionId;
    projectSession.updatedAt = Date.now();
    touchSession(projectSession);

    client = nextClient;
    clientSignature = sig;
    return { client: nextClient, cwd: effectiveCwd, resumed: Boolean(opened.resumed), continuity: lastContinuity };
  }

  async function createSession({ title = '', cwd = '' } = {}) {
    const cfg = store.loadConfig();
    const rawCwd = String(cwd || '').trim();
    const effectiveCwd = rawCwd && path.isAbsolute(rawCwd) && fs.existsSync(rawCwd) ? path.resolve(rawCwd) : cfg.cwd;
    if (!effectiveCwd || !fs.existsSync(effectiveCwd)) {
      return { ok: false, error: '所选工作目录不存在，请先选择一个有效目录。' };
    }
    if (activeTask) {
      return { ok: false, error: '当前有任务正在运行，请先停止后再新建项目会话。' };
    }
    await closeClientIfOpen();
    lastContinuity = null;
    const now = Date.now();
    const session = {
      id: 'proj_' + randomUUID().slice(0, 8),
      title: deriveTitle(title, effectiveCwd, ''),
      cwd: effectiveCwd,
      dshSessionId: '',
      lastSummary: '',
      taskCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    currentSessionId = session.id;
    touchSession(session);
    publish('state');
    return { ok: true, session: { ...session }, state: snapshot() };
  }

  async function switchSession(sessionId) {
    const target = findSession(sessionId);
    if (!target) return { ok: false, error: '找不到指定的项目会话。' };
    if (activeTask) {
      return { ok: false, error: '当前有任务正在运行，请先停止后再切换项目会话。' };
    }
    if (currentSessionId !== target.id) {
      await closeClientIfOpen();
      lastContinuity = null;
      currentSessionId = target.id;
      saveSessions();
    }
    publish('state');
    return { ok: true, session: { ...target }, state: snapshot() };
  }

  function renameSession(sessionId, title) {
    const target = findSession(sessionId);
    const clean = String(title || '').trim().replace(/\s+/g, ' ').slice(0, 48);
    if (!target) return { ok: false, error: '找不到指定的项目会话。' };
    if (!clean) return { ok: false, error: '项目名称不能为空。' };
    target.title = clean;
    target.updatedAt = Date.now();
    saveSessions();
    publish('state');
    return { ok: true, session: { ...target }, state: snapshot() };
  }

  async function deleteSession(sessionId) {
    const idx = sessions.findIndex(s => s.id === sessionId);
    if (idx === -1) return { ok: false, error: '找不到指定的项目会话。' };
    if (activeTask && activeTask.projectSessionId === sessionId) {
      return { ok: false, error: '该项目会话正在运行任务，请先停止。' };
    }
    if (currentSessionId === sessionId) {
      await closeClientIfOpen();
      lastContinuity = null;
    }
    sessions.splice(idx, 1);
    if (currentSessionId === sessionId) {
      currentSessionId = sessions[0]?.id || '';
    }
    saveSessions();
    publish('state');
    return { ok: true, state: snapshot() };
  }

  function resolveTargetSession({ sessionId = '', action = '', cwd = '', title = '', prompt = '' }) {
    const cfg = store.loadConfig();
    const cleanCwd = String(cwd || '').trim();
    const validExplicitCwd = cleanCwd && path.isAbsolute(cleanCwd) && fs.existsSync(cleanCwd) ? path.resolve(cleanCwd) : '';

    // Strict Layer-3 Host Guard: explicit sessionId MUST exist and NEVER silently drift to another workspace!
    if (sessionId) {
      const target = findSession(sessionId);
      if (!target) {
        return { ok: false, code: 'unknown_session', error: `找不到目标项目会话（${sessionId}），已拦截以防发错工作区。` };
      }
      if (validExplicitCwd && normPath(validExplicitCwd) !== normPath(target.cwd)) {
        return {
          ok: false,
          code: 'cwd_mismatch',
          error: `目标会话「${target.title}」绑定在 ${target.cwd}，与请求目录 ${validExplicitCwd} 不一致，已拦截以防串目录。`,
        };
      }
      return { ok: true, session: target };
    }

    if (action === 'resume') {
      const current = findSession(currentSessionId);
      if (!current) {
        return { ok: false, code: 'unknown_session', error: '当前没有可续接的项目会话，请新建或选择一个工作区。' };
      }
      if (validExplicitCwd && normPath(validExplicitCwd) !== normPath(current.cwd)) {
        return {
          ok: false,
          code: 'cwd_mismatch',
          error: `当前会话「${current.title}」绑定在 ${current.cwd}，与请求目录 ${validExplicitCwd} 不一致，已拦截。`,
        };
      }
      return { ok: true, session: current };
    }

    // New explicit session or first-ever session or explicit different cwd
    const existingCurrent = findSession(currentSessionId);
    if (action !== 'new' && existingCurrent && (!validExplicitCwd || normPath(validExplicitCwd) === normPath(existingCurrent.cwd))) {
      return { ok: true, session: existingCurrent };
    }

    const effectiveCwd = validExplicitCwd || cfg.cwd;
    if (!effectiveCwd || !fs.existsSync(effectiveCwd)) {
      return { ok: false, code: 'invalid_cwd', error: '工作目录不存在，请先在设置中选择有效工作目录。' };
    }
    const now = Date.now();
    const created = {
      id: 'proj_' + randomUUID().slice(0, 8),
      title: deriveTitle(title, effectiveCwd, prompt),
      cwd: effectiveCwd,
      dshSessionId: '',
      lastSummary: '',
      taskCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    return { ok: true, session: created, isNew: true };
  }

  async function runTask({ prompt, cwd = '', source = 'drawer', personaId = '', chatContext = '', sessionId = '', action = '', title = '', images = [], attachments = [] }) {
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt) {
      return { ok: false, error: '任务内容不能为空。' };
    }
    if (activeTask && ['starting', 'running', 'awaiting_approval'].includes(activeTask.status)) {
      return { ok: false, error: '当前已有 Agent 任务在运行，请使用「插话补充」或先点击「停止」。', taskId: activeTask.id };
    }

    const resolved = resolveTargetSession({ sessionId, action, cwd, title, prompt: cleanPrompt });
    if (!resolved.ok) {
      return resolved;
    }
    const targetSession = resolved.session;
    if (currentSessionId !== targetSession.id) {
      await closeClientIfOpen();
      currentSessionId = targetSession.id;
    }
    touchSession(targetSession);
    const promptImages = normalizePromptImages(images);
    taskApprovedKinds = new Set();
    toolApprovalWaits = new Map();
    pendingMainLlmTiming = null;

    const task = {
      id: randomUUID(),
      projectSessionId: targetSession.id,
      projectTitle: targetSession.title,
      source: source === 'chat' ? 'chat' : 'drawer',
      personaId: String(personaId || ''),
      prompt: cleanPrompt,
      imageCount: promptImages.length,
      fileCount: 0,
      attachments: [],
      cwd: targetSession.cwd,
      status: 'starting',
      startedAt: Date.now(),
      finishedAt: null,
      thoughtSummary: '',
      steps: [],
      totalSteps: 0,
      subagents: [],
      timeline: [],
      timelineSeq: 0,
      timelineOmitted: 0,
      usage: emptyUsage(),
      timing: emptyTiming(),
      output: '',
      error: '',
      cancelled: false,
      interjected: false,
    };
    seenStepTaskId = task.id;
    seenStepIds = new Set();
    activeTask = task;
    clearTranslatingFlags('');
    thoughtTranslator.startTask(task.id);
    upsertTask(task);
    publish('state');

    const runPromise = (async () => {
      try {
        const resolvedAttachments = await prepareTaskAttachments(task.id, attachments);
        task.attachments = resolvedAttachments;
        task.fileCount = resolvedAttachments.filter(f => f.kind !== 'image').length;
        const ensured = await ensureClient(targetSession);
        const liveClient = ensured.client;
        task.cwd = ensured.cwd;
        task.continuityMode = ensured.continuity?.mode || '';
        task.resumeError = ensured.continuity?.resumeError || '';
        if (task.cancelled) {
          task.status = 'cancelled';
          task.finishedAt = Date.now();
          return { ok: false, cancelled: true, interjected: Boolean(task.interjected), task: { ...task } };
        }
        task.status = 'running';
        publish('state');

        const attachmentBlock = formatAttachmentsPromptBlock(resolvedAttachments);
        const promptParts = [cleanPrompt];
        if (chatContext) {
          promptParts.push(`[上下文补充]\n${String(chatContext).slice(0, 1500)}`);
        }
        if (attachmentBlock) {
          promptParts.push(attachmentBlock);
        }
        const fullPrompt = promptParts.join('\n\n');
        const sendPromptWithFallback = async (targetClient, imgs) => {
          try {
            return await targetClient.prompt(fullPrompt, { images: imgs });
          } catch (promptErr) {
            const msg = String(promptErr?.message || '');
            const imageRejected = imgs.length > 0
              && /does not declare image input|inline image prompts|image.*not supported|unsupported.*image|multimodal/i.test(msg);
            if (!task.cancelled && imageRejected) {
              log('DSH model rejected inline image input; falling back to text-only prompt');
              task.imageCount = 0;
              return targetClient.prompt(fullPrompt, { images: [] });
            }
            throw promptErr;
          }
        };
        let result;
        try {
          result = await sendPromptWithFallback(liveClient, promptImages);
        } catch (firstErr) {
          if (!task.cancelled && isAlreadyInFlightError(firstErr)) {
            log('DSH session had stale in-flight prompt; recycling client and retrying once');
            try { await closeClientIfOpen(); } catch { /* ignore */ }
            const reopened = await ensureClient(targetSession);
            task.cwd = reopened.cwd;
            task.continuityMode = reopened.continuity?.mode || task.continuityMode;
            task.resumeError = reopened.continuity?.resumeError || task.resumeError;
            if (task.cancelled) {
              task.status = 'cancelled';
              task.finishedAt = Date.now();
              return {
                ok: false,
                cancelled: true,
                interjected: Boolean(task.interjected),
                task: { ...task, stepCount: Math.max(Number(task.totalSteps) || 0, task.steps.length) },
              };
            }
            result = await sendPromptWithFallback(reopened.client, promptImages);
          } else {
            throw firstErr;
          }
        }
        task.stopReason = String(result?.stopReason || 'end_turn');
        if (task.cancelled || result?.stopReason === 'cancelled') {
          task.status = 'cancelled';
          thoughtTranslator.cancelTask(task.id);
          clearTranslatingFlags(task.id);
        } else if (result?.stopReason === 'max_tokens') {
          finalizeOpenThoughtTranslation(task);
          task.status = 'interrupted';
          task.error = '本轮输出触及模型单次长度上限（max_tokens）被截断，任务可能尚未完成；可点击下方「核对现场并续跑」继续，或在设置里调高单步最大输出 Token。';
        } else {
          finalizeOpenThoughtTranslation(task);
          task.status = 'completed';
        }
        task.finishedAt = Date.now();
        targetSession.taskCount = (targetSession.taskCount || 0) + 1;
        targetSession.lastSummary = cleanPrompt.slice(0, 80);
        targetSession.updatedAt = Date.now();
        touchSession(targetSession);
        return {
          ok: task.status === 'completed',
          cancelled: task.status === 'cancelled',
          truncated: task.stopReason === 'max_tokens',
          interjected: Boolean(task.interjected),
          stopReason: task.stopReason,
          ...(task.error ? { error: task.error } : {}),
          task: {
            ...task,
            stepCount: Math.max(Number(task.totalSteps) || 0, task.steps.length),
            steps: [...task.steps],
          },
        };
      } catch (err) {
        if (task.stuckAborted || task.cancelled || isTimeoutError(err) || client?.inFlightPrompt === true) {
          log('Recycling DSH client after timeout/cancel/stuck to prevent stale in-flight prompt');
          try { await closeClientIfOpen(); } catch { /* ignore */ }
        }
        if (task.stuckAborted) {
          task.status = 'failed';
          task.error = task.stuckReason || '检测到重复空转，已自动暂停';
        } else if (task.cancelled) {
          task.status = 'cancelled';
        } else {
          task.status = 'failed';
          task.error = String(err?.message || 'Agent 执行失败');
        }
        task.finishedAt = Date.now();
        return {
          ok: false,
          cancelled: task.status === 'cancelled',
          interjected: Boolean(task.interjected),
          error: task.error,
          task: {
            ...task,
            stepCount: Math.max(Number(task.totalSteps) || 0, task.steps.length),
            steps: [...task.steps],
          },
        };
      } finally {
        if (activeTask?.id === task.id) {
          activeTask = null;
          taskApprovedKinds = new Set();
        }
        if (pendingApprovalResolver) {
          pendingApprovalResolver('cancelled');
        }
        saveHistory();
        publish('completed', {
          task: {
            ...task,
            stepCount: Math.max(Number(task.totalSteps) || 0, task.steps.length),
            steps: [...task.steps],
          },
        });
        publish('state');
      }
    })();

    activeRunPromise = runPromise;
    runPromise.finally(() => {
      if (activeRunPromise === runPromise) activeRunPromise = null;
    });
    return runPromise;
  }

  async function stopCurrent() {
    const stoppingTaskId = activeTask?.id || '';
    thoughtTranslator.cancelTask(stoppingTaskId);
    if (stoppingTaskId) clearTranslatingFlags(stoppingTaskId);
    if (!activeTask && !client?.inFlightPrompt) return { ok: true, stopped: false };
    if (activeTask) activeTask.cancelled = true;
    if (pendingApprovalResolver) pendingApprovalResolver('cancelled');
    if (client && !client.isClosed) client.cancel();
    publish('state');
    if (activeRunPromise) {
      await Promise.race([activeRunPromise, new Promise(r => setTimeout(r, stopGraceMs))]);
    }
    if (activeRunPromise || activeTask || client?.inFlightPrompt === true) {
      log('Force-closing DSH client after slow cancel');
      try { await closeClientIfOpen(); } catch { /* ignore */ }
      if (activeRunPromise) {
        await Promise.race([activeRunPromise, new Promise(r => setTimeout(r, 2000))]);
      }
    }
    return { ok: true, stopped: true };
  }

  async function interject(text, options = {}) {
    const opts = text && typeof text === 'object' ? text : (options && typeof options === 'object' ? options : {});
    const clean = String((text && typeof text === 'object' ? text.text : text) || '').trim();
    if (!clean) return { ok: false, error: '请输入补充或纠正说明。' };
    const prevSessionId = activeTask?.projectSessionId || currentSessionId;
    const prevCwd = activeTask?.cwd || findSession(prevSessionId)?.cwd || store.loadConfig().cwd;
    const prevSource = opts.source === 'chat' ? 'chat' : (activeTask?.source || 'drawer');
    const prevPersonaId = String(opts.personaId || activeTask?.personaId || '');
    const chatContext = String(opts.chatContext || '');
    if (activeTask) {
      activeTask.interjected = true;
      await stopCurrent();
    }
    return runTask({
      prompt: `【用户中途插话补充/纠正】\n${clean}`,
      sessionId: prevSessionId || '',
      cwd: prevSessionId ? '' : prevCwd,
      source: prevSource,
      personaId: prevPersonaId,
      chatContext,
      images: Array.isArray(opts.images) ? opts.images : [],
      attachments: Array.isArray(opts.attachments) ? opts.attachments : [],
    });
  }

  async function resumeTaskWithSnapshot(taskId = '') {
    if (activeTask && ['starting', 'running', 'awaiting_approval'].includes(activeTask.status)) {
      return { ok: false, error: '当前已有 Agent 任务在运行，请先停止后再续跑。' };
    }
    const targetTask = (taskId ? tasks.find(t => t.id === taskId) : null)
      || tasks.find(t => ['failed', 'cancelled', 'interrupted'].includes(t.status))
      || tasks[0];
    if (!targetTask) {
      return { ok: false, error: '没有找到可续跑的历史任务。' };
    }
    const boundSession = findSession(targetTask.projectSessionId);
    const targetCwd = boundSession?.cwd || targetTask.cwd || store.loadConfig().cwd;
    const snapshotText = collectWorkspaceSnapshot(targetCwd);
    const stepSummary = (Array.isArray(targetTask.steps) ? targetTask.steps.slice(-6) : [])
      .map(s => `- [${s.status || 'completed'}] ${s.kindLabel || s.kind || '工具'}: ${s.summaryText || s.title || ''}`)
      .join('\n');
    const goalText = String(targetTask.prompt || '').replace(/^\[断点续跑[^\n]*\n+原任务目标：\n/, '').slice(0, 1500);
    const reasonText = targetTask.error || (targetTask.status === 'cancelled' ? '上一轮手动停止' : '上一轮意外中断');
    const parts = [
      '[断点续跑 · 请先核对磁盘现状再从断点继续]',
      `原任务目标：\n${goalText}`,
      `上一轮中断原因：${reasonText}`,
    ];
    if (stepSummary) parts.push(`上一轮最后记录的步骤：\n${stepSummary}`);
    if (snapshotText) parts.push(`当前工作区磁盘现状（客观快照）：\n${snapshotText}`);
    parts.push('要求：先核对磁盘上实际已经生成的文件，不要重复创建错误路径或覆盖已完成内容，从尚未完成的那一步继续，完成后再做自检汇报。');

    return runTask({
      prompt: parts.join('\n\n'),
      sessionId: boundSession ? boundSession.id : '',
      cwd: boundSession ? '' : targetCwd,
      source: 'drawer',
      personaId: targetTask.personaId || '',
    });
  }

  async function resetSession() {
    thoughtTranslator.reset();
    await stopCurrent();
    await closeClientIfOpen();
    lastContinuity = null;
    currentSessionId = '';
    saveSessions();
    publish('state');
    return { ok: true, state: snapshot() };
  }

  async function updateConfig(patch) {
    const nextCfg = store.saveConfig(patch);
    if (nextCfg.translateThought === false) {
      thoughtTranslator.reset();
    }
    let keyInfo = null;
    if (patch && Object.hasOwn(patch, 'apiKey') && typeof patch.apiKey === 'string') {
      const trimmed = patch.apiKey.trim();
      if (trimmed || patch.clearApiKey === true) {
        keyInfo = store.saveApiKey(trimmed);
      }
    }
    if (!activeTask && client) {
      await closeClientIfOpen();
    }
    publish('state');
    return {
      ok: true,
      config: nextCfg,
      ...(keyInfo || {}),
      state: snapshot(),
    };
  }

  async function installPlugin(spec) {
    if (activeTask) {
      return { ok: false, error: '当前有 Agent 任务正在运行，请先停止后再安装插件。' };
    }
    await closeClientIfOpen();
    const res = await store.installPlugin(spec);
    publish('state');
    return { ...res, state: snapshot() };
  }

  async function removePlugin(name) {
    if (activeTask) {
      return { ok: false, error: '当前有 Agent 任务正在运行，请先停止后再卸载插件。' };
    }
    await closeClientIfOpen();
    const res = await store.removePlugin(name);
    publish('state');
    return { ...res, state: snapshot() };
  }

  async function shutdown() {
    thoughtTranslator.reset();
    if (activeTask) activeTask.cancelled = true;
    if (pendingApprovalResolver) pendingApprovalResolver('cancelled');
    await closeClientIfOpen();
  }

  async function translateThoughtItem(taskId, thoughtId) {
    const tid = String(taskId || '').trim();
    const thId = String(thoughtId || '').trim();
    if (!tid || !thId) return { ok: false, error: 'missing_ids' };
    if (typeof translateThought !== 'function') return { ok: false, error: 'translator_unavailable' };
    const targetTask = (activeTask && activeTask.id === tid)
      ? activeTask
      : tasks.find(t => t.id === tid);
    if (!targetTask || !Array.isArray(targetTask.timeline)) return { ok: false, error: 'task_not_found' };
    const thItem = targetTask.timeline.find(it => it && it.type === 'thought' && it.id === thId);
    if (!thItem) return { ok: false, error: 'thought_not_found' };
    const raw = String(thItem.text || '').trim();
    if (!raw) return { ok: false, error: 'empty_thought' };

    const key = `${tid}:${thId}`;
    if (manualTranslateInFlight.has(key)) return { ok: false, error: 'already_translating' };
    manualTranslateInFlight.add(key);

    thItem.translating = true;
    delete thItem.translatedSegments;
    publish('delta', {
      taskId: tid,
      kind: 'thought_translation',
      thoughtId: thId,
      translatedText: String(thItem.translatedText || ''),
      translating: true,
    });

    try {
      const segments = splitLongSegment(raw, 1600);
      const results = new Array(segments.length).fill('');
      const needIdx = [];
      for (let i = 0; i < segments.length; i += 1) {
        if (!needsChineseTranslation(segments[i])) results[i] = segments[i];
        else needIdx.push(i);
      }

      if (!needIdx.length) {
        thItem.translatedText = raw;
        thItem.translating = false;
        thItem.updatedAt = Date.now();
        saveHistory();
        publish('delta', {
          taskId: tid,
          kind: 'thought_translation',
          thoughtId: thId,
          translatedText: thItem.translatedText,
          translating: false,
        });
        return { ok: true, translatedText: thItem.translatedText };
      }

      let cursor = 0;
      let anyTranslated = false;
      const contextHint = String(targetTask.projectTitle || '').slice(0, 120);
      const workerCount = Math.min(3, needIdx.length);
      const workers = Array.from({ length: workerCount }, async () => {
        while (cursor < needIdx.length) {
          const i = needIdx[cursor];
          cursor += 1;
          try {
            const res = await translateThought({
              text: segments[i],
              contextHint,
            });
            const zh = res?.ok && typeof res.translated === 'string' ? res.translated.trim() : '';
            if (zh) {
              results[i] = zh;
              anyTranslated = true;
            }
          } catch { /* leave empty so partial/fallback logic handles cleanly */ }
        }
      });
      await Promise.all(workers);

      if (anyTranslated) {
        const merged = [];
        for (let i = 0; i < segments.length; i += 1) {
          const piece = results[i] || segments[i];
          if (piece) merged.push(piece);
        }
        thItem.translatedText = merged.join('\n\n');
      }
      thItem.translating = false;
      thItem.updatedAt = Date.now();
      delete thItem.translatedSegments;
      saveHistory();
      publish('delta', {
        taskId: tid,
        kind: 'thought_translation',
        thoughtId: thId,
        translatedText: String(thItem.translatedText || ''),
        translating: false,
      });
      return {
        ok: anyTranslated,
        translatedText: String(thItem.translatedText || ''),
        ...(anyTranslated ? {} : { error: 'translation_failed' }),
      };
    } finally {
      manualTranslateInFlight.delete(key);
    }
  }

  return Object.freeze({
    store,
    snapshot,
    getActivitySummary,
    listSessionsForRouting,
    createSession,
    switchSession,
    renameSession,
    deleteSession,
    runTask,
    stopCurrent,
    interject,
    resumeTaskWithSnapshot,
    resetSession,
    resolveApproval,
    translateThoughtItem,
    updateConfig,
    installPlugin,
    removePlugin,
    shutdown,
  });
}

module.exports = Object.freeze({
  createDshAgentManager,
  detectStuckLoop,
  collectWorkspaceSnapshot,
  READ_ONLY_KINDS,
  MAX_STEPS_PER_TASK,
  MAX_TIMELINE_ITEMS,
  kindLabel,
});
