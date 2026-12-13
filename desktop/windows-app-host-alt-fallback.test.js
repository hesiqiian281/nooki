'use strict';
// Guard for the ALT tap fallback in the Windows application host. The helper may press exactly
// one key, once, and only after SetForegroundWindow both refused and left the window without the
// foreground. Everything here is offline: the source assertions read the two files as bytes and
// every native reply is a fake child process, so no window, key or process is ever touched.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { EventEmitter } = require('node:events');
const hostModule = require('./windows-app-host');

const scriptPath = path.join(__dirname, 'windows-app-host.ps1');
const scriptBytes = fs.readFileSync(scriptPath);
const script = scriptBytes.toString('utf8');
const jsSource = fs.readFileSync(path.join(__dirname, 'windows-app-host.js'), 'utf8');
const identity = { imagePath: 'C:\\Fixture\\editor.exe', imageSha256: 'a'.repeat(64),
  processId: 45, processStarted: '133000000000000000' };
const request = { sourceId: 'window:45:0', identity };

function helperReply(extra = {}) {
  return JSON.stringify({ ok: true, processId: identity.processId, processStarted: identity.processStarted,
    imageSha256: identity.imageSha256, imagePathBase64: Buffer.from(identity.imagePath).toString('base64'),
    foreground: true, ...extra });
}
function activate(reply, code = 0) {
  return hostModule.runWindowsAppHost('activate', request, { platform: 'win32', spawnImpl: () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.stdin = new EventEmitter();
    child.stdin.end = () => queueMicrotask(() => { child.stdout.emit('data', reply); child.emit('close', code); });
    child.kill = () => {};
    return child;
  } });
}
const count = (haystack, needle) => haystack.split(needle).length - 1;

test('helper presses one key, VK_MENU, at most once, and only after a refused activation', () => {
  assert.equal(scriptBytes.every(byte => byte < 0x80), true, 'helper script must stay ASCII-only');
  assert.match(script, /^\$altTapKey = 0x12$/m);
  assert.match(script, /^\$altTapKeyUp = 0x2$/m);
  assert.match(script, /^\$altTapMax = 1$/m);
  assert.match(script, /^\$maxSetAttempts = 2$/m);
  const wait = /^\$altTapWaitMs = (\d+)$/m.exec(script);
  assert.notEqual(wait, null);
  assert.equal(Number(wait[1]) <= 300, true, 'the wait between attempts must stay below 300 ms');
  const taps = [...script.matchAll(/::keybd_event\(([^)]*)\)/g)].map(match => match[1]);
  assert.equal(taps.length, 2, 'exactly one key down and one key up');
  for (const args of taps) assert.equal(args.startsWith('[byte]$altTapKey,'), true, 'only VK_MENU may be injected');
  assert.doesNotMatch(script, /mouse_event|SendInput|SetCursorPos|AttachThreadInput/);
  // Ordering: check foreground, then SetForegroundWindow, then at most one tap, then the same
  // bounded retry, and the unchanged verdict after it - a tap can never precede an attempt.
  const steps = ['Pid([WhaleAppHost]::GetForegroundWindow()) -eq $before.processId',
    '$setOk=[WhaleAppHost]::SetForegroundWindow($handle)',
    '::keybd_event([byte]$altTapKey,0,[uint32]0',
    'Start-Sleep -Milliseconds $altTapWaitMs',
    '$after=Window-Identity $handle',
    "throw 'activation_denied'"].map(needle => script.indexOf(needle));
  assert.equal(steps.every(index => index > 0), true, JSON.stringify(steps));
  assert.deepEqual(steps, [...steps].sort((a, b) => a - b), 'helper steps must stay in this order');
  assert.equal(count(script, '$activatedBy=') >= 1, true);
});

test('activation refusal keeps the exact error contract and the old status mapping', async () => {
  assert.equal(count(script, "throw 'activation_denied'"), 1);
  assert.equal(count(jsSource, "fail('activation_denied')"), 1);
  const denied = await activate(helperReply({ foreground: false }));
  assert.deepEqual(denied, { ok: false, status: 'activation_denied', error: denied.error });
  assert.equal(typeof denied.error, 'string');
  const failed = await activate(JSON.stringify({ ok: false, status: 'identity_changed' }));
  assert.equal(failed.status, 'identity_changed');
  const broken = await activate(JSON.stringify({ ok: false, status: 'helper_failed' }));
  assert.equal(broken.status, 'helper_failed');
});

test('diagnostic fields are additive: the pre-fallback reply shape is unchanged', async () => {
  assert.deepEqual(Object.keys(hostModule).sort(), ['nativePayload', 'normalizeWindows', 'runWindowsAppHost']);
  assert.match(jsSource, /setTimeout\(abort, 8000\)/);
  const result = await activate(helperReply());
  assert.deepEqual(result, { ok: true, foreground: true,
    identity: { processId: identity.processId, processStarted: identity.processStarted,
      imagePath: identity.imagePath, imageSha256: identity.imageSha256 } });
  const junk = await activate(helperReply({ activatedBy: 'injected', setTries: -1, altTap: 2.5 }));
  assert.deepEqual(junk, result, 'values outside the contract are dropped, never echoed');
});

test('already-foreground reply reports no tap; a refused activation reports one tap after two attempts', async () => {
  const already = await activate(helperReply({ activatedBy: 'already', setTries: 0, altTap: 0 }));
  assert.equal(already.ok, true);
  assert.equal(already.activatedBy, 'already');
  assert.equal(already.altTap, 0);
  assert.equal(already.setTries, 0);
  const retried = await activate(helperReply({ activatedBy: 'alt-tap', setTries: 2, altTap: 1 }));
  assert.equal(retried.ok, true);
  assert.equal(retried.activatedBy, 'alt-tap');
  assert.equal(retried.altTap, 1);
  assert.equal(retried.setTries, 2);
});

test('the reply tells a tap-unlocked activation apart from a first-attempt one', async () => {
  // Source level: the helper labels the two successes differently, and only after the loop.
  assert.match(script, /if \(\$altTap -gt 0\) \{ \$activatedBy='alt-tap' \}/);
  const labelled = script.indexOf("$activatedBy='alt-tap'");
  assert.equal(labelled > script.indexOf('Start-Sleep -Milliseconds $altTapWaitMs'), true);
  assert.equal(labelled < script.indexOf('$after=Window-Identity $handle'), true);
  const whitelist = /function activationDiagnostics[\s\S]*?\n}/.exec(jsSource);
  assert.notEqual(whitelist, null);
  for (const word of ["'already'", "'setforeground'", "'alt-tap'"]) {
    assert.equal(whitelist[0].includes(word), true, `whitelist must keep ${word}`);
  }
  const tapped = await activate(helperReply({ activatedBy: 'alt-tap', setTries: 2, altTap: 1 }));
  assert.equal(tapped.ok, true);
  assert.equal(tapped.activatedBy, 'alt-tap');
  assert.equal(tapped.altTap, 1);
  assert.equal(tapped.setTries, 2);
  const firstTry = await activate(helperReply({ activatedBy: 'setforeground', setTries: 1, altTap: 0 }));
  assert.equal(firstTry.ok, true);
  assert.equal(firstTry.activatedBy, 'setforeground', 'the pre-fallback label must still survive');
  assert.equal(firstTry.altTap, 0);
  assert.equal((await activate(helperReply({ activatedBy: 'alt_tap' }))).activatedBy, undefined);
});
