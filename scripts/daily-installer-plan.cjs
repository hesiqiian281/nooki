'use strict';
const path = require('node:path');
const crypto = require('node:crypto');

// Pins copied from the installed builder's legacy NSIS + Windows x64 7zip
// toolset declarations. This module performs no I/O, download or installation.
const MATERIALS = Object.freeze([
  Object.freeze({ name: 'nsis', file: 'nsis-3.0.4.1/nsis-3.0.4.1.7z',
    sha256: '9877df902530f96357d13a7a31ae2b9df67f48b11ffc9a1700a7c961574ec5fa' }),
  Object.freeze({ name: 'plugins', file: 'nsis-resources-3.4.1/nsis-resources-3.4.1.7z',
    sha256: '593a9a92ef958321293ac6a2ee61e64bf1bd543142a5bd6b3d310709cc924103' }),
  Object.freeze({ name: '7zip', file: '7zip@1.0.0/7zip-win-x64.tar.gz',
    sha256: 'be071f15bd6da2f78fe81c6ddef2009b0c4d8a51f36b780cb806c7e6df95e1b3' }),
]);

function verifyMaterial(bytes, name) {
  const spec = MATERIALS.find(item => item.name === name);
  if (!spec || !Buffer.isBuffer(bytes)
      || crypto.createHash('sha256').update(bytes).digest('hex') !== spec.sha256) {
    throw new Error('daily_installer_material_invalid');
  }
  return spec.sha256;
}

function installerConfig(root, output) {
  if (!path.isAbsolute(root) || !path.isAbsolute(output)
      || path.dirname(output) !== root || !/^release-daily-d7-[A-Za-z0-9]+$/.test(path.basename(output))) {
    throw new Error('independent_installer_output_required');
  }
  return {
    extends: path.join(root, 'build/daily-candidate.cjs'),
    directories: { output },
    npmRebuild: false, nodeGypRebuild: false, buildDependenciesFromSource: false,
    downloadAlternateFFmpeg: false, toolsets: { nsis: '0.0.0' },
    win: { signExecutable: false }, publish: null,
  };
}

module.exports = { MATERIALS, verifyMaterial, installerConfig };
