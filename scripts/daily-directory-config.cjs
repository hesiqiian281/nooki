'use strict';
const path = require('node:path');

// Pass the overlay as the config FILE, not as a second copy of package.build.
// electron-builder deep-merges extraResources arrays and otherwise copies every
// resource twice concurrently. This unsigned directory review keeps PE editing.
function directoryConfig(root, output) {
  if (!path.isAbsolute(root) || !path.isAbsolute(output)
      || path.dirname(output) !== root || !/^release-daily-d6-[A-Za-z0-9]+$/.test(path.basename(output))) {
    throw new Error('independent_directory_output_required');
  }
  return {
    extends: path.join(root, 'build/daily-candidate.cjs'),
    directories: { output },
    npmRebuild: false,
    nodeGypRebuild: false,
    buildDependenciesFromSource: false,
    downloadAlternateFFmpeg: false,
    win: { signExecutable: false },
    publish: null,
  };
}

function buildCompleted(result, receipt) {
  return result.status === 0 && !result.signal && !result.error
    && receipt?.completed === true && receipt?.unsigned === true;
}

module.exports = { directoryConfig, buildCompleted };
