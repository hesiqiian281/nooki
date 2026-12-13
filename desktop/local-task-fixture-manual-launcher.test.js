'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

test('manual diagnostic launches the GUI without a Windows hidden startup request', async () => {
  const root = path.resolve(__dirname, '..');
  const child = new EventEmitter(); child.stderr = new PassThrough();
  const calls = [], output = [], writes = [];
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'scripts/start-local-fixture-diagnostic.cjs'), 'utf8'), {
    module, __dirname: path.join(root, 'scripts'),
    process: { platform: 'win32', env: {}, stdout: { write: value => output.push(value) }, stderr: { write() {} } },
    require(name) {
      if (name === 'node:path') return path;
      if (name === 'node:fs') return {
        statSync: () => ({ isFile: () => true }), mkdirSync() {}, realpathSync: value => value,
        lstatSync: () => ({ isSymbolicLink: () => false }), mkdtempSync: prefix => prefix + 'owned',
        createWriteStream: () => new PassThrough(), writeFileSync: (file, body) => writes.push({ file, body }),
      };
      if (name === 'node:child_process') return { spawn: (...args) => { calls.push(args); return child; } };
      throw new Error('unexpected_module');
    },
  });
  const pending = module.exports.main([]);
  assert.equal(calls.length, 1);
  const [binary, args, options] = calls[0];
  const correctStartup = options.windowsHide === false;
  assert.equal(binary, path.join(root, 'node_modules/electron/dist/electron.exe'));
  assert.deepEqual(Array.from(args), [root, '--local-task-fixture-diagnostics']);
  assert.equal(options.cwd, root);
  // Complete the owned fake child even on the original failing implementation.
  child.stderr.end(); child.emit('close', 0);
  assert.equal(await pending, 0);
  assert.equal(correctStartup, true, 'A GUI diagnostic must not inherit SW_HIDE from its launcher');
  assert.match(output.join(''), /正在启动本地夹具诊断/);
  assert.match(output.join(''), /本次诊断已退出/);
  assert.equal(JSON.parse(writes[0].body).exitCode, 0);
});
