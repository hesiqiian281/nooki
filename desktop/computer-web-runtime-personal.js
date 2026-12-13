'use strict';
// User-approved personal source testing only. Never a distribution approval.
const path = require('node:path'), fs = require('node:fs/promises'), crypto = require('node:crypto');
const { inspectBrowserRuntime, LIMITS } = require('./computer-web-runtime');
const { inspectLocalEdge } = require('./computer-web-runtime-loader');
const FLAG = '--personal-web-runtime-test';
const EDGE_FLAG = '--personal-web-edge-test';
const BACKGROUND_FLAG = '--personal-web-background-test';
const STAGE = 'browser-runtime-r3e2-d0e2da1e0ef34fd0b644c81367121e2c';
const MANIFEST_SHA256 = 'dd404fb3871788988b4ddf9bd780d2610e20cd4728af3e241be74d65ff262259';
const SDK_NOTICES = Object.freeze(['sdk/package/LICENSE', 'sdk/package/NOTICE', 'sdk/package/ThirdPartyNotices.txt',
  'sdk/package/lib/utilsBundle.js.LICENSE', 'sdk/package/lib/serverRegistry.js.LICENSE', 'sdk/package/lib/webp_codec.LICENSE']);
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function fixedPersonalBaseline(browser = 'chromium') {
  if (!['chromium', 'edge'].includes(browser)) throw Error('invalid_personal_browser');
  const stage = path.resolve(__dirname, '..', '.runtime-cache', STAGE);
  return Object.freeze({ root: path.join(stage, 'artifact'), manifestPath: path.join(stage, 'manifest.candidate.json'),
    reviewedManifestSha256: MANIFEST_SHA256, usage: 'personal-test', distributionApproved: false,
    ...(browser === 'edge' ? { browser: 'edge' } : {}) });
}
function personalWebRuntimeConfiguration({ isPackaged, args, environment } = {}) {
  // Exact source-only switch AND dedicated isolated profile; env alone cannot opt in.
  if (isPackaged === false && Array.isArray(args) && args.filter(value => value === FLAG).length === 1
    && args.filter(value => value === EDGE_FLAG).length <= 1
    && args.filter(value => value === BACKGROUND_FLAG).length <= 1
    && environment?.WHALE_ISOLATED_TEST_PROFILE === '1' && environment?.WHALE_ISOLATED_TEST_VARIANT === 'personal-web') {
    return Object.freeze({ baseline: fixedPersonalBaseline(args.includes(EDGE_FLAG) ? 'edge' : 'chromium'), mode: 'personal-test',
      ...(args.includes(BACKGROUND_FLAG) ? { browserVisibility: 'background' } : {}) });
  }
  return Object.freeze({ baseline: null, mode: 'production' });
}
async function inspectPersonalWebRuntime(baseline = fixedPersonalBaseline(), { inspectEdge = inspectLocalEdge } = {}) {
  // Preflight does not import/execute the SDK, download, or grant a web task.
  try {
    const handle = await fs.open(baseline.manifestPath, 'r'); let bytes;
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size < 1 || stat.size > LIMITS.manifestBytes) throw Error('manifest_limit');
      const buffer = Buffer.alloc(stat.size + 1); let count = 0;
      while (count < buffer.length) {
        const part = await handle.read(buffer, count, buffer.length - count, null);
        if (!part.bytesRead) break; count += part.bytesRead;
      }
      if (count !== stat.size) throw Error('manifest_changed'); bytes = buffer.subarray(0, count);
    } finally { await handle.close(); }
    if (sha(bytes) !== baseline.reviewedManifestSha256) throw Error('manifest_unreviewed');
    const manifest = JSON.parse(bytes.toString('utf8'));
    if (!SDK_NOTICES.every(name => manifest.files?.some(row => row.path === name))
      || !manifest.files?.some(row => row.path === 'chromium/chrome-win64/ABOUT')) throw Error('notices_missing');
    const inventory = await inspectBrowserRuntime(baseline);
    if (inventory.status !== 'inventory_verified') return inventory;
    if (baseline.browser === 'edge' && (await inspectEdge())?.status !== 'installed_edge_present') {
      return Object.freeze({ status: 'rejected', reason: 'installed_edge_unavailable', available: false });
    }
    return Object.freeze({ status: 'personal_runtime_inventory_verified', available: false, launchAuthorized: false,
      distributionApproved: false, product: baseline.browser === 'edge' ? 'Installed Microsoft Edge' : 'Google Chrome for Testing',
      manifestSha256: inventory.manifestSha256,
      files: inventory.files, bytes: inventory.bytes, sdkNoticeFiles: SDK_NOTICES,
      browserCreditsExported: false,
      boundary: 'Local technical inventory only; source launcher and live task consents still required. No browser redistribution approval.' });
  } catch { return Object.freeze({ status: 'rejected', reason: 'personal_runtime_preflight_failed', available: false }); }
}
module.exports = { FLAG, EDGE_FLAG, BACKGROUND_FLAG, SDK_NOTICES, fixedPersonalBaseline, personalWebRuntimeConfiguration, inspectPersonalWebRuntime };
