'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { scanImports } = require('../scripts/lib/local-task-fixture-import-audit.cjs');
const root = path.resolve(__dirname, '..');
const edges = {
  'local-task-agent-policy.contract.js': [],
  'local-task-agent-audit.contract.js': ['node:fs', 'node:os', 'node:path', './local-task-agent-policy.contract'],
  'local-task-parent-binding.contract.js': ['node:crypto', 'node:perf_hooks', './local-task-agent-audit.contract', './local-task-agent-policy.contract'],
  'local-task-agent-call.contract.js': ['node:crypto', '../../desktop/local-task-scope.contract', '../../desktop/local-task-host-read.contract', './local-task-parent-binding.contract', './local-task-agent-policy.contract'],
};
test('C3-1 exact standalone imports contain no model, network, child process or new implementation loader', () => {
  for (const [file, expected] of Object.entries(edges)) {
    const source = fs.readFileSync(path.join(root, 'scripts/lib', file), 'utf8');
    const scan = scanImports(source); assert.deepEqual(scan.violations, []);
    assert.deepEqual(scan.imports.map(x => x.specifier).sort(), expected.slice().sort(), file);
    assert(!source.includes('createFixtureCaller'));
  }
});
test('C3-1 modules remain absent from every production desktop module and real Python bridge', () => {
  const sources = fs.readdirSync(__dirname).filter(f => f.endsWith('.js') && !f.endsWith('.test.js')).map(f => 'desktop/' + f)
    .concat(['engine/core/desktop_tool_broker.py', 'engine/plugins/desktop_app.py', 'engine/core/computer_assist_agent.py']);
  for (const file of sources) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    for (const marker of [...Object.keys(edges).map(f => f.replace(/\.js$/, '')), 'local_agent_protocol', 'local-agent-bridge-v1'])
      assert.equal(source.includes(marker), false, file + ' imports ' + marker);
  }
});
test('C3-1 a production parent producer and bridge advertisement remain absent', () => {
  const parent = require('../scripts/lib/local-task-parent-binding.contract');
  assert.equal(typeof parent.createLocalParentBindingForTest, 'function');
  assert.equal(Object.hasOwn(parent, 'createLocalParentBinding'), false);
  const registry = require('./local-task-tool-registry');
  assert(!JSON.stringify(registry).includes('local-agent-bridge-v1'));
});
