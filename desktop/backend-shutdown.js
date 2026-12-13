'use strict';

function hasExited(child) {
  return !child || child.exitCode != null || child.signalCode != null;
}

function settleExpectedExit(expectedChild, child, stopped) {
  return stopped && expectedChild === child ? null : expectedChild;
}

function stopChildProcess(child, forceKill, {
  forceAfterMs = 2500,
  timeoutMs = 6000,
  forceImmediately = false,
  gentleKill = (child) => child.kill(),
} = {}) {
  if (hasExited(child)) return Promise.resolve(true);
  return new Promise((resolve) => {
    let finished = false;
    let childExited = hasExited(child);
    let forceFinished = !forceImmediately;
    let forceRequired = forceImmediately;
    let forceSucceeded = false;
    let forceTimer;
    let finalTimer;
    const done = (exited) => {
      if (finished) return;
      finished = true;
      clearTimeout(forceTimer);
      clearTimeout(finalTimer);
      resolve(Boolean(exited && (!forceRequired || forceSucceeded)));
    };
    const maybeDone = () => {
      if (childExited && forceFinished) done(!forceRequired || forceSucceeded);
    };
    child.once('exit', () => {
      childExited = true;
      maybeDone();
    });
    const force = () => {
      if (hasExited(child)) return;
      forceRequired = true;
      forceFinished = false;
      try {
        const killer = forceKill(child);
        if (killer && typeof killer.once === 'function') {
          const fallback = () => {
            forceFinished = true;
            if (!hasExited(child)) {
              try { child.kill(); } catch { /* the bounded final timer reports failure */ }
            }
            maybeDone();
          };
          killer.once('error', fallback);
          killer.once('close', (code) => {
            forceFinished = true;
            forceSucceeded = code === 0;
            if (code !== 0 && !hasExited(child)) {
              try { child.kill(); } catch { /* the bounded final timer reports failure */ }
            }
            maybeDone();
          });
        } else {
          forceFinished = true;
          maybeDone();
        }
      } catch {
        forceFinished = true;
        try { child.kill(); } catch { /* the bounded final timer reports failure */ }
        maybeDone();
      }
    };
    if (!forceImmediately) forceTimer = setTimeout(force, forceAfterMs);
    finalTimer = setTimeout(() => done(false), timeoutMs);
    if (forceImmediately) force();
    if (!forceImmediately) {
      try { gentleKill(child); } catch { /* force and timeout paths still apply */ }
    }
    childExited = hasExited(child);
    maybeDone();
  });
}

module.exports = { hasExited, settleExpectedExit, stopChildProcess };
