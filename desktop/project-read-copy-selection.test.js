'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const { createOwnedCopySourceSelection } = require('./project-read-copy-selection');
const { createOwnedCopySelectionHostForTest } = require('./project-read-owned-host');
const { createOwnedCopySelectionPortForTest } = require('./project-read-native-port');
const root = path.join(__dirname, '..', 'owned-copy-fixtures', 'project-read-t2b-owned-own123', 'project');
function setup(t, picker = async d => ({ canceled: false, filePaths: [path.join(d.rootPath, 'src/a.js')] })) {
  const frame = { parent: null, detached: false, processId: 2, routingId: 4, url: 'file:///own.html' };
  const contents = { mainFrame: frame, isDestroyed: () => false }, window = { webContents: contents, isDestroyed: () => false }, task = {};
  let wall = 1000, mono = 1, calls = 0, stopped = 0;
  const context = { task, expiresAtMs: 30000, active: true };
  const gate = createOwnedCopySourceSelection({ enabled: true, window, pageURL: frame.url, task, expiresAtMs: 30000,
    current: () => context, now: () => wall, clock: () => mono,
    chooseFiles: async d => { calls++; return picker(d); }, onStop: () => { stopped++; } });
  const event = { sender: contents, senderFrame: frame };
  const detail = { selectionRef: 'a'.repeat(48), rootPath: root, relativeFiles: ['src/a.js','docs/info.md'], expiresAtMs: 29000 };
  t.after(async () => { gate.revoke('released'); await gate.settled(); });
  return { gate, event, frame, contents, context, detail, counts: () => ({ calls, stopped }),
    clock: (a,b) => { wall=a; mono=b; } };
}
test('C2 defaults off before window, filesystem or picker access', () => {
  for (const f of [createOwnedCopySourceSelection,createOwnedCopySelectionHostForTest,createOwnedCopySelectionPortForTest]) {
    assert.equal(f(),null); assert.throws(() => f({ enabled: 1 }));
  }
});
test('C2 exact actual-window admission, once-only subset, no root/path/permission in public state', async t => {
  const h=setup(t), permit=h.gate.admit(h.event);
  const chosen=await h.gate.select(permit,h.detail);
  assert.deepEqual(chosen,{ cancelled:false,relativeFiles:['src/a.js'] });
  assert.equal(h.counts().calls,1); assert.equal(h.gate.state().selectedFiles,1);
  assert.equal(h.gate.state().arbitraryUserRootsSupported,false);
  assert(!JSON.stringify(h.gate.state()).includes('rootPath')); assert(!JSON.stringify(h.gate.state()).includes('src/a.js'));
  assert.throws(() => h.gate.admit(h.event));
  await assert.rejects(h.gate.select(permit,h.detail),/admission_denied/);
});
for (const origin of ['window','frame','route','document','task','expires']) test('C2 changed context cannot mint/reuse authority: '+origin, async t => {
  const h=setup(t); let e=h.event;
  if(origin==='window')e={...e,sender:{}};
  if(origin==='frame')e={...e,senderFrame:{...h.frame}};
  if(origin==='route')h.frame.routingId++;
  if(origin==='document')h.contents.mainFrame={...h.frame};
  if(origin==='task')h.context.task={};
  if(origin==='expires')h.context.expiresAtMs++;
  assert.throws(() => h.gate.admit(e)); assert.equal(h.counts().calls,0);
});
test('C2 copied or foreign grant cannot invoke native picker', async t => {
  const a=setup(t), b=setup(t), grant=a.gate.admit(a.event); b.gate.admit(b.event);
  await assert.rejects(b.gate.select(grant,b.detail),/admission_denied/);
  await assert.rejects(a.gate.select({...grant},a.detail),/admission_denied/);
  assert.equal(a.counts().calls+b.counts().calls,0);
});
for (const value of ['D:\\user\\copy','\\\\server\\copy','D:\\owned\\.runtime-cache\\copy',root+'\\..']) {
  test('C2 only a fresh fixed own source may reach picker, not '+value, async t => {
    const h=setup(t), grant=h.gate.admit(h.event);
    await assert.rejects(h.gate.select(grant,{...h.detail,rootPath:value}),/selection_invalid/);
    assert.equal(h.counts().calls,0);
  });
}
for (const files of [[],[path.resolve(root,'../outside.js')],[path.join(root,'unselected/omitted.txt')],
  [path.join(root,'src/a.js'),path.join(root,'SRC/A.JS')],['relative.js'],Array(17).fill(path.join(root,'src/a.js'))]) {
  test('C2 picker cannot widen whitelist or pass duplicate/empty/relative paths: '+JSON.stringify(files), async t => {
    const h=setup(t,async()=>({canceled:false,filePaths:files}));
    await assert.rejects(h.gate.select(h.gate.admit(h.event),h.detail)); assert.equal(h.gate.state().selectedFiles,0);
    assert.equal(h.gate.state().reason,'selection_invalid');
  });
}
test('C2 native picker case variation resolves to exact original relative spelling', async t => {
  const h=setup(t,async()=>({canceled:false,filePaths:[path.join(root,'SRC/A.JS')]}));
  assert.deepEqual(await h.gate.select(h.gate.admit(h.event),h.detail),{cancelled:false,relativeFiles:['src/a.js']});
});
test('C2 user picker cancellation is explicit, does not claim a body permit or retry', async t => {
  const h=setup(t,async()=>({canceled:true,filePaths:[]}));
  assert.deepEqual(await h.gate.select(h.gate.admit(h.event),h.detail),{cancelled:true});
  assert.equal(h.gate.state().reason,'selection_cancelled'); assert.equal(h.gate.state().cleanup,'complete');
  assert.throws(()=>h.gate.admit(h.event));
});
test('C2 pending native picker remains pending after cancel, late acceptance is burned', async t => {
  let resolve; const h=setup(t,()=>new Promise(r=>{resolve=r;}));
  const pending=h.gate.select(h.gate.admit(h.event),h.detail); await Promise.resolve();
  h.gate.revoke('cancelled'); assert.equal(h.gate.state().cleanup,'pending');
  resolve({canceled:false,filePaths:[path.join(root,'src/a.js')]});
  await assert.rejects(pending,/cancelled/); await h.gate.settled();
  assert.equal(h.gate.state().cleanup,'complete'); assert.equal(h.gate.state().selectedFiles,0);
});
for (const kind of ['expiry','backward','document','task']) test('C2 context/clock rechecked after actual picker wait: '+kind, async t => {
  let resolve; const h=setup(t,()=>new Promise(r=>{resolve=r;}));
  const pending=h.gate.select(h.gate.admit(h.event),h.detail); await Promise.resolve();
  if(kind==='expiry')h.clock(29000,2);
  if(kind==='backward')h.clock(999,2);
  if(kind==='document')h.contents.mainFrame={...h.frame};
  if(kind==='task')h.context.active=false;
  resolve({canceled:false,filePaths:[path.join(root,'src/a.js')]});
  await assert.rejects(pending); assert.equal(h.gate.state().selectedFiles,0);
});
