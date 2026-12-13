'use strict';
// Owned resource-layout rehearsal only. No arbitrary root/path or app resources.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const source = path.resolve(__dirname, 'local-task-capability.fixture.json');
function createOwnedLayoutForTest() {
  if (arguments.length) throw Error('owned_layout_only');
  const parent = fs.realpathSync(os.tmpdir()), root = fs.mkdtempSync(path.join(parent, 'whale-local-layout-'));
  const file = path.join(root, 'resources/local-agent/fixtures/fixed.json');
  const contract = path.join(root, 'resources/local-agent/contract.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const bytes = fs.readFileSync(source), digest = crypto.createHash('sha256').update(bytes).digest('hex');
  fs.writeFileSync(file, bytes, { flag: 'wx' }); fs.writeFileSync(contract, '{"version":"local-task-v0"}', { flag: 'wx' });
  let closed = false, asar = false;
  function resolve() {
    if (arguments.length || closed || asar) return { available: false, reason: 'layout_denied' };
    let fd;
    try {
      for (const candidate of [root, path.join(root, 'resources'), path.join(root, 'resources/local-agent'), path.dirname(file)]) {
        const stat = fs.lstatSync(candidate);
        if (stat.isSymbolicLink() || !stat.isDirectory() || fs.realpathSync(candidate) !== candidate) throw Error();
      }
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || fs.realpathSync(file) !== file || stat.size > 8192) throw Error();
      const cstat = fs.lstatSync(contract);
      if (!cstat.isFile() || cstat.isSymbolicLink() || fs.realpathSync(contract) !== contract || cstat.size > 128
          || fs.readFileSync(contract, 'utf8') !== '{"version":"local-task-v0"}') throw Error();
      fd = fs.openSync(file, 'r'); const opened = fs.fstatSync(fd);
      if (['dev', 'ino', 'size', 'mtimeMs'].some(k => opened[k] !== stat[k])) throw Error();
      const buffer = Buffer.alloc(8193); const count = fs.readSync(fd, buffer, 0, buffer.length, 0);
      if (count !== opened.size || crypto.createHash('sha256').update(buffer.subarray(0, count)).digest('hex') !== digest) throw Error();
      if (!Buffer.from(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, count)), 'utf8').equals(buffer.subarray(0, count))) throw Error();
      return { available: true, reason: 'owned_fixed_layout', byteCount: count };
    } catch { return { available: false, reason: 'resource_denied' }; }
    finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  return { resolve,
    alterForTest(kind) {
      if (closed) throw Error('closed');
      if (kind === 'missing') fs.unlinkSync(file);
      else if (kind === 'oversize') fs.writeFileSync(file, Buffer.alloc(8193));
      else if (kind === 'changed') fs.writeFileSync(file, 'changed');
      else if (kind === 'contract') fs.writeFileSync(contract, '{"version":"wrong"}');
      else if (kind === 'symlink') { const target = path.join(root, 'owned-link-target'); fs.renameSync(path.dirname(file), target); fs.symlinkSync(target, path.dirname(file), 'junction'); }
      else if (kind === 'asar') asar = true;
      else throw Error('unknown_owned_fault');
    },
    close() {
      if (closed) return;
      if (path.dirname(root) !== parent || !path.basename(root).startsWith('whale-local-layout-')
          || fs.lstatSync(root).isSymbolicLink() || fs.realpathSync(root) !== root) throw Error('not_owned');
      closed = true; fs.rmSync(root, { recursive: true });
    } };
}
module.exports = { createOwnedLayoutForTest };
