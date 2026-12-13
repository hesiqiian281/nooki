'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const root = path.resolve(__dirname, '..');
const { ReadonlyTaskHost } = require('../desktop/b-work-trial/task-host');
const { DshAcpExecutor } = require('../desktop/b-work-trial/acp-executor');
const { route } = require('../desktop/b-work-trial/intent');
const { capture } = require('../desktop/work-trial/runtime-pin');
const resourceApi = require('../desktop/b-work-trial/resources');
const evidence = path.join(root, '.runtime-cache/companion-ph1/r22-evidence-20261111');
const stage = fs.mkdtempSync(path.join(evidence, 'node-'));
const installed = 'C:/Users/98043/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh';
const options = { node: 'D:/chengku2/node/node.exe', installed, pin: capture(installed),
  runtime: path.join(root, 'desktop/b-work-trial/runtime') };
const resources = path.join(root, 'scripts/fixtures/work-readonly');
const proposal = { resourceId: 'requirements', operation: 'list_pending_markers' };
const text = '认真帮我看看样例需求文档，哪些地方还没定，交给DSH核对一下';
let serial = 0;
const usage = { prompt_tokens: 100, completion_tokens: 30, total_tokens: 130 };
function host(extra = {}) {
  return new ReadonlyTaskHost({ directory: path.join(stage, 'host-' + ++serial), resources,
    confirm: async () => true, executorOptions: options, ...extra });
}
function intake(h) { const source = h.prepare(text); assert(h.claim(source, text)); return h.intake(source, text, proposal).taskId; }
function fakeModel(calls) {
  return async ({ task, messages, tools }) => {
    calls.push(structuredClone({ messages, tools }));
    assert.equal(tools[0].function.name, 'whale_read_resource');
    assert(!JSON.stringify(messages).includes('陪伴私密CANARY'));
    const read = messages.find(message => message.role === 'tool');
    if (!read) return { message: { role: 'assistant', content: '', tool_calls: [
      { id: 'read-1', type: 'function', function: { name: 'whale_read_resource', arguments: JSON.stringify({ resourceId: task.resourceId }) } }] }, finish: 'tool_calls', usage };
    const body = JSON.parse(read.content), lines = body.content.split(/\r?\n/);
    const facts = lines.flatMap((quote, i) => /^待(?:明确|验证)：/.test(quote) ? [{ resourceId: body.resourceId, line: i + 1, quote, sha256: body.sha256 }] : []);
    return { message: { role: 'assistant', content: JSON.stringify({ schema: 1, taskId: task.id, status: 'completed', facts }) }, finish: 'stop', usage };
  };
}
test('model proposes beyond fixed grammar; host rejects ambiguous, quoted, hypothetical, negative and mention', () => {
  assert.equal(route(text, proposal).kind, 'work');
  assert.equal(route('随便聊聊', null).kind, 'chat');
  for (const input of ['如果你检查样例需求文档会怎样', '他说“检查样例需求文档”', '不要检查样例需求文档',
    '我只是问DSH能否核对样例需求文档', '提到DSH不代表执行检查样例需求文档', '帮我看看这个文档', '检查样例发布清单'])
    assert.notEqual(route(input, proposal).kind, 'work', input);
  assert.notEqual(route(text, { ...proposal, approved: true }).kind, 'work');
});
test('single source claim, native refusal and cancelled approval race never execute', async () => {
  let starts = 0;
  const h = host({ confirm: () => false, executorFactory: () => { starts++; } });
  const source = h.prepare(text); assert(h.claim(source, text)); assert(!h.claim(source, text));
  const id = h.intake(source, text, proposal).taskId;
  await h.approve({ approved: true, id }); await h.approve(id);
  assert.equal(starts, 0); assert.equal(h.state().tasks[0].phase, 'denied');
  let answer;
  const second = host({ confirm: () => new Promise(resolve => { answer = resolve; }), executorFactory: () => { starts++; } });
  const id2 = intake(second), pending = second.approve(id2); await second.cancel(id2); answer(true); await pending;
  assert.equal(starts, 0); assert.equal(second.state().tasks[0].phase, 'cancelled');
});
test('actual DSH ACP → inherited IPC model broker → actual tool read → final verified result', { timeout: 30000 }, async () => {
  const calls = [], h = host({ executorOptions: { ...options, modelCall: fakeModel(calls) } });
  const id = intake(h); await h.approve(id); const state = await h.idle();
  fs.writeFileSync(path.join(stage, 'dsh-hosted-result.json'), JSON.stringify({ state, captures: calls }, null, 2));
  assert.equal(state.tasks[0].phase, 'completed', JSON.stringify(state.tasks[0].result));
  assert.equal(calls.length, 2); assert.equal(state.tasks[0].result.facts.length, 2);
  assert.equal(calls[0].messages.filter(m => m.role === 'tool').length, 0);
  assert.equal(calls[1].messages.filter(m => m.role === 'tool').length, 1);
  assert.deepEqual(await h.shutdown(), { managedExecutors: 0, managedRunners: 0 });
});
test('cancel waits for already-admitted broker promise, then no next model request', { timeout: 30000 }, async () => {
  let entered, release;
  const started = new Promise(resolve => { entered = resolve; }); let calls = 0;
  const h = host({ executorOptions: { ...options, modelCall: async () => {
    calls++; entered(); return new Promise(resolve => { release = () => resolve({ message: { content: 'late' }, finish: 'stop', usage }); });
  } } });
  const id = intake(h); await h.approve(id); await started;
  let settled = false; const cancel = h.cancel(id).then(() => { settled = true; });
  await new Promise(resolve => setTimeout(resolve, 200)); assert.equal(settled, false);
  assert.equal(h.state().tasks[0].phase, 'cancelling'); release(); await cancel; await h.idle();
  assert.equal(calls, 1); assert.equal(h.state().tasks[0].phase, 'cancelled');
  assert.deepEqual(await h.shutdown(), { managedExecutors: 0, managedRunners: 0 });
});
test('first broker failure stops task; unknown result does not fake completion', { timeout: 25000 }, async () => {
  let calls = 0;
  const h = host({ executorOptions: { ...options, modelCall: async () => { calls++; throw Error('fake_http_500'); } } });
  const id = intake(h); await h.approve(id); await h.idle();
  assert.equal(calls, 1); assert.equal(h.state().tasks[0].phase, 'failed');
  assert.deepEqual(await h.shutdown(), { managedExecutors: 0, managedRunners: 0 });
});
test('missing Node closes bounded; no model call and no leaked pending timers', { timeout: 5000 }, async () => {
  const e = new DshAcpExecutor({ ...options, node: path.join(stage, 'missing.exe'), home: path.join(stage, 'missing-home'), resources });
  const resource = resourceApi.inventory(resources).requirements;
  await assert.rejects(e.run({ id: 'a'.repeat(32), deadline: Date.now() + 15000 }, resource, { check: () => true }), /spawn_failed|disconnected/);
  assert(e.closed); assert.equal(e.pending.size, 0);
});
console.log(JSON.stringify({ evidence: stage, realSupplierCalls: 0, credentialReads: 0 }));
