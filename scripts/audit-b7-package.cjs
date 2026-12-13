'use strict';
// Read-only candidate audit. Does not launch/install the app or read live data.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const asar = require('@electron/asar');
const root = path.resolve(__dirname, '..');
const APP_FILES = ['desktop/main.js', 'desktop/preload.js', 'desktop/preferences.js', 'ui/app.js', 'ui/pet.js', 'ui/layout-fixes.css', 'ui/chat.css',
  'ui/expression-scheduler.js', 'ui/live2d/runtime/pet-live2d.bundle.js',
  'ui/index.html', 'ui/computer-owned-draft-ui.js', 'ui/computer-owned-draft.css',
  'ui/computer-workspace-ui.js', 'ui/computer-workspace.css', 'ui/computer-task-ui.js', 'ui/computer-public-plan-ui.js',
  'desktop/computer-clarification.js', 'ui/computer-clarification-ui.js',
  'desktop/computer-action-review.js', 'ui/computer-action-review-ui.js',
  'desktop/computer-submit-evidence.js', 'desktop/computer-submit-adapters.js',
  'desktop/windows-submit-body-read.js',
  'desktop/computer-assist-session.js',
  'desktop/computer-geometry.js', 'desktop/computer-geometry-diagnostics.js',
  'desktop/windows-installed-apps.js', 'desktop/computer-task-entry.js', 'desktop/computer-task-onboarding.js',
  'desktop/computer-capabilities.js', 'desktop/computer-intent-router.js', 'desktop/computer-browser-open.js', 'desktop/computer-goal-evidence.js',
  'desktop/computer-web-semantic-scope.js', 'desktop/computer-web-playwright.js', 'desktop/computer-web-runtime.js', 'desktop/computer-web-runtime-loader.js', 'desktop/computer-web-runtime-binding.js', 'desktop/computer-web-runtime-personal.js',
  'desktop/computer-web-semantic-refs.js', 'desktop/computer-web-semantic-reader.js',
  'desktop/computer-web-request-scope.js', 'desktop/computer-web-request-transport.js', 'desktop/computer-web-bing-dns.js', 'desktop/computer-web-bing-lease.js', 'desktop/computer-browser-http.js',
  'desktop/computer-web-navigation.js', 'desktop/computer-web-task-host.js', 'desktop/computer-web-model-scope.js', 'desktop/computer-web-coordinator.js', 'desktop/computer-web-public-content.js', 'desktop/computer-web-bing-search.js',
  'desktop/computer-owned-draft-host.js', 'desktop/computer-owned-draft-ipc.js',
  'desktop/computer-owned-draft-agent.js', 'desktop/computer-owned-draft-transport.js',
  'desktop/computer-owned-draft-model-protocol.js'];
const RESOURCE_FILES = ['engine/bot.py', 'engine/core/chat_channels.py', 'engine/core/napcat.py', 'engine/core/desktop_relation.py', 'engine/core/desktop_memory.py',
  'engine/core/desktop_recall.py', 'engine/core/expression_state.py', 'runtime/python.exe',
  'engine/core/owned_draft_model.py', 'engine/core/owned_draft_service.py', 'engine/plugins/desktop_app.py',
  'engine/core/computer_clarification.py', 'engine/core/computer_assist_agent.py', 'engine/core/desktop_tool_broker.py',
  'engine/core/computer_task_state.py', 'engine/core/computer_run_budget.py', 'engine/core/computer_web_protocol.py', 'engine/core/computer_web_service.py',
  'desktop/windows-input.ps1', 'desktop/windows-uia.ps1', 'desktop/windows-installed-apps.ps1',
  'desktop/windows-submit-body-read.ps1'];
const AUDITED_FILES = APP_FILES.concat(RESOURCE_FILES);
function hash(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
// core.autocrlf=true means the worktree holds CRLF where the blob of the same commit
// holds LF, so a byte-for-byte hash calls an unmodified file stale. Drop the CR of
// every CRLF pair; a NUL byte means binary, and binary stays byte-for-byte.
function normalizeEol(value) {
  const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value);
  if (buffer.includes(0)) return buffer;
  let dropped = 0;
  for (let index = 0; index < buffer.length; index += 1) if (buffer[index] === 13 && buffer[index + 1] === 10) dropped += 1;
  if (dropped === 0) return buffer;
  const narrowed = Buffer.allocUnsafe(buffer.length - dropped);
  let cursor = 0;
  for (let index = 0; index < buffer.length; index += 1) {
    if (buffer[index] === 13 && buffer[index + 1] === 10) continue;
    narrowed[cursor] = buffer[index];
    cursor += 1;
  }
  return narrowed;
}
// Both sides of a git/dir comparison go through one hasher, so "equal" keeps meaning
// "same bytes after EOL normalization". The worktree mode keeps raw bytes.
function baselineHasher(eolNormalized) {
  return value => hash(eolNormalized ? normalizeEol(value) : value);
}
function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(row => {
    const file = path.join(directory, row.name);
    assert(!row.isSymbolicLink(), `Unexpected symlink in candidate: ${file}`);
    return row.isDirectory() ? walk(file) : [file];
  });
}
function forbiddenResource(name) {
  // Do not confuse a third-party Python distribution's data/man pages with
  // app user data (e.g. segno-1.6.6.data/data/share/man).
  return /(^|\/)(?:__pycache__|\.venv)(\/|$)|(^|\/)\.env[^/]*$|\.(?:pyc|pyo|log)$/.test(name)
    || /^engine\/(?:napcat|models|stickers\/user)\//.test(name)
    || /^engine\/(?:.*\/)?(?:data|logs|backups)\//.test(name)
    || /^runtime\/(?:data|logs|backups)\//.test(name)
    || /^engine\/test_[^/]+\.py$/.test(name);
}
function auditBrowserRuntimeBoundary(resourcesRoot) {
  // No reviewed browser artifact is provisioned yet. Do not silently ship an
  // unaudited optional runtime just because it is outside app.asar.
  for (const name of ['browser-runtime', 'ms-playwright', 'playwright-core']) {
    const target = path.join(resourcesRoot, name);
    let found = false;
    try { fs.lstatSync(target); found = true; } catch (error) { if (error.code !== 'ENOENT') throw error; }
    assert(!found, 'Unapproved browser runtime in candidate resources');
  }
  return { available: false, reason: 'runtime_unconfigured' };
}
function firstLine(value) {
  const text = value === undefined || value === null ? '' : String(value);
  return text.split(/\r?\n/).map(line => line.trim()).find(Boolean) || '';
}
// Invocation/baseline problems exit 2 so a broken baseline never reads as a red audit.
function usageError(message) { const error = new Error(message); error.exitCode = 2; return error; }
function runGit(repository, args) {
  return execFileSync('git', ['-C', repository].concat(args), { maxBuffer: 64 * 1024 * 1024, encoding: 'buffer' });
}
function parseArgs(argv) {
  const positional = [];
  let expect, expectDir;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--expect' || token === '--expect-dir') {
      const value = argv[index + 1];
      if (value === undefined || value.length === 0 || value.startsWith('--')) throw usageError(`${token} requires a value`);
      if (token === '--expect') expect = value; else expectDir = value;
      index += 1;
      continue;
    }
    if (token.startsWith('--')) throw usageError(`Unknown option: ${token}`);
    positional.push(token);
  }
  if (expect !== undefined && expectDir !== undefined) throw usageError('--expect and --expect-dir are mutually exclusive');
  const mode = expect !== undefined ? 'git' : expectDir !== undefined ? 'dir' : 'worktree';
  return { candidate: positional[0] || '', output: positional[1], baseline: { mode, ref: mode === 'git' ? expect : mode === 'dir' ? expectDir : null } };
}
function baselineLabel(baseline) { return baseline.mode === 'worktree' ? 'worktree' : baseline.ref; }
function compareBaseline(expectedMap, actualEntries) {
  // expectedMap: Map<path, sha256>. actualEntries: Map<path, sha256> or [path, sha256] / { path, sha256 }.
  const actual = actualEntries instanceof Map ? actualEntries
    : new Map((actualEntries || []).map(entry => (Array.isArray(entry) ? entry : [entry.path, entry.sha256])));
  const missing = [], stale = [], verified = [];
  for (const [file, expected] of expectedMap) {
    const found = actual.has(file) ? actual.get(file) : null;
    const entry = { path: file, expected, actual: found };
    if (found === null) missing.push(entry);
    else if (found === expected) verified.push(entry);
    else stale.push(entry);
  }
  return { missing, stale, verified };
}
function readBaseline(spec, options = {}) {
  const repository = options.root || root;
  const files = options.files || AUDITED_FILES;
  const readFile = options.readFile || fs.readFileSync;
  const git = options.git || runGit;
  const mode = spec && spec.mode ? spec.mode : 'worktree';
  const ref = spec ? spec.ref : null;
  const eolNormalized = mode !== 'worktree';
  const digest = baselineHasher(eolNormalized);
  const map = new Map();
  if (mode === 'worktree') {
    // Default mode stays offline: no git process is started here, and the bytes are
    // compared exactly as they sit on disk.
    for (const file of files) map.set(file, digest(readFile(path.join(repository, file))));
    return { mode, ref: null, commit: null, eolNormalized, map };
  }
  if (mode === 'git') {
    try { git(repository, ['rev-parse', '--verify', ref + '^{commit}']); }
    catch (error) { throw usageError(`Unknown baseline revision ${ref}: ${firstLine(error.stderr || error.message)}`); }
    for (const file of files) {
      let buffer;
      try { buffer = git(repository, ['show', ref + ':' + file]); }
      catch (error) { throw usageError(`Baseline ${ref} has no ${file}: ${firstLine(error.stderr || error.message)}`); }
      map.set(file, digest(buffer));
    }
    let commit;
    try { commit = String(git(repository, ['rev-parse', 'HEAD'])).trim(); }
    catch (error) { throw usageError(`Cannot resolve current HEAD: ${firstLine(error.stderr || error.message)}`); }
    return { mode, ref, commit, eolNormalized, map };
  }
  if (mode === 'dir') {
    const directory = path.resolve(repository, ref);
    for (const file of files) {
      const target = path.join(directory, ...file.split('/'));
      let buffer;
      try { buffer = readFile(target); }
      catch (error) { throw usageError(`Baseline directory has no ${file}: ${error.code || error.message}`); }
      map.set(file, digest(buffer));
    }
    return { mode, ref, commit: null, eolNormalized, map };
  }
  throw usageError(`Unknown baseline mode: ${mode}`);
}
function audit(candidate, options = {}) {
  candidate = path.resolve(candidate);
  const relative = path.relative(root, candidate);
  assert(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'Candidate must be under repository');
  assert(/^(?:archive[\\/]legacy-tests-20261011[\\/])?release-b7-candidate-[^\\/]+[\\/]win-unpacked$/.test(relative), 'Not an independent B7 candidate');
  const browserRuntime = auditBrowserRuntimeBoundary(path.join(candidate, 'resources'));
  const archive = path.join(candidate, 'resources/app.asar');
  const entries = asar.listPackage(archive).map(file => file.replaceAll('\\', '/').replace(/^\//, ''));
  const forbidden = /(^|\/)(?:__pycache__|data|logs|backups|\.venv|node_modules)(\/|$)|(^|\/)\.env[^/]*$|\.(?:pyc|pyo|log)$|\.test\.js$/;
  const violations = entries.filter(file => forbidden.test(file) || file.startsWith('desktop/vendor/'));
  const resources = walk(path.join(candidate, 'resources/engine')).concat(walk(path.join(candidate, 'resources/runtime')));
  for (const file of resources) {
    const name = path.relative(path.join(candidate, 'resources'), file).replaceAll('\\', '/');
    // Third-party runtime node_modules is not relevant; Python site packages
    // are expected. Only credential/user-data/cache directories are forbidden.
    if (forbiddenResource(name)) violations.push(name);
  }
  assert.deepEqual(violations, [], 'Candidate contains forbidden development/private artifacts');
  const baseline = readBaseline(options.baseline || { mode: 'worktree', ref: null },
    { root, readFile: options.readFile, git: options.git });
  const label = baselineLabel(baseline);
  const digest = baselineHasher(baseline.eolNormalized);
  function assertAgrees(expected, actual, kind) {
    const verdict = compareBaseline(expected, actual);
    const status = new Map(verdict.missing.map(entry => [entry.path, 'missing']));
    for (const entry of verdict.stale) status.set(entry.path, 'stale');
    const files = [];
    // File-by-file in list order keeps the historical first-failure order.
    for (const file of expected.keys()) {
      assert(status.get(file) !== 'missing', `Missing ${kind} against ${label}: ${file}`);
      assert(status.get(file) !== 'stale', `Stale ${kind} against ${label}: ${file}`);
      files.push(file);
    }
    return files;
  }
  const entrySet = new Set(entries);
  const packagedApp = new Map();
  for (const file of APP_FILES) {
    if (entrySet.has(file)) packagedApp.set(file, digest(asar.extractFile(archive, path.join(...file.split('/')))));
  }
  const packagedResources = new Map();
  for (const file of RESOURCE_FILES) {
    const packaged = path.join(candidate, 'resources', file);
    if (fs.existsSync(packaged)) packagedResources.set(file, digest(fs.readFileSync(packaged)));
  }
  const section = files => new Map(files.map(file => [file, baseline.map.get(file)]));
  const verified = assertAgrees(section(APP_FILES), packagedApp, 'app file')
    .concat(assertAgrees(section(RESOURCE_FILES), packagedResources, 'resource'));
  return { candidate, browserRuntime, appEntries: entries.length, resourceFiles: resources.length, violations,
    verifiedSourceHashes: verified, archiveBytes: fs.statSync(archive).size,
    totalBytes: walk(candidate).reduce((sum, file) => sum + fs.statSync(file).size, 0),
    boundary: 'Content/hash audit only; not installation, real model, TTS or upgrade acceptance.',
    baseline: { mode: baseline.mode, ref: baseline.ref, commit: baseline.commit, eolNormalized: baseline.eolNormalized } };
}
if (require.main === module) {
  let plan;
  try { plan = parseArgs(process.argv.slice(2)); }
  catch (error) { process.stderr.write(`${error.message}\n`); process.exit(error.exitCode || 2); }
  let result;
  try { result = audit(plan.candidate, { baseline: plan.baseline }); }
  catch (error) {
    if (!error.exitCode) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exit(error.exitCode);
  }
  const output = plan.output;
  if (output) fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n');
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}
module.exports = { audit, forbiddenResource, auditBrowserRuntimeBoundary, hash, normalizeEol, baselineHasher, parseArgs, compareBaseline, readBaseline, APP_FILES, RESOURCE_FILES };
