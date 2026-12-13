'use strict';
// Fixed local preflight only; no SDK loading/browser process/network/output file.
const { inspectPersonalWebRuntime, fixedPersonalBaseline } = require('../desktop/computer-web-runtime-personal');
async function main(args) {
  if (args.length && (args.length !== 1 || args[0] !== '--edge')) {
    process.stderr.write('Usage: node scripts/check-personal-web-runtime.cjs [--edge]\n'); return 2;
  }
  const result = await inspectPersonalWebRuntime(fixedPersonalBaseline(args.length ? 'edge' : 'chromium'));
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  return result.status === 'personal_runtime_inventory_verified' ? 0 : 1;
}
if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; }, () => { process.exitCode = 1; });
module.exports = { main };
