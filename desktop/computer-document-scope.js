'use strict';
const crypto = require('node:crypto'), fs = require('node:fs/promises'), path = require('node:path');
const { MAX_TEXT_BYTES, normalizeTextPath } = require('./computer-resource-authorization');
const { sameAppIdentity } = require('./windows-app-identity');
const { windowKey, frameKey } = require('./computer-window-lease');
const { parseWindowSourceHandle } = require('./windows-uia');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
async function readExpectedTextResource(resource, { signal, io = fs } = {}) {
  let handle, bytes, decodedBytes;
  try {
    if (signal?.aborted || resource?.kind !== 'file' || normalizeTextPath(resource.path) !== resource.path
        || !Number.isInteger(resource.bytes) || resource.bytes < 0 || resource.bytes > MAX_TEXT_BYTES
        || typeof resource.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(resource.sha256)) return null;
    handle = await io.open(resource.path, 'r');
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size !== BigInt(resource.bytes)) return null;
    bytes = Buffer.alloc(resource.bytes + 1); let offset = 0;
    while (offset < bytes.length && !signal?.aborted) {
      const result = await handle.read(bytes, offset, bytes.length - offset, offset); if (!result.bytesRead) break; offset += result.bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    if (signal?.aborted || offset !== resource.bytes || hash(bytes.subarray(0, offset)) !== resource.sha256
        || ['dev','ino','size','mtimeNs','ctimeNs'].some(key => before[key] !== after[key])) return null;
    // Decode strictly, strip only the UTF-8 BOM (TextDecoder default), retain all line endings.
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset));
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return null;
    decodedBytes = Buffer.from(text, 'utf8');
    return Object.freeze({ textSha256: hash(decodedBytes), utf8Bytes: decodedBytes.length, utf16Length: text.length });
  } catch { return null; }
  finally { bytes?.fill(0); decodedBytes?.fill(0); try { await handle?.close(); } catch { /* no writes */ } }
}
function normalizeDocumentEvidence(value) {
  if (value?.ok !== true || typeof value.editorHandle !== 'string' || !/^[1-9]\d{0,19}$/.test(value.editorHandle)
      || !Array.isArray(value.editorRuntimeId) || value.editorRuntimeId.length < 1 || value.editorRuntimeId.length > 16
      || !value.editorRuntimeId.every(n => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647)
      || typeof value.documentId !== 'string' || !/^[1-9]\d{0,19}$/.test(value.documentId)
      || typeof value.textSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.textSha256)
      || !Number.isInteger(value.utf8Bytes) || value.utf8Bytes < 0 || value.utf8Bytes > MAX_TEXT_BYTES
      || !Number.isInteger(value.utf16Length) || value.utf16Length < 0 || value.utf16Length > MAX_TEXT_BYTES
      || value.utf16Length > value.utf8Bytes || value.utf8Bytes > value.utf16Length * 3
      || value.readOnly !== true || value.modified !== false || value.codePage !== 65001) return null;
  return Object.freeze({ ok: true, editorHandle: value.editorHandle, editorRuntimeId: Object.freeze([...value.editorRuntimeId]),
    documentId: value.documentId, textSha256: value.textSha256, utf8Bytes: value.utf8Bytes,
    utf16Length: value.utf16Length, readOnly: true, modified: false, codePage: 65001 });
}
// Main-only scope: caller obtains separate native screenshot consent first, binds current() to the original task
// AND live resource-host pins, and guards captures before/after with check(). Never use this as an input grant.
// Content and active editor evidence, not just a window title. Private; never serialized to model/renderer.
async function createComputerDocumentScope({ selected, resource, expiresAtMs, signal, current, verifyTask,
  identity, readLease, readDocument, inspectText = readExpectedTextResource, now = Date.now }) {
  if (![current, verifyTask, identity, readLease, readDocument, inspectText, now].every(f => typeof f === 'function')
      || !Number.isFinite(expiresAtMs) || expiresAtMs <= now() || expiresAtMs > now() + 600000) return null;
  let closed = false, proof = null, checking = null;
  const live = () => { try { return !closed && !signal?.aborted && now() < expiresAtMs && current() === true; } catch { return false; } };
  let expected, pinned;
  try {
    if (!live() || selected?.snapshot?.ok !== true || selected.snapshot.root.className !== 'Notepad++'
        || selected.snapshot.root.processId !== selected.identity?.processId
        || path.win32.basename(selected.identity?.imagePath || '').toLowerCase() !== 'notepad++.exe') return null;
    // Store main-process evidence by value; a caller cannot silently rebind a later check to another window.
    pinned = JSON.parse(JSON.stringify(selected));
    frameKey(pinned.snapshot);
    if (parseWindowSourceHandle(pinned.window.id) !== pinned.snapshot.root.handle
        || !sameAppIdentity(pinned.app, pinned.identity, false) || !snapshotMatches(pinned.snapshot)) return null;
    expected = await inspectText(Object.freeze({ ...resource }), { signal });
    if (!expected || !/^[a-f0-9]{64}$/.test(expected.textSha256) || !Number.isInteger(expected.utf8Bytes)
        || !Number.isInteger(expected.utf16Length) || expected.utf8Bytes < 0 || expected.utf8Bytes > MAX_TEXT_BYTES
        || expected.utf16Length < 0 || expected.utf16Length > expected.utf8Bytes || expected.utf8Bytes > expected.utf16Length * 3
        || !live()) return null;
    expected = Object.freeze({ textSha256: expected.textSha256, utf8Bytes: expected.utf8Bytes, utf16Length: expected.utf16Length });
  } catch { return null; }
  function snapshotMatches(snapshot) { return snapshot?.ok === true && windowKey(snapshot.root) === windowKey(pinned.snapshot.root)
    && windowKey(snapshot.target) === windowKey(snapshot.root) && snapshot.ownerChain.length === 0
    && frameKey(snapshot) === frameKey(pinned.snapshot) && snapshot.root.title === pinned.snapshot.root.title
    && snapshot.root.visible === true && snapshot.root.enabled === true && snapshot.root.foreground === true
    && snapshot.target.visible === true && snapshot.target.enabled === true && snapshot.target.foreground === true
    && snapshot.password === false && snapshot.truncated === false; }
  async function validate() {
    try {
      if (!live() || await verifyTask(pinned.app) !== true || !live()) return false;
      const actual = await identity(pinned.window.id, signal);
      if (!live() || !sameAppIdentity(actual, pinned.identity)) return false;
      const snapshot = await readLease(pinned.window, actual, signal, true);
      if (!live() || !snapshotMatches(snapshot)) return false;
      const evidence = normalizeDocumentEvidence(await readDocument({ root: snapshot.root, identity: actual, expiresAtMs, signal }));
      if (!live() || !evidence || ['textSha256','utf8Bytes','utf16Length'].some(key => evidence[key] !== expected[key])) return false;
      if (proof && JSON.stringify(evidence) !== JSON.stringify(proof)) return false;
      proof ||= evidence;
      if (!live() || await verifyTask(pinned.app) !== true || !live()) return false;
      const afterIdentity = await identity(pinned.window.id, signal);
      if (!live() || !sameAppIdentity(afterIdentity, pinned.identity)) return false;
      const afterSnapshot = await readLease(pinned.window, afterIdentity, signal, true);
      return live() && snapshotMatches(afterSnapshot);
    } catch { return false; }
  }
  async function check() {
    if (!live()) return false;
    // Do not share an earlier check with a later capture: reject concurrent consumers instead of stale success.
    if (checking) { closed = true; return false; }
    checking = validate();
    try { const ok = await checking; if (!ok) closed = true; return ok; }
    finally { checking = null; }
  }
  if (!await check()) return null;
  return Object.freeze({ kind: 'text-observe', live, check, invalidate: () => { closed = true; proof = null; },
    permitsTool: name => live() && ['computer_screenshot','computer_wait'].includes(name) });
}
module.exports = { readExpectedTextResource, normalizeDocumentEvidence, createComputerDocumentScope };
