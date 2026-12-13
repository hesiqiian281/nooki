'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs');
function host(initial = Promise.resolve({ question: null }), reveal = () => {}, requiresForeground = () => true) {
  const elements = new Map(), calls = [], toasts = []; let listener, answerResult = Promise.resolve({ ok: true });
  function element(id) {
    if (!elements.has(id)) elements.set(id, { hidden: true, disabled: false, textContent: '', value: '', options: [], listeners: {},
      replaceChildren() { this.options = []; this.value = ''; }, add(row) { this.options.push(row); },
      addEventListener(name, fn) { this.listeners[name] = fn; } });
    return elements.get(id);
  }
  const api = { computerQuestionState: () => initial, onComputerQuestion(fn) { listener = fn; return () => { listener = null; }; },
    answerComputerQuestion(value) { calls.push(value); return answerResult; }, stopComputerAssist: async () => { calls.push('stop'); } };
  const sandbox = { module: { exports: {} }, Option: function(label, value) { this.text = label; this.value = value; } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../ui/computer-clarification-ui.js'), 'utf8'), sandbox);
  const ui = sandbox.module.exports.installComputerClarificationUI({ api, element, toast: text => toasts.push(text), reveal, requiresForeground });
  const get = suffix => element('computer-agent-question' + suffix);
  return { get, calls, toasts, ui, emit: value => listener(value), answerResult: value => { answerResult = value; } };
}
const question = () => ({ sessionId: 'a'.repeat(48), ref: 'b'.repeat(48), question: '<img onerror=unsafe>填写在哪？',
  choices: [{ ref: 'c'.repeat(48), label: '标题' }, { ref: 'd'.repeat(48), label: '正文' }], expiresAtMs: Date.now() + 30000 });
const tick = () => new Promise(resolve => setImmediate(resolve));

test('cleared or hidden question cancel cannot stop a successor task', async () => {
  const h=host(); await tick(); h.emit(question()); h.emit(null);
  await h.get('-cancel').listeners.click(); assert.deepEqual(h.calls,[]);
});
test('background DOM clarification asks for no foreground switch and grants no input or retry', async () => {
  const h = host(undefined, undefined, () => false); await tick(); h.emit(question());
  assert.match(h.get('-expiry').textContent, /无需切回浏览器/);
  assert.doesNotMatch(h.get('-expiry').textContent, /15 秒内切回目标/);
  assert.equal(h.get('-answer').disabled, true); assert.equal(h.calls.length, 0);
  h.answerResult(Promise.resolve({ ok: false }));
  h.get('-choices').value = 'c'.repeat(48); h.get('-choices').listeners.change(); await h.get('-answer').listeners.click();
  assert.equal(h.calls.length, 1); assert.match(h.toasts[0], /无需切回浏览器/);
  assert.equal(h.get('').hidden, true);
});
test('native question explains automatic switch-back instead of routinely asking the user to focus the target', async () => {
  const h = host(); await tick(); h.emit(question());
  assert.match(h.get('-expiry').textContent, /自动切回已批准目标/);
  assert.doesNotMatch(h.get('-expiry').textContent, /提交后请在 15 秒内切回/);
  assert.equal(h.get('-answer').disabled, true); assert.equal(h.calls.length, 0);
});

test('R3v local-stop question reveals and focuses finite options without an automatic answer or model claim', async () => {
  const h = host(); await tick(); const actions = [];
  h.get('').scrollIntoView = value => actions.push(['scroll', value.block]);
  h.get('-choices').focus = value => actions.push(['focus', value.preventScroll]);
  h.emit({ ...question(), answerUse: 'local-stop' });
  assert.equal(h.get('').hidden, false); assert.equal(h.get('-answer').disabled, true);
  assert.match(h.get('-answer').textContent, /不继续访问/);
  assert.match(h.get('-expiry').textContent, /仅本机处理，不交给模型/);
  assert.doesNotMatch(h.get('-expiry').textContent, /答复会交给本次模型/);
  assert.deepEqual(actions, [['scroll', 'nearest'], ['focus', true]]); assert.equal(h.calls.length, 0);
  h.emit(question()); assert.match(h.get('-expiry').textContent, /答复会交给本次模型/);
  h.emit(null); assert.equal(h.get('-expiry').textContent, '');
});

test('R3v reveal errors cannot authorize or drop the question', async () => {
  const h = host(); await tick(); h.get('').scrollIntoView = () => { throw Error('detached'); };
  h.emit({ ...question(), answerUse: 'local-stop' });
  assert.equal(h.get('').hidden, false); assert.equal(h.get('-answer').disabled, true); assert.equal(h.calls.length, 0);
});

test('R3v question reveals the computer workspace before scrolling, never on clear', async () => {
  const calls = [], h = host(Promise.resolve({ question: null }), () => calls.push('reveal')); await tick();
  h.get('').scrollIntoView = () => calls.push('scroll'); h.emit(question());
  assert.deepEqual(calls, ['reveal', 'scroll']); h.emit(null); assert.deepEqual(calls, ['reveal', 'scroll']);
  assert.equal(h.calls.length, 0);
  const source = fs.readFileSync(require.resolve('../ui/app.js'), 'utf8');
  assert.match(source, /installComputerClarificationUI\(\{[\s\S]*?reveal: \(\) => setPage\('computer'\)/);
});
test('finite informational choices default to no answer and send only opaque refs once', async () => {
  const h = host(); await tick(); h.emit(question());
  assert.equal(h.get('').hidden, false); assert.equal(h.get('-answer').disabled, true);
  assert.equal(h.get('-text').textContent, question().question); assert.equal(h.get('-choices').options.length, 3);
  await h.get('-answer').listeners.click(); assert.equal(h.calls.length, 0);
  h.get('-choices').value = 'c'.repeat(48); h.get('-choices').listeners.change();
  const request = h.get('-answer').listeners.click(); await h.get('-answer').listeners.click(); await request;
  assert.equal(h.calls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0])), { sessionId: 'a'.repeat(48), questionRef: 'b'.repeat(48), choiceRef: 'c'.repeat(48) });
  assert.equal(h.get('').hidden, true); assert.equal(h.get('-text').textContent, ''); assert.equal(h.get('-expiry').textContent, '');
});
test('late initial snapshot cannot restore a cancelled question', async () => {
  let resolve; const h = host(new Promise(r => { resolve = r; }));
  h.emit(question()); h.emit(null); resolve({ question: question() }); await tick();
  assert.equal(h.get('').hidden, true); assert.equal(h.get('-choices').options.length, 0);
});
test('cancel stops without submitting an answer; failed answer requests stop, no retry', async () => {
  const h = host(); await tick(); h.emit(question()); await h.get('-cancel').listeners.click();
  assert.deepEqual(h.calls, ['stop']); assert.equal(h.get('').hidden, true);
  h.emit(question()); h.answerResult(Promise.reject(Error('offline')));
  h.get('-choices').value = 'c'.repeat(48); h.get('-choices').listeners.change(); await h.get('-answer').listeners.click();
  assert.equal(h.calls.length, 3); assert.equal(h.calls[2], 'stop'); assert.equal(h.toasts.length, 1);
});
test('late failed answer does not clear or cancel a newer question', async () => {
  const h = host(); await tick(); h.emit(question()); let reject;
  h.answerResult(new Promise((_resolve, r) => { reject = r; }));
  h.get('-choices').value = 'c'.repeat(48); h.get('-choices').listeners.change(); const waiting = h.get('-answer').listeners.click();
  h.emit({ ...question(), ref: 'e'.repeat(48) }); reject(Error('old connection')); await waiting;
  assert.equal(h.get('').hidden, false); assert.equal(h.calls.length, 1); assert.equal(h.get('-answer').disabled, true);
  h.ui.dispose(); assert.equal(h.get('-text').textContent, '');
});
