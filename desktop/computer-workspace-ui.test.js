'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const { mountComputerWorkspace, renderWorkspaceStatus } = require('../ui/computer-workspace-ui');
const { sliceBetween, sliceWindow } = require('../scripts/test-slice.cjs');
test('workspace relocates original task nodes and maps only computer input/send', () => {
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, { id, children: [], append(node) { this.children.push(node); },
      querySelector: () => ({ remove() {} }) });
    return nodes.get(id);
  };
  get('computer-input-mode').parentElement = { id: 'mode-label' };
  const element = mountComputerWorkspace({ getElementById: get });
  for (const [id, parent] of [['owned-draft-panel', 'computer-work-draft'], ['chat-screen-panel', 'computer-work-tools'],
    ['computer-assist-status', 'computer-work-status'], ['background-task-card', 'computer-work-background-status'],
    ['computer-target-choice', 'computer-question-choice']]) assert.equal(get(parent).children[0], get(id));
  assert.equal(get('computer-work-toolbar').children[0], get('computer-task-heading'));
  assert.equal(element('chat-input'), get('computer-work-input'));
  assert.equal(element('send-button'), get('computer-work-send'));
  assert.equal(element('computer-task'), get('computer-task'));
  assert.notEqual(element('chat-input'), get('chat-input'));
});
test('workspace status is content-free presentation and never equates terminal state to verified success', () => {
  const nodes = { 'computer-work-phase': {}, 'computer-work-empty': {} };
  const document = { getElementById: id => nodes[id] };
  for (const status of ['running', 'authorizing', 'needs_answer', 'partial', 'uncertain', 'stopped', 'search_results', 'cancelled']) {
    renderWorkspaceStatus(document, status);
    assert.equal(nodes['computer-work-empty'].hidden, true);
    assert.doesNotMatch(nodes['computer-work-phase'].textContent, /成功|已验证/);
  }
  renderWorkspaceStatus(document, 'idle'); assert.equal(nodes['computer-work-empty'].hidden, false);
  renderWorkspaceStatus(document, '<script>'); assert.equal(nodes['computer-work-phase'].textContent, '检查任务状态');
  renderWorkspaceStatus(document, 'search_results'); assert.equal(nodes['computer-work-phase'].textContent, '搜索摘要已返回');
  renderWorkspaceStatus(document, 'cancelled'); assert.equal(nodes['computer-work-phase'].textContent, '已取消，未提交');
});
test('ordinary chat cannot dispatch the computer mode; task and DSH inputs are isolated', () => {
  const source = fs.readFileSync(require.resolve('../ui/app'), 'utf8');
  // 结束锚点原来是 document.querySelectorAll('.nav-item —— 它在 ui/app.js 里出现在 sendMessage
  // 之前（12k vs 90k），indexOf 一前一后正好切出空串，于是下面那条「普通聊天不能触发电脑模式」
  // 的断言常年对着空字符串通过。改用 sendMessage 的下一个顶层函数作结束锚点。
  const chat = sliceBetween(source, 'async function sendMessage(', 'async function retryBackend()');
  assert.doesNotMatch(chat, /computerTaskUI\.submit/);
  assert.match(source, /initialMode: 'operate'/);
  assert.match(source, /element: computerElement/);
  assert.match(source, /computer-work-form.*addEventListener\('submit'/);
  const background = sliceBetween(source, 'async function openBackgroundTaskConfirmation', 'function setPage');
  assert.doesNotMatch(background, /\$\('chat-input'\)/);
  assert.match(background, /value\.trim\(\) === pendingBackgroundPrompt/);
});
test('workspace has persistent input and clarification outside collapsed settings; no new execution permission', () => {
  const html = fs.readFileSync(require.resolve('../ui/index.html'), 'utf8');
  assert.ok(html.indexOf('data-page="computer"') > html.indexOf('data-page="chat"'));
  assert.match(html, /id="computer-question"[^>]*hidden/);
  assert.match(html, /id="computer-work-setup"><summary>/);
  assert.match(html, /<dialog id="computer-work-settings"/);
  const composer = sliceBetween(html, '<form id="computer-work-form"', '<dialog id="computer-work-settings"');
  assert.doesNotMatch(composer, /computer-work-mode|computer-max-steps|computer-max-seconds|computer-budget-save/);
  assert.match(composer, /computer-work-settings-open/);
  const plan = sliceBetween(html, '<details id="computer-public-plan"', '<section id="computer-source-answer"');
  assert.doesNotMatch(plan, /id="computer-site-load"|id="computer-site-transaction"/);
  const module = fs.readFileSync(require.resolve('../ui/computer-workspace-ui'), 'utf8');
  assert.doesNotMatch(module, /innerHTML|cloneNode|fetch\(|localStorage|sendInput|startComputerTask/);
  assert.match(module, /queueMicrotask/); assert.doesNotMatch(module, /requestAnimationFrame/);
  const css = fs.readFileSync(require.resolve('../ui/computer-workspace.css'), 'utf8');
  assert.match(css, /computer-work-content[^}]*min-height:0; overflow:auto/);
  assert.doesNotMatch(css, /position:\s*(fixed|absolute)|z-index/);
});

test('legacy screen entry opens the settings dialog; tray entry preserves active task/questions', () => {
  const source = fs.readFileSync(require.resolve('../ui/app'), 'utf8');
  const screen = sliceWindow(source, "$('open-chat-screen').addEventListener", 420);
  assert.match(screen, /computer-work-settings'\)\.showModal/);
  const tray = sliceBetween(source, 'window.whaleApp.onComputerAssistOpen(', 'window.whaleApp.onBackendState(');
  assert.match(tray, /!computerTaskUI.active && !state.computerRunning/);
  assert.doesNotMatch(tray, /scrollIntoView|showModal/);
});

function conversationFixture() {
  class Node {
    constructor(id = '') { this.id = id; this.children = []; this.hidden = false; this.listeners = {}; this.ownText = ''; }
    get textContent() { return this.ownText + this.children.map(row => row.textContent).join(''); }
    set textContent(text) { this.ownText = text; this.children = []; }
    append(...nodes) { for (const node of nodes) { node.remove(); node.parentElement = this; this.children.push(node); } }
    remove() { if (this.parentElement) { const rows = this.parentElement.children; rows.splice(rows.indexOf(this), 1); this.parentElement = null; } }
    after(...nodes) { if (!this.parentElement) return; const parent = this.parentElement; let at = parent.children.indexOf(this) + 1;
      for (const node of nodes) { node.remove(); node.parentElement = parent; parent.children.splice(at++, 0, node); } }
    addEventListener(name, fn) { this.listeners[name] = fn; }
    scrollIntoView() { revealed.push(this.id || this.className); }
    get firstElementChild() { return this.children[0]; }
  }
  const nodes = new Map(), revealed = [], queue = [];
  const get = id => { if (!nodes.has(id)) nodes.set(id, new Node(id)); return nodes.get(id); };
  const document = { getElementById: get, createElement: () => new Node() };
  get('root').append(get('computer-work-content'));
  get('computer-work-content').append(get('computer-work-messages'), get('computer-work-live'));
  for (const id of ['computer-work-status', 'computer-source-answer', 'computer-form-draft', 'computer-public-plan',
    'computer-action-review', 'computer-agent-question', 'computer-question']) { get(id).hidden = true; get('computer-work-live').append(get(id)); }
  get('computer-work-status').append(get('computer-assist-status'));
  get('computer-assist-status').hidden = true;
  get('computer-source-answer').append(get('computer-source-answer-excerpts'));
  const ui = require('../ui/computer-workspace-ui').installConversation({ document, observe: null, schedule: fn => queue.push(fn),
    validateSearch: value => require('../ui/computer-public-plan-ui').normalizeAnswer(value, Date.now()) });
  return { get, ui, revealed, flush: () => { while (queue.length) queue.shift()(); } };
}

function retainedSearch() {
  const now=Date.now();return {kind:'bing-search-results',coverage:'visible-bing-organic-results',untrustedContent:true,goalVerified:false,
    externalNavigation:false,query:'Playwright',expiresAtMs:now+10000,
    source:{title:'普通搜索',url:'https://www.bing.com/search?q=Playwright',generation:1,capturedAtMs:now},
    results:[{rank:1,title:'<img src=x>测试标题',snippet:'SEARCH-READING-COPY',url:'https://playwright.dev/docs/intro'}]};
}

test('search results and associated terminal explanation survive next task in memory as inert reading copies', () => {
  const h=conversationFixture();h.ui.begin('搜索');h.flush();
  const answer=retainedSearch();assert.equal(h.ui.retainSearch(answer),true);
  h.get('computer-work-phase').textContent='部分进展';h.get('computer-assist-status-text').textContent='已获取摘要，源站未打开';h.flush();
  const owner=h.get('computer-work-messages').children[1],result=owner.children.find(row=>row.className==='computer-retained-search');
  assert.match(result.textContent,/SEARCH-READING-COPY/);assert.match(result.textContent,/<img src=x>/);
  assert.match(result.textContent,/仅供阅读/);assert.match(result.textContent,/已获取摘要，源站未打开/);
  assert.equal(result.children[4].hidden,true,'current live status is not duplicated');
  assert.equal(result.children[3].children[0].children.length,0);
  h.ui.begin('第二个任务');h.flush();assert.match(owner.textContent,/SEARCH-READING-COPY/);
  assert.equal(result.children[4].hidden,false,'final explanation remains readable after moving to next task');
  assert.match(owner.textContent,/已获取摘要，源站未打开/);assert.equal(h.get('computer-clear-results').disabled,false);
  assert.equal(require('../ui/computer-public-plan-ui').normalizeAnswer(answer,answer.expiresAtMs+1),null,'reading copy does not extend operation evidence');
  h.ui.clearResults();h.flush();assert.doesNotMatch(owner.textContent,/SEARCH-READING-COPY|已获取摘要，源站未打开/);
  assert.match(owner.textContent,/已手动清除/);assert.doesNotMatch(owner.textContent,/结果已保留/);
  assert.equal(h.get('computer-clear-results').disabled,true);
});

test('manual single-result clear suppresses replay in that task, but does not suppress a new task', () => {
  const h=conversationFixture();h.ui.begin('搜索');h.flush();const answer=retainedSearch();h.ui.retainSearch(answer);h.flush();
  let owner=h.get('computer-work-messages').children[1];let result=owner.children.find(row=>row.className==='computer-retained-search');
  result.children[0].children[1].listeners.click();h.flush();
  assert.equal(h.ui.retainSearch(answer),true);h.flush();assert.doesNotMatch(owner.textContent,/SEARCH-READING-COPY/);
  h.ui.begin('新搜索');h.flush();h.ui.retainSearch(answer);h.flush();owner=h.get('computer-work-messages').children.at(-1);
  assert.match(owner.textContent,/SEARCH-READING-COPY/);
  h.ui.dispose();assert.doesNotMatch(h.get('computer-work-messages').textContent,/SEARCH-READING-COPY/);
});

test('retained copies never relax freshness/type checks and history remains bounded', () => {
  const h=conversationFixture();h.ui.begin('任务');h.flush();const answer=retainedSearch();
  for (const raw of [{kind:'source-excerpts'},{kind:'bing-search-results',expired:true},{...answer,expiresAtMs:Date.now()-1},
    {...answer,results:[{...answer.results[0],url:'javascript:alert(1)'}]}]) assert.equal(h.ui.retainSearch(raw),false);
  for(let i=0;i<30;i++){h.ui.begin('搜索'+i);h.ui.retainSearch(answer);}h.flush();
  assert.equal(h.get('computer-work-messages').children.length,24);
  const results=h.get('computer-work-messages').children.flatMap(row=>row.children).filter(row=>row.className==='computer-retained-search');
  assert.equal(results.length,12);
});

test('conversation echoes immediately as inert text, moves one live owner and bounds session-only history', () => {
  const h = conversationFixture();
  h.ui.begin('<script>普通任务</script>'); h.flush();
  assert.match(h.get('computer-work-messages').textContent, /<script>普通任务<\/script>/);
  assert.equal(h.get('computer-work-messages').children.length, 2);
  assert.equal(h.get('computer-work-live').parentElement, h.get('computer-work-messages').children[1]);
  assert.equal(h.get('computer-work-empty').hidden, true);
  h.get('computer-assist-status-text').textContent = '部分进展，不是成功';
  h.get('computer-work-phase').textContent = '部分进展';
  h.get('computer-source-answer-excerpts').textContent = '临时机密来源';
  h.ui.begin('第二个任务'); h.flush();
  const archived = h.get('computer-work-messages').children[1];
  assert.match(archived.textContent, /部分进展/); assert.doesNotMatch(archived.textContent, /临时机密来源/);
  for (let i = 0; i < 30; i++) h.ui.begin('任务' + i);
  h.flush(); assert.equal(h.get('computer-work-messages').children.length, 24);
  assert.doesNotMatch(h.get('computer-work-messages').children[0].textContent, /普通任务/);
});

test('conversation prioritizes fresh sources and questions, follows live progress but respects manual scroll', () => {
  const h = conversationFixture(); h.ui.begin('搜索'); h.flush();
  h.get('computer-source-answer').hidden = false;
  h.get('computer-source-answer-excerpts').append(h.get('result-row'));
  h.ui.update(); assert.equal(h.revealed.at(-1), 'computer-source-answer');
  const content = h.get('computer-work-content');
  content.scrollHeight = 2000; content.clientHeight = 500; content.scrollTop = 100;
  content.listeners.pointerdown();
  content.listeners.scroll(); h.ui.update(); assert.equal(content.scrollTop, 100);
  h.get('computer-agent-question').hidden = false; h.get('computer-agent-question').textContent = '请选择目标';
  h.ui.update(); assert.equal(h.revealed.at(-1), 'computer-agent-question');
  h.get('computer-source-answer-excerpts').textContent = ''; h.get('computer-source-answer').hidden = false;
  h.ui.update(); assert.equal(content.scrollTop, content.scrollHeight);
});

test('viewport reflow scroll without a user gesture never suppresses the next result', () => {
  const h = conversationFixture(); h.ui.begin('任务');h.flush();
  const content=h.get('computer-work-content');content.scrollHeight=2000;content.clientHeight=500;content.scrollTop=100;
  content.listeners.scroll();
  h.get('computer-source-answer').hidden=false;h.get('computer-source-answer-excerpts').append(h.get('source-row'));
  h.ui.update();assert.equal(h.revealed.at(-1),'computer-source-answer');
});

test('restored status shows an assistant state without inventing a user message or completed outcome', () => {
  const h = conversationFixture(); h.ui.update(); assert.equal(h.get('computer-work-messages').children.length, 0);
  h.get('computer-assist-status').hidden = false; h.get('computer-assist-status-text').textContent = '结果不确定';
  h.ui.update(); assert.equal(h.get('computer-work-messages').children.length, 1);
  assert.equal(h.get('computer-work-messages').children[0].className, 'computer-message computer-message-assistant');
  assert.deepEqual(h.get('computer-work-live').children.slice(0, 3).map(row => row.id),
    ['computer-work-status', 'computer-source-answer', 'computer-form-draft']);
});
