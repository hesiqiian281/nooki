'use strict';
const crypto = require('node:crypto');
const { readWebRequestScopeBinding, allowsWebDocumentURL } = require('./computer-web-request-scope');
const MAX_BLOCKS = 24, MAX_BLOCK_CHARS = 500, MAX_CHARS = 4000, MAX_BYTES = 12000;
const MAX_READS = 2, MAX_TOTAL_CHARS = 8000, MAX_TOTAL_BYTES = 24000, LIFETIME_MS = 15000;
const EVIDENCE = new WeakMap();
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === keys.slice().sort().join(',');
const unsafe = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|(?:[\w.+-]+@[\w.-]+\.[a-z]{2,})|(?:\d[ -]?){7,}|\b(?:bearer\s+\S+|sk-[a-z0-9_-]+|eyJ[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+)|(?:password|passcode|api[_ -]?key|access[_ -]?token|account\s+balance|银行卡|身份证|验证码|密码|私密|账户余额)/i;
const text = (value, max) => typeof value === 'string' && value === value.trim() && value.length > 0
  && value.length <= max && !unsafe.test(value);
function documentBinding(value, scope) {
  return exact(value, ['pageId', 'documentId', 'generation', 'url'])
    && typeof value.pageId === 'string' && typeof value.documentId === 'string'
    && /^[a-f0-9]{48}$/.test(value.pageId) && /^[a-f0-9]{48}$/.test(value.documentId)
    && Number.isInteger(value.generation) && value.generation >= 1 && value.generation <= 40
    && allowsWebDocumentURL(scope, value.url) ? Object.freeze({ ...value }) : null;
}
const sameBinding = (a, b) => a && b && ['pageId', 'documentId', 'generation', 'url'].every(key => a[key] === b[key]);

// Fixed host code, no caller selector/JS/DOM output. Only currently visible
// plain-text blocks in ONE main/article; overflow is denied, never silent truncation.
// It does not establish that an arbitrary page is truly public or trustworthy.
function readVisiblePublicBlocks() {
  const denied = () => ({ ok: false });
  if (document.readyState !== 'interactive' && document.readyState !== 'complete') return denied();
  if (document.querySelector('form,input,textarea,select,iframe,[contenteditable]:not([contenteditable="false"]),[data-private],[data-sensitive]')) return denied();
  const roots = [], walk = document.createTreeWalker(document.body, NodeFilter.SHOW_ALL);
  let count = 0, node;
  while ((node = walk.nextNode())) {
    if (++count > 2000) return denied();
    if (['MAIN', 'ARTICLE'].includes(node.tagName) && !roots.some(root => root.contains(node))) roots.push(node);
  }
  if (roots.length !== 1) return denied();
  const root = roots[0], blocks = [], leaves = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  const hiddenTags = new Set(['NAV', 'HEADER', 'FOOTER', 'SCRIPT', 'STYLE', 'SVG', 'TEMPLATE']);
  const secret = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|(?:[\w.+-]+@[\w.-]+\.[a-z]{2,})|(?:\d[ -]?){7,}|\b(?:bearer\s+\S+|sk-[a-z0-9_-]+|eyJ[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+)|(?:password|passcode|api[_ -]?key|access[_ -]?token|account\s+balance|银行卡|身份证|验证码|密码|私密|账户余额)/i;
  const visible = element => {
    for (let parent = element; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (hiddenTags.has(parent.tagName) || parent.hidden || parent.getAttribute('aria-hidden') === 'true'
          || style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0) return false;
    }
    const box = element.getBoundingClientRect();
    return element.isConnected && box.width > 0 && box.height > 0 && box.right > 0 && box.bottom > 0
      && box.left < innerWidth && box.top < innerHeight;
  };
  let chars = 0;
  while ((node = leaves.nextNode())) {
    if (!['P', 'H1', 'H2', 'H3', 'LI'].includes(node.tagName) || !visible(node)) continue;
    // Read visible text nodes individually, not textContent (which includes hidden descendants).
    const nodes = document.createTreeWalker(node, NodeFilter.SHOW_TEXT); let child, value = '';
    while ((child = nodes.nextNode())) {
      if (!visible(child.parentElement)) continue;
      value += child.nodeValue;
      if (value.length > 500) return denied();
    }
    value = value.replace(/\s+/g, ' ').trim();
    if (!value) continue;
    if (secret.test(value) || blocks.length >= 24 || (chars += value.length) > 4000) return denied();
    blocks.push({ kind: node.tagName.toLowerCase(), text: value });
    // Nested text blocks are ambiguous; don't return the same text twice.
    if (node.querySelector('p,h1,h2,h3,li')) return denied();
  }
  const title = String(document.title || '').trim();
  if (!title || title.length > 160 || secret.test(title) || !blocks.length || chars + title.length > 4000) return denied();
  return { ok: true, title, blocks, coverage: 'visible-main-blocks', truncated: false };
}
function normalizePublicContent(value) {
  if (!exact(value, ['ok', 'title', 'blocks', 'coverage', 'truncated']) || value.ok !== true
      || value.coverage !== 'visible-main-blocks' || value.truncated !== false || !text(value.title, 160)
      || !Array.isArray(value.blocks) || !value.blocks.length || value.blocks.length > MAX_BLOCKS) return null;
  const blocks = []; let chars = value.title.length;
  for (const row of value.blocks) {
    if (!exact(row, ['kind', 'text']) || !['p', 'h1', 'h2', 'h3', 'li'].includes(row.kind)
        || !text(row.text, MAX_BLOCK_CHARS) || (chars += row.text.length) > MAX_CHARS) return null;
    blocks.push(Object.freeze({ ...row }));
  }
  const normalized = Object.freeze({ title: value.title, blocks: Object.freeze(blocks), coverage: value.coverage, truncated: false });
  const bytes = Buffer.byteLength(JSON.stringify(normalized));
  return bytes <= MAX_BYTES ? Object.freeze({ normalized, chars, bytes }) : null;
}
function publicContentProposal(scope, binding) {
  const task = readWebRequestScopeBinding(scope), target = documentBinding(binding, scope);
  return task && target ? Object.freeze({ operation: 'web-public-content-local-read', task: task.task,
    requestId: task.requestId, url: target.url, generation: target.generation, expiresAtMs: task.expiresAtMs,
    content: 'visible-main-blocks', maxReads: MAX_READS, maxChars: MAX_CHARS, maxBytes: MAX_BYTES,
    maxTotalChars: MAX_TOTAL_CHARS, maxTotalBytes: MAX_TOTAL_BYTES,
    modelUpload: false, screenshots: false, fieldValues: false, rawDOM: false, input: false }) : null;
}
function createPublicContentEvidence(scope, binding, raw, capturedAtMs, now = Date.now) {
  const target = documentBinding(binding, scope), content = normalizePublicContent(raw), task = readWebRequestScopeBinding(scope);
  if (!target || !content || !task || !Number.isFinite(capturedAtMs) || capturedAtMs > now()
      || now() - capturedAtMs >= LIFETIME_MS) return null;
  const result = Object.freeze({ kind: 'web-public-content-evidence' });
  const row = { scope, target, content, capturedAtMs,
    expiresAtMs: Math.min(task.expiresAtMs, capturedAtMs + LIFETIME_MS), used: false };
  EVIDENCE.set(result, row);
  row.off = scope.onRevoked(() => releasePublicContentEvidence(result));
  row.timer = setTimeout(() => releasePublicContentEvidence(result), Math.max(1, row.expiresAtMs - now()));
  row.timer.unref?.(); return result;
}
function releasePublicContentEvidence(evidence) {
  const row = EVIDENCE.get(evidence); if (!row) return false;
  EVIDENCE.delete(evidence); row.used = true; row.content = null; clearTimeout(row.timer); row.off?.(); return true;
}
// Trusted host only. This is local read evidence, NOT a model-upload grant,
// search/result proof or overall goal success. Failed consumption also retires it.
function takePublicContentEvidence(evidence, { scope, binding, now = Date.now } = {}) {
  const row = EVIDENCE.get(evidence);
  if (!row || row.used) return null;
  const content = row.content; releasePublicContentEvidence(evidence);
  if (row.scope !== scope || !scope.live() || !sameBinding(row.target, documentBinding(binding, scope))
      || now() < row.capturedAtMs || now() >= row.expiresAtMs) return null;
  return Object.freeze({ ...content.normalized, url: row.target.url, generation: row.target.generation,
    capturedAtMs: row.capturedAtMs, expiresAtMs: row.expiresAtMs,
    sha256: crypto.createHash('sha256').update(JSON.stringify(content.normalized)).digest('hex'),
    source: 'host-local-document', untrustedContent: true, goalVerified: false, modelUpload: false });
}
module.exports = { readVisiblePublicBlocks, normalizePublicContent, publicContentProposal, createPublicContentEvidence,
  takePublicContentEvidence, releasePublicContentEvidence, MAX_READS, MAX_CHARS, MAX_BYTES, MAX_TOTAL_CHARS, MAX_TOTAL_BYTES };
