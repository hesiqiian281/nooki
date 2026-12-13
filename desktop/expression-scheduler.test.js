'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { normalizeState, createGate, createScheduler } = require('../ui/expression-scheduler');
const { suitableExpressions } = require('../ui/pet-behavior');
const { find, sliceBetween } = require('../scripts/test-slice.cjs');
const dto = (overrides = {}) => ({ version: 1, scope: 'desktop:local-user:persona:p_12345678',
  persona_id: 'p_12345678', request_id: 'request-1', phase: 'reply', stage: 'medium',
  mode: 'hybrid', emotion: 'sad', expression: 'sad', activity: 'speaking',
  issued_at: 1000, expires_at: 61000, ...overrides });
const source = { contextId: 'context-1', requestId: 'request-1' };
function gateFixture() {
  let clock = 1000;
  const gate = createGate(() => clock);
  assert.equal(gate.context({ contextId: 'context-1', personaId: 'p_12345678' }), true);
  assert.equal(gate.begin(source), true);
  return { gate, advance: value => { clock = value; } };
}
test('strict DTO only forwards whitelisted presentation fields', () => {
  assert.equal(normalizeState(dto({ path: 'C:/secret', parameters: { evil: 1 } }), 1000).path, undefined);
  for (const change of [{ expression: 'C:/secret.exp3.json' }, { emotion: 'shell' },
    { activity: 'exec' }, { scope: 'group:1' }, { stage: 'unknown' }, { version: 2 },
    { persona_id: 'p_87654321' }, { persona_id: ['p_12345678'] }, { expression: 'playful' },
    { phase: 'fallback' }, { issued_at: 999999 }, { expires_at: NaN },
    { expires_at: 62000 }, { expires_at: 1000 }, { mode: 'work' }]) {
    assert.equal(normalizeState(dto(change), 1000), null, JSON.stringify(change));
  }
});
test('reply accepted once; replay and restarting completed request are refused', () => {
  const { gate } = gateFixture();
  assert.ok(gate.accept(source, dto()));
  assert.equal(gate.accept(source, dto()), null);
  assert.equal(gate.begin(source), false);
});
test('new request rejects previous reply and previous voice completion', () => {
  const { gate } = gateFixture();
  gate.begin({ ...source, requestId: 'request-2' });
  assert.equal(gate.accept(source, dto()), null);
  assert.equal(gate.matches(source), false);
  assert.equal(gate.begin(source), false);
});
test('role change and revoke clear pending replies and voice source', () => {
  const { gate } = gateFixture();
  gate.context({ contextId: 'context-2', personaId: 'p_87654321' });
  assert.equal(gate.accept(source, dto()), null);
  const next = { contextId: 'context-2', requestId: 'request-2' };
  gate.begin(next); gate.revoke();
  assert.equal(gate.matches(next), false);
});
test('expiry is not renewed and pending request has a hard deadline', () => {
  const { gate, advance } = gateFixture();
  assert.ok(gate.accept(source, dto()));
  advance(61000); assert.equal(gate.current(), null);
  advance(301000); assert.equal(gate.matches(source), false);
});
test('in-flight begin cannot renew a deadline; retired IDs and capacity fail closed', () => {
  const { gate, advance } = gateFixture();
  advance(300999); assert.equal(gate.begin(source), true);
  advance(301000); assert.equal(gate.begin(source), false);
  gate.revoke(); assert.equal(gate.begin(source), false);
  for (let n = 2; n <= 129; n++) assert.equal(gate.begin({ ...source, requestId: `request-${n}` }), true);
  assert.equal(gate.begin({ ...source, requestId: 'request-130' }), false);
  advance(601000); assert.equal(gate.begin({ ...source, requestId: 'request-130' }), true);
});
test('default scope cannot accept an explicitly scoped other role', () => {
  const gate = createGate(() => 1000);
  gate.context({ contextId: 'context-1', personaId: '' }); gate.begin(source);
  assert.equal(gate.accept(source, dto()), null);
  assert.ok(gate.accept(source, dto({ scope: 'desktop:local-user' })));
});
test('manual selection survives activity changes until cancelled or TTL', () => {
  let clock = 1000; const scheduler = createScheduler(() => clock);
  scheduler.manual('playful'); scheduler.update({ activity: 'thinking', emotion: 'sad' });
  assert.equal(scheduler.current().expression, 'playful');
  scheduler.manual('neutral'); assert.equal(scheduler.current().expression, 'thinking');
  scheduler.manual('playful'); clock += 120000;
  assert.equal(scheduler.current().expression, 'thinking');
});
test('error outranks manual and interaction; ending error restores manual', () => {
  const scheduler = createScheduler(() => 1000);
  scheduler.manual('sad'); scheduler.interact('playful');
  scheduler.update({ activity: 'error' }); assert.equal(scheduler.current().expression, 'error');
  scheduler.finishInteraction(); scheduler.update({ activity: 'idle' });
  assert.equal(scheduler.current().expression, 'sad');
});
test('fallback error remains necessary during optional voice and expires without growth', () => {
  let clock = 1000; const scheduler = createScheduler(() => clock);
  scheduler.manual('playful');
  scheduler.update({ activity: 'speaking', expression_state: dto({ phase: 'fallback',
    expression: 'error', activity: 'error', expires_at: 7000 }) });
  assert.equal(scheduler.current().expression, 'error');
  clock = 7000; assert.equal(scheduler.current().expression, 'playful');
});
test('temporary touch restores reply and manual, not a permanent face', () => {
  let clock = 1000; const scheduler = createScheduler(() => clock);
  scheduler.update({ activity: 'idle', expression_state: dto() });
  scheduler.interact('thinking'); assert.equal(scheduler.current().expression, 'thinking');
  clock += 2400; assert.equal(scheduler.current().expression, 'sad');
  scheduler.manual('angry'); scheduler.interact('neutral', 15000); scheduler.finishInteraction();
  assert.equal(scheduler.current().expression, 'angry');
});
test('reply outranks activity; expired reply cannot leave stale sadness', () => {
  let clock = 1000; const scheduler = createScheduler(() => clock);
  scheduler.update({ activity: 'idle', emotion: 'sad', expression_state: dto() });
  assert.equal(scheduler.current().expression, 'sad');
  clock = 61000; assert.equal(scheduler.current().expression, 'neutral');
});
test('same face is not restarted and failed application can be retried', () => {
  const scheduler = createScheduler(() => 1000);
  scheduler.manual('sad'); assert.equal(scheduler.current().changed, true);
  scheduler.update({ activity: 'thinking' }); assert.equal(scheduler.current().changed, false);
  scheduler.retry(); assert.equal(scheduler.current().changed, true);
});
test('new context and explicit reset discard old manual/temporary state', () => {
  const scheduler = createScheduler(() => 1000);
  scheduler.update({ contextId: 'one' }); scheduler.manual('sad'); scheduler.interact('angry');
  scheduler.update({ contextId: 'two' }); assert.equal(scheduler.current().expression, 'neutral');
  scheduler.manual('sad'); scheduler.update({ reset: true });
  assert.equal(scheduler.current().expression, 'neutral');
});
test('random pools are context appropriate and automatic values cannot be arbitrary code', () => {
  assert.deepEqual(suitableExpressions('sad'), ['sad', 'neutral']);
  assert.deepEqual(suitableExpressions('calm'), ['thinking', 'neutral']);
  assert.equal(suitableExpressions('angry').includes('playful'), false);
  const scheduler = createScheduler(() => 1000);
  assert.equal(scheduler.manual('run-shell'), false);
  assert.equal(scheduler.interact('run-shell'), false);
});
test('idle is lowest priority, bounded, and restores normal state', () => {
  let clock = 1000; const scheduler = createScheduler(() => clock);
  scheduler.idle('playful'); assert.equal(scheduler.current().expression, 'playful');
  clock += 3000; assert.equal(scheduler.current().expression, 'neutral');
  scheduler.manual('sad'); scheduler.idle('playful');
  assert.equal(scheduler.current().expression, 'sad');
});
test('renderer TTS guards late completion and publish is independent of automatic voice', () => {
  const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
  const renderer = read('ui/app.js');
  assert.match(renderer, /speechToken !== speechGeneration \|\| !samePetSource\(source\)/);
  const send = renderer.slice(renderer.indexOf('async function sendMessage('), renderer.indexOf('async function retryBackend('));
  const publish = send.indexOf('publishReplyExpression(result, source);');
  const voice = send.indexOf('state.preferences?.ttsAutoRead');
  assert.ok(publish >= 0 && voice >= 0, 'both expression publish and voice guard must exist in sendMessage');
  assert.ok(publish < voice, 'expression publish must precede the automatic voice guard');
  // 桌宠的 IPC 已搬进 desktop/ipc-pet.js：这条「先校验来源再吃上下文」的断言跟着换文件，判定不变。
  assert.match(read('desktop/ipc-pet.js'), /isTrustedMainFrame\(event\).*petExpressionGate.context/);
  assert.match(read('ui/pet.js'), /clearInterval\(expressionTimer\)/);
});
test('model keeps appearance last and releases mouth ownership when audio stops', () => {
  const model = fs.readFileSync(path.join(__dirname, 'vendor/cubism/Demo/src/lappmodel.ts'), 'utf8');
  assert.ok(model.indexOf('for (const [id, value] of Object.entries(this._desktopAppearance))')
    > model.indexOf('this._updateScheduler.onLateUpdate'));
  assert.match(model, /value === null \? null/);
  assert.match(model, /this\._model\.loadParameters\(\);\s*const parameters = new Float32Array\(this\._model\.getParameterCount\(\)\)/);
  assert.match(model, /this\._model\.setParameterValueByIndex\(index, parameters\[index\]\)/);
  const live = fs.readFileSync(path.join(__dirname, 'live2d-entry.ts'), 'utf8');
  assert.match(live, /generation !== interactionGeneration/);
  assert.match(live, /if \(!active\) getModel\(\)\?\.setExternalLipSyncValue\(null\)/);
  const delegate = fs.readFileSync(path.join(__dirname, 'vendor/cubism/Demo/src/lappdelegate.ts'), 'utf8');
  assert.match(delegate, /if \(!\(existingCanvas instanceof HTMLCanvasElement\)\) \{\s*canvas.style.width/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'ui/pet.css'), 'utf8'), /width: calc\(100% - 36px\)/);
});

test('interaction snapshots pre-effect base and restores props without doubling expression parameters', () => {
  const file = fs.readFileSync(path.join(__dirname, 'vendor/cubism/Demo/src/lappmodel.ts'), 'utf8');
  const beginAt = find(file, '  public beginDesktopInteraction(): void');
  const restoreAt = beginAt + find(file.slice(beginAt), '  public restoreDesktopInteraction(): void');
  const endAt = restoreAt + find(file.slice(restoreAt), '  /**');
  const methods = file.slice(beginAt, endAt)
    .replaceAll('public ', '').replaceAll('(): void', '()');
  const fake = { base: [0, 0.5, 0], frame: [1, 0.5, 0],
    loadParameters() { this.frame = [...this.base]; },
    getParameterCount() { return this.frame.length; },
    getParameterValueByIndex(index) { return this.frame[index]; },
    setParameterValueByIndex(index, value) { this.frame[index] = value; },
    saveParameters() { this.base = [...this.frame]; },
  };
  const Model = vm.runInNewContext(`(class { constructor(model) { this._model=model; } ${methods} })`, { Float32Array });
  const model = new Model(fake);
  model.beginDesktopInteraction(); fake.frame = [1, 0.8, 1]; fake.saveParameters();
  model.restoreDesktopInteraction();
  assert.deepEqual(fake.base, [0, 0.5, 0]);
  fake.frame[2] = 0.4; model.restoreDesktopInteraction();
  assert.equal(fake.frame[2], 0.4, 'second callback is inert');
});

function speechFixture(speak, petFails = false) {
  const renderer = fs.readFileSync(path.join(__dirname, '..', 'ui/app.js'), 'utf8');
  const region = sliceBetween(renderer, 'let petExpressionContextId =', 'function startLipSync(audio)');
  const calls = { synth: [], pet: [], audio: 0, play: 0, toast: [], revoked: null };
  const context = vm.createContext({
    crypto: { randomUUID: () => 'context-1' }, Promise,
    activeSpeech: null, speechPending: false,
    state: { personaId: 'p_12345678', preferences: { ttsEmotion: 'auto', ttsVolume: 70 } },
    $: () => ({ value: 'hybrid' }),
    window: { addEventListener: () => {}, whaleApp: {
      speak: async payload => { calls.synth.push(payload); return speak(payload); },
      setPetActivity: async (...args) => { calls.pet.push(args); if (petFails) throw Error('no pet'); },
      onPetPresentationRevoked: callback => { calls.revoked = callback; },
    } },
    atob: () => 'sample', Uint8Array, Blob: class {},
    URL: { createObjectURL: () => 'blob:offline', revokeObjectURL: () => {} },
    Audio: class { constructor() { calls.audio++; } addEventListener() {} pause() {} async play() { calls.play++; } },
    startLipSync: () => () => {}, showToast: value => calls.toast.push(value),
  });
  vm.runInContext(region, context);
  const button = { disabled: false, textContent: '朗读', setAttribute: () => {} };
  return { calls, context, button, run: () => context.speakMessage(button, '在呢。', { emotion: 'sad', automatic: true }) };
}
test('late TTS is not played after role/visibility revoke and pending synthesis stays single-flight', async () => {
  let finish; const fixture = speechFixture(() => new Promise(resolve => { finish = resolve; }));
  const pending = fixture.run();
  fixture.calls.revoked();
  await fixture.run();
  assert.equal(fixture.calls.synth.length, 1);
  finish({ ok: true, base64: 'offline', mime: 'audio/wav', emotion: 'sad' }); await pending;
  assert.equal(fixture.calls.audio, 0);
  assert.equal(fixture.button.disabled, false);
  assert.equal(fixture.context.speechPending, false);
});
test('reply emotion drives auto voice and pet failure does not block audio', async () => {
  const fixture = speechFixture(async () => ({ ok: true, base64: 'offline', mime: 'audio/wav', emotion: 'sad' }), true);
  await fixture.run();
  assert.equal(fixture.calls.synth[0].emotion, 'sad');
  assert.equal(fixture.calls.play, 1);
  assert.equal(fixture.calls.pet[0][1], 'sad');
  fixture.context.stopActiveSpeech(); await Promise.resolve();
  assert.equal(fixture.calls.pet.at(-1)[0], 'idle');
});
test('cancelled TTS failure does not toast an error in the newly selected role', async () => {
  let fail; const fixture = speechFixture(() => new Promise((_resolve, reject) => { fail = reject; }));
  const pending = fixture.context.speakMessage(fixture.button, '在呢。', { emotion: 'sad' });
  vm.runInContext("state.personaId='p_87654321'; petExpressionContextId='context-2'; stopActiveSpeech();", fixture.context);
  fail(Error('late old-role error')); await pending;
  assert.deepEqual(fixture.calls.toast, []);
  assert.equal(fixture.calls.audio, 0);
});
