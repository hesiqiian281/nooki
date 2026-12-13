'use strict';

// Pure immutable preloaded memory only. No filesystem, process or permission issuer.
const crypto = require('node:crypto');
const PROJECTS = new WeakMap();
const ID = /^[a-f0-9]{48}$/;
const TYPES = new Set(['.py', '.js', '.cjs', '.mjs', '.ts', '.tsx', '.json', '.md', '.txt']);
const DENIED = new Set(['node_modules', '__pycache__', 'data', 'logs', 'profile', 'profiles',
  'runtime', 'release', 'dist', 'build', 'vendor', 'cache', 'credentials', 'secrets']);
const MAX_NODES = 2048, MAX_FILE_BYTES = 262144, MAX_SNAPSHOT_BYTES = 2097152;
const CODES = new Set(['path_denied', 'snapshot_invalid', 'ambiguous_name', 'snapshot_limit',
  'link_denied', 'encoding_denied', 'content_withheld', 'ref_invalid', 'arguments_invalid',
  'chunk_boundary', 'enablement_invalid', 'scope_invalid', 'clock_invalid', 'closed', 'cancelled',
  'expired', 'scope_changed', 'limit_exhausted', 'cursor_invalid', 'request_invalid',
  'request_replayed', 'payload_limit', 'source_unavailable']);

class SnapshotError extends Error {
  constructor(code) {
    const safe = typeof code === 'string' && CODES.has(code) ? code : 'source_unavailable';
    super(safe);
    Object.defineProperty(this, 'code', { value: safe, enumerable: true });
  }
}
function failureCode(error) {
  try {
    const item = error instanceof SnapshotError && Object.getOwnPropertyDescriptor(error, 'code');
    return item && Object.hasOwn(item, 'value') && CODES.has(item.value) ? item.value : 'source_unavailable';
  } catch { return 'source_unavailable'; }
}
function fail(code) { throw new SnapshotError(code); }
function dataObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return false;
  return Reflect.ownKeys(value).every(key => typeof key === 'string'
    && Object.getOwnPropertyDescriptor(value, key).enumerable
    && Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value'));
}
function relativeName(value) {
  if (typeof value !== 'string' || !value.isWellFormed() || Buffer.byteLength(value) > 1024
      || /[\\:\x00-\x1f\x7f<>"|?*%]/u.test(value)) fail('path_denied');
  const parts = value.split('/');
  if (!value || parts.length > 12 || parts.some(p => !p || p.startsWith('.') || /[. ]$/u.test(p)
      || Buffer.byteLength(p) > 128 || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(p)
      || DENIED.has(p.toLowerCase()) || /^(?:id_rsa|id_ed25519|private[_-]?key|secrets?)(?:[._-]|$)/iu.test(p))) {
    fail('path_denied');
  }
  return parts;
}
function project(handle) {
  const value = PROJECTS.get(handle);
  if (!value) fail('snapshot_invalid');
  return value;
}
function metadata(node, state) {
  return Object.freeze({ ref: node.ref, relativePath: node.path, name: node.path.split('/').at(-1) || '',
    kind: node.kind, snapshotRef: state.ref, identityRef: node.identity,
    ...(node.kind === 'file' ? { byteCount: node.bytes.length, sha256: node.sha256 } : {}) });
}
function createSyntheticSnapshotForTest({ enabled = false, entries } = {}) {
  if (typeof enabled !== 'boolean') fail('enablement_invalid');
  if (!enabled) return null;
  return buildSnapshot(entries, 'synthetic-memory-only');
}
function buildSnapshot(entries, source) {
  if (!Array.isArray(entries) || entries.length > MAX_NODES || Object.keys(entries).length !== entries.length) fail('snapshot_invalid');
  const state = { ref: crypto.randomBytes(24).toString('hex'), byPath: new Map(), byRef: new Map(), bytes: 0, source };
  const folded = new Map(), declared = new Set();
  const add = (name, kind) => {
    const key = name.normalize('NFC').toLowerCase();
    if (folded.has(key) && folded.get(key) !== name) fail('ambiguous_name');
    folded.set(key, name);
    const old = state.byPath.get(name);
    if (old) {
      if (old.kind !== kind) fail('ambiguous_name');
      return old;
    }
    if (state.byPath.size >= MAX_NODES) fail('snapshot_limit');
    const node = { path: name, kind, ref: crypto.randomBytes(24).toString('hex'), identity: crypto.randomBytes(24).toString('hex') };
    state.byPath.set(name, node); state.byRef.set(node.ref, node);
    return node;
  };
  add('', 'directory');
  for (const entry of entries) {
    if (!dataObject(entry) || !Object.hasOwn(entry, 'path') || !Object.hasOwn(entry, 'kind')
        || Object.keys(entry).some(k => !['path', 'kind', 'bytes', 'linkCount', 'reparse', 'sparse'].includes(k))) fail('snapshot_invalid');
    const parts = relativeName(entry.path); // policy before inspecting or copying supplied bytes
    if (!['file', 'directory'].includes(entry.kind)) fail('link_denied');
    if ((Object.hasOwn(entry, 'linkCount') && entry.linkCount !== 1)
        || (Object.hasOwn(entry, 'reparse') && entry.reparse !== false)
        || (Object.hasOwn(entry, 'sparse') && entry.sparse !== false)) fail('link_denied');
    if (declared.has(entry.path)) fail('ambiguous_name');
    declared.add(entry.path);
    for (let i = 1; i < parts.length; i++) add(parts.slice(0, i).join('/'), 'directory');
    if (entry.kind === 'directory') {
      if (Object.hasOwn(entry, 'bytes')) fail('snapshot_invalid');
      add(entry.path, 'directory'); continue;
    }
    const leaf = parts.at(-1), dot = leaf.lastIndexOf('.');
    if (!TYPES.has(leaf.slice(dot).toLowerCase()) || /\.(?:pem|key|pfx|p12)$/iu.test(leaf)) fail('path_denied');
    if (!Buffer.isBuffer(entry.bytes)) fail('snapshot_invalid');
    if (entry.bytes.length > MAX_FILE_BYTES || state.bytes + entry.bytes.length > MAX_SNAPSHOT_BYTES) fail('snapshot_limit');
    const bytes = Buffer.from(entry.bytes);
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { fail('encoding_denied'); }
    if (bytes.includes(0) || !Buffer.from(text, 'utf8').equals(bytes)) fail('encoding_denied');
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----|FIXTURE_SECRET:|\bsk-[A-Za-z0-9_-]{24,}/u.test(text)) fail('content_withheld');
    const node = add(entry.path, 'file');
    node.bytes = bytes; node.text = text;
    node.lineEnds = [];
    for (let i = 0; i < bytes.length; i++) if (bytes[i] === 10) node.lineEnds.push(i);
    node.sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    state.bytes += bytes.length;
  }
  // Index once during bounded import; listing a page does not rescan the tree.
  state.children = new Map(); state.files = new Map();
  const sorted = [...state.byPath.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  for (const n of sorted) if (n.kind === 'directory') {
    state.children.set(n.ref, []); state.files.set(n.ref, []);
  }
  for (const n of sorted) if (n.path) {
    const parts = n.path.split('/'), row = metadata(n, state);
    const parent = state.byPath.get(parts.slice(0, -1).join('/'));
    state.children.get(parent.ref).push(row);
    if (n.kind === 'file') for (let i = 0; i < parts.length; i++) {
      state.files.get(state.byPath.get(parts.slice(0, i).join('/')).ref).push(row);
    }
  }
  for (const map of [state.children, state.files]) for (const list of map.values()) Object.freeze(list);
  const handle = Object.freeze({ source });
  PROJECTS.set(handle, state);
  return handle;
}
function snapshotInfo(handle) {
  const s = project(handle);
  return Object.freeze({ snapshotRef: s.ref, rootDirRef: s.byPath.get('').ref,
    nodeCount: s.byPath.size, importedBytes: s.bytes, source: s.source });
}
function createMemorySnapshot({ enabled = false, entries } = {}) {
  if (typeof enabled !== 'boolean') fail('enablement_invalid');
  if (!enabled) return null;
  return buildSnapshot(entries, 'unverified-memory-only'); // data construction is not runtime permission
}
function releaseMemorySnapshot(snapshot) {
  project(snapshot);PROJECTS.delete(snapshot);
}
function nodeFor(handle, ref, kind) {
  const s = project(handle);
  if (typeof ref !== 'string' || !ID.test(ref)) fail('ref_invalid');
  const node = s.byRef.get(ref);
  if (!node || node.kind !== kind) fail('ref_invalid');
  return [s, node];
}
function entriesFor(handle, ref, { recursiveFiles = false } = {}) {
  const [s, dir] = nodeFor(handle, ref, 'directory');
  return (recursiveFiles ? s.files : s.children).get(dir.ref);
}
function fileInfo(handle, ref) {
  const [s, node] = nodeFor(handle, ref, 'file');
  return metadata(node, s);
}
function lineAt(node, offset) {
  let low = 0, high = node.lineEnds.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (node.lineEnds[middle] < offset) low = middle + 1; else high = middle;
  }
  return low + 1;
}
function readSlice(handle, ref, offset, maxBytes) {
  const [s, node] = nodeFor(handle, ref, 'file');
  const bytes = node.bytes;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > bytes.length
      || !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 16384) fail('arguments_invalid');
  if (offset < bytes.length && (bytes[offset] & 0xc0) === 0x80) fail('chunk_boundary');
  let end = Math.min(offset + maxBytes, bytes.length);
  while (end > offset && end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--;
  if (end === offset && offset < bytes.length) fail('chunk_boundary');
  return Object.freeze({ ...metadata(node, s), offset, endOffset: end, nextOffset: end,
    startLine: lineAt(node, offset), endLine: lineAt(node, end) - (end > offset && bytes[end - 1] === 10 ? 1 : 0),
    text: bytes.subarray(offset, end).toString('utf8'), byteCount: end - offset,
    fileByteCount: bytes.length, eof: end === bytes.length, truncated: end < bytes.length });
}
function searchFile(handle, ref, query, { offset = 0, limit = 32 } = {}) {
  const [s, node] = nodeFor(handle, ref, 'file');
  if (typeof query !== 'string' || !query.isWellFormed() || !query || Buffer.byteLength(query) > 256
      || /[\x00-\x1f\x7f]/u.test(query) || !Number.isSafeInteger(offset) || offset < 0
      || offset > node.text.length || !Number.isSafeInteger(limit) || limit < 1 || limit > 32) fail('arguments_invalid');
  const hits = [];
  let at = offset;
  while (at <= node.text.length && hits.length < limit) {
    const index = node.text.indexOf(query, at);
    if (index < 0) return Object.freeze({ hits: Object.freeze(hits), done: true, nextOffset: node.text.length });
    const startByte = Buffer.byteLength(node.text.slice(0, index));
    hits.push(Object.freeze({ ...metadata(node, s), startByte, endByte: startByte + Buffer.byteLength(query),
      line: lineAt(node, startByte), match: query }));
    at = index + query.length;
  }
  return Object.freeze({ hits: Object.freeze(hits), done: at >= node.text.length, nextOffset: at });
}

module.exports = Object.freeze({ createSyntheticSnapshotForTest, snapshotInfo, entriesFor, fileInfo,
  createMemorySnapshot,releaseMemorySnapshot,
  readSlice, searchFile, dataObject, SnapshotError, failureCode });
