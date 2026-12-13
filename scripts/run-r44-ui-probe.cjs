'use strict';
// Existing hidden Electron launcher; this does not start the packaged workbench.
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module');
const original = path.join(__dirname, 'run-r32-ui-probe.cjs');
const source = fs.readFileSync(original, 'utf8').replaceAll('probe-r32-chat.cjs', 'probe-r44-ui.cjs')
  .replaceAll('r32-chat-repairs-20261112', 'r44-shared-services-20261114')
  .replace("['--baseline', '--sealed']", "['--sealed', '--label-only']");
const compiled = new Module(original, module); compiled.filename = original; compiled.paths = module.paths; compiled._compile(source, original);
