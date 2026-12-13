'use strict';
// Host-private, opt-in driver. Main reaches it through a private binding, never IPC.
// Inventory approval is distinct from a live task grant and distribution review.
const path = require('node:path');
const fs = require('node:fs/promises');
const { PIN, inspectBrowserRuntime } = require('./computer-web-runtime');
const ARGS = Object.freeze(['--disable-background-networking', '--disable-component-update',
  '--disable-sync', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp']);
// Installed system Edge only. No caller path, channel discovery, download,
// existing user profile, browser attachment or CDP endpoint is accepted.
const EDGE_PATHS = Object.freeze(['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe']);
async function inspectLocalEdge({ filesystem = fs } = {}) {
  for (const executablePath of EDGE_PATHS) {
    try {
      const stat = await filesystem.lstat(executablePath), real = await filesystem.realpath(executablePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1
          || path.win32.normalize(real).toLowerCase() !== executablePath.toLowerCase()) continue;
      return Object.freeze({ status: 'installed_edge_present', executablePath, available: false });
    } catch { /* try the other fixed system location, not another browser */ }
  }
  return Object.freeze({ status: 'rejected', reason: 'installed_edge_unavailable', available: false });
}
function denied(reason) { throw Object.assign(Error(reason), { code: reason }); }
function safeSdkEnvironment(env) {
  // SDK import uses process.env; reject instead of mutating the app environment.
  return !Object.entries(env).some(([key, value]) => value &&
    /^(?:PW|PLAYWRIGHT_|DEBUG$|NODE_OPTIONS$|NODE_PATH$|ELECTRON_RUN_AS_NODE$)/i.test(key));
}
function browserEnvironment(env) {
  const result = {};
  for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP']) {
    const found = Object.keys(env).find(name => name.toLowerCase() === key.toLowerCase());
    if (found && typeof env[found] === 'string') result[key] = env[found];
  }
  if (result.SystemRoot) result.PATH = path.join(result.SystemRoot, 'System32');
  return result;
}
function launchOptions(value, browserVisibility = 'visible') {
  return value && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).sort().join('|') === 'args|chromiumSandbox|headless|timeout' &&
    ['visible', 'background'].includes(browserVisibility) && value.headless === (browserVisibility === 'background') && value.chromiumSandbox === true &&
    Number.isSafeInteger(value.timeout) && value.timeout >= 1 && value.timeout <= 15000 &&
    Array.isArray(value.args) && value.args.length === ARGS.length &&
    value.args.every((arg, i) => arg === ARGS[i]);
}
function createReviewedRuntimeDriver({ root, manifestPath, reviewedManifestSha256,
  authorized = () => false, environment = process.env, load = require,
  inspect = inspectBrowserRuntime, browser = 'chromium', inspectEdge = inspectLocalEdge,
  browserVisibility = 'visible' } = {}) {
  let occupied = false, disposed = false, healthy = true, launches = 0, closeActive = null;
  let chromium = null;
  const live = () => {
    try { return !disposed && healthy && authorized() === true; }
    catch { return false; } // A broken grant reader must not strand a late browser.
  };
  function diagnostics() {
    return Object.freeze({ available: false, reason: disposed ? 'exiting' : !healthy ? 'cleanup_failed'
      : occupied ? 'busy' : launches >= 8 ? 'profile_limit' : 'requires_live_authorization',
    occupied, launches, productionEnabled: false });
  }
  async function launch(options) {
    if (!['chromium', 'edge'].includes(browser)) denied('runtime_browser_selection_rejected');
    if (!launchOptions(options, browserVisibility)) denied('runtime_launch_options_rejected');
    if (!live()) denied('runtime_launch_unauthorized');
    if (occupied || launches >= 8) denied(occupied ? 'runtime_busy' : 'runtime_profile_limit');
    const timeout = options.timeout; // Snapshot before async inspection; caller cannot extend it later.
    occupied = true;
    let native = null, attempted = false;
    try {
      if (!safeSdkEnvironment(environment)) denied('runtime_sdk_environment_rejected');
      // Rehash the complete reviewed tree BEFORE every launch, not once at boot.
      const report = await inspect({ root, manifestPath, reviewedManifestSha256 });
      if (report.status !== 'inventory_verified' || report.manifestSha256 !== reviewedManifestSha256) {
        denied(report.reason || 'runtime_inventory_rejected');
      }
      if (!live()) denied('runtime_launch_unauthorized');
      let executablePath = path.join(root, ...PIN.executable.split('/'));
      if (browser === 'edge') {
        const edge = await inspectEdge();
        if (edge?.status !== 'installed_edge_present' || !EDGE_PATHS.includes(edge.executablePath)) denied('runtime_edge_unavailable');
        executablePath = edge.executablePath;
        if (!live()) denied('runtime_launch_unauthorized');
      }
      if (!chromium) {
        let sdk;
        try { sdk = load(path.join(root, 'sdk', 'package', 'index.js')); }
        catch { healthy = false; denied('runtime_sdk_load_failed'); }
        if (!sdk?.chromium || typeof sdk.chromium.launch !== 'function') {
          healthy = false; denied('runtime_sdk_shape_rejected');
        }
        chromium = sdk.chromium;
      }
      if (!live() || !safeSdkEnvironment(environment)) denied('runtime_launch_unauthorized');
      launches++;
      attempted = true;
      native = await chromium.launch({ headless: browserVisibility === 'background', chromiumSandbox: true, timeout,
        args: [...ARGS], executablePath,
        env: browserEnvironment(environment), handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
      let closing = null;
      const close = () => {
        if (closing) return closing;
        closing = Promise.resolve().then(() => native.close()).then(() => { occupied = false; },
          () => { healthy = false; denied('runtime_cleanup_failed'); });
        // Remain occupied until the actual native close settles; never reuse on timeout.
        return closing;
      };
      closeActive = close;
      if (!live()) { await close(); denied('runtime_launch_unauthorized'); }
      // Native handles stay inside trusted host code; no connect/CDP/launch API escapes.
      return Object.freeze({ on: (name, fn) => {
        if (name !== 'disconnected') denied('runtime_browser_event_rejected');
        native.on(name, fn);
      }, newContext: options => {
        if (!live() || closing) denied('runtime_launch_unauthorized');
        return native.newContext(options);
      }, close });
    } catch (error) {
      if (!native && attempted) healthy = false; // Unknown native cleanup: no automatic retry/reuse.
      else if (!native) occupied = false;
      throw error;
    }
  }
  return Object.freeze({ launch, diagnostics, dispose: async () => {
    disposed = true;
    if (closeActive) await closeActive();
    return Object.freeze({ ok: !occupied && healthy });
  } });
}
module.exports = { ARGS, EDGE_PATHS, inspectLocalEdge, launchOptions, safeSdkEnvironment, browserEnvironment, createReviewedRuntimeDriver };
