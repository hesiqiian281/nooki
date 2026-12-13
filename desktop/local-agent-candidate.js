'use strict';
// Deliberately not imported by main/preload. Even dependency loading is opt-in.
function createLocalAgentCandidate(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('candidate_options_invalid');
  if (options.enabled !== true) {
    if (Object.keys(options).some(key => key !== 'enabled') || (options.enabled !== undefined && options.enabled !== false)) {
      throw new TypeError('candidate_options_invalid');
    }
    return Object.freeze({ enabled: false, code: 'disabled', capabilities: Object.freeze([]) });
  }
  if (Object.keys(options).sort().join(',') !== 'enabled,host') throw new TypeError('candidate_options_invalid');
  return require('./local-agent-runtime/index').createCandidate(options.host);
}
module.exports = { createLocalAgentCandidate };
