'use strict';

function selectPythonCandidate(candidates, readVersion) {
  for (const candidate of candidates || []) {
    const command = String(candidate?.command || '').trim();
    if (!command) continue;
    let version = '';
    try {
      version = String(readVersion(command, candidate.args || []) || '').trim();
    } catch {
      continue;
    }
    const match = /^(\d+)\.(\d+)(?:\.\d+)?$/.exec(version);
    if (!match) continue;
    const minor = `${match[1]}.${match[2]}`;
    if (!(candidate.allowedVersions || []).includes(minor)) continue;
    return {
      command,
      args: [...(candidate.args || [])],
      version,
      launchMode: candidate.launchMode || 'script',
    };
  }
  return null;
}

function buildPythonLaunchArgs(candidate, engineDir, botFile) {
  if (candidate?.launchMode !== 'embedded') return [...(candidate?.args || []), botFile];
  const bootstrap = [
    'import runpy, sys',
    `sys.path.insert(0, ${JSON.stringify(engineDir)})`,
    `runpy.run_path(${JSON.stringify(botFile)}, run_name="__main__")`,
  ].join('; ');
  return [...(candidate.args || []), '-c', bootstrap];
}

module.exports = { buildPythonLaunchArgs, selectPythonCandidate };
