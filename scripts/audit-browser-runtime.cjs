'use strict';
// Read-only, explicit artifact directory + independently reviewed manifest.
// No manifest generation, download, extraction, SDK require or browser launch.
const { inspectBrowserRuntime } = require('../desktop/computer-web-runtime');
async function main(args) {
  if (args.length !== 3) {
    process.stderr.write('Usage: node scripts/audit-browser-runtime.cjs ARTIFACT_ROOT REVIEWED_MANIFEST SHA256\n');
    return 2;
  }
  const result = await inspectBrowserRuntime({ root: args[0], manifestPath: args[1], reviewedManifestSha256: args[2] });
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  return result.status === 'inventory_verified' ? 0 : 1;
}
if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; }, () => { process.exitCode = 1; });
module.exports = { main };
