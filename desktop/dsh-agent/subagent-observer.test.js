'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const { createAcpClient, inferToolPresentation, PROMPT_IDLE_TIMEOUT_MS } = require('./acp-client');
const { createProfileStore } = require('./profile');

test('inferToolPresentation recognizes subagent delegation tools', () => {
  const pres = inferToolPresentation('invoke_subagent', 'other', { role: 'Codebase Researcher', prompt: 'Inspect logs' });
  assert.equal(pres.toolKind, 'subagent');
  assert.equal(pres.summaryText, 'Codebase Researcher');
});

test('syncRuntimeProfile generates valid whale-subagent-observer plugin and patch entry', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-prof-'));
  try {
    const store = createProfileStore({ rootDir: tmp, defaultCwd: tmp });
    const rt = store.syncRuntimeProfile();
    const obsPath = path.join(rt.profileDir, 'whale-subagent-observer.mjs');
    assert.equal(fs.existsSync(obsPath), true);
    const patch = JSON.parse(fs.readFileSync(path.join(rt.profileDir, 'cordis.patch.yml'), 'utf8'));
    const hasObserver = patch.some(row => Array.isArray(row.insert) && row.insert.some(x => x.id === 'whale-subagent-observer'));
    assert.equal(hasObserver, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('acp-client tails subagent sideband events filtered by parentSession and cleans up on close', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-acp-sa-'));
  const dshFake = path.join(tmp, 'bin.js');
  fs.writeFileSync(dshFake, '', 'utf8');
  const seen = [];
  let spawnedEnv = null;
  let fakeChild = null;

  const client = createAcpClient({
    nodeBin: 'node',
    dshBin: dshFake,
    dshHome: tmp,
    profileName: 'whale-agent',
    cwd: tmp,
    spawnProcess: (_bin, _args, opts) => {
      spawnedEnv = opts.env;
      const proc = new EventEmitter();
      proc.stdin = new PassThrough();
      proc.stdout = new PassThrough();
      proc.stderr = new PassThrough();
      proc.exitCode = null;
      proc.signalCode = null;
      proc.kill = () => {
        proc.exitCode = 0;
        proc.emit('exit', 0, null);
      };
      proc.stdin.on('data', chunk => {
        for (const line of String(chunk).split('\n').filter(Boolean)) {
          const msg = JSON.parse(line);
          if (msg.method === 'initialize') {
            proc.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\n');
          } else if (msg.method === 'session/new') {
            proc.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-root-1', configOptions: [] } }) + '\n');
          } else if (msg.method === 'session/close') {
            proc.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\n');
          }
        }
      });
      proc.stdin.once('finish', () => {
        if (proc.exitCode === null) {
          proc.exitCode = 0;
          proc.emit('exit', 0, null);
        }
      });
      fakeChild = proc;
      return proc;
    },
    onUpdate: (evt) => seen.push(evt),
  });

  try {
    await client.start();
    const logPath = spawnedEnv.WHALE_SUBAGENT_LOG;
    assert(logPath);
    fs.writeFileSync(
      logPath,
      JSON.stringify({ ts: 1, kind: 'status', subagentId: 'sa-1', parentSession: 'sess-root-1', status: 'running', label: 'Searcher' }) + '\n'
      + JSON.stringify({ ts: 2, kind: 'tool_call', subagentId: 'sa-1', parentSession: 'sess-root-1', callId: 'c1', name: 'read_file', summary: 'a.py' }) + '\n'
      + JSON.stringify({ ts: 3, kind: 'tool_call', subagentId: 'sa-other', parentSession: 'other-sess', callId: 'c2', name: 'read_file', summary: 'b.py' }) + '\n',
      'utf8',
    );
    await new Promise(r => setTimeout(r, 450));
    await client.close();
    assert.equal(fakeChild.exitCode, 0);
    assert.equal(seen.filter(e => e.kind === 'subagent').length, 2);
    assert.equal(seen[0].eventKind, 'status');
    assert.equal(seen[0].subagentId, 'sa-1');
    assert.equal(seen[1].eventKind, 'tool_call');
    assert.equal(seen[1].name, 'read_file');
    assert.equal(fs.existsSync(logPath), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('acp-client disables hard idle timeout by default and emits soft stall_warning / stall_cleared without killing', async () => {
  assert.equal(PROMPT_IDLE_TIMEOUT_MS, 0);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-acp-stall-'));
  const dshFake = path.join(tmp, 'bin.js');
  fs.writeFileSync(dshFake, '', 'utf8');
  const seen = [];
  let promptRpcId = null;
  let fakeChild = null;
  let envVars = null;

  const client = createAcpClient({
    nodeBin: 'node',
    dshBin: dshFake,
    dshHome: tmp,
    profileName: 'whale-agent',
    cwd: tmp,
    promptStallWarnMs: 120,
    spawnProcess: (_bin, _args, opts) => {
      envVars = opts.env;
      const proc = new EventEmitter();
      proc.stdin = new PassThrough();
      proc.stdout = new PassThrough();
      proc.stderr = new PassThrough();
      proc.exitCode = null;
      proc.signalCode = null;
      proc.kill = () => {
        proc.exitCode = 0;
        proc.emit('exit', 0, null);
      };
      proc.stdin.on('data', chunk => {
        for (const line of String(chunk).split('\n').filter(Boolean)) {
          const msg = JSON.parse(line);
          if (msg.method === 'initialize') {
            proc.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\n');
          } else if (msg.method === 'session/new') {
            proc.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-stall-1', configOptions: [] } }) + '\n');
          } else if (msg.method === 'session/prompt') {
            promptRpcId = msg.id;
          } else if (msg.method === 'session/close') {
            proc.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\n');
          }
        }
      });
      proc.stdin.once('finish', () => {
        if (proc.exitCode === null) {
          proc.exitCode = 0;
          proc.emit('exit', 0, null);
        }
      });
      fakeChild = proc;
      return proc;
    },
    onUpdate: (evt) => seen.push(evt),
  });

  try {
    await client.start();
    const promptPromise = client.prompt('run long task');
    await new Promise(r => setTimeout(r, 260));
    assert(seen.some(e => e.kind === 'stall_warning'), 'expected soft stall_warning event');
    assert.equal(fakeChild.exitCode, null, 'child must NOT be killed on soft stall warning');

    // Emit subagent progress -> touches timer and emits stall_cleared
    fs.writeFileSync(
      envVars.WHALE_SUBAGENT_LOG,
      JSON.stringify({ ts: 10, kind: 'status', subagentId: 'sa-long', parentSession: 'sess-stall-1', status: 'running', label: 'LongWorker' }) + '\n',
      'utf8',
    );
    await new Promise(r => setTimeout(r, 420));
    assert(seen.some(e => e.kind === 'stall_cleared'), 'expected stall_cleared when subagent activity arrives');

    // Finish prompt cleanly
    fakeChild.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: promptRpcId, result: { stopReason: 'end_turn' } }) + '\n');
    const res = await promptPromise;
    assert.equal(res.stopReason, 'end_turn');
    await client.close();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
