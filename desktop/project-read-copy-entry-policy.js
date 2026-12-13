'use strict';
// Pure main-owned entry data only. Does not boot Electron, inspect a directory,
// or issue a parent, approval, metadata scope, body grant or model permission.
const wire = require('./local-code-channel');
const { selectedRootSyntax } = require('./project-read-authority');
const { freezeSourceMaximum } = require('./project-read-source-gate');
const { VERSION: CANDIDATE } = require('./project-read-source-candidate');
const VERSION = 'r3d2-independent-copy-entry-policy-v1';
function invalid() { throw Error('copy_entry_configuration_invalid'); }
function freezeCopyEntryPolicy(options = {}) {
  const enabled = options.enabled ?? false;
  if (typeof enabled !== 'boolean') invalid();
  if (!enabled) return null;
  if (Object.getOwnPropertyDescriptor(options, 'isPackaged')?.value !== false) invalid();
  if (!wire.exact(options, ['enabled', 'isPackaged', 'projectRoot', 'maximumScope', 'deniedRoots'])
      || !selectedRootSyntax(options.projectRoot) || /[^\x20-\x7e]/.test(options.projectRoot)
      || options.projectRoot.includes('~')) invalid();
  // Preserve all supplied host exclusions and ADD the whole live project.
  // Owned probes deliberately have a different contract; no test override here.
  const reviewed = freezeSourceMaximum(options.maximumScope, options.deniedRoots);
  if (reviewed.maximumScope.candidateRevision !== CANDIDATE) invalid();
  const exclusions = [...new Set([...reviewed.deniedRoots, options.projectRoot.toLowerCase()])];
  const result = freezeSourceMaximum(reviewed.maximumScope, exclusions);
  return Object.freeze({ version: VERSION, maximumScope: result.maximumScope, deniedRoots: result.deniedRoots });
}
module.exports = Object.freeze({ VERSION, freezeCopyEntryPolicy });
