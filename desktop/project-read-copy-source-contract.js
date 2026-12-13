'use strict';
// Tiny data validator here keeps the shared launcher's old diagnostic import
// closure independent of the CA synthetic channel/snapshot implementation.
function exact(value, keys) {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))
      || Reflect.ownKeys(value).length !== keys.length) return false;
  return keys.every(key => { const d = Object.getOwnPropertyDescriptor(value, key); return d?.enumerable && Object.hasOwn(d, 'value'); });
}
const VERSION = 'r3d2b-copy-source-entry-v1';
const CASES = Object.freeze(['normal', 'close-idle', 'source-denied', 'metadata-denied', 'body-denied',
  'wrong-root', 'late-source-cancel', 'late-body-cancel', 'revision-change', 'renderer-crash', 'audit-failure']);
const ASSETS = Object.freeze(['ui/project-read-copy-source.html', 'ui/project-read-body-diagnostic.js', 'ui/project-read-owned.css']);
function expectedExit(scenario) {
  if (scenario === 'interactive') return 0;
  if (!CASES.includes(scenario)) throw Error('copy_entry_arguments_invalid');
  return scenario === 'audit-failure' ? 3 : ['source-denied', 'wrong-root'].includes(scenario) ? 1 : 0;
}
function request(args, configuration, environment = {}) {
  if (!Array.isArray(args) || args.some(a => typeof a !== 'string') ||
      ['NODE_OPTIONS', 'NODE_PATH', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_OVERRIDE_DIST_PATH'].some(k => Boolean(environment[k]))) throw Error('copy_entry_arguments_invalid');
  if (args.length === 0) return Object.freeze({ enabled: false, reason: 'explicit_mode_required', exitCode: 2 });
  const configured = configuration !== null && configuration !== undefined;
  if (args.length === 1 && args[0] === '--interactive') return Object.freeze({ enabled: configured,
    reason: configured ? 'configured' : 'reviewed_scope_not_configured', scenario: 'interactive', exitCode: configured ? 0 : 2 });
  if (args.length === 1 && args[0] === '--probe-all') return Object.freeze({ enabled: true, scenarios: CASES });
  if (args.length === 2 && args[0] === '--probe' && CASES.includes(args[1])) return Object.freeze({ enabled: true, scenarios: Object.freeze([args[1]]) });
  throw Error('copy_entry_arguments_invalid');
}
function freezeConfiguration(raw) {
  if (!exact(raw, ['maximumScope', 'codeDigest']) || !/^[a-f0-9]{64}$/.test(raw.codeDigest)) throw Error('copy_entry_configuration_invalid');
  // Deep freezing/lexical restrictions are performed by the original entry policy.
  return Object.freeze({ maximumScope: raw.maximumScope, codeDigest: raw.codeDigest });
}
function validLaunchOptions(options) {
  if (!options || typeof options !== 'object') return false;
  const keys = Object.keys(options);
  return exact(options, keys) && keys.every(key => ['scenario', 'signal', 'onStage', 'onProcesses', 'quiet'].includes(key));
}
module.exports = Object.freeze({ VERSION, CASES, ASSETS, request, expectedExit, freezeConfiguration, validLaunchOptions });
