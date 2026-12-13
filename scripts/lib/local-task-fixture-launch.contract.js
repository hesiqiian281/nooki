'use strict';

// C2-3A admission contract only. Production startup does not import this module.
// Receipts are main-private objects; no flag or renderer object is a receipt.
const FLAG = '--local-task-fixture-diagnostics';
const publicResult = (mode, reason) => Object.freeze({ mode, reason, diagnostic: mode === 'diagnostic' });
const exact = (value, keys) => {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const ds = Object.getOwnPropertyDescriptors(value);
  return Reflect.ownKeys(ds).length === keys.length && keys.every(key => ds[key]?.enumerable && Object.hasOwn(ds[key], 'value'));
};

function createAdmission(ports) {
  let attempted = false;
  const receipts = new WeakMap();
  function inspectOptions(options) {
    if (!exact(options, ['args', 'legacyIsolation']) || !Array.isArray(options.args)
        || Object.getPrototypeOf(options.args) !== Array.prototype || typeof options.legacyIsolation !== 'boolean') return 'arguments_invalid';
    const ds = Object.getOwnPropertyDescriptors(options.args), length = ds.length?.value;
    if (!Number.isSafeInteger(length) || length < 0 || length > 32 || Reflect.ownKeys(ds).length !== length + 1) return 'arguments_invalid';
    const values = [];
    for (let index = 0; index < length; index++) {
      const d = ds[index];
      if (!d?.enumerable || !Object.hasOwn(d, 'value') || typeof d.value !== 'string' || d.value.length > 32768) return 'arguments_invalid';
      values.push(d.value);
    }
    if (!values.some(arg => arg.startsWith(FLAG))) return 'disabled';
    if (values.length !== 1 || values[0] !== FLAG) return 'arguments_invalid';
    return options.legacyIsolation ? 'mode_conflict' : 'none';
  }
  function early(app) {
    try {
      if (app?.isPackaged !== false) return 'packaged_denied';
      if (app.isReady() !== false || app.hasSingleInstanceLock() !== false) return 'startup_too_late';
      return 'none';
    } catch { return 'startup_invalid'; }
  }
  function identity(io, file) {
    const stat = io.lstatSync(file, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || typeof stat.dev !== 'bigint' || typeof stat.ino !== 'bigint'
        || stat.dev < 0n || stat.ino < 0n || io.realpathSync(file) !== file) throw new Error('profile_invalid');
    return { dev: stat.dev, ino: stat.ino };
  }
  function current(record) {
    if (!record || record.revoked) return false;
    try {
      const { io } = record;
      if (record.app.isPackaged !== false) throw new Error();
      for (const [file, expected] of record.identities) {
        const actual = identity(io, file);
        if (actual.dev !== expected.dev || actual.ino !== expected.ino) throw new Error();
      }
      for (const [key, file] of Object.entries(record.paths)) if (record.app.getPath(key) !== file) throw new Error();
      return true;
    } catch { record.revoked = true; return false; }
  }
  function prepare(options = { args: [], legacyIsolation: false }, app) {
    let decision;
    try { decision = inspectOptions(options); } catch { decision = 'arguments_invalid'; }
    if (decision === 'disabled') return publicResult('ordinary', 'disabled');
    if (attempted) return publicResult('blocked', 'already_attempted');
    attempted = true; // All attempted diagnostic launches spend their single process opportunity.
    if (decision !== 'none') return publicResult('blocked', decision);
    const reason = early(app);
    if (reason !== 'none') return publicResult('blocked', reason);
    let record;
    try {
      const { io, path, temporaryParent } = ports(); // Nothing below is loaded or touched in default-off mode.
      const parent = io.realpathSync(temporaryParent());
      identity(io, parent);
      const root = io.mkdtempSync(path.join(parent, 'whale-l0-diagnostic-'));
      if (path.dirname(root) !== parent || !/^whale-l0-diagnostic-[A-Za-z0-9]+$/.test(path.basename(root))) throw new Error();
      identity(io, root);
      const paths = { userData: path.join(root, 'user-data'), sessionData: path.join(root, 'session-data'),
        logs: path.join(root, 'logs'), crashDumps: path.join(root, 'crash-dumps') };
      for (const file of Object.values(paths)) { io.mkdirSync(file); identity(io, file); }
      const identities = new Map([root, ...Object.values(paths)].map(file => [file, identity(io, file)]));
      record = { app, io, paths, identities, revoked: false };
      for (const key of ['userData', 'sessionData', 'crashDumps', 'logs']) {
        if (early(app) !== 'none') throw new Error();
        for (const [file, expected] of identities) {
          const actual = identity(io, file);
          if (actual.dev !== expected.dev || actual.ino !== expected.ino) throw new Error();
        }
        if (key === 'logs') app.setAppLogsPath(paths.logs);
        else app.setPath(key, paths[key]);
        if (app.getPath(key) !== paths[key]) throw new Error();
      }
      if (early(app) !== 'none' || !current(record)) throw new Error();
      const receipt = publicResult('diagnostic', 'none'); receipts.set(receipt, record);
      return receipt;
    } catch {
      if (record) record.revoked = true;
      // Do not restore a real profile or remove a partially bound/possibly in-use profile.
      // The future launcher must exit on blocked; retained owned metadata is not successful cleanup.
      return publicResult('blocked', 'profile_unavailable');
    }
  }
  function verify(receipt, app) {
    const record = receipt && typeof receipt === 'object' ? receipts.get(receipt) : null;
    return Boolean(record && record.app === app && current(record));
  }
  function revoke(receipt) {
    const record = receipt && typeof receipt === 'object' ? receipts.get(receipt) : null;
    if (!record) return false;
    record.revoked = true; return true;
  }
  return Object.freeze({ prepare, verify, revoke });
}

const DEFAULT = createAdmission(() => ({ io: require('node:fs'), path: require('node:path'), temporaryParent: () => require('node:os').tmpdir() }));
function prepareFixtureLaunch(options, app) {
  if (arguments.length > 2) return publicResult('blocked', 'arguments_invalid');
  return DEFAULT.prepare(options, app);
}
const verifyFixtureLaunch = (receipt, app) => DEFAULT.verify(receipt, app);
const revokeFixtureLaunch = receipt => DEFAULT.revoke(receipt);
// Offline trusted assembly only. No paths, fs ports or test assembly ever come from renderer IPC.
const createFixtureLaunchForTest = ports => createAdmission(ports);
module.exports = { prepareFixtureLaunch, verifyFixtureLaunch, revokeFixtureLaunch, createFixtureLaunchForTest };
