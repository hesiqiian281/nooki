'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { sliceBetween } = require('../scripts/test-slice.cjs');
const source = fs.readFileSync(require.resolve('../ui/app.js'), 'utf8');

function setup() {
  const calls = [];
  const element = () => ({ children: [], disabled: false, textContent: '',
    appendChild(child) { this.children.push(child); }, append(...children) { this.children.push(...children); },
    setAttribute(name, value) { this[name] = value; },
    addEventListener(name, fn) { this[name] = fn; } });
  const context = vm.createContext({ document: { createElement: element }, state: { personaId: 'p_12345678' },
    Date, Number, setTimeout: () => 1, clearTimeout() {},
    window: { whaleApp: { memoryNaturalRespond: async payload => { calls.push(payload); return payload.confirmed ? { ok: true, status: 'saved', note: '已保存' }
      : { ok: true, status: 'denied', note: '本次记忆操作已取消，没有写入' }; } } } });
  vm.runInContext(sliceBetween(source, 'function renderMemoryProposal(', 'async function sendMessage('), context);
  const row = element();
  const proposal = { id: 'a'.repeat(32), intent: 'correct', text: '<new>', previous_text: '<old>', expires_at: Date.now() / 1000 + 30 };
  return { context, row, proposal, calls };
}
test('shows exact old and new text and confirms only after click', async () => {
  const { context, row, proposal, calls } = setup();
  context.renderMemoryProposal(row, proposal, 'p_12345678');
  const card = row.children[0];
  assert.equal(card.children[1].textContent, '原内容：<old>');
  assert.equal(card.children[2].textContent, '新内容：<new>');
  assert.equal(calls.length, 0);
  card.children[3].click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].confirmed, true);
  assert.equal(card.children[5].textContent, '已更新。');
  assert.equal(card.children[5].className, 'memory-proposal-status');
  assert.equal(card.children[5].role, 'status');
  assert.equal(card.children[6].textContent, '已保存');
});
test('switched role and expired proposal never submit', () => {
  const { context, row, proposal, calls } = setup();
  context.renderMemoryProposal(row, proposal, 'p_12345678');
  context.state.personaId = 'p_87654321';
  row.children[0].children[3].click();
  assert.equal(calls.length, 0);
  const expired = setup(); expired.proposal.expires_at = 1;
  expired.context.renderMemoryProposal(expired.row, expired.proposal, 'p_12345678');
  assert.equal(expired.row.children[0].children[3].disabled, true);
});

test('cancellation submits false once and prevents a later confirmation', async () => {
  const { context, row, proposal, calls } = setup();
  context.renderMemoryProposal(row, proposal, 'p_12345678');
  const card = row.children[0];
  card.children[4].click(); card.children[3].click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1); assert.equal(calls[0].confirmed, false);
});

test('detached card never submits and transport failure stays unconfirmed', async () => {
  const detached = setup();
  detached.context.renderMemoryProposal(detached.row, detached.proposal, 'p_12345678');
  detached.row.isConnected = false;
  detached.row.children[0].children[3].click();
  assert.equal(detached.calls.length, 0);
  const failing = setup();
  failing.context.window.whaleApp.memoryNaturalRespond = async () => { throw Error('owned fixture'); };
  failing.context.renderMemoryProposal(failing.row, failing.proposal, 'p_12345678');
  const card = failing.row.children[0]; card.children[3].click();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(card.children[5].textContent, /结果未确认/);
  assert.equal(card.children[3].disabled, true);
});

for (const [intent, expected] of [['remember', '已记住。'], ['correct', '已更新。'], ['forget', '已忘记。']]) {
  test('confirmed host saved receipt is obvious and retains exact note: ' + intent, async () => {
    const f = setup(); f.proposal.intent = intent;
    f.context.window.whaleApp.memoryNaturalRespond = async () => ({ ok: true, status: 'saved', note: '<host note>软删除保留备份' });
    f.context.renderMemoryProposal(f.row, f.proposal, 'p_12345678');
    const card = f.row.children[0]; card.children[3].click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(card.children[5].textContent, expected);
    assert.equal(card.children[6].textContent, '<host note>软删除保留备份');
    assert.equal(card.children[6].innerHTML, undefined);
  });
}

test('replay is labelled prior completion, not a new success', async () => {
  const f = setup();
  f.context.window.whaleApp.memoryNaturalRespond = async () => ({ ok: true, replayed: true, note: '原主机回执：没有再次写入' });
  f.context.renderMemoryProposal(f.row, f.proposal, 'p_12345678');
  const card = f.row.children[0]; card.children[3].click();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(card.children[5].textContent, /此前已完成.*以记忆面板为准/);
  assert.equal(card.children[6].textContent, '原主机回执：没有再次写入');
  assert.doesNotMatch(card.children[5].textContent, /已更新/);
});

test('unknown, failed and missing receipts never become successful from ok or note alone', async () => {
  for (const result of [undefined, {}, { ok: true }, { ok: true, note: '已保存' },
    { ok: 'true', status: 'saved' }, { ok: false, status: 'saved', note: '已保存' },
    { ok: true, status: 'failed', note: '已保存' }, { ok: true, status: 'saved', replayed: 'true' }]) {
    const f = setup(); f.context.window.whaleApp.memoryNaturalRespond = async () => result;
    f.context.renderMemoryProposal(f.row, f.proposal, 'p_12345678');
    const card = f.row.children[0]; card.children[3].click();
    await new Promise(resolve => setImmediate(resolve));
    assert.match(card.children[5].textContent, /结果未确认/);
    assert.doesNotMatch(card.children[5].textContent + card.children[6].textContent, /已保存|已记住|已更新|已忘记/);
  }
});

test('cancellation cannot report success even if a malformed host result says saved', async () => {
  for (const result of [{ ok: true, status: 'saved', note: '已保存' }, { ok: true, status: 'denied', note: '用户已取消，没有写入' }]) {
    const f = setup(); f.context.window.whaleApp.memoryNaturalRespond = async () => result;
    f.context.renderMemoryProposal(f.row, f.proposal, 'p_12345678');
    const card = f.row.children[0]; card.children[4].click();
    await new Promise(resolve => setImmediate(resolve));
    assert.doesNotMatch(card.children[5].textContent + card.children[6].textContent, /已保存|已记住|已更新|已忘记/);
    assert.match(card.children[5].textContent, result.status === 'denied' ? /已取消/ : /结果未确认/);
  }
});

test('late successful response after role change, detachment or expiry stays uncertain', async () => {
  for (const changed of ['role', 'detached', 'expired']) {
    const f = setup(); let finish;
    f.context.window.whaleApp.memoryNaturalRespond = () => new Promise(resolve => { finish = resolve; });
    f.context.renderMemoryProposal(f.row, f.proposal, 'p_12345678');
    const card = f.row.children[0]; card.children[3].click();
    if (changed === 'role') f.context.state.personaId = 'p_87654321';
    if (changed === 'detached') f.row.isConnected = false;
    if (changed === 'expired') f.proposal.expires_at = 1;
    finish({ ok: true, status: 'saved', note: '已保存' });
    await new Promise(resolve => setImmediate(resolve));
    assert.match(card.children[5].textContent, /结果未确认/);
    assert.doesNotMatch(card.children[5].textContent + card.children[6].textContent, /已保存|已更新/);
  }
});


test('M6 card belongs below actual assistant bubble-wrap, not beside it', () => {
  const f = setup();
  f.row.className = 'message assistant';
  const bubble = { className: 'bubble', textContent: '同次生成角色答复' };
  const wrap = { className: 'bubble-wrap', children: [bubble], appendChild(child) { this.children.push(child); } };
  const avatar = { className: 'message-avatar' };
  f.row.append(avatar, wrap);
  f.row.querySelector = selector => selector === '.bubble-wrap' ? wrap : null;
  f.context.renderMemoryProposal(f.row, f.proposal, 'p_12345678');
  assert.equal(f.row.children.length, 2);
  assert.equal(wrap.children[0], bubble);
  assert.equal(wrap.children[1].className, 'memory-proposal');
  assert.match(wrap.children[1].children.map(child => child.textContent).join(' '), /待确认|确认保存|确认更正/);
  assert.match(wrap.children[1].children.map(child => child.textContent).join(' '), /仅保存记忆，不会建立定时提醒/);
});


test('M6 wrapped card keeps long markup literal and transient state separate from scope', async () => {
  const f = setup();
  const text = '<img src=x onerror=alert(1)>\n' + '合成'.repeat(300);
  const bubble = { textContent: '同次安全草稿' };
  const wrap = { children: [bubble], appendChild(child) { this.children.push(child); } };
  f.row.append({ className: 'message-avatar' }, wrap);
  f.row.querySelector = selector => selector === '.bubble-wrap' ? wrap : null;
  f.proposal.text = text;
  f.context.renderMemoryProposal(f.row, f.proposal, 'p_12345678');
  const card = wrap.children[1];
  assert.equal(f.row.children.length, 2);
  assert.equal(wrap.children[0].textContent, '同次安全草稿');
  assert.equal(card.children[2].textContent, '新内容：' + text);
  assert.equal(card.children[5].textContent, '待确认，尚未执行。');
  assert.equal(card.children[5].role, 'status');
  assert.equal(card.children[7].textContent, '仅保存记忆，不会建立定时提醒。');
  assert.equal(f.calls.length, 0);
  card.children[3].click(); card.children[3].click(); card.children[4].click();
  assert.equal(card.children[3].disabled, true);
  assert.equal(card.children[4].disabled, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.length, 1);
  assert.equal(card.children[5].textContent, '已更新。');
  assert.doesNotMatch(card.children[7].textContent, /待确认|已保存|已更新/);
});
