'use strict';
const crypto = require('node:crypto');
const { normalizeTextPath, MAX_TEXT_BYTES } = require('./computer-resource-authorization');

const VERSION = 1;
const HASH = /^[a-f0-9]{64}$/;
const APP_MAX = 120, TITLE_MAX = 512, LABEL_MAX = 180, ID_MAX = 64;

// Four explicit grades. "Unknown" is always encoded explicitly, and every row
// whose grade is not `verified` carries null in all of its data fields, so a
// guess is not representable in this shape.
//   verified       the host read this class and the read was stable
//   unreadable     no capable adapter for this application, or the read refused
//   truncated      the read hit the readable bound, so the value is incomplete
//   contradiction  the read contradicted the host snapshot or the adapter
const GRADES = Object.freeze(['verified', 'unreadable', 'truncated', 'contradiction']);
const COMMIT_KINDS = Object.freeze(['save', 'send', 'submit']);
// Only commit-class actions carry submit evidence. Every other action keeps the
// exact C3b1 behaviour: no extra read-back and no extra warning.
const HOTKEY_COMMITS = Object.freeze({ 'CTRL+S': 'save', 'CTRL+ENTER': 'send', 'ENTER': 'submit' });
// Actions that activate a control, and are therefore the only ones a control label
// may classify. Everything else (scroll, drag, type) stays untouched.
const LABEL_ACTIONS = new Set(['触发控件一次', 'computer_click', 'computer_double_click', 'computer_invoke_element']);
const LABEL_RULES = Object.freeze([
  Object.freeze({ kind: 'save', text: /保存|另存|存入|导出|下载到|save(?: as)?|export/i }),
  Object.freeze({ kind: 'send', text: /发送|发出|寄出|群发|回复|回帖|发表|投稿|发布|上传|分享|send|submit|post|reply|publish|share|upload/i }),
  Object.freeze({ kind: 'submit', text: /提交|确认|确定|应用|结算|下单|支付|submit|confirm|apply|pay/i }),
]);
const RECIPIENT_SOURCE = 'uia-label';
// One read-back source, because the allowlist lives in the native helper and is keyed
// by control class (Win32 `Edit`, the `RichEdit*` family, a framework `*.EDIT.*` host)
// rather than by application. Enumerating applications would be a lie: any authorized
// window may hold a plain text field, and the helper refuses everything else.
const BODY_SOURCE = 'win32-plain-text-field';
const DESTINATION_SOURCE = 'new-local-text';

function exactKeys(value, keys) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key)));
}
// Newlines are rejected alongside the other control characters: the review card renders
// these strings with `white-space: pre-wrap`, so a title or label carrying a line break
// could otherwise paint a convincing extra line inside the evidence block.
const safeText = (text, max, empty = false) => typeof text === 'string' && text.length <= max
  && (empty || text.trim().length > 0)
  && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(text);
const frozen = (value, keys) => Object.freeze(Object.fromEntries(keys.map(key => [key, value[key]])));

// Commit classification uses only the host-known combo and the host-read control
// label. The proposed-text body is never scanned, so a model that writes
// "发送" into a text field cannot make a plain insertion look like a commit.
function classifyCommit(action, target) {
  if (typeof action !== 'string' || !action) return null;
  if (action.startsWith('输入文本：')) return null; // composition, never a commit
  if (action.startsWith('快捷键 ')) {
    // For a hotkey the combo alone decides. The focused control's label says
    // nothing about what the shortcut does, so an unrecognised combo is never
    // promoted to a commit by the label it happens to sit on.
    const combo = action.slice(4).trim().toUpperCase();
    return Object.hasOwn(HOTKEY_COMMITS, combo) ? Object.freeze({ kind: HOTKEY_COMMITS[combo], source: 'hotkey' }) : null;
  }
  const label = typeof target?.label === 'string' ? target.label : '';
  // Only actions that actually activate a control may be read from the label.
  // Scrolling over, dragging across or typing into a control that happens to be
  // called "保存" is not a save, so those actions are never promoted by a label.
  if (!LABEL_ACTIONS.has(action)) return null;
  const haystack = `${label}\n${action}`;
  for (const rule of LABEL_RULES) if (rule.text.test(haystack)) return Object.freeze({ kind: rule.kind, source: 'control-label' });
  return null;
}

// Recipient: labels only, from the live host snapshot. appName/windowTitle are
// host-known; controlLabel is the only thing that identifies the recipient, so an
// unlabelled control — including every password field — stays unreadable.
const RECIPIENT_KEYS = ['grade', 'adapter', 'source', 'appName', 'windowTitle', 'controlLabel', 'isPassword'];
function normalizeRecipient(value) {
  if (!exactKeys(value, RECIPIENT_KEYS) || !GRADES.includes(value.grade) || !safeText(value.adapter, ID_MAX)
      || value.source !== RECIPIENT_SOURCE || !safeText(value.appName, APP_MAX, true)
      || !safeText(value.windowTitle, TITLE_MAX) || !safeText(value.controlLabel, LABEL_MAX, true)
      || typeof value.isPassword !== 'boolean') return null;
  if (value.isPassword && value.controlLabel !== '') return null; // never a password field's label
  const identified = Boolean(value.controlLabel) && !value.isPassword;
  // A label is either present (verified) or absent (unreadable); the remaining
  // grades have no meaning for a label row and must never be used to look richer.
  if (value.grade === 'verified' ? !identified : identified) return null;
  return frozen(value, RECIPIENT_KEYS);
}

// Body: a digest and two lengths. There is deliberately no key that could carry
// text, so exactKeys rejects any payload containing text/value/content/body.
const BODY_KEYS = ['grade', 'adapter', 'source', 'textSha256', 'utf8Bytes', 'utf16Length', 'modified'];
function normalizeBody(value) {
  if (!exactKeys(value, BODY_KEYS) || !GRADES.includes(value.grade) || !safeText(value.adapter, ID_MAX)
      || value.source !== BODY_SOURCE) return null;
  if (value.grade !== 'verified') {
    return ['textSha256', 'utf8Bytes', 'utf16Length', 'modified'].every(field => value[field] === null)
      ? frozen(value, BODY_KEYS) : null;
  }
  if (typeof value.textSha256 !== 'string' || !HASH.test(value.textSha256)
      || !Number.isSafeInteger(value.utf8Bytes) || value.utf8Bytes < 0 || value.utf8Bytes > MAX_TEXT_BYTES
      || !Number.isSafeInteger(value.utf16Length) || value.utf16Length < 0
      || value.utf16Length > value.utf8Bytes || value.utf8Bytes > value.utf16Length * 3
      || typeof value.modified !== 'boolean') return null;
  return frozen(value, BODY_KEYS);
}

// Destination reuses the already-proven "new local text file" read-back shape.
// exists:true is never an acceptable destination for a create-new-text step.
const DESTINATION_KEYS = ['grade', 'adapter', 'source', 'kind', 'path', 'parentIdentity', 'exists', 'reparse'];
function normalizeDestination(value) {
  if (!exactKeys(value, DESTINATION_KEYS) || !GRADES.includes(value.grade) || !safeText(value.adapter, ID_MAX)
      || value.source !== DESTINATION_SOURCE) return null;
  if (value.grade !== 'verified') {
    return value.kind === DESTINATION_SOURCE
      && ['path', 'parentIdentity', 'exists', 'reparse'].every(field => value[field] === null)
      ? frozen(value, DESTINATION_KEYS) : null;
  }
  if (value.kind !== DESTINATION_SOURCE || normalizeTextPath(value.path) !== value.path
      || value.exists !== false || value.reparse !== false
      || typeof value.parentIdentity !== 'string' || !HASH.test(value.parentIdentity)) return null;
  return frozen(value, DESTINATION_KEYS);
}

const EVIDENCE_KEYS = ['version', 'commit', 'recipient', 'body', 'destination'];
function normalizeSubmitEvidence(value) {
  if (!exactKeys(value, EVIDENCE_KEYS) || value.version !== VERSION
      || !exactKeys(value.commit, ['kind', 'source']) || !COMMIT_KINDS.includes(value.commit.kind)
      || !['hotkey', 'control-label'].includes(value.commit.source)) return null;
  const recipient = value.recipient === null ? null : normalizeRecipient(value.recipient);
  const body = value.body === null ? null : normalizeBody(value.body);
  const destination = value.destination === null ? null : normalizeDestination(value.destination);
  if ((value.recipient !== null && !recipient) || (value.body !== null && !body)
      || (value.destination !== null && !destination)) return null;
  // "No classes at all" is not evidence of anything; it must be expressed as
  // explicit unreadable rows instead.
  if (!recipient && !body && !destination) return null;
  return Object.freeze({ version: VERSION, commit: frozen(value.commit, ['kind', 'source']), recipient, body, destination });
}

const rowFields = row => (row ? [row.grade, row.adapter, row.source] : null);
function digestFields(evidence) {
  return {
    version: evidence.version, commit: [evidence.commit.kind, evidence.commit.source],
    recipient: evidence.recipient ? [...rowFields(evidence.recipient), evidence.recipient.appName,
      evidence.recipient.windowTitle, evidence.recipient.controlLabel, evidence.recipient.isPassword] : null,
    body: evidence.body ? [...rowFields(evidence.body), evidence.body.textSha256, evidence.body.utf8Bytes,
      evidence.body.utf16Length, evidence.body.modified] : null,
    destination: evidence.destination ? [...rowFields(evidence.destination), evidence.destination.kind,
      evidence.destination.path, evidence.destination.parentIdentity, evidence.destination.exists,
      evidence.destination.reparse] : null,
  };
}
// Private host digest. Folded into the review key, so any change to the evidence
// (including a change from readable to unreadable) revokes a pending card.
function submitEvidenceDigest(value) {
  const evidence = normalizeSubmitEvidence(value);
  if (!evidence) return null;
  return crypto.createHash('sha256').update(JSON.stringify(digestFields(evidence))).digest('hex');
}

// Renderer-safe projection. Short digests only; no full hashes and no grants.
function submitEvidenceSummary(value) {
  const evidence = normalizeSubmitEvidence(value);
  if (!evidence) return null;
  const short = hash => (typeof hash === 'string' ? hash.slice(0, 16) : '');
  return Object.freeze({
    version: VERSION, commit: evidence.commit.kind,
    recipient: evidence.recipient && Object.freeze({ grade: evidence.recipient.grade, adapter: evidence.recipient.adapter,
      app: evidence.recipient.appName, window: evidence.recipient.windowTitle.slice(0, 120),
      control: evidence.recipient.controlLabel, password: evidence.recipient.isPassword }),
    body: evidence.body && Object.freeze({ grade: evidence.body.grade, adapter: evidence.body.adapter,
      digest: short(evidence.body.textSha256), bytes: evidence.body.utf8Bytes,
      units: evidence.body.utf16Length, modified: evidence.body.modified }),
    destination: evidence.destination && Object.freeze({ grade: evidence.destination.grade, adapter: evidence.destination.adapter,
      path: evidence.destination.path, digest: short(evidence.destination.parentIdentity),
      exists: evidence.destination.exists }),
  });
}

const row = (grade, adapter, source, fields) => ({ grade, adapter: adapter?.id || 'none', source, ...fields });
const readerFor = { body: normalizeBody, destination: normalizeDestination };

// Builds the three rows from the host snapshot plus the adapter declaration, then
// reads back whatever the adapter can support. No native capability is reachable
// from here: every read is an injected function, and stability is the reader's own
// responsibility (windows-draft-read.ps1 already compares two reads).
//
// Returns a plain object when no reader has to be called, and a Promise only when
// one does. That keeps a read-free deployment (this batch) free of any extra
// microtask, so the C3b1 confirmation timing is unchanged.
//
// Fail-closed: a missing adapter, a refused read or a missing value never becomes a
// guess; a value that contradicts its own adapter is reported as a contradiction.
function collectSubmitEvidence({ commit, adapter, snapshot, reads = {}, capability, signal, readContext } = {}) {
  if (!commit || !COMMIT_KINDS.includes(commit.kind) || !['hotkey', 'control-label'].includes(commit.source)) return null;
  const declared = kind => (typeof capability === 'function' ? capability(adapter, kind) : 'unreadable');
  const identified = Boolean(snapshot?.controlLabel) && snapshot?.isPassword !== true;
  const rows = {
    recipient: row(identified ? 'verified' : 'unreadable', adapter, RECIPIENT_SOURCE,
      { appName: snapshot?.appName || '', windowTitle: snapshot?.windowTitle || '',
        controlLabel: snapshot?.controlLabel || '', isPassword: snapshot?.isPassword === true }),
    body: row('unreadable', adapter, BODY_SOURCE, { textSha256: null, utf8Bytes: null, utf16Length: null, modified: null }),
    destination: row('unreadable', adapter, DESTINATION_SOURCE,
      { kind: DESTINATION_SOURCE, path: null, parentIdentity: null, exists: null, reparse: null }),
  };
  const contradictions = [];
  const finish = () => {
    const evidence = normalizeSubmitEvidence({ version: VERSION, commit, recipient: rows.recipient, body: rows.body, destination: rows.destination });
    // The commit class is always reported, even when no row could be built, so the
    // review card can still say what kind of step this is.
    return Object.freeze({ commit, evidence, contradiction: contradictions.length ? Object.freeze([...contradictions]) : null });
  };
  const claimed = kind => declared(kind) === 'verified' && typeof reads[kind] === 'function' && !signal?.aborted;
  for (const kind of ['body', 'destination']) if (declared(kind) === 'truncated') rows[kind].grade = 'truncated';
  const needed = ['body', 'destination'].filter(claimed);
  if (!needed.length) return finish();
  return (async () => {
    for (const kind of needed) {
      let produced = null, refused = false;
      // A reader receives the caller's opaque context plus the abort signal; this
      // module never reaches a native capability itself.
      try { produced = await reads[kind](readContext, { signal }); } catch { refused = true; }
      // A refused read or a missing value is 缺失 → unreadable. A value that
      // contradicts the adapter's own promise is 矛盾 → contradiction. Neither is
      // ever a guess, and neither is ever a silent downgrade.
      if (refused || produced === null || produced === undefined) continue;
      if (typeof produced !== 'object' || Array.isArray(produced)) { contradictions.push(kind); continue; }
      const normalized = readerFor[kind]({ ...produced, grade: 'verified', adapter: adapter.id });
      if (!normalized) contradictions.push(kind); else rows[kind] = normalized;
    }
    return finish();
  })();
}

// Binding passed into actionReviewKey. Null when there is no evidence at all, so
// a non-commit action keeps the exact C3b1 review key.
function submitEvidenceBinding(value) {
  const digest = submitEvidenceDigest(value);
  return digest ? Object.freeze({ version: VERSION, digest }) : null;
}

module.exports = { SUBMIT_EVIDENCE_VERSION: VERSION, SUBMIT_GRADES: GRADES, RECIPIENT_SOURCE, BODY_SOURCE,
  DESTINATION_SOURCE, classifyCommit, normalizeRecipient, normalizeBody, normalizeDestination,
  normalizeSubmitEvidence, submitEvidenceDigest, submitEvidenceBinding, submitEvidenceSummary, collectSubmitEvidence };
