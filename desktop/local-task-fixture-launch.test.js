'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createFixtureLaunchForTest, prepareFixtureLaunch, verifyFixtureLaunch } = require('../scripts/lib/local-task-fixture-launch.contract');
const FLAG = '--local-task-fixture-diagnostics';
const args = value => ({ args: value || [FLAG], legacyIsolation: false });
function fixture(t, overrides = {}) {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'owned-c2-admission-')));
  const directories = [], applied = [], paths = new Map();
  let ready = false, locked = false, portsCalls = 0;
  const app = { isPackaged: false, isReady: () => ready, hasSingleInstanceLock: () => locked,
    setPath(key, file) { applied.push(key); paths.set(key, file); }, setAppLogsPath(file) { applied.push('logs'); paths.set('logs', file); },
    getPath: key => paths.get(key) };
  const io = { ...fs, mkdtempSync(prefix) { const dir = fs.mkdtempSync(prefix); directories.push(dir); return dir; } };
  const gate = createFixtureLaunchForTest(() => { portsCalls++; return { path, temporaryParent: () => parent, io: { ...io, ...overrides } }; });
  t.after(() => {
    for (const directory of directories) {
      if (path.dirname(directory) !== parent || fs.lstatSync(directory).isSymbolicLink() || fs.realpathSync(directory) !== directory) throw new Error('unknown cleanup');
      fs.rmSync(directory, { recursive: true });
    }
    fs.rmdirSync(parent);
  });
  return { parent, directories, gate, app, paths, applied, setReady: value => { ready = value; }, setLocked: value => { locked = value; }, calls: () => portsCalls };
}
test('C2-3A default-off never reads app identity or allocates profile ports', () => {
  let loaded = 0;
  const gate = createFixtureLaunchForTest(() => { loaded++; throw new Error(); });
  const app = new Proxy({}, { get() { throw new Error('must not touch ordinary app'); } });
  for (const value of [[], ['--dev'], ['--personal-web-runtime'], ['--other-flag']]) {
    const result = gate.prepare(args(value), app); assert.equal(result.mode, 'ordinary'); assert.equal(result.diagnostic, false);
  }
  assert.equal(loaded, 0);
});
test('C2-3A exact flag only: duplicates, attached values, paths and mixed modes refuse without I/O', () => {
  for (const value of [[FLAG, FLAG], [FLAG + '=true'], [FLAG, '--dev'], [FLAG, '--profile', 'PRIVATE'], [FLAG, '--url', 'PRIVATE']]) {
    const gate = createFixtureLaunchForTest(() => { throw new Error('must not load'); });
    assert.equal(gate.prepare(args(value), null).reason, 'arguments_invalid');
  }
});

test('C2-3A argument arrays must be dense data-only arrays, without invoking index getters', () => {
  let invoked = 0;
  const getter = [FLAG]; Object.defineProperty(getter, '0', { enumerable: true, get() { invoked++; return FLAG; } });
  const sparse = new Array(1), extra = [FLAG]; extra.extra = 'PRIVATE';
  const inherited = [FLAG]; Object.setPrototypeOf(inherited, { some: Array.prototype.some });
  for (const value of [getter, sparse, extra, inherited]) {
    const gate = createFixtureLaunchForTest(() => { throw new Error('no ports'); });
    assert.equal(gate.prepare(args(value), null).reason, 'arguments_invalid');
  }
  assert.equal(invoked, 0);
});
test('C2-3A plain exact options reject getters, malformed values and renderer enable fields', () => {
  let getters = 0;
  for (const value of [null, [], {}, { ...args(), enabled: true }, { args: [FLAG], legacyIsolation: 'false' },
    { get args() { getters++; return [FLAG]; }, legacyIsolation: false }, args([null])]) {
    const gate = createFixtureLaunchForTest(() => { throw new Error('no I/O'); });
    assert.equal(gate.prepare(value, null).mode, 'blocked');
  }
  assert.equal(getters, 0); assert.equal(prepareFixtureLaunch(args(), null, {}).reason, 'arguments_invalid');
});
test('C2-3A packaged, existing isolation, ready, held lock and missing identity fail closed before ports', t => {
  for (const kind of ['packaged', 'unknown-package', 'isolation', 'ready', 'locked', 'identity-error']) {
    const h = fixture(t);
    if (kind === 'packaged') h.app.isPackaged = true;
    if (kind === 'unknown-package') delete h.app.isPackaged;
    if (kind === 'ready') h.setReady(true);
    if (kind === 'locked') h.setLocked(true);
    if (kind === 'identity-error') h.app.isReady = () => { throw new Error('PRIVATE'); };
    const result = h.gate.prepare({ ...args(), legacyIsolation: kind === 'isolation' }, h.app);
    assert.equal(result.mode, 'blocked'); assert.equal(h.calls(), 0); assert.equal(h.applied.length, 0);
    assert(!JSON.stringify(result).includes('PRIVATE'));
  }
});
test('C2-3A real owned profile precedes lock/ready, uses isolated paths and nontransferable receipt', t => {
  const h = fixture(t), receipt = h.gate.prepare(args(), h.app);
  assert.equal(receipt.mode, 'diagnostic'); assert(Object.isFrozen(receipt)); assert(h.gate.verify(receipt, h.app));
  assert.deepEqual(h.applied, ['userData', 'sessionData', 'crashDumps', 'logs']);
  assert.equal(new Set(h.paths.values()).size, 4); assert.equal(h.directories.length, 1);
  for (const file of h.paths.values()) assert.equal(path.dirname(file), h.directories[0]);
  assert.equal(h.gate.verify({ ...receipt }, h.app), false); assert.equal(h.gate.verify(receipt, { ...h.app }), false);
  h.setReady(true); h.setLocked(true); assert(h.gate.verify(receipt, h.app)); // Legitimate later startup; paths remain bound.
  assert.equal(h.gate.prepare(args(), h.app).reason, 'already_attempted'); assert.equal(h.directories.length, 1);
  assert(!JSON.stringify(receipt).includes(h.parent));
});
test('C2-3A path drift permanently revokes the receipt even if original paths are restored', t => {
  const h = fixture(t), receipt = h.gate.prepare(args(), h.app), original = h.paths.get('userData');
  h.paths.set('userData', h.parent); assert.equal(h.gate.verify(receipt, h.app), false);
  h.paths.set('userData', original); assert.equal(h.gate.verify(receipt, h.app), false);
  assert.equal(h.gate.prepare(args(), h.app).reason, 'already_attempted');
});
test('C2-3A changing packaged identity or explicit revocation cannot restore admission', t => {
  const h = fixture(t), receipt = h.gate.prepare(args(), h.app);
  h.app.isPackaged = true; assert.equal(h.gate.verify(receipt, h.app), false);
  h.app.isPackaged = false; assert.equal(h.gate.verify(receipt, h.app), false);
  const other = fixture(t), live = other.gate.prepare(args(), other.app);
  assert(other.gate.revoke(live)); assert.equal(other.gate.verify(live, other.app), false);
  assert.equal(other.gate.revoke({ ...live }), false);
});
test('C2-3A mkdir/mkdtemp/path-apply failure never falls back or silently retries', t => {
  for (const kind of ['mkdtemp', 'mkdir', 'setPath', 'setLogs', 'getPath']) {
    const h = fixture(t, kind === 'mkdtemp' ? { mkdtempSync() { throw new Error('PRIVATE'); } }
      : kind === 'mkdir' ? { mkdirSync() { throw new Error('PRIVATE'); } } : {});
    if (kind === 'setPath') h.app.setPath = () => { throw new Error('PRIVATE'); };
    if (kind === 'setLogs') h.app.setAppLogsPath = () => { throw new Error('PRIVATE'); };
    if (kind === 'getPath') h.app.getPath = () => 'PRIVATE';
    const result = h.gate.prepare(args(), h.app); assert.equal(result.reason, 'profile_unavailable');
    assert.equal(h.gate.prepare(args(), h.app).reason, 'already_attempted'); assert(h.calls() <= 1);
    assert(!JSON.stringify(result).includes('PRIVATE')); assert(!h.gate.verify(result, h.app));
  }
});
test('C2-3A ready/lock changing during path application refuses the partial profile', t => {
  for (const kind of ['ready', 'locked']) {
    const h = fixture(t), set = h.app.setPath;
    h.app.setPath = (key, file) => { set(key, file); if (kind === 'ready') h.setReady(true); else h.setLocked(true); };
    assert.equal(h.gate.prepare(args(), h.app).reason, 'profile_unavailable'); assert.equal(h.applied.length, 1);
    assert.equal(h.gate.prepare(args(), h.app).reason, 'already_attempted');
  }
});
test('C2-3A reparse or canonical path mismatch refuses before touching app paths', t => {
  for (const kind of ['symlink', 'realpath']) {
    let root = '';
    const h = fixture(t, {
      mkdtempSync(prefix) { root = fs.mkdtempSync(prefix); return root; },
      lstatSync(file, options) { const stat = fs.lstatSync(file, options); return file === root && kind === 'symlink'
        ? { ...stat, isDirectory: () => true, isSymbolicLink: () => true } : stat; },
      realpathSync(file) { return file === root && kind === 'realpath' ? root + '-other' : fs.realpathSync(file); },
    });
    const result = h.gate.prepare(args(), h.app); assert.equal(result.reason, 'profile_unavailable'); assert.equal(h.applied.length, 0);
    // The injected allocator was recorded here; no real symlink was made.
    h.directories.push(root);
  }
});
test('C2-3A receipt validation detects directory identity change without reading files', t => {
  let altered = false;
  const h = fixture(t, { lstatSync(file, options) {
    const stat = fs.lstatSync(file, options);
    return altered && file.endsWith('user-data') ? { dev: stat.dev, ino: stat.ino + 1n, isDirectory: () => true, isSymbolicLink: () => false } : stat;
  } });
  const receipt = h.gate.prepare(args(), h.app); assert(h.gate.verify(receipt, h.app)); altered = true;
  assert.equal(h.gate.verify(receipt, h.app), false); altered = false; assert.equal(h.gate.verify(receipt, h.app), false);
});
test('C2-3A public default-off child performs no fs/profile work or C1/controller loading', () => {
  const entry = path.resolve(__dirname, '../scripts/lib/local-task-fixture-launch.contract.js');
  const code = `const fs=require('node:fs'); const gate=require(${JSON.stringify(entry)}); let calls=0;
    for(const name of ['mkdtempSync','mkdirSync','realpathSync','lstatSync','openSync','readFileSync','writeFileSync']) fs[name]=()=>{calls++;throw Error('no I/O');};
    const result=gate.prepareFixtureLaunch({args:[],legacyIsolation:false},null);
    process.stdout.write(JSON.stringify({result,calls,loaded:Object.keys(require.cache).filter(p=>/fixture-(caller|ui-host)|local-task-scope|audit-journal/.test(p))}));`;
  const run = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 5000 });
  assert.equal(run.status, 0, run.stderr); const row = JSON.parse(run.stdout);
  assert.equal(row.result.mode, 'ordinary'); assert.equal(row.calls, 0); assert.deepEqual(row.loaded, []);
  assert.equal(verifyFixtureLaunch({ mode: 'diagnostic', diagnostic: true, reason: 'none' }, {}), false);
});
