'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { projectKey, UUID } = require('./session-store.cjs');

// Only the sealed synthetic verifier can launch this replay process.
function createToolReplay({ data, evidence, selected }) {
  const root = path.dirname(path.dirname(evidence));
  assert.equal(path.basename(evidence), 'verify-tool');
  assert.equal(data, path.join(root, 'synthetic-data'));
  assert.equal(selected.id, null);
  assert(UUID.test(selected.token));
  assert.equal(selected.folder, path.join(data, 'conversations', selected.token));
  assert.equal(selected.cwd, path.join(selected.folder, 'work'));

  const node = 'D:\\chengku2\\node\\node.exe';
  const entry = path.join(root, 'integration', 'native-runtime', 'verify-tool-worker.cjs');
  const storage = path.join(selected.folder, 'sessions');
  const sessionId = randomUUID();
  const env = { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR };
  return spawn(node, ['--permission', '--allow-fs-read=' + entry, '--allow-fs-write=' + storage,
    entry, storage, projectKey(selected.cwd), sessionId], {
    cwd: selected.cwd, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
}

module.exports = { createToolReplay };
