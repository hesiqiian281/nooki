'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { create } = require('../ui/memory-panel');
function fixture() {
  const nodes = new Map();
  const node = () => ({ value: '', checked: false, hidden: false, disabled: false, textContent: '', children: [], listeners: {},
    addEventListener(name, fn) { this.listeners[name] = fn; }, append(...values) { this.children.push(...values); },
    replaceChildren(...values) { this.children = values; }, scrollIntoView() {}, querySelectorAll() { return [...nodes.values()]; } });
  const $ = id => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); };
  const document = { getElementById: $, createElement: node };
  const state = { personaId: 'p_12345678', name: '角色A', busy: false };
  const view = { ok: true, revision: 1, facts_revision: 'f'.repeat(64), settings: { enabled: false, auto_preferences: false }, facts: [], candidates: [], jobs: [] };
  const sent = [];
  const api = { memoryView: async () => view, memoryMutate: async body => { sent.push(body); return { ok: false, error: '保存结果未知' }; } };
  const panel = create(document, api); panel.bind({ context: () => state, busy: value => { state.busy = value; } });
  $('memory-category').value = $('memory-scope').value = 'all'; panel.render(view);
  return { $, api, state, sent, view, panel };
}
const settle = () => new Promise(resolve => setImmediate(resolve));
test('delete has its own exact-row confirmation and does not depend on save checkbox', async () => {
  const { $, panel, sent, view } = fixture();
  panel.render({ ...view, facts: [{ id: 'm_1234567890', text: '<b>合成待删除内容</b>', persona: 'p_12345678', editable: true }] });
  const row = $('memory-facts').children[0];
  row.children.find(n => n.textContent === '删除').listeners.click();
  assert.equal(sent.length, 0);
  const preview = row.children.at(-1);
  assert.match(preview.children[0].textContent, /<b>合成待删除内容<\/b>/);
  preview.children.find(n => n.textContent === '取消删除').listeners.click();
  assert.equal(sent.length, 0);
  row.children.find(n => n.textContent === '删除').listeners.click();
  row.children.at(-1).children.find(n => n.textContent === '确认删除这条').listeners.click();
  await settle();
  assert.equal(sent.length, 1); assert.equal(sent[0].confirmed, true);
  assert.equal(sent[0].id, 'm_1234567890');
  assert.match(row.children.at(-1).children.at(-1).textContent, /保存结果未知/);
});
test('old role delete confirmation cannot submit after a scope switch', () => {
  const { $, panel, sent, view, state } = fixture();
  panel.render({ ...view, facts: [{ id: 'm_1234567890', text: '自有测试事实', persona: 'p_12345678', editable: true }] });
  const row = $('memory-facts').children[0]; row.children.find(n => n.textContent === '删除').listeners.click();
  const confirm = row.children.at(-1).children.find(n => n.textContent === '确认删除这条');
  state.personaId = 'p_87654321'; confirm.listeners.click();
  assert.equal(sent.length, 0);
});
test('uncertain memory save preserves draft and original request for explicit retry', async () => {
  const { $, sent, state } = fixture();
  $('memory-text').value = '我喜欢咖啡'; $('memory-confirmed').checked = true;
  $('memory-save').listeners.click(); await settle();
  assert.equal(state.busy, false); assert.equal($('memory-save').disabled, false);
  assert.equal($('memory-text').value, '我喜欢咖啡'); assert.equal($('memory-status').textContent, '保存结果未知');
  $('memory-save').listeners.click(); await settle();
  assert.equal(sent[0].requestId, sent[1].requestId); assert.equal(sent[0].personaId, 'p_12345678');
});
test('memory success clears confirmations and uses returned durable revision', async () => {
  const { $, sent, api, view } = fixture();
  api.memoryMutate = async body => { sent.push(body); return { ok: true, note: '已保存', view: { ...view, revision: 2 } }; };
  $('memory-text').value = '我喜欢咖啡'; $('memory-confirmed').checked = true;
  $('memory-save').listeners.click(); await settle();
  assert.equal($('memory-text').value, ''); assert.equal($('memory-confirmed').checked, false);
  $('memory-text').value = '我喜欢茶'; $('memory-confirmed').checked = true;
  $('memory-save').listeners.click(); await settle(); assert.equal(sent[1].revision, 2);
});
test('pending operation blocks duplicate and old role result never replaces new role', async () => {
  const { $, api, state, sent, view } = fixture(); let done;
  api.memoryMutate = body => { sent.push(body); return new Promise(resolve => { done = resolve; }); };
  $('memory-text').value = '我喜欢咖啡'; $('memory-confirmed').checked = true;
  $('memory-save').listeners.click(); $('memory-save').listeners.click(); assert.equal(sent.length, 1);
  state.personaId = 'p_87654321'; done({ ok: true, view: { ...view, revision: 999 } }); await settle();
  assert.equal($('memory-text').value, '我喜欢咖啡'); assert.equal(state.busy, false);
});
test('facts and source quote rendered as plain text; other-owner data has no action', () => {
  const { $, panel, view } = fixture();
  panel.render({ ...view, facts: [{ id: 'm_1234567890', text: '<script>no</script>', scope: 'global', persona: '',
    desktop_provenance: { quote: '<img onerror=x>', origin: 'old' }, editable: false }] });
  const li = $('memory-facts').children[0];
  assert.equal(li.children[0].textContent.includes('<script>'), true);
  assert.equal(li.children[1].textContent.includes('<img'), true);
  assert.equal(li.children.some(child => child.listeners?.click), false);
});
test('failed read unlocks and clears role-specific draft instead of exposing old facts', async () => {
  const { $, api, state, panel } = fixture();
  $('memory-text').value = '旧角色内容'; state.personaId = 'p_87654321';
  api.memoryView = async () => { throw new Error('读取失败'); }; await panel.load();
  assert.equal(state.busy, false); assert.equal($('memory-text').value, '');
  assert.equal($('memory-facts').children.length, 0); assert.equal($('memory-status').textContent, '读取失败');
});

test('pin control sends an explicit confirmed action and diagnostic rows are text only', async () => {
  const { $, panel, sent, view } = fixture();
  panel.render({ ...view, facts: [{ id: 'm_1234567890', text: '我喜欢咖啡', scope: 'desktop:local-user', persona: 'p_12345678', editable: true }],
    recall: { system_chars: 3000, system_limit: 20000, injected_ids: ['m_1234567890'], used_ids: [], usage_status: 'unconfirmed',
      counts: { irrelevant: 2 }, blocks: { related: { chars: 20, limit: 1000 } }, candidates: [{ id: '<script>x</script>', reason: 'lexical_overlap', matched_count: 1, overlap: 1, status: 'budget' }] } });
  assert.match($('memory-recall-status').textContent, /实际注入 1 条.*已确认统计 0 条/);
  assert.match($('memory-recall').children[1].children[0].textContent, /<script>x<\/script>.*预算不足/);
  $('memory-confirmed').checked = true;
  const btn = $('memory-facts').children[0].children.find(child => child.textContent === '置顶背景');
  btn.listeners.click(); await settle();
  assert.equal(sent[0].action, 'pin'); assert.equal(sent[0].confirmed, true);
});

test('old role diagnostics cleared on a role-specific read failure', async () => {
  const { $, panel, api, state, view } = fixture();
  panel.render({ ...view, recall: { injected_ids: ['private-id'], blocks: { related: { chars: 1, limit: 100 } }, candidates: [] } });
  assert.notEqual($('memory-recall').children.length, 0);
  state.personaId = 'p_87654321'; api.memoryView = async () => { throw new Error('offline'); };
  await panel.load();
  assert.equal($('memory-recall').children.length, 0); assert.equal($('memory-recall-status').textContent, '');
});


test('memory rows and candidates show concrete recording update source dates, never hits or last-used substitutes', () => {
  const { $, panel, view } = fixture();
  const source = new Date(2026, 0, 31, 23, 59).getTime() / 1000;
  const row = { id: 'm_dates', text: '我明天交作业', created: source + 60, updated: source + 86400, last_used: source + 86400 * 20, hits: 99,
    desktop_time: { source_at: source }, desktop_time_notice: '原话相对日期对应 2026-02-01（对应日期已过去）；不代表事项已完成，未设置定时提醒。',
    desktop_provenance: { origin: 'explicit_user', at: source + 60, quote: '<img onerror=unsafe>' } };
  panel.render({ ...view, facts: [row], candidates: [{ ...row, id: 'candidate', status: 'pending', provenance: row.desktop_provenance }] });
  for (const id of ['memory-facts', 'memory-candidates']) {
    const element = $(id).children[0];
    const dates = element.children.find(n => n.className === 'memory-dates').textContent;
    assert.match(dates, /记录：2026-02-01 00:00/);
    assert.match(dates, /更新：2026-02-01 23:59/);
    assert.match(dates, /原话来源：2026-01-31 23:59/);
    assert.match(dates, /不代表事项已完成/);
    assert.doesNotMatch(dates, /2026-02-20|99/);
    assert.ok(element.children.some(n => n.textContent.includes('<img onerror=unsafe>')));
    assert.ok(element.children.every(n => n.innerHTML === undefined));
  }
});

test('legacy and corrupt dates stay unknown; save time never becomes the original relative source date', () => {
  const { $, panel, view } = fixture();
  panel.render({ ...view, facts: [{ text: '我后天去医院', created: Infinity, updated: NaN, hits: 100, last_used: Date.now() / 1000,
    desktop_provenance: { at: new Date(2026, 0, 31).getTime() / 1000 } }] });
  const text = $('memory-facts').children[0].children.find(n => n.className === 'memory-dates').textContent;
  assert.match(text, /记录：未知 · 更新：未知 · 原话来源：未知/);
  assert.match(text, /相对日期未确认，不可当成今天安排/);
  assert.doesNotMatch(text, /对应 2026|09:00/);
});

test('Phase 4 quick-filter pills (recent_7d, l2_arc, l3_milestone) and 1-click archive work with zero innerHTML', async () => {
  const { $, panel, sent, view } = fixture();
  const nowSec = Math.floor(Date.now() / 1000);
  const facts = [
    { id: 'm_recent_l2', text: '正在推进 Nooki v0.3.0', tier: 'L2_arc', arc_key: 'arc:nooki', status: 'active', memory_type: 'event', created: nowSec - 3600, updated: nowSec - 3600, persona: 'p_12345678', editable: true },
    { id: 'm_old_l1', text: '平时喜欢喝无糖乌龙茶', tier: 'L1_core', status: 'active', memory_type: 'preference', created: nowSec - 30 * 86400, updated: nowSec - 30 * 86400, persona: 'p_12345678', editable: true },
    { id: 'm_old_l3', text: 'Nooki v0.2.6 正式发布', tier: 'L3_milestone', status: 'resolved', memory_type: 'event', created: nowSec - 20 * 86400, updated: nowSec - 20 * 86400, persona: 'p_12345678', editable: true },
  ];
  panel.render({ ...view, facts });
  assert.equal($('memory-facts').children.length, 3);

  // Filter: 近 7 天新记住
  $('memory-qf-recent7').listeners.click();
  assert.equal($('memory-facts').children.length, 1);
  assert.match($('memory-facts').children[0].children[0].textContent, /活跃事项 L2.*Nooki v0\.3\.0/);

  // 1-click quick archive on filtered row
  const archiveBtn = $('memory-facts').children[0].children.find(n => n.textContent === '归档');
  assert.ok(archiveBtn, 'editable active row should expose 归档 button');
  archiveBtn.listeners.click();
  await settle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].action, 'archive');
  assert.equal(sent[0].id, 'm_recent_l2');
  assert.equal(sent[0].confirmed, true);

  // Filter: L3 里程碑
  $('memory-qf-l3').listeners.click();
  assert.equal($('memory-facts').children.length, 1);
  assert.match($('memory-facts').children[0].children[0].textContent, /里程碑 L3.*v0\.2\.6/);
  assert.ok($('memory-facts').children[0].children.every(n => n.innerHTML === undefined));
});
