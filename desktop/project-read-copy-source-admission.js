'use strict';
const fs = require('node:fs'), path = require('node:path');
const { CASES } = require('./project-read-copy-source-contract');
const ROOT = path.resolve(__dirname, '..'), receipts = new WeakMap();
let attempted = false;
function identity(file) {
  const st = fs.lstatSync(file, { bigint: true });
  if (!st.isDirectory() || st.isSymbolicLink() || fs.realpathSync(file) !== file) throw Error('copy_stage_invalid');
  return `${st.dev}:${st.ino}`;
}
function prepare(args, app, environment) {
  if (attempted || app?.isPackaged !== false || app.isReady() !== false) throw Error('copy_admission_invalid');
  attempted = true;
  if (!Array.isArray(args) || args.length !== 5 || args[0] !== '--copy-source-entry' || args[1] !== '--case'
      || ![...CASES, 'interactive'].includes(args[2]) || args[3] !== '--stage'
      || ['NODE_OPTIONS', 'NODE_PATH', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_OVERRIDE_DIST_PATH'].some(k => Boolean(environment[k]))) throw Error('copy_entry_arguments_invalid');
  const base = path.join(ROOT, '.runtime-cache'), stage = path.resolve(args[4]);
  if (path.dirname(stage) !== base || !/^project-read-copy-source-[A-Za-z0-9]+$/.test(path.basename(stage))) throw Error('copy_stage_invalid');
  identity(base);
  const dirs = { userData: path.join(stage, 'profile'), sessionData: path.join(stage, 'session'), crashDumps: path.join(stage, 'crash'), logs: path.join(stage, 'logs') };
  const temp = path.join(stage, 'temp');
  if (environment.TEMP !== temp || environment.TMP !== temp) throw Error('copy_temporary_environment_invalid');
  const identities = new Map([stage, temp, ...Object.values(dirs)].map(p => [p, identity(p)]));
  for (const dir of Object.values(dirs)) if (fs.readdirSync(dir).length) throw Error('copy_stage_reused');
  fs.writeFileSync(path.join(stage, 'source-entry-claim.json'), JSON.stringify({ version: 1, pid: process.pid }), { flag: 'wx' });
  for (const [key, value] of Object.entries(dirs)) {
    if (app.isReady() !== false) throw Error('copy_late_admission');
    if (key === 'logs') app.setAppLogsPath(value); else app.setPath(key, value);
    if (app.getPath(key) !== value) throw Error('copy_profile_bind_failed');
  }
  const receipt = Object.freeze({}); receipts.set(receipt, { app, stage, scenario: args[2], dirs, identities }); return receipt;
}
function verify(receipt, app) {
  const row = receipts.get(receipt);
  if (!row || row.app !== app || app.isPackaged !== false) throw Error('copy_receipt_invalid');
  for (const [file, expected] of row.identities) if (identity(file) !== expected) throw Error('copy_stage_changed');
  for (const [key, file] of Object.entries(row.dirs)) if (app.getPath(key) !== file) throw Error('copy_profile_changed');
  return Object.freeze({ stage: row.stage, scenario: row.scenario });
}
module.exports = Object.freeze({ prepare, verify });
