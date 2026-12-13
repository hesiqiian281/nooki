'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { renderText } = require('../ui/chat-presentation');
const { install } = require('../ui/chat-interactions');
const { registerChatMenu } = require('./chat-context-menu');

class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.listeners = {}; this.literal = ''; this.dataset = {}; }
  append(...items) { for (const item of items) { item.parent = this; this.children.push(item); } }
  set textContent(value) { this.literal = value; this.children = []; }
  get textContent() { return this.literal + this.children.map(child => child.textContent).join(''); }
  get classList() { return { contains: name => (this.className || '').split(' ').includes(name) }; }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  closest(selector) { return this.classList.contains(selector.slice(1)) ? this : this.parent?.closest(selector); }
  querySelector(tag) { return walk(this).slice(1).find(node => node.tag === tag || node.classList.contains(tag.slice(1))); }
  addEventListener(name, handler) { this.listeners[name] = handler; }
  removeEventListener(name) { delete this.listeners[name]; }
}
const walk = node => [node, ...node.children.flatMap(walk)];

// Actual renderer -> interaction handler -> native menu registration, fake clipboard only.
function fixture(text, parts, role = 'assistant') {
  const copied = [], buttonCopies = [], payloads = [], quotes = [], handlers = {};
  let selection = '', action = '复制消息', scope = 'owned';
  const document = { createElement: tag => new Element(tag), getSelection: () => selection };
  registerChatMenu({ handle(name, handler) { handlers[name] = handler; } }, {
    isTrustedMainFrame: event => event.trusted,
    window: () => ({ isDestroyed: () => false, isVisible: () => true }),
    clipboard: { writeText: value => copied.push(value) },
    Menu: { buildFromTemplate(items) { return { popup({ callback }) {
      items.find(item => item.label === action)?.click(); callback();
    } }; } },
  });
  const row = new Element('div'); row.dataset.messageId = 'owned-message';
  const first = new Element('div'); first.className = 'bubble';
  const bubbles = renderText(document, first, text, parts, role === 'user', async value => buttonCopies.push(value));
  row.append(...bubbles);
  install({ api: { chatContextMenu: payload => {
    payloads.push(payload); return handlers['chat:context-menu']({ trusted: true }, payload);
  } }, document, currentScope: () => scope, busy: () => false, quote: value => quotes.push(value) })
    .bind(row, { role, text, parts });
  return { bubbles, row, copied, buttonCopies, payloads, quotes,
    selected: value => { selection = value; }, action: value => { action = value; }, scope: value => { scope = value; },
    rightClick: target => row.listeners.contextmenu({ target, preventDefault() {} }) };
}

test('ordinary and flattened bubbles have no resident copy control but native menu copies literal original', async () => {
  for (const text of ['正常的一行回复。', '浅拷贝。```python a = [[1]];  b = a.copy()```深拷贝。',
    '前文 ~~~python x = "**literal**"~~~ 后续解释', '```python x = 1```',
    '无围栏\r\ndef owned():\r\n\treturn "<img onerror=owned> **literal**"\r\n\r\n']) {
    const f = fixture(text);
    assert.equal(walk(f.row).filter(node => node.tag === 'button').length, 0);
    await f.rightClick(f.bubbles[0].querySelector('.bubble-text'));
    assert.deepEqual(f.copied, [text]);
    assert.equal(f.bubbles[0].chatText, text);
    assert.equal(f.buttonCopies.length, 0);
  }
});

test('code button copies only each body; right-click anywhere inside either code block copies whole bubble', async () => {
  const first = '    def owned():\r\n\treturn "<br> **literal**"\r\n\r\n', second = '  value();\n';
  const text = '说明\r\n```py\r\n' + first + '```\r\n中间解释\n~~~js\n' + second + '~~~\n结论';
  const f = fixture(text), buttons = walk(f.row).filter(node => node.tag === 'button');
  assert.deepEqual(buttons.map(button => button.textContent), ['复制代码', '复制代码']);
  for (const button of buttons) await button.listeners.click({ stopPropagation() {} });
  assert.deepEqual(f.buttonCopies, [first, second]);
  for (const node of walk(f.row).filter(node => node.tag === 'code' || node.tag === 'button'
    || node.classList.contains('chat-code-header') || node.classList.contains('bubble-text'))) await f.rightClick(node);
  assert.equal(f.copied.length, 7);
  assert(f.copied.every(value => value === text));
});

test('split bubbles copy individually through host menu; quote still refers to canonical full message', async () => {
  for (const separator of ['\n\n', '']) {
    const parts = ['这句先说。', '另一句。'], text = parts.join(separator), f = fixture(text, parts);
    assert.equal(walk(f.row).filter(node => node.tag === 'button').length, 0);
    for (const bubble of f.bubbles) await f.rightClick(bubble);
    assert.deepEqual(f.copied, parts);
    f.action('引用消息'); await f.rightClick(f.bubbles[1]);
    assert.deepEqual(f.quotes, [{ messageId: 'owned-message', role: 'assistant', content: text }]);
    assert.deepEqual(f.copied, parts);
  }
});

test('live and re-rendered history retain malformed literal fences and invalid split metadata cannot rewrite original', async () => {
  const text = '解释 ```python x = 1;  y = x``` 结论';
  for (const parts of [undefined, ['wrong', 'parts'], undefined]) {
    const f = fixture(text, parts);
    await f.rightClick(f.bubbles[0]);
    assert.deepEqual(f.copied, [text]);
    assert.equal(walk(f.row).filter(node => node.tag === 'code').length, 0);
  }
});

test('user messages, selected-text menu and recalled/non-bubble targets keep their existing scope', async () => {
  const f = fixture('用户\n```py\nx = 1\n```', undefined, 'user');
  await f.rightClick(f.bubbles[0]); assert.deepEqual(f.copied, ['用户\n```py\nx = 1\n```']);
  f.selected('选区'); await f.rightClick(f.bubbles[0]); assert.equal(f.payloads.length, 1);
  f.selected(''); await f.rightClick(f.row); assert.equal(f.payloads.length, 1);
  f.row.className = 'recalled-message'; await f.rightClick(f.bubbles[0]); assert.equal(f.payloads.length, 1);
});
