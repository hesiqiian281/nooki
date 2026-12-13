'use strict';

const { redirectHostDiagnostic } = require('./computer-web-redirect-policy');
const test = require('node:test'), assert = require('node:assert/strict');
const { classifyBingRedirect, redirectIdentity, tagDocumentRedirectReceipt, readDocumentRedirectReceipt } = require('./computer-web-redirect-policy');
const { createWebRequestAuthorizer, readWebRequestTicket, takeWebHttpTicket, issueWebRedirectTicket, allowsBingRedirects,
  issueBingDnsTicket } = require('./computer-web-request-scope');
const original = 'https://www.bing.com/search?q=public+docs', first = original + '&FORM=R1', second = original + '&FORM=R2';
const token = n => n.toString(16).padStart(48, '0');
for (const [location, expected] of [
  ['https://cn.bing.com/search?q=SECRET&token=SECRET', 'cn.bing.com'],
  ['https://login.live.com/account?secret=SECRET', 'login.live.com'],
  ['/search?q=SECRET', 'www.bing.com'],
  ['https://SECRET.evil.test/path?SECRET', 'other'],
  ['https://cn.bing.com.evil.test/', 'other'],
  ['https://127.0.0.1/', 'other'],
  ['https://xn--bcher-kva.example/', 'other'],
  ['https://xn--secret.example/', null],
  ['https://SECRET@cn.bing.com/', null],
  ['javascript:SECRET', null],
  ['file:///SECRET', null],
  ['https://cn.bing.com/\nSECRET', null],
  ['https:\\cn.bing.com', null],
  [' ' + first, null],
  ['x'.repeat(1025), null],
  [null, null],
]) test('R3v Location diagnosis exposes only finite host labels: ' + String(expected) + ' length=' + String(location?.length), () => {
  assert.equal(redirectHostDiagnostic(original, location), expected);
});
for (const location of ['/search?q=public%20docs&FORM=R1', first, '/search?FORM=R1&q=public+docs&mkt=en-US&setlang=en&cc=us',
  'https://cn.bing.com/search?q=public+docs'])
  test('R3u same-origin original-query redirect allowed: ' + location, () => {
    const result = classifyBingRedirect(original, original, location); assert.equal(result.ok, true);
    assert.equal(new URL(result.url).searchParams.get('q'), 'public docs');
  });
for (const [location, reason] of [
  ['https://www.bing.com.evil.test/search?q=public+docs', 'redirect_cross_origin'],
  ['//evil.test/search?q=public+docs', 'redirect_cross_origin'],
  ['http://www.bing.com/search?q=public+docs', 'redirect_target_denied'],
  ['https://name:secret@www.bing.com/search?q=public+docs', 'redirect_target_denied'],
  ['/login?q=public+docs', 'redirect_target_denied'],
  ['/search?q=changed', 'redirect_query_changed'],
  ['/search', 'redirect_query_changed'],
  ['/search?q=public+docs&q=public+docs', 'redirect_query_changed'],
  ['/search?q=public+docs#x', 'redirect_target_denied'],
  ['/search?q=public+docs&token=SECRET', 'redirect_target_denied'],
  ['/search?q=public+docs&FORM=R1&form=R2', 'redirect_target_denied'],
  ['/search?q=public+docs&mkt=SECRET', 'redirect_target_denied'],
  ['/search?q=public+docs&FORM=%0aSECRET', 'redirect_target_denied'],
  ['/search?q=public+docs\\evil', 'redirect_target_denied'],
  [' /search?q=public+docs', 'redirect_target_denied'],
  ['/search?q=public+docs\r\nSECRET', 'redirect_target_denied'],
  ['a'.repeat(1025), 'redirect_target_denied'],
]) test('R3u refuses unsafe or uncertain redirect without retaining target: ' + reason + ' ' + location.slice(0, 45), () => {
  assert.deepEqual(classifyBingRedirect(original, original, location), { ok: false, reason });
});
test('R3u redirect loop identity normalizes encoding, order and FORM case', () => {
  assert.equal(redirectIdentity(first), redirectIdentity('https://www.bing.com/search?form=R1&q=public%20docs'));
});
async function scopeFixture({ enabled = true, maxSteps = 10, confirm = async () => true } = {}) {
  let clock = Date.now(), proposal;
  const scope = await createWebRequestAuthorizer({ current: () => true, now: () => clock, bingRedirectsEnabled: enabled,
    confirm: async value => { proposal = value; return confirm(value); } }).authorize({ requestId: token(1), task: '搜索公开文档',
    url: 'https://www.bing.com/', search: { path: '/search', query: 'public docs' }, maxSteps,
    maxDurationSeconds: 120, expiresAtMs: clock + 120000 });
  return { scope, proposal, advance: delta => { clock += delta; } };
}
test('R3u redirects default off and can never be opted in by renderer raw fields', async () => {
  const h = await scopeFixture({ enabled: false }); assert.equal(h.proposal.redirects, false); assert.equal(allowsBingRedirects(h.scope), false);
  h.scope.claimTransport(); const root = h.scope.issue({ id: token(2), mode: 'search', url: original });
  assert.equal(takeWebHttpTicket(root, original), original); assert.equal(issueWebRedirectTicket(root, first), null); h.scope.revoke();
  const raw = { requestId: token(1), task: '搜索公开文档', url: 'https://www.bing.com/', search: { path: '/search', query: 'public docs' },
    maxSteps: 10, maxDurationSeconds: 120, expiresAtMs: Date.now() + 100000, redirects: true };
  assert.equal(await createWebRequestAuthorizer({ current: () => true, confirm: () => assert.fail('forged extra flag must not prompt') }).authorize(raw), null);
});
test('R3u child tickets require parent HTTP use and retain shared quotas, identities and one-use authority', async () => {
  const h = await scopeFixture(); assert.equal(h.proposal.redirectPolicy.maxHops, 2); assert.equal(h.proposal.redirects, true);
  h.scope.claimTransport(); const root = h.scope.issue({ id: token(2), mode: 'search', url: original });
  assert.equal(issueWebRedirectTicket(root, first), null); assert.equal(takeWebHttpTicket(root, original), original);
  const child = issueWebRedirectTicket(root, first); assert(child); assert.equal(readWebRequestTicket(child).scope, h.scope);
  assert.equal(issueWebRedirectTicket(root, second), null); // no fork/replay from one response
  assert.equal(issueWebRedirectTicket({ ...root }, second), null); assert.equal(takeWebHttpTicket({ ...child }, first), null);
  assert.equal(takeWebHttpTicket(child, second), null); assert.equal(takeWebHttpTicket(child, first), first); assert.equal(takeWebHttpTicket(child, first), null);
  assert.equal(issueWebRedirectTicket(child, 'https://www2.bing.com/search?q=public+docs'), null); // approved set only
  const last = issueWebRedirectTicket(child, second); assert(last); assert.equal(takeWebHttpTicket(last, second), second);
  assert.equal(issueWebRedirectTicket(last, original + '&FORM=R3'), null);
  assert.equal(h.scope.diagnostics().physicalRequests, 3); h.scope.revoke(); assert.equal(readWebRequestTicket(last), null);
});
test('R3u redirects cannot renew task deadline or exceed a one-request task', async () => {
  for (const expire of [false, true]) {
    const h = await scopeFixture({ maxSteps: expire ? 10 : 1 }); h.scope.claimTransport();
    const root = h.scope.issue({ id: token(2), mode: 'search', url: original }); takeWebHttpTicket(root, original);
    if (expire) h.advance(120000);
    assert.equal(issueWebRedirectTicket(root, first), null); h.scope.revoke();
  }
});
test('R3u each child has independent bounded DNS tickets but revoked scope invalidates all', async () => {
  const h = await scopeFixture(); h.scope.claimTransport(); const root = h.scope.issue({ id: token(2), mode: 'search', url: original });
  takeWebHttpTicket(root, original); const child = issueWebRedirectTicket(root, first), signal = new AbortController().signal;
  const args = { deadlineMs: Date.now() + 1000, signal };
  assert(issueBingDnsTicket(root, args)); assert(issueBingDnsTicket(root, args)); assert.equal(issueBingDnsTicket(root, args), null);
  assert(issueBingDnsTicket(child, args)); assert(issueBingDnsTicket(child, args)); assert.equal(issueBingDnsTicket(child, args), null);
  h.scope.revoke(); assert.equal(issueBingDnsTicket(child, args), null);
});
test('R3u document retrieval receipt is private, valid only for exact safe query chain', () => {
  const target = tagDocumentRedirectReceipt(Object.freeze({}), { originalURL: original, fetchedURL: first, redirectCount: 1 });
  assert.equal(readDocumentRedirectReceipt(target).fetchedURL, first);
  assert.equal(readDocumentRedirectReceipt({ ...target }), null);
  assert.equal(readDocumentRedirectReceipt({ redirectCount: 1, fetchedURL: first }), null);
  assert.equal(readDocumentRedirectReceipt(tagDocumentRedirectReceipt({}, { originalURL: original, fetchedURL: 'https://evil.test/', redirectCount: 1 })), null);
});
