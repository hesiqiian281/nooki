'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { installComputerTaskUI } = require('../ui/computer-task-ui');
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { resolve, promise }; }

test('host result labels distinguish returned search, actual cancel, refusal and uncertain send in both entry paths', async t => {
  const cases = [
    [{ ok: true, code: 'web_search_results_read', outcome: 'partial', goalVerified: false, text: '有限搜索摘要' }, 'search_results'],
    [{ ok: false, code: 'site_transaction_cancelled', error: '你已取消；未发送' }, 'cancelled'],
    [{ ok: false, code: 'site_transaction_not_sent', error: '未获有效批准；未发送' }, 'stopped'],
    [{ ok: false, code: 'site_transaction_uncertain', error: '结果未核实' }, 'uncertain'],
    [{ ok: false, code: 'browser_cleanup_uncertain', error: '资源退出未核实' }, 'uncertain'],
    [{ ok: false, code: 'site_input_uncertain', error: '输入写后状态未核实' }, 'uncertain'],
    [{ ok: true, code: 'site_transaction_business_verified', goalVerified: false, text: '有限业务回执' }, 'business_verified'],
    [{ ok: false, code: 'web_search_results_read', error: '浏览器退出未核实' }, 'failed'],
    [{ ok: true, outcome: 'partial', goalVerified: false, text: '普通加载' }, 'partial'],
    [{ ok: false, code: 'site_transaction_cancelled', uncertain: true, error: '结果不确定' }, 'uncertain'],
  ];
  for (const prepared of [true, false]) for (const [result, expected] of cases) {
    const h = host(); t.after(h.cleanup); h.operate(); await h.ui.refresh();
    h.element('chat-input').value = '合成任务';
    if (prepared) h.api.prepareComputerTask = async () => result;
    else { delete h.api.prepareComputerTask; h.api.startComputerTask = async () => result; }
    await h.ui.submit(); assert.equal(h.messages.at(-1)[0], expected, `${prepared}:${JSON.stringify(result)}`);
    assert.equal(h.ui.active, false); assert.equal(h.element('send-button').disabled, false);
    if (expected === 'search_results') assert.equal(h.element('chat-input').value, '合成任务', 'partial task remains editable');
  }
});

test('task echoes once before pending preparation settles; duplicate or invalid sends never echo', async t => {
  const echoed = [], pending = deferred(), h = host({ submitted: text => echoed.push(text) }); t.after(h.cleanup);
  h.operate(); h.api.prepareComputerTask = () => pending.promise;
  h.element('chat-input').value = '<b>测试任务</b>';
  const sending = h.ui.submit(); assert.deepEqual(echoed, ['<b>测试任务</b>']); assert.equal(h.ui.active, true);
  await h.ui.submit(); assert.equal(echoed.length, 1);
  pending.resolve({ ok: false, error: '未执行' }); await sending;
  assert.deepEqual(h.messages.at(-1), ['failed', '未执行']);
  h.element('chat-input').value = ''; await h.ui.submit(); assert.equal(echoed.length, 1);
});

test('invalid budget, context and running task cannot create optimistic messages', async t => {
  for (const variant of ['budget', 'context', 'busy']) {
    const echoed = [], h = host({ submitted: text => echoed.push(text),
      ...(variant === 'budget' ? { limits: () => ({ maxSteps: 999, maxDurationSeconds: 120 }) } : {}),
      ...(variant === 'busy' ? { busy: () => true } : {}) }); t.after(h.cleanup);
    h.operate(); h.element('chat-input').value = '测试任务'; if (variant === 'context') h.context();
    await h.ui.submit(); assert.equal(echoed.length, 0);
  }
});

test('pending browser exit stays stopping unless a later native terminal status already arrived', async t => {
  for (const nativeStatus of ['resolving', 'stopping', 'stopped', 'uncertain']) {
    const h = host({ currentStatus: () => nativeStatus }); t.after(h.cleanup);
    h.api.prepareComputerTask = async () => ({ ok: false, code: 'browser_cleanup_pending', error: '合成退出等待', goalVerified: false });
    h.operate(); h.element('chat-input').value = '在独立受控浏览器查看 https://example.com/';
    await h.ui.submit(); assert.equal(h.messages.at(-1)[0], ['stopped', 'uncertain'].includes(nativeStatus) ? nativeStatus : 'stopping');
    assert.equal(h.calls.filter(row => row && typeof row === 'object').length, 0);
  }
});
test('B5b3f web quota/cleanup failure is explained before submission without telling user to reconfigure app grants', async t => {
  const h = host(); t.after(h.cleanup);
  h.element('computer-input-mode').value = 'observe-web'; h.element('computer-input-mode').fire('change');
  h.element('computer-web-url').value = 'https://www.microsoft.com/';
  for (const reason of ['profile_limit', 'cleanup_failed']) {
    const message = reason === 'profile_limit' ? '页面配额已满' : '页面清理未确认';
    h.api.computerV2Settings = async () => ({ ready: true, webReady: false, apps: [], webReadiness: { available: false, reason, message } });
    await h.ui.refresh(); assert.equal(h.element('computer-policy-summary').textContent, message);
    await h.ui.submit(); assert.equal(h.messages.at(-1), message); assert.equal(h.calls.length, 0);
    assert.equal(h.ui.active, false); assert.equal(h.element('send-button').disabled, false);
  }
});
test('web mode sends only URL/question, uses separate readiness and displays inert transient answer', async t => {
  const h = host(); t.after(h.cleanup);
  h.api.computerV2Settings = async () => ({ ready: false, webReady: true, apps: [] });
  h.api.startComputerTask = async payload => { h.calls.push(payload); return { ok: true, text: '<img src=x onerror=alert(1)>' }; };
  h.element('computer-input-mode').value = 'observe-web'; h.element('computer-input-mode').fire('change');
  await h.ui.refresh(); assert.equal(h.element('computer-web-url-row').hidden, false);
  h.element('computer-web-url').value = 'https://www.microsoft.com/';
  h.element('chat-input').value = '说说可见内容';
  h.element('computer-target-choice').value = 'a'.repeat(48); h.element('computer-target-choice').hidden = false;
  await h.ui.submit();
  assert.deepEqual(h.calls, [{ protocolVersion: 2, mode: 'operate', task: '说说可见内容', resource: 'web-page-observe', url: 'https://www.microsoft.com/' }]);
  assert.equal(h.element('computer-web-answer-text').textContent, '<img src=x onerror=alert(1)>');
  assert.equal(h.element('computer-web-answer').hidden, false);
  h.element('computer-input-mode').value = 'chat'; h.element('computer-input-mode').fire('change');
  assert.equal(h.element('computer-web-answer-text').textContent, ''); assert.equal(h.element('computer-web-answer').hidden, true);
});
test('invalid URL or missing separate readiness never starts progress or leaves composer locked', async t => {
  const h = host(); t.after(h.cleanup);
  h.api.computerV2Settings = async () => ({ ready: true, webReady: true, apps: [] });
  h.element('computer-input-mode').value = 'observe-web'; h.element('computer-input-mode').fire('change');
  await h.ui.refresh(); h.element('computer-web-url').value = 'file:///D:/private'; await h.ui.submit();
  assert.equal(h.calls.length, 0); assert.equal(h.messages.some(row => Array.isArray(row)), false);
  assert.equal(h.ui.active, false); assert.equal(h.element('send-button').disabled, false);
  h.api.computerV2Settings = async () => ({ ready: true, webReady: false, apps: [] });
  await h.ui.refresh(); h.element('computer-web-url').value = 'https://www.microsoft.com/'; await h.ui.submit();
  assert.equal(h.calls.length, 0); assert.equal(h.messages.some(row => Array.isArray(row)), false);
});
function host(options = {}) {
  const elements = new Map(), calls = [], messages = [];
  const element = id => {
    if (!elements.has(id)) {
      const listeners = new Map(), span = { textContent: '' };
      elements.set(id, { value: '', hidden: true, disabled: false, options: [], textContent: '',
        querySelector: () => span, addEventListener: (name, fn) => listeners.set(name, fn),
        fire: name => listeners.get(name)?.(),
        add(row) { this.options.push(row); }, replaceChildren(...rows) { this.options = rows; this.value = ''; },
      });
    }
    return elements.get(id);
  };
  const api = {
    computerV2Settings: async () => { calls.push('settings'); return { ready: true, apps: [{ name: 'notepad' }], recipient: 'https://model.example', model: 'test' }; },
    startComputerTask: async payload => { calls.push(payload); return { ok: true }; },
    computerV2Discover: async () => ({ ok: true, candidates: [{ ref: 'a'.repeat(48), name: 'notepad', windowTitle: 'local' }] }),
    computerV2Configure: async ref => { calls.push(ref); return { ok: true }; },
    computerV2Revoke: async () => { calls.push('revoke'); return { ok: true }; },
  };
  const oldOption = globalThis.Option;
  globalThis.Option = class { constructor(text, value) { this.text = text; this.value = value; } };
  let context = false;
  const ui = installComputerTaskUI({ api, element, busy: () => false, hasContext: () => context,
    status: (...args) => messages.push(args), modeChanged: () => {}, toast: text => messages.push(text), ...options });
  return { api, ui, element, calls, messages, context: () => { context = true; },
    operate: () => { element('computer-input-mode').value = 'operate'; element('computer-input-mode').fire('change'); },
    cleanup: () => { globalThis.Option = oldOption; } };
}

function preparedUi(h, { authorized = false } = {}) {
  const prepared = [], answers = [], cancels = [];
  h.api.prepareComputerTask = async envelope => { prepared.push(envelope); return { ok: false, code: 'preparation_question', question: {
    requestId: envelope.requestId, ref: 'b'.repeat(48), expiresAtMs: Date.now() + 30000, message: '核对原任务',
    choices: [{ ref: 'a'.repeat(48), name: '合成编辑器', windowTitle: '合成窗口', kind: authorized ? 'approved' : 'installed', requiresAuthorization: !authorized }],
  } }; };
  h.api.answerComputerPreparation = async envelope => { answers.push(envelope); return { ok: true, text: '合成完成' }; };
  h.api.cancelComputerPreparation = async requestId => { cancels.push(requestId); return { ok: true }; };
  return { prepared, answers, cancels };
}

test('conversation composer clears on send without invalidating the original prepared question', async t => {
  const echoed = [], h = host({ clearOnSubmit:true, submitted: value => echoed.push(value) }); t.after(h.cleanup);
  h.operate(); const p = preparedUi(h,{authorized:true});
  h.element('chat-input').value = '原任务'; await h.ui.submit();
  assert.equal(h.element('chat-input').value, ''); assert.equal(h.element('chat-input').readOnly, false);
  assert.equal(h.element('computer-question').hidden, false);
  h.element('computer-target-choice').value = 'a'.repeat(48);
  await h.element('computer-question-authorize').fire('click');
  assert.equal(p.answers.length,1); assert.equal(p.answers[0].task,'原任务');
  assert.deepEqual(echoed,['原任务']); assert.equal(p.cancels.length,0);
});

test('edits after cleared send cancel only the old preparation and cannot answer it with a new draft', async t => {
  const h = host({ clearOnSubmit:true }); t.after(h.cleanup); h.operate(); const p = preparedUi(h,{authorized:true});
  h.element('chat-input').value='原任务';await h.ui.submit();
  h.element('chat-input').value='另一个任务';h.element('chat-input').fire('input');
  h.element('computer-target-choice').value='a'.repeat(48);
  await h.element('computer-question-authorize').fire('click');
  assert.equal(p.answers.length,0); assert.deepEqual(p.cancels,[p.prepared[0].requestId]);
  assert.equal(h.element('chat-input').value,'另一个任务');
});

test('cleared composer restores an underspecified task for editing, never auto-retries or reports success', async t => {
  const h = host({ clearOnSubmit:true }); t.after(h.cleanup);h.operate();let calls=0;
  h.api.prepareComputerTask=async()=>{calls++;return {ok:false,needsInformation:true,error:'请补充目标'};};
  h.element('chat-input').value='打开应用';await h.ui.submit();
  assert.equal(h.element('chat-input').value,'打开应用');assert.equal(h.element('chat-input').readOnly,false);
  assert.equal(h.messages.at(-1)[0],'failed');assert.equal(calls,1);
});

test('business receipt is displayed consistently in prepared and legacy paths, never inferred from HTTP or prose', async t => {
  for (const prepared of [false, true]) for (const [result, expected] of [
    [{ ok: true, outcome: 'partial', code: 'site_transaction_business_verified', goalVerified: false }, 'business_verified'],
    [{ ok: true, outcome: 'partial', code: 'site_transaction_response_received', goalVerified: false }, 'partial'],
    [{ ok: true, outcome: 'partial', text: '本次业务已核验' }, 'partial'],
    [{ ok: false, code: 'site_transaction_business_verified' }, 'failed'],
    [{ ok: false, uncertain: true, code: 'site_transaction_business_verified' }, 'uncertain'],
  ]) {
    const h = host(); t.after(h.cleanup); h.operate();
    if (prepared) h.api.prepareComputerTask = async () => result;
    else h.api.startComputerTask = async () => result;
    h.element('chat-input').value = '提交合成字段'; await h.ui.submit();
    assert.equal(h.messages.at(-1)[0], expected);
    assert.equal(h.ui.active, false); assert.equal(h.element('send-button').disabled, false);
  }
});

test('R2 both legacy and prepared workspace paths keep unverified task editable with neutral terminal', async t => {
  for (const prepared of [false, true]) for (const outcome of ['partial', 'needs_user']) {
    const h = host(); t.after(h.cleanup); h.operate();
    const result = { ok: true, outcome, goalVerified: false, text: '实际目标尚未验证' };
    if (prepared) h.api.prepareComputerTask = async () => result;
    else h.api.startComputerTask = async () => result;
    h.element('chat-input').value = '输入无害文字'; await h.ui.submit();
    assert.deepEqual(h.messages.at(-1), [outcome, result.text]);
    assert.equal(h.element('chat-input').value, '输入无害文字'); assert.equal(h.ui.active, false);
    assert.equal(h.element('send-button').disabled, false);
  }
});

test('R1 workspace prepares V3 without model setup, displays unverified open receipt, and does not start legacy executor', async t => {
  const h = host(); t.after(h.cleanup); h.operate(); const received = [];
  h.api.computerV2Settings = async () => ({ ready: false, apps: [], taskRouting: { routingEnabled: true } });
  h.api.prepareComputerTask = async value => { received.push(value); return { ok: true, route: 'browser-open', outcome: 'open_requested', goalVerified: false,
    text: '打开请求已投递，页面未核实。' }; };
  await h.ui.refresh(); h.element('chat-input').value = '打开B站'; await h.ui.submit();
  assert.equal(received.length, 1); assert.equal(received[0].request.protocolVersion, 3);
  assert.equal(h.calls.length, 0); assert.deepEqual(h.messages.at(-1), ['open_requested', '打开请求已投递，页面未核实。']);
  assert.match(h.element('computer-policy-summary').textContent, /不需要视觉模型/);
  assert.equal(h.element('chat-input').value, ''); assert.equal(h.ui.active, false);
});
test('R1 missing information is inert workspace question with editable task, not an app permission selector', async t => {
  const h = host(); t.after(h.cleanup); h.operate(); let count = 0;
  h.api.prepareComputerTask = async () => { count++; return { ok: false, needsInformation: true, error: '<补充网址>', code: 'browser_url_required' }; };
  h.element('chat-input').value = '打开浏览器'; await h.ui.submit();
  assert.equal(h.element('computer-question').hidden, false); assert.match(h.element('computer-question-text').textContent, /<补充网址>/);
  assert.equal(h.element('computer-question-grant').hidden, true); assert.equal(h.element('computer-question-continue').hidden, true);
  assert.equal(h.element('computer-target-choice').hidden, true); assert.equal(h.element('chat-input').value, '打开浏览器');
  h.element('chat-input').value = '打开B站'; h.element('chat-input').fire('input'); await h.ui.submit(); assert.equal(count, 2);
});
test('R1 explicit routing off keeps original V2 preparation; uncertain receipt retains task and re-enables composer', async t => {
  const h = host(); t.after(h.cleanup); h.operate(); const received = [];
  h.api.computerV2Settings = async () => ({ ready: false, apps: [], taskRouting: { routingEnabled: false } });
  h.api.prepareComputerTask = async value => { received.push(value); return { ok: false, uncertain: true, error: '结果未核实，不自动重试' }; };
  await h.ui.refresh(); h.element('chat-input').value = '打开B站'; await h.ui.submit();
  assert.equal(received[0].request.protocolVersion, 2); assert.equal(h.messages.at(-1)[0], 'uncertain');
  assert.equal(h.element('chat-input').value, '打开B站'); assert.equal(h.element('send-button').disabled, false);
});

test('C2b workspace first consent continues exact original task once without legacy discovery or task resend', async t => {
  const h = host(); t.after(h.cleanup); const p = preparedUi(h); h.operate();
  h.element('chat-input').value = '打开合成编辑器'; await h.ui.submit();
  assert.equal(p.prepared.length, 1); assert.match(p.prepared[0].requestId, /^[a-f0-9]{48}$/);
  assert.deepEqual(p.prepared[0].request, { protocolVersion: 3, mode: 'operate', task: '打开合成编辑器' });
  await h.ui.submit(); assert.equal(p.prepared.length, 1); // question does not create a second task
  h.element('computer-target-choice').value = 'a'.repeat(48);
  await h.element('computer-question-authorize').fire('click'); assert.equal(p.answers.length, 0);
  h.element('computer-question-launch').checked = true;
  await h.element('computer-question-authorize').fire('click');
  assert.deepEqual(p.answers, [{ requestId: p.prepared[0].requestId, questionRef: 'b'.repeat(48), candidateRef: 'a'.repeat(48), task: '打开合成编辑器', allowLaunch: true }]);
  assert.equal(h.element('chat-input').value, ''); assert.equal(h.element('computer-question').hidden, true);
  assert.equal(p.prepared.length, 1); assert.equal(p.cancels.length, 0);
  assert.equal(h.calls.some(value => typeof value === 'object'), false); assert.equal(h.ui.active, false);
});

test('C2b approved target answer cannot expand launch permission and ordinary chat never prepares', async t => {
  const h = host(); t.after(h.cleanup); const p = preparedUi(h, { authorized: true });
  h.element('chat-input').value = '聊天'; await h.ui.submit(); assert.equal(p.prepared.length, 0);
  h.operate(); await h.ui.submit(); h.element('computer-target-choice').value = 'a'.repeat(48);
  h.element('computer-question-launch').checked = true; h.element('computer-target-choice').fire('change');
  assert.equal(h.element('computer-question-launch').disabled, true); assert.equal(h.element('computer-question-launch').checked, false);
  await h.element('computer-question-authorize').fire('click'); assert.equal(p.answers[0].allowLaunch, false);
});

test('C2b edits, mode changes and stop cancel exact question ID; late preparation cannot restore question', async t => {
  const h = host(); t.after(h.cleanup); const p = preparedUi(h); h.operate();
  for (const action of ['edit', 'mode', 'stop']) {
    h.element('chat-input').value = '原任务'; await h.ui.submit(); const requestId = p.prepared.at(-1).requestId;
    if (action === 'edit') { h.element('chat-input').value = '新任务'; h.element('chat-input').fire('input'); }
    else if (action === 'mode') { h.element('computer-input-mode').value = 'chat'; h.element('computer-input-mode').fire('change'); h.operate(); }
    else h.ui.invalidateQuestions();
    assert.equal(p.cancels.at(-1), requestId); assert.equal(h.element('computer-question').hidden, true);
    await h.element('computer-question-authorize').fire('click'); assert.equal(p.answers.length, 0);
  }
  const late = deferred(); let envelope;
  h.api.prepareComputerTask = value => { envelope = value; return late.promise; };
  const pending = h.ui.submit(); await new Promise(resolve => setImmediate(resolve)); h.ui.invalidateQuestions();
  late.resolve({ ok: false, code: 'preparation_question', question: { requestId: envelope.requestId, ref: 'b'.repeat(48), choices: [] } }); await pending;
  assert.equal(p.cancels.at(-1), envelope.requestId); assert.equal(h.element('computer-question').hidden, true);
  assert.equal(h.element('send-button').disabled, false);
});

test('C2b interrupted preparation/continuation is uncertain and cancelled, never auto-retries or sends edited content', async t => {
  const h = host(); t.after(h.cleanup); const p = preparedUi(h); h.operate(); h.element('chat-input').value = '原任务';
  h.api.prepareComputerTask = async envelope => { p.prepared.push(envelope); throw Error('connection'); };
  await h.ui.submit(); assert.equal(p.prepared.length, 1); assert.equal(p.cancels[0], p.prepared[0].requestId);
  assert.equal(h.messages.at(-1)[0], 'uncertain'); assert.equal(h.element('chat-input').value, '原任务');
  const p2 = preparedUi(h); await h.ui.submit(); h.element('computer-target-choice').value = 'a'.repeat(48); h.element('computer-question-launch').checked = true;
  const late = deferred(); h.api.answerComputerPreparation = envelope => { p2.answers.push(envelope); return late.promise; };
  const answering = h.element('computer-question-authorize').fire('click'); h.element('chat-input').value = '修改后的任务'; h.element('chat-input').fire('input');
  late.resolve({ ok: true }); await answering;
  assert.equal(p2.answers[0].task, '原任务'); assert.equal(p2.cancels[0], p2.prepared[0].requestId);
  assert.equal(h.element('chat-input').value, '修改后的任务'); assert.equal(h.element('computer-question').hidden, true);
  assert.equal(p2.prepared.length, 1); assert.equal(h.ui.active, false);
});

test('C2a missing first grant discovers locally in workspace; explicit native approval never auto-replays task', async t => {
  const h = host(); t.after(h.cleanup); h.operate(); h.element('chat-input').value = '打开测试编辑器';
  h.api.computerV2Settings = async () => ({ ready: false, apps: [], recipient: 'https://fixture.invalid', model: 'fixture' });
  const ref = 'c'.repeat(48), grants = [];
  h.api.computerV2Discover = async () => ({ ok: true, candidates: [{ ref, name: '编辑器', windowTitle: '未核验 exe', kind: 'installed' }] });
  h.api.computerV2Configure = async (...args) => { grants.push(args); return { ok: true }; };
  await h.ui.submit(); assert.equal(h.element('computer-question').hidden, false);
  assert.equal(h.element('computer-question-grant').hidden, false); assert.equal(h.element('computer-question-launch').checked, false);
  assert.equal(h.element('computer-question-continue').hidden, true); assert.equal(h.messages.at(-1)[0], 'needs_permission');
  h.element('computer-target-choice').value = ref;
  await h.element('computer-question-authorize').fire('click'); assert.equal(grants.length, 0);
  h.element('computer-question-launch').checked = true;
  await h.element('computer-question-authorize').fire('click'); assert.deepEqual(grants, [[ref, true, '']]);
  assert.equal(h.calls.length, 0); assert.equal(h.element('chat-input').value, '打开测试编辑器');
  assert.equal(h.element('computer-question').hidden, true); assert.match(h.messages.at(-1)[1], /尚未执行/);
});
test('C2a changes and stop invalidate setup questions, including late discovery and late native approval', async t => {
  const h = host(); t.after(h.cleanup); h.operate(); h.element('chat-input').value = '打开编辑器';
  h.api.computerV2Settings = async () => ({ ready: false, apps: [], recipient: 'https://fixture.invalid', model: 'fixture' });
  const late = deferred(); h.api.computerV2Discover = () => late.promise;
  const pending = h.ui.submit(); await new Promise(resolve => setImmediate(resolve)); h.ui.invalidateQuestions();
  late.resolve({ ok: true, candidates: [{ ref: 'a'.repeat(48), name: 'editor', kind: 'running' }] }); await pending;
  assert.equal(h.element('computer-question').hidden, true); assert.equal(h.calls.length, 0);
  h.api.computerV2Discover = async () => ({ ok: true, candidates: [{ ref: 'a'.repeat(48), name: 'editor', kind: 'running' }] });
  await h.ui.submit(); h.element('computer-target-choice').value = 'a'.repeat(48);
  const consent = deferred(); h.api.computerV2Configure = () => consent.promise;
  const approving = h.element('computer-question-authorize').fire('click'); h.ui.invalidateQuestions();
  consent.resolve({ ok: true }); await approving; assert.equal(h.element('computer-question').hidden, true);
  assert.equal(h.calls.length, 0); assert.equal(h.element('send-button').disabled, false);
  await h.ui.submit(); h.element('chat-input').value = '新任务'; h.element('chat-input').fire('input');
  assert.equal(h.element('computer-question').hidden, true);
  await h.element('computer-question-authorize').fire('click'); assert.equal(h.calls.length, 0);
});
test('C2a unavailable model does not trigger installed scan, and uncertain execution never triggers discovery or retry', async t => {
  const h = host(); t.after(h.cleanup); h.operate(); h.element('chat-input').value = '任务'; let discoveries = 0;
  h.api.computerV2Discover = async () => { discoveries++; return { ok: false }; };
  h.api.computerV2Settings = async () => ({ ready: false, apps: [] }); await h.ui.submit(); assert.equal(discoveries, 0);
  h.api.computerV2Settings = async () => ({ ready: true, apps: [], recipient: 'https://fixture.invalid', model: 'fixture' });
  h.api.startComputerTask = async value => { h.calls.push(value); return { ok: false, code: 'launch_uncertain', uncertain: true }; };
  await h.ui.refresh(); await h.ui.submit(); assert.equal(discoveries, 0); assert.equal(h.calls.length, 1);
});
test('B5b2e existing composer readonly mode requests only native text selection, not paths or old choices', async t => {
  const h = host(); t.after(h.cleanup);
  h.api.computerV2Settings = async () => ({ ready: true, apps: [{ name: 'Notepad++', canOpenText: true }] });
  h.element('computer-input-mode').value = 'observe-text'; h.element('computer-input-mode').fire('change');
  await h.ui.refresh(); assert.equal(h.ui.mode, 'observe-text'); assert.equal(h.element('send-button').querySelector('span').textContent, '选择并查看');
  assert.match(h.element('computer-policy-summary').textContent, /当前可见/);
  h.element('computer-target-choice').value = 'a'.repeat(48); h.element('computer-target-choice').hidden = false;
  await h.ui.submit(); assert.equal(h.calls.length, 1); assert.equal(h.calls[0].resource, 'text-file-observe');
  assert.equal(h.calls[0].choiceRef, undefined); assert.match(h.calls[0].task, /可见/);
  h.context(); await h.ui.submit(); assert.equal(h.calls.length, 1);
});

test('ordinary chat and metadata refresh produce zero computer tasks and preserve chat limit', async t => {
  const h = host(); t.after(h.cleanup); h.element('chat-input').value = '普通聊天';
  await h.ui.refresh(); await h.ui.submit();
  assert.deepEqual(h.calls, ['settings']); assert.equal(h.ui.mode, 'chat');
  assert.equal(h.element('computer-quick-panel').hidden, true);
  assert.equal(h.element('chat-input').maxLength, 8000);
});
test('B5b2c explicit native local text mode can select without chat text, with no paths or stale window choice', async t => {
  const h = host(); t.after(h.cleanup);
  h.api.computerV2Settings = async () => ({ ready: true, apps: [{ name: 'Notepad++', canOpenText: true }] });
  h.element('computer-input-mode').value = 'open-text'; h.element('computer-input-mode').fire('change');
  await h.ui.refresh(); assert.equal(h.ui.mode, 'open-text'); assert.equal(h.element('send-button').querySelector('span').textContent, '选择文本');
  assert.equal(h.element('chat-input').maxLength, 1000); assert.match(h.element('computer-policy-summary').textContent, /不调用模型/);
  h.element('computer-target-choice').value = 'a'.repeat(48); h.element('computer-target-choice').hidden = false;
  await h.ui.submit();
  assert.deepEqual(h.calls, [{ protocolVersion: 2, mode: 'operate', task: '本地打开选定文本', resource: 'text-file' }]);
  assert.equal(h.element('chat-input').value, ''); assert.equal(h.ui.active, false);
  h.element('chat-input').value = '不要重开';
  h.api.startComputerTask = async () => ({ ok: false, uncertain: true, error: '请自行核对' });
  await h.ui.submit(); assert.equal(h.messages.at(-1)[0], 'uncertain');
  assert.equal(h.element('chat-input').value, '不要重开');
});
test('B5b2c local opening refuses missing/ambiguous Notepad++ and chat attachments without opening picker', async t => {
  const h = host(); t.after(h.cleanup);
  h.element('computer-input-mode').value = 'open-text'; h.element('computer-input-mode').fire('change');
  for (const apps of [[], [{ name: 'Notepad' }], [{ canOpenText: true }, { canOpenText: true }]]) {
    h.api.computerV2Settings = async () => ({ ready: true, apps }); await h.ui.refresh(); await h.ui.submit();
  }
  h.api.computerV2Settings = async () => ({ ready: true, apps: [{ canOpenText: true }] });
  await h.ui.refresh(); h.context(); await h.ui.submit();
  assert.equal(h.calls.length, 0);
});
test('explicit computer mode sends only structured task once without a manual window/capture flow', async t => {
  const h = host(); t.after(h.cleanup); h.operate(); h.element('chat-input').value = '输入你好';
  const wait = deferred(); h.api.computerV2Settings = () => wait.promise;
  const first = h.ui.submit(); await h.ui.submit();
  h.element('computer-input-mode').value = 'chat'; h.element('computer-input-mode').fire('change');
  assert.equal(h.ui.mode, 'operate');
  wait.resolve({ ready: true, apps: [{ name: 'notepad' }], recipient: 'https://model.example', model: 'test' });
  await first;
  assert.deepEqual(h.calls, [{ protocolVersion: 2, mode: 'operate', task: '输入你好' }]);
  assert.equal(h.element('chat-input').value, ''); assert.equal(h.ui.active, false);
  assert.equal(h.element('send-button').disabled, false);
});
test('attachments or quotes and missing approval cannot enter the executor', async t => {
  const h = host(); t.after(h.cleanup); h.operate(); h.element('chat-input').value = '输入你好';
  h.api.computerV2Settings = async () => ({ ready: false });
  await h.ui.submit(); h.context(); await h.ui.submit();
  assert.equal(h.calls.length, 0); assert.equal(h.element('chat-input').value, '输入你好');
});
test('ambiguous target stays local and task edits cannot replay its choice reference', async t => {
  const h = host(); t.after(h.cleanup); h.operate(); await h.ui.refresh();
  const ref = 'a'.repeat(48); h.element('chat-input').value = '输入你好';
  h.api.startComputerTask = async payload => { h.calls.push(payload); return { ok: false, code: 'ambiguous_target', error: '请选择', choices: [{ ref, name: 'app', windowTitle: 'local' }] }; };
  await h.ui.submit(); assert.equal(h.element('computer-target-choice').hidden, false);
  assert.equal(h.element('computer-question').hidden, false);
  assert.match(h.element('computer-question-text').textContent, /哪一个/);
  h.element('computer-target-choice').value = ref;
  h.element('chat-input').value = '另一个任务'; h.element('chat-input').fire('input');
  assert.equal(h.element('computer-question').hidden, true);
  await h.ui.submit(); assert.equal(h.calls.at(-1).choiceRef, undefined);
  assert.equal(h.element('chat-input').value, '另一个任务');
});
test('discovery alone cannot approve, native approval receives only opaque local reference', async t => {
  const h = host(); t.after(h.cleanup);
  await h.element('configure-computer-app').fire('click');
  assert.equal(h.calls.length, 0); assert.equal(h.element('computer-authorization-options').hidden, false);
  const ref = 'a'.repeat(48); h.element('computer-authorization-app').value = ref;
  await h.element('approve-computer-app').fire('click');
  assert.deepEqual(h.calls, [ref, 'settings']);
  assert.equal(h.element('computer-authorization-options').hidden, true);
  await h.element('revoke-computer-apps').fire('click'); assert.equal(h.calls.includes('revoke'), true);
});

test('launch choice and optional alias are explicit, file registration never starts a task', async t => {
  const h = host(); t.after(h.cleanup); const registrations = [];
  h.api.computerV2Configure = async (...args) => { registrations.push(args); return { ok: true }; };
  h.element('computer-authorization-app').value = 'a'.repeat(48);
  h.element('computer-app-alias').value = '编辑器'; h.element('computer-allow-launch').checked = true;
  await h.element('approve-computer-app').fire('click');
  assert.deepEqual(registrations, [['a'.repeat(48), true, '编辑器']]);
  h.api.computerV2RegisterFile = async alias => { registrations.push(alias); return { ok: true }; };
  await h.element('register-computer-file').fire('click');
  assert.equal(registrations.at(-1), '编辑器');
  assert.equal(h.calls.some(row => row?.mode === 'operate'), false);
});

test('R3c1 workspace shows actual independent browser unavailability without app discovery or clearing task', async t => {
  const h = host(); t.after(h.cleanup); h.operate();
  h.api.computerV2Settings = async () => ({ taskRouting: { routingEnabled: true },
    semanticBrowserReadiness: { available: false, reason: 'runtime_unavailable', message: '独立浏览器运行时尚未配置。' } });
  h.api.prepareComputerTask = async () => ({ ok: false, code: 'browser_runtime_unavailable', error: '独立浏览器运行时尚未配置。' });
  await h.ui.refresh(); assert.match(h.element('computer-policy-summary').textContent, /运行时尚未配置/);
  h.element('chat-input').value = '在独立受控浏览器查看 https://example.com/'; await h.ui.submit();
  assert.equal(h.element('computer-target-choice').hidden, true); assert.equal(h.calls.length, 0);
  assert.match(h.element('chat-input').value, /example/);
});

test('task input forwards the user budget to preparation and legacy execution, and invalid edits do not start', async t => {
  let limits = { maxSteps: 30, maxDurationSeconds: 500 };
  const h = host({ limits: () => ({ ...limits }) }); t.after(h.cleanup); h.operate(); await h.ui.refresh();
  h.element('chat-input').value = '无害任务';
  let prepared;
  h.api.prepareComputerTask = async value => { prepared = value; return { ok: false }; };
  await h.ui.submit(); assert.equal(prepared.request.maxSteps, 30); assert.equal(prepared.request.maxDurationSeconds, 500);
  delete h.api.prepareComputerTask;
  h.element('chat-input').value = '无害任务'; await h.ui.submit();
  assert.equal(h.calls.at(-1).maxSteps, 30); assert.equal(h.calls.at(-1).maxDurationSeconds, 500);
  limits.maxSteps = 41; const count = h.calls.length;
  h.element('chat-input').value = '无害任务'; await h.ui.submit(); assert.equal(h.calls.length, count);
});

test('R3c1 browser document loaded partial result never becomes workspace completed or clears goal', async t => {
  const h = host(); t.after(h.cleanup); h.operate();
  h.api.prepareComputerTask = async () => ({ ok: true, outcome: 'partial', documentOutcome: 'document_loaded',
    goalVerified: false, text: '尚未验证任务完成' });
  await h.ui.refresh(); h.element('chat-input').value = '查看公开帮助'; await h.ui.submit();
  assert.equal(h.messages.at(-1)[0], 'partial'); assert.equal(h.element('chat-input').value, '查看公开帮助');
});
