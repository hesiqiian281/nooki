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
const walk = node => [node, ...node.children.flatMap(walk)];
const click = button => button.listeners.click({ stopPropagation() {} });

test('every assistant bubble retains exact context-copy text without a resident original-copy toolbar', () => {
  for (const text of [
    '浅拷贝。```python a = [[1]]; b = a.copy()```深拷贝。',
    '~~~python x = "**literal**"~~~ 后续解释',
    '```python x = 1```', '正常的一行回复。',
    '说明\r\n```py\r\n\tvalue = "<img onerror=owned>"\r\n\r\n```\r\n结论',
    '未闭合\n```py\n    return 1',
  ]) {
    for (const parts of [undefined, ['wrong', 'parts']]) {
      const copies = [], first = document.createElement('div');
      const rows = renderText(document, first, text, parts, false, async value => copies.push(value));
      const buttons = rows.flatMap(walk).filter(n => n.tag === 'button' && n.textContent === '复制原文');
      assert.equal(buttons.length, 0, text);
      assert.deepEqual(copies, []);
      assert.equal(first.chatText, text);
      assert.equal(first.innerHTML, undefined);
    }
  }
});

test('split dialogue retains each bubble original without merging or adding copy buttons', () => {
  const parts = ['这句先说。', '另一句。'], copies = [];
  const rows = renderText(document, document.createElement('div'), parts.join('\n\n'), parts,
    false, async value => copies.push(value));
  assert.equal(rows.length, 2);
  for (const row of rows) {
    const buttons = walk(row).filter(n => n.tag === 'button');
    assert.equal(buttons.length, 0);
  }
  assert.deepEqual(rows.map(row => row.chatText), parts);
  assert.deepEqual(copies, []);
});

test('dedicated code copy reports rejection, suppresses duplicate clicks, and permits a later retry', async () => {
  let calls = 0, reject; const copies = [], first = document.createElement('div');
  renderText(document, first, '说明\n```py\nx=1\n```', null, false, value => {
    calls++;
    if (calls === 1) return new Promise((_resolve, fail) => { reject = fail; });
    copies.push(value); return Promise.resolve();
  });
  const button = walk(first).find(n => n.tag === 'button');
  assert.ok(button);
  const pending = click(button);
  await click(button); assert.equal(calls, 1);
  reject(Error('owned clipboard denial')); await pending;
  assert.equal(button.textContent, '复制失败，请重试');
  assert.equal(button.disabled, false);
  await click(button);
  assert.deepEqual(copies, ['x=1\n']);
  assert.equal(button.textContent, '已复制');
});

test('user and empty messages gain no assistant toolbar and malformed fences never invent indentation', () => {
  for (const [text, user] of [['', false], ['', true], ['用户 ```py x=1```', true]]) {
    const row = document.createElement('div');
    renderText(document, row, text, null, user);
    assert.equal(walk(row).filter(n => n.tag === 'button').length, 0);
  }
  const row = document.createElement('div'), text = '说明 ```python x = 1``` 结论';
  renderText(document, row, text);
  assert.equal(walk(row).filter(n => n.tag === 'code').length, 0);
  assert.equal(row.children[0].textContent, text);
});
