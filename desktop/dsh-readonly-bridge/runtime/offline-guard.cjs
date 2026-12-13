'use strict';
// This worker has no network, credentials, child processes, shell or desktop.
const deny = () => { throw Object.assign(Error('readonly_worker_external_denied'), { code: 'READONLY_EXTERNAL_DENIED' }); };
// DSH's Windows JSONL durability needs Koffi for kernel32 namespace/lock
// primitives. Permit only this already-installed, hash-pinned native module;
// no user plugin or model-selected addon can be loaded.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { fileURLToPath } = require('node:url');
const installed = path.resolve(process.argv[2]), home = path.resolve(process.argv[3]);
const runtime = __dirname;
const rawRealpath = fs.realpathSync.native;
const inside = (file, root) => file === root || file.startsWith(root + path.sep);
const normalize = value => {
  if (value instanceof URL) value = fileURLToPath(value);
  if (Buffer.isBuffer(value)) value = value.toString();
  if (typeof value !== 'string') deny();
  return path.resolve(value.replace(/^\\\\\?\\/, '')).toLowerCase();
};
const roots = [installed, home, runtime, ...(process.argv[4] ? [path.resolve(process.argv[4])] : [])].map(value => value.toLowerCase());
const metadataOnly = new Set();
for (const start of roots) for (let dir = start; ; dir = path.dirname(dir)) {
  metadataOnly.add(dir); if (path.dirname(dir) === dir) break;
}
function permit(value, write = false, metadata = false) {
  if (typeof value === 'number') return; // fd was admitted by open; no code tool is exposed.
  const file = normalize(value);
  if (metadata && metadataOnly.has(file)) return;
  if (!(write ? inside(file, roots[1]) : roots.some(root => inside(file, root)))) deny();
  try {
    const physical = normalize(rawRealpath(file));
    if (!(write ? inside(physical, roots[1]) : roots.some(root => inside(physical, root)))) deny();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    // New files must not traverse an existing symlink out of the owned home.
    let ancestor = path.dirname(file);
    for (;;) {
      try {
        const physical = normalize(rawRealpath(ancestor));
        if (!(write ? inside(physical, roots[1]) : roots.some(root => inside(physical, root)))) deny();
        break;
      } catch (problem) {
        if (problem.code !== 'ENOENT' || path.dirname(ancestor) === ancestor) throw problem;
        ancestor = path.dirname(ancestor);
      }
    }
  }
}
fs.realpathSync.native = function (file, ...args) { permit(file, false, true); return rawRealpath(file, ...args); };
for (const [names, write, metadata] of [
  [['readFile', 'readdir', 'opendir', 'readlink'], false, false],
  [['stat', 'lstat', 'realpath', 'access'], false, true],
  [['writeFile', 'appendFile', 'mkdir', 'mkdtemp', 'rm', 'rmdir', 'unlink', 'truncate', 'chmod', 'utimes'], true, false],
]) for (const name of names) {
  for (const object of [fs, fs.promises]) if (typeof object[name] === 'function') {
    const original = object[name]; object[name] = function (file, ...args) { permit(file, write, metadata); return original.call(this, file, ...args); };
  }
  if (typeof fs[name + 'Sync'] === 'function') {
    const original = fs[name + 'Sync']; fs[name + 'Sync'] = function (file, ...args) { permit(file, write, metadata); return original.call(this, file, ...args); };
  }
}
for (const object of [fs, fs.promises]) {
  const original = object.open;
  object.open = function (file, flags, ...args) {
    const writing = typeof flags === 'string' ? /[wa+]/.test(flags) : Boolean(flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT));
    permit(file, writing); return original.call(this, file, flags, ...args);
  };
  for (const name of ['rename', 'copyFile', 'link']) {
    const move = object[name];
    object[name] = function (from, to, ...args) { permit(from, name === 'rename'); permit(to, true); return move.call(this, from, to, ...args); };
  }
  object.symlink = deny;
}
const openSync = fs.openSync;
fs.openSync = function (file, flags, ...args) { permit(file, typeof flags === 'string' ? /[wa+]/.test(flags) : Boolean(flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT))); return openSync.call(this, file, flags, ...args); };
for (const name of ['renameSync', 'copyFileSync', 'linkSync']) {
  const original = fs[name]; fs[name] = function (from, to, ...args) { permit(from, name === 'renameSync'); permit(to, true); return original.call(this, from, to, ...args); };
}
fs.symlinkSync = deny;
for (const [name, writing] of [['createReadStream', false], ['createWriteStream', true]]) {
  const original = fs[name]; fs[name] = function (file, ...args) { permit(file, writing); return original.call(this, file, ...args); };
}
const addon = path.join(process.argv[2], 'node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node');
const dlopen = process.dlopen;
process.dlopen = function (module, filename, ...rest) {
  const canonical = path.resolve(filename).replace(/^\\\\\?\\/, '').toLowerCase();
  if (canonical !== addon.toLowerCase()
      || crypto.createHash('sha256').update(fs.readFileSync(filename)).digest('hex')
        !== 'eb0587c804bb76262968bf83028528da4dc2d4322f558845cce205c709e2ba20') {
    process.stderr.write(JSON.stringify({ kind: 'addon_boundary_denied', name: path.basename(filename), expectedSuffix: addon.slice(-85), observedSuffix: canonical.slice(-85) }) + '\n');
    deny();
  }
  return dlopen.call(this, module, filename, ...rest);
};
const net = require('node:net'), tls = require('node:tls'), dns = require('node:dns');
net.Socket.prototype.connect = deny; net.connect = net.createConnection = deny; tls.connect = deny;
for (const name of ['lookup', 'resolve', 'resolve4', 'resolve6', 'reverse']) {
  dns[name] = deny; if (dns.promises[name]) dns.promises[name] = deny;
}
globalThis.fetch = deny; globalThis.WebSocket = class { constructor() { deny(); } };
const child = require('node:child_process');
for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) child[name] = deny;
require('node:module').syncBuiltinESMExports();
