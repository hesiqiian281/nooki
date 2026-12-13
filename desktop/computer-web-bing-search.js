'use strict';
const crypto = require('node:crypto');
const { normalizeWebResource } = require('./computer-resource-authorization');
const { searchURL, readWebRequestScopeBinding, webDocumentTarget } = require('./computer-web-request-scope');
const ORIGIN = 'https://www.bing.com', BASE = ORIGIN + '/', PATH = '/search';
// User-approved exact recipient set (2026-10-10). The approved TARGET stays www.bing.com; the
// regional host cn.bing.com is accepted ONLY as the origin the browser actually lands on after
// the live 302, and the search term must still match exactly. Exact membership, never a suffix.
const ALLOWED_ORIGINS = Object.freeze(['https://www.bing.com', 'https://cn.bing.com']);
const EVIDENCE = new WeakMap(), MAX_RESULTS = 10, MAX_CHARS = 4000, MAX_BYTES = 12000, LIFETIME_MS = 15000;
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === keys.slice().sort().join(',');
const unsafe = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\d[ -]?){7,}|\b(?:bearer\s+\S+|sk-[a-z0-9_-]+|password|passcode|api[_ -]?key|access[_ -]?token)|银行卡|身份证|验证码|密码|私密|账户余额/i;
const text = (value, max) => typeof value === 'string' && value.isWellFormed() && value === value.trim() && value.length > 0 && value.length <= max && !unsafe.test(value);

// Host grammar, not model-generated queries or URLs. A choice of Bing is not
// task consent: the original task, exact q and recipient still need native grants.
function bingSearchIntent(task) {
  if (typeof task !== 'string') return null;
  const value = task.trim().replace(/^(?:麻烦帮我|请帮我|帮我|麻烦|请)\s*/i, '');
  const match = /^(?:(?:用|使用|在)\s*(?:(?:独立受控|受控|独立)?浏览器\s*)?(?:Bing|必应)\s*搜索|(?:Bing|必应)\s*搜索|(?:用|使用|在)\s*(?:独立受控|受控|独立)?浏览器\s*搜索|搜索)\s*(.*)$/i.exec(value);
  if (!match) return null;
  const query = match[1].trim();
  const search = Object.freeze({ path: PATH, query });
  if (!text(query, 120) || !searchURL(BASE, search)) return Object.freeze({ kind: 'needs-information',
    code: 'bing_query_denied', error: '请提供1–120字符的普通公开搜索词；不搜索账号、密钥、联系方式、网址或其他敏感内容。本次尚未请求Bing。' });
  return Object.freeze({ kind: 'browser-semantic', url: BASE, search });
}
function bingSearchBinding(scope, binding) {
  const task = readWebRequestScopeBinding(scope), target = webDocumentTarget(scope, 'search');
  if (!task || task.url !== BASE || !target || !exact(binding, ['pageId', 'documentId', 'generation', 'url'])
      || !/^[a-f0-9]{48}$/.test(binding.pageId || '') || !/^[a-f0-9]{48}$/.test(binding.documentId || '')
      || !Number.isInteger(binding.generation) || binding.generation < 1 || binding.generation > 40) return null;
  const url = new URL(target), query = url.searchParams.get('q');
  // The approved target must still be the canonical www form with exactly this query.
  if (url.origin !== ORIGIN || url.pathname !== PATH || !text(query, 120)
      || searchURL(BASE, { path: PATH, query }) !== target) return null;
  // The landed document may sit on either approved origin, but path and query must be identical.
  let landed; try { landed = new URL(binding.url); } catch { return null; }
  if (!ALLOWED_ORIGINS.includes(landed.origin) || landed.pathname !== PATH
      || landed.searchParams.size !== 1 || landed.searchParams.get('q') !== query) return null;
  // The document the user approved and the one the renderer and the loop protocol speak about
  // is the canonical target: the offline browser presents the restricted document at the original
  // query address, not at the live redirect target. The landing host is validated above and is
  // deliberately NOT carried onward - it is neither the displayed source nor the packet url.
  return Object.freeze({ ...binding, url: target, query });
}
function bingResultsProposal(scope, binding) {
  const target = bingSearchBinding(scope, binding), task = readWebRequestScopeBinding(scope);
  return target ? Object.freeze({ operation: 'web-bing-results-local-read', ...task, ...target,
    coverage: 'visible-bing-organic-results', maxResults: MAX_RESULTS, maxChars: MAX_CHARS, maxBytes: MAX_BYTES,
    modelUpload: false, input: false, externalNavigation: false, fieldValues: false }) : null;
}

// Fixed candidate DOM profile. No page JS, caller selectors, scrolling, form
// submission or result-page network. Bing wrappers are decoded locally only;
// rendered/non-hidden results can be off-viewport. Structure mismatch stops;
// this profile still needs real pinned-runtime/site compatibility tests.
// Invoked as `handle.evaluate(readVisibleBingResults, proposal.query)`, which follows the
// Playwright convention: the HANDLE is the first argument and the caller's argument is the
// second. The single-parameter signature shipped originally therefore received the handle
// as `query` and every read was refused at the query gate - which is why no Bing result
// read had ever succeeded. Accepting both shapes keeps the reader usable when invoked
// directly (tests) and makes the observed call shape part of the evidence (viaHandle).
function readVisibleBingResults(handleOrQuery, maybeQuery) {
  const viaHandle = typeof handleOrQuery !== 'string';
  const query = viaHandle ? maybeQuery : handleOrQuery;
  // Diagnosis-carrying denial (the repeated lesson of this project: one shared code for
  // every gate turns a precise failure into a black box). detail carries counts and
  // booleans, numeric geometry and fixed enums only - never arbitrary DOM strings,
  // page text, titles, identifiers, class names or URLs.
  const deny = (code, detail = null) => ({ ok: false, code, ...(detail ? { detail } : {}) });
  const forbiddenElement = element => {
    const tag = String(element?.tagName || '').toLowerCase();
    return { element: ['iframe', 'textarea', 'select', 'input', 'form', 'div', 'span'].includes(tag) ? tag : 'other' };
  };
  const diagnosticInputType = type => ['text', 'search', 'hidden', 'submit', 'button', 'password', 'email',
    'tel', 'url', 'number', 'checkbox', 'radio', 'file', 'reset', 'image', 'range', 'color', 'date',
    'datetime-local', 'month', 'week', 'time'].includes(type) ? type : 'other';
  // Inlined on purpose: this function is serialised into the page context, so module-level
  // constants are not visible here. Kept in sync with ALLOWED_ORIGINS by a unit test.
  const ALLOWED_PAGE_ORIGINS = ['https://www.bing.com', 'https://cn.bing.com'];
  const secret = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\d[ -]?){7,}|\b(?:bearer\s+\S+|sk-[a-z0-9_-]+|password|passcode|api[_ -]?key|access[_ -]?token)|银行卡|身份证|验证码|密码|私密|账户余额/i;
  if (!['interactive', 'complete'].includes(document.readyState)) return deny('bing_denied_ready',
    { readyState: document.readyState === 'loading' ? 'loading' : 'other' });
  if (typeof query !== 'string' || !query || query.length > 120 || secret.test(query)) {
    // The caller guarantees a validated query, so reaching this gate is itself the
    // finding: record exactly what arrived (never the query text itself).
    return deny('bing_denied_query', { type: typeof query, length: typeof query === 'string' ? query.length : -1,
      secretHit: typeof query === 'string' ? secret.test(query) : null, viaHandle });
  }
  // The sensitive/interactive gate lives below `visible`: it separates authoritative
  // sensitive markers (always stop) from interactive elements (stop only when visible).
  let count = 0; const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_ALL);
  while (walk.nextNode()) if (++count > 2000) return deny('bing_read_limit');
  const roots = document.querySelectorAll('#b_results'), forms = document.querySelectorAll('form'), boxes = document.querySelectorAll('#sb_form_q');
  // "The page contains exactly one form" is not a security property; "the search form
  // exists with the expected identity" is. Real Bing documents carry several forms
  // (header/footer), so the count constraint was an idealised-page assumption. The first
  // form must still BE the search form, with the exact name/method/action binding.
  // The form may live on either approved origin: the browser absolute-ises a relative action,
  // so cn.bing.com's action="/search" resolves to https://cn.bing.com/search. Exact set only.
  const formAction = String(forms[0]?.action || '');
  const formActionOk = ALLOWED_PAGE_ORIGINS.some(origin => formAction === origin + '/search');
  if (roots.length !== 1 || !forms.length || forms[0].id !== 'sb_form' || boxes.length !== 1
      || !forms[0].contains(boxes[0]) || boxes[0].name !== 'q' || !['text', 'search'].includes(boxes[0].type)
      || boxes[0].value !== query || forms[0].method.toLowerCase() !== 'get' || !formActionOk) {
    return deny('bing_denied_container', { roots: roots.length, forms: forms.length,
      boxes: boxes.length, formIdOk: forms[0]?.id === 'sb_form', boxNameOk: boxes[0]?.name === 'q',
      boxTypeOk: ['text', 'search'].includes(boxes[0]?.type), boxValueOk: boxes[0]?.value === query,
      methodOk: forms[0]?.method?.toLowerCase() === 'get', actionOk: formActionOk });
  }
  for (const input of document.querySelectorAll('input')) {
    const type = String(input.type || '').toLowerCase();
    const inForm = forms[0].contains(input);
    if (!inForm) {
      // Hidden tokens and buttons outside the search form are harmless to a READ-ONLY
      // reader; a second TEXT entry point anywhere on the page is not (it would mean the
      // document is not the plain results page this contract describes). Narrowed gate:
      // only textual controls are refused outside the form.
      if (['text', 'search'].includes(type)) return deny('bing_denied_inputs', { type, inForm: false });
      continue;
    }
    if (!['text', 'search', 'hidden', 'submit', 'button'].includes(type) || (['text', 'search'].includes(type) && input !== boxes[0])
        || secret.test(input.name || '')) {
      return deny('bing_denied_inputs', { type: diagnosticInputType(type), inForm: true, nameSensitive: secret.test(input.name || '') });
    }
  }
  const visible = element => {
    for (let item = element; item; item = item.parentElement) {
      const style = getComputedStyle(item);
      if (['SCRIPT', 'STYLE', 'TEMPLATE', 'SVG'].includes(item.tagName) || item.hidden || item.getAttribute('aria-hidden') === 'true'
          || style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0) return false;
    }
    const box = element.getBoundingClientRect();
    // Approve A (2026-10-09): position within the viewport is a rendering-window artefact,
    // not a property of the content. The page context runs offline with JavaScript disabled,
    // so external stylesheets never load and a fully laid-out result list can sit below a
    // 720px viewport. Genuinely hidden content is still refused: every ancestor check above
    // (display:none / visibility:hidden / hidden / aria-hidden / script,style,template,svg)
    // plus a zero-sized or detached box here remain enforced.
    return element.isConnected && box.width > 0 && box.height > 0;
  };
  // "On screen" keeps the viewport requirement for the INTERACTIVE gate only. That gate
  // asks whether the user could actually reach an extra input control - a question about
  // what is on screen, not about what merely exists in the laid-out document. The result
  // container, by contrast, must be readable even when it sits below the viewport (Approve
  // A), which is why the two checks are now deliberately different.
  const onScreen = element => {
    if (!visible(element)) return false;
    try {
      const box = element.getBoundingClientRect();
      return box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight;
    } catch { return false; }
  };
  // Two different kinds of signal, deliberately not merged:
  //  - AUTHORITATIVE sensitive markers ([data-private]/[data-sensitive]) stop the read
  //    whether or not they are visible - a hidden protected field is still protected.
  //  - INTERACTIVE elements (iframe/textarea/select/contenteditable) stop only when
  //    actually visible. Real Bing pages ship hidden <textarea> mirrors for their own
  //    search box; a hidden widget cannot be read, focused or operated, so refusing on
  //    mere existence was a false positive. This narrows that gate only - the reader
  //    stays read-only and no input permission is widened anywhere.
  const marked = document.querySelector('[data-private],[data-sensitive]');
  if (marked) return deny('bing_denied_interactive', forbiddenElement(marked));
  const interactiveSelector = 'iframe,textarea,select,[contenteditable]:not([contenteditable="false"])';
  const shown = Array.from(document.querySelectorAll(interactiveSelector) || []).find(element => onScreen(element));
  if (shown) return deny('bing_denied_interactive', { ...forbiddenElement(shown), onScreen: true });
  // Bing wraps every organic result in its own redirect:
  //   https://www.bing.com/ck/a?!&&p=…&u=a1<base64url of the real https URL>
  // Decoding it is a purely LOCAL string operation - the target is never fetched, no network
  // access is created. Anything that is not Bing's own /ck/a link is returned unchanged; any
  // ambiguity yields null, and the row is then refused by the checks that already follow. The
  // decoded URL must still pass every original downstream check, including "not a Bing origin".
  const decodeTrackingURL = value => {
    if (typeof value !== 'string' || value.length > 2048) return null;
    let link; try { link = new URL(value); } catch { return null; }
    // Either approved origin may be the landing page after the live 302, and its result links
    // are wrapped by that same origin. Accepting both keeps the local unwrap working on
    // cn.bing.com without widening anything: the decoded target still faces every downstream
    // check, including "must not be a Bing origin".
    if (!ALLOWED_PAGE_ORIGINS.includes(link.origin) || link.pathname !== '/ck/a') return value;
    const targets = link.searchParams.getAll('u');
    if (targets.length !== 1 || link.username || link.password || link.hash) return null;
    const wrapped = targets[0];
    if (!wrapped || !/^a1[A-Za-z0-9_-]{8,2000}$/.test(wrapped) || typeof atob !== 'function') return null;
    try {
      // Bing emits unpadded base64url; browsers' atob requires a multiple of four.
      const base64 = wrapped.slice(2).replace(/-/g, '+').replace(/_/g, '/');
      const binary = atob(base64 + '='.repeat((4 - base64.length % 4) % 4));
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
      const decoded = typeof TextDecoder === 'function' ? new TextDecoder().decode(bytes)
        : decodeURIComponent(escape(binary));
      if (!/^https:\/\/[\x21-\x7e]{3,2040}$/.test(decoded)) return null;
      return new URL(decoded).origin === link.origin ? null : decoded;
    } catch { return null; }
  };
  const read = (element, max) => {
    const nodes = document.createTreeWalker(element, NodeFilter.SHOW_TEXT); let node, value = '';
    while ((node = nodes.nextNode())) { if (visible(node.parentElement)) value += node.nodeValue; if (value.length > max) return null; }
    value = value.replace(/\s+/g, ' ').trim(); return value && !secret.test(value) ? value : null;
  };
  if (!visible(roots[0]) || !visible(boxes[0])) {
    // Geometry only (never content): distinguishes a zero-sized/unlaid-out container, an
    // off-viewport one, and a detached node in a single probe run.
    const geometry = element => {
      try {
        const box = element?.getBoundingClientRect?.();
        return box ? { width: Math.round(box.width), height: Math.round(box.height), top: Math.round(box.top),
          left: Math.round(box.left), connected: element.isConnected === true } : null;
      } catch { return null; }
    };
    return deny('bing_denied_invisible', { rootVisible: visible(roots[0]), boxVisible: visible(boxes[0]),
      root: geometry(roots[0]), box: geometry(boxes[0]), viewport: { width: innerWidth, height: innerHeight } });
  }
  const rows = roots[0].querySelectorAll(':scope > li.b_algo'), results = [];
  if (rows.length > 10) return deny('bing_read_limit');
  if (!rows.length) {
    // An explicit visible empty-state witness, not an inference from a missing
    // result list. Candidate profile only; real Bing compatibility still owed.
    const empty = roots[0].querySelectorAll(':scope > li.b_no');
    if (empty.length === 1 && visible(empty[0])) {
      const label = read(empty[0], 300);
      if (label && label.includes(query) && /^(?:There are no results for\b|没有与|未找到与)/i.test(label)) return deny('bing_no_results');
    }
    // Report what the container actually holds so a real-page mismatch is diagnosable
    // from probe evidence alone. Counts only: a native HTMLCollection is not an Array.
    // Read its bounded length without iterating nodes or copying arbitrary class names.
    const childCount = roots[0]?.children?.length;
    return deny('bing_denied_no_rows', { children: Number.isInteger(childCount) && childCount >= 0 && childCount <= 2000 ? childCount : -1,
      algoRows: rows.length, emptyRows: roots[0].querySelectorAll(':scope > li.b_no').length });
  }
  for (const row of rows) {
    if (!visible(row)) continue;
    const links = row.querySelectorAll('h2 > a[href]'), snippets = row.querySelectorAll('.b_caption p');
    if (links.length !== 1 || snippets.length !== 1 || !visible(links[0]) || !visible(snippets[0])) return deny('bing_denied_row_shape', { links: links.length, snippets: snippets.length });
    const title = read(links[0], 160), snippet = read(snippets[0], 300), url = decodeTrackingURL(links[0].href);
    if (!title || !snippet || typeof url !== 'string' || url.length > 2048 || !url.startsWith('https://')) return deny('bing_denied_row_text', { hasTitle: !!title, hasSnippet: !!snippet, urlHttps: typeof url === 'string' && url.startsWith('https://') });
    results.push({ rank: results.length + 1, title, url, snippet });
  }
  const title = String(document.title || '').trim();
  if (!results.length || !title || title.length > 160 || secret.test(title)) return deny('bing_denied_no_title', { results: results.length, titleLength: title.length });
  return { ok: true, query, title, results, coverage: 'visible-bing-organic-results', truncated: false };
}
function normalizeBingResults(raw, query, diagnose = null) {
  // Optional diagnosis sink: the caller may inspect exactly which post-processing check
  // refused the result set. Returns the same values as before (null / frozen content), so
  // existing callers and tests are unaffected.
  const fail = check => { if (diagnose) diagnose.check = check; return null; };
  if (!exact(raw, ['ok', 'query', 'title', 'results', 'coverage', 'truncated'])) return fail('raw_shape');
  if (raw.ok !== true) return fail('raw_ok');
  if (raw.query !== query || !text(query, 120)) return fail('raw_query');
  if (!text(raw.title, 160)) return fail('raw_title');
  if (raw.coverage !== 'visible-bing-organic-results') return fail('raw_coverage');
  if (raw.truncated !== false) return fail('raw_truncated');
  if (!Array.isArray(raw.results) || !raw.results.length || raw.results.length > MAX_RESULTS) return fail('raw_result_count');
  const results = [], seen = new Set(); let chars = query.length + raw.title.length;
  for (const [index, row] of raw.results.entries()) {
    if (!exact(row, ['rank', 'title', 'url', 'snippet'])) return fail('row_shape');
    if (row.rank !== index + 1) return fail('row_rank');
    if (!text(row.title, 160)) return fail('row_title');
    if (!text(row.snippet, 300)) return fail('row_snippet');
    if (!row.url) return fail('row_url_missing');
    // A bare-host result URL (e.g. https://example.com) is canonicalised by WHATWG to the very
    // same URL plus a trailing slash. That single lossless equivalence is accepted; every other
    // silent change (dot segments, ports, escaping, host spelling) is still refused.
    // One unusable destination must not discard the whole result set: real search pages routinely
    // link to installers, account pages and regional hosts. Skip that single row - the remaining
    // rows are still fully validated, and an empty set is still refused below.
    const canonicalURL = normalizeWebResource(row.url);
    if (!canonicalURL || (canonicalURL !== row.url && canonicalURL !== `${row.url}/`)) continue;
    if (new URL(row.url).origin === ORIGIN) return fail('row_url_bing_origin');
    if (seen.has(row.url)) return fail('row_url_duplicate');
    chars += row.title.length + row.snippet.length;
    if (chars > MAX_CHARS) return fail('row_chars');
    // Rank is renumbered after any skipped rows: the host protocol requires rank === index + 1
    // (a gap would be refused downstream as an invalid receipt).
    seen.add(row.url); results.push(Object.freeze({ ...row, rank: results.length + 1 }));
  }
  // Every destination was unusable -> refuse the set rather than publish an empty success.
  if (!results.length) return fail('row_url_none_usable');
  const normalized = Object.freeze({ query, title: raw.title, results: Object.freeze(results), coverage: raw.coverage, truncated: false });
  const bytes = Buffer.byteLength(JSON.stringify(normalized));
  return bytes <= MAX_BYTES ? Object.freeze({ normalized, chars, bytes }) : fail('total_bytes');
}
function createBingResultsEvidence(scope, binding, raw, capturedAtMs, now = Date.now) {
  const target = bingSearchBinding(scope, binding), content = target && normalizeBingResults(raw, target.query), task = readWebRequestScopeBinding(scope);
  if (!target || !content || !task || !Number.isFinite(capturedAtMs) || now() < capturedAtMs || now() - capturedAtMs >= LIFETIME_MS) return null;
  const evidence = Object.freeze({ kind: 'web-bing-results-evidence' });
  const row = { scope, target, content, capturedAtMs, expiresAtMs: Math.min(task.expiresAtMs, capturedAtMs + LIFETIME_MS) };
  EVIDENCE.set(evidence, row); row.off = scope.onRevoked(() => releaseBingResultsEvidence(evidence));
  row.timer = setTimeout(() => releaseBingResultsEvidence(evidence), Math.max(1, row.expiresAtMs - now())); row.timer.unref?.(); return evidence;
}
function releaseBingResultsEvidence(evidence) {
  const row = EVIDENCE.get(evidence); if (!row) return false;
  EVIDENCE.delete(evidence); row.content = null; clearTimeout(row.timer); row.off?.(); return true;
}
function takeBingResultsEvidence(evidence, { scope, binding, now = Date.now } = {}) {
  const row = EVIDENCE.get(evidence); if (!row) return null;
  const content = row.content; releaseBingResultsEvidence(evidence);
  const target = bingSearchBinding(scope, binding);
  if (scope !== row.scope || !target || Object.keys(row.target).some(key => target[key] !== row.target[key])
      || now() < row.capturedAtMs || now() >= row.expiresAtMs) return null;
  return Object.freeze({ ...content.normalized, url: target.url, generation: target.generation, capturedAtMs: row.capturedAtMs,
    expiresAtMs: row.expiresAtMs, sha256: crypto.createHash('sha256').update(JSON.stringify(content.normalized)).digest('hex'),
    source: 'host-local-bing-document', untrustedContent: true, goalVerified: false, modelUpload: false, externalNavigation: false });
}
module.exports = { bingSearchIntent, bingSearchBinding, bingResultsProposal, readVisibleBingResults, normalizeBingResults,
  createBingResultsEvidence, takeBingResultsEvidence, releaseBingResultsEvidence, BASE, MAX_RESULTS, MAX_CHARS, MAX_BYTES,
  ALLOWED_ORIGINS };
