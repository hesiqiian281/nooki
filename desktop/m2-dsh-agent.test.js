'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const { createProfileStore, resolveDshBinary, maskKey } = require('./dsh-agent/profile');
const { createAcpClient, redactSecret, PROMPT_MAX_TOTAL_MS } = require('./dsh-agent/acp-client');
const { createDshAgentManager, detectStuckLoop, collectWorkspaceSnapshot } = require('./dsh-agent/manager');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createFakeAcpChild({ onFrame }) {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.signalCode = null;
  let buf = '';

  child.send = (obj) => {
    child.stdout.write(JSON.stringify(obj) + '\n');
  };

  child.stdin.setEncoding('utf8');
  child.stdin.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) onFrame(JSON.parse(line), child);
    }
  });
  child.stdin.on('end', () => {
    if (child.exitCode === null) {
      child.exitCode = 0;
      child.emit('exit', 0, null);
    }
  });
  child.kill = () => {
    if (child.exitCode === null) {
      child.exitCode = 0;
      child.emit('exit', 0, 'SIGTERM');
    }
  };
  return child;
}

test('profile store creates isolated whale-agent profile with valid llm-pi-ai patch and encrypted/masked secret', () => {
  const root = makeTempDir('whale-agent-profile-');
  try {
    const fakeSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from('ENC:' + s, 'utf8'),
      decryptString: (b) => b.toString('utf8').replace(/^ENC:/, ''),
    };
    const store = createProfileStore({ rootDir: root, safeStorage: fakeSafeStorage, defaultCwd: root });
    store.saveConfig({
      protocol: 'openai-completions',
      baseUrl: 'https://example.invalid/v1/',
      model: 'gemini-3.5-flash-lite',
      cwd: root,
    });
    const savedKey = store.saveApiKey('sk-test-1234567890abcdef');
    assert.equal(savedKey.hasApiKey, true);
    assert.equal(savedKey.apiKeyMasked, maskKey('sk-test-1234567890abcdef'));
    assert.equal(store.loadApiKey(), 'sk-test-1234567890abcdef');

    const runtime = store.syncRuntimeProfile();
    const pkg = JSON.parse(fs.readFileSync(path.join(runtime.profileDir, 'package.json'), 'utf8'));
    assert.deepEqual(pkg.dsh.profile.bundles, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-acp-app']);

    const patch = JSON.parse(fs.readFileSync(path.join(runtime.profileDir, 'cordis.patch.yml'), 'utf8'));
    const piAi = patch.find((row) => row.id === 'llm-pi-ai');
    assert.equal(piAi.config.providers['whale-api'].baseURL, 'https://example.invalid/v1');
    assert.equal(piAi.config.providers['whale-api'].apiKeyEnv, 'WHALE_DSH_API_KEY');
    assert.equal(piAi.config.providers['whale-api'].models[0].id, 'gemini-3.5-flash-lite');
    assert.equal(patch.find((row) => row.id === 'session-telemetry-otel').disabled, true);
    assert.equal(store.publicStatus().apiKeyMasked.includes('1234567890'), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('redactSecret strips configured API key and sk-/AIza shapes', () => {
  const out = redactSecret('failed with key my-custom-secret-999 and sk-abcdef123456789', 'my-custom-secret-999');
  assert.equal(out.includes('my-custom-secret-999'), false);
  assert.equal(out.includes('sk-abcdef123456789'), false);
});

test('manager handles read-only auto-approval, write tool explicit approval, streaming output, and interjection', async () => {
  const userData = makeTempDir('whale-agent-mgr-');
  const workDir = makeTempDir('whale-agent-cwd-');
  const approvalDialogs = [];
  const emitted = [];
  let promptCalls = 0;

  try {
    const manager = createDshAgentManager({
      userDataDir: userData,
      defaultCwd: workDir,
      showApprovalDialog: async (req) => {
        approvalDialogs.push(req);
        return true;
      },
      emitEvent: (name, payload) => emitted.push({ name, payload }),
      createClient: (opts) => createAcpClient({
        ...opts,
        dshBin: 'fake-dsh-bin.js',
        spawnProcess: () => createFakeAcpChild({
          onFrame(frame, child) {
            if (frame.method === 'initialize') {
              child.send({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } });
            } else if (frame.method === 'session/new') {
              child.send({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-test-1', configOptions: [] } });
            } else if (frame.method === 'session/prompt') {
              promptCalls += 1;
              const promptText = frame.params.prompt[0].text;
              // 1. Read-only tool should be auto-approved without dialog
              child.send({
                jsonrpc: '2.0',
                method: 'session/update',
                params: {
                  sessionId: 'sess-test-1',
                  update: { sessionUpdate: 'tool_call', toolCallId: `r-${promptCalls}`, title: 'list_files', kind: 'read', status: 'in_progress' },
                },
              });
              child.send({
                jsonrpc: '2.0',
                id: 900 + promptCalls * 10 + 1,
                method: 'session/request_permission',
                params: {
                  sessionId: 'sess-test-1',
                  toolCall: { toolCallId: `r-${promptCalls}` },
                  options: [{ optionId: 'allow-once', kind: 'allow_once' }, { optionId: 'reject-once', kind: 'reject_once' }],
                },
              });
              // 2. Write tool requires explicit approval dialog
              child.send({
                jsonrpc: '2.0',
                method: 'session/update',
                params: {
                  sessionId: 'sess-test-1',
                  update: { sessionUpdate: 'tool_call', toolCallId: `w-${promptCalls}`, title: 'write_file', kind: 'edit', status: 'in_progress', rawInput: { path: 'a.txt' } },
                },
              });
              child.send({
                jsonrpc: '2.0',
                id: 900 + promptCalls * 10 + 2,
                method: 'session/request_permission',
                params: {
                  sessionId: 'sess-test-1',
                  toolCall: { toolCallId: `w-${promptCalls}` },
                  options: [{ optionId: 'allow-once', kind: 'allow_once' }, { optionId: 'reject-once', kind: 'reject_once' }],
                },
              });
              child._pendingPromptId = frame.id;
              child._pendingPromptText = promptText;
            } else if (frame.id && frame.id >= 900 && frame.id % 10 === 2) {
              // After write approval comes back, stream delta and complete prompt
              child.send({
                jsonrpc: '2.0',
                method: 'session/update',
                params: {
                  sessionId: 'sess-test-1',
                  update: { sessionUpdate: 'tool_call_update', toolCallId: `w-${promptCalls}`, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'wrote a.txt' } }] },
                },
              });
              child.send({
                jsonrpc: '2.0',
                method: 'session/update',
                params: {
                  sessionId: 'sess-test-1',
                  update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Done: ${child._pendingPromptText}` } },
                },
              });
              child.send({ jsonrpc: '2.0', id: child._pendingPromptId, result: { stopReason: 'end_turn' } });
            } else if (frame.method === 'session/close') {
              child.send({ jsonrpc: '2.0', id: frame.id, result: {} });
            }
          },
        }),
      }),
    });

    await manager.updateConfig({ apiKey: 'sk-test-agent-key-9999', cwd: workDir, model: 'deepseek-chat' });
    const res = await manager.runTask({ prompt: '整理目录里的文本', source: 'chat', personaId: 'p_12345678' });
    assert.equal(res.ok, true);
    assert.equal(res.task.status, 'completed');
    assert.match(res.task.output, /Done: 整理目录里的文本/);
    assert.equal(approvalDialogs.length, 1, 'only write tool should trigger approval dialog');
    assert.equal(approvalDialogs[0].kind, 'edit');
    assert.equal(res.task.steps.length, 2);

    const followUp = await manager.interject('顺便把子目录也算进去');
    assert.equal(followUp.ok, true);
    assert.match(followUp.task.output, /顺便把子目录也算进去/);
    assert.equal(promptCalls, 2);
    assert.ok(emitted.some((e) => e.name === 'completed'));

    await manager.shutdown();
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('manager isolates multiple project sessions and blocks unknown_session or cwd_mismatch', async () => {
  const userData = makeTempDir('whale-agent-multi-');
  const dirA = makeTempDir('whale-proj-a-');
  const dirB = makeTempDir('whale-proj-b-');
  const resumedIds = [];

  try {
    const manager = createDshAgentManager({
      userDataDir: userData,
      defaultCwd: dirA,
      createClient: (opts) => createAcpClient({
        ...opts,
        dshBin: 'fake-dsh-bin.js',
        spawnProcess: () => createFakeAcpChild({
          onFrame(frame, child) {
            if (frame.method === 'initialize') {
              child.send({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } });
            } else if (frame.method === 'session/new') {
              child.send({ jsonrpc: '2.0', id: frame.id, result: { sessionId: `dsh-${path.basename(opts.cwd)}`, configOptions: [] } });
            } else if (frame.method === 'session/resume') {
              resumedIds.push(frame.params.sessionId);
              child.send({ jsonrpc: '2.0', id: frame.id, result: { configOptions: [] } });
            } else if (frame.method === 'session/prompt') {
              child.send({ jsonrpc: '2.0', id: frame.id, result: { stopReason: 'end_turn' } });
            } else if (frame.method === 'session/close') {
              child.send({ jsonrpc: '2.0', id: frame.id, result: {} });
            }
          },
        }),
      }),
    });

    await manager.updateConfig({ apiKey: 'sk-test-multi-key-9999', cwd: dirA, model: 'deepseek-chat' });
    const sA = await manager.createSession({ title: '项目A', cwd: dirA });
    const sB = await manager.createSession({ title: '项目B', cwd: dirB });
    assert.equal(sA.ok, true);
    assert.equal(sB.ok, true);

    // Layer-3 guard rejects hallucinated sessionId
    const badId = await manager.runTask({ prompt: 'test', sessionId: 'proj_fake0000', action: 'resume', source: 'chat' });
    assert.equal(badId.ok, false);
    assert.equal(badId.code, 'unknown_session');

    // Layer-3 guard rejects cwd_mismatch when sessionId targets A but cwd points to B
    const badCwd = await manager.runTask({ prompt: 'test', sessionId: sA.session.id, cwd: dirB, action: 'resume', source: 'chat' });
    assert.equal(badCwd.ok, false);
    assert.equal(badCwd.code, 'cwd_mismatch');

    // Valid run on A creates dshSessionId, switching to B and back to A calls session/resume with A's dshSessionId!
    const runA1 = await manager.runTask({ prompt: '在A干活', sessionId: sA.session.id, action: 'resume', source: 'chat' });
    assert.equal(runA1.ok, true);
    const runB1 = await manager.runTask({ prompt: '在B干活', sessionId: sB.session.id, action: 'resume', source: 'chat' });
    assert.equal(runB1.ok, true);
    const runA2 = await manager.runTask({ prompt: '回到A继续', sessionId: sA.session.id, action: 'resume', source: 'chat' });
    assert.equal(runA2.ok, true);
    assert.ok(resumedIds.includes(`dsh-${path.basename(dirA)}`), 'switching back to project A must resume its DSH session');

    await manager.shutdown();
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});

test('real installed @deepseek-ai/dsh boots generated whale-agent profile over ACP stdio and closes cleanly', async (t) => {
  const dshBin = resolveDshBinary();
  if (!dshBin) {
    t.skip('@deepseek-ai/dsh not installed on this machine');
    return;
  }
  const root = makeTempDir('whale-agent-real-dsh-');
  const workDir = makeTempDir('whale-agent-real-cwd-');
  try {
    const store = createProfileStore({ rootDir: root, defaultCwd: workDir });
    store.saveConfig({
      protocol: 'openai-completions',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      cwd: workDir,
    });
    const runtime = store.syncRuntimeProfile();
    const client = createAcpClient({
      nodeBin: runtime.nodeBin,
      dshBin: runtime.dshBin,
      dshHome: runtime.dshHome,
      profileName: runtime.profileName,
      userPluginsPatch: runtime.userPluginsPatch,
      cwd: workDir,
      apiKey: 'sk-smoke-dummy-key-no-network',
      apiKeyEnv: runtime.apiKeyEnv,
    });
    const opened = await client.start();
    assert.match(opened.sessionId, /^[0-9a-f-]{36}$/i);
    assert.equal(client.isClosed, false);
    await client.close();
    assert.equal(client.isClosed, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('index.html includes hidden-by-default Agent drawer, top pill, timeline, and permission switcher', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../ui/index.html'), 'utf8');
  assert.match(html, /href="agent-drawer\.css"/);
  assert.match(html, /src="agent-drawer\.js"/);
  assert.match(html, /id="agent-drawer-toggle"/);
  assert.match(html, /<aside class="agent-drawer" id="agent-drawer"[^>]*hidden>/);
  assert.match(html, /id="agent-timeline"/);
  assert.match(html, /id="agent-perm-trigger"/);
  assert.match(html, /data-perm-mode="read-only"/);
  assert.match(html, /data-perm-mode="workspace-write"/);
  assert.match(html, /data-perm-mode="danger-full-access"/);
  assert.match(html, /id="agent-interject-form"/);
  assert.match(html, /id="agent-stop-btn"/);
  assert.match(html, /id="agent-resume-snapshot-btn"/);
});

test('manager records chronological thought/tool/text timeline and honors DSH permissionMode', async () => {
  const userData = makeTempDir('whale-agent-timeline-');
  const workDir = makeTempDir('whale-agent-timeline-cwd-');
  const seenModes = [];
  let approvalDialogCalls = 0;

  try {
    const manager = createDshAgentManager({
      userDataDir: userData,
      defaultCwd: workDir,
      showApprovalDialog: async () => {
        approvalDialogCalls += 1;
        return false;
      },
      createClient: ({ permissionMode, onUpdate, onPermissionRequest }) => {
        seenModes.push(permissionMode);
        return {
          get sessionId() { return 'dsh-tl-1'; },
          get isClosed() { return false; },
          async start() { return { sessionId: 'dsh-tl-1', resumed: false }; },
          async prompt() {
            onUpdate({ kind: 'thought', text: '先检查工作区里的 index.html 文件结构。' });
            onUpdate({
              kind: 'tool',
              toolCallId: 'call-1',
              title: 'pwsh',
              toolKind: 'execute',
              summaryText: '查看目录文件列表',
              status: 'in_progress',
              inputSummary: '{"command":"ls"}',
            });
            const dec = await onPermissionRequest({
              toolCallId: 'call-1',
              title: 'pwsh',
              kind: 'execute',
              summaryText: '查看目录文件列表',
              inputSummary: '{"command":"ls"}',
            });
            onUpdate({
              kind: 'tool',
              toolCallId: 'call-1',
              title: 'pwsh',
              toolKind: 'execute',
              summaryText: '查看目录文件列表',
              status: dec === 'allow-once' ? 'completed' : 'failed',
              outputText: 'index.html',
            });
            onUpdate({ kind: 'thought', text: '文件已确认，整理总结回复。' });
            onUpdate({ kind: 'delta', text: '已完成检查。' });
            return { stopReason: 'end_turn' };
          },
          cancel() {},
          async close() {},
        };
      },
    });

    await manager.updateConfig({ apiKey: 'sk-test', cwd: workDir, permissionMode: 'danger-full-access' });
    const res = await manager.runTask({ prompt: '检查一下目录', source: 'drawer' });
    assert.equal(res.ok, true);
    assert.deepEqual(seenModes, ['danger-full-access']);
    assert.equal(approvalDialogCalls, 0, 'danger-full-access must auto-allow without prompting');
    const st = manager.snapshot();
    assert.equal(st.config.permissionMode, 'danger-full-access');
    const lastTask = st.tasks[0];
    assert.equal(lastTask.timeline.length, 4);
    assert.deepEqual(lastTask.timeline.map((i) => i.type), ['thought', 'tool', 'thought', 'text']);
    assert.equal(lastTask.timeline[1].kindLabel, '执行终端命令');
    assert.equal(lastTask.timeline[1].summaryText, '查看目录文件列表');
    assert.equal(lastTask.timeline[3].text, '已完成检查。');
    await manager.shutdown();
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('acp client uses sliding idle timeout so streaming progress stays alive while silence times out cleanly', async () => {
  const workDir = makeTempDir('whale-acp-idle-');
  const canceled = [];
  let run = 0;

  try {
    const client = createAcpClient({
      nodeBin: process.execPath,
      dshBin: 'fake-dsh-bin.js',
      dshHome: workDir,
      profileName: 'whale-agent',
      cwd: workDir,
      promptIdleTimeoutMs: 120,
      promptMaxTotalMs: 2000,
      spawnProcess: () => createFakeAcpChild({
        onFrame(frame, child) {
          if (frame.method === 'initialize') {
            child.send({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } });
          } else if (frame.method === 'session/new') {
            child.send({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-idle-1', configOptions: [] } });
          } else if (frame.method === 'session/cancel') {
            canceled.push(frame.params.sessionId);
          } else if (frame.method === 'session/prompt') {
            run += 1;
            if (run === 1) {
              // Emit chunks at 50ms, 100ms, 150ms, 200ms (> 120ms idle window total), then finish at 240ms.
              for (const delay of [50, 100, 150, 200]) {
                setTimeout(() => {
                  child.send({
                    jsonrpc: '2.0',
                    method: 'session/update',
                    params: {
                      sessionId: 'sess-idle-1',
                      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '.' } },
                    },
                  });
                }, delay);
              }
              setTimeout(() => {
                child.send({ jsonrpc: '2.0', id: frame.id, result: { stopReason: 'end_turn' } });
              }, 240);
            }
            // run === 2 stays silent so idle timeout fires.
          }
        },
      }),
    });

    await client.start();
    const okRes = await client.prompt('流式长任务');
    assert.equal(okRes.stopReason, 'end_turn');
    assert.equal(client.inFlightPrompt, false);

    await assert.rejects(
      () => client.prompt('无响应挂起任务'),
      (err) => err?.code === 'PROMPT_TIMEOUT' && /调用超时/.test(err.message),
    );
    assert.equal(client.inFlightPrompt, true);
    assert.deepEqual(canceled, ['sess-idle-1']);
    await client.close();
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('manager recycles timed-out ACP client so next run resumes cleanly instead of hitting already-in-flight', async () => {
  const userData = makeTempDir('whale-agent-timeout-recycle-');
  const workDir = makeTempDir('whale-agent-timeout-cwd-');
  let spawns = 0;
  let closedCount = 0;
  const resumed = [];

  try {
    const manager = createDshAgentManager({
      userDataDir: userData,
      defaultCwd: workDir,
      createClient: (opts) => {
        const mySpawn = ++spawns;
        const inner = createAcpClient({
          ...opts,
          dshBin: 'fake-dsh-bin.js',
          promptIdleTimeoutMs: 90,
          promptMaxTotalMs: 500,
          spawnProcess: () => createFakeAcpChild({
            onFrame(frame, child) {
              if (frame.method === 'initialize') {
                child.send({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } });
              } else if (frame.method === 'session/new') {
                child.send({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-rec-1', configOptions: [] } });
              } else if (frame.method === 'session/resume') {
                resumed.push(frame.params.sessionId);
                child.send({ jsonrpc: '2.0', id: frame.id, result: { configOptions: [] } });
              } else if (frame.method === 'session/close') {
                closedCount += 1;
                child.send({ jsonrpc: '2.0', id: frame.id, result: {} });
              } else if (frame.method === 'session/prompt') {
                if (mySpawn >= 2) {
                  child.send({ jsonrpc: '2.0', id: frame.id, result: { stopReason: 'end_turn' } });
                }
                // mySpawn === 1 ignores prompt so PROMPT_TIMEOUT triggers.
              }
            },
          }),
        });
        return inner;
      },
    });

    await manager.updateConfig({ apiKey: 'sk-test', cwd: workDir, permissionMode: 'danger-full-access' });
    const first = await manager.runTask({ prompt: '第一次会超时', source: 'drawer' });
    assert.equal(first.ok, false);
    assert.match(first.error, /超时/);
    assert.equal(closedCount, 1, 'timed-out client must be recycled immediately');

    const second = await manager.runTask({ prompt: '再做一次', source: 'chat' });
    assert.equal(second.ok, true);
    assert.equal(spawns, 2);
    assert.deepEqual(resumed, ['sess-rec-1']);
    await manager.shutdown();
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('manager self-heals once when DSH rejects with a prompt is already in flight', async () => {
  const userData = makeTempDir('whale-agent-inflight-heal-');
  const workDir = makeTempDir('whale-agent-inflight-cwd-');
  let spawns = 0;
  const resumed = [];

  try {
    const manager = createDshAgentManager({
      userDataDir: userData,
      defaultCwd: workDir,
      createClient: (opts) => {
        const mySpawn = ++spawns;
        return createAcpClient({
          ...opts,
          dshBin: 'fake-dsh-bin.js',
          spawnProcess: () => createFakeAcpChild({
            onFrame(frame, child) {
              if (frame.method === 'initialize') {
                child.send({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } });
              } else if (frame.method === 'session/new') {
                child.send({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-heal-1', configOptions: [] } });
              } else if (frame.method === 'session/resume') {
                resumed.push(frame.params.sessionId);
                child.send({ jsonrpc: '2.0', id: frame.id, result: { configOptions: [] } });
              } else if (frame.method === 'session/close') {
                child.send({ jsonrpc: '2.0', id: frame.id, result: {} });
              } else if (frame.method === 'session/prompt') {
                if (mySpawn === 1) {
                  child.send({
                    jsonrpc: '2.0',
                    id: frame.id,
                    error: { code: -32602, message: 'Invalid params: a prompt is already in flight for this session' },
                  });
                } else {
                  child.send({ jsonrpc: '2.0', id: frame.id, result: { stopReason: 'end_turn' } });
                }
              }
            },
          }),
        });
      },
    });

    await manager.updateConfig({ apiKey: 'sk-test', cwd: workDir, permissionMode: 'danger-full-access' });
    const res = await manager.runTask({ prompt: '再做一次', source: 'chat' });
    assert.equal(res.ok, true);
    assert.equal(spawns, 2);
    assert.deepEqual(resumed, ['sess-heal-1']);
    await manager.shutdown();
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('stopCurrent force-recycles a slow-canceling DSH client so interject runs cleanly', async () => {
  const userData = makeTempDir('whale-agent-slow-stop-');
  const workDir = makeTempDir('whale-agent-slow-cwd-');
  let spawns = 0;

  try {
    const manager = createDshAgentManager({
      userDataDir: userData,
      defaultCwd: workDir,
      stopGraceMs: 60,
      createClient: (opts) => {
        const mySpawn = ++spawns;
        return createAcpClient({
          ...opts,
          dshBin: 'fake-dsh-bin.js',
          spawnProcess: () => createFakeAcpChild({
            onFrame(frame, child) {
              if (frame.method === 'initialize') {
                child.send({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } });
              } else if (frame.method === 'session/new') {
                child.send({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-stop-1', configOptions: [] } });
              } else if (frame.method === 'session/resume') {
                child.send({ jsonrpc: '2.0', id: frame.id, result: { configOptions: [] } });
              } else if (frame.method === 'session/close') {
                child.send({ jsonrpc: '2.0', id: frame.id, result: {} });
              } else if (frame.method === 'session/prompt') {
                if (mySpawn >= 2) {
                  child.send({ jsonrpc: '2.0', id: frame.id, result: { stopReason: 'end_turn' } });
                }
                // mySpawn === 1 ignores session/cancel and never replies to session/prompt.
              }
            },
          }),
        });
      },
    });

    await manager.updateConfig({ apiKey: 'sk-test', cwd: workDir, permissionMode: 'danger-full-access' });
    const firstPromise = manager.runTask({ prompt: '卡住的任务', source: 'drawer' });
    await new Promise(r => setTimeout(r, 40));

    const followUp = await manager.interject('改为只修这部分');
    const first = await firstPromise;
    assert.equal(first.cancelled, true);
    assert.equal(followUp.ok, true);
    assert.equal(spawns, 2);
    await manager.shutdown();
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('acp client disables default total wall-clock cap for long-horizon tasks', () => {
  assert.equal(PROMPT_MAX_TOTAL_MS, 0);
});

test('StuckDetector halts repeated identical tool calls and ignores duplicate updates for the same toolCallId', async () => {
  const sameIdCheck = detectStuckLoop([
    { toolCallId: 'c1', title: 'read_file', inputSummary: '{"path":"a.py"}', status: 'completed' },
  ], { repeatLimit: 4, failLimit: 3 });
  assert.equal(sameIdCheck.stuck, false);

  const userData = makeTempDir('whale-agent-stuck-');
  const workDir = makeTempDir('whale-agent-stuck-cwd-');
  let spawns = 0;

  try {
    const manager = createDshAgentManager({
      userDataDir: userData,
      defaultCwd: workDir,
      stuckRepeatLimit: 4,
      createClient: (opts) => {
        spawns += 1;
        return createAcpClient({
          ...opts,
          dshBin: 'fake-dsh-bin.js',
          spawnProcess: () => createFakeAcpChild({
            onFrame(frame, child) {
              if (frame.method === 'initialize') {
                child.send({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } });
              } else if (frame.method === 'session/new') {
                child.send({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-stuck-1', configOptions: [] } });
              } else if (frame.method === 'session/close') {
                child.send({ jsonrpc: '2.0', id: frame.id, result: {} });
              } else if (frame.method === 'session/prompt') {
                // Emit 3 progress updates for the same callId (must count as 1), then 3 more identical calls -> total 4!
                for (let k = 0; k < 3; k += 1) {
                  child.send({
                    jsonrpc: '2.0',
                    method: 'session/update',
                    params: {
                      sessionId: 'sess-stuck-1',
                      update: {
                        sessionUpdate: 'tool_call_update',
                        toolCallId: 'dup-0',
                        title: 'read_file',
                        kind: 'read',
                        status: 'completed',
                        rawInput: { path: 'app.py' },
                      },
                    },
                  });
                }
                for (let i = 1; i <= 3; i += 1) {
                  child.send({
                    jsonrpc: '2.0',
                    method: 'session/update',
                    params: {
                      sessionId: 'sess-stuck-1',
                      update: {
                        sessionUpdate: 'tool_call',
                        toolCallId: `loop-${i}`,
                        title: 'read_file',
                        kind: 'read',
                        status: 'completed',
                        rawInput: { path: 'app.py' },
                      },
                    },
                  });
                }
              }
            },
          }),
        });
      },
    });

    await manager.updateConfig({ apiKey: 'sk-test', cwd: workDir, permissionMode: 'danger-full-access' });
    const res = await manager.runTask({ prompt: '分析代码', source: 'drawer' });
    assert.equal(res.ok, false);
    assert.equal(res.task.status, 'failed');
    assert.match(res.error, /重复执行/);
    assert.equal(spawns, 1);
    await manager.shutdown();
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('resumeTaskWithSnapshot excludes secrets, injects workspace file snapshot, and resumes same session', async () => {
  const userData = makeTempDir('whale-agent-snap-');
  const workDir = makeTempDir('whale-agent-snap-cwd-');
  fs.writeFileSync(path.join(workDir, 'backend.py'), 'print("ok")\n', 'utf8');
  fs.mkdirSync(path.join(workDir, 'frontend'));
  fs.writeFileSync(path.join(workDir, 'frontend', 'App.vue'), '<template/>\n', 'utf8');
  fs.writeFileSync(path.join(workDir, '.env'), 'SECRET=should_never_leak\n', 'utf8');

  const snapshot = collectWorkspaceSnapshot(workDir);
  assert.match(snapshot, /backend\.py/);
  assert.match(snapshot, /App\.vue/);
  assert.equal(/\.env|SECRET/.test(snapshot), false);

  const promptsSeen = [];
  const resumedIds = [];
  let run = 0;

  try {
    const manager = createDshAgentManager({
      userDataDir: userData,
      defaultCwd: workDir,
      createClient: (opts) => createAcpClient({
        ...opts,
        dshBin: 'fake-dsh-bin.js',
        promptIdleTimeoutMs: 80,
        spawnProcess: () => createFakeAcpChild({
          onFrame(frame, child) {
            if (frame.method === 'initialize') {
              child.send({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } });
            } else if (frame.method === 'session/new') {
              child.send({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-snap-1', configOptions: [] } });
            } else if (frame.method === 'session/resume') {
              resumedIds.push(frame.params.sessionId);
              child.send({ jsonrpc: '2.0', id: frame.id, result: { configOptions: [] } });
            } else if (frame.method === 'session/close') {
              child.send({ jsonrpc: '2.0', id: frame.id, result: {} });
            } else if (frame.method === 'session/prompt') {
              run += 1;
              promptsSeen.push(frame.params.prompt[0].text);
              if (run >= 2) {
                child.send({ jsonrpc: '2.0', id: frame.id, result: { stopReason: 'end_turn' } });
              }
            }
          },
        }),
      }),
    });

    await manager.updateConfig({ apiKey: 'sk-test', cwd: workDir, permissionMode: 'danger-full-access' });
    const first = await manager.runTask({ prompt: '完成后端和前端页面', source: 'drawer' });
    assert.equal(first.ok, false);

    const resumed = await manager.resumeTaskWithSnapshot(first.task.id);
    assert.equal(resumed.ok, true);
    assert.deepEqual(resumedIds, ['sess-snap-1']);
    assert.match(promptsSeen[1], /断点续跑/);
    assert.match(promptsSeen[1], /完成后端和前端页面/);
    assert.match(promptsSeen[1], /backend\.py/);
    assert.equal(/\.env/.test(promptsSeen[1]), false);
    await manager.shutdown();
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('chat interjection reports isRunning in routingSessions, marks old run interjected, and preserves chat source', async () => {
  const userData = makeTempDir('whale-agent-interject-');
  const workDir = makeTempDir('whale-agent-interject-cwd-');
  const emitted = [];
  let promptCalls = 0;

  try {
    const manager = createDshAgentManager({
      userDataDir: userData,
      defaultCwd: workDir,
      stopGraceMs: 50,
      emitEvent: (name, payload) => emitted.push({ name, payload }),
      createClient: (opts) => createAcpClient({
        ...opts,
        dshBin: 'fake-dsh-bin.js',
        spawnProcess: () => createFakeAcpChild({
          onFrame(frame, child) {
            if (frame.method === 'initialize') {
              child.send({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } });
            } else if (frame.method === 'session/new') {
              child.send({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-int-1', configOptions: [] } });
            } else if (frame.method === 'session/resume') {
              child.send({ jsonrpc: '2.0', id: frame.id, result: { configOptions: [] } });
            } else if (frame.method === 'session/prompt') {
              promptCalls += 1;
              if (promptCalls === 1) {
                // Keep first prompt open while we inspect routingSessions and trigger chat interjection
                child._openPromptId = frame.id;
              } else {
                child.send({
                  jsonrpc: '2.0',
                  method: 'session/update',
                  params: {
                    sessionId: 'sess-int-1',
                    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '已按插话继续完成' } },
                  },
                });
                child.send({ jsonrpc: '2.0', id: frame.id, result: { stopReason: 'end_turn' } });
              }
            } else if (frame.method === 'session/cancel' && child._openPromptId) {
              child.send({ jsonrpc: '2.0', id: child._openPromptId, result: { stopReason: 'cancelled' } });
              child._openPromptId = null;
            } else if (frame.method === 'session/close') {
              child.send({ jsonrpc: '2.0', id: frame.id, result: {} });
            }
          },
        }),
      }),
    });

    await manager.updateConfig({ apiKey: 'sk-test-int', cwd: workDir, permissionMode: 'danger-full-access' });
    const firstPromise = manager.runTask({ prompt: '先写后端代码', source: 'chat', personaId: 'p_12345678' });

    for (let i = 0; i < 40; i += 1) {
      if (manager.snapshot().activeTask?.status === 'running') break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const routing = manager.listSessionsForRouting();
    assert.equal(routing.length, 1);
    assert.equal(routing[0].isRunning, true);
    assert.match(routing[0].runningPrompt, /先写后端代码/);

    const interjectRes = await manager.interject({
      text: '不用限制时间，直接一次性做完',
      source: 'chat',
      personaId: 'p_12345678',
    });
    const firstRes = await firstPromise;

    assert.equal(firstRes.interjected, true);
    assert.equal(interjectRes.ok, true);
    assert.equal(interjectRes.task.source, 'chat');
    assert.equal(interjectRes.task.personaId, 'p_12345678');
    assert.match(interjectRes.task.prompt, /不用限制时间/);
    await manager.shutdown();
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('thought chunks emit incremental delta events and concatenate cleanly without artificial newlines', async () => {
  const userData = makeTempDir('whale-agent-thought-');
  const workDir = makeTempDir('whale-agent-thought-cwd-');
  const thoughtDeltas = [];

  try {
    const manager = createDshAgentManager({
      userDataDir: userData,
      defaultCwd: workDir,
      emitEvent: (name, payload) => {
        if (name === 'delta' && payload?.kind === 'thought') {
          thoughtDeltas.push(payload);
        }
      },
      createClient: (opts) => createAcpClient({
        ...opts,
        dshBin: 'fake-dsh-bin.js',
        spawnProcess: () => createFakeAcpChild({
          onFrame(frame, child) {
            if (frame.method === 'initialize') {
              child.send({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } });
            } else if (frame.method === 'session/new') {
              child.send({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-th-1', configOptions: [] } });
            } else if (frame.method === 'session/prompt') {
              const partA = 'First long thought chunk over forty characters to ensure no newline inserted ';
              const partB = 'and second long thought chunk also over forty characters continuing smoothly.';
              child.send({
                jsonrpc: '2.0',
                method: 'session/update',
                params: { sessionId: 'sess-th-1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: partA } } },
              });
              child.send({
                jsonrpc: '2.0',
                method: 'session/update',
                params: { sessionId: 'sess-th-1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: partB } } },
              });
              child.send({ jsonrpc: '2.0', id: frame.id, result: { stopReason: 'end_turn' } });
            } else if (frame.method === 'session/close') {
              child.send({ jsonrpc: '2.0', id: frame.id, result: {} });
            }
          },
        }),
      }),
    });

    await manager.updateConfig({ apiKey: 'sk-test-th', cwd: workDir, permissionMode: 'danger-full-access' });
    const res = await manager.runTask({ prompt: '分析代码', source: 'drawer' });
    assert.equal(res.ok, true);
    assert.equal(thoughtDeltas.length, 2);
    assert.equal(thoughtDeltas[0].thoughtId, thoughtDeltas[1].thoughtId);
    const tl = manager.snapshot().tasks[0].timeline;
    const thoughtItem = tl.find((item) => item.type === 'thought');
    assert.ok(thoughtItem);
    assert.equal(thoughtItem.text.includes('\n'), false);
    assert.match(thoughtItem.text, /inserted and second/);
    await manager.shutdown();
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('manager tracks continuity modes (new, warm, resumed, fallback) and exposes taskCount/hasContext', async () => {
  const userData = makeTempDir('whale-agent-cont-');
  const workDir = makeTempDir('whale-agent-cont-cwd-');
  let allowResume = true;
  let seq = 0;

  try {
    const createClient = (opts) => createAcpClient({
      ...opts,
      dshBin: 'fake-dsh-bin.js',
      spawnProcess: () => createFakeAcpChild({
        onFrame(frame, child) {
          if (frame.method === 'initialize') {
            child.send({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } });
          } else if (frame.method === 'session/new') {
            seq += 1;
            child.send({ jsonrpc: '2.0', id: frame.id, result: { sessionId: `sess-cont-${seq}`, configOptions: [] } });
          } else if (frame.method === 'session/resume') {
            if (allowResume) {
              child.send({ jsonrpc: '2.0', id: frame.id, result: { configOptions: [] } });
            } else {
              child.send({ jsonrpc: '2.0', id: frame.id, error: { code: -32602, message: 'session expired' } });
            }
          } else if (frame.method === 'session/prompt') {
            child.send({ jsonrpc: '2.0', id: frame.id, result: { stopReason: 'end_turn' } });
          } else if (frame.method === 'session/close') {
            child.send({ jsonrpc: '2.0', id: frame.id, result: {} });
          }
        },
      }),
    });

    const mgr1 = createDshAgentManager({ userDataDir: userData, defaultCwd: workDir, createClient });
    await mgr1.updateConfig({ apiKey: 'sk-test-cont', cwd: workDir, permissionMode: 'danger-full-access' });

    const r1 = await mgr1.runTask({ prompt: '第一轮初始化', source: 'drawer' });
    assert.equal(r1.ok, true);
    assert.equal(r1.task.continuityMode, 'new');
    assert.equal(mgr1.snapshot().continuity.mode, 'new');

    const r2 = await mgr1.runTask({ prompt: '第二轮继续修改', source: 'chat' });
    assert.equal(r2.ok, true);
    assert.equal(r2.task.continuityMode, 'warm');
    const routing = mgr1.listSessionsForRouting();
    assert.equal(routing[0].taskCount, 2);
    assert.equal(routing[0].hasContext, true);
    await mgr1.shutdown();

    // Simulate app restart -> session/resume succeeds -> mode === 'resumed'
    const mgr2 = createDshAgentManager({ userDataDir: userData, defaultCwd: workDir, createClient });
    const r3 = await mgr2.runTask({ prompt: '重启后第三轮', source: 'drawer' });
    assert.equal(r3.ok, true);
    assert.equal(r3.task.continuityMode, 'resumed');
    await mgr2.shutdown();

    // Simulate failed session/resume -> mode === 'fallback' with resumeError
    allowResume = false;
    const mgr3 = createDshAgentManager({ userDataDir: userData, defaultCwd: workDir, createClient });
    const r4 = await mgr3.runTask({ prompt: '第四轮续接失败测试', source: 'drawer' });
    assert.equal(r4.ok, true);
    assert.equal(r4.task.continuityMode, 'fallback');
    assert.match(r4.task.resumeError, /session expired/);
    await mgr3.shutdown();
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('image passthrough: profile input modalities, ACP image blocks, history privacy, and text fallback', async () => {
  const userData = makeTempDir('whale-agent-img-');
  const workDir = makeTempDir('whale-agent-img-cwd-');
  const pngB64 = Buffer.from('fake-png-bytes').toString('base64');
  const dataUrl = `data:image/png;base64,${pngB64}`;
  const seenPrompts = [];
  let rejectImageOnce = false;
  let imageCapability = true;

  try {
    const store = createProfileStore({ rootDir: userData, defaultCwd: workDir });
    const rtDefault = store.syncRuntimeProfile();
    const patchDefault = JSON.parse(fs.readFileSync(path.join(rtDefault.profileDir, 'cordis.patch.yml'), 'utf8'));
    const piDefault = patchDefault.find((row) => row.id === 'llm-pi-ai');
    assert.deepEqual(piDefault.config.providers['whale-api'].models[0].input, ['text', 'image']);

    store.saveConfig({ supportsImageInput: false });
    const rtTextOnly = store.syncRuntimeProfile();
    const patchText = JSON.parse(fs.readFileSync(path.join(rtTextOnly.profileDir, 'cordis.patch.yml'), 'utf8'));
    const piText = patchText.find((row) => row.id === 'llm-pi-ai');
    assert.deepEqual(piText.config.providers['whale-api'].models[0].input, ['text']);

    const createClient = (opts) => createAcpClient({
      ...opts,
      dshBin: 'fake-dsh-bin.js',
      spawnProcess: () => createFakeAcpChild({
        onFrame(frame, child) {
          if (frame.method === 'initialize') {
            child.send({
              jsonrpc: '2.0',
              id: frame.id,
              result: {
                protocolVersion: 1,
                agentCapabilities: { promptCapabilities: { image: imageCapability } },
              },
            });
          } else if (frame.method === 'session/new') {
            child.send({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-img-1', configOptions: [] } });
          } else if (frame.method === 'session/prompt') {
            seenPrompts.push(frame.params.prompt);
            const hasImage = frame.params.prompt.some((b) => b.type === 'image');
            if (rejectImageOnce && hasImage) {
              rejectImageOnce = false;
              child.send({ jsonrpc: '2.0', id: frame.id, error: { code: -32602, message: 'model does not declare image input' } });
              return;
            }
            child.send({ jsonrpc: '2.0', id: frame.id, result: { stopReason: 'end_turn' } });
          } else if (frame.method === 'session/close') {
            child.send({ jsonrpc: '2.0', id: frame.id, result: {} });
          }
        },
      }),
    });

    const mgr = createDshAgentManager({ userDataDir: userData, defaultCwd: workDir, createClient });
    await mgr.updateConfig({ apiKey: 'sk-test-img', cwd: workDir, permissionMode: 'danger-full-access', supportsImageInput: true });

    const r1 = await mgr.runTask({
      prompt: '看看截图里的黑屏区域',
      source: 'chat',
      images: [{ data_url: dataUrl }, { data_url: 'data:text/plain;base64,Zm9v' }],
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.task.imageCount, 1);
    assert.equal(seenPrompts[0].length, 2);
    assert.deepEqual(seenPrompts[0][1], { type: 'image', data: pngB64, mimeType: 'image/png' });

    const savedHistory = fs.readFileSync(path.join(userData, 'dsh-agent', 'history.json'), 'utf8');
    assert.equal(savedHistory.includes(pngB64), false);

    // If upstream rejects image input dynamically, manager retries once as text-only
    rejectImageOnce = true;
    const r2 = await mgr.runTask({
      prompt: '再看一次',
      source: 'chat',
      images: [{ data_url: dataUrl }],
    });
    assert.equal(r2.ok, true);
    assert.equal(r2.task.imageCount, 0);
    assert.equal(seenPrompts[2].length, 1);

    // If server does not advertise image promptCapabilities, acp-client omits image blocks cleanly
    imageCapability = false;
    await mgr.updateConfig({ supportsImageInput: false });
    const r3 = await mgr.runTask({
      prompt: '纯文本模式测试',
      source: 'chat',
      images: [{ data_url: dataUrl }],
    });
    assert.equal(r3.ok, true);
    assert.equal(seenPrompts[3].length, 1);
    assert.equal(seenPrompts[3][0].type, 'text');

    await mgr.shutdown();
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('usage telemetry accumulates tokens, cache hits, tok/s, and context window across events', async () => {
  const userData = makeTempDir('whale-agent-usage-');
  const workDir = makeTempDir('whale-agent-usage-cwd-');

  try {
    const store = createProfileStore({ rootDir: userData, defaultCwd: workDir });
    const rt = store.syncRuntimeProfile();
    const observerPath = path.join(rt.profileDir, 'whale-subagent-observer.mjs');
    assert.equal(fs.existsSync(observerPath), true);
    const observerSrc = fs.readFileSync(observerPath, 'utf8');
    assert.match(observerSrc, /kind:\s*'usage_stats'/);

    let fakeOnUpdate = null;
    const manager = createDshAgentManager({
      userDataDir: userData,
      defaultCwd: workDir,
      createClient: (opts) => {
        fakeOnUpdate = opts.onUpdate;
        return createAcpClient({
          ...opts,
          dshBin: 'fake-dsh-bin.js',
          spawnProcess: () => createFakeAcpChild({
            onFrame(frame, child) {
              if (frame.method === 'initialize') {
                child.send({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } });
              } else if (frame.method === 'session/new') {
                child.send({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-usage-1', configOptions: [] } });
              } else if (frame.method === 'session/prompt') {
                child.send({
                  jsonrpc: '2.0',
                  method: 'session/update',
                  params: {
                    sessionId: 'sess-usage-1',
                    update: { sessionUpdate: 'usage_update', used: 12000, size: 128000 },
                  },
                });
                fakeOnUpdate?.({
                  kind: 'usage_stats',
                  inputTokens: 1000,
                  outputTokens: 300,
                  cacheReadTokens: 3000,
                  cacheWriteTokens: 0,
                  durationMs: 2000,
                  contextWindow: 128000,
                });
                fakeOnUpdate?.({
                  kind: 'usage_stats',
                  inputTokens: 500,
                  outputTokens: 200,
                  cacheReadTokens: 1500,
                  cacheWriteTokens: 0,
                  durationMs: 500,
                  contextWindow: 128000,
                });
                child.send({ jsonrpc: '2.0', id: frame.id, result: { stopReason: 'end_turn' } });
              } else if (frame.method === 'session/close') {
                child.send({ jsonrpc: '2.0', id: frame.id, result: {} });
              }
            },
          }),
        });
      },
    });

    await manager.updateConfig({ apiKey: 'sk-test-usage', cwd: workDir, permissionMode: 'danger-full-access' });
    const res = await manager.runTask({ prompt: '统计 token 速率', source: 'drawer' });
    assert.equal(res.ok, true);
    const u = res.task.usage;
    assert.ok(u);
    assert.equal(u.inputTokens, 1500);
    assert.equal(u.outputTokens, 500);
    assert.equal(u.cacheReadTokens, 4500);
    assert.equal(u.totalTokens, 6500);
    assert.equal(u.decodeMs, 2500);
    assert.equal(u.lastTokensPerSec, 400);
    assert.equal(u.avgTokensPerSec, 200);
    assert.equal(u.contextUsed, 12000);
    assert.equal(u.contextSize, 128000);
    assert.equal(u.stepsWithUsage, 2);
    await manager.shutdown();
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('drawer UI hooks expose resize handle, header subagents sheet, sticky status dock, user avatar, and compact embed CSS', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'ui', 'index.html'), 'utf8');
  for (const id of [
    'agent-resize-handle',
    'agent-subagents-toggle',
    'agent-subagents-sheet',
    'agent-subagents-sheet-body',
    'agent-status-dock',
    'agent-progress-bar',
    'agent-usage-strip',
  ]) {
    assert.equal(html.includes(`id="${id}"`), true, `missing #${id} in ui/index.html`);
  }
  const drawerCss = fs.readFileSync(path.join(__dirname, '..', 'ui', 'agent-drawer.css'), 'utf8');
  assert.match(drawerCss, /\.agent-resize-handle/);
  assert.match(drawerCss, /\.agent-status-dock/);
  assert.match(drawerCss, /\.agent-subagents-sheet/);

  const dailyCss = fs.readFileSync(path.join(__dirname, '..', 'ui', 'daily-layout.css'), 'utf8');
  assert.match(dailyCss, /\.message\.user \.message-avatar\s*\{[\s\S]*display:\s*grid/);

  const consoleCss = fs.readFileSync(path.join(__dirname, '..', 'engine', 'webadmin', 'desktop', 'console-theme.css'), 'utf8');
  assert.equal(/flex-direction:\s*column/.test(consoleCss), false);
});
