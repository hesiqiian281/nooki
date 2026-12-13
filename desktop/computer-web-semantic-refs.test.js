'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm');
const { createSemanticReferenceStore, semanticDescriptor, bindingKey, MAX_ELEMENTS, TTL_MS } = require('./computer-web-semantic-refs');
const { collectSemanticElements, readSemanticElement, describeElement } = require('./computer-web-semantic-reader');
function fixture() {
  let time = 1000;
  const binding = { pageId: 'a'.repeat(48), documentId: 'b'.repeat(48), generation: 0, url: 'https://example.com/' };
  const handle = {}, descriptor = { kind: 'link', label: '帮助中心', href: 'https://example.com/help', visible: true, disabled: false, sensitive: false };
  const store = createSemanticReferenceStore({ readBinding: async () => ({ ...binding }), readElement: async () => ({ ...descriptor }), now: () => time });
  return { binding, handle, descriptor, store, rows: [{ handle }], advance: value => { time = value; } };
}
test('R3a semantic output is bounded metadata with opaque snapshot; no native handle, href/value or action authority', async () => {
  const h = fixture(), result = await h.store.observe(h.rows);
  assert.equal(result.ok, true); assert.equal(result.observationOnly, true); assert.equal(result.goalVerified, false);
  assert.equal(result.elements[0].name, '帮助中心'); assert.equal(result.elements[0].actionAvailable, false);
  assert.doesNotMatch(JSON.stringify(result), /href|value|handle|https:/);
  const privateRef = await h.store.consume({ snapshotRef: result.snapshotRef, ref: 1 });
  assert.equal(privateRef.handle, h.handle); assert.equal(privateRef.authority, 'none');
  assert.equal(await h.store.consume({ snapshotRef: result.snapshotRef, ref: 1 }), null);
  assert.equal(h.store.diagnostics().retainedHandles, 0);
});
test('R3a page/document/generation/URL changes or expiration revoke old semantic references', async () => {
  for (const change of ['pageId', 'documentId', 'generation', 'url', 'expiry']) {
    const h = fixture(), result = await h.store.observe(h.rows);
    assert.equal(result.elements.length, 1);
    if (change === 'expiry') h.advance(1000 + TTL_MS);
    else if (change === 'generation') h.binding.generation++;
    else h.binding[change] = change === 'url' ? 'https://example.com/new' : 'c'.repeat(48);
    assert.equal(await h.store.consume({ snapshotRef: result.snapshotRef, ref: 1 }), null);
  }
});
test('R3a moved/hidden/disabled/relabelled/replaced link target cannot reuse old ref', async () => {
  for (const patch of [{ visible: false }, { disabled: true }, { sensitive: true }, { label: '发送' },
    { label: '另一个链接' }, { href: 'https://example.com/another' }, { href: 'https://other.example/' }]) {
    const h = fixture(), result = await h.store.observe(h.rows);
    assert.equal(result.elements.length, 1); Object.assign(h.descriptor, patch);
    assert.equal(await h.store.consume({ snapshotRef: result.snapshotRef, ref: 1 }), null);
  }
});
test('R3a dangerous labels, cross-origin/query/file URLs and raw input values are not emitted', async () => {
  const h = fixture();
  for (const patch of [{ label: '密码登录' }, { label: '保存' }, { label: '删除' }, { label: '付款' },
    { href: 'https://other.example/' }, { href: 'file:///C:/data' }, { href: 'https://example.com/?token=x' },
    { value: 'secret' }, { label: 'x'.repeat(121) }, { label: '<label>\n' }]) {
    assert.equal(semanticDescriptor({ ...h.descriptor, ...patch }, h.binding.url), null);
  }
  assert.equal(semanticDescriptor(h.descriptor, 'invalid'), null);
  const result = await h.store.observe(h.rows); assert.equal(result.elements.length, 1);
});
test('R3a role searchbox is metadata only, not form submit/save/send permission', async () => {
  const h = fixture(); Object.assign(h.descriptor, { kind: 'searchbox', label: '站内搜索', href: '' });
  const result = await h.store.observe(h.rows), ref = await h.store.consume({ snapshotRef: result.snapshotRef, ref: 1 });
  assert.equal(result.elements[0].actionAvailable, false); assert.equal(ref.kind, 'searchbox'); assert.equal(ref.authority, 'none');
});
test('R3a duplicate visible names are marked ambiguous and refused before handle use', async () => {
  const h = fixture(), result = await h.store.observe([{ handle: {} }, { handle: {} }]);
  assert.equal(result.elements.length, 2); assert.equal(result.elements.every(row => row.ambiguous), true);
  assert.equal(await h.store.consume({ snapshotRef: result.snapshotRef, ref: 1 }), null);
});
test('R3a strict ref fields, namespace, numeric bounds and cloned metadata cannot replace private handles', async () => {
  const h = fixture(), result = await h.store.observe(h.rows);
  for (const fields of [{ snapshotRef: result.snapshotRef, ref: 1, approved: true }, { snapshotRef: 'c'.repeat(48), ref: 1 },
    { snapshotRef: result.snapshotRef, ref: '1' }, { snapshotRef: result.snapshotRef, ref: 0 }, { ...result.elements[0] }])
    assert.equal(await h.store.consume(fields), null);
  assert.ok(await h.store.consume({ snapshotRef: result.snapshotRef, ref: 1 }));
});
test('R3a every new observation or explicit clear invalidates previous snapshot and does not retain histories', async () => {
  const h = fixture();
  const first = await h.store.observe(h.rows), next = await h.store.observe(h.rows);
  assert.notEqual(first.snapshotRef, next.snapshotRef);
  assert.equal(await h.store.consume({ snapshotRef: first.snapshotRef, ref: 1 }), null);
  h.store.clear(); assert.equal(await h.store.consume({ snapshotRef: next.snapshotRef, ref: 1 }), null);
  assert.equal(h.store.diagnostics().snapshots, 0);
});
test('R3a unknown/truncated/duplicate-handle scans never issue partial usable references', async () => {
  const h = fixture();
  for (const rows of [null, [{ handle: h.handle, value: 'x' }], Array.from({ length: MAX_ELEMENTS + 1 }, () => ({ handle: {} })),
    [{ handle: h.handle }, { handle: h.handle }]]) {
    assert.equal((await h.store.observe(rows)).ok, false); assert.equal(h.store.diagnostics().retainedHandles, 0);
  }
});
test('R3a clear during pending metadata read discards late snapshot, no successor contamination', async () => {
  let resolve;
  const pending = new Promise(done => { resolve = done; }), h = fixture();
  const store = createSemanticReferenceStore({ readBinding: async () => ({ ...h.binding }), readElement: () => pending });
  const observing = store.observe(h.rows); await new Promise(done => setImmediate(done));
  assert.equal((await store.observe(h.rows)).code, 'busy'); store.clear(); resolve(h.descriptor);
  assert.equal((await observing).code, 'document_changed'); assert.equal(store.diagnostics().snapshots, 0);
});
test('R3a single-flight ref consumption burns before async revalidation', async () => {
  const h = fixture(), result = await h.store.observe(h.rows), args = { snapshotRef: result.snapshotRef, ref: 1 };
  const [first, second] = await Promise.all([h.store.consume(args), h.store.consume(args)]);
  assert.ok(first); assert.equal(second, null);
});
test('R3a binding rejects unknown fields/protocols/unsafe numbers and fake document identity', () => {
  const h = fixture(); assert.ok(bindingKey(h.binding));
  for (const patch of [{ approved: true }, { pageId: '' }, { documentId: true }, { generation: -1 },
    { generation: NaN }, { url: 'http://example.com/' },
    { pageId: { toString: () => 'a'.repeat(48) } }]) assert.equal(bindingKey({ ...h.binding, ...patch }), null);
});
function pageFixture(count = 2) {
  const handles = [], calls = []; let sensitive = false, frameCount = 1, closed = false;
  const locator = { count: async () => count, nth: index => ({ elementHandle: async () => {
    const handle = { index, dispose: async () => calls.push(['dispose', index]) }; handles.push(handle); return handle;
  } }) };
  const page = { isClosed: () => closed, frames: () => Array(frameCount).fill({}),
    evaluate: async fn => { calls.push(['fixed-evaluate', fn.name]); return sensitive; },
    locator: selector => { calls.push(['fixed-selector', selector]); return locator; } };
  return { page, handles, calls, setSensitive: value => { sensitive = value; }, setFrames: value => { frameCount = value; }, setClosed: () => { closed = true; } };
}
test('R3a collector allocates at most 60 handles, owns release and never accepts model selectors/source', async () => {
  const h = pageFixture(), scan = await collectSemanticElements(h.page);
  assert.equal(scan.ok, true); assert.equal(scan.rows.length, 2);
  assert.equal(h.calls.filter(row => row[0] === 'fixed-selector')[0][1], 'a[href],input[type=search],input[role=searchbox]');
  assert.equal(h.calls.filter(row => row[0] === 'fixed-evaluate').every(row => row[1] === 'hasSensitiveDocument'), true);
  await scan.release(); await scan.release(); assert.equal(h.calls.filter(row => row[0] === 'dispose').length, 2);
});
test('R3a truncated/iframe/secret/closed pages are refused before handle allocation', async () => {
  for (const mode of ['truncated', 'frame', 'sensitive', 'closed']) {
    const h = pageFixture(mode === 'truncated' ? MAX_ELEMENTS + 1 : 2);
    if (mode === 'frame') h.setFrames(2);
    if (mode === 'sensitive') h.setSensitive(true);
    if (mode === 'closed') h.setClosed();
    const result = await collectSemanticElements(h.page);
    assert.equal(result.ok, false); assert.equal(h.handles.length, 0);
  }
});
test('R3a partially failed collector disposes previously owned handles before returning', async () => {
  const h = pageFixture(); const original = h.page.locator;
  h.page.locator = selector => { const locator = original(selector), originalNth = locator.nth;
    locator.nth = index => index ? { elementHandle: async () => null } : originalNth(index); return locator; };
  const result = await collectSemanticElements(h.page);
  assert.equal(result.ok, false); assert.equal(h.calls.filter(row => row[0] === 'dispose').length, 1);
});

test('R3a sensitive document discovered after collection releases all allocated handles', async () => {
  const h = pageFixture(); let reads = 0;
  h.page.evaluate = async () => ++reads > 1;
  const result = await collectSemanticElements(h.page);
  assert.equal(result.ok, false); assert.equal(h.handles.length, 2);
  assert.equal(h.calls.filter(row => row[0] === 'dispose').length, 2);
});

test('R3a scan owner can release remote handles after store clear; store is not a native lease manager', async () => {
  const h = fixture(), p = pageFixture(), scan = await collectSemanticElements(p.page);
  await h.store.observe(scan.rows); h.store.clear();
  assert.equal(h.store.diagnostics().retainedHandles, 0);
  assert.equal(p.calls.filter(row => row[0] === 'dispose').length, 0);
  await scan.release(); await scan.release();
  assert.equal(p.calls.filter(row => row[0] === 'dispose').length, 2);
});
test('R3a fixed DOM descriptor never reads field value and refuses disabled/sensitive/hidden data', async () => {
  const attrs = { 'aria-label': '站内搜索' }, element = { tagName: 'INPUT', type: 'search', disabled: false, isConnected: true,
    getBoundingClientRect: () => ({ width: 100, height: 20, left: 0, top: 0, right: 100, bottom: 20 }),
    getAttribute: key => attrs[key] || '', closest: () => null,
    get value() { throw Error('must never read a value'); } };
  const context = vm.createContext({ getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
    innerWidth: 1024, innerHeight: 720, element });
  const descriptor = vm.runInContext('(' + describeElement.toString() + ')(element)', context);
  assert.equal(descriptor.label, '站内搜索'); assert.equal(descriptor.visible, true); assert.equal(descriptor.sensitive, false);
  const handle = { evaluate: async fn => { assert.equal(fn, describeElement); return descriptor; } };
  assert.equal(await readSemanticElement(handle), descriptor);
  attrs.autocomplete = 'one-time-code'; assert.equal(vm.runInContext('(' + describeElement.toString() + ')(element)', context).sensitive, true);
  element.isConnected = false; assert.equal(vm.runInContext('(' + describeElement.toString() + ')(element)', context).visible, false);
});
test('R3a many replacement scans keep one snapshot, limited handles and no model transcript', async () => {
  const h = fixture();
  for (let index = 0; index < 1000; index++) await h.store.observe(h.rows);
  assert.equal(h.store.diagnostics().snapshots, 1); assert.equal(h.store.diagnostics().retainedHandles, 1);
  h.store.clear(); assert.equal(h.store.diagnostics().retainedHandles, 0);
});
