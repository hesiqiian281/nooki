'use strict';

// Read-back allowlist for submit evidence.
//
// Unlike windows-resource-host.ps1 (which pins one application by image name at the
// native layer), body read-back cannot honestly be enumerated per application: any
// authorized window may hold a plain text field, and listing every possible image
// would be a fiction. So the body allowlist lives where it can actually be enforced —
// inside windows-submit-body-read.ps1, keyed by CONTROL CLASS:
//     Win32 `Edit` | the `RichEdit*` family | a framework-generated `*.EDIT.*` host
// and additionally requiring exactly one candidate, visible, enabled, Unicode and
// unmasked (both the ES_PASSWORD style bit and EM_GETPASSWORDCHAR are hard gates).
//
// What is enforced HERE is the other half: a body read is only ever attempted for a
// window whose application instance was already verified and authorized. Without such
// a binding no read is attempted at all.
//
// `sources` names the read-back source per evidence class. A null source is a
// deliberate statement that the capability is absent, not a placeholder for a guess.
const SUBMIT_ADAPTERS = Object.freeze([
  // Exact application entries take precedence over the universal one below. Keeping the
  // mechanism (exact first, universal fallback, ambiguous refuses) means a future
  // application-specific adapter can be added without redesigning anything.
  Object.freeze({ id: 'notepad-plus-plus', image: 'notepad++.exe', rootClass: 'Notepad++',
    sources: Object.freeze({ recipient: 'uia-label', body: null, destination: null }) }),
  Object.freeze({ id: 'notepad', image: 'notepad.exe', rootClass: 'Notepad',
    sources: Object.freeze({ recipient: 'uia-label', body: null, destination: null }) }),
  Object.freeze({ id: 'authorized-plain-text-window', universal: true, image: '*', rootClass: '*',
    sources: Object.freeze({ recipient: 'uia-label', body: 'win32-plain-text-field', destination: null }) }),
]);

const basename = value => (typeof value === 'string' ? value.split(/[\\/]/).pop() : '');

// Exact-match selection with a single universal fallback. An ambiguous exact match
// refuses: it is never resolved by picking the first one.
function selectSubmitAdapter(identity, adapters = SUBMIT_ADAPTERS) {
  if (!adapters || !Array.isArray(adapters)) return null;
  const universal = adapters.filter(adapter => adapter.universal === true);
  const fallback = universal.length === 1 ? universal[0] : null;
  // The binding gate is the caller's, and it is enforced here too: an identity carrying
  // no verified process instance is not an authorized window, so nothing is attempted.
  if (!identity || typeof identity !== 'object' || Array.isArray(identity)
      || typeof identity.processStarted !== 'string' || !/^\d{10,20}$/.test(identity.processStarted)
      || !Number.isInteger(identity.processId) || identity.processId < 1) return null;
  const image = basename(identity.imagePath), rootClass = identity.rootClass;
  if (!image || typeof rootClass !== 'string' || !rootClass) return fallback;
  if (image !== image.toLowerCase()) return fallback; // Windows image names are lowercase
  const exact = adapters.filter(adapter => adapter.universal !== true
    && adapter.image === image && adapter.rootClass === rootClass);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;
  return fallback;
}

// Capability query used by collectSubmitEvidence. Absence is always `unreadable`:
// an unknown class, an unlisted app and a declared-null source are all the same
// answer, because none of them is evidence.
function adapterCapability(adapter, kind) {
  if (!['recipient', 'body', 'destination'].includes(kind)) return 'unreadable';
  return adapter?.sources?.[kind] ? 'verified' : 'unreadable';
}

module.exports = { SUBMIT_ADAPTERS, selectSubmitAdapter, adapterCapability };
