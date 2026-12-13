'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm');
const { createWebRequestAuthorizer } = require('./computer-web-request-scope');
const { readVisiblePublicBlocks, normalizePublicContent, publicContentProposal, createPublicContentEvidence,
  takePublicContentEvidence, releasePublicContentEvidence } = require('./computer-web-public-content');
const token = n => n.toString(16).padStart(48, '0'), url = 'https://example.com/';
const packet = patch => ({ ok: true, title: '公开帮助', blocks: [{ kind: 'p', text: '只能读取当前可见的公开帮助段落。' }],
  coverage: 'visible-main-blocks', truncated: false, ...patch });
async function grant() {
  return createWebRequestAuthorizer({ current: () => true, confirm: async () => true }).authorize({ requestId: token(1),
    task: '查看公开帮助', url, search: null, maxSteps: 10, maxDurationSeconds: 120, expiresAtMs: Date.now() + 100000 });
}
const binding = patch => ({ pageId: token(2), documentId: token(3), generation: 1, url, ...patch });
function domFixture({ values = ['公开正文'], secret = false, extraRoot = false, hidden = false, overflow = false } = {}) {
  const element = (tag, parent, invisible = false) => ({ tagName: tag, parentElement: parent, isConnected: true, hidden: invisible,
    getAttribute: () => null, getBoundingClientRect: () => ({ width: 40, height: 40, left: 0, top: 0, right: 40, bottom: 40 }),
    querySelector: () => null, contains(other) { for (let item = other; item; item = item.parentElement) if (item === this) return true; return false; } });
  const body = element('BODY', null), root = element('MAIN', body), paragraphs = values.map(value => {
    const row = element('P', root), hiddenChild = element('SPAN', row, true);
    row.textNodes = [{ parentElement: row, nodeValue: value }, { parentElement: hiddenChild, nodeValue: 'hidden-api-key-must-not-leak' }];
    return row;
  });
  if (hidden) root.hidden = true;
  const all = overflow ? Array.from({ length: 2001 }, () => element('SPAN', root)) : [root, ...paragraphs];
  if (extraRoot) all.push(element('ARTICLE', body));
  const document = { body, title: '公开页面', readyState: 'complete', querySelector: () => secret ? {} : null,
    createTreeWalker(node, mode) {
      const rows = node === body ? all : mode === 4 ? node.textNodes || [] : paragraphs;
      let index = 0; return { nextNode: () => rows[index++] || null };
    } };
  const context = vm.createContext({ document, NodeFilter: { SHOW_ALL: -1, SHOW_ELEMENT: 1, SHOW_TEXT: 4 },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }), innerWidth: 1024, innerHeight: 720 });
  return { read: () => JSON.parse(JSON.stringify(vm.runInContext(`(${readVisiblePublicBlocks.toString()})()`, context))), document, root, paragraphs };
}
test('fixed reader returns visible plain blocks only, without hidden text, fields, selectors or full DOM', () => {
  const f = domFixture(), result = f.read(); assert(result.ok); assert.equal(result.blocks[0].text, '公开正文');
  assert.deepEqual(Object.keys(result).sort(), ['blocks', 'coverage', 'ok', 'title', 'truncated']);
  assert(!JSON.stringify(result).includes('hidden-api-key')); assert(normalizePublicContent(result));
});
test('reader denies forms/fields, multiple roots, hidden roots and overlarge DOM before returning any text', () => {
  for (const options of [{ secret: true }, { extraRoot: true }, { hidden: true }, { overflow: true }])
    assert.deepEqual(domFixture(options).read(), { ok: false });
});
test('reader rejects secret/PII/title/oversized/ambiguous blocks without a partially leaked result', () => {
  for (const value of ['邮箱 owner@example.com', '验证码 12345678', 'bearer abc', 'a'.repeat(501)])
    assert.deepEqual(domFixture({ values: [value] }).read(), { ok: false });
  const f = domFixture(); f.document.title = '密码页面'; assert.deepEqual(f.read(), { ok: false });
  const nested = domFixture(); nested.paragraphs[0].querySelector = () => ({}); assert.deepEqual(nested.read(), { ok: false });
});
test('reader denies block/character overflow and not-ready document rather than marking a partial excerpt complete', () => {
  for (const values of [Array(25).fill('段落'), Array(9).fill('a'.repeat(500))]) assert.deepEqual(domFixture({ values }).read(), { ok: false });
  const f = domFixture(); f.document.readyState = 'loading'; assert.deepEqual(f.read(), { ok: false });
});
test('host independently checks fields, kinds, char/byte bounds and sensitive data from native JSON', () => {
  for (const raw of [packet({ extra: 'DOM' }), packet({ truncated: true }), packet({ coverage: 'whole-page' }),
    packet({ title: 'owner@example.com' }), packet({ blocks: [] }), packet({ blocks: [{ kind: 'input', text: '字段原值' }] }),
    packet({ blocks: [{ kind: 'p', text: '正文', html: '<p>' }] }), packet({ blocks: [{ kind: 'p', text: 'api-key xxx' }] }),
    packet({ blocks: [{ kind: 'p', text: 'a'.repeat(501) }] }), packet({ blocks: Array(25).fill({ kind: 'p', text: '正文' }) }),
    packet({ blocks: Array(8).fill({ kind: 'p', text: 'a'.repeat(500) }) })]) assert.equal(normalizePublicContent(raw), null);
  const result = normalizePublicContent(packet()); assert(result); assert(Object.isFrozen(result.normalized.blocks[0]));
});
test('local content proposal pins real branded task/document and explicitly excludes all model/input authority', async () => {
  const scope = await grant(), proposal = publicContentProposal(scope, binding()); assert(proposal);
  assert.equal(proposal.requestId, token(1)); assert.equal(proposal.modelUpload, false); assert.equal(proposal.input, false);
  assert.equal(proposal.maxReads, 2); assert.equal(proposal.maxChars, 4000); assert.equal(proposal.maxTotalChars, 8000);
  assert.equal(publicContentProposal({ ...scope }, binding()), null);
  assert.equal(publicContentProposal(scope, binding({ url: 'https://elsewhere.com/' })), null);
  assert.equal(publicContentProposal(scope, binding({ generation: 41 })), null); scope.revoke();
});
test('host evidence is nonserializable, once-only, document/time-bound, untrusted and never goal/model permission', async () => {
  const scope = await grant(), capturedAtMs = Date.now(), target = binding();
  const evidence = createPublicContentEvidence(scope, target, packet(), capturedAtMs); assert(evidence);
  assert.equal(takePublicContentEvidence({ ...evidence }, { scope, binding: target }), null);
  assert(!JSON.stringify(evidence).includes('段落'));
  const result = takePublicContentEvidence(evidence, { scope, binding: target }); assert(result);
  assert.match(result.sha256, /^[a-f0-9]{64}$/); assert.equal(result.goalVerified, false); assert.equal(result.modelUpload, false);
  assert.equal(result.untrustedContent, true); assert.equal(result.coverage, 'visible-main-blocks');
  assert.equal(takePublicContentEvidence(evidence, { scope, binding: target }), null); scope.revoke();
});
test('evidence retirement rejects changed document/URL, clock reversal, expiry, revocation and release without replay', async () => {
  for (const mode of ['document', 'url', 'clock', 'expired', 'revoked', 'release']) {
    const scope = await grant(), capturedAtMs = Date.now(), target = binding();
    const evidence = createPublicContentEvidence(scope, target, packet(), capturedAtMs); assert(evidence);
    if (mode === 'revoked') scope.revoke();
    if (mode === 'release') assert(releasePublicContentEvidence(evidence));
    const fields = { scope, binding: binding(mode === 'document' ? { documentId: token(4) }
      : mode === 'url' ? { url: 'https://example.com/help' } : {}) };
    if (mode === 'clock') fields.now = () => capturedAtMs - 1;
    if (mode === 'expired') fields.now = () => capturedAtMs + 15000;
    assert.equal(takePublicContentEvidence(evidence, fields), null);
    assert.equal(takePublicContentEvidence(evidence, { scope, binding: target }), null); scope.revoke();
  }
});
test('invalid content or copied network scopes cannot mint local evidence', async () => {
  const scope = await grant(), captured = Date.now();
  assert.equal(createPublicContentEvidence({ ...scope }, binding(), packet(), captured), null);
  assert.equal(createPublicContentEvidence(scope, binding(), packet({ rawDOM: true }), captured), null);
  assert.equal(createPublicContentEvidence(scope, binding(), packet(), captured + 100000), null); scope.revoke();
});
test('UTF-8 byte budget is independently enforced even when visible character count fits', () => {
  assert.equal(normalizePublicContent(packet({ blocks: Array(8).fill({ kind: 'p', text: '鲸'.repeat(499) }) })), null);
});
