'use strict';
const { launchDevWorkbench } = require('./lib/project-read-body-launch.cjs');
const cases = ['normal', 'default-hidden', 'quit-during-launch', 'quit-after-metadata', 'audit-failure', 'owner-death', 'watchdog-completed', 'watchdog-idle'];
const args = process.argv.slice(2);
let selected = null;
if (args.length === 1 && args[0] === '--interactive') selected = ['interactive'];
else if (args.length === 1 && args[0] === '--probe-all') selected = cases;
else if (args.length === 2 && args[0] === '--probe' && cases.includes(args[1])) selected = [args[1]];
if (!selected) { console.log('disabled: --interactive, --probe CASE or --probe-all required; fixed owned fixture only'); process.exitCode = 2; }
else (async () => { for (const scenario of selected) { const result = await launchDevWorkbench({ scenario }); if (selected.length === 1) process.exitCode = result.exitCode; } })()
  .catch(error => { console.error(error.message); process.exitCode = 1; });
