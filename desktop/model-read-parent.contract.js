'use strict';

// MR7 OWN MEMORY candidate only. No Electron, files, network, actual Python
// budget, audit, sender or production authority. These brands never leave JS.
const { createHash, randomBytes } = require('node:crypto');
const SOURCES = new WeakMap(), BUDGETS = new WeakMap(), MODELS = new WeakMap();
const LIFETIME = 60000, MAX_ACTIONS = 30, MAX_REQUEST = 16384;
const VERSION = 'mr7-synthetic-read-intent-v1';
const SAFETY = new Set(['frame_changed', 'backend_changed', 'backend_exited', 'hidden', 'locked',
  'quitting', 'migrating', 'recipient_changed', 'policy_changed', 'network_changed']);
const result = (ok, code, extra = {}) => Object.freeze({ ok, code, ...extra });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const bytes = text => Buffer.byteLength(text, 'utf8');
function exact(value, keys) {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return false;
  const ds = Object.getOwnPropertyDescriptors(value), own = Reflect.ownKeys(ds);
  return own.length === keys.length && own.every(k => typeof k === 'string' && keys.includes(k)
    && Object.hasOwn(ds[k], 'value') && ds[k].enumerable);
}
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
    .map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  return JSON.stringify(value);
}
function disabled(options) {
  if (options.enabled !== undefined && typeof options.enabled !== 'boolean') throw Error('enablement_invalid');
  return options.enabled !== true;
}
function clockValid(c) { return exact(c, ['mono', 'wall', 'set', 'clear']) && Object.values(c).every(v => typeof v === 'function'); }
function now(c) {
  const mono = c.mono(), wall = c.wall();
  if (!Number.isFinite(mono) || mono < 0 || !Number.isSafeInteger(wall) || wall < 0) throw Error('clock_invalid');
  return { mono, wall };
}
function opaque() { return Object.freeze(Object.create(null)); }

function createReadSourceForTest(options = {}) {
  if (disabled(options)) return null;
  if (!exact(options, ['enabled', 'files']) || !Array.isArray(options.files) || options.files.length < 1 || options.files.length > 4
      || Object.getPrototypeOf(options.files) !== Array.prototype
      || Reflect.ownKeys(options.files).length !== options.files.length + 1
      || Reflect.ownKeys(options.files).some(k => k !== 'length' && !Array.from({ length: options.files.length }, (_, i) => String(i)).includes(k))
      || Object.values(Object.getOwnPropertyDescriptors(options.files)).some(d => !Object.hasOwn(d, 'value'))) throw Error('source_invalid');
  let total = 0;
  const seen = new Set(), files = options.files.map(f => {
    if (!exact(f, ['path', 'content']) || typeof f.path !== 'string' || f.path.length > 160
        || !/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\.(?:md|txt|js|py)$/.test(f.path)
        || /(?:config|secret|credential|password|token|cookie|session|account)/i.test(f.path)
        || /^(?:node_modules|data|logs|profile|release|dist|vendor)\//i.test(f.path)
        || seen.has(f.path.toLowerCase()) || typeof f.content !== 'string' || f.content.includes('\0')
        || Buffer.from(f.content, 'utf8').toString('utf8') !== f.content || bytes(f.content) > 65536) throw Error('source_invalid');
    seen.add(f.path.toLowerCase()); total += bytes(f.content);
    return Object.freeze({ path: f.path, content: f.content, byteCount: bytes(f.content), baseHash: hash(f.content) });
  });
  if (total > 262144) throw Error('source_invalid');
  const source = opaque(); SOURCES.set(source, { ref: randomBytes(24).toString('hex'), files: Object.freeze(files), total, claimed: false }); return source;
}

function inspectReadSourceForTest(source) {
  const s = SOURCES.get(source); if (!s) throw Error('source_invalid');
  return Object.freeze({ claimed: s.claimed, contentAvailable: s.files !== null, originalFixtureBytes: s.total });
}

function createReadBudgetForTest(options = {}) {
  if (disabled(options)) return null;
  if (!exact(options, ['enabled', 'clock', 'maxRequests', 'requestsUsed', 'maxOutputTokens', 'totalLimit', 'reported'])
      || !clockValid(options.clock) || !['maxRequests', 'requestsUsed', 'maxOutputTokens', 'totalLimit', 'reported']
        .every(k => Number.isSafeInteger(options[k]) && options[k] >= 0)
      || options.maxRequests < 1 || options.maxRequests > 100 || options.requestsUsed > options.maxRequests
      || options.maxOutputTokens < 3 || options.maxOutputTokens > 32768 || options.totalLimit < 10) throw Error('budget_invalid');
  const start = now(options.clock), budget = opaque();
  BUDGETS.set(budget, { ...options, ref: randomBytes(24).toString('hex'), claimed: false, invalid: false, outstanding: 0,
    deadlineMono: start.mono + LIFETIME, expiresAtMs: start.wall + LIFETIME });
  return budget;
}
function inspectReadBudgetForTest(budget) {
  const b = BUDGETS.get(budget); if (!b) throw Error('budget_invalid');
  return Object.freeze({ requestsUsed: b.requestsUsed, reported: b.reported, outstanding: b.outstanding,
    claimed: b.claimed, invalid: b.invalid, maxRequests: b.maxRequests, maxOutputTokens: b.maxOutputTokens });
}
function invalidateReadBudgetForTest(budget) {
  const b = BUDGETS.get(budget); if (!b) throw Error('budget_invalid'); b.invalid = true;
}

function createFixedReadModelPortForTest(options = {}) {
  if (disabled(options)) return null;
  if (!exact(options, ['enabled', 'hold', 'outcome']) || typeof options.hold !== 'boolean'
      || !['valid', 'unknown', 'failed'].includes(options.outcome)) throw Error('fixed_model_invalid');
  const row = { calls: 0, claimed: false, hash: null, settle: null };
  const { hold, outcome } = options;
  const port = Object.freeze({
    release() { row.settle?.(); },
    status() { return Object.freeze({ calls: row.calls, requestHash: row.hash, productionSender: false }); },
  });
  row.start = frozen => {
    if (row.calls) throw Error('fixed_model_reused');
    row.calls++; row.hash = hash(frozen);
    return new Promise((resolve, reject) => {
      row.settle = () => {
        row.settle = null;
        if (outcome === 'failed') reject(Error('fixed_model_failed'));
        else resolve(Object.freeze({ outcome, usage: outcome === 'valid' ? 10 : null }));
      };
      if (!hold) row.settle();
    });
  };
  MODELS.set(port, row); return port;
}

function createReadParentForTest(options = {}) {
  if (disabled(options)) return Object.freeze({ enabled: false, code: 'disabled' });
  if (!exact(options, ['enabled', 'source', 'budget', 'model', 'host', 'syntheticMeterReady'])
      || !SOURCES.has(options.source) || !BUDGETS.has(options.budget) || !MODELS.has(options.model)
      || typeof options.syntheticMeterReady !== 'boolean'
      || !exact(options.host, ['clock', 'context', 'confirm', 'subscribeSafety'])
      || !clockValid(options.host.clock) || !['context', 'confirm', 'subscribeSafety'].every(k => typeof options.host[k] === 'function')
      || BUDGETS.get(options.budget).clock !== options.host.clock) throw Error('parent_ports_invalid');
  const { source, budget, model, syntheticMeterReady } = options;
  const host = Object.freeze({ ...options.host }), clockPin = Object.freeze({ ...host.clock });
  const b = BUDGETS.get(budget), m = MODELS.get(model);
  const owners = new WeakMap(); let current = null, used = false;
  function context() {
    const c = host.context();
    if (!exact(c, ['frame', 'backend', 'source', 'budget', 'recipientRevision', 'policyRevision', 'networkRevision',
      'dailyRevision', 'goalRevision', 'enabled', 'visible', 'locked', 'quitting', 'migrating'])
        || !c.frame || typeof c.frame !== 'object' || !c.backend || typeof c.backend !== 'object'
        || !['recipientRevision', 'policyRevision', 'networkRevision', 'dailyRevision', 'goalRevision']
          .every(k => typeof c[k] === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(c[k]))
        || !['enabled', 'visible', 'locked', 'quitting', 'migrating'].every(k => typeof c[k] === 'boolean')) throw Error('context_invalid');
    if (!c.enabled) throw Error('disabled'); if (!c.visible) throw Error('hidden');
    for (const k of ['locked', 'quitting', 'migrating']) if (c[k]) throw Error(k);
    if (c.source !== source || c.budget !== budget) throw Error('binding_changed');
    return Object.freeze({ ...c });
  }
  function detach(r) {
    if (r.timer !== null) { try { host.clock.clear(r.timer); r.timer = null; } catch { r.cleanupFailed = true; } }
    if (r.unsubscribe) { const remove = r.unsubscribe; r.unsubscribe = null; try { remove(); } catch { r.cleanupFailed = true; } }
  }
  function stop(r, reason) {
    if (!r.reason) {
      r.reason = reason; r.abort.abort(); r.interrupt(); r.forwardApproved = false;
      r.request?.fill(0); r.request = null; r.capture = null; r.goal = null;
      // Release our issued source storage too, not just the derived request.
      // Caller-owned input strings and copies retained by a trusted dialog cannot be erased here.
      SOURCES.get(source).files = null;
    }
    detach(r);
  }
  function check(r) {
    if (r.reason) return r.reason;
    try {
      if (!clockValid(host.clock) || Object.keys(clockPin).some(k => clockPin[k] !== host.clock[k])) throw Error('clock_invalid');
      const t = now(host.clock);
      if (t.mono < r.lastMono || t.wall < r.lastWall) throw Error('clock_invalid');
      r.lastMono = t.mono; r.lastWall = t.wall;
      if (t.mono >= r.deadlineMono || t.wall >= r.expiresAtMs) throw Error('expired');
      const c = context();
      for (const [k, reason] of [['frame', 'frame_changed'], ['backend', 'backend_changed'], ['source', 'binding_changed'],
        ['budget', 'binding_changed'], ['recipientRevision', 'recipient_changed'], ['policyRevision', 'policy_changed'],
        ['networkRevision', 'network_changed'], ['dailyRevision', 'daily_changed'], ['goalRevision', 'goal_changed']]) {
        if (c[k] !== r.pin[k]) throw Error(reason);
      }
      if (b.invalid) throw Error('budget_invalid');
      if (b.requestsUsed !== r.expectedRequests || b.reported !== r.expectedReported || b.outstanding !== r.expectedOutstanding) throw Error('budget_changed');
    } catch (e) {
      const allowed = ['clock_invalid', 'expired', 'context_invalid', 'binding_changed', 'disabled', 'hidden', 'locked', 'quitting', 'migrating',
        'frame_changed', 'backend_changed', 'recipient_changed', 'policy_changed', 'network_changed', 'daily_changed', 'goal_changed', 'budget_invalid', 'budget_changed'];
      stop(r, allowed.includes(e?.message) ? e.message : 'context_unavailable');
    }
    return r.reason;
  }
  function owned(owner) { const r = owner && owners.get(owner); if (!r || r !== current) return null; check(r); return r; }
  function action(r) {
    if (check(r)) return false;
    if (r.actions >= MAX_ACTIONS) { stop(r, 'actions_exhausted'); return false; }
    r.actions++; return true;
  }
  function status(owner) {
    const r = owned(owner); if (!r) return result(false, 'owner_invalid');
    return Object.freeze({ ok: true, code: r.reason || r.stage, stage: r.stage, actionsUsed: r.actions,
      deadlineMono: r.deadlineMono, expiresAtMs: r.expiresAtMs, confirmationsPending: r.confirmPending,
      workPending: r.workPending, modelCallsStarted: r.calls, requestHash: r.requestHash,
      captureBytes: r.captureBytes, contentAvailable: Boolean(r.capture || r.request),
      attempt: r.attempt, cleanup: !r.reason ? 'not_requested' : r.confirmPending || r.workPending ? 'pending' : r.cleanupFailed ? 'failed' : 'complete',
      syntheticOnly: true, syntheticOriginalBudgetBound: true, parentBudgetBound: false, auditBound: false,
      productionReady: false, goalVerified: false, appliedVerified: false, testsExecuted: false,
      modelForwardingAllowed: false, resumable: false });
  }
  function begin(intent) {
    if (!exact(intent, ['version', 'operation', 'goal']) || intent.version !== VERSION || intent.operation !== 'read-and-propose'
        || typeof intent.goal !== 'string' || !intent.goal.trim() || bytes(intent.goal) > 2048 || intent.goal.includes('\0')
        || Buffer.from(intent.goal, 'utf8').toString('utf8') !== intent.goal) return result(false, 'intent_invalid');
    if (used || b.claimed || m.claimed || SOURCES.get(source).claimed) return result(false, 'parent_reused');
    let pin, t; try { pin = context(); t = now(host.clock); } catch { return result(false, 'context_unavailable'); }
    const owner = opaque(), r = { taskRef: randomBytes(24).toString('hex'), pin, goal: intent.goal, stage: 'source', reason: '', actions: 0, lastMono: t.mono, lastWall: t.wall,
      deadlineMono: Math.min(b.deadlineMono, t.mono + LIFETIME), expiresAtMs: Math.min(b.expiresAtMs, t.wall + LIFETIME),
      expectedRequests: b.requestsUsed, expectedReported: b.reported, expectedOutstanding: b.outstanding,
      timer: null, unsubscribe: null, cleanupFailed: false, abort: new AbortController(), confirmPending: 0, workPending: 0,
      capture: null, captureBytes: 0, request: null, requestHash: null, forwardApproved: false, calls: 0, attempt: 'not_started' };
    r.interrupted = new Promise(resolve => { r.interrupt = resolve; });
    used = true; b.claimed = true; m.claimed = true; SOURCES.get(source).claimed = true; current = r; owners.set(owner, r);
    if (!check(r)) {
      let attaching = true;
      try {
        r.unsubscribe = host.subscribeSafety(reason => stop(r, SAFETY.has(reason) ? reason : 'lifecycle_invalid'));
        if (typeof r.unsubscribe !== 'function') throw Error();
        attaching = false;
        if (!r.reason) { attaching = true; r.timer = host.clock.set(() => stop(r, 'expired'), Math.min(r.deadlineMono - r.lastMono, r.expiresAtMs - r.lastWall)); if (r.timer === null || r.timer === undefined) throw Error(); attaching = false; }
        if (r.reason) detach(r);
      } catch { if (attaching) r.cleanupFailed = true; stop(r, 'lifecycle_unavailable'); }
    }
    return result(!r.reason, r.reason || 'created', { owner });
  }
  function projection(r, stage) {
    const files = SOURCES.get(source).files.map(f => Object.freeze({ path: f.path, byteCount: f.byteCount, baseHash: f.baseHash }));
    return Object.freeze({ version: 'mr7-fixture-confirmation-v1', stage, syntheticOnly: true,
      goal: r.goal, files: Object.freeze(files), expiresAtMs: r.expiresAtMs,
      recipient: Object.freeze({ provider: 'deepseek', origin: 'https://api.deepseek.com', model: 'deepseek-flash',
        thinking: 'disabled', stream: false, maxOutputTokens: b.maxOutputTokens }),
      requestHash: stage === 'forward' ? r.requestHash : null,
      // Human-readable exact frozen payload, never just a digest. OWN FIXTURE ONLY.
      requestPreview: stage === 'forward' ? r.request.toString('utf8') : null,
      actualExternalSendAvailable: false });
  }
  function freezeRequest(r) {
    if (!action(r)) return false;
    const payload = { version: 'mr7-fixture-frozen-data-v1', goal: r.goal, files: r.capture, inputDigest: hash(canonical(r.capture)),
      binding: { taskRef: r.taskRef, captureRef: r.captureRef, sourceRef: SOURCES.get(source).ref, budgetOwnerRef: b.ref, generation: 1,
        ...Object.fromEntries(['recipientRevision', 'policyRevision', 'networkRevision', 'dailyRevision', 'goalRevision'].map(k => [k, r.pin[k]])) },
      model: 'deepseek-flash', origin: 'https://api.deepseek.com', thinking: { type: 'disabled' }, stream: false,
      max_tokens: b.maxOutputTokens, expiresAtMs: r.expiresAtMs };
    const request = Buffer.from(canonical(payload));
    if (request.length > MAX_REQUEST) { request.fill(0); stop(r, 'input_limit'); return false; }
    r.request = request; r.requestHash = hash(request); return true;
  }
  async function confirm(owner, stage) {
    const r = owned(owner); if (!r) return result(false, 'owner_invalid');
    if (r.reason) return result(false, r.reason);
    if (r.confirmPending || r.workPending) return result(false, 'work_pending');
    if (!['source', 'metadata', 'body', 'forward'].includes(stage) || r.stage !== stage) { stop(r, 'order_invalid'); return result(false, r.reason); }
    if (stage === 'forward') {
      // Test-only qualification. Never asserts W0 eligibility or enables any real sender.
      if (!syntheticMeterReady) { stop(r, 'metering_blocked'); return result(false, r.reason); }
      if (b.requestsUsed >= b.maxRequests || b.reported + 10 > b.totalLimit || b.outstanding) { stop(r, 'budget_exhausted'); return result(false, r.reason); }
      if (!freezeRequest(r)) return result(false, r.reason);
    }
    if (!action(r)) return result(false, r.reason);
    r.confirmPending++;
    let pending;
    try {
      pending = host.confirm(projection(r, stage), Object.freeze({ signal: r.abort.signal }));
      if (!(pending instanceof Promise)) throw Error();
    } catch { r.confirmPending--; stop(r, 'confirmation_failed'); return result(false, r.reason); }
    const settled = pending.then(value => { r.confirmPending--; return { value }; }, () => { r.confirmPending--; return { failed: true }; });
    const receipt = await Promise.race([settled, r.interrupted]);
    if (check(r)) return result(false, r.reason);
    if (receipt?.failed || !exact(receipt?.value, ['approved']) || typeof receipt.value.approved !== 'boolean') { stop(r, 'confirmation_failed'); return result(false, r.reason); }
    if (!receipt.value.approved) { stop(r, stage + '_denied'); return result(false, r.reason); }
    if (stage === 'body') {
      if (!action(r)) return result(false, r.reason);
      const data = SOURCES.get(source); r.capture = data.files; r.captureBytes = data.total; r.captureRef = randomBytes(24).toString('hex');
    }
    if (stage === 'forward') { r.forwardApproved = true; r.stage = 'ready'; }
    else r.stage = { source: 'metadata', metadata: 'body', body: 'forward' }[stage];
    return result(true, stage + '_approved');
  }
  async function dispatch(owner) {
    const r = owned(owner); if (!r) return result(false, 'owner_invalid');
    if (r.reason) return result(false, r.reason);
    if (r.confirmPending || r.workPending) return result(false, 'work_pending');
    if (r.stage !== 'ready' || !r.forwardApproved || r.calls || !r.request || hash(r.request) !== r.requestHash) { stop(r, 'dispatch_denied'); return result(false, r.reason); }
    if (b.requestsUsed >= b.maxRequests || b.reported + 10 > b.totalLimit || b.outstanding) { stop(r, 'budget_exhausted'); return result(false, r.reason); }
    if (!action(r)) return result(false, r.reason);
    // Atomic OWN ledger and single attempt; no await, retry, refund or network port.
    b.requestsUsed++; b.outstanding++; r.expectedRequests++; r.expectedOutstanding++;
    r.calls++; r.forwardApproved = false; r.stage = 'model_pending'; r.attempt = 'started'; r.workPending++;
    let work;
    try { work = m.start(r.request); } catch { work = Promise.reject(Error('fixed_model_failed')); }
    const settled = work.then(value => {
      b.outstanding--; r.expectedOutstanding--; r.workPending--;
      if (value.usage !== null) { b.reported += value.usage; r.expectedReported += value.usage; }
      r.attempt = value.outcome === 'valid' ? 'settled' : 'unknown';
      check(r);
      if (!r.reason) { r.stage = 'fixture_model_settled'; stop(r, value.outcome === 'valid' ? 'fixture_model_settled' : 'model_unknown'); }
      return value;
    }, () => {
      b.outstanding--; r.expectedOutstanding--; r.workPending--; r.attempt = 'unknown';
      stop(r, 'model_unknown'); return null;
    });
    await Promise.race([settled, r.interrupted]);
    check(r); return result(r.reason === 'fixture_model_settled', r.reason || r.stage);
  }
  return Object.freeze({ enabled: true, begin, confirm, dispatch, status,
    stop(owner) { const r = owned(owner); if (!r) return result(false, 'owner_invalid'); stop(r, 'cancelled'); return status(owner); } });
}

module.exports = Object.freeze({ VERSION, createReadSourceForTest, createReadBudgetForTest, inspectReadBudgetForTest,
  inspectReadSourceForTest, invalidateReadBudgetForTest, createFixedReadModelPortForTest, createReadParentForTest });
