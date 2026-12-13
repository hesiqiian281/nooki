'use strict';
// MAIN-only G2 source adapter. No submit, click, HTTP, IPC or model tool. Text
// comes only from the input session's opt-in verified-own-edit capability.
const crypto = require('node:crypto');
const { claimSiteInputEdits, isSiteInputScope } = require('./computer-web-site-input');
const { readWebSiteBinding, matchesWebSiteNetwork } = require('./computer-web-site-scope');
const { normalizeWebResource } = require('./computer-resource-authorization');
const { bindingKey } = require('./computer-web-semantic-refs');
const { describeDraftField, validDraftDescriptor, hasSensitiveDraftDocument, draftValueMatches } = require('./computer-web-form-draft');
const { computerTargetRiskReason } = require('./computer-assist-policy');
const { CONTENT_TYPE } = require('./computer-web-site-transaction');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === keys.slice().sort().join(',');
const inputForm = element => element.form;
const inputFormName = element => element.getAttribute('name');
const belongsToInputForm = (element, form) => element.isConnected === true && element.form === form;

// Fixed page reader. Never reads any control value, defaultValue, innerHTML,
// FormData, hidden text or site-provided JS. Unsupported controls are rejected.
function describeSiteForm(form) {
  if (!form || form.tagName !== 'FORM' || !form.isConnected || form.ownerDocument !== document || form.elements.length > 60) return null;
  const fields = []; let submitters = 0, submitLabel = '';
  const visible = element => { const box = element.getBoundingClientRect(), style = getComputedStyle(element);
    return element.isConnected && !element.hidden && element.getAttribute('aria-hidden') !== 'true'
      && box.width > 0 && box.height > 0 && style.display !== 'none' && style.visibility === 'visible' && style.opacity !== '0'; };
  for (const element of form.elements) {
    const tag = element.tagName.toLowerCase(), type = String(element.type || '').toLowerCase();
    if (element.form !== form) return null;
    if (tag === 'fieldset') { if (element.disabled) return null; continue; }
    if (tag === 'button' && type === 'submit') {
      if (++submitters > 1 || !visible(element) || element.disabled || element.matches(':disabled') || element.getAttribute('aria-disabled') === 'true'
          || element.getAttribute('name') || ['formaction', 'formmethod', 'formenctype', 'formtarget', 'formnovalidate'].some(name => element.hasAttribute(name))
          || element.children.length || element.childNodes.length > 8) return null;
      submitLabel = String(element.textContent || '').trim();
      if (!submitLabel || submitLabel.length > 80 || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(submitLabel)) return null;
      continue;
    }
    if (!(tag === 'input' && ['text', 'search'].includes(type) || tag === 'textarea' && type === 'textarea')
        || !visible(element) || element.disabled || element.matches(':disabled') || element.readOnly || element.getAttribute('aria-disabled') === 'true'
        || element.getAttribute('aria-readonly') === 'true' || element.hasAttribute('dirname')
        || element.validity?.valid !== true) return null; // boolean only: no invalid event / message / value
    const name = element.getAttribute('name');
    if (typeof name !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name) || fields.includes(name)) return null;
    fields.push(name);
  }
  if (submitters !== 1 || !fields.length || fields.length > 16 || form.target && form.target !== '_self'
      || form.noValidate || form.getAttribute('accept-charset') && form.getAttribute('accept-charset').toLowerCase() !== 'utf-8') return null;
  return { action: form.action, method: String(form.method).toUpperCase(), enctype: String(form.enctype).toLowerCase(),
    fields, submitLabel };
}

function createSiteFormReader({ inputSession, scope, networkScope, inputScope, page, readBinding, contract } = {}) {
  const binding = readWebSiteBinding(scope);
  if (!binding || !matchesWebSiteNetwork(scope, networkScope) || !isSiteInputScope(inputScope, scope, networkScope)
      || !page || typeof readBinding !== 'function' || !exact(contract, ['action', 'effect']) || !contract.action
      || normalizeWebResource(contract.action) !== contract.action || new URL(contract.action).origin !== binding.origin
      || !['create-record', 'update-record'].includes(contract.effect)) throw Error('site_form_denied');
  const policy = Object.freeze({ ...contract }); // main-selected business boundary, NOT a model risk tag
  const edits = claimSiteInputEdits(inputSession, { scope, networkScope, inputScope });
  if (!edits) throw Error('site_form_denied');
  const formIdentity = crypto.randomBytes(24).toString('hex');
  let form = null, baseline = null, closed = false, busy = false, cleanupFailed = false;
  const valid = signal => !closed && !signal?.aborted && isSiteInputScope(inputScope, scope, networkScope)
    && scope.diagnostics().networkPhase === 'frozen';
  const check = signal => { if (!valid(signal)) throw Error('site_form_denied'); };
  async function dispose() {
    closed = true;
    const prior = form; form = null; baseline = null;
    try { await Promise.all([edits.dispose(), prior?.dispose()]); }
    catch { cleanupFailed = true; throw Error('site_form_cleanup_failed'); }
  }
  async function readTransaction({ signal } = {}) {
    if (busy) throw Error('site_form_denied');
    if (!valid(signal)) { await dispose(); throw Error('site_form_denied'); }
    busy = true;
    try {
      return await edits.read(async ({ rows, version }) => {
        check(signal);
        const before = await readBinding(), key = bindingKey(before, networkScope);
        if (!key || !rows.length || !rows.every(row => bindingKey(row.binding, networkScope) === key)
            || await page.evaluate(hasSensitiveDraftDocument)) throw Error('site_form_denied');
        check(signal);
        if (!form) {
          const handle = await rows[0].handle.evaluateHandle(inputForm);
          const element = handle.asElement();
          if (!element) { await handle.dispose(); throw Error('site_form_denied'); }
          form = element;
        }
        const descriptor = await form.evaluate(describeSiteForm);
        if (!descriptor || descriptor.action !== policy.action || descriptor.method !== 'POST'
            || descriptor.enctype !== 'application/x-www-form-urlencoded' || descriptor.fields.length !== rows.length
            || !['', 'commit'].includes(computerTargetRiskReason({ label: descriptor.submitLabel }))
            || baseline && !same(descriptor, baseline)) throw Error('site_form_denied');
        const found = new Map();
        for (const row of rows) {
          check(signal);
          const current = await row.handle.evaluate(describeDraftField);
          // The private descriptor identity binds id/name/autocomplete/length;
          // getAttribute('name') below reads only its transport key, never value.
          const name = await row.handle.evaluate(inputFormName);
          if (!validDraftDescriptor(current) || !same(current, row.descriptor) || found.has(name)
              || !descriptor.fields.includes(name) || !await row.handle.evaluate(belongsToInputForm, form)
              || !await row.handle.evaluate(belongsToInputForm, row.formHandle)
              || !await row.handle.evaluate(draftValueMatches, row.text)) throw Error('site_form_denied');
          found.set(name, Object.freeze({ name, label: row.descriptor.label, text: row.text }));
        }
        if (!same(descriptor, await form.evaluate(describeSiteForm)) || bindingKey(await readBinding(), networkScope) !== key
            || await page.evaluate(hasSensitiveDraftDocument)) throw Error('site_form_denied');
        for (const row of rows) {
          if (!same(row.descriptor, await row.handle.evaluate(describeDraftField))
              || !await row.handle.evaluate(belongsToInputForm, form)
              || !await row.handle.evaluate(belongsToInputForm, row.formHandle)
              || !await row.handle.evaluate(draftValueMatches, row.text)) throw Error('site_form_denied');
        }
        check(signal);
        if (bindingKey(await readBinding(), networkScope) !== key || !same(descriptor, await form.evaluate(describeSiteForm))) throw Error('site_form_denied');
        baseline = descriptor;
        return Object.freeze({ binding: Object.freeze({ ...before }), formIdentity, formVersion: version,
          action: descriptor.action, method: 'POST', enctype: CONTENT_TYPE, effect: policy.effect,
          fields: Object.freeze(descriptor.fields.map(name => found.get(name))) });
      });
    } catch { await dispose(); throw Error('site_form_denied'); }
    finally { busy = false; }
  }
  return Object.freeze({ readTransaction, dispose, diagnostics: () => Object.freeze({ closed, busy: busy || edits.diagnostics().busy,
    retained: edits.diagnostics().retained, cleanupFailed }) });
}
module.exports = { createSiteFormReader, describeSiteForm };
