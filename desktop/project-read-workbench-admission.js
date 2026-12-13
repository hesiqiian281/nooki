'use strict';
const path = require('node:path'), fs = require('node:fs');
const ROOT = path.resolve(__dirname, '..'), receipts = new WeakMap();
const CASES = Object.freeze(['interactive', 'normal', 'default-hidden', 'quit-during-launch', 'quit-after-metadata', 'audit-failure', 'owner-death', 'watchdog-completed', 'watchdog-idle']);
let attempted = false;
function identity(file) {
  const st = fs.lstatSync(file, { bigint: true });
  if (!st.isDirectory() || st.isSymbolicLink() || fs.realpathSync(file) !== file) throw Error('stage_invalid');
  return `${st.dev}:${st.ino}`;
}
function prepareWorkbench(args, app, environment = process.env) {
  if (attempted || app?.isPackaged !== false || app.isReady() !== false) throw Error('admission_invalid');
  attempted = true;
  if (!Array.isArray(args) || args.length !== 7 || args[0] !== '--dev' || args[1] !== '--dev-project-read-owned'
    || args[2] !== '--dev-project-read-workbench' || args[3] !== '--stage' || args[5] !== '--case' || !CASES.includes(args[6])) throw Error('arguments_invalid');
  const stage = path.resolve(args[4]), base = path.join(ROOT, '.runtime-cache'); identity(base);
  if (path.dirname(stage) !== base || !/^project-read-workbench-[A-Za-z0-9]+$/.test(path.basename(stage))) throw Error('stage_invalid');
  const dirs = { userData: path.join(stage, 'profile'), sessionData: path.join(stage, 'session'), crashDumps: path.join(stage, 'crash'), logs: path.join(stage, 'logs') };
  const temp = path.join(stage, 'temp');
  if (environment.TEMP !== temp || environment.TMP !== temp) throw Error('temporary_environment_invalid');
  const identities = new Map([stage, temp, ...Object.values(dirs)].map(p => [p, identity(p)]));
  for (const p of Object.values(dirs)) if (fs.readdirSync(p).length !== 0) throw Error('stage_reused');
  fs.writeFileSync(path.join(stage, 'workbench-claim.json'), JSON.stringify({ pid: process.pid, version: 1 }), { flag: 'wx' });
  for (const [key, p] of Object.entries(dirs)) {
    if (app.isReady() !== false) throw Error('late_admission');
    if (key === 'logs') app.setAppLogsPath(p); else app.setPath(key, p);
    if (app.getPath(key) !== p) throw Error('profile_bind_failed');
  }
  const receipt = Object.freeze({}); receipts.set(receipt, { app, stage, scenario: args[6], dirs, identities });
  return receipt;
}
function verifyWorkbench(receipt, app) {
  const row = receipts.get(receipt);
  if (!row || row.app !== app || app.isPackaged !== false) throw Error('receipt_invalid');
  for (const [p, id] of row.identities) if (identity(p) !== id) throw Error('stage_changed');
  for (const [key, p] of Object.entries(row.dirs)) if (app.getPath(key) !== p) throw Error('profile_changed');
  return Object.freeze({ stage: row.stage, scenario: row.scenario });
}
module.exports = { prepareWorkbench, verifyWorkbench, CASES };
