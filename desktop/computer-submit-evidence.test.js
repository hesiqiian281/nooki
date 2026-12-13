'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { classifyCommit, normalizeRecipient, normalizeBody, normalizeDestination, normalizeSubmitEvidence,
  submitEvidenceDigest, submitEvidenceSummary, collectSubmitEvidence } = require('./computer-submit-evidence');
const { selectSubmitAdapter, adapterCapability } = require('./computer-submit-adapters');

const APP = 'notepad-plus-plus';
const hash = char => char.repeat(64);
const recipient = (over = {}) => ({ grade: 'verified', adapter: APP, source: 'uia-label',
  appName: '记事本', windowTitle: 'new 1 - Notepad++', controlLabel: '保存', isPassword: false, ...over });
const bodyRow = (over = {}) => ({ grade: 'verified', adapter: APP, source: 'win32-plain-text-field',
  textSha256: hash('a'), utf8Bytes: 12, utf16Length: 8, modified: false, ...over });
const destinationRow = (over = {}) => ({ grade: 'verified', adapter: APP, source: 'new-local-text',
  kind: 'new-local-text', path: 'C:\\out\\note.txt', parentIdentity: hash('b'), exists: false, reparse: false, ...over });
const bodyUnknown = (over = {}) => ({ grade: 'unreadable', adapter: APP, source: 'win32-plain-text-field',
  textSha256: null, utf8Bytes: null, utf16Length: null, modified: null, ...over });
const destinationUnknown = (over = {}) => ({ grade: 'unreadable', adapter: APP, source: 'new-local-text',
  kind: 'new-local-text', path: null, parentIdentity: null, exists: null, reparse: null, ...over });
const evidence = (over = {}) => ({ version: 1, commit: { kind: 'save', source: 'hotkey' },
  recipient: recipient(), body: bodyRow(), destination: destinationRow(), ...over });

test('commit classification reads only host-known combos and labels, never the proposed body', () => {
  assert.deepEqual(classifyCommit('快捷键 CTRL+S', { label: 'Note' }), { kind: 'save', source: 'hotkey' });
  assert.deepEqual(classifyCommit('快捷键 ctrl+enter', null), { kind: 'send', source: 'hotkey' });
  assert.deepEqual(classifyCommit('快捷键 ENTER', null), { kind: 'submit', source: 'hotkey' });
  assert.deepEqual(classifyCommit('触发控件一次', { label: '发送' }), { kind: 'send', source: 'control-label' });
  assert.deepEqual(classifyCommit('触发控件一次', { label: 'Save as' }), { kind: 'save', source: 'control-label' });
  assert.deepEqual(classifyCommit('触发控件一次', { label: '提交订单' }), { kind: 'submit', source: 'control-label' });
  assert.deepEqual(classifyCommit('computer_click', { label: '保存' }), { kind: 'save', source: 'control-label' });
  assert.deepEqual(classifyCommit('computer_double_click', { label: 'Send' }), { kind: 'send', source: 'control-label' });
  // A model cannot make a plain insertion look like a commit, and ordinary
  // actions must stay exactly as C3b1 left them.
  assert.equal(classifyCommit('输入文本：请发送这条消息', { label: '发送' }), null);
  assert.equal(classifyCommit('computer_click', { label: '取消' }), null);
  assert.equal(classifyCommit('computer_scroll', null), null);
  assert.equal(classifyCommit('快捷键 CTRL+Z', null), null);
  assert.equal(classifyCommit('', null), null); assert.equal(classifyCommit(null, null), null);
});

test('only control-activating actions may be classified from a label, never a hotkey or a passive action', () => {
  // An unrecognised combo is never promoted by whatever control has focus.
  for (const label of ['保存', '发送', '提交']) {
    assert.equal(classifyCommit('快捷键 CTRL+Z', { label }), null);
    assert.equal(classifyCommit('快捷键 CTRL+A', { label }), null);
    assert.equal(classifyCommit('快捷键 ESC', { label }), null);
  }
  // Scrolling over, dragging across or typing into a control named "保存" is not a save.
  for (const action of ['computer_scroll', 'computer_drag', 'computer_type_text', 'computer_wait', 'computer_screenshot',
    'computer_set_text', 'computer_transfer_text', 'computer_hotkey', '输入文本：保存']) {
    assert.equal(classifyCommit(action, { label: '保存' }), null, action);
  }
  // Even a recognised combo ignores the focused label: the combo is the ground truth.
  assert.deepEqual(classifyCommit('快捷键 CTRL+S', { label: '取消' }), { kind: 'save', source: 'hotkey' });
  assert.deepEqual(classifyCommit('快捷键 Enter', { label: '取消' }), { kind: 'submit', source: 'hotkey' });
});

test('recipient evidence is labels only; password labels are never read and grades cannot be inflated', () => {
  assert.ok(normalizeRecipient(recipient()));
  assert.equal(normalizeRecipient(recipient({ controlLabel: '' })), null); // a known label is never "unreadable"
  assert.equal(normalizeRecipient(recipient({ grade: 'unreadable' })), null);
  assert.equal(normalizeRecipient(recipient({ isPassword: true })), null); // password + label may never coexist
  assert.equal(normalizeRecipient(recipient({ isPassword: true, controlLabel: '', grade: 'verified' })), null);
  // An unidentified recipient is still anchored to a real host window title:
  // the bound window always has one, so a blank title is never a valid row.
  assert.ok(normalizeRecipient({ grade: 'unreadable', adapter: APP, source: 'uia-label',
    appName: '', windowTitle: 'w', controlLabel: '', isPassword: false }));
  for (const bad of [{ ...recipient(), value: 'secret' }, { ...recipient(), name: 'x' }, { ...recipient(), grade: 'trusted' },
    { ...recipient(), source: 'assumed' }, { ...recipient(), controlLabel: 'x\u0000' }, { ...recipient(), windowTitle: '' }])
    assert.equal(normalizeRecipient(bad), null, JSON.stringify(bad));
});

test('body evidence can never carry text and an unverified row must be entirely null', () => {
  assert.ok(normalizeBody(bodyRow()));
  assert.ok(normalizeBody(bodyUnknown()));
  // Any key that could smuggle content breaks the exact-key gate.
  for (const leak of ['text', 'value', 'content', 'body', 'plainText'])
    assert.equal(normalizeBody({ ...bodyRow(), [leak]: 'secret' }), null, leak);
  // A half-filled unreadable row would be a guess and is refused.
  for (const field of ['textSha256', 'utf8Bytes', 'utf16Length', 'modified'])
    assert.equal(normalizeBody({ ...bodyUnknown(), [field]: field === 'modified' ? false : 1 }), null, field);
  assert.equal(normalizeBody(bodyRow({ utf8Bytes: -1 })), null);
  assert.equal(normalizeBody(bodyRow({ textSha256: 'A'.repeat(64) })), null);
  assert.equal(normalizeBody(bodyRow({ utf16Length: 99, utf8Bytes: 12 })), null);
  assert.equal(normalizeBody(bodyRow({ source: 'assumed-reader' })), null);
  assert.equal(normalizeBody(bodyRow({ grade: 'verified', textSha256: null })), null);
});

test('destination evidence keeps the proven new-local-text shape and refuses a taken path', () => {
  assert.ok(normalizeDestination(destinationRow()));
  assert.ok(normalizeDestination(destinationUnknown()));
  assert.equal(normalizeDestination(destinationRow({ exists: true })), null);
  assert.equal(normalizeDestination(destinationRow({ reparse: true })), null);
  assert.equal(normalizeDestination(destinationRow({ kind: 'existing-text' })), null);
  assert.equal(normalizeDestination(destinationRow({ path: 'C:\\out\\..\\secret.txt' })), null);
  assert.equal(normalizeDestination(destinationRow({ path: 'relative\\note.txt' })), null);
  assert.equal(normalizeDestination({ ...destinationUnknown(), path: 'C:\\out\\note.txt' }), null);
  assert.equal(normalizeDestination({ ...destinationRow(), text: 'secret' }), null);
});

test('whole evidence requires a commit, a known version and at least one explicit class', () => {
  assert.ok(normalizeSubmitEvidence(evidence()));
  assert.ok(normalizeSubmitEvidence(evidence({ body: null })));
  assert.ok(normalizeSubmitEvidence(evidence({ body: bodyUnknown(), destination: destinationUnknown() })));
  assert.equal(normalizeSubmitEvidence(evidence({ version: 2 })), null);
  assert.equal(normalizeSubmitEvidence(evidence({ recipient: null, body: null, destination: null })), null);
  assert.equal(normalizeSubmitEvidence(evidence({ commit: { kind: 'save', source: 'model-said-so' } })), null);
  assert.equal(normalizeSubmitEvidence(evidence({ commit: { kind: 'delete', source: 'hotkey' } })), null);
  assert.equal(normalizeSubmitEvidence({ ...evidence(), extra: 1 }), null);
  assert.equal(normalizeSubmitEvidence(evidence({ body: { ...bodyRow(), grade: 'verified', textSha256: null } })), null);
});

test('private digest is stable, never a grant, and changes with every field that matters', () => {
  const base = submitEvidenceDigest(evidence());
  assert.match(base, /^[a-f0-9]{64}$/);
  assert.equal(submitEvidenceDigest(evidence()), base);
  const variants = [
    evidence({ commit: { kind: 'send', source: 'hotkey' } }),
    evidence({ commit: { kind: 'save', source: 'control-label' } }),
    evidence({ recipient: recipient({ controlLabel: '另存为' }) }),
    evidence({ recipient: recipient({ windowTitle: 'other - Notepad++' }) }),
    evidence({ body: bodyRow({ textSha256: hash('c') }) }),
    evidence({ body: bodyRow({ utf8Bytes: 13, utf16Length: 9 }) }),
    evidence({ body: bodyRow({ modified: true }) }),
    evidence({ destination: destinationRow({ parentIdentity: hash('d') }) }),
    evidence({ destination: destinationRow({ path: 'C:\\out\\other.txt' }) }),
    evidence({ body: bodyUnknown() }), // becoming unreadable must revoke too
  ];
  for (const variant of variants) assert.notEqual(submitEvidenceDigest(variant), base);
  assert.equal(submitEvidenceDigest({ version: 1 }), null);
  assert.equal(submitEvidenceDigest(null), null);
});

test('renderer summary carries grades and short digests only, with no full hash and no grant field', () => {
  const summary = submitEvidenceSummary(evidence());
  assert.deepEqual(Object.keys(summary).sort(), ['body', 'commit', 'destination', 'recipient', 'version']);
  assert.equal(summary.commit, 'save');
  assert.equal(summary.body.digest, 'a'.repeat(16)); assert.equal(summary.destination.digest, 'b'.repeat(16));
  assert.equal(summary.recipient.grade, 'verified'); assert.equal(summary.recipient.control, '保存');
  const flat = JSON.stringify(summary);
  assert.equal(flat.includes(hash('a')), false); assert.equal(flat.includes(hash('b')), false);
  assert.equal(flat.includes('approved'), false); assert.equal(flat.includes('grant'), false);
  assert.equal(submitEvidenceSummary(evidence({ body: null })).body, null);
  assert.equal(submitEvidenceSummary(evidence({ recipient: null })).recipient, null);
  assert.equal(submitEvidenceSummary(null), null);
  assert.equal(submitEvidenceSummary({ version: 1 }), null);
});

test('collector stays fail-closed with no adapter: labels verified, body and destination unreadable', async () => {
  const snapshot = { appName: '记事本', windowTitle: 'new 1 - Notepad++', controlLabel: '保存', isPassword: false };
  const collected = await collectSubmitEvidence({ commit: classifyCommit('快捷键 CTRL+S'), adapter: null, snapshot,
    capability: adapterCapability });
  assert.equal(collected.contradiction, null);
  const value = collected.evidence;
  assert.equal(value.recipient.grade, 'verified'); assert.equal(value.recipient.controlLabel, '保存');
  assert.equal(value.body.grade, 'unreadable'); assert.equal(value.body.textSha256, null);
  assert.equal(value.destination.grade, 'unreadable'); assert.equal(value.destination.path, null);
  assert.match(submitEvidenceDigest(value), /^[a-f0-9]{64}$/);
});

test('collector refuses to call a reader the adapter did not declare, and never guesses a blank recipient', async () => {
  let called = 0;
  // notepad++ is an exact entry declaring recipient only; body/destination stay absent
  // even though a body reader is offered, because the adapter did not claim the class.
  const adapter = selectSubmitAdapter({ imagePath: 'C:\\Program Files\\Notepad++\\notepad++.exe', rootClass: 'Notepad++',
    processId: 42, processStarted: '133000000000000000' });
  assert.ok(adapter); assert.equal(adapter.id, 'notepad-plus-plus');
  const collected = await collectSubmitEvidence({ commit: classifyCommit('触发控件一次', { label: '发送' }), adapter,
    snapshot: { appName: 'Notepad++', windowTitle: 'w', controlLabel: '发送', isPassword: false },
    reads: { body: () => { called++; return bodyRow(); }, destination: () => { called++; return destinationRow(); } },
    capability: adapterCapability });
  assert.equal(called, 0); // a declared-null source is never read
  assert.equal(collected.evidence.body.grade, 'unreadable');
  assert.equal(collected.evidence.body.textSha256, null);
  // The universal entry does declare a body source, so the reader is reached.
  const universal = selectSubmitAdapter({ imagePath: 'C:\\x\\someapp.exe', rootClass: 'SomeClass',
    processId: 42, processStarted: '133000000000000000' });
  assert.equal(universal.id, 'authorized-plain-text-window');
  const read = await collectSubmitEvidence({ commit: classifyCommit('快捷键 CTRL+S'), adapter: universal,
    snapshot: { appName: 'SomeApp', windowTitle: 'w', controlLabel: '保存', isPassword: false },
    reads: { body: (scope, { signal }) => {
      assert.equal(scope, undefined); assert.equal(signal, undefined); called++; return bodyRow(); } },
    capability: adapterCapability });
  assert.equal(called, 1); assert.equal(read.evidence.body.grade, 'verified');
  const blank = await collectSubmitEvidence({ commit: classifyCommit('快捷键 ENTER'), adapter: null,
    snapshot: { appName: '', windowTitle: 'w', controlLabel: '', isPassword: false }, capability: adapterCapability });
  assert.equal(blank.evidence.recipient.grade, 'unreadable');
  assert.equal(blank.evidence.recipient.controlLabel, '');
});

test('collector marks a promised read-back that yields nothing as contradiction, and an aborted read as unreadable', async () => {
  const adapter = { id: 'fixture', sources: { recipient: 'uia-label', body: 'win32-plain-text-field', destination: null } };
  const capability = (row, kind) => (row?.sources?.[kind] ? 'verified' : 'unreadable');
  const base = { commit: classifyCommit('快捷键 CTRL+S'), adapter,
    snapshot: { appName: 'a', windowTitle: 'w', controlLabel: '保存', isPassword: false }, capability };
  const good = await collectSubmitEvidence({ ...base, reads: { body: () => bodyRow({ adapter: 'fixture' }) } });
  assert.equal(good.evidence.body.grade, 'verified'); assert.equal(good.contradiction, null);
  // The adapter promised a body read-back, so a value that cannot be a body row
  // contradicts that promise rather than quietly becoming "unknown".
  for (const contradicted of [() => 'text', () => ({ text: 'secret' }), () => ({ ...bodyRow(), textSha256: null }),
    () => ({ ...bodyRow(), utf8Bytes: -1 }), () => [bodyRow()]]) {
    const bad = await collectSubmitEvidence({ ...base, reads: { body: contradicted } });
    assert.deepEqual([...bad.contradiction], ['body'], 'expected contradiction');
    assert.equal(bad.evidence.body.grade, 'unreadable'); assert.equal(bad.evidence.body.textSha256, null);
    assert.equal(bad.commit.kind, 'save');
  }
  // A refused read or a missing value is 缺失, not a contradiction.
  for (const missing of [() => null, () => undefined, () => { throw Error('native failed'); }]) {
    const absent = await collectSubmitEvidence({ ...base, reads: { body: missing } });
    assert.equal(absent.contradiction, null);
    assert.equal(absent.evidence.body.grade, 'unreadable'); assert.equal(absent.evidence.body.textSha256, null);
  }
  const controller = new AbortController(); controller.abort();
  const aborted = await collectSubmitEvidence({ ...base, signal: controller.signal, reads: { body: () => bodyRow({ adapter: 'fixture' }) } });
  assert.equal(aborted.evidence.body.grade, 'unreadable'); assert.equal(aborted.contradiction, null);
  assert.equal(await collectSubmitEvidence({ commit: null, adapter, snapshot: {}, capability }), null);
  assert.equal(await collectSubmitEvidence({ commit: { kind: 'save', source: 'guess' }, adapter, snapshot: {}, capability }), null);
});

test('adapter selection prefers an exact application entry, falls back to the universal one, and refuses without an authorized instance', () => {
  const authorized = over => ({ processId: 42, processStarted: '133000000000000000', ...over });
  // An exact entry wins, and its declared-null body source is respected.
  const notepadpp = selectSubmitAdapter(authorized({ imagePath: 'C:\\x\\notepad++.exe', rootClass: 'Notepad++' }));
  assert.equal(notepadpp?.id, 'notepad-plus-plus');
  assert.equal(adapterCapability(notepadpp, 'recipient'), 'verified');
  assert.equal(adapterCapability(notepadpp, 'body'), 'unreadable');
  assert.equal(selectSubmitAdapter(authorized({ imagePath: 'notepad.exe', rootClass: 'Notepad' }))?.id, 'notepad');
  // Any other authorized application falls back to the universal entry, whose body
  // allowlist is enforced inside the native helper by control class.
  for (const [imagePath, rootClass] of [['chrome.exe', 'Chrome_WidgetWin_1'], ['notepad++.exe', 'Notepad'],
    ['NOTEPAD.EXE', 'Notepad'], ['', 'Notepad'], ['someapp.exe', '']]) {
    const adapter = selectSubmitAdapter(authorized({ imagePath, rootClass }));
    assert.equal(adapter?.id, 'authorized-plain-text-window', `${imagePath}/${rootClass}`);
    assert.equal(adapterCapability(adapter, 'body'), 'verified');
    assert.equal(adapterCapability(adapter, 'destination'), 'unreadable');
  }
  // The binding gate is enforced here as well: an identity with no verified process
  // instance is not an authorized window, so no read-back source is offered at all.
  for (const identity of [null, undefined, 'notepad.exe', {}, { processId: 42 }, { processStarted: '133000000000000000' },
    { processId: 0, processStarted: '133000000000000000' }, { processId: 42, processStarted: '1' },
    { processId: 42, processStarted: 'x'.repeat(21) }]) {
    assert.equal(selectSubmitAdapter(identity), null, JSON.stringify(identity));
  }
  // Ambiguous exact matches refuse rather than picking the first one.
  const ambiguous = [{ id: 'a', image: 'x.exe', rootClass: 'X' }, { id: 'b', image: 'x.exe', rootClass: 'X' },
    { id: 'u', universal: true, image: '*', rootClass: '*', sources: { body: 'win32-plain-text-field' } }];
  assert.equal(selectSubmitAdapter(authorized({ imagePath: 'x.exe', rootClass: 'X' }), ambiguous), null);
  // Two universal entries are ambiguous too.
  const twoUniversal = [{ id: 'u1', universal: true }, { id: 'u2', universal: true }];
  assert.equal(selectSubmitAdapter(authorized({ imagePath: 'x.exe', rootClass: 'X' }), twoUniversal), null);
});

test('adapter capability gates mirror the declared sources and unknown classes never resolve', () => {
  const adapter = selectSubmitAdapter({ imagePath: 'notepad.exe', rootClass: 'Notepad',
    processId: 42, processStarted: '133000000000000000' });
  assert.equal(adapterCapability(adapter, 'recipient'), 'verified');
  assert.equal(adapterCapability(adapter, 'body'), 'unreadable');
  assert.equal(adapterCapability(adapter, 'destination'), 'unreadable');
  assert.equal(adapterCapability(null, 'recipient'), 'unreadable');
  assert.equal(adapterCapability(adapter, 'unknown-class'), 'unreadable');
  assert.equal(adapterCapability('not-an-object', 'body'), 'unreadable');
});

test('a captured title or label carrying a line break is refused so it cannot forge an evidence line', () => {
  const recipient = { grade: 'verified', adapter: APP, source: 'uia-label',
    appName: 'App', windowTitle: 'Target', controlLabel: 'Send', isPassword: false };
  const base = { version: 1, commit: { kind: 'save', source: 'hotkey' }, recipient, body: null, destination: null };
  assert.ok(normalizeSubmitEvidence(base));
  // The card renders these strings with `white-space: pre-wrap`, so a newline would let a
  // window title paint an extra, convincing line inside the evidence block.
  for (const bad of ['a\nb', 'a\rb', 'a\r\nb', 'a\u000bb', 'a\u000cb', 'a\u202eb', 'a\u0000b']) {
    assert.equal(normalizeSubmitEvidence({ ...base, recipient: { ...recipient, windowTitle: bad } }), null, JSON.stringify(bad));
    assert.equal(normalizeSubmitEvidence({ ...base, recipient: { ...recipient, controlLabel: bad } }), null, JSON.stringify(bad));
    assert.equal(normalizeSubmitEvidence({ ...base, recipient: { ...recipient, appName: bad } }), null, JSON.stringify(bad));
  }
  // Ordinary single-line titles with spaces and punctuation are still accepted.
  for (const good of ['Q3 report.txt - Notepad', '收件人：张三', 'Inbox (3) - mail']) {
    assert.ok(normalizeSubmitEvidence({ ...base, recipient: { ...recipient, windowTitle: good } }), good);
  }
});

test('a body source or a destination path cannot quietly carry a rejected value', () => {
  const body = { grade: 'verified', adapter: APP, source: 'win32-plain-text-field',
    textSha256: hash('a'), utf8Bytes: 3, utf16Length: 3, modified: false };
  const base = { version: 1, commit: { kind: 'save', source: 'hotkey' }, recipient: null, body, destination: null };
  assert.ok(normalizeSubmitEvidence(base));
  // The body row carries numbers and a digest only, so its one free-text slot is the
  // source name, which must stay on the allowlist.
  assert.equal(normalizeSubmitEvidence({ ...base, body: { ...body, source: 'a\nb' } }), null);
  assert.equal(normalizeSubmitEvidence({ ...base, body: { ...body, source: 'scintilla-direct' } }), null);
  // A destination path goes through the resource-authorization path normaliser, which
  // refuses anything not already in normal form - a line break among them.
  assert.equal(normalizeDestination({ grade: 'verified', adapter: APP, source: 'new-local-text',
    kind: 'new-local-text', path: 'C:////////a' + String.fromCharCode(10) + 'b.txt', parentIdentity: hash('b'), exists: false, reparse: false }), null);
  assert.equal(normalizeDestination({ grade: 'verified', adapter: APP, source: 'new-local-text',
    kind: 'new-local-text', path: 'C:////////x////////a.txt', parentIdentity: 'not-a-hash', exists: false, reparse: false }), null);
});
