'use strict';
// Main supplies known path strings. No environment probing, stat or enumeration.
const path = require('node:path').win32, wire = require('./local-code-channel');
const { selectedRootSyntax } = require('./project-read-authority');
function freezeSourceProtection(options = {}) {
  const enabled = options.enabled ?? false;
  if (typeof enabled !== 'boolean') throw Error('source_policy_invalid');
  if (!enabled) return null;
  if (!wire.exact(options, ['enabled', 'projectRoot', 'homeRoot', 'systemRoot', 'profileRoots'])
      || ![options.projectRoot, options.homeRoot, options.systemRoot].every(p => selectedRootSyntax(p))
      || !Array.isArray(options.profileRoots) || options.profileRoots.length > 4
      || Reflect.ownKeys(options.profileRoots).length !== options.profileRoots.length + 1) throw Error('source_policy_invalid');
  const profiles = [];
  for (let i = 0; i < options.profileRoots.length; i++) {
    const d = Object.getOwnPropertyDescriptor(options.profileRoots, String(i));
    if (!d?.enumerable || !Object.hasOwn(d, 'value') || !selectedRootSyntax(d.value)) throw Error('source_policy_invalid');
    profiles.push(d.value);
  }
  const systemDrive = options.systemRoot.slice(0, 3);
  const roots = [options.homeRoot, options.systemRoot, ...profiles,
    ...['ProgramData', 'Program Files', 'Program Files (x86)'].map(p => path.join(systemDrive, p)),
    ...['.git', '.env', 'package.json', 'desktop', 'engine', 'ui', 'scripts', 'node_modules', '.runtime-cache',
      'release', 'dist', 'data', 'logs'].map(p => path.join(options.projectRoot, p))];
  // Includes a protected descendant of the live project root, so selecting that
  // root itself is denied; the separately generated owned-copy subtree remains usable.
  return Object.freeze([...new Set(roots.map(p => p.toLowerCase()))]);
}
module.exports = Object.freeze({ freezeSourceProtection });
