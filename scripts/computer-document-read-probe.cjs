'use strict';
// Isolated native getter probe: self-owned message-only window, zero user capture/input/model/launch.
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process');
const { readWindowsDocument } = require('../desktop/windows-document-read');
async function main() {
  if (process.platform !== 'win32') throw Error('Windows required');
  const run = spawnSync('powershell.exe', ['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
    '-File',path.join(__dirname, 'computer-document-read-probe.ps1')], { windowsHide: true, shell: false, encoding: 'utf8', timeout: 20000 });
  if (run.status !== 0 || run.error) throw Error('Native probe failed: ' + (run.stderr || run.error?.message || run.status));
  const result = JSON.parse(run.stdout.trim());
  if (result.passed !== true) throw Error('Native probe incomplete');
  // Actual production helper request is rejected before any buffer read: nonexistent synthetic root only.
  const denied = await readWindowsDocument({ root: { handle: '1', processId: 1, runtimeId: [42,1], title: 'Synthetic invalid root' },
    identity: { processId: 1, processStarted: '133000000000000000' }, expiresAtMs: Date.now() + 10000 });
  if (denied !== null) throw Error('Invalid root unexpectedly accepted');
  result.productionInvalidRootDenied = true;
  const base = path.join(__dirname, '..', '.runtime-cache'); fs.mkdirSync(base, { recursive: true });
  const out = fs.mkdtempSync(path.join(base, 'document-native-'));
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(result, null, 2));
  process.stdout.write(JSON.stringify({ ...result, evidencePath: path.join(out, 'result.json') }) + '\n');
}
main().catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
