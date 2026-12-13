'use strict';
const { STAGES, ENTRY_STAGES } = require('./computer-task-telemetry');
// Read-only counters. Do not retain any screenshots, task identities, titles,
// executable paths, text or process handles in the diagnostics snapshot.
const FIELDS = Object.freeze({
  watcher: ['activeWatchers', 'pendingChildren', 'bufferedBytes', 'peakBufferedBytes', 'packets', 'failures'],
  overlay: ['windows', 'watchers', 'timers', 'suspended', 'publishedFrames', 'skippedFrames'],
  preview: ['frames', 'timers', 'retainedDataUrlChars'],
  browser: ['activeViews', 'windows', 'cleaning', 'pendingNativeCleanup', 'profiles'],
  browserPreview: ['retainedPreviews', 'retainedBytes'],
  resourceHost: ['activeHosts', 'pendingChildren', 'bufferedBytes'],
  mainMemory: ['rss', 'heapTotal', 'heapUsed', 'external', 'arrayBuffers'],
  taskTiming: ['activeRuns', 'elapsedMs', 'outcomeCode', 'failedStageCode', 'pendingStages', 'timingClamped',
    ...STAGES, ...STAGES.map(key => `${key}Calls`)],
  entryTiming: ['activeRuns', 'elapsedMs', 'outcomeCode', 'failedStageCode', 'pendingStages', 'timingClamped',
    ...ENTRY_STAGES, ...ENTRY_STAGES.map(key => `${key}Calls`)],
});
function computerRuntimeResourceSnapshot(raw = {}) {
  const output = {};
  for (const [section, fields] of Object.entries(FIELDS)) {
    output[section] = Object.freeze(Object.fromEntries(fields.map(key => [key,
      Number.isSafeInteger(raw?.[section]?.[key]) && raw[section][key] >= 0 ? raw[section][key] : null])));
  }
  return Object.freeze(output);
}
module.exports = { computerRuntimeResourceSnapshot };
