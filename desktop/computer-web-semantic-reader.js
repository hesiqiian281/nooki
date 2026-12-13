'use strict';
const { MAX_ELEMENTS } = require('./computer-web-semantic-refs');

// Fixed host functions only; never accept a model selector, source, expression,
// evaluate argument or raw CDP. Does not read input values, page text or images.
function describeElement(element) {
  const box = element.getBoundingClientRect(), style = getComputedStyle(element);
  const visible = element.isConnected === true && box.width > 0 && box.height > 0 && style.visibility === 'visible'
    && style.display !== 'none' && style.opacity !== '0'
    && box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight;
  const kind = element.tagName === 'A' ? 'link' : 'searchbox';
  const labels = [element.getAttribute('aria-label'), element.getAttribute('title'),
    ...(kind === 'link' ? [element.textContent] : [element.getAttribute('placeholder')])];
  const label = String(labels.find(value => value && value.trim()) || '').trim().slice(0, 121);
  const surrounding = element.closest('form');
  const sensitive = element.type === 'password' || element.type === 'file'
    || /(?:password|one-time-code|cc-|username)/i.test(element.getAttribute('autocomplete') || '')
    || Boolean(surrounding?.querySelector('input[type=password],input[type=file],input[autocomplete=one-time-code]'));
  return { kind, label, href: kind === 'link' ? element.href : '', visible,
    disabled: element.disabled === true || element.getAttribute('aria-disabled') === 'true', sensitive };
}
function hasSensitiveDocument() {
  // Fail closed for secrets anywhere in this single-frame page, not just the selected field.
  return Boolean(document.querySelector('input[type=password],input[type=file],input[autocomplete=one-time-code],input[autocomplete^="cc-"]'));
}
// Host caller owns the successful scan lease: call release after consumption,
// replacement, clear or task close. Store.clear only drops JS refs; it does not
// dispose remote handles. R3a has no production caller or executor yet.
async function collectSemanticElements(page) {
  const handles = []; let retained = false;
  try {
    if (!page || page.isClosed() || page.frames().length !== 1 || await page.evaluate(hasSensitiveDocument))
      return { ok: false, code: 'sensitive_or_framed_document', rows: [] };
    const locator = page.locator('a[href],input[type=search],input[role=searchbox]');
    // Count BEFORE allocating handles, preventing an unbounded DOM tree result.
    const count = await locator.count();
    if (!Number.isSafeInteger(count) || count < 0 || count > MAX_ELEMENTS) return { ok: false, code: 'truncated_elements', rows: [] };
    for (let index = 0; index < count; index++) {
      const handle = await locator.nth(index).elementHandle();
      if (!handle) throw Error('element_changed');
      handles.push(handle);
    }
    if (page.isClosed() || page.frames().length !== 1 || await page.evaluate(hasSensitiveDocument)) throw Error('document_changed');
    retained = true;
    return { ok: true, rows: handles.map(handle => ({ handle })), release: async () => {
      await Promise.all(handles.splice(0).map(handle => handle.dispose().catch(() => {})));
    } };
  } catch { return { ok: false, code: 'observation_failed', rows: [] }; }
  finally { if (!retained) await Promise.all(handles.map(handle => handle.dispose().catch(() => {}))); }
}
const readSemanticElement = handle => handle.evaluate(describeElement);
module.exports = { collectSemanticElements, readSemanticElement, describeElement, hasSensitiveDocument };
