'use strict';

// Incremental asynchronous translator for Agent reasoning/thought streams.
// Runs in Electron main process with concurrency caps, Chinese auto-skip,
// per-task char budget, and AbortController lifecycle cleanup — never blocks DSH.

const CODE_SPAN_RE = /`[^`\n]{1,160}`/g;
const PATH_OR_URL_RE = /(?:https?:\/\/\S+|[A-Za-z]:\\[^\s,;:)]+|\/(?:[\w.-]+\/)+[\w.-]*)/g;
const CJK_RE = /[\u4e00-\u9fff]/g;
const LATIN_RE = /[A-Za-z]/g;

function needsChineseTranslation(text) {
  const raw = String(text || '').trim();
  if (raw.length < 16) return false;
  const cleaned = raw.replace(CODE_SPAN_RE, ' ').replace(PATH_OR_URL_RE, ' ');
  const cjkCount = (cleaned.match(CJK_RE) || []).length;
  const latinCount = (cleaned.match(LATIN_RE) || []).length;
  if (latinCount < 12) return false;
  const alphaTotal = cjkCount + latinCount;
  if (alphaTotal <= 0) return false;
  if ((cjkCount / alphaTotal) >= 0.35) return false;
  return true;
}

function splitOversizedParagraph(text, maxChunkLen = 1600) {
  const parts = [];
  let rest = String(text || '').trim();
  while (rest.length > maxChunkLen) {
    const windowStr = rest.slice(0, maxChunkLen);
    let cut = -1;
    // Prefer last sentence boundary within the upper portion of the window.
    const sentMatches = [...windowStr.matchAll(/[.!?](?=\s|$)/g)];
    for (let i = sentMatches.length - 1; i >= 0; i -= 1) {
      const idx = sentMatches[i].index + 1;
      if (idx >= Math.floor(maxChunkLen * 0.35)) {
        cut = idx;
        break;
      }
    }
    if (cut < 0) {
      const nlIdx = windowStr.lastIndexOf('\n');
      if (nlIdx >= Math.floor(maxChunkLen * 0.35)) cut = nlIdx + 1;
    }
    if (cut < 0) {
      const spIdx = windowStr.lastIndexOf(' ');
      if (spIdx >= Math.floor(maxChunkLen * 0.35)) cut = spIdx + 1;
    }
    if (cut < 0) cut = maxChunkLen;
    const chunk = rest.slice(0, cut).trim();
    if (chunk) parts.push(chunk);
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

function splitLongSegment(text, maxChunkLen = 1600) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  if (raw.length <= maxChunkLen) return [raw];
  const parts = [];
  const paragraphs = raw.split(/\n{2,}/);
  let acc = '';
  for (const para of paragraphs) {
    const p = para.trim();
    if (!p) continue;
    if (acc && (acc.length + p.length + 2) > maxChunkLen) {
      parts.push(acc);
      acc = '';
    }
    if (p.length <= maxChunkLen) {
      acc = acc ? `${acc}\n\n${p}` : p;
    } else {
      if (acc) { parts.push(acc); acc = ''; }
      parts.push(...splitOversizedParagraph(p, maxChunkLen));
    }
  }
  if (acc) parts.push(acc);
  return parts;
}

function extractReadySegments(fullText, consumedOffset, { finalized = false, msSinceLastSlice = 0 } = {}) {
  const src = String(fullText || '');
  const start = Math.max(0, Math.min(src.length, Number(consumedOffset) || 0));
  const tail = src.slice(start);
  if (!tail) return { segments: [], nextOffset: start };

  if (finalized) {
    const trimmed = tail.trim();
    if (!trimmed) return { segments: [], nextOffset: src.length };
    return { segments: splitLongSegment(trimmed, 1600), nextOffset: src.length };
  }

  // Rule 1: Paragraph break (\n\n)
  const doubleNl = tail.lastIndexOf('\n\n');
  if (doubleNl >= 18) {
    const chunk = tail.slice(0, doubleNl).trim();
    if (chunk) {
      return { segments: splitLongSegment(chunk, 1600), nextOffset: start + doubleNl + 2 };
    }
  }

  // Rule 2: Line break (\n) with substantial prose accumulated
  if (tail.length >= 360) {
    const singleNl = tail.lastIndexOf('\n');
    if (singleNl >= 220) {
      const chunk = tail.slice(0, singleNl).trim();
      if (chunk) {
        return { segments: splitLongSegment(chunk, 1600), nextOffset: start + singleNl + 1 };
      }
    }
  }

  // Rule 3: >= 3s since last slice and reached the last English sentence boundary
  if (msSinceLastSlice >= 3000 && tail.length >= 220) {
    const matches = [...tail.matchAll(/[.!?](?=\s|$)/g)];
    const lastMatch = matches.length ? matches[matches.length - 1] : null;
    if (lastMatch && (lastMatch.index + 1) >= 120) {
      const cut = lastMatch.index + 1;
      const chunk = tail.slice(0, cut).trim();
      if (chunk) {
        return { segments: splitLongSegment(chunk, 1600), nextOffset: start + cut };
      }
    }
  }

  // Rule 4: Safety flush for long unbroken prose streams (>= 900 chars)
  if (tail.length >= 900) {
    const win = tail.slice(0, 900);
    let cut = -1;
    const sentMatches = [...win.matchAll(/[.!?]\s/g)];
    for (let i = sentMatches.length - 1; i >= 0; i -= 1) {
      const idx = sentMatches[i].index + 1;
      if (idx >= 300) {
        cut = idx;
        break;
      }
    }
    if (cut < 0) {
      const commaIdx = Math.max(win.lastIndexOf(', '), win.lastIndexOf('; '));
      if (commaIdx >= 300) cut = commaIdx + 1;
    }
    if (cut < 0) {
      const nlIdx = win.lastIndexOf('\n');
      if (nlIdx >= 300) cut = nlIdx + 1;
    }
    if (cut < 0) {
      const spIdx = win.lastIndexOf(' ');
      if (spIdx >= 300) cut = spIdx + 1;
    }
    if (cut < 0) cut = 900;
    const chunk = tail.slice(0, cut).trim();
    if (chunk) {
      return { segments: [chunk], nextOffset: start + cut };
    }
  }

  return { segments: [], nextOffset: start };
}

function createThoughtTranslator({
  translateFn = null,
  maxConcurrency = 3,
  maxCharsPerTask = 500000,
  now = () => Date.now(),
  onUpdate = () => {},
} = {}) {
  let activeTaskId = '';
  let controller = null;
  let totalCharsSent = 0;
  let inFlight = 0;
  let thoughtOrderSeq = 0;
  const queue = [];
  const thoughtStates = new Map(); // `${taskId}:${thoughtId}` -> state

  function abortCurrent() {
    if (controller) {
      try { controller.abort(); } catch { /* ignore */ }
      controller = null;
    }
    queue.length = 0;
    inFlight = 0;
  }

  function startTask(taskId) {
    const id = String(taskId || '');
    abortCurrent();
    activeTaskId = id;
    controller = typeof AbortController === 'function' ? new AbortController() : null;
    totalCharsSent = 0;
    thoughtOrderSeq = 0;
    thoughtStates.clear();
  }

  function cancelTask(taskId) {
    if (!taskId || taskId === activeTaskId) {
      abortCurrent();
      activeTaskId = '';
      thoughtStates.clear();
    }
  }

  function reset() {
    abortCurrent();
    activeTaskId = '';
    thoughtStates.clear();
  }

  function buildRenderedTranslation(st) {
    if (!st.hasAnyTranslated) {
      return {
        translatedText: '',
        translatedSegments: [],
      };
    }
    const out = [];
    for (let i = 0; i < st.nextSeq; i += 1) {
      if (typeof st.translated[i] === 'string' && st.translated[i].trim()) {
        out.push(st.translated[i].trim());
      } else if (st.failed[i] && typeof st.raw[i] === 'string' && st.raw[i].trim()) {
        out.push(st.raw[i].trim());
      }
    }
    return {
      translatedText: out.join('\n\n'),
      translatedSegments: out,
    };
  }

  function emitState(st) {
    if (!st.hasAnyTranslated && st.pendingCount <= 0 && !st.everEmitted) return;
    st.everEmitted = true;
    const { translatedText, translatedSegments } = buildRenderedTranslation(st);
    try {
      onUpdate({
        taskId: st.taskId,
        thoughtId: st.thoughtId,
        translatedText,
        translatedSegments,
        translating: st.pendingCount > 0,
      });
    } catch { /* non-fatal UI callback */ }
  }

  function takeNextJob() {
    if (!queue.length) return null;
    let bestIdx = 0;
    let best = queue[0];
    for (let i = 1; i < queue.length; i += 1) {
      const cand = queue[i];
      if (cand.orderSeq > best.orderSeq || (cand.orderSeq === best.orderSeq && cand.seq < best.seq)) {
        best = cand;
        bestIdx = i;
      }
    }
    queue.splice(bestIdx, 1);
    return best;
  }

  function pumpQueue() {
    while (inFlight < maxConcurrency && queue.length > 0) {
      const job = takeNextJob();
      if (!job || job.signal?.aborted || job.taskId !== activeTaskId) continue;
      inFlight += 1;
      void (async () => {
        try {
          const res = await translateFn({
            text: job.text,
            contextHint: job.contextHint,
            signal: job.signal,
          });
          if (job.signal?.aborted || job.taskId !== activeTaskId) return;
          const st = thoughtStates.get(job.key);
          if (!st || st.epoch !== job.epoch) return;
          const translated = res?.ok && typeof res.translated === 'string' ? res.translated.trim() : '';
          if (translated) {
            st.translated[job.seq] = translated;
            st.hasAnyTranslated = true;
          } else {
            st.failed[job.seq] = true;
          }
          st.pendingCount = Math.max(0, st.pendingCount - 1);
          emitState(st);
        } catch {
          if (job.signal?.aborted || job.taskId !== activeTaskId) return;
          const st = thoughtStates.get(job.key);
          if (!st || st.epoch !== job.epoch) return;
          st.failed[job.seq] = true;
          st.pendingCount = Math.max(0, st.pendingCount - 1);
          emitState(st);
        } finally {
          inFlight = Math.max(0, inFlight - 1);
          pumpQueue();
        }
      })();
    }
  }

  function feed(taskId, thoughtId, fullText, { finalized = false, contextHint = '' } = {}) {
    if (typeof translateFn !== 'function') return;
    const tid = String(taskId || '');
    const thId = String(thoughtId || '');
    if (!tid || !thId || tid !== activeTaskId) return;
    if (controller?.signal?.aborted) return;

    const key = `${tid}:${thId}`;
    let st = thoughtStates.get(key);
    const ts = now();
    if (!st) {
      thoughtOrderSeq += 1;
      st = {
        taskId: tid,
        thoughtId: thId,
        orderSeq: thoughtOrderSeq,
        epoch: 0,
        lastFullText: '',
        consumedOffset: 0,
        lastSliceAt: ts,
        nextSeq: 0,
        raw: [],
        translated: [],
        failed: [],
        pendingCount: 0,
        hasAnyTranslated: false,
        everEmitted: false,
      };
      thoughtStates.set(key, st);
    }

    const src = String(fullText || '');
    // If ACP final text is slightly shorter than consumedOffset due to trailing trim/normalization,
    // re-anchor without wiping translations; only bump epoch and reset on genuinely different text.
    if (src.length < st.consumedOffset) {
      const trimmedSrc = src.trim();
      const prevTrimmed = String(st.lastFullText || '').trim();
      const minorTrim = Boolean(
        (prevTrimmed && prevTrimmed.startsWith(trimmedSrc))
        || (Math.abs(src.length - st.consumedOffset) <= 24
          && trimmedSrc.slice(0, 60) === prevTrimmed.slice(0, 60)),
      );
      if (minorTrim) {
        st.consumedOffset = src.length;
        st.lastFullText = src;
        return;
      }
      st.epoch += 1;
      st.consumedOffset = 0;
      st.nextSeq = 0;
      st.raw = [];
      st.translated = [];
      st.failed = [];
      st.pendingCount = 0;
      st.hasAnyTranslated = false;
    }

    st.lastFullText = src;
    const { segments, nextOffset } = extractReadySegments(src, st.consumedOffset, {
      finalized,
      msSinceLastSlice: ts - st.lastSliceAt,
    });
    if (!segments.length) return;

    st.consumedOffset = nextOffset;
    st.lastSliceAt = ts;

    let enqueuedAny = false;
    const unlimitedBudget = maxCharsPerTask <= 0;
    for (const seg of segments) {
      const seq = st.nextSeq;
      st.nextSeq += 1;
      st.raw[seq] = seg;

      if (!needsChineseTranslation(seg)) {
        st.translated[seq] = seg;
        continue;
      }
      if (!unlimitedBudget && (totalCharsSent + seg.length) > maxCharsPerTask) {
        st.failed[seq] = true;
        continue;
      }
      totalCharsSent += seg.length;
      st.pendingCount += 1;
      enqueuedAny = true;
      queue.push({
        key,
        taskId: tid,
        thoughtId: thId,
        orderSeq: st.orderSeq,
        epoch: st.epoch,
        seq,
        text: seg,
        contextHint: String(contextHint || '').slice(0, 120),
        signal: controller?.signal,
      });
    }

    if (enqueuedAny) {
      emitState(st);
      pumpQueue();
    } else if (st.hasAnyTranslated || st.everEmitted) {
      emitState(st);
    }
  }

  return {
    startTask,
    cancelTask,
    reset,
    feed,
    getStats: () => ({
      activeTaskId,
      totalCharsSent,
      inFlight,
      queued: queue.length,
    }),
  };
}

module.exports = {
  needsChineseTranslation,
  extractReadySegments,
  splitLongSegment,
  createThoughtTranslator,
};
