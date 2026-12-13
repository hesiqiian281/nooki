'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const crypto = require('node:crypto');
const { installOwnedDraftUI } = require('../ui/computer-owned-draft-ui');
const ref = n => n.toString(16).padStart(48, '0');
const deferred = () => { let resolve; return { promise: new Promise(r => { resolve = r; }), resolve }; };
function harness() {
  const elements = new Map(), calls = [], timers = new Map(); let clock = 1000, next = 0, listener, unsubscribed = false, busy = false;
  const element = id => {
    if (!elements.has(id)) {
      const events = new Map(); elements.set(id, { value: '', textContent: '', disabled: false, open: false,
        addEventListener: (name, fn) => events.set(name, fn), fire: name => events.get(name)?.() });
    }
    return elements.get(id);
  };
  element('owned-draft-max-steps').value = '10'; element('owned-draft-max-seconds').value = '120';
  const snapshot = (text = '', version = 0) => ({ ok: true, active: true, expiresAtMs: 121000,
    draft: { kind: 'app-owned-text', draftRef: ref(1), version, text } });
  const review = (text = '完整正文🐳<script>text</script>', version = 1) => ({ ok: true, saved: false,
    path: 'D:\\synthetic-only\\新文稿.txt', saveRef: ref(50), expiresAtMs: 61000,
    draft: { ...snapshot(text, version).draft, textSha256: crypto.createHash('sha256').update(text).digest('hex'), utf8Bytes: Buffer.byteLength(text) } });
  const hooks = { start: () => snapshot(), edit: raw => ({ ok: true, draft: { draftRef: raw.draftRef, version: raw.expectedVersion + 1 } }),
    preview: () => snapshot('main content', 2), state: () => ({ ok: true, active: true }), end: () => ({ ok: true }) };
  hooks.select = () => review(); hooks.check = () => ({ ok: true, status: 'checked', saved: false }); hooks.discard = () => ({ ok: true });
  hooks.selectWrite = () => ({ ...review(), mode: 'write' });
  hooks.saveFile = () => ({ ok: true, status: 'saved', saved: true, textSha256: review().draft.textSha256, utf8Bytes: review().draft.utf8Bytes });
  const api = { startOwnedDraft: async raw => { calls.push(['start', raw]); return hooks.start(raw); },
    editOwnedDraft: async raw => { calls.push(['edit', raw]); return hooks.edit(raw); },
    previewOwnedDraft: async raw => { calls.push(['preview', raw]); return hooks.preview(raw); },
    ownedDraftState: async () => { calls.push(['state']); return hooks.state(); },
    endOwnedDraft: async raw => { calls.push(['end', raw]); return hooks.end(raw); },
    selectOwnedDraftSave: async raw => { calls.push(['select', raw]); return hooks.select(raw); },
    confirmOwnedDraftCheck: async raw => { calls.push(['check', raw]); return hooks.check(raw); },
    discardOwnedDraftCheck: async raw => { calls.push(['discard', raw]); return hooks.discard(raw); },
    selectOwnedDraftWrite: async raw => { calls.push(['selectWrite', raw]); return hooks.selectWrite(raw); },
    saveOwnedDraftFile: async raw => { calls.push(['saveFile', raw]); return hooks.saveFile(raw); },
    onOwnedDraftState: fn => { listener = fn; return () => { unsubscribed = true; }; } };
  const ui = installOwnedDraftUI({ api, element, busy: () => busy, now: () => clock, requestId: () => ref(++next + 20),
    setTimer: (fn, ms) => { const id = ++next; timers.set(id, { fn, at: clock + ms }); return id; }, clearTimer: id => timers.delete(id) });
  return { ui, element, hooks, api, calls, timers, snapshot, review, start: () => element('owned-draft-start').fire('click'),
    input(text) { element('owned-draft-text').value = text; element('owned-draft-text').fire('input'); },
    apply: () => element('owned-draft-apply').fire('click'), reload: () => element('owned-draft-reload').fire('click'),
    end: () => element('owned-draft-end').fire('click'), notify: state => listener(state), busy: () => { busy = true; },
    async advance(at) { clock = at; for (const [id, row] of [...timers]) if (row.at <= at && timers.has(id)) { timers.delete(id); await row.fn(); } },
    unsubscribed: () => unsubscribed, close: () => ui.dispose() };
}

async function writeReview(h) {
  const text = '完整正文🐳<script>text</script>';
  await h.start(); h.input(text); await h.apply();
  await h.element('owned-draft-save-file').fire('click');
  return text;
}
test('A5 UI distinct model entry uses task/limits once; generation refs only, preview plain text and no automatic save', async t => {
  const h = harness(); t.after(h.close); const modelCalls = [];
  h.element('owned-draft-task').value = '合成写稿任务';
  h.api.startOwnedModelDraft = async raw => { modelCalls.push(['start', raw]); return { ...h.snapshot(), mode: 'model' }; };
  h.api.generateOwnedDraft = async raw => { modelCalls.push(['generate', raw]); return { ok: true, status: 'completed', settling: false }; };
  h.hooks.preview = () => ({ ...h.snapshot('<script>生成正文</script>', 1), mode: 'model', modelSettling: false });
  await h.element('owned-draft-start-model').fire('click');
  assert.deepEqual(modelCalls, [['start', { maxSteps: 10, maxDurationSeconds: 120, task: '合成写稿任务' }], ['generate', { draftRef: ref(1) }]]);
  assert.equal(h.element('owned-draft-text').value, '<script>生成正文</script>');
  assert.match(h.element('owned-draft-message').textContent, /生成完成/);
  assert.equal(h.calls.some(c => ['selectWrite', 'saveFile', 'check'].includes(c[0])), false);
});

test('A5 UI dirty input immediately stops model; late preview cannot overwrite even when user restores baseline', async t => {
  const h = harness(); t.after(h.close); const generated = deferred(), preview = deferred(), calls = [];
  h.element('owned-draft-task').value = '合成任务';
  h.api.startOwnedModelDraft = async () => ({ ...h.snapshot(), mode: 'model' });
  h.api.generateOwnedDraft = async () => generated.promise;
  h.api.stopOwnedDraftGeneration = async raw => { calls.push(raw); return { ok: true, settling: true }; };
  h.hooks.preview = async () => preview.promise;
  h.hooks.state = () => ({ ok: true, active: true, modelSettling: true });
  const pending = h.element('owned-draft-start-model').fire('click');
  await new Promise(r => setImmediate(r));
  const polling = h.advance(2000); await new Promise(r => setImmediate(r));
  h.input('人工输入'); h.input('');
  assert.deepEqual(calls[0], { draftRef: ref(1) });
  preview.resolve({ ...h.snapshot('迟到生成正文', 1), modelSettling: true }); await polling;
  generated.resolve({ ok: false, status: 'cancelled', settling: true }); await pending;
  assert.equal(h.element('owned-draft-text').value, '');
  assert.equal(h.element('owned-draft-save-file').disabled, true);
  assert.match(h.element('owned-draft-message').textContent, /保留未应用输入/);
});

test('A5 UI explicit stop retains draft and generation connection failure preserves user input without retry', async t => {
  const h = harness(); t.after(h.close); const generated = deferred(), stops = [];
  h.element('owned-draft-task').value = '合成任务';
  h.api.startOwnedModelDraft = async () => ({ ...h.snapshot(), mode: 'model' });
  h.api.generateOwnedDraft = async () => { await generated.promise; throw Error('private body'); };
  h.api.stopOwnedDraftGeneration = async raw => { stops.push(raw); return { ok: true, settling: true }; };
  const pending = h.element('owned-draft-start-model').fire('click'); await new Promise(r => setImmediate(r));
  h.input('需要保留'); await h.element('owned-draft-stop-model').fire('click');
  generated.resolve(); await pending;
  assert.equal(h.element('owned-draft-text').value, '需要保留'); assert.equal(h.ui.active, true);
  assert.match(h.element('owned-draft-message').textContent, /生成连接中断/);
  assert.doesNotMatch(h.element('owned-draft-message').textContent, /private body/);
  assert.ok(stops.length > 0); assert.equal(h.element('owned-draft-save-file').disabled, true);
});

test('A4b WRITE UI shows complete inert review, explicit write/temporary-file warning, unchecked consent and refs-only request', async t => {
  const h = harness(); t.after(h.close); const text = await writeReview(h);
  assert.equal(h.element('owned-draft-check-text').value, text); assert.equal(h.element('owned-draft-check-ack').checked, false);
  assert.match(h.element('owned-draft-check-meta').textContent, /将保存新文本.*明文临时稿/);
  assert.match(h.element('owned-draft-ack-text').textContent, /真实写盘确认/);
  await h.element('owned-draft-confirm-check').fire('click'); assert.equal(h.calls.some(c => c[0] === 'saveFile'), false);
  h.element('owned-draft-check-ack').checked = true; await h.element('owned-draft-confirm-check').fire('click');
  assert.deepEqual(h.calls.find(c => c[0] === 'saveFile')[1], { draftRef: ref(1), saveRef: ref(50), expectedVersion: 1 });
  assert.equal(h.calls.some(c => c[0] === 'check'), false); assert.match(h.element('owned-draft-message').textContent, /已保存并回读/);
  assert.equal(h.element('owned-draft-save-file').disabled, true); assert.equal(h.element('owned-draft-check-text').value, '');
  await h.end(); assert.match(h.element('owned-draft-message').textContent, /已保存文件仍保留/);
});
test('A4b WRITE choice refuses dirty input, wrong mode or absent write API; CHECK never saves', async t => {
  const h = harness(); t.after(h.close); await h.start(); h.input('dirty'); await h.element('owned-draft-save-file').fire('click');
  assert.equal(h.calls.some(c => c[0] === 'selectWrite'), false); await h.apply();
  h.hooks.selectWrite = () => h.review('dirty'); await h.element('owned-draft-save-file').fire('click');
  assert.equal(h.element('owned-draft-check').hidden, true); assert.equal(h.calls.some(c => c[0] === 'saveFile'), false);
  await h.end(); await reviewing(h); h.element('owned-draft-check-ack').checked = true; await h.element('owned-draft-confirm-check').fire('click');
  assert.equal(h.calls.some(c => c[0] === 'saveFile'), false);
});
test('A4b saved hash/bytes/status mismatch and disconnected write stay uncertain; polling cannot unlock retry', async t => {
  for (const mode of ['hash', 'bytes', 'checked', 'error', 'uncertain']) {
    const h = harness(); t.after(h.close); await writeReview(h);
    h.hooks.saveFile = () => { if (mode === 'error') throw Error('offline');
      return { ok: true, status: mode === 'checked' ? 'checked' : mode === 'uncertain' ? 'uncertain' : 'saved', saved: true,
        textSha256: mode === 'hash' ? 'f'.repeat(64) : h.review().draft.textSha256, utf8Bytes: mode === 'bytes' ? 1 : h.review().draft.utf8Bytes }; };
    h.element('owned-draft-check-ack').checked = true; await h.element('owned-draft-confirm-check').fire('click');
    assert.match(h.element('owned-draft-message').textContent, /结果不确定.*明文临时稿/);
    assert.equal(h.element('owned-draft-save-file').disabled, true); await h.advance(2000);
    assert.equal(h.element('owned-draft-text').disabled, true);
    assert.equal(h.element('owned-draft-apply').disabled, true); assert.equal(h.element('owned-draft-reload').disabled, true);
    const previous = h.calls.length; await h.apply(); await h.reload(); assert.equal(h.calls.length, previous);
    assert.equal(h.element('owned-draft-save-file').disabled, true); await h.element('owned-draft-save-file').fire('click');
    assert.equal(h.calls.filter(c => c[0] === 'saveFile').length, 1);
  }
});
test('A4b confirmed rejection does not pretend a save, cannot retry within task', async t => {
  const h = harness(); t.after(h.close); await writeReview(h); h.hooks.saveFile = () => ({ ok: false, status: 'rejected', saved: false });
  h.element('owned-draft-check-ack').checked = true; await h.element('owned-draft-confirm-check').fire('click');
  assert.match(h.element('owned-draft-message').textContent, /没有启动写入/); assert.equal(h.element('owned-draft-save-file').disabled, true);
  await h.element('owned-draft-save-file').fire('click'); assert.equal(h.calls.filter(c => c[0] === 'selectWrite').length, 1);
});
test('A4b stop/main-close/typing during write discards late success and preserves uncertainty without lost input', async t => {
  for (const mode of ['end', 'main', 'input']) {
    const h = harness(); t.after(h.close); await writeReview(h); const wait = deferred(); h.hooks.saveFile = () => wait.promise;
    h.element('owned-draft-check-ack').checked = true; const saving = h.element('owned-draft-confirm-check').fire('click');
    if (mode === 'end') await h.end(); if (mode === 'main') h.notify({ active: false, saveStatus: 'uncertain' }); if (mode === 'input') h.input('new input');
    wait.resolve({ ok: true, status: 'saved', saved: true, textSha256: h.review().draft.textSha256, utf8Bytes: h.review().draft.utf8Bytes }); await saving;
    assert.match(h.element('owned-draft-message').textContent, /结果不确定/); assert.equal(h.element('owned-draft-check-text').value, '');
    if (mode === 'input') assert.equal(h.element('owned-draft-text').value, 'new input');
  }
});
test('A4b WRITE expiry/reselection/edit-restore revokes old candidate and ack, never automatically writes', async t => {
  for (const mode of ['expiry', 'edit', 'reselect']) {
    const h = harness(); t.after(h.close); await writeReview(h); h.element('owned-draft-check-ack').checked = true;
    if (mode === 'expiry') await h.advance(61000);
    if (mode === 'edit') { const original = h.element('owned-draft-text').value; h.input('other'); h.input(original); }
    if (mode === 'reselect') await h.element('owned-draft-save-file').fire('click');
    assert.equal(h.element('owned-draft-check-ack').checked, false); await h.element('owned-draft-confirm-check').fire('click');
    assert.equal(h.calls.some(c => c[0] === 'saveFile'), false);
  }
});
test('A2 local draft UI is idle by default; validates range and respects other task before native start', async t => {
  const h = harness(); t.after(h.close); assert.equal(h.element('owned-draft-text').disabled, true);
  for (const value of ['0', '601', '1.1', 'no']) { h.element('owned-draft-max-seconds').value = value; await h.start(); }
  assert.equal(h.calls.length, 0); h.element('owned-draft-max-seconds').value = '120'; h.busy(); await h.start(); assert.equal(h.calls.length, 0);
});

async function reviewing(h, text = '完整正文🐳<script>text</script>') {
  await h.start(); h.input(text); await h.apply(); h.hooks.select = () => h.review(text);
  await h.element('owned-draft-select-save').fire('click');
}
test('A3b complete readonly review is inert text, unchecked by default, precise metadata and no path/body in confirmation request', async t => {
  const h = harness(); t.after(h.close); const text = '完整正文🐳<script>text</script>'; await reviewing(h, text);
  assert.equal(h.element('owned-draft-check').hidden, false); assert.equal(h.element('owned-draft-check-text').value, text);
  assert.equal(h.element('owned-draft-check-ack').checked, false); assert.equal(h.element('owned-draft-confirm-check').disabled, true);
  assert.deepEqual(h.calls.find(r => r[0] === 'select')[1], { draftRef: ref(1), expectedVersion: 1 });
  assert.match(h.element('owned-draft-check-meta').textContent, /新文稿\.txt.*\n版本 1/);
  await h.element('owned-draft-confirm-check').fire('click'); assert.equal(h.calls.some(r => r[0] === 'check'), false);
  h.element('owned-draft-check-ack').checked = true; h.element('owned-draft-check-ack').fire('change');
  await h.element('owned-draft-confirm-check').fire('click');
  assert.deepEqual(h.calls.find(r => r[0] === 'check')[1], { draftRef: ref(1), saveRef: ref(50), expectedVersion: 1 });
  assert.match(h.element('owned-draft-message').textContent, /检查通过.*没有保存任何文件/);
  assert.equal(h.element('owned-draft-check-text').value, ''); assert.equal(h.element('owned-draft-select-save').disabled, true);
});
test('A3b unapplied input prevents choosing position; editing then restoring local input revokes previous review once', async t => {
  const h = harness(); t.after(h.close); await h.start(); h.input('dirty');
  assert.equal(h.element('owned-draft-select-save').disabled, true); await h.element('owned-draft-select-save').fire('click');
  assert.equal(h.calls.some(r => r[0] === 'select'), false); await h.end();
  await reviewing(h); const previous = h.element('owned-draft-text').value;
  h.input('new'); h.input(previous);
  assert.equal(h.calls.filter(r => r[0] === 'discard').length, 1); assert.equal(h.element('owned-draft-check').hidden, true);
  assert.equal(h.element('owned-draft-check-text').value, ''); await h.element('owned-draft-confirm-check').fire('click');
  assert.equal(h.calls.some(r => r[0] === 'check'), false);
});
test('A3b ignored picker response cannot restore review after input or main termination', async t => {
  for (const mode of ['input', 'end']) {
    const h = harness(); t.after(h.close); await h.start(); h.input('draft'); await h.apply();
    const wait = deferred(); h.hooks.select = () => wait.promise;
    const p = h.element('owned-draft-select-save').fire('click');
    if (mode === 'input') h.input('new input'); else h.notify({ active: false });
    wait.resolve(h.review('draft')); await p;
    assert.equal(h.element('owned-draft-check').hidden, true); assert.equal(h.element('owned-draft-check-text').value, '');
    if (mode === 'input') { assert.equal(h.element('owned-draft-text').value, 'new input'); assert.equal(h.calls.filter(r => r[0] === 'discard').length, 1); }
  }
});
test('A3b candidate expiry/state revocation clears full readonly body without polling preview', async t => {
  for (const mode of ['expiry', 'state']) {
    const h = harness(); t.after(h.close); await reviewing(h);
    if (mode === 'state') h.hooks.state = () => ({ ok: true, active: true, saveState: 'invalid', saveAvailable: false });
    await h.advance(mode === 'expiry' ? 61000 : 2000);
    assert.equal(h.element('owned-draft-check-text').value, ''); assert.equal(h.element('owned-draft-check').hidden, true);
    assert.equal(h.calls.some(r => r[0] === 'preview'), false);
  }
});
test('A3b declined/failed confirmation is not automatically repeated; check status cannot masquerade as saved', async t => {
  for (const response of [{ ok: false }, { ok: true, status: 'checked', saved: true }]) {
    const h = harness(); t.after(h.close); await reviewing(h); h.hooks.check = () => response;
    h.element('owned-draft-check-ack').checked = true; await h.element('owned-draft-confirm-check').fire('click');
    assert.match(h.element('owned-draft-message').textContent, /没有保存文件/);
    await h.element('owned-draft-confirm-check').fire('click'); assert.equal(h.calls.filter(r => r[0] === 'check').length, 1);
    assert.equal(h.element('owned-draft-check-text').value, '');
  }
});
test('A3b cancel/end/late confirmation cannot restore full review or checked state', async t => {
  for (const mode of ['discard', 'end']) {
    const h = harness(); t.after(h.close); await reviewing(h); const wait = deferred(); h.hooks.check = () => wait.promise;
    h.element('owned-draft-check-ack').checked = true; const p = h.element('owned-draft-confirm-check').fire('click');
    if (mode === 'discard') await h.element('owned-draft-discard-check').fire('click'); else await h.end();
    wait.resolve({ ok: true, status: 'checked', saved: false }); await p;
    assert.equal(h.element('owned-draft-check-text').value, ''); assert.doesNotMatch(h.element('owned-draft-message').textContent, /检查通过/);
  }
});
test('A3b selection and confirmation connection failures remain explicit and never automatically retry', async t => {
  for (const mode of ['select', 'check']) {
    const h = harness(); t.after(h.close);
    if (mode === 'select') {
      await h.start(); h.hooks.select = () => { throw Error('offline'); }; await h.element('owned-draft-select-save').fire('click');
    } else {
      await reviewing(h); h.hooks.check = () => { throw Error('offline'); };
      h.element('owned-draft-check-ack').checked = true; await h.element('owned-draft-confirm-check').fire('click');
    }
    assert.match(h.element('owned-draft-message').textContent, /中断|不确定/); assert.equal(h.calls.filter(r => r[0] === mode).length, 1);
    assert.equal(h.element('owned-draft-check-text').value, '');
  }
});
test('A3b malformed/truncated/expired review never displays as a confirmed complete snapshot', async t => {
  for (const patch of [{ expiresAtMs: 1000 }, { expiresAtMs: 122000 }, { saveRef: 'bad' }, { saved: true }, { path: null }]) {
    const h = harness(); t.after(h.close); await h.start(); h.input('draft'); await h.apply(); h.hooks.select = () => ({ ...h.review('draft'), ...patch });
    await h.element('owned-draft-select-save').fire('click'); assert.equal(h.element('owned-draft-check').hidden, true);
  }
  const h = harness(); t.after(h.close); await h.start(); h.input('complete body'); await h.apply(); h.hooks.select = () => h.review('truncated');
  await h.element('owned-draft-select-save').fire('click'); assert.equal(h.element('owned-draft-check').hidden, true);
});
test('A3b readonly review has accessible label and ordinary bounded layout; no floating modal or HTML sink', () => {
  const html = fs.readFileSync(require.resolve('../ui/index.html'), 'utf8');
  assert.match(html, /id="owned-draft-check-text"[^>]*readonly/); assert.match(html, /for="owned-draft-check-text"/);
  assert.ok(html.indexOf('id="owned-draft-check"') < html.indexOf('id="message-list"'));
  const css = fs.readFileSync(require.resolve('../ui/computer-owned-draft.css'), 'utf8'); assert.doesNotMatch(css, /position:\s*(absolute|fixed)|z-index/);
  assert.match(css, /owned-draft-check\[hidden\].*display:none/);
});
test('A2 creates explicit local blank preview, shows remaining time and never sends chat body or paths', async t => {
  const h = harness(); t.after(h.close); await h.start();
  assert.deepEqual(h.calls, [['start', { maxSteps: 10, maxDurationSeconds: 120 }]]);
  assert.equal(h.ui.active, true); assert.equal(h.element('owned-draft-panel').open, true);
  assert.equal(h.element('owned-draft-text').value, ''); assert.equal(h.element('owned-draft-text').disabled, false);
  assert.match(h.element('owned-draft-summary').textContent, /120 秒.*未保存/);
  assert.equal(h.element('owned-draft-start').disabled, true); assert.equal(h.element('owned-draft-apply').disabled, true);
});
test('A2 user explicit apply uses current version, retains HTML as textarea text and no auto-apply on input', async t => {
  const h = harness(); t.after(h.close); await h.start(); h.input('<img src=x onerror=alert(1)>🐳');
  assert.equal(h.calls.length, 1); assert.equal(h.element('owned-draft-apply').disabled, false);
  await h.apply(); const request = h.calls.at(-1)[1];
  assert.deepEqual(Object.keys(request).sort(), ['draftRef', 'expectedVersion', 'requestId', 'text']);
  assert.equal(request.expectedVersion, 0); assert.equal(request.text, '<img src=x onerror=alert(1)>🐳');
  assert.match(request.requestId, /^[a-f0-9]{48}$/); assert.equal(h.element('owned-draft-apply').disabled, true);
  h.input('next'); await h.apply(); assert.equal(h.calls.at(-1)[1].expectedVersion, 1);
});
test('A2 ongoing human typing survives asynchronous application; prior submit alone updates baseline', async t => {
  const h = harness(); t.after(h.close); await h.start(); const wait = deferred(); h.hooks.edit = () => wait.promise;
  h.input('first'); const saving = h.apply(); h.input('second');
  wait.resolve({ ok: true, draft: { draftRef: ref(1), version: 1 } }); await saving;
  assert.equal(h.element('owned-draft-text').value, 'second'); assert.equal(h.element('owned-draft-apply').disabled, false);
  assert.match(h.element('owned-draft-message').textContent, /仍未应用/);
});
test('A2 version conflict and edit limits retain input and never retry/reload automatically', async t => {
  for (const status of ['conflict', 'denied']) {
    const h = harness(); t.after(h.close); await h.start(); h.hooks.edit = () => ({ ok: false, status });
    h.input('do not lose'); await h.apply();
    assert.equal(h.element('owned-draft-text').value, 'do not lose'); assert.equal(h.calls.filter(row => row[0] === 'edit').length, 1);
    assert.equal(h.calls.filter(row => row[0] === 'preview').length, 0);
    assert.match(h.element('owned-draft-message').textContent, /保留/);
  }
});
test('A2 reload is an explicit replacement, not an edit or automatic conflict resolver', async t => {
  const h = harness(); t.after(h.close); await h.start(); h.input('local change'); await h.reload();
  assert.deepEqual(h.calls.at(-1), ['preview', { draftRef: ref(1) }]); assert.equal(h.element('owned-draft-text').value, 'main content');
  assert.match(h.element('owned-draft-message').textContent, /已替换/);
  h.input('after reload'); await h.apply(); assert.equal(h.calls.at(-1)[1].expectedVersion, 2);
});
test('A2 typing during pending reload is retained; terminal task limit is explicitly explained', async t => {
  const h = harness(); t.after(h.close); await h.start(); h.input('first'); const wait = deferred(); h.hooks.preview = () => wait.promise;
  const reading = h.reload(); h.input('second'); wait.resolve(h.snapshot('main text', 2)); await reading;
  assert.equal(h.element('owned-draft-text').value, 'second'); assert.match(h.element('owned-draft-message').textContent, /没有替换/);
  await h.end(); h.hooks.start = () => ({ ok: false, status: 'task_limit' }); await h.start();
  assert.match(h.element('owned-draft-message').textContent, /128.*重启/);
});
test('A2 no resurrection from late edit/preview/start after main termination or local expiry', async t => {
  for (const kind of ['start', 'edit', 'preview']) {
    const h = harness(); t.after(h.close); const wait = deferred(); let pending;
    if (kind === 'start') { h.hooks.start = () => wait.promise; pending = h.start(); }
    else { await h.start(); h.input('draft'); h.hooks[kind] = () => wait.promise; pending = kind === 'edit' ? h.apply() : h.reload(); }
    h.notify({ active: false }); wait.resolve(h.snapshot('late', 3)); await pending;
    assert.equal(h.ui.active, false); assert.equal(h.element('owned-draft-text').value, ''); assert.equal(h.timers.size, 0);
  }
});
test('A2 countdown polling requests status only and clears local body at expiry even if host cannot answer', async t => {
  const h = harness(); t.after(h.close); await h.start(); h.input('private'); await h.apply();
  await h.advance(2000); assert.equal(h.calls.at(-1)[0], 'state'); assert.equal(h.calls.filter(row => row[0] === 'preview').length, 0);
  await h.advance(121000); assert.equal(h.element('owned-draft-text').value, ''); assert.equal(h.ui.active, false);
  assert.match(h.element('owned-draft-message').textContent, /到期/); assert.equal(h.timers.size, 0);
});
test('A2 stop is available during native create preparation and ready task, invalidates local late result', async t => {
  const h = harness(); t.after(h.close); const wait = deferred(); h.hooks.start = () => wait.promise;
  const pending = h.start(); assert.equal(h.element('owned-draft-end').disabled, false);
  await h.end(); assert.deepEqual(h.calls.at(-1), ['end', { draftRef: '' }]);
  wait.resolve(h.snapshot('late')); await pending; assert.equal(h.ui.active, false);
  h.hooks.start = () => h.snapshot(); await h.start(); h.input('private'); await h.end();
  assert.deepEqual(h.calls.at(-1), ['end', { draftRef: ref(1) }]); assert.equal(h.element('owned-draft-text').value, '');
});
test('A2 malformed preview and native denial are not adopted; disposal releases listener/body/timers', async t => {
  const h = harness(); t.after(h.close);
  for (const row of [{ ok: false }, { ...h.snapshot(), expiresAtMs: 700000 }, { ...h.snapshot(), draft: { text: 'x', kind: 'external' } }]) {
    h.hooks.start = () => row; await h.start(); assert.equal(h.ui.active, false);
  }
  h.hooks.start = () => h.snapshot(); await h.start(); h.input('private'); h.ui.dispose();
  assert.equal(h.unsubscribed(), true); assert.equal(h.timers.size, 0); assert.equal(h.element('owned-draft-text').value, '');
  await h.start(); assert.equal(h.ui.active, false);
});
test('A2 offline connection errors do not retry edits or leave sensitive preview forever', async t => {
  const h = harness(); t.after(h.close); await h.start(); h.input('private'); h.hooks.edit = () => { throw Error('offline'); }; await h.apply();
  assert.equal(h.element('owned-draft-text').value, 'private'); assert.match(h.element('owned-draft-message').textContent, /不确定/);
  h.hooks.state = () => { throw Error('offline'); }; await h.advance(2000);
  assert.equal(h.ui.active, false); assert.equal(h.element('owned-draft-text').value, ''); assert.equal(h.timers.size, 0);
});
test('A4b chat panel is in normal flow, height-bounded, plain text only, no direct filesystem/model/storage interface', () => {
  const source = fs.readFileSync(require.resolve('../ui/computer-owned-draft-ui'), 'utf8');
  assert.doesNotMatch(source, /innerHTML|localStorage|sessionStorage|fetch\(|send\(|appendModel|createComputerOwnedDrafts|writeWindowsOwnedText|node:fs/);
  const html = fs.readFileSync(require.resolve('../ui/index.html'), 'utf8');
  assert.ok(html.indexOf('id="owned-draft-panel"') < html.indexOf('id="message-list"'));
  assert.match(html, /id="owned-draft-save-file"[^>]*disabled>另存为新文本/);
  assert.match(html, /computer-owned-draft-ui\.js/);
  const css = fs.readFileSync(require.resolve('../ui/computer-owned-draft.css'), 'utf8');
  assert.doesNotMatch(css, /position:\s*(absolute|fixed)|z-index/); assert.match(css, /max-height:min\(180px,22vh\); overflow:auto/);
});
