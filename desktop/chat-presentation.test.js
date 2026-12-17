'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { replyParts, renderText } = require('../ui/chat-presentation');
const text = '终于下课啦。\n\n先缓一缓，今天课很满吗？';

test('web lookup diagnostic is one collapsed text-only details, separate from reply bubbles', () => {
  const { renderWebLookup } = require('../ui/chat-presentation');
  const document = { createElement(tag) { return { tag, children: [], append(...nodes) { this.children.push(...nodes); } }; } };
  const receipt = { summary: '仅搜索摘要 · 未核验正文', detail: '<script>owned</script>\nchallenge' };
  const details = renderWebLookup(document, receipt);
  assert.equal(details.tag, 'details');
  assert.notEqual(details.open, true);
  assert.equal(details.children[0].tag, 'summary');
  assert.equal(details.children[1].textContent, receipt.detail);
  assert.equal(details.children[1].innerHTML, undefined);
  for (const invalid of [null, [], { summary: 1, detail: 'x' }, { summary: 'x', detail: 'x'.repeat(6001) }]) {
    assert.equal(renderWebLookup(document, invalid), null);
  }
});
test('reply parts preserve canonical text and reject malformed replacement data', () => {
  const parts = text.split('\n\n');
  assert.deepEqual(replyParts(text, parts), parts);
  for (const value of [null, '', [text], ['篡改', '内容'], [1, 2], ['a', 'b', 'c', 'd']]) assert.deepEqual(replyParts(text, value), [text]);
});
test('actual renderer creates two text-only bubbles while keeping the original first bubble and safe markup', () => {
  const document = { createElement(tag) { return { tag, children: [], append(...nodes) { this.children.push(...nodes); }, addEventListener() {} }; } };
  const first = document.createElement('div');
  const original = '<script>owned</script>\n\n这是第二条';
  const bubbles = renderText(document, first, original, original.split('\n\n'));
  assert.equal(bubbles.length, 2); assert.equal(bubbles[0], first);
  assert.equal(bubbles[1].className, 'bubble');
  assert.deepEqual(bubbles.map(b => b.children[0].textContent), original.split('\n\n'));
  assert(bubbles.every(b => b.children[0].innerHTML === undefined));
});
test('legacy history, user content and absent metadata retain the full single bubble', () => {
  const document = { createElement(tag) { return { tag, children: [], append(...nodes) { this.children.push(...nodes); }, addEventListener() {} }; } };
  for (const user of [false, true]) {
    const first = document.createElement('div');
    assert.equal(renderText(document, first, text, null, user).length, 1);
    assert.equal(first.chatText, text);
    const body = first.children[0];
    assert.equal(user ? body.textContent : body.children[0].textContent, text);
    assert.equal(body.innerHTML, undefined);
  }
});

test('all host receipt actions use explicit text and replay never claims a fresh operation', () => {
  const { renderMemoryNotice, memoryNotice } = require('../ui/chat-presentation');
  const document = { createElement() { return { children: [], append(...items) { this.children.push(...items); } }; } };
  for (const [action, sentence] of Object.entries({ remember: '好，这件事记住了。', correct: '好，这条记忆已更新。', delete: '好，这条记忆已忘记。' })) {
    for (const status of ['ok', 'replayed']) {
      const row = { setAttribute() {}, append(...items) { this.children = items; } };
      renderMemoryNotice(document, row, '<script>model claim</script>', action + ':' + status, '12:00');
      const bubble = row.children[0];
      assert.equal(bubble.className, 'bubble memory-confirmation');
      assert.equal(bubble.children[0].innerHTML, undefined);
      assert.equal(bubble.children[0].textContent, status === 'ok' ? sentence : '这次记忆操作此前已完成，请以记忆面板为准。');
      assert.match(bubble.children[1].textContent, status === 'ok' ? /主机确认/ : /未再次执行/);
    }
  }
  for (const raw of ['记住了', '{"memory_notice":"remember:ok"}', 'remember:unknown']) assert.equal(memoryNotice(raw), '');
});

test('blank-completion failure is a host status with literal content, never a saved receipt', () => {
  const { memoryNotice, renderMemoryNotice } = require('../ui/chat-presentation');
  const document = { createElement(tag) { return { tag, children: [], append(...items) { this.children.push(...items); } }; } };
  const row = { setAttribute(key, value) { this[key] = value; }, append(...items) { this.children = items; } };
  assert.equal(memoryNotice('chat:failed'), 'chat:failed');
  for (const forged of ['chat:ok', 'chat:replayed', '{"memory_notice":"chat:failed"}']) assert.equal(memoryNotice(forged), '');
  renderMemoryNotice(document, row, '<img onerror=unsafe>模型返回空白正文', 'chat:failed', '12:00');
  assert.equal(row.role, 'status');
  assert.equal(row.className, 'message memory-notice');
  assert.equal(row.children[0].tag, 'span');
  assert.equal(row.children[0].textContent, '<img onerror=unsafe>模型返回空白正文');
  assert.equal(row.children[0].innerHTML, undefined);
  assert.equal(row.children[0].children.length, 0);
});

test('richMarkdown renders bold, quotes, lists and hr via safe text-only DOM nodes without innerHTML', () => {
  const document = { createElement(tag) { return { tag, children: [], append(...nodes) { this.children.push(...nodes); }, addEventListener() {} }; } };
  const walk = node => [node, ...(node.children || []).flatMap(walk)];
  const first = document.createElement('div');
  const md = '**8.1 独立思考**\n\n> 第一段内容\n\n---\n\n- **要点**：<script>no</script> `ok`';
  const bubbles = renderText(document, first, md, null, false, undefined, [], { richMarkdown: true });
  assert.equal(bubbles.length, 1);
  assert.equal(first.chatText, md);
  const all = walk(first);
  assert.ok(all.some(n => n.tag === 'strong' && n.textContent === '8.1 独立思考'));
  assert.ok(all.some(n => n.tag === 'blockquote'));
  assert.ok(all.some(n => n.tag === 'hr'));
  assert.ok(all.some(n => n.tag === 'ul'));
  assert.ok(all.some(n => n.tag === 'code' && n.textContent === 'ok'));
  assert.ok(all.some(n => typeof n.textContent === 'string' && n.textContent.includes('<script>no</script>')));
  assert.ok(all.every(n => n.innerHTML === undefined));
});


