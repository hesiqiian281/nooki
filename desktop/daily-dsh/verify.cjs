'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const START = '日用 DSH 验收：这是第一条合成消息。';
const ANSWER_PREFIX = 'DeepSeek 离线模拟回复。';
const BOLD = '醒目文字';
const TOOL_REPLY_PREFIX = '合成工具事件验收完成。';
const TOOL_BOLD = '分块加粗';
const FOLLOW = '日用 DSH 验收：这条合成消息将在运行中取消。';
const FAIL = '日用 DSH 验收：本条不得发送给工作器模型。';
const TOOLS = '验证项目自带的合成工具调用。';
const TOOLS_ANSWER = TOOL_REPLY_PREFIX + TOOL_BOLD + '。';
const TOOLS_NEXT = '查看另一个回合时验证结果归属。';
const TOOLS_NEXT_ANSWER = '第二回合的结果归属验收完成。';
const FIXTURE_RESULT = 'fixture-ok';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const hash = value => createHash('sha256').update(value).digest('hex');
const synthHome = data => path.join(data, 'reference-home');
const synthProfile = data => path.join(synthHome(data), 'profiles', 'synthetic-profile');
const alternateProfile = data => path.join(synthHome(data), 'profiles', 'synthetic-profile-alt');
const synthCredential = data => path.join(synthHome(data), '.credentials.yaml');
const synthPatch = data => path.join(synthProfile(data), 'cordis.patch.yml');
const FIXTURE_PATCH = '- id: llm-deepseek\n  config:\n    apiKeyEnv: DEEPSEEK_API_KEY\n    baseURL: https://api.deepseek.com/anthropic\n';

function seedProfile(folder) {
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({
    name: 'dsh-profile-' + path.basename(folder), private: true, dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-acp-app'] } },
  }), { flag: 'wx' });
  fs.writeFileSync(path.join(folder, 'cordis.patch.yml'), FIXTURE_PATCH, { flag: 'wx' });
}

function prepareVerification(data, verify, evidence) {
  assert(verify && data === path.join(path.dirname(path.dirname(evidence)), 'synthetic-data'));
  let credentialReads = 0, profilePicks = 0;
  const credentials = synthCredential(data);
  const watched = value => typeof value === 'string' && path.normalize(value).toLowerCase() === credentials.toLowerCase();
  const openSync = fs.openSync;
  fs.openSync = function(location, flags, ...args) {
    if (watched(location) && (flags === undefined || typeof flags === 'number' && (flags & 3) !== 1 || typeof flags === 'string' && /r|\+/.test(flags))) credentialReads++;
    return Reflect.apply(openSync, this, [location, flags, ...args]);
  };
  if (verify === 'create') {
    fs.mkdirSync(synthHome(data));
    fs.mkdirSync(path.dirname(synthProfile(data)));
    seedProfile(synthProfile(data));
    seedProfile(alternateProfile(data));
    fs.writeFileSync(credentials, 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: codex-synthetic-deepseek-key\n', { flag: 'wx' });
  }
  return {
    credentialAccess: () => credentialReads, run: verifyDaily,
    pickOfficialProfile: () => ['failure', 'reopen'].includes(verify) && ++profilePicks === 1 ? alternateProfile(data) : synthProfile(data),
  };
}

function plain(file, limit) {
  const info = fs.lstatSync(file);
  assert(info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && info.size <= limit &&
    fs.realpathSync.native(file).toLowerCase() === file.toLowerCase(), 'unexpected verification fixture path');
}

async function within(promise) {
  let timer;
  try { return await Promise.race([promise, new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(Error('owned CDP command timed out')), 4000);
  })]); }
  finally { clearTimeout(timer); }
}

async function verifyDaily({ owner, verify, evidence, data, state, facts }) {
  assert(['create', 'reopen', 'failure', 'tool', 'tool-reopen'].includes(verify) && !owner.isVisible());
  const root = path.dirname(path.dirname(evidence));
  data ??= path.join(root, 'synthetic-data');
  assert.equal(data, path.join(root, 'synthetic-data'));
  assert.equal(path.basename(evidence), 'verify-' + verify);
  const contents = owner.webContents, input = contents.debugger;
  const cdp = (method, params) => within(input.sendCommand(method, params));
  const evaluate = source => within(contents.executeJavaScript(source));
  let step = 'attach', lastControl, drift;
  let canaryRequests = 0;
  function trackMarkdownRequests(_event, method, params) {
    if (method === 'Network.requestWillBeSent' && params?.request?.url?.includes('example.invalid/dsh-md-canary')) {
      canaryRequests++;
    }
  }
  async function until(read, label, ms = 18000) {
    const end = performance.now() + ms;
    do {
      const value = await read();
      if (value) return value;
      await delay(25);
    } while (performance.now() < end);
    throw Error(label);
  }
  async function click(selector) {
    await until(async () => {
      lastControl = await evaluate(`(() => {
        const node = document.querySelector(${JSON.stringify(selector)});
        if (!node) return null;
        node.scrollIntoView({block:'nearest', inline:'nearest'});
        const r = node.getBoundingClientRect(), x = Math.floor(r.x + r.width / 2), y = Math.floor(r.y + r.height / 2);
        const hit = document.elementFromPoint(x,y);
        return { x,y, rendered: !!(r.width && r.height), disabled: node.matches(':disabled'),
          inert: !!node.closest('[inert]'), targetHit: !!hit && node.contains(hit) };
      })()`);
      return lastControl && lastControl.rendered && !lastControl.disabled && !lastControl.inert && lastControl.targetHit;
    }, 'control not actionable: ' + selector, 5000);
    const args = { x: lastControl.x, y: lastControl.y, button: 'left', clickCount: 1 };
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...args, buttons: 1 });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...args, buttons: 0 });
  }
  const rows = () => evaluate(`[...document.querySelectorAll('#message-list [data-role]')].map(row => ({
    role: row.dataset.role, text: row.querySelector('.bubble')?.textContent
  }))`);
  const inspectMarkdown = () => evaluate(`(() => {
    const bubble = [...document.querySelectorAll('#message-list [data-role="assistant"] .bubble')].at(-1);
    if (!bubble) return null;
    return {
      text: bubble.textContent,
      strong: [...bubble.querySelectorAll('strong')].map(node => node.textContent),
      inlineCode: [...bubble.querySelectorAll('code')].filter(node => !node.closest('pre')).map(node => node.textContent),
      fencedCode: [...bubble.querySelectorAll('pre code')].map(node => node.textContent.trim()),
      activeElement: Boolean(bubble.querySelector('a,img,script,style,iframe,frame,svg,math,object,embed,form,link,video,audio,source,template')),
      activeAttribute: [...bubble.querySelectorAll('*')].some(node => [...node.attributes].some(attr =>
        /^(?:on|href$|src|poster$|style$|action$|formaction$)/i.test(attr.name)
      )),
      executed: globalThis.__DSH_MD_CANARY__ === true,
    };
  })()`);
  async function requireSafeMarkdown(expectedDigest = null) {
    const answer = await until(async () => {
      const item = await inspectMarkdown();
      return item?.text?.startsWith(ANSWER_PREFIX) && item.fencedCode.length === 1 ? item : null;
    }, 'Markdown answer missing');
    assert.deepEqual(answer.strong, [BOLD]);
    assert.deepEqual(answer.inlineCode, ['**代码字面量**']);
    assert.deepEqual(answer.fencedCode, ['**围栏字面量**']);
    assert(answer.text.includes('**字面星号**') && !answer.text.includes('**' + BOLD + '**'));
    assert(answer.text.includes('<script>globalThis.__DSH_MD_CANARY__ = true</script>'));
    assert(!answer.activeElement && !answer.activeAttribute && !answer.executed && canaryRequests === 0);
    const digest = hash(JSON.stringify(answer));
    if (expectedDigest) assert.equal(digest, expectedDigest, 'live and reloaded Markdown projections differ');
    return digest;
  }
  const sidebar = () => evaluate(`(() => {
    const empty = document.getElementById('daily-dsh-history-empty');
    return {
      rows: [...document.querySelectorAll('#daily-dsh-history [data-slot]')].map(row => ({
        slot: row.dataset.slot, status: row.dataset.status,
        label: row.textContent, disabled: row.matches(':disabled'),
        current: row.getAttribute('aria-current') === 'true',
      })),
      empty: { visible: !empty.hidden, label: empty.textContent },
    };
  })()`);
  const hostPluginPanel = () => evaluate(`(() => {
    const panel = document.getElementById('daily-dsh-host-plugin-status');
    return {
      visible: panel.getBoundingClientRect().height > 0,
      note: document.getElementById('daily-dsh-host-plugin-note').textContent,
      rows: [...document.querySelectorAll('#daily-dsh-host-plugin-list > li')].map(item => ({
        enabled: item.dataset.enabled, phase: item.dataset.phase, text: item.textContent,
      })),
      actions: panel.querySelectorAll('a,button,input,select,textarea').length,
    };
  })()`);
  async function requireNoHostPluginSnapshot() {
    await until(async () => {
      const panel = await hostPluginPanel();
      return state().hostPluginStatus === null && panel.visible && !panel.rows.length &&
        /没有.*启动快照/.test(panel.note) && panel.actions === 0;
    }, 'unowned or closed worker must not leave a plugin snapshot');
  }
  async function requireRunningHostPlugins() {
    const status = await until(() => state().hostPluginStatus?.some(row =>
      row.entryId === 'acp' && row.moduleName === '@deepseek-ai/dsh-acp' && row.enabled && row.fiberPhase === 'active') &&
      state().hostPluginStatus, 'active ACP should have a native Loader snapshot');
    assert(status.length > 1 && status.every(row => Object.keys(row).length === 4 && typeof row.enabled === 'boolean'));
    const panel = await until(async () => {
      const value = await hostPluginPanel();
      return value.visible && value.rows.length === status.length && value;
    }, 'native host startup rows must be visible in settings');
    assert.equal(panel.actions, 0);
    assert(panel.rows.some(row => row.enabled === 'true' && row.phase === 'active' && row.text.includes('@deepseek-ai/dsh-acp')));
    return status.length;
  }
  async function requireHistoryRow(slot, status, current) {
    const active = status === 'active';
    const matching = await until(async () => {
      const view = await sidebar();
      const matches = view.rows.filter(row => row.slot === slot);
      const accurateNote = active ? view.empty.visible && /当前会话正常关闭/.test(view.empty.label) : !view.empty.visible;
      return accurateNote && matches.length === 1 && matches[0].status === status &&
        matches[0].current === current && matches[0].disabled === active && matches[0];
    }, 'history did not update to ' + status);
    assert.match(matching.label, active ? /当前会话/ : /已保存/);
    return matching;
  }
  const inspectTurn = () => evaluate(`(() => {
    const chat = document.getElementById('message-list');
    const blocks = [...chat.querySelectorAll('details.daily-dsh-turn-process')];
    const details = blocks.at(-1);
    const terminal = [...chat.querySelectorAll('.daily-dsh-turn-status')].at(-1);
    return {
      details: blocks.length,
      afterUser: details?.previousElementSibling?.dataset.role === 'user',
      beforeReply: details?.nextElementSibling?.dataset.role === 'assistant',
      insideChat: details?.parentElement === chat,
      open: details?.open ?? false, status: details?.dataset.status ?? null,
      tools: [...(details?.querySelectorAll('li[data-kind]') ?? [])].map(row => ({
        kind: row.dataset.kind, status: row.dataset.status ?? null, category: row.dataset.category ?? null,
      })),
      terminal: terminal ? { status: terminal.dataset.status, text: terminal.textContent,
        afterUser: terminal.previousElementSibling?.dataset.role === 'user' } : null,
      privateText: /SYNTHETIC_RAW_REASONING_NOT_FOR_UI|SYNTHETIC_PRIVATE_TOOL|synthetic-signature|operation.{0,10}status|unlisted-fixture|AA==/.test(chat.textContent),
    };
  })()`);
  const toolTurns = () => evaluate(`[...document.querySelectorAll('#message-list > details.daily-dsh-turn-process')].map(block => ({
    question: block.previousElementSibling?.dataset.role === 'user' ? block.previousElementSibling.querySelector('.bubble')?.textContent : null,
    answer: block.nextElementSibling?.dataset.role === 'assistant' ? block.nextElementSibling.querySelector('.bubble')?.textContent : null,
    open: block.open, status: block.dataset.status,
    results: [...block.querySelectorAll('li[data-kind="tool"]')].map(row => ({
      status: row.dataset.status,
      text: row.querySelector('.daily-dsh-tool-result')?.textContent ?? null,
      hasMarkup: !!row.querySelector('.daily-dsh-tool-result *'),
    }))
  }))`);
  async function completedToolTurns(count) {
    const turns = await until(async () => {
      const value = await toolTurns();
      return value.length === count && value.every(row => row.answer && row.status === 'completed') ? value : null;
    }, 'completed replies must keep their own inline tool rows');
    assert.equal((await inspectTurn()).privateText, false);
    assert(turns.every(row => row.results.every(result => !result.hasMarkup)), 'tool text must remain inert');
    return turns;
  }
  function assertFirstToolTurn(turn, secondResult, open = false) {
    assert.equal(turn.question, TOOLS);
    assert.equal(turn.answer, TOOLS_ANSWER);
    assert.equal(turn.open, open);
    assert.deepEqual(turn.results.map(row => [row.status, row.text]), [
      ['completed', FIXTURE_RESULT], ['completed', secondResult], ['failed', null],
      ['completed', null], ['completed', null], ['completed', null],
    ]);
  }
  function assertSecondToolTurn(turn, open = false) {
    assert.equal(turn.question, TOOLS_NEXT);
    assert.equal(turn.answer, TOOLS_NEXT_ANSWER);
    assert.equal(turn.open, open);
    assert.deepEqual(turn.results.map(row => [row.status, row.text]), [['completed', FIXTURE_RESULT]]);
  }
  async function optionByInput(selector) {
    const before = await until(() => evaluate(`(() => {
      const node = document.querySelector(${JSON.stringify(selector)});
      if (!node || node.disabled || node.selectedIndex < 0 || node.options.length < 2) return null;
      const from = node.selectedIndex, to = from === 0 ? 1 : from - 1;
      node.addEventListener('change', event => node.dataset.verifyTrusted = String(event.isTrusted), {once:true});
      node.focus({preventScroll:true});
      return {from,to,target:node.options[to].value, focused:node===document.activeElement};
    })()`), 'negotiated option unavailable: ' + selector);
    assert.equal(before.focused,true);
    const next = before.to > before.from;
    const key = { key: next ? 'ArrowDown' : 'ArrowUp', code: next ? 'ArrowDown' : 'ArrowUp',
      windowsVirtualKeyCode: next ? 40 : 38, nativeVirtualKeyCode: next ? 40 : 38 };
    await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(selector)}).dataset.verifyTrusted`), 'true');
    return before.target;
  }
  const expectedUser = { role: 'user', text: START };
  async function typeAndSend(text) {
    await click('#chat-input');
    await cdp('Input.insertText', { text });
    assert.equal(await evaluate("document.getElementById('chat-input').value"), text);
    await click('#send-button');
  }
  function prior(phase) {
    const dir = path.join(root, 'runs', 'verify-' + phase);
    const read = name => {
      const file = path.join(dir, name);
      plain(file, 65536);
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    };
    const result = read('app-result.json'), outer = read('outer.json');
    assert.equal(result.pid, outer.mainPid);
    assert(result.passed && result.cleanupConfirmed && result.verification?.passed &&
      outer.exited && outer.dualPipeEof && !outer.forcedMainTermination && !outer.timeout && !outer.failure);
    assert.equal(outer.exitCode, 0);
    return result.verification;
  }
  function receipt() {
    assert.equal(facts().ownedStarts, 1);
    assert.equal(facts().receipts.length, 1);
    const row = facts().receipts[0];
    assert(row.process.exitObserved && row.process.stdoutEof && row.process.stderrEof && !row.process.forced);
    return row;
  }
  function fixedDrift() {
    const file = synthPatch(data);
    plain(file, 4096);
    const baseline = Buffer.from(FIXTURE_PATCH);
    const original = fs.readFileSync(file);
    assert(original.equals(baseline), 'unexpected synthetic patch content');
    fs.writeFileSync(path.join(evidence, 'synthetic-profile.before.yml'), original, { flag: 'wx' });
    fs.appendFileSync(file, '    thinking: disabled\n');
    return { before: hash(original), after: hash(fs.readFileSync(file)) };
  }
  try {
    input.attach('1.3');
    await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
    if (verify === 'create' || verify === 'reopen') {
      input.on('message', trackMarkdownRequests);
      await cdp('Network.enable');
    }
    await until(() => evaluate("document.getElementById('daily-dsh-model')?.options.length === 2"), 'formal DSH chat UI unavailable');
    assert.equal(await evaluate("document.getElementById('daily-dsh-model').closest('dialog')?.id"), 'daily-dsh-settings-dialog');
    assert.equal(await evaluate("!!document.getElementById('daily-dsh-activity')"), false, 'global activity panel must be absent');
    assert.equal(await evaluate("document.querySelectorAll('#computer-assist-status,#computer-events-details,#computer-observation-details').length"),
      0, 'legacy computer process controls must be absent from the daily DOM');
    assert.equal(facts().ownedStarts, 0);
    assert.equal(facts().mainCredentialAccess, 0);
    assert.equal(state().hostPluginStatus, null);
    if (verify === 'tool-reopen') {
      step = 'tool_history_after_restart';
      const saved = prior('tool');
      assert(saved.phase === 'tool' && UUID.test(saved.slot) && saved.replayWorkerExited && Number.isInteger(saved.replayPid));
      assert.equal(state().session, null);
      await click(`#daily-dsh-history [data-slot="${saved.slot}"]`);
      const offline = await completedToolTurns(2);
      assertFirstToolTurn(offline[0], null);
      assertSecondToolTurn(offline[1]);
      await click('#message-list > details.daily-dsh-turn-process:last-of-type > summary');
      assertSecondToolTurn((await toolTurns())[1], true);
      assert.equal(await evaluate(`document.querySelector('#message-list > details.daily-dsh-turn-process:last-of-type .daily-dsh-tool-result')
        .getBoundingClientRect().height > 0`), true);
      assert.equal(state().session, null);
      assert.equal(facts().ownedStarts, 0);
      assert.equal(facts().replayStarts, 0);
      assert.equal(facts().mainCredentialAccess, 0);
      return { passed: true, phase: verify, slot: saved.slot, historyStartedNoWorker: true,
        matchedResultsRestoredAndExpandable: 2, replacedResultOmitted: true, rawToolDataOmitted: true };
    }
    if (verify === 'tool') {
      step = 'synthetic_tool_process';
      await click('#daily-dsh-settings');
      if (state().selection?.mode === 'official') await click('#daily-dsh-use-local');
      else if (!state().selection) await click('#daily-dsh-save-model');
      await until(() => state().selection?.mode === 'local', 'local fixture profile not selected');
      await click('#daily-dsh-settings-close');
      await typeAndSend(TOOLS);
      step = 'markdown_while_streaming';
      await until(async () => {
        const row = await inspectMarkdown();
        return row?.text === TOOL_REPLY_PREFIX + '*' && row.strong.length === 0 &&
          !facts().trace.some(event => event.type === 'prompt_settled');
      }, 'in-flight unclosed bold marker must stay literal');
      await until(async () => {
        const row = await inspectMarkdown();
        return row?.text === TOOL_REPLY_PREFIX + '**' + TOOL_BOLD + '*' && row.strong.length === 0 &&
          !facts().trace.some(event => event.type === 'prompt_settled');
      }, 'split closing marker rendered before its complete pair');
      step = 'synthetic_tool_process';
      await until(() => facts().trace.some(row => row.type === 'prompt_settled' && row.stopReason === 'end_turn'), 'synthetic tool turn did not settle');
      const first = (await completedToolTurns(1))[0];
      assertFirstToolTurn(first, FIXTURE_RESULT);
      assert.deepEqual((await inspectMarkdown()).strong, [TOOL_BOLD]);
      assert(facts().activity.filter(row => row.kind === 'tool' && row.turnBound).length >= 2);
      step = 'different_visible_turn_during_completion';
      await typeAndSend(TOOLS_NEXT);
      await until(async () => {
        const turns = await toolTurns();
        return turns.length === 2 && turns[1].question === TOOLS_NEXT && turns[1].status === 'running' &&
          turns[1].results.length === 1 && turns[1].results[0].text === null;
      }, 'second call did not stay pending');
      await click('#message-list > details.daily-dsh-turn-process:first-of-type > summary');
      assertFirstToolTurn((await toolTurns())[0], FIXTURE_RESULT, true);
      await until(async () => {
        const turns = await toolTurns();
        return turns[0].open && turns[0].results[1].text === null && turns[1].results[0].text === null;
      }, 'late replacement must remove only the first turn result while the second is still pending');
      const live = await completedToolTurns(2);
      assertFirstToolTurn(live[0], null, true);
      assertSecondToolTurn(live[1]);
      assert.equal(facts().trace.filter(row => row.type === 'prompt_settled' && row.stopReason === 'end_turn').length, 2);
      step = 'synthetic_worker_shutdown_and_durable_binding';
      const session = state().session;
      await click('#daily-dsh-new');
      await until(() => state().phase === 'idle' && state().history.some(row => row.slot === session.slot), 'synthetic tool turn not saved');
      await click(`#daily-dsh-history [data-slot="${session.slot}"]`);
      const closedHistory = await completedToolTurns(2);
      assertFirstToolTurn(closedHistory[0], null);
      assertSecondToolTurn(closedHistory[1]);
      assert.equal(state().session, null);
      assert.equal(facts().ownedStarts, 0);
      assert.equal(facts().replayStarts, 1);
      assert.equal(facts().receipts.length, 1);
      const closed = facts().receipts[0];
      assert(closed.sessionClosed && closed.cleanupConfirmed && closed.process.exitObserved && closed.process.stdoutEof &&
        closed.process.stderrEof && !closed.process.forced && closed.process.exitCode === 0 && closed.process.pid > 0);
      assert.equal(facts().mainCredentialAccess, 0);
      return { passed: true, phase: verify, slot: session.slot, rawToolDataOmitted: true, toolExecuted: false,
        markdownChunkedDelimiters: true, resultStayedOnOwningTurn: true, replacedResultRemovedFromFirstTurn: true,
        historyStartedNoWorker: true, replayWorkerExited: true, replayPid: closed.process.pid };
    }
    if (verify === 'create') {
      step = 'choose_default';
      assert.equal(state().selection, null);
      assert((await sidebar()).empty.visible && (await sidebar()).rows.length === 0);
      await click('#daily-dsh-settings');
      await requireNoHostPluginSnapshot();
      await click('#daily-dsh-choose-official');
      await until(() => state().selection?.mode === 'official', 'official profile not remembered');
      await until(() => evaluate(`(() => {
        const node = document.getElementById('daily-dsh-model');
        return !node.disabled && node.value === 'deepseek-flash' && node.options[1]?.value === 'deepseek-v4-pro';
      })()`), 'official model control not ready after profile selection');
      // Keep the select closed, give it focus without changing value, then
      // use Chromium input and require a trusted native change event.
      await evaluate(`(() => {
        const node = document.getElementById('daily-dsh-model');
        node.addEventListener('change', event => node.dataset.verifyTrusted = String(event.isTrusted));
        node.focus({preventScroll:true});
        return node === document.activeElement;
      })()`).then(value => assert.equal(value, true));
      const key = { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40, nativeVirtualKeyCode: 40 };
      await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key });
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
      assert.deepEqual(await evaluate(`(() => {const node = document.getElementById('daily-dsh-model');
        return [node.value, node.dataset.verifyTrusted];})()`), ['deepseek-v4-pro', 'true']);
      await click('#daily-dsh-save-model');
      await until(() => state().selection?.model === 'deepseek-v4-pro', 'model selection not persisted');
      assert.equal(state().authorized, false);
      assert.equal(facts().ownedStarts, 0);
      await click('#daily-dsh-settings-close');
      step = 'deny_first_send';
      await typeAndSend(START);
      await until(async () => /未授权/.test(await evaluate("document.getElementById('daily-dsh-status').textContent")), 'refusal not displayed');
      assert.equal(facts().ownedStarts, 0);
      assert.equal(facts().mainCredentialAccess, 0);
      assert.equal(state().authorized, false);
      assert.equal(await evaluate("document.getElementById('chat-input').value"), START);
      step = 'prompt_and_activity';
      await click('#send-button');
      await until(() => facts().trace.some(row => row.type === 'prompt_settled' && row.stopReason === 'end_turn'), 'no matching synthetic turn');
      assert.equal(state().authorized, true);
      assert.equal(facts().ownedStarts, 1);
      assert.deepEqual(facts().trace.filter(row => row.type === 'synthetic_scope_confirmation').map(row => [row.allowed,row.official]), [[false,true],[true,true]]);
      const session = state().session;
      assert(UUID.test(session.id) && UUID.test(session.slot));
      assert.equal(session.slot, facts().slot);
      await until(async () => (await rows()).length === 2, 'transcript missing');
      assert.deepEqual((await rows())[0], expectedUser);
      step = 'safe_markdown_final_and_active_history';
      const markdownDigest = await requireSafeMarkdown();
      await requireHistoryRow(session.slot, 'active', true);
      step = 'native_host_plugin_snapshot';
      await click('#daily-dsh-settings');
      const nativeHostPluginRows = await requireRunningHostPlugins();
      await click('#daily-dsh-settings-close');
      step = 'simple_answer_and_config_options';
      const live = await inspectTurn();
      assert(live.details === 0 && live.terminal === null && !live.privateText, 'simple answers must not show empty or private process details');
      const nextModel = await optionByInput('#daily-dsh-session-model');
      await until(() => facts().trace.some(row => row.type === 'session_option_confirmed' && row.id === 'model' &&
        row.sessionId === session.id && row.value === nextModel), 'DSH model option not confirmed');
      assert.equal(state().session.options.find(row => row.id === 'model').currentValue,nextModel);
      assert.equal(state().selection.model,'deepseek-v4-pro');
      const nextEffort = await optionByInput('#daily-dsh-session-effort');
      await until(() => facts().trace.some(row => row.type === 'session_option_confirmed' && row.id === 'reasoning_effort' &&
        row.sessionId === session.id && row.value === nextEffort), 'DSH effort option not confirmed');
      assert.equal(state().session.options.find(row => row.id === 'reasoning_effort').currentValue,nextEffort);
      assert.equal(facts().trace.filter(row => row.type === 'prompt_sent').length,1);
      assert.equal(facts().mainCredentialAccess, 0);
      return { passed: true, phase: verify, slot: session.slot, sessionId: session.id, savedModel: 'deepseek-v4-pro',
        configureOnce: true, deniedWithoutStart: true, authorizedSeparately: true, twoMessages: true,
        simpleAnswerWithoutEmptyDetails: true, legacyProcessControlsAbsent: true, rawReasoningOmitted: true,
        confirmedModel: nextModel, confirmedEffort: nextEffort, markdownDigest, safeFinalMarkdown: true,
        markdownCanaryRequests: canaryRequests, ownedActiveHistoryRow: true, nativeHostPluginRows };
    }

    step = 'verify_reopen';
    const saved = prior('create');
    assert(saved.phase === 'create' && UUID.test(saved.slot) && UUID.test(saved.sessionId));
    assert.equal(state().selection?.model, saved.savedModel);
    assert.equal(state().authorized, true);
    assert.equal(facts().ownedStarts, 0);
    assert.equal(state().session, null);
    if (verify === 'reopen') {
      step = 'browse_saved_history';
      const recoverable = path.join(data, 'conversations', saved.slot, 'recoverable.json');
      plain(recoverable, 4096);
      await requireHistoryRow(saved.slot, 'closed', false);
      await click(`#daily-dsh-history [data-slot="${saved.slot}"]`);
      await until(async () => (await rows()).length === 2, 'local history missing');
      assert.deepEqual((await rows())[0], expectedUser);
      assert.match(saved.markdownDigest || '', /^[0-9a-f]{64}$/);
      await requireSafeMarkdown(saved.markdownDigest);
      await requireHistoryRow(saved.slot, 'closed', true);
      assert.match(await evaluate("document.getElementById('daily-dsh-status').textContent"), /未启动 DSH/);
      assert.equal(facts().slot, saved.slot);
      assert.equal(facts().ownedStarts, 0);
      assert.equal(state().session, null);
      assert.equal(facts().mainCredentialAccess, 0);
      const offline = await inspectTurn();
      assert(offline.details === 0 && offline.terminal === null && !offline.privateText);
      step = 'resume_and_cancel';
      await typeAndSend(FOLLOW);
      const waiting = await until(() => facts().trace.find(row => row.type === 'model_waiting'), 'resumed model did not reach in-flight delay');
      assert.equal(state().session?.id, saved.sessionId);
      assert.equal(state().session?.slot, saved.slot);
      assert.equal(waiting.sessionId, saved.sessionId);
      assert(state().hostPluginStatus?.some(row => row.entryId === 'acp' && row.fiberPhase === 'active'));
      step = 'resumed_history_while_claimed';
      assert.equal(fs.existsSync(recoverable), false, 'resumed session should use a claim, not pretend to remain recoverable');
      assert.deepEqual(state().history.find(row => row.slot === saved.slot), { slot: saved.slot, status: 'active' });
      await requireHistoryRow(saved.slot, 'active', true);
      step = 'resume_and_cancel';
      await click('#daily-dsh-cancel');
      const cancelled = await until(() => facts().trace.find(row => row.type === 'prompt_settled' && row.stopReason === 'cancelled'), 'cancellation not acknowledged');
      const cancel = facts().trace.filter(row => row.type === 'cancel_sent');
      assert.deepEqual(cancel.map(row => [row.requestId,row.sessionId]), [[waiting.requestId,saved.sessionId]]);
      assert.deepEqual([cancelled.requestId, cancelled.sessionId], [waiting.requestId, saved.sessionId]);
      assert.equal(facts().trace.filter(row => row.type === 'synthetic_scope_confirmation').length, 0);
      await until(async () => {
        const row = await inspectTurn();
        return row.details === 0 && row.terminal?.status === 'cancelled' && row.terminal.afterUser && !row.privateText;
      }, 'cancelled no-tool turn must show a plain inline status without details');
      step = 'close_from_chat';
      await click('#daily-dsh-new');
      await until(() => state().phase === 'idle' && !state().session && state().history.some(row => row.slot === saved.slot) &&
        facts().receipts.length === 1, 'cancelled conversation was not closed and saved');
      plain(recoverable, 4096);
      await requireHistoryRow(saved.slot, 'closed', false);
      const closed = receipt();
      assert(closed.sessionClosed && closed.cleanupConfirmed && closed.process.exitCode === 0);
      assert.equal(closed.audit.closed.counts.fixtureDelayAborted, 1);
      assert.equal(closed.audit.closed.counts.network, 0);
      assert.equal(closed.audit.closed.counts.officialRequests, 0);
      assert.equal(closed.audit.closed.counts.simulatedRequests, 1);
      assert(closed.audit.closed.counts.credentialReads > 0);
      await click(`#daily-dsh-history [data-slot="${saved.slot}"]`);
      await until(async () => {
        const row = await inspectTurn();
        // This provider abort persists as "aborted" in rc.2 JSONL, even when
        // the live ACP cancel is matched. The saved record alone cannot prove why.
        return row.details === 0 && row.terminal?.status === 'failed' && row.terminal.text === '本轮未确认完成' &&
          row.terminal.afterUser && !row.privateText;
      }, 'durable abort must restore as an unconfirmed plain status');
      await click('#daily-dsh-new');
      await until(() => !state().selectedSlot && state().phase === 'idle', 'new conversation was not ready after browsing history');
      step = 'host_plugin_snapshot_does_not_cross_profile';
      await click('#daily-dsh-settings');
      await requireNoHostPluginSnapshot();
      await click('#daily-dsh-choose-official');
      await until(() => state().phase === 'idle' && state().selection?.profileId === 'synthetic-profile-alt',
        'second profile was not selected');
      await requireNoHostPluginSnapshot();
      await click('#daily-dsh-choose-official');
      await until(() => state().phase === 'idle' && state().selection?.profileId === 'synthetic-profile',
        'original profile was not restored');
      await requireNoHostPluginSnapshot();
      if (state().selection.model !== saved.savedModel) {
        assert.equal(await optionByInput('#daily-dsh-model'), saved.savedModel);
        await click('#daily-dsh-save-model');
        await until(() => state().phase === 'idle' && state().selection.model === saved.savedModel, 'default model was not restored');
      }
      await click('#daily-dsh-settings-close');
      assert.equal(facts().ownedStarts, 1);
      step = 'changed_scope_requires_new_grant';
      drift = fixedDrift();
      await typeAndSend(FAIL);
      await until(async () => /未授权/.test(await evaluate("document.getElementById('daily-dsh-status').textContent")), 'changed scope did not re-prompt');
      assert.deepEqual(facts().trace.filter(row => row.type === 'synthetic_scope_confirmation').map(row => [row.allowed,row.official]), [[false,true]]);
      assert.equal(facts().ownedStarts, 1);
      assert.equal(facts().mainCredentialAccess, 0);
      return { passed: true, phase: verify, slot: saved.slot, sessionId: saved.sessionId, savedModel: saved.savedModel,
        localHistoryOpenedWithNoWorker: true, historyWithoutEmptyDetails: true, resumedOnlyOnSend: true,
        matchedCancellation: true, cancelPlainInlineStatus: true, historyAbortUnconfirmed: true,
        cleanClose: true, changedScopeDeniedWithoutStart: true, drift, safeMarkdownReopenMatches: true,
        markdownCanaryRequests: canaryRequests, resumedSidebarWhileClaimed: true, sidebarRefreshedAfterCleanClose: true,
        noHostPluginSnapshotAcrossProfiles: true };
    }

    step = 'scope_isolation_without_worker';
    await requireHistoryRow(saved.slot, 'closed', false);
    await click('#daily-dsh-settings');
    await click('#daily-dsh-choose-official');
    await until(() => state().phase === 'idle' && state().selection?.profileId === 'synthetic-profile-alt',
      'alternate synthetic profile not selected');
    assert.equal(state().selection.provider, 'deepseek-official');
    assert.equal(state().authorized, false);
    assert.equal(state().history.some(row => row.slot === saved.slot), false);
    const scoped = await until(async () => {
      const view = await sidebar();
      return view.empty.visible && view.rows.length === 0 ? view : null;
    }, 'alternate profile should have its own empty history');
    assert.match(scoped.empty.label, /当前 profile/);
    assert.deepEqual(await evaluate(`window.whaleDailyDsh.open(${JSON.stringify(saved.slot)})`),
      { ok: false, code: 'dsh_history_unavailable' });
    assert.equal(state().selectedSlot, null);
    assert.equal(state().session, null);
    await click('#daily-dsh-choose-official');
    await until(() => state().phase === 'idle' && state().selection?.profileId === 'synthetic-profile',
      'original synthetic profile not restored');
    await click('#daily-dsh-settings-close');
    await requireHistoryRow(saved.slot, 'closed', false);
    assert.equal(facts().ownedStarts, 0);
    assert.equal(facts().mainCredentialAccess, 0);
    step = 'synthetic_failure';
    assert.equal(prior('reopen').sessionId, saved.sessionId);
    assert.equal(state().selectedSlot, null);
    plain(synthCredential(data), 4096);
    fs.writeFileSync(synthCredential(data), '[malformed synthetic YAML\n', { flag: 'w' });
    await typeAndSend(FAIL);
    await until(() => state().phase === 'failed' && facts().receipts.length === 1, 'startup failure not contained');
    await click('#daily-dsh-settings');
    await requireNoHostPluginSnapshot();
    await click('#daily-dsh-settings-close');
    assert.equal(facts().trace.some(row => row.type === 'prompt_sent'), false);
    const failed = receipt();
    assert.equal(failed.cleanupConfirmed, false);
    assert.equal(failed.process.exitCode, 72);
    assert.equal(failed.audit.closed?.reason, 'startup_failed');
    assert.equal(failed.audit.closed?.counts?.created, 0);
    assert.equal(failed.audit.closed?.counts?.network, 0);
    assert.equal(failed.audit.closed?.counts?.credentialReads, 1);
    assert.equal(facts().trace.some(row => row.type === 'official_credential_unavailable'), true);
    assert.equal(failed.audit.closed?.counts?.officialRequests, 0);
    assert.equal(failed.audit.closed?.counts?.simulatedRequests, 0);
    assert.equal(facts().mainCredentialAccess, 0);
    assert.equal(await evaluate("document.getElementById('chat-input').value"), FAIL);
    assert.equal(await evaluate("document.getElementById('send-button').disabled"), true);
    assert(state().history.some(row => row.slot === saved.slot));
    await until(async () => {
      const row = await inspectTurn();
      return row.details === 0 && row.terminal?.status === 'failed' && row.terminal.afterUser && !row.privateText;
    }, 'failed no-tool turn must show a plain inline status without details');
    return { passed: true, phase: verify, containedFailureVerified: true, startupExit: 72, retainedDraft: true,
      priorHistoryPreserved: true, failurePlainInlineStatus: true, actualPromptSent: false,
      sameProviderProfileIsolated: true, directForeignOpenRejected: true, switchAndBrowseStartedNoWorker: true };
  } catch (error) {
    fs.writeFileSync(path.join(evidence, 'verification-failure.json'), JSON.stringify({
      step, error: String(error.message).slice(0, 240), control: lastControl, drift,
    }, null, 2) + '\n', { flag: 'wx' });
    throw error;
  } finally {
    input.removeListener('message', trackMarkdownRequests);
    if (input.isAttached()) input.detach();
  }
}

module.exports = { prepareVerification };
