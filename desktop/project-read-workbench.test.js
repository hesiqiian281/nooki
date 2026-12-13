'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ROOT = path.resolve(__dirname, '..');
function admission() {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'project-read-workbench-admission.js'), 'utf8'), { require, __dirname, module, process });
  const original = module.exports.prepareWorkbench;
  return { ...module.exports, prepareWorkbench: (args, app, environment) => original(args, app, environment || { TEMP: path.join(args[4] || '.', 'temp'), TMP: path.join(args[4] || '.', 'temp') }) };
}
function fixture() {
  const base = path.join(ROOT, '.runtime-cache'); fs.mkdirSync(base, { recursive: true });
  const stage = fs.mkdtempSync(path.join(base, 'project-read-workbench-'));
  for (const dir of ['profile', 'session', 'crash', 'logs', 'temp']) fs.mkdirSync(path.join(stage, dir));
  const paths = {}, calls = [], app = { isPackaged: false, isReady: () => false,
    setPath: (key, p) => { calls.push(key); paths[key] = p; }, setAppLogsPath: p => { calls.push('logs'); paths.logs = p; }, getPath: key => paths[key] };
  return { stage, app, paths, calls, args: ['--dev', '--dev-project-read-owned', '--dev-project-read-workbench', '--stage', stage, '--case', 'normal'] };
}
test('R2 admission binds a fresh owned profile before ready; forged receipt and re-entry denied', () => {
  const f = fixture(), a = admission(), receipt = a.prepareWorkbench(f.args, f.app);
  assert.deepEqual(f.calls, ['userData', 'sessionData', 'crashDumps', 'logs']);
  assert.equal(a.verifyWorkbench(receipt, f.app).stage, f.stage);
  assert.throws(() => a.verifyWorkbench({}, f.app), /receipt_invalid/);
  assert.throws(() => a.prepareWorkbench(f.args, f.app), /admission_invalid/);
  f.paths.userData += '-changed'; assert.throws(() => a.verifyWorkbench(receipt, f.app), /profile_changed/);
});
test('R2 rejects missing/duplicate flags, arbitrary source/case, packaged, late, reused stage before data access', () => {
  for (const transform of [args => args.slice(1), args => [...args, '--dev'], args => args.map(x => x === 'normal' ? 'arbitrary' : x), args => args.map(x => x.includes('project-read-workbench-') ? 'C:/Users' : x)]) {
    const f = fixture(); assert.throws(() => admission().prepareWorkbench(transform(f.args), f.app)); assert.equal(f.calls.length, 0);
  }
  for (const change of [f => { f.app.isPackaged = true; }, f => { f.app.isReady = () => true; }, f => fs.writeFileSync(path.join(f.stage, 'profile/old.txt'), 'owned test')]) {
    const f = fixture(); change(f); assert.throws(() => admission().prepareWorkbench(f.args, f.app)); assert.equal(f.calls.length, 0);
  }
  const f = fixture(); admission().prepareWorkbench(f.args, f.app);
  assert.throws(() => admission().prepareWorkbench(f.args, f.app));
  const other = fixture(); assert.throws(() => admission().prepareWorkbench(other.args, other.app, { TEMP: 'C:/Users', TMP: 'C:/Users' }), /temporary_environment_invalid/);
  assert.equal(other.calls.length, 0);
});
test('R2 pre-main route never falls back to business main and packaged refuses before diagnostic imports', async () => {
  const source = fs.readFileSync(path.join(__dirname, 'source-launch.js'), 'utf8');
  for (const packaged of [true, false]) {
    const required = [], exits = [], calls = [], app = { isPackaged: packaged, exit: code => exits.push(code) }, module = { exports: null };
    vm.runInNewContext(source, { module, process: { argv: ['electron.exe', '.', '--dev-project-read-workbench'], env: {}, stderr: { write() {} } },
      require: name => { required.push(name); if (name === 'electron') return { app };
        if (name === './project-read-workbench-admission') return { prepareWorkbench: () => { calls.push('admit'); return {}; } };
        if (name === './project-read-workbench') return { startWorkbench: () => { calls.push('start'); return Promise.resolve(); } };
        throw Error('ordinary main forbidden'); },
    });
    await Promise.resolve(); assert.equal(required.includes('./main'), false);
    if (packaged) { assert.deepEqual(required, ['electron']); assert.deepEqual(exits, [2]); }
    else assert.deepEqual(calls, ['admit', 'start']);
  }
});
test('R2 invalid admission and injected launch environments fail without business fallback', () => {
  const source = fs.readFileSync(path.join(__dirname, 'source-launch.js'), 'utf8');
  for (const env of [{}, { NODE_OPTIONS: '--inspect' }, { ELECTRON_RUN_AS_NODE: '1' }]) {
    const exits = [], imports = [];
    vm.runInNewContext(source, { module: { exports: {} }, process: { argv: ['electron.exe', '.', '--dev-project-read-workbench=bad'], env, stderr: { write() {} } },
      require: name => { imports.push(name); if (name === 'electron') return { app: { isPackaged: false, exit: code => exits.push(code) } };
        if (name === './project-read-workbench-admission') return { prepareWorkbench: () => { throw Error('invalid'); } }; throw Error('must not start'); } });
    assert.deepEqual(exits, [2]); assert.equal(imports.includes('./main'), false); assert.equal(imports.includes('./project-read-workbench'), false);
  }
});
test('R2 legacy owned-only opt-in cannot accidentally fall through to a real QQ profile', () => {
  const source = fs.readFileSync(path.join(__dirname, 'source-launch.js'), 'utf8'), exits = [];
  vm.runInNewContext(source, { module: { exports: {} }, process: { argv: ['electron.exe', '.', '--dev', '--dev-project-read-owned'], env: {}, stderr: { write() {} } },
    require: name => { if (name === 'electron') return { app: { isPackaged: false, exit: code => exits.push(code) } };
      if (name === './project-read-workbench-admission') return { prepareWorkbench: () => { throw Error('missing isolated workbench mode'); } }; throw Error('business fallback forbidden'); } });
  assert.deepEqual(exits, [2]);
});
test('R2 exact asset manifest covers original index resources and excludes backend/filesystem authority', () => {
  const source = fs.readFileSync(path.join(__dirname, 'project-read-workbench.js'), 'utf8');
  for (const match of fs.readFileSync(path.join(ROOT, 'ui/index.html'), 'utf8').matchAll(/(?:src|href)="([^":]+\.(?:css|js))"/g)) assert(source.includes("'" + match[1] + "'"), match[1]);
  for (const text of ['startBackend(', "require('./main')", 'readPreferences(', 'desktopCapturer', 'globalShortcut', 'openExternal(']) assert.equal(source.includes(text), false, text);
});
test('R2 close evidence never equates pending/failed audit or an open window with completion', () => {
  const { classifyWorkbenchClose } = require('./project-read-workbench-verdict');
  const good = { entry: { busy: false, evidenceComplete: true, outcome: 'body_captured' }, disposed: true, windows: 0, handlers: 0, networkAllowed: 0 };
  assert.equal(classifyWorkbenchClose(good).exitCode, 0); assert.equal(classifyWorkbenchClose(good).goalVerified, false);
  for (const bad of [{ ...good, entry: { busy: true } }, { ...good, entry: { busy: false, evidenceComplete: false } },
    { ...good, disposed: false }, { ...good, windows: 1 }, { ...good, handlers: 1 }, { ...good, networkAllowed: 1 }, null]) assert.equal(classifyWorkbenchClose(bad).exitCode, 3);
});
