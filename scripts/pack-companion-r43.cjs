'use strict';
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const original=path.join(__dirname,'pack-companion-r41.cjs');
let code=fs.readFileSync(original,'utf8').replace(/r41-default-reminder|r40-reminder-voice/g,s=>s==='r41-default-reminder'?'r43-reminder-replies':'r42-reply-diagnostics')
 .replaceAll('Start-Companion-R41-Default-Reminder.cmd','Start-Companion-R43-Reminder-Replies.cmd')
 .replaceAll('eddea9e7cd6ca7b089821c0646ec33f89f6b59861017959556eecae6234b24d9','4fcebff087f9f7ebfeaed819f9d941a4c02abefda1f40480394b248176361228')
 .replace(",'desktop/r37-native-consent.js','desktop/r27-daily-ipc.js'",'')
 .replace("['core/receipt_narration.py','core/r28_runtime.py','core/llm.py','plugins/desktop_app.py','plugins/reminder_cmd.py']","['core/receipt_narration.py','plugins/desktop_app.py']")
 .replaceAll('R40AllArtifactsUnchanged','R42AllArtifactsUnchanged');
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(code,original);
