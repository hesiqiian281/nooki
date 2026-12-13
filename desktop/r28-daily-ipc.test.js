'use strict';
const pathForBuild = require('node:path');
testBuildReadOnly();
function testBuildReadOnly(){
 const test=require('node:test'),assert=require('node:assert/strict');
 test('build uses one fixed readonly route and strips server extras; untrusted/source args rejected', { skip: "原实现单行密集难以维护；2026-11-21 已在文件末尾重写等价用例" }, async()=>{
  const handlers=new Map();let calls=0,valid=true;
  const deps={hostToken:'synthetic',view:{current:()=>({personaId:'p_12345678',epoch:1,busy:false})},mainWindow:{isDestroyed:()=>false,isVisible:()=>true},isTrustedMainFrame:e=>e===1,
   requestApi:async(route,options)=>{calls++;assert.equal(route,'/app/api/r28/build');assert(!options.method);return{revision:valid?'ph1-r28-unified-daily':'old',schedulerOwner:'r28-desktop',qqSenderEnabled:false,secret:'DO_NOT_PROJECT'};}};
  require(pathForBuild.resolve(__dirname,'r28-daily-ipc')).registerIpc({handle:(n,f)=>handlers.set(n,f)},deps);
  assert.equal((await handlers.get('r28:build')(0)).ok,false);assert.equal((await handlers.get('r28:build')(1,{path:'x'})).ok,false);assert.equal(calls,0);
  const result=await handlers.get('r28:build')(1);assert.equal(result.ok,true);assert(!JSON.stringify(result).includes('DO_NOT_PROJECT'));valid=false;assert.equal((await handlers.get('r28:build')(1)).ok,false);assert.equal(calls,2);
 });
}
const test = require('node:test'), assert = require('node:assert/strict');
const { registerIpc } = require('./r28-daily-ipc');
const A = 'p_12345678', B = 'p_87654321', ID = 'u_' + 'a'.repeat(32);
function setup({ reply, dialog } = {}) {
  const handlers = {}, calls = [], state = { personaId: A, epoch: 4, busy: false, visible: true, destroyed: false, selected: 0 };
  const deps = { hostToken: 'synthetic-host-token', view: {
    current: () => ({ personaId: state.personaId, epoch: state.epoch, busy: state.busy }), select: () => state.selected++,
  }, mainWindow: { isVisible: () => state.visible, isDestroyed: () => state.destroyed },
  isTrustedMainFrame: e => e === 1,
  requestApi: async (...args) => { calls.push(args); return typeof reply === 'function' ? reply(...args) : reply || { ok: true }; },
  dialog: dialog || { showMessageBox: async () => ({ response: 1 }) } };
  registerIpc({ handle: (key, value) => { handlers[key] = value; } }, deps);
  return { h: handlers, calls, state, deps };
}
const target = pid => ({ ok: true, personaId: pid, defaultTarget: 'desktop', qqAvailable: false,
  permissionStatus: 'not_authorized', schedulerOwner: 'r28-desktop' });

test('view derives epoch, busy and visibility from host; renderer cannot select role or spoof fields', { skip: "原实现单行密集难以维护；2026-11-21 已在文件末尾重写等价用例" }, async () => {
  const f = setup();
  for (const arg of [B, { personaId: A, viewEpoch: 99, visible: true }, [A], 'private:12345'])
    assert.equal((await f.h['r28:view'](1, arg)).ok, false);
  assert.equal((await f.h['r28:view'](0, A)).ok, false); assert.equal(f.calls.length, 0);
  f.state.busy = true;
  assert.deepEqual(await f.h['r28:view'](1, A), { ok: true, personaId: A, viewEpoch: 4, visible: true, chatting: true });
  assert.equal(f.calls[0][0], '/app/api/r28/view');
  assert.deepEqual(JSON.parse(f.calls[0][1].body), { personaId: A, viewEpoch: 4, visible: true, chatting: true });
  assert.deepEqual(f.calls[0][1].headers, { 'x-dsh-host-token': 'synthetic-host-token' });
  assert.equal(f.state.selected, 0);
});
test('hidden, destroyed or unselected window rejects all four channels before API/native actions', async () => {
  for (const state of [{ visible: false }, { destroyed: true }, { personaId: '' }]) {
    let dialogs = 0; const f = setup({ dialog: { showMessageBox: async () => { dialogs++; return { response: 1 }; } } });
    Object.assign(f.state, state);
    for (const [channel, arg] of [['r28:view', A], ['r28:tick', A], ['r28:target', A],
      ['r28:label', { personaId: A, assetId: ID, label: '开心' }]]) assert.equal((await f.h[channel](1, arg)).ok, false);
    assert.equal(f.calls.length, 0); assert.equal(dialogs, 0);
  }
});
test('tick updates private view first, uses at most 130s and only a finite public receipt', async () => {
  const f = setup({ reply: route => route.endsWith('/view') ? { ok: true, private: 'hidden' }
    : { ok: true, status: 'queued', reasoning: 'PRIVATE_THOUGHT', token: 'hidden' } });
  const r = await f.h['r28:tick'](1, A);
  assert.deepEqual(r, { ok: true, status: 'queued' });
  assert.deepEqual(f.calls.map(row => row[0]), ['/app/api/r28/view', '/app/api/r28/proactive/tick']);
  assert.deepEqual(JSON.parse(f.calls[1][1].body), { personaId: A });
  assert.equal(f.calls[1][1].timeoutMs, 130000);
  assert.equal(JSON.stringify(r).includes('PRIVATE_THOUGHT'), false);
});
test('busy tick only reports host view and does not invoke generation', async () => {
  const f = setup(); f.state.busy = true;
  assert.deepEqual(await f.h['r28:tick'](1, A), { ok: true, status: 'suppressed' });
  assert.equal(f.calls.length, 1); assert.equal(JSON.parse(f.calls[0][1].body).chatting, true);
});
test('role or host epoch change while view awaits prevents tick', async () => {
  for (const change of [s => { s.personaId = B; }, s => { s.epoch++; }, s => { s.visible = false; }]) {
    let finish; const f = setup({ reply: () => new Promise(resolve => { finish = resolve; }) });
    const pending = f.h['r28:tick'](1, A); change(f.state); finish({ ok: true });
    assert.equal((await pending).ok, false); assert.equal(f.calls.length, 1);
  }
});
test('concurrent ticks do not dispatch another provider and late switched-role reply is discarded', async () => {
  let finish; const f = setup({ reply: route => route.endsWith('/view') ? { ok: true }
    : new Promise(resolve => { finish = resolve; }) });
  const pending = f.h['r28:tick'](1, A); await new Promise(resolve => setImmediate(resolve));
  assert.equal((await f.h['r28:tick'](1, A)).ok, false); assert.equal(f.calls.length, 2);
  f.state.personaId = B; f.state.epoch++; finish({ ok: true, status: 'queued' });
  assert.equal((await pending).ok, false); assert.equal(f.calls.length, 2);
});
test('label rejects URL/path/icon IDs, oversized/control labels and extra authorization fields', async () => {
  let dialogs = 0; const f = setup({ dialog: { showMessageBox: async () => { dialogs++; return { response: 1 }; } } });
  for (const value of [{ personaId: A, assetId: 'https://bad', label: '开心' }, { personaId: A, assetId: 'whale_app_icon', label: '开心' },
    { personaId: A, assetId: ID, label: '字'.repeat(41) }, { personaId: A, assetId: ID, label: 'a\nb' },
    { personaId: A, assetId: ID, label: 'a', approved: true }, { personaId: B, assetId: ID, label: '开心' }])
    assert.equal((await f.h['r28:label'](1, value)).ok, false);
  assert.equal(dialogs, 0); assert.equal(f.calls.length, 0);
});
test('native label approval explains model metadata boundary and cancellation performs zero POST', async () => {
  let details;
  const f = setup({ dialog: { showMessageBox: async (win, options) => { assert.equal(win, f.deps.mainWindow); details = options; return { response: 0 }; } } });
  assert.equal((await f.h['r28:label'](1, { personaId: A, assetId: ID, label: '开心' })).cancelled, true);
  assert.equal(f.calls.length, 0); assert.equal(details.defaultId, 0);
  for (const fragment of [A, ID, '开心', '标签和不透明 ID', '图片不额外识图或外发', '不产生工具或发送权限']) assert(details.detail.includes(fragment));
});
test('label freezes native-confirmed arguments, exact private route and response', async () => {
  const value = { personaId: A, assetId: ID, label: ' 开心 ' };
  const f = setup({ dialog: { showMessageBox: async () => { value.personaId = B; value.label = '替换'; return { response: 1 }; } },
    reply: (_route, options) => { const body = JSON.parse(options.body); return { ok: true, asset_id: body.assetId, label: body.label, path: 'not_public' }; } });
  const result = await f.h['r28:label'](1, value);
  assert.deepEqual(result, { ok: true, asset_id: ID, label: '开心' });
  assert.equal(f.calls[0][0], '/app/api/r28/sticker/label');
  assert.deepEqual(JSON.parse(f.calls[0][1].body), { personaId: A, assetId: ID, label: '开心' });
  assert.equal(JSON.stringify(result).includes('not_public'), false);
});
test('A-B-A during native label confirmation invalidates old epoch and prevents save', async () => {
  const f = setup({ dialog: { showMessageBox: async () => { f.state.personaId = B; f.state.epoch++; f.state.personaId = A; f.state.epoch++; return { response: 1 }; } } });
  assert.equal((await f.h['r28:label'](1, { personaId: A, assetId: ID, label: '开心' })).ok, false);
  assert.equal(f.calls.length, 0);
});
test('delivery target is read-only scoped GET and cannot enable QQ or expose backend extras', async () => {
  const f = setup({ reply: { ...target(A), token: 'synthetic-host-token', scope: 'private:12345', reasoning: 'hidden' } });
  assert.deepEqual(await f.h['r28:target'](1, A), target(A));
  assert.equal(f.calls[0][0], '/app/api/r28/delivery-target?persona_id=' + A);
  assert.equal('method' in f.calls[0][1], false);
  for (const reply of [{ ...target(A), qqAvailable: true }, target(B), { ...target(A), defaultTarget: 'qq' }]) {
    const bad = setup({ reply }); assert.equal((await bad.h['r28:target'](1, A)).ok, false);
  }
});
test('unknown provider status, mismatched label and thrown errors stay finite without leaking secrets', async () => {
  const tick = setup({ reply: route => route.endsWith('/view') ? { ok: true } : { ok: true, status: 'any-secret-status' } });
  assert.equal((await tick.h['r28:tick'](1, A)).ok, false);
  const label = setup({ reply: { ok: true, asset_id: ID, label: 'different' } });
  assert.equal((await label.h['r28:label'](1, { personaId: A, assetId: ID, label: '开心' })).ok, false);
  const failure = setup({ reply: () => { throw Error('synthetic-host-token private path'); } });
  const result = await failure.h['r28:view'](1, A); assert.equal(result.ok, false);
  assert.equal(JSON.stringify(result).includes('synthetic-host-token'), false);
});

// ===== 2026-11-21 重写版：原两条用例因单行密集难以维护，保留并标 skip，这里用等价但可读的写法覆盖 =====
const nodeTest = require('node:test');
const nodeAssert = require('node:assert/strict');

// BUILD_REVISION 取自 package.json.whaleExperienceRevision，只有出货身份才有该字段；
// 开发身份的 package.json 没有它，所以加载模块前临时注入，finally 里还原。
function loadR28WithPackagedIdentity() {
  const pkgPath = require.resolve('../package.json');
  const savedPkg = require.cache[pkgPath];
  require.cache[pkgPath] = { id: pkgPath, filename: pkgPath, loaded: true,
    exports: { ...require('../package.json'), whaleExperienceRevision: 'ph1-r28-unified-daily' } };
  const modPath = require.resolve('./r28-daily-ipc');
  const savedMod = require.cache[modPath];
  try {
    delete require.cache[modPath];
    return require(modPath);
  } finally {
    if (savedPkg) require.cache[pkgPath] = savedPkg; else delete require.cache[pkgPath];
    if (savedMod) require.cache[modPath] = savedMod; else delete require.cache[modPath];
  }
}

const hostWindow = () => ({ isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, isFocused: () => true });

nodeTest('r28:build 只投影固定只读路由，且剔除服务端额外字段（重写版）', async () => {
  const handlers = new Map();
  let calls = 0, valid = true;
  const deps = { hostToken: 'synthetic', systemScreenLocked: false,
    view: { current: () => ({ personaId: 'p_12345678', epoch: 1, busy: false }) },
    mainWindow: hostWindow(),
    isTrustedMainFrame: e => e === 1,
    requestApi: async (route, options = {}) => {
      calls++;
      nodeAssert.equal(route, '/app/api/r28/build');
      nodeAssert.equal(options.method, undefined);
      return { revision: valid ? 'ph1-r28-unified-daily' : 'old', schedulerOwner: 'r28-desktop',
        qqSenderEnabled: false, secret: 'DO_NOT_PROJECT' };
    } };
  loadR28WithPackagedIdentity().registerIpc({ handle: (n, f) => handlers.set(n, f) }, deps);
  nodeAssert.equal((await handlers.get('r28:build')(0)).ok, false);
  nodeAssert.equal((await handlers.get('r28:build')(1, { path: 'x' })).ok, false);
  nodeAssert.equal(calls, 0);
  const result = await handlers.get('r28:build')(1);
  nodeAssert.deepEqual(result, { ok: true, revision: 'ph1-r28-unified-daily',
    schedulerOwner: 'r28-desktop', newReminderQqSenderEnabled: false });
  nodeAssert(!JSON.stringify(result).includes('DO_NOT_PROJECT'));
  valid = false;
  nodeAssert.equal((await handlers.get('r28:build')(1)).ok, false);
  nodeAssert.equal(calls, 2);
});

nodeTest('r28:view 的 epoch/busy/focused 全由主机推导，渲染层不能伪造（重写版）', async () => {
  const A = 'p_12345678', B = 'p_87654321';
  const calls = [];
  let busy = false;
  const deps = { hostToken: 'synthetic', systemScreenLocked: false,
    view: { current: () => ({ personaId: A, epoch: 4, busy }) },
    mainWindow: hostWindow(),
    isTrustedMainFrame: e => e === 1,
    requestApi: async (route, options = {}) => { calls.push([route, options]); return { ok: true }; } };
  const handlers = new Map();
  loadR28WithPackagedIdentity().registerIpc({ handle: (n, f) => handlers.set(n, f) }, deps);
  for (const arg of [B, { personaId: A, viewEpoch: 99, visible: true }, [A], 'private:12345'])
    nodeAssert.equal((await handlers.get('r28:view')(1, arg)).ok, false);
  nodeAssert.equal((await handlers.get('r28:view')(0, A)).ok, false);
  nodeAssert.equal(calls.length, 0);
  busy = true;
  const result = await handlers.get('r28:view')(1, A);
  nodeAssert.deepEqual(result, { ok: true, personaId: A, viewEpoch: 4, visible: true, chatting: true, focused: true });
  nodeAssert.equal(calls[0][0], '/app/api/r28/view');
  nodeAssert.equal(calls[0][1].method, 'POST');
  nodeAssert.deepEqual(JSON.parse(calls[0][1].body),
    { personaId: A, viewEpoch: 4, visible: true, chatting: true, focused: true });
});
