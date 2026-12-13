'use strict';

// Main-only lease for ONE owned context's page creation. A context-close event
// interrupts the task but is NOT proof of browser-process cleanup. An SDK call
// that never rejects is retired only AFTER the owner awaited browser.close().
function createPageCreationLease({ context, onUnexpectedClose = () => {} } = {}) {
  if (!context || typeof context.newPage !== 'function' || typeof context.on !== 'function'
      || typeof context.off !== 'function') throw Error('invalid_page_creation_context');
  let cleaning = false, exited = false, closed = false, started = false, failure = null, outstanding = 0, retired = 0;
  const pending = new Set();
  const failed = code => Object.assign(Error(code), { code });
  const onClose = () => {
    closed = true;
    if (!cleaning) { failure ||= 'browser_context_closed';
      try { onUnexpectedClose(); } catch { /* notification cannot settle native work */ } }
  };
  context.on('close', onClose);
  async function create() {
    if (started || cleaning || exited || closed) throw failed(failure || 'browser_page_creation_stopped');
    started = true; outstanding++;
    return new Promise((resolve, reject) => {
      const row = { reject }; pending.add(row);
      Promise.resolve().then(() => {
        if (cleaning || exited || closed) throw failed('browser_page_creation_stopped');
        return context.newPage();
      }).then(page => {
        outstanding--;
        if (!pending.delete(row)) return; // actual browser exit already retired it
        if (cleaning || exited || closed) reject(failed(failure || 'browser_page_creation_stopped'));
        else resolve(page);
      }, () => {
        outstanding--; if (pending.delete(row)) {
          failure ||= 'browser_page_creation_failed'; reject(failed(failure));
        }
      });
    });
  }
  return Object.freeze({ create,
    beginCleanup: () => { cleaning = true; },
    // Only the private owner calls this after its real browser.close resolved.
    // A timer, abort, JSON flag or context-close event MUST NOT call it.
    browserExitConfirmed() {
      exited = true; cleaning = true; context.off('close', onClose);
      for (const row of pending) { retired++; row.reject(failed(failure || 'browser_page_creation_stopped')); }
      pending.clear();
    },
    failureCode: () => failure,
    diagnostics: () => Object.freeze({ pending: pending.size, sdkOutstanding: outstanding, retiredAfterExit: retired, exitConfirmed: exited }),
  });
}
module.exports = { createPageCreationLease };
