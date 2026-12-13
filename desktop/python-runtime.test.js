'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildPythonLaunchArgs, selectPythonCandidate } = require('./python-runtime');

test('prefers an explicitly selected compatible Python', () => {
  const selected = selectPythonCandidate([
    { command: 'custom-python.exe', args: [], allowedVersions: ['3.12', '3.13'] },
    { command: 'bundled-python.exe', args: [], allowedVersions: ['3.13'] },
  ], (command) => command === 'custom-python.exe' ? '3.13.15' : '3.13.15');
  assert.deepEqual(selected, {
    command: 'custom-python.exe', args: [], version: '3.13.15', launchMode: 'script',
  });
});

test('keeps development venv on 3.12 while accepting the packaged 3.13 runtime', () => {
  const selected = selectPythonCandidate([
    { command: 'dev-venv.exe', args: [], allowedVersions: ['3.12'] },
    { command: 'runtime/python.exe', args: [], allowedVersions: ['3.13'], launchMode: 'embedded' },
  ], (command) => command === 'dev-venv.exe' ? '3.13.15' : '3.13.15');
  assert.equal(selected.command, 'runtime/python.exe');
  assert.equal(selected.launchMode, 'embedded');
});

test('skips failed, malformed, and unsupported interpreter candidates', () => {
  const selected = selectPythonCandidate([
    { command: 'missing.exe', allowedVersions: ['3.13'] },
    { command: 'bad-version.exe', allowedVersions: ['3.13'] },
    { command: 'wrong-minor.exe', allowedVersions: ['3.13'] },
  ], (command) => {
    if (command === 'missing.exe') throw new Error('not found');
    if (command === 'bad-version.exe') return 'Python 3.13.15';
    return '3.14.7';
  });
  assert.equal(selected, null);
});

test('embedded Python inserts the engine directory before running bot.py', () => {
  const args = buildPythonLaunchArgs(
    { args: [], launchMode: 'embedded' },
    'D:\\app\\resources\\engine',
    'D:\\app\\resources\\engine\\bot.py',
  );
  assert.equal(args[0], '-c');
  assert.match(args[1], /sys\.path\.insert\(0, "D:\\\\app\\\\resources\\\\engine"\)/);
  assert.match(args[1], /runpy\.run_path\("D:\\\\app\\\\resources\\\\engine\\\\bot\.py"/);
});

test('installed Python continues to run bot.py as a normal script', () => {
  assert.deepEqual(buildPythonLaunchArgs(
    { args: ['-3.12'], launchMode: 'script' }, 'engine', 'engine/bot.py',
  ), ['-3.12', 'engine/bot.py']);
});
