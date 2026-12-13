'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { exact } = require('./policy.contract');
// Public, repository-owned assets only. No caller-supplied file or user-directory fallback.
const ASSETS = Object.freeze([
  Object.freeze({ kind: 'fixture', relative: 'scripts/fixtures/local-task-capability.fixture.json',
    digest: 'eda1e05e5aa0d4d65680aaad11dd89722ad73a1da6a1ab070900e1de43f44254', limit: 8192 }),
  Object.freeze({ kind: 'contract', relative: 'engine/core/local_task_contract.json',
    digest: 'c5475bd845b245adccedb1476c70c4e2c7eb9b5108779f43296a6d071427f468', limit: 65536 })
]);
const SOURCE_ROOT = path.resolve(__dirname, '../..');
function createResourceResolver(getDeployment) {
  if (typeof getDeployment !== 'function') throw new TypeError('deployment_port_invalid');
  const proofs = new WeakMap();
  let openFiles = 0;
  function deployment() {
    const raw = getDeployment();
    if (!exact(raw, ['packaged', 'appPath', 'resourcesPath']) || typeof raw.packaged !== 'boolean'
      || ![raw.appPath, raw.resourcesPath].every(p => typeof p === 'string' && path.isAbsolute(p))) throw new Error('deployment_invalid');
    const d = { packaged: raw.packaged, appPath: path.resolve(raw.appPath), resourcesPath: path.resolve(raw.resourcesPath) };
    if (/\.asar(?:[\\/]|$)/i.test(d.appPath + '/' + d.resourcesPath)) throw new Error('asar_unverified');
    if (!d.packaged && d.appPath !== SOURCE_ROOT) throw new Error('source_root_invalid');
    return d;
  }
  function noRedirect(root, absolute) {
    // Check every ancestor, including the trusted root's ancestors, for reparse redirects.
    const parsed = path.parse(absolute);
    let target = parsed.root;
    for (const part of absolute.slice(parsed.root.length).split(path.sep)) {
      target = path.join(target, part);
      if (fs.lstatSync(target).isSymbolicLink()) throw new Error('resource_redirected');
    }
    if (path.relative(root, absolute).startsWith('..') || fs.realpathSync(root) !== path.resolve(root)) throw new Error('resource_redirected');
  }
  function read(root, relative, asset) {
    const absolute = path.resolve(root, ...relative.split('/'));
    noRedirect(root, absolute);
    const before = fs.lstatSync(absolute);
    if (!before.isFile() || before.size > asset.limit) throw new Error('resource_invalid');
    const fd = fs.openSync(absolute, 'r'); openFiles++;
    try {
      const stat = fs.fstatSync(fd);
      if (stat.dev !== before.dev || stat.ino !== before.ino || stat.size !== before.size || stat.mtimeMs !== before.mtimeMs) throw new Error('resource_changed');
      const data = Buffer.alloc(asset.limit + 1);
      let size = 0, count;
      while ((count = fs.readSync(fd, data, size, data.length - size, null)) > 0) { size += count; if (size > asset.limit) throw new Error('resource_invalid'); }
      if (size !== stat.size || crypto.createHash('sha256').update(data.subarray(0, size)).digest('hex') !== asset.digest) throw new Error('resource_digest_mismatch');
      if (asset.kind === 'contract' && JSON.parse(data.subarray(0, size).toString('utf8')).contractVersion !== 'local-task-v0') throw new Error('contract_invalid');
      const after = fs.lstatSync(absolute), final = fs.fstatSync(fd);
      const identity = s => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs];
      if (after.isSymbolicLink() || JSON.stringify(identity(after)) !== JSON.stringify(identity(final))) throw new Error('resource_changed');
      noRedirect(root, absolute);
      return identity(final);
    } finally { fs.closeSync(fd); openFiles--; }
  }
  function inspect() {
    const d = deployment();
    const files = d.packaged ? [
      read(d.resourcesPath, 'local-agent/fixtures/local-task-capability.fixture.json', ASSETS[0]),
      read(d.resourcesPath, ASSETS[1].relative, ASSETS[1]),
      read(d.appPath, ASSETS[1].relative, ASSETS[1])
    ] : ASSETS.map(asset => read(SOURCE_ROOT, asset.relative, asset));
    return JSON.stringify({ d, files });
  }
  function resolve() {
    const pin = inspect(), proof = Object.freeze(Object.create(null)); proofs.set(proof, pin); return proof;
  }
  function check(proof) {
    if (!proof || !proofs.has(proof)) throw new Error('resource_proof_invalid');
    if (inspect() !== proofs.get(proof)) throw new Error('resource_changed');
    return true;
  }
  function metadata(proof) {
    check(proof);
    return Object.freeze({ status: 'read_verified', byteCount: JSON.parse(proofs.get(proof)).files[0][2], truncated: false });
  }
  return Object.freeze({ resolve, check, metadata, status: () => Object.freeze({ openFiles }) });
}
module.exports = { createResourceResolver, ASSETS };
