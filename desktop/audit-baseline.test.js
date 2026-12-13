'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { compareBaseline, parseArgs, readBaseline, hash, normalizeEol, baselineHasher } = require('../scripts/audit-b7-package.cjs');
const root = path.resolve(__dirname, '..');
const git = args => String(execFileSync('git', ['-C', root].concat(args), { maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' })).trim();

test('compareBaseline treats an identical snapshot as verified', () => {
  const expected = new Map([['desktop/main.js', 'aa'], ['ui/app.js', 'bb']]);
  const actual = new Map([['desktop/main.js', 'aa'], ['ui/app.js', 'bb']]);
  const verdict = compareBaseline(expected, actual);
  assert.deepEqual(verdict.verified.map(entry => entry.path), ['desktop/main.js', 'ui/app.js']);
  assert.deepEqual(verdict.missing, []);
  assert.deepEqual(verdict.stale, []);
});

test('compareBaseline reports files absent from the candidate as missing', () => {
  const verdict = compareBaseline(new Map([['desktop/main.js', 'aa']]), new Map());
  assert.deepEqual(verdict.missing, [{ path: 'desktop/main.js', expected: 'aa', actual: null }]);
  assert.deepEqual(verdict.stale, []);
  assert.deepEqual(verdict.verified, []);
});

test('compareBaseline reports hash differences as stale with both hashes', () => {
  const verdict = compareBaseline(new Map([['desktop/main.js', 'aa']]), new Map([['desktop/main.js', 'cc']]));
  assert.deepEqual(verdict.stale, [{ path: 'desktop/main.js', expected: 'aa', actual: 'cc' }]);
  assert.deepEqual(verdict.missing, []);
  assert.deepEqual(verdict.verified, []);
});

test('compareBaseline splits a mixed candidate into all three buckets in list order', () => {
  const expected = new Map([['a.js', '1'], ['b.js', '2'], ['c.js', '3']]);
  const actual = new Map([['a.js', '1'], ['b.js', 'XXX'], ['c.js', '3']]);
  const verdict = compareBaseline(expected, actual);
  assert.deepEqual(verdict.verified.map(entry => entry.path), ['a.js', 'c.js']);
  assert.deepEqual(verdict.stale.map(entry => entry.path), ['b.js']);
  assert.deepEqual(verdict.missing, []);
  const absent = compareBaseline(expected, new Map([['a.js', '1'], ['b.js', '2']]));
  assert.deepEqual(absent.missing.map(entry => entry.path), ['c.js']);
  assert.deepEqual(absent.verified.map(entry => entry.path), ['a.js', 'b.js']);
});

test('compareBaseline accepts an entry list and survives empty inputs', () => {
  const list = compareBaseline(new Map([['a.js', '1'], ['b.js', '2']]), [{ path: 'a.js', sha256: '1' }, { path: 'b.js', sha256: 'X' }]);
  assert.deepEqual(list.verified.map(entry => entry.path), ['a.js']);
  assert.deepEqual(list.stale.map(entry => entry.path), ['b.js']);
  assert.deepEqual(compareBaseline(new Map(), new Map()), { missing: [], stale: [], verified: [] });
  assert.deepEqual(compareBaseline(new Map(), []), { missing: [], stale: [], verified: [] });
});

test('parseArgs keeps the historical worktree default when no flag is given', () => {
  const plan = parseArgs(['release-b7-candidate-g5-1/win-unpacked']);
  assert.equal(plan.candidate, 'release-b7-candidate-g5-1/win-unpacked');
  assert.equal(plan.output, undefined);
  assert.deepEqual(plan.baseline, { mode: 'worktree', ref: null });
  assert.equal(parseArgs([]).candidate, '');
});

test('parseArgs reads --expect as an explicit git revision', () => {
  const plan = parseArgs(['release-b7-candidate-g5-1/win-unpacked', '--expect', '321f762']);
  assert.deepEqual(plan.baseline, { mode: 'git', ref: '321f762' });
  const withOutput = parseArgs(['candidate', 'out.json', '--expect', 'HEAD~2']);
  assert.equal(withOutput.output, 'out.json');
  assert.equal(withOutput.baseline.ref, 'HEAD~2');
});

test('parseArgs reads --expect-dir as an explicit snapshot directory', () => {
  const plan = parseArgs(['--expect-dir', 'snapshot-dir', 'release-b7-candidate-g5-1/win-unpacked']);
  assert.deepEqual(plan.baseline, { mode: 'dir', ref: 'snapshot-dir' });
  assert.equal(plan.candidate, 'release-b7-candidate-g5-1/win-unpacked');
});

test('parseArgs rejects both baseline flags and valueless flags with exit code 2', () => {
  assert.throws(() => parseArgs(['candidate', '--expect', 'abc', '--expect-dir', 'dir']), error => {
    assert.equal(error.exitCode, 2);
    assert.match(error.message, /mutually exclusive/);
    return true;
  });
  for (const argv of [['candidate', '--expect'], ['candidate', '--expect-dir'], ['candidate', '--expect', '--expect-dir', 'x']]) {
    assert.throws(() => parseArgs(argv), error => {
      assert.equal(error.exitCode, 2);
      assert.match(error.message, /requires a value/);
      return true;
    });
  }
});

test('the git baseline hashes HEAD blobs independently of dirty worktree files', () => {
  const baseline = readBaseline({ mode: 'git', ref: 'HEAD' }, { root, files: ['package.json', 'desktop/preload.js'] });
  assert.equal(baseline.mode, 'git');
  assert.equal(baseline.ref, 'HEAD');
  assert.equal(baseline.commit, git(['rev-parse', 'HEAD']));
  for (const file of ['package.json', 'desktop/preload.js']) {
    const blob = execFileSync('git', ['-C', root, 'show', 'HEAD:' + file], { maxBuffer: 64 * 1024 * 1024 });
    const digest = baselineHasher(baseline.eolNormalized);
    assert.equal(baseline.map.get(file), digest(blob), file);
    const changed = Buffer.concat([blob, Buffer.from('\n/* changed content */\n')]);
    assert.equal(compareBaseline(baseline.map, new Map([[file, digest(changed)]])).stale.some(entry => entry.path === file), true, file);
  }
});

test('an unknown revision throws instead of degrading to an empty baseline', () => {
  assert.throws(() => readBaseline({ mode: 'git', ref: 'no-such-revision' }, { root, files: ['package.json'] }), error => {
    assert.equal(error.exitCode, 2);
    assert.match(error.message, /Unknown baseline revision no-such-revision/);
    assert.match(error.message, /fatal:/);
    return true;
  });
});

test('the default worktree baseline never starts git', () => {
  const calls = [];
  const baseline = readBaseline({ mode: 'worktree', ref: null }, { root, files: ['package.json'], git: (...args) => { calls.push(args); throw new Error('git must not run'); } });
  assert.deepEqual(calls, []);
  assert.equal(baseline.commit, null);
  assert.equal(baseline.ref, null);
  assert.equal(baseline.map.get('package.json'), hash(fs.readFileSync(path.join(root, 'package.json'))));
});

test('a directory baseline reads the same paths and fails loudly when one is absent', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'b7-baseline-'));
  try {
    fs.mkdirSync(path.join(directory, 'desktop'));
    fs.copyFileSync(path.join(root, 'package.json'), path.join(directory, 'package.json'));
    fs.copyFileSync(path.join(root, 'desktop/preload.js'), path.join(directory, 'desktop/preload.js'));
    const baseline = readBaseline({ mode: 'dir', ref: directory }, { root, files: ['package.json', 'desktop/preload.js'], git: () => { throw new Error('git must not run'); } });
    assert.equal(baseline.commit, null);
    assert.equal(baseline.map.get('desktop/preload.js'), hash(fs.readFileSync(path.join(root, 'desktop/preload.js'))));
    assert.throws(() => readBaseline({ mode: 'dir', ref: directory }, { root, files: ['package.json', 'desktop/main.js'] }), error => {
      assert.equal(error.exitCode, 2);
      assert.match(error.message, /Baseline directory has no desktop\/main\.js/);
      return true;
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// A CRLF worktree against an LF blob: the same source text, different bytes.
const CRLF_APP = 'const a = 1;\r\nconst b = 2;\r\n';
const LF_APP = 'const a = 1;\nconst b = 2;\n';
const COMMIT = '0123456789abcdef0123456789abcdef01234567';

// Answers only the three git subcommands readBaseline issues; blobs are the baseline.
function gitStub(blobs) {
  return (repository, args) => {
    if (args[0] === 'show') {
      const name = args[1].slice(args[1].indexOf(':') + 1);
      if (!Object.prototype.hasOwnProperty.call(blobs, name)) {
        const error = new Error('missing');
        error.stderr = Buffer.from(`fatal: path '${name}' does not exist in 'HEAD'\n`);
        throw error;
      }
      const value = blobs[name];
      return Buffer.isBuffer(value) ? value : Buffer.from(value, 'latin1');
    }
    return Buffer.from(`${COMMIT}\n`);
  };
}

test('a CRLF file matches its LF git blob once EOL is normalized', () => {
  const baseline = readBaseline({ mode: 'git', ref: 'HEAD' }, { root, files: ['desktop/main.js'], git: gitStub({ 'desktop/main.js': LF_APP }) });
  assert.equal(baseline.eolNormalized, true);
  const digest = baselineHasher(baseline.eolNormalized);
  const verdict = compareBaseline(baseline.map, new Map([['desktop/main.js', digest(Buffer.from(CRLF_APP, 'latin1'))]]));
  assert.deepEqual(verdict.verified.map(entry => entry.path), ['desktop/main.js']);
  assert.deepEqual(verdict.stale, []);
  assert.deepEqual(verdict.missing, []);
});

test('a real content change stays stale after EOL normalization', () => {
  const baseline = readBaseline({ mode: 'git', ref: 'HEAD' }, { root, files: ['desktop/main.js'], git: gitStub({ 'desktop/main.js': LF_APP }) });
  const digest = baselineHasher(baseline.eolNormalized);
  const edited = CRLF_APP.replace('const b = 2;', 'const b = 3;');
  const verdict = compareBaseline(baseline.map, new Map([['desktop/main.js', digest(Buffer.from(edited, 'latin1'))]]));
  assert.deepEqual(verdict.stale.map(entry => entry.path), ['desktop/main.js']);
  assert.deepEqual(verdict.verified, []);
});

test('a NUL-bearing binary is compared byte for byte, never EOL-normalized', () => {
  const binaryLf = Buffer.from([0x4d, 0x5a, 0x00, 0x0a, 0x41]);
  const binaryCrlf = Buffer.from([0x4d, 0x5a, 0x00, 0x0d, 0x0a, 0x41]);
  assert.equal(normalizeEol(binaryCrlf), binaryCrlf);
  const baseline = readBaseline({ mode: 'git', ref: 'HEAD' }, { root, files: ['runtime/python.exe'], git: gitStub({ 'runtime/python.exe': binaryLf }) });
  const digest = baselineHasher(baseline.eolNormalized);
  const verdict = compareBaseline(baseline.map, new Map([['runtime/python.exe', digest(binaryCrlf)]]));
  assert.deepEqual(verdict.stale.map(entry => entry.path), ['runtime/python.exe']);
  assert.deepEqual(verdict.verified, []);
  assert.deepEqual(compareBaseline(baseline.map, new Map([['runtime/python.exe', digest(binaryLf)]])).verified.map(entry => entry.path), ['runtime/python.exe']);
});

test('eolNormalized is true for git and dir baselines and false for the worktree', () => {
  const gitBaseline = readBaseline({ mode: 'git', ref: 'HEAD' }, { root, files: ['desktop/main.js'], git: gitStub({ 'desktop/main.js': LF_APP }) });
  assert.deepEqual([gitBaseline.mode, gitBaseline.ref, gitBaseline.eolNormalized], ['git', 'HEAD', true]);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'b7-eol-'));
  try {
    fs.writeFileSync(path.join(directory, 'main.js'), CRLF_APP);
    const dirBaseline = readBaseline({ mode: 'dir', ref: directory }, { root, files: ['main.js'] });
    assert.deepEqual([dirBaseline.mode, dirBaseline.eolNormalized], ['dir', true]);
    assert.equal(dirBaseline.map.get('main.js'), baselineHasher(true)(Buffer.from(LF_APP, 'latin1')));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  const worktreeBaseline = readBaseline({ mode: 'worktree', ref: null }, { root, files: ['package.json'] });
  assert.deepEqual([worktreeBaseline.mode, worktreeBaseline.eolNormalized], ['worktree', false]);
  assert.equal(worktreeBaseline.map.get('package.json'), hash(fs.readFileSync(path.join(root, 'package.json'))));
});

test('the worktree baseline stays byte for byte, so an LF copy still reads stale', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'b7-worktree-'));
  try {
    fs.writeFileSync(path.join(directory, 'main.js'), CRLF_APP);
    const baseline = readBaseline({ mode: 'worktree', ref: null }, { root: directory, files: ['main.js'] });
    assert.equal(baseline.eolNormalized, false);
    const digest = baselineHasher(baseline.eolNormalized);
    const same = compareBaseline(baseline.map, new Map([['main.js', digest(Buffer.from(CRLF_APP, 'latin1'))]]));
    assert.deepEqual(same.verified.map(entry => entry.path), ['main.js']);
    const lf = compareBaseline(baseline.map, new Map([['main.js', digest(Buffer.from(LF_APP, 'latin1'))]]));
    assert.deepEqual(lf.stale.map(entry => entry.path), ['main.js']);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
