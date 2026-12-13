(function (root) {
  'use strict';
  const phases = { planning: '准备公开计划', running: '按公开计划执行', waiting: '等待你补充普通信息', partial: '部分完成，目标未验证', needs_user: '仍需你核对',
    stopped: '已停止，任务未完成', stopping: '正在等待浏览器退出结算', uncertain: '结果不确定，已停止' };
  const statuses = { pending: '尚无证据', document_loaded: '文档已加载', observation_available: '链接观察已返回',
    site_field_filled: '动态字段写后核验通过；网络冻结，未保存或提交',
    site_transaction_prepared: '精确事务准备已核验（准备本身不授权发送）',
    draft_fields_observed: '普通草稿字段已观察（不含原值）', local_draft_filled: '临时副本已填写核验，未同步网站',
    information_answered: '信息已答复，不是许可', public_content_read: '可见段落已读回，不是全文或目标验证', search_results_read: 'Bing搜索摘要，源站未打开', stale_evidence: '旧证据已失效' };
  const transactionLabels = { confirming: '等待本机集中核对：请核对原生弹框中的完整去向和内容，尚未发送。',
    sending: '核对已通过，正在重新核验并尝试一次发送；结果待核验，不自动重试。',
    'not-sent': '本次事务未发送；未取得有效的最终批准，没有自动重试。',
    'response-received': '请求响应已收到；业务结果尚未核验，不代表保存或提交目标完成。',
    'business-verified': '本次业务已核验：自有合成服务确知接受本次精确内容；不等于任意网站保存，也不代表其余子目标完成。',
    uncertain: '本次提交结果不确定：请求可能已经发出，请自行核对，没有自动重试。' };
  const tools = { web_navigate: '文档导航', web_observe: '观察链接', web_follow: '跟随链接', web_ask_user: '有限选项提问', web_read_public_content: '读取可见正文', web_read_search_results: '读取Bing结果' };
  Object.assign(tools, { web_observe_draft: '观察草稿字段', web_fill_draft: '填写本地草稿', web_fill_site: '填写动态普通字段（不提交）', web_prepare_site_submit: '准备精确事务（不发送）' });
  // Exact approved Bing recipient set, mirrored from desktop/computer-web-redirect-policy.js
  // BING_ORIGINS. cn.bing.com is accepted ONLY as the origin the browser actually lands on
  // after the live 302 - never a suffix or wildcard match. Both sides mint and display the
  // same two origins; a drift test pins them together.
  const SEARCH_ORIGINS = Object.freeze(['https://www.bing.com', 'https://cn.bing.com']);
  const exact = (raw, keys) => raw && typeof raw === 'object' && !Array.isArray(raw)
    && Object.keys(raw).sort().join(',') === keys.slice().sort().join(',');
  const text = (value, limit) => typeof value === 'string' && value.trim() && value.length <= limit
    && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value);
  function normalizeAnswer(raw, now) {
    if (raw?.kind === 'bing-search-results') return normalizeSearchAnswer(raw, now);
    if (!exact(raw, ['kind', 'coverage', 'untrustedContent', 'goalVerified', 'source', 'expiresAtMs', 'excerpts'])
        || raw.kind !== 'source-excerpts' || raw.coverage !== 'visible-main-blocks' || raw.untrustedContent !== true || raw.goalVerified !== false
        || !exact(raw.source, ['title', 'url', 'generation', 'capturedAtMs']) || !text(raw.source.title, 160)
        || !text(raw.source.url, 2048) || !/^https:\/\/[a-z0-9.-]+(?::443)?\//i.test(raw.source.url)
        || /[^\x21-\x7e]|[\\@#]/.test(raw.source.url)
        || !Number.isInteger(raw.source.generation) || raw.source.generation < 1 || raw.source.generation > 40
        || !Number.isSafeInteger(raw.source.capturedAtMs) || !Number.isSafeInteger(raw.expiresAtMs)
        || !(raw.source.capturedAtMs <= now && now < raw.expiresAtMs && raw.expiresAtMs - raw.source.capturedAtMs <= 15000)
        || !Array.isArray(raw.excerpts) || raw.excerpts.length < 1 || raw.excerpts.length > 6
        || raw.excerpts.some((row, i, list) => !exact(row, ['blockIndex', 'text']) || !Number.isInteger(row.blockIndex)
          || row.blockIndex < 0 || row.blockIndex > 23 || (i && row.blockIndex <= list[i - 1].blockIndex) || !text(row.text, 500))
        || new TextEncoder().encode(JSON.stringify(raw)).length > 12000) return null;
    return { ...raw, source: { ...raw.source }, excerpts: raw.excerpts.map(row => ({ ...row })) };
  }
  function normalizeSearchAnswer(raw, now) {
    // Expired fallback shape: kind only. It never carries a query, source or result rows - the
    // host drops that content the moment the evidence window closes.
    if (exact(raw, ['kind', 'expired']) && raw.kind === 'bing-search-results' && raw.expired === true)
      return { kind: raw.kind, expired: true };
    if (!exact(raw, ['kind', 'coverage', 'untrustedContent', 'goalVerified', 'source', 'expiresAtMs', 'query', 'externalNavigation', 'results'])
        || raw.coverage !== 'visible-bing-organic-results' || raw.untrustedContent !== true || raw.goalVerified !== false || raw.externalNavigation !== false
        || !text(raw.query, 120) || !exact(raw.source, ['title', 'url', 'generation', 'capturedAtMs']) || !text(raw.source.title, 160)
        || !Number.isInteger(raw.source.generation) || raw.source.generation < 1 || raw.source.generation > 40
        || !Number.isSafeInteger(raw.source.capturedAtMs) || !Number.isSafeInteger(raw.expiresAtMs)
        || !(raw.source.capturedAtMs <= now && now < raw.expiresAtMs && raw.expiresAtMs - raw.source.capturedAtMs <= 15000)
        || typeof raw.source.url !== 'string'
        // Path and query must be identical; only the approved origin may differ (302 landing).
        || !SEARCH_ORIGINS.some(origin => raw.source.url === origin + '/search?' + new URLSearchParams({ q: raw.query }).toString())
        || !Array.isArray(raw.results) || raw.results.length < 1 || raw.results.length > 6
        || new TextEncoder().encode(JSON.stringify(raw)).length > 12000) return null;
    const seen = new Set();
    for (const [i, row] of raw.results.entries()) {
      if (!exact(row, ['rank', 'title', 'url', 'snippet']) || !Number.isInteger(row.rank) || row.rank < 1 || row.rank > 10
          || (i && row.rank <= raw.results[i - 1].rank) || !text(row.title, 160) || !text(row.snippet, 300)
          || !text(row.url, 2048) || /[^\x21-\x7e]|[\\@?#]/.test(row.url) || seen.has(row.url)) return null;
      try { const url = new URL(row.url);
        if (url.protocol !== 'https:' || url.href !== row.url || url.port || SEARCH_ORIGINS.includes(url.origin)
            || !/^[a-z0-9.-]+\.[a-z]{2,63}$/.test(url.hostname) || /(?:^|\.)(?:localhost|local|internal|lan|home|test|invalid|example)$/.test(url.hostname)) return null;
      } catch { return null; }
      seen.add(row.url);
    }
    return { ...raw, source: { ...raw.source }, results: raw.results.map(row => ({ ...row })) };
  }
  function normalize(value) {
    const fields = ['version', 'phase', 'goalVerified', 'planRevision', 'nextDecision', 'subgoals', 'missingInformation'];
    if (Object.hasOwn(value || {}, 'answer')) fields.push('answer');
    if (Object.hasOwn(value || {}, 'draft')) fields.push('draft');
    if (Object.hasOwn(value || {}, 'site')) fields.push('site');
    if (Object.hasOwn(value || {}, 'transaction')) fields.push('transaction');
    if (!exact(value, fields)
        || value.version !== 1 || value.goalVerified !== false || !Object.hasOwn(phases, value.phase)
        || !Number.isInteger(value.planRevision) || value.planRevision < 0 || value.planRevision > 3
        || !['observe', 'act', 'ask_user', 'finish'].includes(value.nextDecision)
        || !Array.isArray(value.subgoals) || value.subgoals.length > 6 || (value.planRevision === 0 && value.subgoals.length)
        || !Array.isArray(value.missingInformation) || value.missingInformation.length > 3
        || value.missingInformation.some(item => !text(item, 120))) return null;
    const ids = new Set(), subgoals = [];
    for (const row of value.subgoals) {
      if (!exact(row, ['id', 'title', 'tool', 'status', 'goalVerified']) || typeof row.id !== 'string'
          || !/^[a-z][a-z0-9_]{0,23}$/.test(row.id) || ids.has(row.id) || !text(row.title, 120)
          || !Object.hasOwn(tools, row.tool) || !Object.hasOwn(statuses, row.status) || row.goalVerified !== false) return null;
      ids.add(row.id); subgoals.push({ id: row.id, title: row.title, tool: row.tool, status: row.status, goalVerified: false });
    }
    const answer = Object.hasOwn(value, 'answer') ? normalizeAnswer(value.answer, Date.now()) : null;
    if (Object.hasOwn(value, 'answer') && (!answer || !['partial', 'needs_user'].includes(value.phase))) return null;
    const draft = value.draft;
    if (Object.hasOwn(value, 'draft') && (!exact(draft, ['localDraftOnly', 'networkWrites', 'submitted', 'goalVerified', 'expiresAtMs', 'rows'])
      || draft.localDraftOnly !== true || draft.networkWrites !== false || draft.submitted !== false || draft.goalVerified !== false
      || !['running', 'waiting', 'partial', 'needs_user'].includes(value.phase)
      || !Number.isSafeInteger(draft.expiresAtMs) || draft.expiresAtMs <= Date.now() || draft.expiresAtMs > Date.now() + 15000
      || !Array.isArray(draft.rows) || draft.rows.length < 1 || draft.rows.length > 40
      || draft.rows.some(row => !exact(row, ['label', 'text']) || !text(row.label, 120) || typeof row.text !== 'string'
        || !row.text.isWellFormed() || row.text.length > 280 || /[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(row.text)))) return null;
    const site = value.site;
    if (Object.hasOwn(value, 'site') && (!exact(site, ['javaScript', 'input', 'submitted', 'modelUpload', 'resources', 'optionalBlocked', 'expiresAtMs'])
      || site.javaScript !== true || site.input !== false || site.submitted !== false || site.modelUpload !== false
      || value.phase !== 'partial' || !Number.isInteger(site.resources) || site.resources < 1 || site.resources > 64
      || !Number.isInteger(site.optionalBlocked) || site.optionalBlocked < 0 || site.optionalBlocked > 256
      || !Number.isSafeInteger(site.expiresAtMs) || site.expiresAtMs <= Date.now() || site.expiresAtMs > Date.now() + 15000)) return null;
    const transaction = value.transaction;
    if (Object.hasOwn(value, 'transaction') && (!exact(transaction, ['status', 'attempted', 'responseStatus', 'goalVerified',
      ...(transaction.status === 'business-verified' ? ['recordId'] : []),
      ...(transaction.status === 'business-verified' && transaction.serverRevision !== undefined ? ['serverRevision'] : []),
      ...(Object.hasOwn(transaction, 'reason') ? ['reason'] : [])])
      || Object.hasOwn(transaction, 'reason') && (transaction.status !== 'not-sent' || transaction.reason !== 'user_cancelled')
      || !Object.hasOwn(transactionLabels, transaction.status) || transaction.goalVerified !== false
      || transaction.attempted !== ['response-received', 'uncertain', 'business-verified'].includes(transaction.status)
      || (['response-received', 'business-verified'].includes(transaction.status) ? ![200, 201, 202, 204].includes(transaction.responseStatus) : transaction.responseStatus !== null)
      || transaction.status === 'business-verified' && (typeof transaction.recordId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(transaction.recordId)
        || transaction.serverRevision !== undefined && (typeof transaction.serverRevision !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(transaction.serverRevision)))
      || transaction.status === 'business-verified' && value.phase !== 'partial'
      || (transaction.status === 'confirming' ? value.phase !== 'waiting' : transaction.status === 'sending' ? value.phase !== 'running'
        : !['partial', 'stopped', 'uncertain'].includes(value.phase)))) return null;
    return { version: 1, phase: value.phase, planRevision: value.planRevision, nextDecision: value.nextDecision,
      subgoals, missingInformation: [...value.missingInformation], goalVerified: false, ...(answer ? { answer } : {}),
      ...(draft ? { draft: { ...draft, rows: draft.rows.map(row => ({ ...row })) } } : {}), ...(site ? { site: { ...site } } : {}),
      ...(transaction ? { transaction: { ...transaction } } : {}) };
  }
  function installPublicPlanUI({ api, element, document, retainSearch = null }) {
    let generation = 0, answerTimer = null, sourceExpiry = null, draftTimer = null, siteTimer = null, retainedSearchKey = null;
    const panel = element('computer-public-plan'), rows = element('computer-public-plan-rows');
    const answerPanel = element('computer-source-answer'), excerpts = element('computer-source-answer-excerpts');
    const draftPanel = element('computer-form-draft'), draftRows = element('computer-form-draft-rows');
    const TERMINAL_PHASES = ['partial', 'needs_user', 'stopped', 'uncertain'];
    // Retain only a deadline, kind and non-content terminal shape. Never keep a source
    // title, URL, query or body to explain expiry. Null/planning from the host separates tasks.
    const terminalKey = value => JSON.stringify([value.phase, value.planRevision, value.nextDecision,
      value.subgoals.map(row => [row.id, row.tool, row.status])]);
    function clearAnswer() {
      clearTimeout(answerTimer); answerTimer = null; answerPanel.hidden = true; excerpts.replaceChildren();
      element('computer-source-answer-source').textContent = '';
    }
    function showExpiry() {
      answerPanel.hidden = false;
      element('computer-source-answer-source').textContent = sourceExpiry.kind === 'bing-search-results'
        ? '搜索摘要已过期并清除（不保留原文与候选链接；不代表搜索目标完成）。'
        : '来源摘录已过期并清除（不保留原文与来源链接；不代表任务目标完成）。';
    }
    function render(raw) {
      const current = ++generation;
      clearTimeout(siteTimer); siteTimer = null;
      const sitePanel = element('computer-site-load');
      if (sitePanel) { sitePanel.hidden = true; sitePanel.textContent = ''; }
      clearTimeout(draftTimer); draftTimer = null;
      if (draftPanel) draftPanel.hidden = true;
      draftRows?.replaceChildren();
      clearAnswer(); const value = normalize(raw); panel.hidden = !value; rows.replaceChildren();
      const transactionPanel = element('computer-site-transaction');
      if (transactionPanel) { transactionPanel.hidden = !value?.transaction;
        transactionPanel.textContent = value?.transaction ? (value.transaction.reason === 'user_cancelled'
          ? '你已取消本次提交；内容没有发送，也不会自动重试。' : transactionLabels[value.transaction.status])
          + (value.transaction.status === 'business-verified' ? ` 记录号：${value.transaction.recordId}`
            + (value.transaction.serverRevision ? `；服务版本：${value.transaction.serverRevision}` : '') : '') : ''; }
      const terminal = value && TERMINAL_PHASES.includes(value.phase);
      const key = terminal ? terminalKey(value) : null;
      if (!terminal) retainedSearchKey = null;
      // Covers host-first expiry as well as renderer-first expiry; early removal is
      // cancellation/replacement, not expiry, and must discard the context.
      if (!terminal || sourceExpiry?.key !== key || (!value.answer && Date.now() < sourceExpiry?.expiresAtMs)) sourceExpiry = null;
      element('computer-public-plan-summary').textContent = value
        ? `${value.transaction?.reason === 'user_cancelled' ? '已取消，未提交'
          : value.answer?.kind === 'bing-search-results' ? value.answer.expired === true ? '搜索摘要证据已过期' : '搜索摘要已返回，源站未打开'
          : value.transaction?.status === 'business-verified' ? '本次提交已核验'
          : value.transaction?.status === 'confirming' ? '等待本机事务核对（尚未发送）' : phases[value.phase]}${value.planRevision ? ' · 第' + value.planRevision + '版' : ''}${terminal
          ? ['partial', 'needs_user'].includes(value.phase) ? '｜临时浏览器会话已关闭' : '｜任务会话已结束，未继续操作' : ''}`
        : '';
      element('computer-public-plan-missing').textContent = value?.missingInformation.length
        ? '待明确（不授权）：' + value.missingInformation.join('；') : '';
      if (!value) return;
      if (value.site && sitePanel) {
        sitePanel.hidden = false;
        sitePanel.textContent = `动态页面加载检查：${value.site.resources}项同源资源，可选请求拦截${value.site.optionalBlocked}次。图片/字体等默认不加载，CSP拦截不计入此数。未回传模型、未填写、未提交；不代表业务目标完成。`;
        siteTimer = setTimeout(() => { if (generation !== current) return;
          sitePanel.hidden = true; sitePanel.textContent = ''; }, Math.max(1, value.site.expiresAtMs - Date.now())); siteTimer.unref?.();
      }
      if (value.draft && draftPanel && draftRows) {
        draftPanel.hidden = false;
        for (const row of value.draft.rows) { const item = document.createElement('li');
          item.textContent = `${row.label}：${row.text || '（已清空）'}`; item.className = 'computer-form-draft-value'; draftRows.append(item); }
        draftTimer = setTimeout(() => { if (generation !== current) return;
          draftPanel.hidden = true; draftRows.replaceChildren(); }, Math.max(1, value.draft.expiresAtMs - Date.now())); draftTimer.unref?.();
      }
      let retained = false;
      if (value.answer?.kind === 'bing-search-results' && value.answer.expired !== true && typeof retainSearch === 'function') {
        // A reading copy is not an authority token. Only fresh, fully normalized search
        // results reach the optional workspace sink; all host/evidence TTLs stay unchanged.
        try { retained = retainSearch(value.answer) === true; } catch { /* fall back to the original transient view */ }
        if (retained) { retainedSearchKey = key; sourceExpiry = null; }
      }
      if (retained || value.answer?.expired && retainedSearchKey === key) {
        clearAnswer();
      } else if (value.answer?.expired) {
        // The evidence window closed before the task ended, so no content ever reached this
        // renderer. Say that plainly instead of staying silent.
        sourceExpiry = { key, kind: value.answer.kind, expiresAtMs: Date.now() };
        clearAnswer(); showExpiry();
      } else if (value.answer) {
        sourceExpiry = { key, kind: value.answer.kind, expiresAtMs: value.answer.expiresAtMs };
        answerPanel.hidden = false;
        const search = value.answer.kind === 'bing-search-results';
        element('computer-source-answer-source').textContent = `${search ? 'Bing搜索摘要，源站未打开 · ' + value.answer.query + ' · ' : ''}${value.answer.source.title} · ${value.answer.source.url} · 文档代次 ${value.answer.source.generation}`;
        for (const row of search ? value.answer.results : value.answer.excerpts) { const item = document.createElement('li');
          item.textContent = search ? `${row.title} — ${row.snippet} — 候选来源（未打开）：${row.url}` : row.text; excerpts.append(item); }
        // Generation-guarded: a timer left over from an older render can never clear a newer answer.
        answerTimer = setTimeout(() => { if (generation === current && sourceExpiry) { clearAnswer(); showExpiry(); } },
          Math.max(1, sourceExpiry.expiresAtMs - Date.now())); answerTimer.unref?.();
      } else if (sourceExpiry && Date.now() >= sourceExpiry.expiresAtMs) showExpiry();
      for (const row of value.subgoals) {
        const item = document.createElement('li'), title = document.createElement('span'), evidence = document.createElement('span');
        title.textContent = `${row.title} · ${tools[row.tool]}`;
        evidence.textContent = value.transaction?.status === 'business-verified' && row.status === 'site_field_filled'
          ? '字段写后核验通过；本次提交已核验' : statuses[row.status]; evidence.className = 'computer-public-plan-evidence';
        item.append(title, evidence); rows.append(item);
      }
    }
    const off = api.onComputerWebTaskView(render), initial = generation;
    void api.computerWebTaskView().then(value => { if (generation === initial) render(value?.ok ? value.view : null); }).catch(() => {});
    return Object.freeze({ clear: () => render(null), dispose: () => { render(null); off?.(); } });
  }
  root.whaleComputerPublicPlanUI = { installPublicPlanUI, normalize, normalizeAnswer, SEARCH_ORIGINS };
  if (typeof module === 'object') module.exports = { installPublicPlanUI, normalize, normalizeAnswer, SEARCH_ORIGINS };
})(typeof window === 'object' ? window : globalThis);
