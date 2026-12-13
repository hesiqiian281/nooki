'use strict';

const { createFixtureCaller } = require('./lib/local-task-fixture-caller.contract');

async function main(args, write = line => process.stdout.write(line)) {
  if (args.length !== 1 || args[0] !== '--run-fixture') {
    write('Usage: node scripts/probe-local-task-fixture-caller.js --run-fixture\n');
    return 2;
  }
  const caller = createFixtureCaller();
  const interrupt = () => caller.cancel();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    const result = await caller.run();
    // Explicit local diagnostic output; never print the raw host object or fixture body as a log.
    write(JSON.stringify({ ...result, view: result.view && { label: result.view.label,
      byteCount: result.view.byteCount, truncated: result.view.truncated },
    evidenceDirectory: caller.evidenceDirectory() }) + '\n');
    return result.exitCode;
  } catch {
    // A lost stdout response does not authorize another read. Journal remains on disk.
    try { process.stderr.write('C1 local result delivery failed; no automatic retry.\n'); } catch { /* best effort */ }
    return 5;
  } finally {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
  }
}

if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; }, () => { process.exitCode = 5; });
module.exports = { main };
