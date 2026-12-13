'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const { classifyComputerTarget } = require('./computer-assist-policy');

const TOKEN = /^[a-f0-9]{48}$/;
const REVISION = /^[a-f0-9]{64}$/;
const MAX_TEXT_BYTES = 1024 * 1024;
const LIFETIME_MS = 60000;
const MAX_RESOURCES = 8;
const RESERVED = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;

// Foundation only: no IPC, ShellExecute, process launch, browser navigation or network.
// Only a future trusted native picker may call prepareFile. Model tools must use refs.
function normalizeTextPath(raw) {
  if (typeof raw !== 'string' || raw.length > 2048 || !/^[a-z]:\\/i.test(raw)
      || /[\u0000-\u001f\u007f"<>|?*/]/.test(raw) || raw.slice(2).includes(':')) return null;
  const parts = raw.slice(3).split('\\');
  if (!parts.length || parts.some(part => !part || part === '.' || part === '..'
      || /[. ]$/.test(part) || RESERVED.test(part)) || !/\.txt$/i.test(parts.at(-1))) return null;
  return path.win32.normalize(raw) === raw ? raw : null;
}

function normalizeWebResource(raw) {
  // Exact HTTPS URL only. No wildcard domain grant, search/query, credential or fragment.
  if (typeof raw !== 'string' || raw.length > 2048 || !/^https:\/\//.test(raw)
      || /[^\x21-\x7e]|\\/.test(raw) || /%(?![a-f0-9]{2})/i.test(raw)) return null;
  try {
    const url = new URL(raw);
    const host = url.hostname;
    const decodedPath = decodeURIComponent(url.pathname);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash
        || net.isIP(host) || host.includes(':') || host.endsWith('.') || !host.includes('.')
        || host.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)
          || label.startsWith('xn--'))
        || /(?:^|\.)(?:localhost|local|internal|lan|home|test|invalid|example)$/.test(host)
        || !/^[a-z]{2,63}$/.test(host.split('.').at(-1))
        || /%[0-1][a-f0-9]|%7f|%5c|%25/i.test(url.pathname)
        || /(?:^|[\/_-])(?:login|logout|signin|signout|oauth|auth|delete|remove|submit|send|publish|checkout)(?:[\/_-]|$)/i.test(decodedPath)
        || decodedPath.split('/').some(part => classifyComputerTarget({ label: part }) !== 'allow')) return null;
    // WHATWG parsing must not silently change dot segments, ports, escaping or host spelling.
    return url.href === raw || (url.pathname === '/' && url.href === `${raw}/`) ? url.href : null;
  } catch { return null; }
}

function statKey(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.birthtimeNs].map(String).join(':');
}
async function inspectLocalTextResource(raw, { io = fs, signal } = {}) {
  const filePath = normalizeTextPath(raw);
  let handle;
  const alive = () => !signal?.aborted;
  try {
    if (!filePath || !alive()) return null;
    async function inspectChain() {
      let current = path.win32.parse(filePath).root;
      const parts = filePath.slice(current.length).split('\\');
      const keys = [];
      const root = await io.lstat(current, { bigint: true });
      if (!root.isDirectory() || root.isSymbolicLink()) return null;
      keys.push(`${root.dev}:${root.ino}`);
      for (const [index, part] of parts.entries()) {
        current = path.win32.join(current, part);
        const stat = await io.lstat(current, { bigint: true });
        if (!alive() || stat.isSymbolicLink() || (index < parts.length - 1 ? !stat.isDirectory() : !stat.isFile())) return null;
        // Parent mtime changes are not a resource change; replacement of its identity is.
        keys.push(index === parts.length - 1 ? statKey(stat) : `${stat.dev}:${stat.ino}`);
      }
      if ((await io.realpath(filePath)).toLowerCase() !== filePath.toLowerCase()) return null;
      return keys.join('|');
    }
    const chain = await inspectChain();
    if (!chain || !alive()) return null;
    handle = await io.open(filePath, 'r');
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size > BigInt(MAX_TEXT_BYTES) || before.size < 0n || !alive()) return null;
    // Bounded read even if the file grows after stat. Never readFile an unbounded resource.
    const bytes = Buffer.alloc(Number(before.size) + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!alive()) return null;
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== Number(before.size)) return null;
    const content = bytes.subarray(0, offset);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(content);
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return null;
    const after = await handle.stat({ bigint: true });
    if (statKey(before) !== statKey(after) || !alive() || chain !== await inspectChain()
        || !chain.endsWith(statKey(after)) || !alive()) return null;
    return Object.freeze({ kind: 'file', path: filePath, bytes: offset,
      sha256: crypto.createHash('sha256').update(content).digest('hex'), identity: chain });
  } catch { return null; }
  finally { if (handle) { try { await handle.close(); } catch { /* read-only, fail closed above */ } } }
}

function createComputerResourceAuthorizer({ appRefs, expiresAtMs, policyRevision, recipientRevision,
  getContext, confirm, now = Date.now, signal, inspectFile = inspectLocalTextResource } = {}) {
  if (!Array.isArray(appRefs) || appRefs.length < 1 || appRefs.length > 2
      || appRefs.some(ref => typeof ref !== 'string' || !TOKEN.test(ref)) || new Set(appRefs).size !== appRefs.length
      || typeof policyRevision !== 'string' || typeof recipientRevision !== 'string'
      || !TOKEN.test(policyRevision) || !REVISION.test(recipientRevision)
      || !Number.isFinite(expiresAtMs) || expiresAtMs <= now() || expiresAtMs > now() + 600000 || signal?.aborted
      || typeof getContext !== 'function' || typeof confirm !== 'function') return null;
  const allowed = new Set(appRefs), candidates = new Map();
  let closed = false, busy = false, pending = null;
  function revoke() {
    closed = true; candidates.clear(); pending = null;
    signal?.removeEventListener('abort', revoke);
  }
  signal?.addEventListener('abort', revoke, { once: true });
  const live = () => !closed && !signal?.aborted && now() < expiresAtMs;
  function context() {
    try {
      const state = getContext();
      return live() && state?.active === true && allowed.has(state.appRef)
        && Number.isSafeInteger(state.generation) && state.generation >= 0
        && typeof state.snapshotToken === 'string' && TOKEN.test(state.snapshotToken)
        && state.policyRevision === policyRevision && state.recipientRevision === recipientRevision
        ? Object.freeze({ appRef: state.appRef, generation: state.generation, snapshotToken: state.snapshotToken }) : null;
    } catch { return null; }
  }
  function matches(fields) {
    const state = context();
    return Boolean(state && fields && !Array.isArray(fields)
      && Object.keys(fields).length === 5
      && Object.keys(fields).every(key => ['resourceRef', 'requestId', 'appRef', 'generation', 'snapshotToken'].includes(key))
      && typeof fields.resourceRef === 'string' && typeof fields.requestId === 'string'
      && TOKEN.test(fields.resourceRef) && TOKEN.test(fields.requestId)
      && fields.appRef === state.appRef && fields.generation === state.generation && fields.snapshotToken === state.snapshotToken);
  }
  function prune() {
    for (const [ref, row] of candidates) if (!live() || now() >= row.expiresAtMs) candidates.delete(ref);
  }
  function candidate(fields) {
    prune(); return matches(fields) ? candidates.get(fields.resourceRef) : null;
  }
  const digest = fields => crypto.createHash('sha256').update(JSON.stringify([
    fields.resourceRef, fields.requestId, fields.appRef, fields.generation, fields.snapshotToken,
    policyRevision, recipientRevision])).digest('hex');
  async function currentResource(row) {
    if (!row || !live() || now() >= row.expiresAtMs) return null;
    if (row.resource.kind === 'url') return row.resource;
    const latest = await inspectFile(row.resource.path, { signal });
    return latest && latest.kind === 'file' && latest.path === row.resource.path
      && latest.identity === row.resource.identity && latest.sha256 === row.resource.sha256
      && latest.bytes === row.resource.bytes ? latest : null;
  }
  async function prepare(kind, raw) {
    prune();
    if (busy || pending || !context() || candidates.size >= MAX_RESOURCES) return null;
    busy = true;
    try {
      const start = context();
      const resource = kind === 'file' ? await inspectFile(raw, { signal })
        : (() => { const url = normalizeWebResource(raw); return url ? Object.freeze({ kind: 'url', url }) : null; })();
      const end = context();
      if (!resource || !start || !end || start.appRef !== end.appRef || start.generation !== end.generation
          || start.snapshotToken !== end.snapshotToken) return null;
      const ref = crypto.randomBytes(24).toString('hex');
      candidates.set(ref, Object.freeze({ resource, expiresAtMs: Math.min(now() + LIFETIME_MS, expiresAtMs) }));
      // No path/URL/content is returned as a model tool argument. Native confirmation sees exact resource later.
      return Object.freeze({ resourceRef: ref, kind });
    } catch { return null; }
    finally { busy = false; }
  }
  async function authorize(raw) {
    if (busy || pending) return null;
    const row = candidate(raw);
    if (!row) return null;
    const fields = Object.freeze({ ...raw });
    busy = true;
    try {
      const resource = await currentResource(row);
      if (!resource || candidate(fields) !== row) return null;
      // Trusted main-process native dialog callback; renderer/model approved:true is never accepted.
      const accepted = await confirm(Object.freeze({ resource, appRef: fields.appRef,
        requestId: fields.requestId, generation: fields.generation, snapshotToken: fields.snapshotToken,
        expiresAtMs: row.expiresAtMs }));
      if (accepted !== true || candidate(fields) !== row || !await currentResource(row)
          || candidate(fields) !== row) return null;
      pending = Object.freeze({ digest: digest(fields), row });
      return pending;
    } catch { return null; }
    finally {
      if (!pending) candidates.delete(fields.resourceRef);
      busy = false;
    }
  }
  async function take(grant, raw) {
    if (busy) return null;
    const owned = pending && pending === grant;
    pending = null; // Consume before any await; concurrent calls and failures cannot replay approval.
    if (!owned || !matches(raw) || grant.digest !== digest(raw)) return null;
    const fields = Object.freeze({ ...raw });
    const row = candidate(fields);
    candidates.delete(fields.resourceRef);
    if (row !== grant.row) return null;
    busy = true;
    try {
      const resource = await currentResource(row);
      return resource && matches(fields) && now() < row.expiresAtMs ? resource : null;
    } catch { return null; }
    finally { busy = false; }
  }
  return Object.freeze({ prepareFile: raw => prepare('file', raw), prepareUrl: raw => prepare('url', raw),
    authorize, take, revoke });
}

module.exports = { normalizeTextPath, normalizeWebResource, inspectLocalTextResource,
  createComputerResourceAuthorizer, MAX_TEXT_BYTES, LIFETIME_MS, MAX_RESOURCES };
