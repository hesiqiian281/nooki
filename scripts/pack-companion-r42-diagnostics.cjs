'use strict';
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'pack-companion-r41.cjs');let code=fs.readFileSync(original,'utf8');
code=code.replace(/r41-default-reminder|r40-reminder-voice/g,s=>s==='r41-default-reminder'?'r42-reply-diagnostics':'r41-default-reminder')
 .replaceAll('Start-Companion-R41-Default-Reminder.cmd','Start-Companion-R42-Reply-Diagnostics.cmd')
 .replaceAll('eddea9e7cd6ca7b089821c0646ec33f89f6b59861017959556eecae6234b24d9','5350b25b880a6b6801231fc400efba4593277b5a4a2318d5b49dc8b4186f59bd')
 .replace("'desktop/r37-native-consent.js',",'')
 .replace("['core/receipt_narration.py','core/r28_runtime.py','core/llm.py','plugins/desktop_app.py','plugins/reminder_cmd.py']","['core/receipt_narration.py','plugins/desktop_app.py']")
 .replaceAll('R40AllArtifactsUnchanged','R41AllArtifactsUnchanged');
assert(code.includes("['core/receipt_narration.py','plugins/desktop_app.py']"));
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(code,original);
