'use strict';
const crypto = require('node:crypto');
const { exact, REF, validText, normalizeOwnedDraftRecipient } = require('./computer-owned-draft-model-protocol');
const { allowsWebDocumentURL } = require('./computer-web-request-scope');
const { isWebModelScope, takeWebModelTicket, settleWebModelTicket } = require('./computer-web-model-scope');
const { classifyComputerTarget } = require('./computer-assist-policy');
const { validInformationalText } = require('./computer-clarification');
const { takePublicContentEvidence } = require('./computer-web-public-content');
const { takeBingResultsEvidence } = require('./computer-web-bing-search');
const { takeDraftEvidence, isFormDraftScope } = require('./computer-web-form-draft');
const { takeSiteObservation } = require('./computer-web-site-observer');
const { isSiteInputScope, takeSiteInputEvidence } = require('./computer-web-site-input');
const { isSitePreparationScope, takeSitePreparationEvidence } = require('./computer-web-site-preparation');
const { PREPARE, MANIFEST } = require('./computer-web-capabilities');
const { PLAN_FAILURE_MESSAGES } = require('./computer-plan-diagnostics');
const DRAFT_TOOLS = new Set(['web_observe_draft', 'web_fill_draft']);
const tools = new Set(['web_navigate', 'web_observe', 'web_follow', 'web_ask_user', 'web_read_public_content', 'web_read_search_results', 'web_fill_site', PREPARE.name, ...DRAFT_TOOLS]);
const token = () => crypto.randomBytes(24).toString('hex');
const MAX_PACKET_BYTES = 32768;
const PUBLIC_PACKETS = new WeakSet();
const SEARCH_PACKETS = new WeakSet();
// Private, content-free diagnostics. Never retain provider bodies, URLs,
// task text, exception stacks or credentials, and never grant authority.
const FAILURES = new WeakMap();
const BACKEND_FAILURES = new Set(['cancelled', 'web_model_failed', 'web_protocol_denied',
  'web_model_empty', 'web_model_multiple_calls', 'web_model_arguments_json', 'web_model_turn_denied',
  'web_plan_denied', 'web_initial_receipt_denied', 'web_progress_denied', 'web_permission_denied',
  'web_action_denied', 'web_tool_receipt_denied', 'web_selection_denied', 'web_session_protocol_denied',
  'web_budget_exceeded', 'web_time_limit', 'web_execution_uncertain', 'web_configuration_denied', 'web_coordinator_stopped',
  ...Object.keys(PLAN_FAILURE_MESSAGES)]);
const ERROR_CODES = new Map([
  ['backend_unavailable', 'web_backend_unavailable'], ['unavailable', 'web_backend_unavailable'],
  ['backend_changed', 'web_backend_changed'], ['backend_failed', 'web_backend_rejected'],
  ['recipient_changed', 'web_recipient_changed'], ['invalid_recipient', 'web_recipient_denied'],
  ['stopped', 'web_coordination_stopped'], ['answer_source_denied', 'web_source_expired_or_changed'],
  ['search_answer_source_denied', 'web_source_expired_or_changed'],
  ['site_document_changed', 'web_source_expired_or_changed'],
  ['site_scope_denied', 'web_permission_denied'], ['site_tool_denied', 'web_action_denied'],
  ['site_evidence_denied', 'web_tool_receipt_denied'],
  ...['invalid_coordination', 'invalid_plan', 'invalid_subgoal', 'invalid_subgoal_evidence',
    'forged_receipt', 'forged_subgoal', 'invalid_bridge_state', 'invalid_bridge_event', 'invalid_progress',
    'changed_public_plan', 'invalid_model_permit', 'invalid_document', 'invalid_observation', 'invalid_link',
    'invalid_navigation', 'invalid_answer', 'answer_index_denied', 'search_answer_index_denied',
    'mixed_answer_selection', 'answer_without_plan'].map(reason => [reason, 'web_protocol_denied']),
]);
function coordinationFailure(error, stage) {
  const existing = FAILURES.get(error); if (existing) return error;
  let reason; try { reason = error?.message; } catch { /* no arbitrary exception data */ }
  const code = BACKEND_FAILURES.has(reason) ? reason : ERROR_CODES.get(reason) || 'web_coordination_uncertain';
  const wrapped = Error('web_coordination_failed');
  FAILURES.set(wrapped, Object.freeze({ code, stage,
    ...(typeof error?.detail?.check === 'string' ? { readCheck: error.detail.check } : {}) })); return wrapped;
}
function readWebCoordinationFailure(error) { return FAILURES.get(error) || null; }

function selectSearchResults(selection, { packet, ledger, networkScope, modelScope, generation, now }) {
  if (!exact(selection, ['sourceRef', 'resultIndices']) || !REF.test(selection.sourceRef || '')
      || !Array.isArray(selection.resultIndices) || selection.resultIndices.length < 1 || selection.resultIndices.length > 6
      || selection.resultIndices.some((index, i, list) => !Number.isInteger(index) || index < 0 || index > 9 || (i && index <= list[i - 1]))
      || !SEARCH_PACKETS.has(packet) || !isWebModelScope(modelScope) || !modelScope.allowsSearchResults(networkScope)
      || ![...ledger.values()].includes(packet.hostReceipt) || packet.hostReceipt.ref !== selection.sourceRef
      || packet.generation !== generation || now() >= packet.expiresAtMs || now() < packet.searchResults.capturedAtMs
      || !allowsWebDocumentURL(networkScope, packet.url)) throw Error('search_answer_source_denied');
  const content = packet.searchResults;
  if (selection.resultIndices.some(index => index >= content.results.length)) throw Error('search_answer_index_denied');
  const answer = Object.freeze({ kind: 'bing-search-results', coverage: content.coverage, untrustedContent: true, goalVerified: false,
    source: Object.freeze({ title: content.title, url: packet.url, generation, capturedAtMs: content.capturedAtMs }),
    query: content.query, externalNavigation: false, expiresAtMs: packet.expiresAtMs,
    results: Object.freeze(selection.resultIndices.map(index => content.results[index])) });
  if (Buffer.byteLength(JSON.stringify(answer)) > 12000) throw Error('search_answer_limit');
  return answer;
}

// The model selects indices, never supplies displayed prose or a source URL.
// Only a live packet actually minted by this main process may supply excerpts.
function selectSourceExcerpts(selection, { packet, ledger, networkScope, modelScope, generation, now }) {
  if (!exact(selection, ['sourceRef', 'blockIndices']) || !REF.test(selection.sourceRef || '')
      || !Array.isArray(selection.blockIndices) || selection.blockIndices.length < 1 || selection.blockIndices.length > 6
      || selection.blockIndices.some((index, i, list) => !Number.isInteger(index) || index < 0 || index > 23 || (i && index <= list[i - 1]))
      || !PUBLIC_PACKETS.has(packet) || !isWebModelScope(modelScope) || !modelScope.allowsPublicContent(networkScope)
      || ![...ledger.values()].includes(packet.hostReceipt) || packet.hostReceipt.ref !== selection.sourceRef
      || packet.generation !== generation || now() >= packet.expiresAtMs || now() < packet.publicContent.capturedAtMs
      || !allowsWebDocumentURL(networkScope, packet.url)) throw Error('answer_source_denied');
  const content = packet.publicContent;
  if (selection.blockIndices.some(index => index >= content.blocks.length)) throw Error('answer_index_denied');
  const answer = Object.freeze({ kind: 'source-excerpts', coverage: 'visible-main-blocks', untrustedContent: true, goalVerified: false,
    source: Object.freeze({ title: content.title, url: packet.url, generation, capturedAtMs: content.capturedAtMs }),
    expiresAtMs: packet.expiresAtMs,
    excerpts: Object.freeze(selection.blockIndices.map(blockIndex => Object.freeze({ blockIndex, text: content.blocks[blockIndex].text }))) });
  if (Buffer.byteLength(JSON.stringify(answer)) > 12000) throw Error('answer_limit');
  return answer;
}

// The only serialization boundary for page observations. Raw DOM, values,
// screenshots and searchboxes never pass through to the backend/model.
function semanticPacket(result, tool, { networkScope, modelScope, draftScope, siteScope, siteInputScope, sitePreparationScope, expiresAtMs, now, ledger, requestId }) {
  let siteInput, sitePreparation;
  if (tool === PREPARE.name) {
    if (!isWebModelScope(modelScope) || !modelScope.allowsSitePreparation(sitePreparationScope)
        || !isSitePreparationScope(sitePreparationScope, siteScope, networkScope, siteInputScope)) throw Error('site_scope_denied');
    sitePreparation = takeSitePreparationEvidence(result, { preparationScope: sitePreparationScope,
      scope: siteScope, networkScope, inputScope: siteInputScope, now });
    if (!sitePreparation) throw Error('site_evidence_denied');
    result = { ok: true, generation: sitePreparation.generation, url: sitePreparation.url };
  }
  if (tool === 'web_fill_site') {
    if (!isWebModelScope(modelScope) || !modelScope.allowsSiteInput(siteInputScope)
        || !isSiteInputScope(siteInputScope, siteScope, networkScope)) throw Error('site_scope_denied');
    siteInput = takeSiteInputEvidence(result, { inputScope: siteInputScope, scope: siteScope, networkScope, now });
    if (!siteInput) throw Error('site_evidence_denied');
    result = { ok: true, generation: siteInput.generation, url: siteInput.url };
  }
  if (!siteScope && modelScope?.allowsSiteObservation?.()) throw Error('site_scope_denied');
  if (siteScope && tool !== 'web_fill_site' && tool !== PREPARE.name) {
    if (!['web_navigate', 'web_observe'].includes(tool) || !isWebModelScope(modelScope)
        || !modelScope.allowsSiteObservation(siteScope)) throw Error('site_scope_denied');
    result = takeSiteObservation(result, { scope: siteScope, networkScope, now });
    if (!result) throw Error('site_evidence_denied');
  }
  let publicContent, searchResults, draft;
  if (DRAFT_TOOLS.has(tool)) {
    if (!isFormDraftScope(draftScope, networkScope) || !isWebModelScope(modelScope) || !modelScope.allowsFormDraft(networkScope)) throw Error('draft_scope_denied');
    if (tool === 'web_fill_draft') {
      draft = takeDraftEvidence(result?.evidence, { scope: draftScope, networkScope, binding: result?.binding, now });
      if (!draft || result?.ok !== true) throw Error('draft_evidence_denied');
      result = { ok: true, generation: draft.generation, url: draft.url };
    }
  }
  if (tool === 'web_read_search_results') {
    if (!isWebModelScope(modelScope) || !modelScope.allowsSearchResults(networkScope) || result?.ok !== true) throw Error('search_scope_denied');
    searchResults = takeBingResultsEvidence(result.evidence, { scope: networkScope, binding: result.binding, now });
    if (!searchResults) throw Error('search_evidence_denied');
    result = { ok: true, generation: searchResults.generation, url: searchResults.url };
  }
  if (tool === 'web_read_public_content') {
    if (!isWebModelScope(modelScope) || !modelScope.allowsPublicContent(networkScope) || result?.ok !== true) throw Error('content_scope_denied');
    publicContent = takePublicContentEvidence(result.evidence, { scope: networkScope, binding: result.binding, now });
    if (!publicContent) throw Error('content_evidence_denied');
    result = { ok: true, generation: publicContent.generation, url: publicContent.url };
  }
  if (!tools.has(tool) || result?.ok !== true || !Number.isSafeInteger(result.generation)
      || result.generation < 1 || result.generation > 40 || !allowsWebDocumentURL(networkScope, result.url)) throw Error('invalid_document');
  const content = publicContent || searchResults;
  let elements = [], snapshotRef = null, expiry = content ? Math.min(expiresAtMs, content.expiresAtMs) : expiresAtMs;
  if (tool === 'web_observe' || tool === 'web_observe_draft') {
    if (typeof result.snapshotRef !== 'string' || !REF.test(result.snapshotRef) || !Number.isSafeInteger(result.expiresAtMs)
        || result.expiresAtMs <= now() || result.expiresAtMs > now() + 15000
        || !Array.isArray(result.elements) || result.elements.length > 60) throw Error('invalid_observation');
    const refs = new Set();
    for (const row of result.elements) {
      const isSiteField = siteScope && row?.kind === 'field';
      if (isSiteField && modelScope.allowsSiteFields(siteScope) !== true) throw Error('site_scope_denied');
      const kind = tool === 'web_observe_draft' ? 'draft-field' : isSiteField ? 'field' : 'link';
      if (row?.kind !== kind || row.ambiguous !== false || (tool === 'web_observe_draft' && row.actionAvailable !== true)) continue;
      if (isSiteField && row.actionAvailable !== false) throw Error('site_evidence_denied');
      if (!Number.isInteger(row.ref) || row.ref < 1 || row.ref > 60 || refs.has(row.ref)
          || !validText(row.name, 120, true) || classifyComputerTarget({ label: row.name }) !== 'allow') throw Error('invalid_link');
      refs.add(row.ref); elements.push(Object.freeze({ ref: row.ref, kind, name: row.name }));
    }
    snapshotRef = result.snapshotRef; expiry = Math.min(expiry, result.expiresAtMs);
  } else if (tool === 'web_ask_user') {
    if (result.status !== 'answered' || !validInformationalText(result.selected)) throw Error('invalid_answer');
  } else if (!content && !draft && !siteInput && !sitePreparation && result.outcome !== 'document_loaded') throw Error('invalid_navigation');
  if (siteInput) expiry = Math.min(expiry, siteInput.expiresAtMs);
  if (sitePreparation) expiry = Math.min(expiry, sitePreparation.expiresAtMs);
  const receipt = Object.freeze({ version: 1, source: 'electron-main', ref: token(), tool,
    kind: sitePreparation ? PREPARE.receiptKind : siteInput ? 'site_field_filled' : draft ? 'local_draft_filled' : tool === 'web_observe_draft' ? 'draft_fields_observed' : searchResults ? 'search_results_read' : publicContent ? 'public_content_read' : tool === 'web_observe' ? 'observation_available' : tool === 'web_ask_user' ? 'information_answered' : 'document_loaded', generation: result.generation,
    capturedAtMs: sitePreparation?.capturedAtMs || content?.capturedAtMs || now(), expiresAtMs: Math.min(expiry, now() + 60000) });
  if (typeof requestId !== 'string' || !REF.test(requestId) || ledger.has(requestId)) throw Error('replayed_result');
  const packet = Object.freeze({ ok: true, tool, generation: result.generation, url: result.url,
    snapshotRef, expiresAtMs: expiry, elements: Object.freeze(elements), hostReceipt: receipt,
    ...(tool === 'web_ask_user' ? { selected: result.selected } : {}),
    ...(draft ? { draft: Object.freeze({ textUnits: draft.textUnits, localDraftOnly: true, networkWrites: false, submitted: false, goalVerified: false }) } : {}),
    ...(siteInput ? { siteInput: Object.freeze({ textUnits: siteInput.textUnits, networkFrozen: true, submitted: false, goalVerified: false }) } : {}),
    ...(sitePreparation ? { [PREPARE.resultKey]: Object.freeze({ fieldCount: sitePreparation.fieldCount, formVersion: sitePreparation.formVersion,
      networkFrozen: true, prepared: true, submitted: false, goalVerified: false }) } : {}),
    ...(publicContent ? { publicContent } : {}), ...(searchResults ? { searchResults } : {}) });
  if (Buffer.byteLength(JSON.stringify(packet)) > MAX_PACKET_BYTES) throw Error('packet_limit');
  ledger.set(requestId, receipt); if (publicContent) PUBLIC_PACKETS.add(packet); if (searchResults) SEARCH_PACKETS.add(packet); return packet;
}
function finishWebCoordination(raw, { task, ledger, generation, now, contentPacket, networkScope, modelScope }) {
  const state = raw?.coordination;
  if (raw?.ok !== true || state?.version !== 1 || state.goalVerified !== false
      || !['partial', 'needs_user'].includes(state.outcome) || !Array.isArray(state.facts) || state.facts.length > 40
      || !Array.isArray(state.subgoals) || state.subgoals.length > 6) throw Error('invalid_coordination');
  const issued = new Map([...ledger.values()].map(row => [row.ref, row])), refs = new Set();
  for (const row of state.facts) {
    const fact = issued.get(row?.ref);
    if (!fact || refs.has(row.ref) || !exact(row, Object.keys(fact)) || Object.keys(fact).some(key => row[key] !== fact[key])) throw Error('forged_receipt');
    refs.add(row.ref);
  }
  const plan = state.plan;
  if (Object.hasOwn(state, 'searchSelection') && Object.hasOwn(state, 'answerSelection')) throw Error('mixed_answer_selection');
  if ((Object.hasOwn(state, 'answerSelection') || Object.hasOwn(state, 'searchSelection')) && plan === null) throw Error('answer_without_plan');
  if (plan === null) return { ok: true, outcome: 'needs_user', goalVerified: false, text: '未建立公开计划，浏览器任务未完成验证。' };
  if (!exact(plan, ['goal', 'route', 'subgoals', 'missingInformation', 'nextDecision', 'planRevision'])
      || plan.goal !== task || plan.route !== 'browser-semantic' || !Number.isInteger(plan.planRevision)
      || plan.planRevision < 1 || plan.planRevision > 3 || !Array.isArray(plan.subgoals) || plan.subgoals.length < 1
      || plan.subgoals.length > 6 || state.subgoals.length !== plan.subgoals.length
      || !Array.isArray(plan.missingInformation) || plan.missingInformation.length > 3
      || plan.missingInformation.some(item => !validText(item, 120, true))
      || !['observe', 'act', 'ask_user', 'finish'].includes(plan.nextDecision)) throw Error('invalid_plan');
  const ids = new Set(), used = new Set(), subgoals = [];
  for (const row of plan.subgoals) {
    if (!exact(row, ['id', 'title', 'tool', 'successCriteria']) || typeof row.id !== 'string' || !/^[a-z][a-z0-9_]{0,23}$/.test(row.id)
        || ids.has(row.id) || !validText(row.title, 120, true) || !tools.has(row.tool)
        || (DRAFT_TOOLS.has(row.tool) && modelScope?.allowsFormDraft(networkScope) !== true)
        || (row.tool === 'web_fill_site' && modelScope?.allowsSiteInput?.() !== true)
        || (row.tool === PREPARE.name && modelScope?.allowsSitePreparation?.() !== true)
        || (modelScope?.allowsSiteObservation?.() === true && !['web_navigate', 'web_observe', ...(modelScope.allowsSiteInput() ? ['web_fill_site'] : []), ...(modelScope.allowsSitePreparation() ? [PREPARE.name] : [])].includes(row.tool))
        || !['document_loaded', 'observation_available', 'information_answered', 'public_content_read', 'search_results_read', 'draft_fields_observed', 'local_draft_filled', 'site_field_filled', PREPARE.receiptKind, 'goal_verified'].includes(row.successCriteria)) throw Error('invalid_subgoal');
    ids.add(row.id); const claims = state.subgoals.filter(item => item?.id === row.id);
    if (claims.length !== 1 || !Array.isArray(claims[0].evidenceRefs) || claims[0].evidenceRefs.length > 1) throw Error('invalid_subgoal_evidence');
    const ref = claims[0].evidenceRefs[0], fact = ref && issued.get(ref);
    if (ref && (!refs.has(ref) || !fact || fact.tool !== row.tool || used.has(ref))) throw Error('forged_subgoal');
    if (ref) used.add(ref);
    subgoals.push(Object.freeze({ id: row.id, title: row.title, tool: row.tool, goalVerified: false,
      status: fact ? fact.generation === generation && now() < fact.expiresAtMs ? fact.kind : 'stale_evidence' : 'pending' }));
  }
  const loaded = [...ledger.values()].some(fact => fact.kind === 'document_loaded');
  let answer;
  if (Object.hasOwn(state, 'searchSelection')) {
    if (!refs.has(state.searchSelection?.sourceRef)) throw Error('search_answer_receipt_denied');
    answer = selectSearchResults(state.searchSelection, { packet: contentPacket, ledger, networkScope, modelScope, generation, now });
  }
  if (Object.hasOwn(state, 'answerSelection')) {
    if (!refs.has(state.answerSelection?.sourceRef)) throw Error('answer_receipt_denied');
    answer = selectSourceExcerpts(state.answerSelection, { packet: contentPacket, ledger, networkScope, modelScope, generation, now });
  }
  return { ok: true, outcome: loaded ? 'partial' : 'needs_user', goalVerified: false,
    text: answer?.kind === 'bing-search-results' ? '已取得Bing搜索摘要，源站未打开。以下为搜索结果摘录，尚未核验源站内容；不代表已完成后续网页操作。'
      : answer ? '已按当前来源选出有限原文摘录；不是全文、模型改写答案或目标完成证明。'
      : '受限文档与观察证据已返回；可见正文不是网页全文，搜索结果及整体目标仍未验证。',
    coordination: { version: 1, planRevision: plan.planRevision, subgoals,
      missingInformation: [...plan.missingInformation], nextDecision: plan.nextDecision, goalVerified: false,
      ...(answer ? { answer } : {}) } };
}

// A transport pump, NOT a second agent. Python's existing loop owns planning
// and provider calls; MAIN grants each call and executes each browser proposal.
function createWebCoordinator({ getBackend, fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  if (![getBackend, fetchImpl, now].every(fn => typeof fn === 'function')) throw Error('invalid_coordinator');
  let active = null, uncertainEpoch = null, uncertainTicket = null;
  const backend = () => {
    const raw = getBackend(), url = new URL(raw.origin);
    if (!exact(raw, ['origin', 'token', 'epoch']) || url.protocol !== 'http:' || url.hostname !== '127.0.0.1'
        || !url.port || url.pathname !== '/' || url.username || url.password || url.hash || url.search
        || typeof raw.token !== 'string' || !/^[\x21-\x7e]{8,512}$/.test(raw.token)
        || typeof raw.epoch !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(raw.epoch)) throw Error('backend_unavailable');
    return Object.freeze({ ...raw, origin: url.origin });
  };
  const current = pinned => { const value = backend();
    if (Object.keys(pinned).some(key => pinned[key] !== value[key])) throw Error('backend_changed'); };
  async function request(pinned, operation, body, signal, deadline) {
    current(pinned); if (signal?.aborted || now() >= deadline) throw Error('stopped');
    const controller = new AbortController(), abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, Math.max(1, deadline - now())); timer.unref?.();
    let reader;
    try {
      const encoded = body === null ? null : JSON.stringify(body);
      if (encoded && Buffer.byteLength(encoded) > 65536) throw Error('request_limit');
      const response = await fetchImpl(pinned.origin + '/app/api/computer/web/' + operation, {
        method: body === null ? 'GET' : 'POST', redirect: 'error', signal: controller.signal,
        headers: { authorization: 'Bearer ' + pinned.token, ...(body === null ? {} : { 'content-type': 'application/json' }) },
        ...(encoded ? { body: encoded } : {}) });
      if (response.status !== 200 || !response.body?.getReader) throw Error('backend_failed');
      reader = response.body.getReader(); let size = 0; const chunks = [];
      while (true) {
        const item = await reader.read(); if (controller.signal.aborted || now() >= deadline) throw Error('stopped');
        if (item.done) break;
        size += item.value.byteLength; if (size > 32768) throw Error('response_limit'); chunks.push(Buffer.from(item.value));
      }
      current(pinned); return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort);
      try { Promise.resolve(reader?.cancel()).catch(() => {}); } catch { /* retain failure */ } }
  }
  async function recipient({ signal, expiresAtMs }) {
    try {
      if (active || uncertainEpoch) throw Error('busy');
      const pinned = backend(), raw = await request(pinned, 'recipient', null, signal, Math.min(expiresAtMs, now() + 8000));
      if (!exact(raw, ['ok', 'recipient']) || raw.ok !== true || !normalizeOwnedDraftRecipient(raw.recipient)) throw Error('invalid_recipient');
      return Object.freeze({ ...raw.recipient });
    } catch (error) { throw coordinationFailure(error, 'recipient'); }
  }
  async function run({ request: task, requestId, networkScope, modelScope, recipient: pinnedRecipient, initial,
    invoke, signal, expiresAtMs, onProgress = () => {}, verifyDocument = null, draftScope = null, siteScope = null, siteInputScope = null, sitePreparationScope = null }) {
    if (active || uncertainEpoch || !isWebModelScope(modelScope)
        || Boolean(sitePreparationScope) !== modelScope.allowsSitePreparation()
        || Boolean(siteScope) !== modelScope.allowsSiteObservation() || !modelScope.claimTransport()) throw Error('coordinator_unavailable');
    const pinned = backend(), bridgeId = token(), identity = { sessionId: requestId, bridgeId };
    const state = { epoch: pinned.epoch, exited: false }; active = state;
    const ledger = new Map(); let packet, ticket = null, settled = false, started = false, sequence = 0, progressSequence = 0, lastPlan = null;
    const seen = new Set();
    let stage = 'initial_packet';
    const settleTicket = () => { if (ticket) settleWebModelTicket(ticket); ticket = null; };
    try {
      packet = semanticPacket(initial, 'web_navigate', { networkScope, modelScope, siteScope, siteInputScope, sitePreparationScope, expiresAtMs, now, ledger, requestId });
      stage = 'bridge_start';
      started = true; // sending start can create a job even if its reply is lost
      const reply = await request(pinned, 'start', { ...identity, task: task.task, url: packet.url,
        expiresAtMs, maxSteps: task.maxSteps, maxDurationSeconds: task.maxDurationSeconds, recipient: pinnedRecipient,
        publicContent: modelScope.allowsPublicContent(), ...(siteScope ? { siteObservation: true,
          ...(modelScope.allowsSiteFields(siteScope) ? { siteFields: true } : {}),
          ...(modelScope.allowsSiteInput(siteInputScope) ? { siteInput: true } : {}),
          ...(modelScope.allowsSitePreparation(sitePreparationScope) ? { siteSubmit: true, capabilityManifest: MANIFEST } : {}) } : {}), ...(modelScope.allowsFormDraft(networkScope) ? { formDraft: true } : {}), ...(modelScope.allowsSearchResults() ? { searchResults: true } : {}), initial: packet }, signal, expiresAtMs);
      if (!exact(reply, ['ok']) || reply.ok !== true) throw Error('start_failed');
      while (modelScope.live() && !signal.aborted && now() < expiresAtMs) {
        stage = 'bridge_poll';
        const next = await request(pinned, 'next', identity, signal, expiresAtMs);
        if (!exact(next, ['ok', 'known', 'settling', 'event', 'result']) || next.ok !== true || next.known !== true
            || typeof next.settling !== 'boolean') throw Error('invalid_bridge_state');
        if (!next.settling) { settled = true; settleTicket();
          if (next.result?.ok === false) {
            if (exact(next.result, ['ok', 'code', 'goalVerified']) && next.result.goalVerified === false
                && BACKEND_FAILURES.has(next.result.code)) throw Error(next.result.code);
            throw Error('web_coordinator_stopped');
          }
          stage = 'final_recipient';
          const actual = await request(pinned, 'recipient', null, signal, expiresAtMs);
          if (!exact(actual, ['ok', 'recipient']) || actual.ok !== true
              || ['recipient', 'model', 'revision', 'configured'].some(key => actual.recipient?.[key] !== pinnedRecipient[key])) throw Error('recipient_changed');
          if (Object.hasOwn(next.result?.coordination || {}, 'answerSelection') || Object.hasOwn(next.result?.coordination || {}, 'searchSelection')) {
            stage = 'source_verification';
            if (typeof verifyDocument !== 'function') throw Error('answer_document_unverified');
            const binding = await verifyDocument();
            if (binding?.ok !== true || binding.generation !== packet.generation || binding.url !== packet.url) throw Error('answer_document_changed');
            const after = await request(pinned, 'recipient', null, signal, expiresAtMs);
            if (!exact(after, ['ok', 'recipient']) || after.ok !== true
                || ['recipient', 'model', 'revision', 'configured'].some(key => after.recipient?.[key] !== pinnedRecipient[key])) throw Error('recipient_changed');
          }
          if (!modelScope.live() || signal.aborted || now() >= expiresAtMs) throw Error('stopped');
          stage = 'final_result';
          return finishWebCoordination(next.result, { task: task.task, ledger, generation: packet.generation, now,
            contentPacket: packet, networkScope, modelScope }); }
        const event = next.event; if (event === null) continue;
        stage = 'bridge_event';
        if (!exact(event, ['requestId', 'kind', 'sequence', 'tool', 'args', 'generation', 'thinking'])
            || typeof event.requestId !== 'string' || !REF.test(event.requestId) || seen.has(event.requestId) || !Number.isInteger(event.sequence)
            || event.generation !== packet.generation || !validText(event.thinking, 350)
            || !['permit', 'tool', 'progress'].includes(event.kind)) throw Error('invalid_bridge_event');
        seen.add(event.requestId); settleTicket(); // next event proves previous provider returned in the trusted loop
        const actual = await request(pinned, 'recipient', null, signal, expiresAtMs);
        if (!exact(actual, ['ok', 'recipient']) || actual.ok !== true || !normalizeOwnedDraftRecipient(actual.recipient)
            || ['recipient', 'model', 'revision', 'configured'].some(key => actual.recipient[key] !== pinnedRecipient[key])) throw Error('recipient_changed');
        let result;
        if (event.kind === 'progress') {
          stage = 'public_plan';
          if (event.tool !== '' || !exact(event.args, ['coordination']) || event.sequence !== ++progressSequence
              || progressSequence > task.maxSteps + 2) throw Error('invalid_progress');
          const visible = finishWebCoordination({ ok: true, coordination: event.args.coordination }, { task: task.task, ledger, generation: packet.generation, now, networkScope, modelScope });
          const plan = event.args.coordination.plan;
          if (!visible.coordination || !plan || (lastPlan && (plan.planRevision < lastPlan.planRevision
              || plan.planRevision > lastPlan.planRevision + 1
              || lastPlan.subgoals.some(old => { const row = plan.subgoals.find(value => value.id === old.id);
                return !row || Object.keys(old).some(key => old[key] !== row[key]); })
              || (plan.planRevision === lastPlan.planRevision && JSON.stringify(plan) !== JSON.stringify(lastPlan))))) throw Error('changed_public_plan');
          lastPlan = plan;
          if (!modelScope.live() || signal.aborted) throw Error('stopped');
          onProgress(visible.coordination); result = { ok: true };
        } else if (event.kind === 'permit') {
          stage = 'model_permission';
          if (event.tool !== '' || !exact(event.args, []) || event.sequence !== ++sequence) throw Error('invalid_model_permit');
          if (siteScope) {
            const binding = typeof verifyDocument === 'function' && await verifyDocument();
            if (binding?.ok !== true || binding.generation !== packet.generation || binding.url !== packet.url
                || now() >= packet.expiresAtMs || !modelScope.allowsSiteObservation(siteScope)) throw Error('site_document_changed');
          }
          ticket = modelScope.issue({ requestId: event.requestId, sequence, url: packet.url, recipient: pinnedRecipient });
          const binding = takeWebModelTicket(ticket);
          if (!binding || binding.taskRequestId !== requestId || binding.task !== task.task || binding.expiresAtMs !== expiresAtMs) throw Error('model_permission_denied');
          result = { ok: true, requestId: event.requestId, sequence, revision: binding.revision };
        } else {
          stage = 'tool_dispatch';
          if (!tools.has(event.tool)) throw Error('tool_denied');
          if (event.tool === 'web_fill_site' && !modelScope.allowsSiteInput(siteInputScope)) throw Error('site_tool_denied');
          if (event.tool === PREPARE.name && !modelScope.allowsSitePreparation(sitePreparationScope)) throw Error('site_tool_denied');
          if (siteScope && (!['web_observe', ...(modelScope.allowsSiteInput(siteInputScope) ? ['web_fill_site'] : []),
            ...(modelScope.allowsSitePreparation(sitePreparationScope) ? [PREPARE.name] : [])].includes(event.tool)
              || !modelScope.allowsSiteObservation(siteScope))) throw Error('site_tool_denied');
          if (DRAFT_TOOLS.has(event.tool) && !modelScope.allowsFormDraft(networkScope)) throw Error('draft_scope_denied');
          if (modelScope.allowsFormDraft(networkScope) && !['web_observe_draft', 'web_fill_draft', 'web_ask_user'].includes(event.tool)) throw Error('draft_tool_denied');
          if (event.tool === 'web_read_public_content' && !modelScope.allowsPublicContent()) throw Error('content_scope_denied');
          if (event.tool === 'web_read_search_results' && !modelScope.allowsSearchResults()) throw Error('search_scope_denied');
          if (modelScope.allowsSearchResults() && !['web_navigate', 'web_read_search_results', 'web_ask_user'].includes(event.tool)) throw Error('search_tool_denied');
          const answer = await invoke({ requestId: event.requestId, sequence: event.sequence, tool: event.tool, args: event.args });
          // Consent/native work may wait. Re-read the actual recipient before
          // serializing/uploading page bytes, not only before tool dispatch.
          const after = await request(pinned, 'recipient', null, signal, expiresAtMs);
          if (!exact(after, ['ok', 'recipient']) || after.ok !== true
              || ['recipient', 'model', 'revision', 'configured'].some(key => after.recipient?.[key] !== pinnedRecipient[key])) throw Error('recipient_changed');
          if (siteScope) {
            const binding = typeof verifyDocument === 'function' && await verifyDocument();
            if (binding?.ok !== true || binding.generation !== packet.generation || binding.url !== packet.url
                || !modelScope.allowsSiteObservation(siteScope)) throw Error('site_document_changed');
          }
          stage = 'tool_packet';
          packet = semanticPacket(answer, event.tool, { networkScope, modelScope, draftScope, siteScope, siteInputScope, sitePreparationScope, expiresAtMs, now, ledger, requestId: event.requestId });
          result = packet;
        }
        if (!modelScope.live() || signal.aborted) throw Error('stopped');
        stage = 'bridge_response';
        const ack = await request(pinned, 'respond', { ...identity, requestId: event.requestId, result }, signal, expiresAtMs);
        if (!exact(ack, ['ok']) || ack.ok !== true) throw Error('response_denied');
      }
      throw Error('stopped');
    } catch (error) { throw coordinationFailure(error, stage); }
    finally {
      modelScope.revoke();
      if (started && !settled && !state.exited) {
        // Cleanup is not execution or budget extension. Unknown provider state
        // leaves a sticky main busy gate until managed backend exit evidence.
        const deadline = Math.max(expiresAtMs + 1000, now() + 1000);
        try {
          let operation = 'cancel';
          while (now() < deadline) {
            const value = await request(pinned, operation, identity, null, deadline);
            if (!exact(value, ['ok', 'known', 'settling', 'event', 'result']) || value.ok !== true || value.known !== true
                || typeof value.settling !== 'boolean') throw Error('unknown_settlement');
            if (!value.settling) { settled = true; break; }
            operation = 'state'; await new Promise(resolve => setTimeout(resolve, 50));
          }
        } catch { /* unknown is not settled */ }
      }
      if (settled || !started || state.exited) settleTicket();
      else { uncertainEpoch = pinned.epoch; uncertainTicket = ticket; }
      ledger.clear(); packet = null; lastPlan = null; active = null;
    }
  }
  return Object.freeze({ recipient, run, isBusy: () => Boolean(active || uncertainEpoch),
    diagnostics: () => Object.freeze({ pending: Boolean(active), uncertain: Boolean(uncertainEpoch) }),
    backendExited: epoch => { if (active?.epoch === epoch) active.exited = true;
      if (uncertainEpoch === epoch) { uncertainEpoch = null; settleWebModelTicket(uncertainTicket); uncertainTicket = null; } } });
}
module.exports = { createWebCoordinator, semanticPacket, finishWebCoordination, selectSourceExcerpts, selectSearchResults, readWebCoordinationFailure, MAX_PACKET_BYTES };
