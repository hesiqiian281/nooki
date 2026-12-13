'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DESKTOP = __dirname;
const CONTRACTS = ['computer-draft-transaction', 'computer-task-router', 'local-task-scope', 'local-task-handlers',
  'local-task-host-read'];

test('the contract modules keep the .contract.js suffix so production code cannot mistake them', () => {
  for (const name of CONTRACTS) {
    assert.equal(fs.existsSync(path.join(DESKTOP, name + '.contract.js')), true, name + '.contract.js missing');
    assert.equal(fs.existsSync(path.join(DESKTOP, name + '.js')), false, name + '.js still sits among production modules');
  }
});

test('no production desktop module requires a contract module', () => {
  const offenders = [];
  for (const file of fs.readdirSync(DESKTOP)) {
    if (!file.endsWith('.js') || file.endsWith('.test.js') || file.endsWith('.contract.js')) continue;
    const source = fs.readFileSync(path.join(DESKTOP, file), 'utf8');
    for (const name of CONTRACTS) {
      const plain = "require('./" + name + "')";
      const suffixed = "require('./" + name + ".contract')";
      if (source.includes(plain) || source.includes(suffixed)) offenders.push(file + ' -> ' + name);
    }
  }
  assert.deepEqual(offenders, []);
});

test('contract modules stay out of the shipped entry points and the preload allowlist', () => {
  for (const file of ['main.js', 'preload.js', 'tool-dispatcher.js']) {
    const source = fs.readFileSync(path.join(DESKTOP, file), 'utf8');
    for (const name of CONTRACTS) assert.equal(source.includes(name), false, file + ' mentions ' + name);
  }
});

test('the python tool broker never references the local-task contract', () => {
  const source = fs.readFileSync(path.join(DESKTOP, '..', 'engine', 'core', 'desktop_tool_broker.py'), 'utf8');
  for (const name of ['local_task_protocol', 'LocalTaskScope', 'local_task_contract']) {
    assert.equal(source.includes(name), false, 'desktop_tool_broker.py mentions ' + name);
  }
});
