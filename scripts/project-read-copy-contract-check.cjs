'use strict';
// Fixed metadata-only bridge check, never a reader, selector, or permission issuer.
const contract = require('../desktop/project-read-copy-contract');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  input += chunk;
  if (Buffer.byteLength(input, 'utf8') > 65536) process.exit(2);
});
process.stdin.on('end', () => {
  try {
    const request = JSON.parse(input);
    const limits = contract.freezeLimits(request.limits);
    const selected = contract.freezeFiles(request.selected, limits);
    const frozen = contract.freezeManifest(request.metadata, selected, limits);
    process.stdout.write(JSON.stringify({ digest: frozen.digest, selectedBytes: frozen.manifest.selectedBytes,
      inventoryComplete: frozen.manifest.inventoryComplete, nativeReadAuthorized: false }));
  } catch {
    process.exitCode = 2;
  }
});
