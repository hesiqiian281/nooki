'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

test('Windows original-parent handle stops only its synthetic Python backend when parent exits', {
  skip: process.platform !== 'win32' || !fs.existsSync(path.resolve('runtime/python.exe')),
}, async () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-parent-guard-'));
  const marker = path.join(temporary, 'own-child-stopped.txt');
  const events = path.join(temporary, 'guard-event.txt');
  const python = `import os, sys, threading\nsys.path.insert(0, ${JSON.stringify(path.resolve('engine'))})\nfrom pathlib import Path\nfrom core.desktop_parent_guard import start_parent_guard\nthreading.Timer(4, lambda: os._exit(99)).start()\ndef finish(code):\n    Path(${JSON.stringify(marker)}).write_text(str(code), encoding='ascii')\n    os._exit(code)\nstop = start_parent_guard(terminate=finish, report=lambda event: Path(${JSON.stringify(events)}).write_text(event, encoding='ascii'))\nprint('ARMED', flush=True)\nthreading.Event().wait()\n`;
  const parent = `const {spawn}=require('node:child_process');
    const child=spawn(${JSON.stringify(path.resolve('runtime/python.exe'))},['-c',${JSON.stringify(python)}],{
      cwd:${JSON.stringify(path.resolve('engine'))},windowsHide:true,detached:true,
      env:{...process.env,PYTHONDONTWRITEBYTECODE:'1',DESKTOP_APP_MODE:'1',DESKTOP_PARENT_PID:String(process.pid)},
      stdio:['ignore','pipe','inherit']});
    const timer=setTimeout(()=>{child.kill();process.exit(2)},3000);
    child.on('error',()=>{clearTimeout(timer);process.exit(3)});
    child.stdout.on('data',chunk=>{process.stdout.write(chunk);if(chunk.toString().includes('ARMED'))process.exit(0)});`;
  try {
    const diagnosis = execFileSync(process.execPath, ['-e', parent], { timeout: 5000, windowsHide: true, encoding: 'utf8' });
    const deadline = Date.now() + 3000;
    while (!fs.existsSync(marker) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(fs.existsSync(marker), true, `own backend did not observe its original parent exit: ${diagnosis}; ${fs.existsSync(events) ? fs.readFileSync(events, 'ascii') : 'no event'}`);
    assert.equal(fs.readFileSync(marker, 'ascii'), '0');
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});
