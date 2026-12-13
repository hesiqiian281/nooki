'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { scanImports, auditFixtureImports } = require('../scripts/lib/local-task-fixture-import-audit.cjs');
const ROOT = path.resolve(__dirname, '..');
const policy = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/fixtures/local-task-fixture-import-edges.json'), 'utf8'));
const sources = () => Object.fromEntries(Object.keys(policy.imports).map(file => [file, fs.readFileSync(path.join(ROOT, file), 'utf8')]));
test('C2-3A current diagnostic import closure exactly matches every allowed source and builtin edge', () => {
  const result = auditFixtureImports(sources(), policy); assert.deepEqual(result.violations, []); assert(result.passed);
  assert.equal(result.modules.length, 29); assert(result.edges.some(row => row.to === 'engine/core/local_task_contract.json'));
  assert(result.modules.includes('desktop/daily-preview.js'));
  for(const file of ['desktop/project-read-workbench.js','desktop/project-read-workbench-admission.js','desktop/project-read-r3-probe-contract.js'])assert(result.modules.includes(file));
  for(const file of ['desktop/project-read-copy-source-contract.js','desktop/project-read-copy-source-config.js','desktop/project-read-copy-source-integrity.js'])assert(result.modules.includes(file));
  assert(!result.modules.includes('desktop/local-code-channel.js')); assert(!result.modules.includes('desktop/local-code-snapshot.js'));
  // Ordinary startup and the already-approved daily source branch each delegate
  // to main; neither diagnostic branch gains a main edge.
  const mainEdges = result.edges.filter(row => row.boundary);
  assert.equal(mainEdges.length, 2);
  assert(mainEdges.every(row => row.from === 'desktop/source-launch.js' && row.to === 'desktop/main.js'));
});

test('daily preparation stays in the exact closure and cannot gain a hidden network edge', () => {
  const current = sources();
  current['desktop/daily-preview.js'] += "\nfunction unused(){require('node:https');}\n";
  const result = auditFixtureImports(current, policy);
  assert.equal(result.passed, false);
  assert(result.violations.some(row => row.file === 'desktop/daily-preview.js' && row.code === 'import_set_changed'));
});
test('C2-3A added network/process/Electron/Agent edges fail even in an uncalled lazy branch', () => {
  const file = 'scripts/lib/local-task-fixture-ui-host.contract.js';
  for (const spec of ['node:http', 'node:child_process', 'electron', '../../desktop/main', '../../desktop/tool-dispatcher']) {
    const input = sources(); input[file] += `\nfunction neverCalled(){return require('${spec}');}\n`;
    const result = auditFixtureImports(input, policy); assert(!result.passed); assert(result.violations.some(row => row.code === 'import_set_changed'));
  }
});
test('C2-3A indirect or dynamic loaders and test factory imports cannot hide behind allowed edges', () => {
  for (const code of ["const loader=require; loader('node:fs');", "require('node:'+'fs');", "module.require('node:fs');",
    "globalThis['require']('node:fs');", "require(name);", "import('node:fs');", "eval('secret')", "new Function('return secret')",
    "const {createFixtureUiHostForTest}=require('./local-task-fixture-ui-host.contract');",
    "const host=require('./local-task-fixture-ui-host.contract');host.createFixtureUiHostForTest({});",
    "const host=require('./local-task-fixture-ui-host.contract');host[key]({});"]) {
    assert(scanImports(code).violations.length > 0, code);
  }
});
test('C2-3A comments/string mentions do not create edges, and an allowed literal import is accepted', () => {
  const result = scanImports("// require('node:http')\nconst note=\"require('node:net')\";const fs=require('node:fs');fs.statSync('x');");
  assert.deepEqual(result.violations, []); assert.deepEqual(result.imports.map(row => row.specifier), ['node:fs']);
});
test('C2-3A indirect dependency mutation, removed edges, missing sources and bad syntax fail closed', () => {
  const cases = [
    input => { input['desktop/local-task-handlers.contract.js'] += "\nrequire('node:child_process');"; },
    input => { input['desktop/local-task-handlers.contract.js'] = "module.exports={};"; },
    input => { delete input['desktop/local-task-audit.js']; },
    input => { input['scripts/lib/local-task-fixture-launch.contract.js'] = '('; },
    input => { input['engine/core/local_task_contract.json'] = '{'; },
  ];
  for (const alter of cases) { const input = sources(); alter(input); assert.equal(auditFixtureImports(input, policy).passed, false); }
});

test('R3-C workbench branch remains exact per-file edges, with no network, Agent or dynamic loader expansion',()=>{
  for(const file of ['desktop/project-read-workbench.js','desktop/project-read-workbench-admission.js','desktop/project-read-r3-probe-contract.js','scripts/lib/project-read-body-launch.cjs',
    'desktop/project-read-copy-source-contract.js','desktop/project-read-copy-source-config.js','desktop/project-read-copy-source-integrity.js']){
    for(const code of ["require('node:http');","require('./main');","require(dynamicName);"]){
      const input=sources();input[file]+='\n'+code;assert.equal(auditFixtureImports(input,policy).passed,false,file+':'+code);
    }
  }
});
test('C2-3B production bridge is exact and original business main retains its separate startup responsibilities', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')); assert.equal(pkg.main, 'desktop/source-launch.js');
  const actual = auditFixtureImports(sources(), policy); assert(actual.passed);
  assert.equal(actual.edges.filter(row => row.to === 'scripts/lib/local-task-fixture-ui-host.contract.js' && row.from.startsWith('desktop/')).length, 1);
  assert.equal(actual.edges.filter(row => row.to === 'scripts/lib/local-task-fixture-ui-ipc.contract.js' && row.from.startsWith('desktop/')).length, 1);
  const main = fs.readFileSync(path.join(ROOT, 'desktop/main.js'), 'utf8'); assert(!main.includes('local-task-fixture'));
  assert(main.indexOf("require('./data-location')") < main.indexOf('app.requestSingleInstanceLock()'));
  assert(main.includes('recoverInterruptedDataMigration(')); assert(main.includes('void runDesktopApprovalPump()')); assert(main.includes('void runDesktopToolPump()'));
});
