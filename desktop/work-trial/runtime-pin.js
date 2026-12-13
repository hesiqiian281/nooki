'use strict';
const fs = require('node:fs'), path = require('node:path');
const { sha } = require('./resources');
const names = ['cordis', 'cordis-plugin-timer', 'dsh-llm', 'dsh-session-projection', 'dsh-session',
  'dsh-agent', 'dsh-system-prompt', 'dsh-tools', 'dsh-session-persistence-jsonl', 'dsh-agent-loop', 'dsh-acp', 'dsh-user-approval'];
function capture(installed) {
  const files = ['package.json', ...names.map(name => `node_modules/@deepseek-ai/${name}/lib/index.js`),
    'node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node'];
  return { schema: 1, version: '0.2.1-rc.2', files: Object.fromEntries(files.map(file => [file, sha(fs.readFileSync(path.join(installed, file)))])) };
}
module.exports = { capture };
