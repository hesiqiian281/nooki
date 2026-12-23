'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { createProfileStore } = require('./profile');
const { createDshAgentManager } = require('./manager');
const { needsChineseTranslation, extractReadySegments, createThoughtTranslator } = require('./thought-translator');

test('whale-subagent-observer captures agent/assistant-stream reasoning-delta, TTFT, and llmTotalMs accurately', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-obs-p123-'));
  const logPath = path.join(tmp, 'obs.ndjson');
  const prevLog = process.env.WHALE_SUBAGENT_LOG;
  process.env.WHALE_SUBAGENT_LOG = logPath;
  try {
    const store = createProfileStore({ rootDir: tmp, defaultCwd: tmp });
    const rt = store.syncRuntimeProfile();
    const obsPath = path.join(rt.profileDir, 'whale-subagent-observer.mjs');
    const mod = await import(`${pathToFileURL(obsPath).href}?t=${Date.now()}`);

    const handlers = new Map();
    const fakeCtx = {
      on(evtName, fn) {
        handlers.set(evtName, fn);
      },
    };
    mod.apply(fakeCtx);
    assert.equal(handlers.has('agent/assistant-stream'), true);
    assert.equal(handlers.has('session/event'), true);

    const onStream = handlers.get('agent/assistant-stream');
    const onSession = handlers.get('session/event');

    const mainSession = {
      header: { id: 'sess-main-1', origin: 'acp' },
      requestContext: () => ({ contextWindow: 128000 }),
    };
    const subSession = {
      header: { id: 'sess-sub-1', origin: 'subagent', parentSession: 'sess-main-1' },
      requestContext: () => ({ contextWindow: 128000 }),
    };

    const t0 = 1_700_000_000_000;
    onSession(mainSession, { type: 'step/start', time: t0, data: { step: 1 } });
    onStream({ agent: { session: mainSession }, frame: { type: 'start', attemptId: 'att-1', turn: 1, step: 1 } });
    // First token arrives 1500ms after step start
    onStream({
      agent: { session: mainSession },
      frame: { type: 'chunk', attemptId: 'att-1', index: 0, time: t0 + 1500, chunk: { type: 'reasoning-delta', index: 0, text: 'Inspecting ' } },
    });
    onStream({
      agent: { session: mainSession },
      frame: { type: 'chunk', attemptId: 'att-1', index: 1, time: t0 + 1520, chunk: { type: 'reasoning-delta', index: 0, text: 'cache metrics.' } },
    });
    // Subagent reasoning must NOT emit thought_delta
    onSession(subSession, { type: 'step/start', time: t0 + 1600, data: { step: 1 } });
    onStream({
      agent: { session: subSession },
      frame: { type: 'chunk', attemptId: 'att-sub-1', index: 0, time: t0 + 1800, chunk: { type: 'reasoning-delta', index: 0, text: 'Subagent private thought' } },
    });
    onStream({ agent: { session: subSession }, frame: { type: 'end', attemptId: 'att-sub-1', index: 1 } });

    // End main stream & commit assistant/message at t0 + 6500 (5000ms decode, 1500ms TTFT, 6500ms total)
    onStream({ agent: { session: mainSession }, frame: { type: 'end', attemptId: 'att-1', index: 2 } });
    onSession(mainSession, {
      type: 'assistant/message',
      time: t0 + 6500,
      data: {
        usage: { inputTokens: 2000, outputTokens: 250, cacheReadTokens: 38000, cacheWriteTokens: 0 },
      },
    });

    const rows = fs.readFileSync(logPath, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const thoughtDeltas = rows.filter(r => r.kind === 'thought_delta');
    assert.equal(thoughtDeltas.length, 1, 'tiny adjacent chunks should be batched into one flush');
    assert.equal(thoughtDeltas[0].text, 'Inspecting cache metrics.');
    assert.equal(thoughtDeltas[0].sessionId, 'sess-main-1');
    assert.equal(thoughtDeltas[0].attemptId, 'att-1');

    const usageRows = rows.filter(r => r.kind === 'usage_stats');
    assert.equal(usageRows.length, 1);
    assert.equal(usageRows[0].isSubagent, false);
    assert.equal(usageRows[0].llmTotalMs, 6500);
    assert.equal(usageRows[0].ttftMs, 1500);
    assert.equal(usageRows[0].durationMs, 5000);
    assert.equal(usageRows[0].contextWindow, 128000);
  } finally {
    if (prevLog === undefined) delete process.env.WHALE_SUBAGENT_LOG;
    else process.env.WHALE_SUBAGENT_LOG = prevLog;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('manager splits main/subagent cache accounting, strips approval wait from tool duration, attaches LLM timing, and deduplicates streamed thoughts', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-mgr-p123-'));
  const events = [];
  let capturedHandlers = null;

  const manager = createDshAgentManager({
    userDataDir: tmp,
    defaultCwd: tmp,
    emitEvent: (name, payload) => events.push({ name, payload }),
    createClient: (opts) => {
      capturedHandlers = opts;
      return {
        sessionId: 'sess-test-1',
        isClosed: false,
        async start() {
          return { sessionId: 'sess-test-1', resumed: false, resumeFallback: false };
        },
        async prompt() {
          // Step 1: cold start streamed thought -> ACP final replace -> usage_stats
          opts.onUpdate({ kind: 'thought_delta', text: 'First step ', attemptId: 'a1', stepId: 1 });
          opts.onUpdate({ kind: 'thought_delta', text: 'thinking...', attemptId: 'a1', stepId: 1 });
          opts.onUpdate({ kind: 'thought', text: 'First step thinking finalized.' });
          opts.onUpdate({
            kind: 'usage_stats',
            isSubagent: false,
            attemptId: 'a1',
            inputTokens: 10000,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 200,
            durationMs: 4000,
            llmTotalMs: 5500,
            ttftMs: 1500,
            contextWindow: 128000,
          });

          // Tool requiring approval (simulate 140ms user wait + 60ms exec)
          const toolStart = Date.now();
          opts.onUpdate({
            kind: 'tool',
            toolCallId: 'tc-1',
            title: 'run_shell',
            toolKind: 'execute',
            summaryText: 'npm test',
            status: 'in_progress',
            startedAt: toolStart,
          });
          const permPromise = opts.onPermissionRequest({
            toolCallId: 'tc-1',
            title: 'run_shell',
            kind: 'execute',
            summaryText: 'npm test',
          });
          await new Promise(r => setTimeout(r, 140));
          const stWait = manager.snapshot();
          assert.equal(stWait.phase, 'awaiting_approval');
          manager.resolveApproval(stWait.pendingApproval.approvalId, true);
          const decision = await permPromise;
          assert.equal(decision, 'allow-once');
          await new Promise(r => setTimeout(r, 50));
          opts.onUpdate({
            kind: 'tool',
            toolCallId: 'tc-1',
            title: 'run_shell',
            toolKind: 'execute',
            summaryText: 'npm test',
            status: 'completed',
            startedAt: toolStart,
          });

          // Step 2: main warm cache hit (90%)
          opts.onUpdate({
            kind: 'usage_stats',
            isSubagent: false,
            attemptId: 'a2',
            inputTokens: 1000,
            cacheReadTokens: 9000,
            cacheWriteTokens: 0,
            outputTokens: 150,
            durationMs: 3000,
            llmTotalMs: 4000,
            ttftMs: 1000,
          });
          // ACP thought arrives right AFTER usage_stats (out-of-order safety test!)
          opts.onUpdate({ kind: 'thought', text: 'Second step thought without stream.' });

          // Subagent cold start (0% hit, 20k input) — must NOT pollute main lastCacheHitPct or mainAvgCacheHitPct!
          opts.onUpdate({
            kind: 'usage_stats',
            isSubagent: true,
            inputTokens: 20000,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 500,
            durationMs: 6000,
            llmTotalMs: 7000,
            ttftMs: 1000,
          });

          opts.onUpdate({ kind: 'delta', text: 'All done.' });
          return { stopReason: 'end_turn' };
        },
        cancel() {},
        async close() {},
      };
    },
  });

  try {
    manager.updateConfig({ apiKey: 'sk-test-1234', cwd: tmp, permissionMode: 'workspace-write' });
    const startRes = await manager.runTask({ prompt: 'Run audit', cwd: tmp, source: 'drawer' });
    assert.equal(startRes.ok, true, `runTask failed: ${startRes.error || ''}`);
    // Wait for async task completion
    for (let i = 0; i < 40; i += 1) {
      if (!manager.snapshot().activeTask) break;
      await new Promise(r => setTimeout(r, 30));
    }
    const snap = manager.snapshot();
    const task = snap.tasks[0];
    assert.equal(task.status, 'completed');

    // P1 assertions: main vs subagent split
    assert.equal(task.usage.lastCacheHitPct, 90, 'subagent cold start must not overwrite main lastCacheHitPct');
    assert.equal(task.usage.mainAvgCacheHitPct, 45, 'main avg = 9000 / (10000 + 10000) = 45%');
    assert.equal(task.usage.subagentInputTokens, 20000);
    assert.equal(task.usage.totalTokens, 10000 + 200 + 1000 + 9000 + 150 + 20000 + 500);

    // P2 assertions: timing breakdown + approval separation + thought timing attachment
    assert.equal(task.timing.llmMs, 5500 + 4000, 'only main LLM ms enters main wall-clock timing');
    assert.ok(task.timing.approvalWaitMs >= 110, `expected approvalWaitMs >= 110, got ${task.timing.approvalWaitMs}`);
    const step1 = task.steps.find(s => s.toolCallId === 'tc-1');
    assert.ok(step1.approvalWaitMs >= 110);
    assert.ok(step1.rawDurationMs >= step1.approvalWaitMs);
    assert.ok(step1.durationMs < step1.rawDurationMs, 'approval wait must be stripped from tool exec durationMs');

    // P3 assertions: deduplicated streamed thought + fallback thought with out-of-order timing attached
    const thoughts = task.timeline.filter(it => it.type === 'thought');
    assert.equal(thoughts.length, 2, 'must have exactly 2 thoughts (no duplicate bubble for step 1)');
    assert.equal(thoughts[0].text, 'First step thinking finalized.');
    assert.equal(thoughts[0].source, 'acp_final');
    assert.equal(thoughts[0].llmTotalMs, 5500);
    assert.equal(thoughts[0].ttftMs, 1500);

    assert.equal(thoughts[1].text, 'Second step thought without stream.');
    assert.equal(thoughts[1].llmTotalMs, 4000, 'out-of-order usage_stats timing must still attach to step 2 thought');
    assert.equal(thoughts[1].ttftMs, 1000);

    const replaceDelta = events.find(e => e.name === 'delta' && e.payload?.kind === 'thought' && e.payload?.replace === true);
    assert.ok(replaceDelta, 'ACP final thought over stream must publish replace:true delta');
    assert.equal(replaceDelta.payload.finalized, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('agent-drawer.js wires P1 usage strip, P2 timing breakdown & subagent clock, and P3 in-place replace without innerHTML', () => {
  const drawerSrc = fs.readFileSync(path.join(__dirname, '../../ui/agent-drawer.js'), 'utf8');
  assert.equal(drawerSrc.includes('innerHTML'), false, 'agent-drawer.js must never use innerHTML');
  assert.ok(drawerSrc.includes('lastCacheHitPct'));
  assert.ok(drawerSrc.includes('mainAvgCacheHitPct'));
  assert.ok(drawerSrc.includes('buildTimingTooltip'));
  assert.ok(drawerSrc.includes('applyThoughtDurationBadge'));
  assert.ok(drawerSrc.includes('agent-subagent-dur'));
  assert.ok(drawerSrc.includes('chunk.replace'));
  assert.ok(drawerSrc.includes('chunk.finalized'));
  assert.ok(drawerSrc.includes('agent-cfg-max-tokens'));
  assert.ok(drawerSrc.includes("stopReason === 'max_tokens'"));
});

test('profile omits hardcoded 16384 maxTokens cap by default (64K fallback + 256K context) and supports custom override', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-prof-maxtok-'));
  try {
    const store = createProfileStore({ rootDir: tmp, defaultCwd: tmp });
    const rt1 = store.syncRuntimeProfile();
    const patch1 = JSON.parse(fs.readFileSync(path.join(rt1.profileDir, 'cordis.patch.yml'), 'utf8'));
    const prov1 = patch1.find(r => r.id === 'llm-pi-ai').config.providers['whale-api'];
    assert.equal(prov1.defaultContextWindow, 262144);
    assert.equal(prov1.defaultMaxTokens, 65536);
    assert.equal('maxTokens' in prov1.models[0], false, 'default auto mode must not hardcode models[0].maxTokens');
    assert.equal('contextWindow' in prov1.models[0], false);

    store.saveConfig({ maxTokens: 128000 });
    const rt2 = store.syncRuntimeProfile();
    const patch2 = JSON.parse(fs.readFileSync(path.join(rt2.profileDir, 'cordis.patch.yml'), 'utf8'));
    const prov2 = patch2.find(r => r.id === 'llm-pi-ai').config.providers['whale-api'];
    assert.equal(prov2.defaultMaxTokens, 128000);
    assert.equal(prov2.models[0].maxTokens, 128000);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('manager flags stopReason=max_tokens as interrupted with truncation warning instead of silent completed', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-mgr-maxtok-'));
  const manager = createDshAgentManager({
    userDataDir: tmp,
    defaultCwd: tmp,
    createClient: (opts) => ({
      sessionId: 'sess-maxtok-1',
      isClosed: false,
      async start() { return { sessionId: 'sess-maxtok-1', resumed: false, resumeFallback: false }; },
      async prompt() {
        opts.onUpdate({ kind: 'delta', text: '我会继续创建文件…' });
        return { stopReason: 'max_tokens' };
      },
      cancel() {},
      async close() {},
    }),
  });
  try {
    manager.updateConfig({ apiKey: 'sk-test-maxtok', cwd: tmp });
    const res = await manager.runTask({ prompt: 'Draw big SVG', cwd: tmp, source: 'drawer' });
    assert.equal(res.ok, false);
    assert.equal(res.truncated, true);
    assert.equal(res.stopReason, 'max_tokens');
    const task = manager.snapshot().tasks[0];
    assert.equal(task.status, 'interrupted');
    assert.equal(task.stopReason, 'max_tokens');
    assert.ok(task.error.includes('max_tokens'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('cache hit percentage keeps 1 decimal and caps below 100% whenever uncached tokens exist', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-mgr-cacheprec-'));
  const manager = createDshAgentManager({
    userDataDir: tmp,
    defaultCwd: tmp,
    createClient: (opts) => ({
      sessionId: 'sess-cache-prec',
      isClosed: false,
      async start() { return { sessionId: 'sess-cache-prec', resumed: false, resumeFallback: false }; },
      async prompt() {
        // Exact numbers from user's real 27-step run: 77,184 / 77,533 = 99.5498...% -> must be 99.5 (NOT 100!)
        opts.onUpdate({
          kind: 'usage_stats',
          isSubagent: false,
          inputTokens: 349,
          cacheReadTokens: 77184,
          cacheWriteTokens: 0,
          outputTokens: 120,
          durationMs: 1000,
          llmTotalMs: 1200,
          ttftMs: 200,
        });
        // Extreme 99.995% with 5 uncached tokens -> must cap at 99.9 (NOT 100!)
        opts.onUpdate({
          kind: 'usage_stats',
          isSubagent: false,
          inputTokens: 5,
          cacheReadTokens: 99995,
          cacheWriteTokens: 0,
          outputTokens: 80,
          durationMs: 800,
          llmTotalMs: 900,
          ttftMs: 100,
        });
        return { stopReason: 'end_turn' };
      },
      cancel() {},
      async close() {},
    }),
  });
  try {
    manager.updateConfig({ apiKey: 'sk-test-cache', cwd: tmp });
    const res = await manager.runTask({ prompt: 'Verify cache precision', cwd: tmp, source: 'drawer' });
    assert.equal(res.ok, true);
    const u = manager.snapshot().tasks[0].usage;
    assert.equal(u.lastCacheHitPct, 99.9);
    // Main avg: (77184 + 99995) / (77533 + 100000) = 177179 / 177533 = 99.8006% -> 99.8
    assert.equal(u.mainAvgCacheHitPct, 99.8);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('thought-translator skips Chinese, slices incrementally, enforces concurrency & order, and aborts cleanly on cancel', async () => {
  // Language auto-skip
  assert.equal(needsChineseTranslation('我先检查一下 desktop/main.js 里的内存开关配置，再看单测。'), false);
  assert.equal(needsChineseTranslation('`desktop/dsh-agent/manager.js`'), false);
  assert.equal(needsChineseTranslation('Let me inspect the cache hit ratio calculation in manager.js before editing.'), true);

  // Segment extraction
  const r1 = extractReadySegments('First paragraph explaining the bug.\n\nSecond draft', 0, { finalized: false });
  assert.deepEqual(r1.segments, ['First paragraph explaining the bug.']);
  assert.equal(r1.nextOffset, 'First paragraph explaining the bug.\n\n'.length);

  // Ordering, concurrency cap=2, and AbortController cancellation
  let active = 0;
  let maxSeen = 0;
  const abortedSignals = [];
  const updates = [];
  const translator = createThoughtTranslator({
    maxConcurrency: 2,
    translateFn: ({ text, signal }) => new Promise((resolve) => {
      active += 1;
      if (active > maxSeen) maxSeen = active;
      const delay = text.includes('First') ? 50 : 10; // Second returns BEFORE First!
      const onAbort = () => {
        clearTimeout(timer);
        active -= 1;
        abortedSignals.push(text);
        resolve({ ok: false, error: 'aborted' });
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        active -= 1;
        resolve({ ok: true, translated: `[ZH] ${text}` });
      }, delay);
      signal?.addEventListener('abort', onAbort, { once: true });
    }),
    onUpdate: (u) => updates.push(u),
  });

  translator.startTask('task-zh-1');
  const p1 = 'First English paragraph to inspect logs.\n\n';
  const p2 = `${p1}Second English paragraph to patch bug.\n\n`;
  const p3 = `${p2}Third English paragraph waiting.`;
  translator.feed('task-zh-1', 'th-1', p1, { finalized: false });
  translator.feed('task-zh-1', 'th-1', p2, { finalized: false });
  translator.feed('task-zh-1', 'th-1', p3, { finalized: true });
  await new Promise(r => setTimeout(r, 140));
  assert.ok(maxSeen <= 2, `concurrency exceeded 2: ${maxSeen}`);
  const lastUpd = updates[updates.length - 1];
  assert.equal(lastUpd.translating, false);
  assert.equal(
    lastUpd.translatedText,
    '[ZH] First English paragraph to inspect logs.\n\n[ZH] Second English paragraph to patch bug.\n\n[ZH] Third English paragraph waiting.',
  );

  // Cancellation aborts in-flight requests immediately
  translator.startTask('task-zh-cancel');
  translator.feed('task-zh-cancel', 'th-2', 'First long English reasoning paragraph that gets cancelled mid-flight.', { finalized: true });
  await new Promise(r => setTimeout(r, 10));
  translator.cancelTask('task-zh-cancel');
  assert.equal(abortedSignals.length, 1);
});

test('manager translates English thoughts incrementally and skips Chinese thoughts with zero requests', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-mgr-p4-'));
  const calls = [];
  const deltas = [];
  const manager = createDshAgentManager({
    userDataDir: tmp,
    defaultCwd: tmp,
    emitEvent: (name, payload) => {
      if (name === 'delta' && payload?.kind === 'thought_translation') deltas.push(payload);
    },
    translateThought: async ({ text }) => {
      calls.push(text);
      return { ok: true, translated: `译文：${text.slice(0, 18)}` };
    },
    createClient: (opts) => ({
      sessionId: 'sess-p4-1',
      isClosed: false,
      async start() { return { sessionId: 'sess-p4-1', resumed: false, resumeFallback: false }; },
      async prompt() {
        opts.onUpdate({ kind: 'thought', text: 'Let me carefully check the SQLite schema before running migrations.' });
        opts.onUpdate({ kind: 'tool', toolCallId: 't1', title: 'read', status: 'completed' });
        opts.onUpdate({ kind: 'thought', text: '这一步纯中文思考，不应该触发任何翻译请求，直接跳过。' });
        return { stopReason: 'end_turn' };
      },
      cancel() {},
      async close() {},
    }),
  });
  try {
    manager.updateConfig({ apiKey: 'sk-test-p4', cwd: tmp, translateThought: true, thoughtDisplayMode: 'zh' });
    const res = await manager.runTask({ prompt: 'Inspect DB', cwd: tmp, source: 'drawer' });
    assert.equal(res.ok, true);
    await new Promise(r => setTimeout(r, 50));
    assert.equal(calls.length, 1, 'only English thought should call translateThought');
    assert.ok(deltas.length >= 1, 'must emit thought_translation delta');
    const thoughts = manager.snapshot().tasks[0].timeline.filter(it => it.type === 'thought');
    assert.ok(thoughts[0].translatedText.startsWith('译文：'));
    assert.equal(thoughts[1].translatedText, undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('thought-translator supports >35k chars, prioritizes latest thought, preserves translations on minor trim, and emits clean failure termination', async () => {
  // 1) Default budget handles >35k chars without shutting off at 30k.
  let calledChars = 0;
  const bigUpdates = [];
  const bigTr = createThoughtTranslator({
    maxConcurrency: 3,
    translateFn: async ({ text }) => {
      calledChars += text.length;
      return { ok: true, translated: `中:${text.slice(0, 12)}` };
    },
    onUpdate: u => bigUpdates.push(u),
  });
  bigTr.startTask('task-big');
  const para = 'Let me carefully inspect this subsystem before making any changes to production code. '.repeat(24);
  for (let i = 0; i < 20; i += 1) {
    bigTr.feed('task-big', `th-${i}`, para, { finalized: true });
  }
  await new Promise(r => setTimeout(r, 80));
  assert.ok(calledChars > 35000, `expected >35k translated chars, got ${calledChars}`);
  const finalTh19 = bigUpdates.filter(u => u.thoughtId === 'th-19').at(-1);
  assert.ok(finalTh19 && !finalTh19.translating && finalTh19.translatedText.startsWith('中:'));

  // 2) Latest thought is scheduled before older queued thoughts.
  const order = [];
  const resolvers = [];
  const prioTr = createThoughtTranslator({
    maxConcurrency: 1,
    translateFn: ({ text }) => new Promise(resolve => {
      order.push(text.slice(0, 10));
      resolvers.push(() => resolve({ ok: true, translated: '已完成' }));
    }),
  });
  prioTr.startTask('task-prio');
  prioTr.feed('task-prio', 'th-old-1', 'OLD_FIRST_thought explaining the initial search across project files.', { finalized: true });
  prioTr.feed('task-prio', 'th-old-2', 'OLD_SECOND_thought reviewing older configuration details carefully.', { finalized: true });
  prioTr.feed('task-prio', 'th-new-3', 'NEW_LATEST_thought deciding the final patch to apply right now.', { finalized: true });
  for (let i = 0; i < 3; i += 1) {
    assert.ok(resolvers.length > 0, `expected resolver for step ${i}`);
    resolvers.shift()();
    await new Promise(r => setImmediate(r));
  }
  assert.deepEqual(order, ['OLD_FIRST_', 'NEW_LATEST', 'OLD_SECOND']);

  // 3) Minor ACP final trim does NOT wipe or re-translate already translated text.
  let trimCalls = 0;
  const trimUpdates = [];
  const trimTr = createThoughtTranslator({
    translateFn: async ({ text }) => {
      trimCalls += 1;
      return { ok: true, translated: `译:${text}` };
    },
    onUpdate: u => trimUpdates.push(u),
  });
  trimTr.startTask('task-trim');
  const fullStream = 'Analyzing the exact root cause of dropped translations in the agent drawer.\n\n';
  trimTr.feed('task-trim', 'th-trim', fullStream, { finalized: false });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(trimCalls, 1);
  trimTr.feed('task-trim', 'th-trim', fullStream.trim(), { finalized: true });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(trimCalls, 1, 'minor trailing trim must not trigger re-translation');
  assert.equal(trimUpdates.filter(u => !u.translating).at(-1).translatedText.startsWith('译:Analyzing'), true);

  // 4) All-segments-failed emits clean translating:false with empty translatedText (no raw English pollution).
  const failUpdates = [];
  const failTr = createThoughtTranslator({
    translateFn: async () => ({ ok: false, error: 'timeout' }),
    onUpdate: u => failUpdates.push(u),
  });
  failTr.startTask('task-fail');
  failTr.feed('task-fail', 'th-fail', 'This English thought will fail every translation request and must clear state.', { finalized: true });
  await new Promise(r => setTimeout(r, 40));
  assert.ok(failUpdates.length >= 2, 'must emit start and terminal failure updates');
  assert.equal(failUpdates[0].translating, true);
  const lastFail = failUpdates.at(-1);
  assert.equal(lastFail.translating, false);
  assert.equal(lastFail.translatedText, '');
});

test('manager preserves full timeline for recent completed tasks, clears stale translating flags, strips translatedSegments, and supports manual translateThoughtItem', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-mgr-hist-'));
  const historyDir = path.join(tmp, 'dsh-agent');
  fs.mkdirSync(historyDir, { recursive: true });
  const staleHistory = {
    version: 1,
    tasks: [
      {
        id: 'legacy-task-1',
        projectSessionId: 'proj-1',
        projectTitle: 'demo',
        source: 'drawer',
        prompt: 'old task',
        cwd: tmp,
        status: 'completed',
        startedAt: Date.now() - 10000,
        finishedAt: Date.now() - 5000,
        steps: [],
        timeline: [
          {
            type: 'thought',
            id: 'th-1',
            text: 'Checking the legacy database migration scripts before updating the table.',
            translatedText: '',
            translatedSegments: ['redundant-seg'],
            translating: true,
          },
          ...Array.from({ length: 140 }, (_, i) => ({
            type: 'tool',
            toolCallId: `tc-${i}`,
            title: 'read',
            status: 'completed',
          })),
        ],
      },
    ],
  };
  fs.writeFileSync(path.join(historyDir, 'history.json'), JSON.stringify(staleHistory, null, 2), 'utf8');

  const manager = createDshAgentManager({
    userDataDir: tmp,
    defaultCwd: tmp,
    translateThought: async ({ text }) => ({ ok: true, translated: `手动译文：${text.slice(0, 16)}` }),
    createClient: () => ({
      sessionId: 'sess-manual',
      isClosed: false,
      async start() { return { sessionId: 'sess-manual', resumed: false, resumeFallback: false }; },
      async prompt() { return { stopReason: 'end_turn' }; },
      cancel() {},
      async close() {},
    }),
  });
  try {
    const snapBefore = manager.snapshot();
    const task0 = snapBefore.tasks[0];
    assert.equal(task0.timeline.length, 141, 'recent completed task must retain full timeline beyond 100 items');
    assert.equal(task0.timeline[0].translating, false, 'loadHistory must clear stale translating flag');
    assert.equal(Object.hasOwn(task0.timeline[0], 'translatedSegments'), false, 'snapshot must omit translatedSegments');

    const res = await manager.translateThoughtItem('legacy-task-1', 'th-1');
    assert.equal(res.ok, true);
    assert.ok(res.translatedText.startsWith('手动译文：'));

    const persisted = JSON.parse(fs.readFileSync(path.join(historyDir, 'history.json'), 'utf8'));
    const savedTh = persisted.tasks[0].timeline[0];
    assert.equal(savedTh.translating, false);
    assert.ok(savedTh.translatedText.startsWith('手动译文：'));
    assert.equal(Object.hasOwn(savedTh, 'translatedSegments'), false, 'saveHistory must strip redundant translatedSegments');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('manager forwards real localPath directly, stages backend-only attachments with extracted text, avoids 1500-char truncation, and carries attachments on interject', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-mgr-attach-'));
  const directFile = path.join(tmp, 'plan_v3.md');
  fs.writeFileSync(directFile, '# Plan V3\nDetails', 'utf8');
  const seenPrompts = [];
  let fetchCalls = 0;
  let extractCalls = 0;
  const attId = 'AbCdEfGhIjKlMnOpQrStUv';

  const manager = createDshAgentManager({
    userDataDir: tmp,
    defaultCwd: tmp,
    fetchAttachment: async (id) => {
      fetchCalls += 1;
      assert.equal(id, attId);
      return { ok: true, buffer: Buffer.from('%PDF-1.4 mock binary content') };
    },
    extractAttachmentText: async (id) => {
      extractCalls += 1;
      assert.equal(id, attId);
      return { ok: true, text: 'Extracted specification text for Agent.' };
    },
    createClient: () => ({
      sessionId: 'sess-att',
      isClosed: false,
      async start() { return { sessionId: 'sess-att', resumed: false, resumeFallback: false }; },
      async prompt(fullPrompt) {
        seenPrompts.push(fullPrompt);
        return { stopReason: 'end_turn' };
      },
      cancel() {},
      async close() {},
    }),
  });
  try {
    manager.updateConfig({ apiKey: 'sk-test-att', cwd: tmp });

    // 1) Existing localPath -> direct reference without fetchAttachment copy
    const r1 = await manager.runTask({
      prompt: 'Read plan',
      cwd: tmp,
      source: 'chat',
      attachments: [{ name: 'plan_v3.md', kind: 'document', size: 18, localPath: directFile }],
    });
    assert.equal(r1.ok, true);
    assert.equal(fetchCalls, 0);
    assert.ok(seenPrompts[0].includes(path.resolve(directFile)));
    assert.equal(manager.snapshot().tasks[0].fileCount, 1);

    // 2) Attachment ID only (PDF) + oversized chatContext -> staged file + extracted.txt appended AFTER 1500-char slice
    const longCtx = 'X'.repeat(2200);
    const r2 = await manager.runTask({
      prompt: 'Read PDF spec',
      cwd: tmp,
      source: 'chat',
      chatContext: longCtx,
      attachments: [{ attachmentId: attId, name: 'spec_doc.pdf', kind: 'document', size: 28, localPath: '' }],
    });
    assert.equal(r2.ok, true);
    assert.equal(fetchCalls, 1);
    assert.equal(extractCalls, 1);
    const p2 = seenPrompts[1];
    assert.ok(p2.includes('spec_doc.pdf'), 'attachment filename must survive >1500 char chatContext');
    const pathMatch = /可读路径：([^\r\n]+)/.exec(p2);
    const extMatch = /已提取纯文本副本：([^\r\n]+)/.exec(p2);
    assert.ok(pathMatch && fs.existsSync(pathMatch[1]), 'staged PDF file must exist on disk');
    assert.ok(pathMatch[1].endsWith('spec_doc.pdf'), 'staged file must retain original extension');
    assert.ok(extMatch && fs.existsSync(extMatch[1]), 'extracted text companion must exist on disk');
    assert.equal(fs.readFileSync(extMatch[1], 'utf8'), 'Extracted specification text for Agent.');

    // 3) interject forwards attachments and marks carriedOver label
    const r3 = await manager.interject('Use the earlier plan too', {
      source: 'chat',
      attachments: [{ name: 'plan_v3.md', kind: 'document', size: 18, localPath: directFile, carriedOver: true }],
    });
    assert.equal(r3.ok, true);
    assert.ok(seenPrompts[2].includes(path.resolve(directFile)));
    assert.ok(seenPrompts[2].includes('上一轮聊天刚发送，按需参考'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('manager keeps tail of long timeline, tracks exact totalSteps past cap, never drops final text, and preserves unique IDs across reload', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-mgr-cap-'));
  let emitFn = null;
  const makeClient = () => ({
    sessionId: 'sess-cap',
    isClosed: false,
    async start() { return { sessionId: 'sess-cap', resumed: false, resumeFallback: false }; },
    async prompt() {
      for (let i = 1; i <= 18; i += 1) {
        emitFn({ kind: 'thought', text: `Reasoning step ${i}` });
        emitFn({
          kind: 'tool',
          toolCallId: `tc-${i}`,
          title: 'pwsh',
          toolKind: 'execute',
          summaryText: `Run command ${i}`,
          status: 'in_progress',
        });
        emitFn({
          kind: 'tool',
          toolCallId: `tc-${i}`,
          title: 'pwsh',
          toolKind: 'execute',
          summaryText: `Run command ${i}`,
          status: 'completed',
        });
      }
      emitFn({ kind: 'delta', text: '任务全部完成，已保存 21 张截图。' });
      return { stopReason: 'end_turn' };
    },
    cancel() {},
    async close() {},
  });

  const manager = createDshAgentManager({
    userDataDir: tmp,
    defaultCwd: tmp,
    maxStepsPerTask: 10,
    maxTimelineItems: 14,
    createClient(opts) {
      emitFn = opts.onUpdate;
      return makeClient();
    },
  });
  try {
    manager.updateConfig({ apiKey: 'sk-test-cap', cwd: tmp });
    const res = await manager.runTask({ prompt: 'Long task', cwd: tmp });
    assert.equal(res.ok, true);
    const task = manager.snapshot().tasks[0];
    assert.equal(task.stepCount, 18);
    assert.equal(task.totalSteps, 18);
    assert.ok(task.timeline.length <= 14, `expected timeline <= 14, got ${task.timeline.length}`);
    assert.ok(task.timelineOmitted > 0, 'expected omitted count > 0');
    assert.ok(
      task.timeline.some(it => it.type === 'tool' && it.toolCallId === 'tc-18'),
      'latest tool step tc-18 must remain in tail',
    );
    const tail = task.timeline[task.timeline.length - 1];
    assert.equal(tail.type, 'text');
    assert.equal(tail.text, '任务全部完成，已保存 21 张截图。');
    const thoughtAndTextIds = task.timeline
      .filter(it => it.type === 'thought' || it.type === 'text')
      .map(it => it.id);
    assert.equal(new Set(thoughtAndTextIds).size, thoughtAndTextIds.length, 'thought/text IDs must be unique');

    const reloaded = createDshAgentManager({
      userDataDir: tmp,
      defaultCwd: tmp,
      maxStepsPerTask: 10,
      maxTimelineItems: 14,
      createClient: makeClient,
    });
    const persistedTask = reloaded.snapshot().tasks[0];
    assert.equal(persistedTask.totalSteps, 18);
    assert.equal(persistedTask.stepCount, 18);
    assert.ok(persistedTask.timelineOmitted > 0);
    assert.equal(persistedTask.timeline[persistedTask.timeline.length - 1].type, 'text');
    assert.equal(persistedTask.timeline[persistedTask.timeline.length - 1].text, '任务全部完成，已保存 21 张截图。');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('agent-drawer renders omitted notice and task.output fallback without any innerHTML', () => {
  const drawerPath = path.resolve(__dirname, '../../ui/agent-drawer.js');
  const source = fs.readFileSync(drawerPath, 'utf8');
  assert.ok(source.includes('agent-tl-omitted'), 'expected omitted notice class');
  assert.ok(source.includes('已折叠更早的'), 'expected omitted notice copy');
  assert.ok(source.includes('-output-fallback'), 'expected output fallback element');
  assert.equal(/innerHTML/.test(source), false, 'ui/agent-drawer.js must contain zero innerHTML references');
});

test('manager getActivitySummary and routingSessions expose live stepCount/elapsedMin during run and lastFinishedAt after completion', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-mgr-activity-'));
  let emitFn = null;
  let releasePrompt = null;
  let observedDuringRun = null;
  let observedRoutingDuringRun = null;

  const manager = createDshAgentManager({
    userDataDir: tmp,
    defaultCwd: tmp,
    createClient(opts) {
      emitFn = opts.onUpdate;
      return {
        sessionId: 'sess-act',
        isClosed: false,
        async start() { return { sessionId: 'sess-act', resumed: false, resumeFallback: false }; },
        async prompt() {
          emitFn({ kind: 'tool', toolCallId: 't-1', title: 'pwsh', toolKind: 'execute', summaryText: 'step 1', status: 'completed' });
          emitFn({ kind: 'tool', toolCallId: 't-2', title: 'pwsh', toolKind: 'execute', summaryText: 'step 2', status: 'in_progress' });
          observedDuringRun = manager.getActivitySummary();
          observedRoutingDuringRun = manager.listSessionsForRouting();
          await new Promise((resolve) => { releasePrompt = resolve; });
          return { stopReason: 'end_turn' };
        },
        cancel() {},
        async close() {},
      };
    },
  });

  try {
    manager.updateConfig({ apiKey: 'sk-test-act', cwd: tmp });
    const runPromise = manager.runTask({ prompt: '按照连线方案连好 21 台设备', cwd: tmp });
    while (!releasePrompt) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(observedDuringRun.running, true);
    assert.equal(observedDuringRun.stepCount, 2);
    assert.ok(observedDuringRun.prompt.includes('连线方案'));
    assert.equal(observedRoutingDuringRun[0].isRunning, true);
    assert.equal(observedRoutingDuringRun[0].runningStepCount, 2);

    releasePrompt();
    const res = await runPromise;
    assert.equal(res.ok, true);
    const after = manager.getActivitySummary();
    assert.equal(after.running, false);
    assert.equal(after.phase, 'idle');
    assert.ok(after.lastFinishedAt > 0, 'lastFinishedAt should be recorded after completion');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
