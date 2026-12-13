'use strict';
// Reuse neighboring assertions against R31's actual extracted application.
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const app = path.join(root, '.runtime-cache/companion-ph1/candidate-ph1-r32-chat-repairs/stage/app');
const folder = fs.mkdtempSync(path.join(root, '.runtime-cache/r32-chat-repairs-20261112/node-stage-'));
const files = [path.join(root, 'desktop/r31-history-startup.test.js'), path.join(root, 'desktop/r32-chat-parts.test.js')];
for (const name of ['desktop/chat-persona-memory-ui.test.js', 'desktop/desktop-relation-ui.test.js',
  'desktop/r28-stage-view.test.js', 'desktop/r30-chat-queue.test.js', 'desktop/r30-dsh-lifecycle.test.js',
  'desktop/chat-burst.test.js', 'desktop/r29-release-identity.test.js', 'desktop/r29-gallery-ui.test.js', 'desktop/r29-gallery-ipc.test.js', 'desktop/chat-presentation.test.js', 'desktop/r27-daily-ui.test.js']) {
  const from = path.join(root, name);
  let source = fs.readFileSync(from, 'utf8')
    .replaceAll('candidate-ph1-r28-unified-daily', 'candidate-ph1-r32-chat-repairs')
    .replaceAll('candidate-ph1-r29-existing-gallery', 'candidate-ph1-r32-chat-repairs')
    .replaceAll('candidate-ph1-r30-daily-integration', 'candidate-ph1-r32-chat-repairs')
    .replaceAll('鲸鱼娘 R29 · 原图库接入', '鲸鱼娘 R32 · 图库提醒与分条修复')
    .replaceAll("path.join(__dirname, '../ui/app.js')", JSON.stringify(path.join(app, 'ui/app.js')))
    .replaceAll("'async function loadHistory()'", "'function historyScope()'")
    .replaceAll('__dirname', JSON.stringify(path.dirname(from)));
  if (name === 'desktop/r30-chat-queue.test.js') {
    // R32 intentionally fixes this old lossy wire expectation. Keep the
    // attachment order, one-call and all failure/cancel assertions unchanged.
    const old = "assert.deepEqual(Array.from(payload.userParts), ['第一句', '第三句'])";
    if (source.split(old).length !== 2) throw Error('legacy batch assertion moved');
    source = source.replace(old, "assert.deepEqual(JSON.parse(JSON.stringify(payload.userParts)), [{text:'第一句',images:[],files:[]},{text:'',images:[0,1],files:[]},{text:'第三句',images:[],files:[]}])");
  }
  // Only actual require statements, not source.indexOf("require(...)") literals.
  if (name !== 'desktop/r30-dsh-lifecycle.test.js') source = source.replace(/require\((['"])(\.{1,2}\/[^'"]+)\1\)/g, (_match, _quote, relative) => {
    const original = path.resolve(path.dirname(from), relative), candidate = path.join(app, path.relative(root, original));
    return 'require(' + JSON.stringify(fs.existsSync(candidate) || fs.existsSync(candidate + '.js') ? candidate : original) + ')';
  });
  const destination = path.join(folder, path.basename(name)); fs.writeFileSync(destination, source); files.push(destination);
}
const result = spawnSync(process.execPath, ['--test', ...files], { cwd: root, encoding: 'utf8', windowsHide: true,
  env: { ...process.env, WHALE_HISTORY_TEST_APP: path.relative(root, app) }, timeout: 60000, maxBuffer: 4 * 1024 * 1024 });
process.stdout.write(result.stdout || ''); process.stderr.write(result.stderr || '');
if (result.error) console.error(result.error.code);
process.exitCode = result.status === 0 ? 0 : 1;
