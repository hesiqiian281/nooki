'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { renderText } = require('../ui/chat-presentation');
class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.listeners = {}; this.literal = ''; }
  append(...items) { this.children.push(...items); }
  set textContent(value) { this.literal = value; this.children = []; }
  get textContent() { return this.literal + this.children.map(c => c.textContent).join(''); }
  addEventListener(name, handler) { this.listeners[name] = handler; }
}
const document = { createElement: tag => new Element(tag) };
const find = (node, tag) => node.tag === tag ? node : node.children.map(c => find(c, tag)).find(Boolean);

test('unfenced multiline replies retain exact context-copy text without guessing a code block or adding a button', () => {
  for (const text of [
    '说明：不改原缩进\r\ndef owned(items):\r\n\tresult = []\r\n    return result\r\n\r\n限制说明。',
    '普通两行中文\n不是代码，也不应猜成代码。',
    '<img onerror=owned>\n    **literal**\n\n最后一行\n',
  ]) {
    for (const parts of [undefined, ['wrong', 'parts']]) {
      const first = document.createElement('div'), copies = [];
      const rows = renderText(document, first, text, parts, false, async value => copies.push(value));
      assert.equal(rows.length, 1);
      assert.equal(first.chatText, text);
      assert.equal(find(first, 'code'), undefined, 'unlabelled text must not be guessed into a code block');
      assert.equal(find(first, 'pre')?.textContent, text);
      assert.equal(find(first, 'button'), undefined);
      assert.deepEqual(copies, []);
      assert.equal(first.chatText, text);
    }
  }
});

test('indented fence markers never dedent the code body or normalize CRLF', async () => {
  for (const prefix of ['    ', '\t', '        ']) {
    const first = document.createElement('div'), copies = [];
    const code = '    def owned():\r\n\treturn "<br> **literal**"\r\n\r\n';
    const text = prefix + '```python\r\n' + code + prefix + '```';
    renderText(document, first, text, null, false, async value => copies.push(value));
    assert.equal(find(first, 'code')?.textContent, code);
    await find(first, 'button').listeners.click({ stopPropagation() {} });
    assert.deepEqual(copies, [code]);
  }
});

test('independent content block copy failure is visible and retryable, with one in-flight copy', async () => {
  const first = document.createElement('div'); let calls = 0, release;
  renderText(document, first, '```text\n原文\n    缩进\n```', null, false, () => {
    calls++;
    return new Promise((_resolve, reject) => { release = () => reject(Error('owned')); });
  });
  const button = find(first, 'button');
  assert.ok(button);
  const pending = button.listeners.click({ stopPropagation() {} });
  await button.listeners.click({ stopPropagation() {} });
  assert.equal(calls, 1);
  release(); await pending;
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, '复制失败，请重试');
});
test('fenced code renders literal code and copies only exact body, with live/history parity', async () => {
  const code = 'def f():\n    return "<script>owned</script> **literal**"\n';
  for (const parts of [undefined, ['wrong', 'parts']]) {
    const first = document.createElement('div'), copies = [];
    const text = '说明\n```python\n' + code + '```\n结束';
    const bubbles = renderText(document, first, text, parts, false, async value => copies.push(value));
    assert.equal(bubbles.length, 1);
    const block = find(first, 'code');
    assert.ok(block, 'must create a code element');
    assert.equal(block.textContent, code);
    assert.equal(block.innerHTML, undefined);
    assert.equal(first.chatText, text);
    const button = find(first, 'button');
    await button.listeners.click({ stopPropagation() {} });
    assert.deepEqual(copies, [code]);
    assert.equal(button.textContent, '已复制');
  }
});
test('copy rejection remains visible and retryable without claiming success', async () => {
  const first = document.createElement('div'); let calls = 0;
  renderText(document, first, '~~~js\n    x()\n~~~', null, false, async () => { calls++; throw Error('owned'); });
  const button = find(first, 'button');
  assert.ok(button);
  await button.listeners.click({ stopPropagation() {} });
  assert.equal(button.textContent, '复制失败，请重试');
  assert.equal(button.disabled, false);
  assert.equal(calls, 1);
});
test('shorter or mixed closing fences stay literal and unclosed code remains visible', () => {
  for (const [open, middle] of [['````', '```'], ['~~~~', '~~~'], ['```', '~~~']]) {
    const first = document.createElement('div'), code = '  a\n' + middle + '\n    b';
    renderText(document, first, open + 'py\n' + code);
    assert.equal(find(first, 'code')?.textContent, code);
  }
});
test('user text remains literal, including code fences and HTML', () => {
  const first = document.createElement('div'), text = '```html\n<img onerror=owned>\n```';
  renderText(document, first, text, null, true);
  assert.equal(find(first, 'code'), undefined);
  assert.equal(first.textContent, text);
});
test('even matching split metadata cannot break one fenced example across bubbles', () => {
  const text = '```py\na = 1\n\nprint(a)\n```', first = document.createElement('div');
  const rows = renderText(document, first, text, text.split('\n\n'));
  assert.equal(rows.length, 1);
  assert.equal(find(first, 'code').textContent, 'a = 1\n\nprint(a)\n');
});
test('native context copy excludes toolbar labels and always uses whole bubble original even over code', async () => {
  const { install } = require('../ui/chat-interactions');
  const payloads = [], text = '说明\n```py\n    a()\n```'; let handler;
  const code = { textContent: '    a()\n' };
  const block = { querySelector: () => code };
  const bubble = { chatText: text, contains: value => value === block,
    querySelector: () => ({ textContent: '复制代码污染' }) };
  const row = { dataset: { messageId: 'owned' }, isConnected: true,
    classList: { contains: () => false }, contains: value => value === bubble,
    addEventListener: (_name, fn) => { handler = fn; } };
  install({ api: { chatContextMenu: async payload => { payloads.push(payload); return ''; } },
    document: { getSelection: () => '' }, currentScope: () => 'owned', busy: () => false }).bind(row, { role: 'assistant', text });
  for (const isCode of [false, true]) await handler({ preventDefault() {}, target: {
    closest: selector => selector === '.bubble' ? bubble : isCode ? block : null } });
  assert.deepEqual(payloads.map(p => p.text), [text, text]);
});
