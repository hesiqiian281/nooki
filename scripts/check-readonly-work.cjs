'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const root = path.resolve(__dirname, '..'), api = require('../desktop/work-trial/resources');
const { route } = require('../desktop/work-trial/intent');
const { ReadonlyTaskHost } = require('../desktop/work-trial/task-host');
const { DshAcpExecutor } = require('../desktop/work-trial/acp-executor');
const { capture } = require('../desktop/work-trial/runtime-pin');
const { spawnSync } = require('node:child_process');
const evidence = path.join(root, '.runtime-cache/companion-ph1/r21-evidence-20261110');
fs.mkdirSync(evidence, { recursive: true });
const run = fs.mkdtempSync(path.join(evidence, 'work-'));
const resources = path.join(root, 'scripts/fixtures/work-readonly');
const installed = 'C:/Users/98043/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh';
const runtime = path.join(root, 'desktop/work-trial/runtime'), node = 'D:/chengku2/node/node.exe';
const pin = capture(installed), request = '请只读检查样例需求文档，列出待明确的项';
let serial = 0;
function host(options = {}) {
  return new ReadonlyTaskHost({ directory: path.join(run, 'host-' + ++serial), resources,
    confirm: async () => true, executorOptions: { node, installed, runtime, pin }, ...options });
}
function task(h) { const source = h.prepare(request); return h.intake(source, request).taskId; }
function outcome(t, r) {
  const content = api.read(r), facts = content.split(/\r?\n/).flatMap((quote, n) => /^待(?:明确|验证)：/.test(quote)
    ? [{ resourceId: r.id, sha256: r.sha256, line: n + 1, quote }] : []);
  return { candidate: { schema: 1, taskId: t.id, status: 'completed', facts }, receipt: { resourceId: r.id, sha256: r.sha256, content } };
}
test('strict explicit work and chat/quoted/negative/ambiguous boundaries', () => {
  assert.equal(route(request).kind, 'work');
  assert.equal(route('麻烦实际核对样例发布清单').kind, 'work');
  for (const input of ['DSH能干什么', '今天我读了样例需求文档', '如果请只读检查样例需求文档',
    '请不要读取样例需求文档', '请不要核对样例需求文档', '请只读检查“样例需求文档”',
    '请只读检查样例需求文档，然后删除文件', '请只读检查样例需求文档和样例发布清单', '请只读检查我的项目']) {
    assert.notEqual(route(input).kind, 'work', input);
  }
  assert.equal(route('请检查一下').kind, 'clarify');
});
test('source binding, dedup, no JSON approved authority, native refusal', async () => {
  let starts = 0;
  const h = host({ confirm: async () => false, executorFactory: () => { starts++; throw Error('not_expected'); } });
  assert.throws(() => h.intake('forged', request));
  const source = h.prepare(request); assert.throws(() => h.intake(source, request + 'x'));
  const id = h.intake(source, request).taskId;
  assert.equal(h.intake(source, request).kind, 'duplicate');
  await h.approve({ id, approved: true }); assert.equal(starts, 0);
  await h.approve(id); assert.equal(starts, 0); assert.equal(h.state().tasks[0].phase, 'denied');
});
test('host verified facts vs model status; no facts invented or reporting rewrites', () => {
  const r = api.inventory(resources).requirements, t = { id: 'a'.repeat(32) }, o = outcome(t, r);
  assert.equal(api.verify(o.candidate, t, o.receipt, r).status, 'completed');
  for (const status of ['failed', 'cancelled', 'pending', 'uncertain']) {
    assert.equal(api.verify({ ...o.candidate, status }, t, o.receipt, r).status, status);
  }
  const partial = { ...o.candidate, facts: o.candidate.facts.slice(0, 1) };
  assert.equal(api.verify(partial, t, o.receipt, r).status, 'partial');
  assert.throws(() => api.verify(o.candidate, t, { ...o.receipt, content: 'fake' }, r));
  assert.throws(() => api.verify({ ...o.candidate, facts: [{ ...o.candidate.facts[0], quote: '编造' }] }, t, o.receipt, r));
  assert.throws(() => api.verify({ ...o.candidate, taskId: 'forged' }, t, o.receipt, r));
  const result = api.verify(o.candidate, t, o.receipt, r);
  for (const fact of result.facts) assert(api.report(result).includes(fact.quote));
});
test('approval cancellation race never starts executor', async () => {
  let accept, starts = 0;
  const h = host({ confirm: () => new Promise(resolve => { accept = resolve; }), executorFactory: () => { starts++; } });
  const id = task(h), approval = h.approve(id); await h.cancel(id); accept(true); await approval;
  assert.equal(starts, 0); assert.equal(h.state().tasks[0].phase, 'cancelled');
});
test('cancel before runner microtask and expired host permit', async () => {
  let time = Date.now(), starts = 0;
  const h = host({ now: () => time, executorFactory: () => { starts++; throw Error('unexpected'); } });
  const id = task(h); time += 121000; await h.approve(id);
  assert.equal(h.state().tasks[0].phase, 'expired'); assert.equal(starts, 0);
  const h2 = host(); const id2 = task(h2);
  const approval = h2.approve(id2); queueMicrotask(() => h2.cancel(id2));
  await approval; await h2.idle(); assert.equal(h2.state().tasks[0].phase, 'cancelled');
});
test('late callbacks ignored, shutdown drains managed executor', async () => {
  let finish, callback;
  const h = host({ executorFactory: options => {
    callback = options.onProgress;
    return { closed: false, async run() { return new Promise(resolve => { finish = resolve; }); },
      async close() { this.closed = true; }, async cancel() { this.closed = true; finish({ cancelled: true }); } };
  } });
  const id = task(h); await h.approve(id); await new Promise(resolve => setImmediate(resolve));
  const stopped = await h.shutdown(); callback({ phase: 'reading', thought: 'PRIVATE_THOUGHT_CANARY_DO_NOT_EXPORT' });
  assert.deepEqual(stopped, { managedExecutors: 0, managedRunners: 0 });
  assert.equal(h.state().tasks[0].phase, 'cancelled');
  assert(!JSON.stringify(h.state()).includes('PRIVATE_THOUGHT_CANARY'));
});
test('restart marks incomplete work uncertain without resuming authority', () => {
  const h = host(); task(h);
  const second = new ReadonlyTaskHost({ directory: h.directory, resources, confirm: () => assert.fail('no confirm') });
  assert.equal(second.state().tasks[0].phase, 'uncertain');
});
test('failed host verification never accepts model self-report; disconnect is failed', async () => {
  for (const kind of ['bad_receipt', 'disconnect']) {
    const h = host({ executorFactory: () => ({ closed: true, async run(t, r) {
      if (kind === 'disconnect') throw Error('dsh_disconnected');
      return { ...outcome(t, r), receipt: { resourceId: r.id, sha256: 'wrong' } };
    }, async close() {} }) });
    const id = task(h); await h.approve(id); await h.idle();
    assert.equal(h.state().tasks[0].phase, 'failed');
  }
});
test('resource changed after draft stops before executor; confirm exceptions refuse', async () => {
  const copied = path.join(run, 'changed-resources'); fs.mkdirSync(copied);
  for (const name of ['requirements.txt', 'checklist.txt']) fs.copyFileSync(path.join(resources, name), path.join(copied, name));
  let starts = 0;
  const h = host({ resources: copied, executorFactory: () => { starts++; } }), id = task(h);
  fs.appendFileSync(path.join(copied, 'requirements.txt'), '\nchanged'); await h.approve(id);
  assert.equal(starts, 0); assert.equal(h.state().tasks[0].phase, 'failed');
  const refused = host({ confirm: () => { throw Error('dialog_failed'); } });
  await refused.approve(task(refused)); assert.equal(refused.state().tasks[0].phase, 'denied');
});
test('application guard denies outside read/list/write, network, child and unknown addon', () => {
  const home = path.join(run, 'guard-home'); fs.mkdirSync(home);
  const outside = path.join(run, 'outside-canary.txt'); fs.writeFileSync(outside, 'SELF_AUTHORED_OUTSIDE_CANARY');
  const probe = path.join(home, 'probe.cjs');
  fs.writeFileSync(probe, `const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
    const [installed,home,resources,outside]=process.argv.slice(2);
    const denied=fn=>assert.throws(fn,e=>e.code==='READONLY_EXTERNAL_DENIED');
    assert(fs.readFileSync(path.join(installed,'package.json')).length>0);
    assert(fs.readFileSync(path.join(resources,'requirements.txt')).length>0);
    fs.writeFileSync(path.join(home,'ok.txt'),'ok');fs.statSync(path.parse(home).root);
    denied(()=>fs.readFileSync(outside));denied(()=>fs.readdirSync(path.dirname(home)));
    denied(()=>fs.writeFileSync(path.join(resources,'unexpected.txt'),'x'));
    denied(()=>require('node:net').connect({host:'127.0.0.1',port:1}));
    denied(()=>require('node:dns').lookup('example.invalid',()=>{}));
    denied(()=>require('node:child_process').spawn(process.execPath,[]));
    denied(()=>process.dlopen({},path.join(home,'unknown.node')));
    console.log(JSON.stringify({outsideRead:false,resourceWrite:false,network:false,child:false,addon:false}));`);
  const checked = spawnSync(node, ['--require', path.join(runtime, 'offline-guard.cjs'), probe, installed, home, resources, outside],
    { encoding: 'utf8', windowsHide: true, timeout: 5000 });
  fs.writeFileSync(path.join(run, 'guard.log'), checked.stdout + checked.stderr);
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  assert(!fs.existsSync(path.join(resources, 'unexpected.txt')));
});
test('actual nonexistent Node spawn fails, pending timers clear, close settles bounded', { timeout: 6000 }, async () => {
  const e = new DshAcpExecutor({ node: path.join(run, 'missing-node.exe'), installed, runtime, pin,
    home: path.join(run, 'spawn-failure'), resources });
  const r = api.inventory(resources).requirements, t = { id: 'b'.repeat(32), deadline: Date.now() + 30000 };
  const start = Date.now(); await assert.rejects(e.run(t, r, { check: () => true }), /dsh_spawn_failed|dsh_disconnected/);
  await assert.rejects(e.close(), /dsh_spawn_failed/);
  assert(e.closed); assert.equal(e.pending.size, 0); assert(Date.now() - start < 4500);
  fs.writeFileSync(path.join(run, 'spawn-failure-result.json'), JSON.stringify({ closed: e.closed, pending: e.pending.size, elapsedMs: Date.now() - start, modelCalls: 0 }));
});
test('ACP permission is exact-resource once only; thought bodies never become progress', () => {
  const e = new DshAcpExecutor({}), frames = [], phases = [];
  e.sessionId = 'session'; e.task = { resourceId: 'requirements' }; e.permit = { check: () => true };
  e.send = frame => frames.push(frame); e.onProgress = value => phases.push(value);
  const update = value => e.frame({ method: 'session/update', params: { sessionId: 'session', update: value } });
  update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'PRIVATE_THOUGHT_CANARY_DO_NOT_EXPORT' } });
  assert.equal(e.droppedThoughts, 1); assert.equal(e.visible, ''); assert.deepEqual(phases, []);
  const permission = id => e.frame({ jsonrpc: '2.0', id: frames.length + 1, method: 'session/request_permission',
    params: { sessionId: 'session', toolCall: { toolCallId: id }, options: [
      { optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } });
  update({ sessionUpdate: 'tool_call', toolCallId: 'wrong', title: 'whale_read_resource', rawInput: { resourceId: 'checklist' } });
  permission('wrong'); assert.equal(frames.at(-1).result.outcome.optionId, 'no');
  update({ sessionUpdate: 'tool_call', toolCallId: 'valid', title: 'whale_read_resource', rawInput: { resourceId: 'requirements' } });
  permission('valid'); assert.equal(frames.at(-1).result.outcome.optionId, 'yes');
  update({ sessionUpdate: 'tool_call', toolCallId: 'second', title: 'whale_read_resource', rawInput: { resourceId: 'requirements' } });
  permission('second'); assert.equal(frames.at(-1).result.outcome.optionId, 'no');
  assert(!JSON.stringify({ frames, phases }).includes('PRIVATE_THOUGHT_CANARY'));
});
test('real installed DSH ACP + synthetic adapter + actual read + verified result', { timeout: 35000 }, async () => {
  const h = host(), id = task(h); await h.approve(id); const state = await h.idle();
  fs.writeFileSync(path.join(run, 'actual-dsh-result.json'), JSON.stringify(state, null, 2));
  assert.equal(state.tasks[0].phase, 'completed', JSON.stringify(state.tasks[0].result));
  assert.equal(state.tasks[0].result.facts.length, 2);
  assert(state.tasks[0].result.droppedThoughtChunks > 0);
  assert(!JSON.stringify(state).includes('PRIVATE_THOUGHT_CANARY'));
  assert(!fs.readFileSync(h.file, 'utf8').includes('PRIVATE_THOUGHT_CANARY'));
  assert.deepEqual(await h.shutdown(), { managedExecutors: 0, managedRunners: 0 });
});
test('actual DSH in-progress cancel drains own process, no silent continuation', { timeout: 25000 }, async () => {
  let cancellation;
  const h = host({ changed: state => {
    const current = state.tasks[0];
    if (!cancellation && current?.progress.some(item => item.phase === 'executor_started')) {
      cancellation = new Promise(resolve => setTimeout(() => resolve(h.cancel(current.id)), 80));
    }
  } });
  const id = task(h); await h.approve(id); await h.idle(); if (cancellation) await cancellation;
  const state = h.state(); fs.writeFileSync(path.join(run, 'actual-cancel.json'), JSON.stringify(state, null, 2));
  assert.equal(state.tasks[0].phase, 'cancelled');
  assert.deepEqual(await h.shutdown(), { managedExecutors: 0, managedRunners: 0 });
});
process.on('exit', code => fs.writeFileSync(path.join(run, 'exit.json'), JSON.stringify({ code, realModelCalls: 0, credentialsRead: 0 })));
console.log(JSON.stringify({ evidence: run }));
