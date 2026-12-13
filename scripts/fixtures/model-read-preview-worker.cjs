'use strict';
// Fixed data-only worker. No file access, exports, model tools or user code.
if (process.argv.length !== 3 || process.argv[2] !== '--mr2-synthetic-preview') process.exitCode = 2;
else {
  const crypto = require('node:crypto');
  const { completeReplacementDiff } = require('../../desktop/local-code-diff');
  const MAX = 262144, hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
  const exact = (v, keys) => v && Object.getPrototypeOf(v) === Object.prototype
    && Object.keys(v).sort().join(',') === keys.slice().sort().join(',');
  let bytes = Buffer.alloc(0), failed = false;
  function fail() { failed = true; process.exitCode = 1; bytes = Buffer.alloc(0); }
  process.stdin.on('error', fail); process.stdout.on('error', fail);
  process.stdin.on('data', chunk => { if (failed) return; if (bytes.length + chunk.length > MAX) fail(); else bytes = Buffer.concat([bytes, chunk]); });
  process.stdin.on('end', () => {
    if (failed) return;
    try {
      const input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); bytes = Buffer.alloc(0);
      if (!exact(input, ['version', 'requestHash', 'inputDigest', 'files']) || input.version !== 'mr2-synthetic-preview-v1'
          || ![input.requestHash, input.inputDigest].every(s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s))
          || !Array.isArray(input.files) || input.files.length > 4) throw Error();
      const seen = new Set(); let diff = '', changed = 0;
      for (const row of input.files) {
        if (!exact(row, ['path', 'beforeText', 'afterText', 'baseHash', 'replacementHash'])
            || typeof row.path !== 'string' || !/^[A-Za-z0-9 _./-]{1,1024}$/.test(row.path)
            || row.path.split('/').some(p => !p || p.startsWith('.') || p !== p.trim() || p.endsWith('.'))
            || !/\.(?:md|txt|js|py)$/i.test(row.path) || seen.has(row.path.toLowerCase())
            || ![row.beforeText, row.afterText].every(s => typeof s === 'string' && s.isWellFormed() && s.length <= 65536)) throw Error();
        seen.add(row.path.toLowerCase());
        const before = Buffer.from(row.beforeText), after = Buffer.from(row.afterText);
        if (before.length > 65536 || after.length > 65536 || hash(before) !== row.baseHash || hash(after) !== row.replacementHash) throw Error();
        if (!before.equals(after)) { changed++; diff += completeReplacementDiff({ relativePath: row.path, operation: 'modify' }, before, after); }
      }
      const result = Buffer.from(JSON.stringify({ version: input.version, requestHash: input.requestHash,
        inputDigest: input.inputDigest, diff, diffSha256: hash(Buffer.from(diff)), changedFiles: changed,
        syntheticOnly: true, sourceModified: false, patchExportVerified: false, testsExecuted: false, productionReady: false }));
      if (result.length > MAX) throw Error();
      process.stdout.write(result);
    } catch { fail(); }
  });
}
