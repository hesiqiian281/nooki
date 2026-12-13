'use strict';
// T2-A pure contract. No filesystem, native reader, app, model or authority issuer.
const crypto = require('node:crypto');
const { exact, encode } = require('./local-code-channel');
const { selectedRootSyntax } = require('./project-read-authority'); // lexical helper only, never the PR1 ForTest issuer
const VERSION = 'cooperative-local-copy-v1';
const LIMITS = Object.freeze({ files: 16, depth: 8, fileBytes: 65536, captureBytes: 262144,
  physicalBytes: 524288, chunkBytes: 16384, metadataCalls: 32 });
const PROFILE = Object.freeze({ contractVersion: VERSION, sourceKind: 'cooperative-local-copy', recipientKind: 'local-only',
  globalZeroReadRaceGuarantee: false, cloudProvidersSupported: false, atomicProjectSnapshot: false,
  modelForwardingAllowed: false, sourceWriteAllowed: false, codeExecutionAllowed: false });
const DENIED = new Set(['node_modules', 'data', 'logs', 'profile', 'profiles', 'runtime', 'release', 'dist', 'build', 'vendor', 'cache', 'credentials', 'secrets']);
const REV = /^[A-Za-z0-9._:-]{1,80}$/;
function fail(code) { const e = new Error(code); e.code = code; throw e; }
const revision = value => typeof value === 'string' && REV.test(value);
function freezeLimits(raw = {}) {
  if (!raw || typeof raw !== 'object' || !exact(raw, Object.keys(raw)) || Object.keys(raw).some(k => !Object.hasOwn(LIMITS, k))) fail('limits_invalid');
  const value = { ...LIMITS, ...raw };
  if (Object.keys(value).some(k => !Number.isSafeInteger(value[k]) || value[k] < 1 || value[k] > LIMITS[k])) fail('limits_invalid');
  return Object.freeze(value);
}
function relativeFile(value, limits = LIMITS) {
  // First candidate deliberately limits relative names to ASCII. Chinese root
  // display names are unaffected. Wider Windows name equivalence is not proved.
  if (typeof value !== 'string' || value.length > 1024 || !value || /[^A-Za-z0-9 _./-]/.test(value)) fail('file_scope_invalid');
  const parts = value.split('/');
  if (parts.length > limits.depth || parts.some(p => !p || p.startsWith('.') || /[. ]$/.test(p) || p.length > 120
      || DENIED.has(p.toLowerCase()) || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(p)
      || /^(?:id_rsa|id_ed25519|private[_-]?key|secrets?)(?:[._-]|$)/i.test(p))
      || !/\.(?:txt|md|py|js|json)$/i.test(parts.at(-1))) fail('file_scope_invalid');
  return value;
}
function freezeFiles(raw, limits = LIMITS) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > limits.files || Reflect.ownKeys(raw).length !== raw.length+1) fail('file_scope_invalid');
  const files = [], names = new Set();
  for (let i=0; i<raw.length; i++) {
    const d = Object.getOwnPropertyDescriptor(raw, String(i));
    if (!d || !d.enumerable || !Object.hasOwn(d, 'value')) fail('file_scope_invalid');
    const name = relativeFile(d.value, limits), key = name.toLowerCase();
    if (names.has(key)) fail('file_scope_invalid');
    // A file cannot also be a parent directory in this selected manifest.
    if ([...names].some(n => n.startsWith(key+'/') || key.startsWith(n+'/'))) fail('file_scope_invalid');
    names.add(key); files.push(name);
  }
  return Object.freeze(files.sort());
}
function rootAllowed(value, denied) {
  if (!selectedRootSyntax(value)) return false;
  const parts = value.slice(3).split('\\');
  if (parts.some(p => p.startsWith('.') || /^(?:credentials|secrets|profiles?)$/i.test(p))) return false;
  const key = value.toLowerCase();
  return !denied.some(p => key === p || key.startsWith(p+'\\') || p.startsWith(key+'\\'));
}
function identity(raw) {
  if (!exact(raw, ['volumeId', 'fileId', 'generation']) || !Object.values(raw).every(revision)) fail('metadata_invalid');
  return Object.freeze({ ...raw }); // syntax only; native tag/volume/link checks belong to T2-B
}
function freezeManifest(raw, selected, limits) {
  if (!exact(raw, ['rootIdentity', 'files', 'selectionComplete']) || raw.selectionComplete !== true
      || !Array.isArray(raw.files) || raw.files.length !== selected.length || Reflect.ownKeys(raw.files).length !== raw.files.length+1) fail('metadata_invalid');
  const rootIdentity = identity(raw.rootIdentity), files = [], names = new Set(), objects = new Set();
  let captureBytes = 0;
  for (let i=0; i<raw.files.length; i++) {
    const d = Object.getOwnPropertyDescriptor(raw.files, String(i));
    if (!d || !d.enumerable || !Object.hasOwn(d, 'value')) fail('metadata_invalid');
    const f = d.value;
    if (!exact(f, ['relative', 'byteCount', 'identity']) || !selected.includes(f.relative)
        || names.has(f.relative.toLowerCase()) || !Number.isSafeInteger(f.byteCount) || f.byteCount < 0 || f.byteCount > limits.fileBytes) fail('metadata_invalid');
    const held = identity(f.identity), key = held.volumeId+':'+held.fileId;
    if (objects.has(key) || held.volumeId !== rootIdentity.volumeId || held.fileId === rootIdentity.fileId) fail('object_alias');
    objects.add(key); names.add(f.relative.toLowerCase()); captureBytes += f.byteCount;
    files.push(Object.freeze({ relative: f.relative, byteCount: f.byteCount, identity: held }));
  }
  if (captureBytes > limits.captureBytes || captureBytes > limits.physicalBytes) fail('limits_invalid');
  files.sort((a, b) => a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0);
  const manifest = Object.freeze({ contractVersion: VERSION, rootIdentity, files: Object.freeze(files),
    limits, selectedBytes: captureBytes, selectionComplete: true, inventoryComplete: false });
  const digest = crypto.createHash('sha256').update(encode(manifest)).digest('hex');
  return Object.freeze({ manifest, digest }); // this digest is not a permission or a preknown content hash
}
module.exports = Object.freeze({ VERSION, PROFILE, LIMITS, revision, freezeLimits, relativeFile, freezeFiles, rootAllowed, freezeManifest });
