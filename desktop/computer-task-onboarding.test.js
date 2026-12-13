'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createComputerTaskEntry } = require('./computer-task-entry');
const { matchTaskApplications, rankTaskApplications, ONBOARDING_BUDGET_MS } = require('./computer-task-onboarding');
const { appRecord } = require('./computer-authorization-policy');
const { launchDescriptor } = require('./computer-app-catalog');
const recipient = { configured: true, recipient: 'https://fixture.invalid', model: 'fixture', revision: 'b'.repeat(64) };
const identity = { imagePath: 'C:\\Fixture\\editor.exe', imageSha256: 'a'.repeat(64), processId: 23, processStarted: '133000000000000000' };
const id = 'e'.repeat(48);
const turn = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { resolve, promise }; }
function fixture({ approved = true, running = true, alias = '测试编辑器', windowName = 'fixture' } = {}) {
  let time = 1000, unavailable = false, enabled = approved;
  const record = appRecord({ ...identity, ...(alias ? { alias } : {}) }); record.launch = launchDescriptor(record);
  let policy = { version: 1, revision: 'c'.repeat(48), recipientRevision: recipient.revision, apps: approved ? [record] : [] };
  const windows = running ? [{ id: 'window:23:0', name: windowName }] : [], calls = [], timers = [];
  const deps = { now: () => time, enabled: () => enabled, unavailable: () => unavailable, busy: () => false,
    readPolicy: () => policy, record: appRecord,
    preparationClock: { setTimer: (callback, ms) => { const value = { callback, ms, unref() {} }; timers.push(value); return value; }, clearTimer: value => { if (value) value.cleared = true; } },
    listWindows: async () => windows, identity: async () => identity,
    listInstalledApps: async () => [{ name: '测试编辑器', imagePath: identity.imagePath, source: 'start-menu' }],
    inspectFile: async () => { calls.push('inspect'); return { ok: true, identity }; },
    modelStatus: async () => recipient,
    confirm: async (_record, _recipient, _launch, scope) => { calls.push({ consent: scope }); return true; },
    approve: (value, receiver, launch) => { const app = appRecord(value); if (launch) app.launch = launch;
      policy = { ...policy, revision: 'd'.repeat(48), recipientRevision: receiver.revision, apps: [...policy.apps.filter(row => row.id !== app.id), app] }; enabled = true; calls.push('approve'); },
    launch: async () => { calls.push('launch'); windows.push({ id: 'window:23:0', name: 'fixture' }); return { ok: true }; },
    activate: async value => { calls.push('activate'); return { ok: true, window: value.window }; },
    publish: (...args) => calls.push({ status: args }), revoke: () => { enabled = false; policy = { ...policy, revision: 'f'.repeat(48), apps: [] }; },
    execute: async (request, selected, grant) => { calls.push({ execute: { request, selected, grant } }); return { ok: true, text: '模拟完成' }; } };
  const entry = createComputerTaskEntry(deps);
  return { entry, deps, calls, windows, timers, policy: () => policy, record,
    tick: ms => { time = ms; }, lock: () => { unavailable = true; },
    changePolicy: () => { policy = { ...policy, revision: 'f'.repeat(48) }; } };
}
const request = (task = '在测试编辑器输入你好', extra = {}) => ({ requestId: id, request: { protocolVersion: 2, mode: 'operate', task, ...extra } });
const answer = (question, task = '在测试编辑器输入你好', extra = {}) => ({ requestId: question.requestId,
  questionRef: question.ref, candidateRef: question.choices[0].ref, task, allowLaunch: false, ...extra });
const executed = h => h.calls.filter(row => row.execute);

test('C2b literal matcher excludes quoted content, token substrings and shorter overlapping names without hiding duplicates', () => {
  const qq = { name: 'QQ' }, music = { name: 'QQ音乐' }, twin = { name: 'QQ音乐' }, editor = { name: '编辑器', aliases: ['editor'] };
  assert.deepEqual(matchTaskApplications('用QQ音乐找歌', [qq, music, twin]), [music, twin]);
  assert.deepEqual(matchTaskApplications('在editor输入“QQ音乐”', [qq, music, editor]), [editor]);
  assert.deepEqual(matchTaskApplications('use myeditor2', [editor]), []);
});
test('B7 offer ranking puts task-named candidates first without binding anything', () => {
  const wechat = { name: '微信', windowTitle: '微信' };
  const notepad = { name: '记事本', windowTitle: '微信 - 新建 文本文档.txt' };
  const other = { name: '计算器', windowTitle: '计算器' };
  const ranked = rankTaskApplications('帮我打开微信和记事本', [other, wechat, notepad]);
  assert.deepEqual(ranked, [wechat, notepad, other]);   // 点名的排前（并列按原序），未点名垫底
  assert.deepEqual(rankTaskApplications(' unrelated ', [other, notepad, wechat]), [other, notepad, wechat]);
});
test('C2b explicit approved target executes once under original deadline and scope; request IDs cannot replay', async () => {
  const h = fixture(); const result = await h.entry.prepareTask(request()); assert.equal(result.ok, true);
  assert.equal(executed(h).length, 1); assert.equal(executed(h)[0].execute.grant.expiresAtMs, 121000);
  assert.equal(executed(h)[0].execute.grant.maxSteps, 9); assert.equal(h.entry.isBusy(), false);
  assert.equal((await h.entry.prepareTask(request())).code, 'expired_preparation'); assert.equal(executed(h).length, 1);
});
test('C2b unknown/generic task never falls back to sole unrelated approved app; explicit answer pins app and original task', async () => {
  for (const task of ['帮我用QQ查看联系人', '在输入框写你好']) {
    const h = fixture(), result = await h.entry.prepareTask(request(task));
    assert.equal(result.code, 'preparation_question'); assert.equal(executed(h).length, 0); assert.equal(h.entry.isBusy(), true);
    h.tick(21000); assert.equal((await h.entry.answerPreparation(answer(result.question, task))).ok, true);
    assert.equal(executed(h)[0].execute.request.task, task);
    // 准备阶段独立预算：任务时限从执行（答复）那一刻全额起算 = 答复时刻 + 120s。
    assert.equal(executed(h)[0].execute.grant.expiresAtMs, 141000);
    assert.equal((await h.entry.answerPreparation(answer(result.question, task))).code, 'expired_preparation');
  }
});
test('C2b first native grant explicitly binds full task and original limits; approval safely continues without resending', async () => {
  const h = fixture({ approved: false, running: false }), result = await h.entry.prepareTask(request());
  assert.equal(result.code, 'preparation_question'); assert.equal(result.question.choices[0].requiresAuthorization, true);
  assert.equal(h.calls.includes('launch'), false); h.tick(21000);
  assert.equal((await h.entry.answerPreparation(answer(result.question, undefined, { allowLaunch: true }))).ok, true);
  assert.equal(h.calls.filter(row => row === 'approve').length, 1); assert.equal(h.calls.filter(row => row === 'launch').length, 1);
  const consent = h.calls.find(row => row.consent).consent;
  assert.equal(consent.taskContinuation.task, request().request.task); assert.equal(consent.taskContinuation.maxSteps, 10);
  // 独立预算：continuation 的截止 = 答复时刻 + 全额任务时长；提问仍有自己的期限（46000）。
  assert.equal(consent.taskContinuation.expiresAtMs, 141000); assert.equal(consent.expiresAtMs, 46000);
  assert.equal(executed(h)[0].execute.grant.expiresAtMs, 141000); assert.equal(executed(h)[0].execute.grant.maxSteps, 8);
});
test('C2b first grant without explicit launch/native consent never starts and invalid answers consume their question', async () => {
  for (const mode of ['no-launch', 'reject', 'changed-task', 'wrong-candidate', 'extra-field']) {
    const h = fixture({ approved: false, running: false }), result = await h.entry.prepareTask(request());
    h.deps.confirm = async () => mode !== 'reject';
    const extra = mode === 'wrong-candidate' ? { candidateRef: '9'.repeat(48) } : mode === 'extra-field' ? { expiresAtMs: 999999 } : {};
    const value = answer(result.question, mode === 'changed-task' ? '另一任务' : undefined, { allowLaunch: mode !== 'no-launch', ...extra });
    assert.equal((await h.entry.answerPreparation(value)).ok, false, mode);
    assert.equal(executed(h).length, 0); assert.equal(h.calls.includes('launch'), false);
    if (mode === 'extra-field') h.entry.cancel(); // malformed envelope is not an accepted answer
    else assert.equal(h.entry.isBusy(), false);
  }
});
test('B7 onboarding budget is independent of the task duration; the task restarts its full budget at execution', async () => {
  // 未批准应用走提问路径；maxDurationSeconds=2：旧语义下 4 秒时任务早已过期，新语义下准备预算（5 分钟）仍有效。
  const h = fixture({ approved: false, running: false });
  const result = await h.entry.prepareTask(request('在测试编辑器输入你好', { maxDurationSeconds: 2 }));
  assert.equal(result.code, 'preparation_question');
  h.tick(4000);
  assert.equal((await h.entry.answerPreparation(answer(result.question, undefined, { allowLaunch: true }))).ok, true);
  // 任务从执行那一刻重新拿到全额 2 秒：4000 + 2000 = 6000。
  assert.equal(executed(h)[0].execute.grant.expiresAtMs, 6000);
});
test('B7 onboarding budget expiry cancels the preparation without consuming the task', async () => {
  const h = fixture({ approved: false, running: false }), result = await h.entry.prepareTask(request());
  assert.equal(result.code, 'preparation_question');
  h.tick(1000 + ONBOARDING_BUDGET_MS + 1);
  h.timers.filter(row => !row.cleared).forEach(row => row.callback());
  assert.equal(h.calls.some(row => row.status?.[0] === 'expired'), true);
  // 准备预算到点已把整个准备运行清场：迟到答复只会得到"旧问题已失效"。
  assert.equal((await h.entry.answerPreparation(answer(result.question, undefined, { allowLaunch: true }))).code, 'expired_preparation');
});
test('C2b cancel-before-start, pending stop, lock, policy and model change revoke questions and late grants', async () => {
  const cancelled = fixture(); cancelled.entry.cancelPreparation(id);
  assert.equal((await cancelled.entry.prepareTask(request())).code, 'expired_preparation');
  for (const mode of ['cancel', 'lock', 'policy', 'model', 'expire']) {
    const h = fixture({ approved: false, running: false }), result = await h.entry.prepareTask(request());
    if (mode === 'cancel') h.entry.cancelPreparation(id);
    if (mode === 'lock') h.lock();
    if (mode === 'policy') h.changePolicy();
    if (mode === 'model') h.deps.modelStatus = async () => ({ ...recipient, revision: 'e'.repeat(64) });
    if (mode === 'expire') h.tick(32000);
    assert.equal((await h.entry.answerPreparation(answer(result.question, undefined, { allowLaunch: true }))).ok, false, mode);
    assert.equal(h.calls.includes('approve'), false); assert.equal(h.calls.includes('launch'), false); assert.equal(executed(h).length, 0);
  }
});
test('C2b hung native approval is cancelled, late allow cannot execute or save, newer task has a fresh private generation', async () => {
  const h = fixture({ approved: false, running: false }), result = await h.entry.prepareTask(request()), late = deferred();
  h.deps.confirm = () => late.promise;
  const pending = h.entry.answerPreparation(answer(result.question, undefined, { allowLaunch: true })); await turn();
  h.entry.cancelPreparation(id); assert.equal((await pending).ok, false); late.resolve(true); await turn();
  assert.equal(h.calls.includes('approve'), false); assert.equal(executed(h).length, 0);
  h.deps.confirm = async () => true;
  const fresh = await h.entry.prepareTask({ ...request(), requestId: '8'.repeat(48) });
  assert.equal(fresh.code, 'preparation_question'); assert.notEqual(fresh.question.ref, result.question.ref);
  assert.equal((await h.entry.answerPreparation(answer(result.question))).code, 'expired_preparation'); h.entry.cancel();
});
test('C2b pending question blocks legacy task/configuration and expires without user polling or budget renewal', async () => {
  const h = fixture({ approved: false }), result = await h.entry.prepareTask(request());
  assert.equal(result.code, 'preparation_question');
  assert.equal((await h.entry.discover()).code, 'busy'); assert.equal((await h.entry.registerFile()).code, 'busy');
  assert.equal((await h.entry.start(request().request)).code, 'busy');
  h.tick(32000); const timer = h.timers.filter(row => !row.cleared).at(-1); timer.callback();
  assert.equal(h.entry.isBusy(), false); assert.equal((await h.entry.answerPreparation(answer(result.question))).ok, false);
});
test('C2b incomplete installed catalog asks even for a literal approved app, never infers uniqueness', async () => {
  const h = fixture(); h.deps.listInstalledApps = async () => null;
  const result = await h.entry.prepareTask(request()); assert.equal(result.question.incomplete, true); assert.equal(executed(h).length, 0); h.entry.cancel();
});
test('C2b same-name different executables stay ambiguous; longer installed name cannot route into approved short name', async () => {
  const h = fixture(); h.deps.listInstalledApps = async () => [{ name: '测试编辑器', imagePath: 'C:\\Other\\editor.exe', source: 'start-menu' }];
  const result = await h.entry.prepareTask(request()); assert.equal(result.question.choices.length, 2); assert.equal(executed(h).length, 0); h.entry.cancel();
});
test('C2b budget cannot be supplied in answer; unknown preparation fields/resources are refused before discovery', async () => {
  const h = fixture();
  for (const value of [{ ...request(), appIds: ['app_forged'] }, { ...request(), request: { ...request().request, expiresAtMs: 999999 } },
    { ...request(), request: { ...request().request, resource: 'text-file' } }]) assert.equal((await h.entry.prepareTask(value)).ok, false);
  assert.equal(executed(h).length, 0); assert.equal(h.entry.isBusy(), false);
});

test('C2b original short deadline bounds hung discovery and native consent, not a fresh 120 second task', async () => {
  for (const phase of ['discovery', 'consent']) {
    const h = fixture({ approved: false, running: false });
    const stuck = deferred();
    if (phase === 'discovery') h.deps.listInstalledApps = () => stuck.promise;
    else h.deps.confirm = () => stuck.promise;
    const starting = h.entry.prepareTask(request(undefined, { maxDurationSeconds: 5 }));
    let pending = starting;
    if (phase === 'consent') { const result = await starting; pending = h.entry.answerPreparation(answer(result.question, undefined, { allowLaunch: true })); }
    await turn(); h.tick(6000);
    h.timers.filter(timer => !timer.cleared).forEach(timer => timer.callback());
    assert.equal((await pending).ok, false); stuck.resolve(phase === 'consent' ? true : []); await turn();
    assert.equal(h.calls.includes('approve'), false); assert.equal(executed(h).length, 0); assert.equal(h.entry.isBusy(), false);
  }
});

test('C2b scoped cancel reaches execution and resumed multi-window choice, and old IDs cannot cancel a new task', async () => {
  const h = fixture(); let received, finish;
  h.deps.execute = async (_request, _selected, grant) => { received = grant; return new Promise(resolve => { finish = resolve; grant.signal.addEventListener('abort', () => resolve({ ok: false, cancelled: true }), { once: true }); }); };
  const first = h.entry.prepareTask(request()); await turn(); assert.ok(received); h.entry.cancelPreparation(id);
  assert.equal((await first).cancelled, true); assert.equal(received.signal.aborted, true); finish({ ok: true });
  h.windows.push({ id: 'window:23:1', name: 'second fixture' });
  const newerId = '8'.repeat(48), originalTask = '在输入框写文字';
  const preparing = await h.entry.prepareTask({ requestId: newerId, request: { protocolVersion: 2, mode: 'operate', task: originalTask } });
  const ambiguous = await h.entry.answerPreparation(answer(preparing.question, originalTask));
  assert.equal(ambiguous.code, 'ambiguous_target'); h.tick(21000);
  const resumed = h.entry.start({ protocolVersion: 2, mode: 'operate', task: originalTask, choiceRef: ambiguous.choices[1].ref });
  await turn(); assert.equal(received.expiresAtMs, 121000); assert.equal(received.sourceId, 'window:23:1');
  h.entry.cancelPreparation(id); assert.equal(received.signal.aborted, false);
  h.entry.cancelPreparation(newerId); assert.equal((await resumed).cancelled, true); assert.equal(received.signal.aborted, true);
  assert.equal(h.entry.isBusy(), false); assert.equal((await h.entry.start({ protocolVersion: 2, mode: 'operate', task: originalTask, choiceRef: ambiguous.choices[0].ref })).ok, false);
});

test('C2b saved grant does not permit continuation after post-consent model/lock/cancellation change', async () => {
  for (const mode of ['model', 'lock', 'cancel']) {
    const h = fixture({ approved: false, running: false }), originalApprove = h.deps.approve;
    h.deps.approve = (...args) => { originalApprove(...args);
      if (mode === 'model') h.deps.modelStatus = async () => ({ ...recipient, revision: '9'.repeat(64) });
      if (mode === 'lock') h.lock();
      if (mode === 'cancel') h.entry.cancelPreparation(id);
    };
    const prepared = await h.entry.prepareTask(request());
    assert.equal((await h.entry.answerPreparation(answer(prepared.question, undefined, { allowLaunch: true }))).ok, false);
    assert.equal(h.calls.includes('approve'), true); // explicit consent saved before subsequent cancellation
    assert.equal(h.calls.includes('launch'), false); assert.equal(executed(h).length, 0); assert.equal(h.entry.isBusy(), false);
  }
});
test('C2c a window title is a literal name too, so a Chinese task finds the Latin-registered app', async () => {
  // 注册名来自 exe 名（Weixin），任务里写的是微信：标题只参与字面命中，不放宽授权。
  assert.deepEqual(matchTaskApplications('在微信输入你好', [{ name: 'Weixin', aliases: ['Weixin'], windowTitle: '微信' }]), []);
  const h = fixture({ alias: '', windowName: '测试编辑器' });
  const result = await h.entry.prepareTask(request('在测试编辑器输入你好'));
  assert.equal(result.ok, true);
  assert.equal(executed(h).length, 1);
  assert.equal(h.calls.some(row => row.status && row.status[0] === 'needs_permission'), false);
});
test('C2d a matching title still asks when that application was never approved', async () => {
  const h = fixture({ approved: false, alias: '', windowName: '测试编辑器' });
  const result = await h.entry.prepareTask(request('在测试编辑器输入你好'));
  assert.equal(result.code, 'preparation_question');
  assert.equal(result.question.choices[0].requiresAuthorization, true);
  assert.equal(executed(h).length, 0);
});
