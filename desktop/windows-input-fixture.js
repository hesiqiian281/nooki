'use strict';
// Test-only C# sandbox. All native imports become throwing managed stubs;
// SendInput alone becomes an in-memory recorder. No Win32 API can run.
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
function nativeFreeWindowsInputFixture() {
  const script = fs.readFileSync(require.resolve('./windows-input.ps1'), 'utf8');
  const match = script.match(/Add-Type -TypeDefinition @'\r?\n([\s\S]*?)\r?\n'@/);
  if (!match) throw Error('input fixture source missing');
  let sendImports = 0, imports = 0;
  const source = match[1].replace(/\[DllImport\([^\r\n]*?\)\]\s+public static extern ([^;\r\n]+);/g, (_row, signature) => {
    imports++;
    if (signature === 'uint SendInput(uint count, INPUT[] inputs, int size)') {
      sendImports++;
      return 'public static INPUT[] Last; public static int SendCalls; public static uint SendInput(uint count, INPUT[] inputs, int size) { Last=inputs; SendCalls++; return count; }';
    }
    return `public static ${signature} { throw new InvalidOperationException("fixture_native_forbidden"); }`;
  });
  if (sendImports !== 1 || imports < 10 || /DllImport|\bextern\b/.test(source)) throw Error('fixture native import stripping incomplete');
  return source;
}
function runWindowsInputFixture(driver) {
  const source = nativeFreeWindowsInputFixture();
  const script = `$ErrorActionPreference='Stop'\nAdd-Type -TypeDefinition @'\n${source}\n'@\n${driver}`;
  // Reading our generated fixture from stdin avoids Windows command-line size
  // limits. It is not the input helper's production entry or a filesystem write.
  const reader = '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); Invoke-Expression ([Console]::In.ReadToEnd())';
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(reader, 'utf16le').toString('base64')],
    { input: script, windowsHide: true, encoding: 'utf8', timeout: 15000, maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0) throw Error(result.error?.message || result.stderr || 'input fixture failed');
  return JSON.parse(result.stdout.trim());
}
// A guard sliced out of the production script loses the $script: state it reads. The
// field-sensitivity table is shared by several guards, so splice the real line back in
// instead of restating (and drifting from) the list in every driver.
function fieldSensitivePattern(script) {
  const prefixes = ['$script:FieldSensitivePattern=', '$script:FieldContextSensitivePattern=', '$script:FieldSensitiveNamePattern='];
  const found = script.split(/\r?\n/).filter(line => prefixes.some(prefix => line.startsWith(prefix)));
  if (found.length !== prefixes.length) throw Error('field sensitivity tables missing');
  return found.join('\n');
}
module.exports = { nativeFreeWindowsInputFixture, runWindowsInputFixture, fieldSensitivePattern };
