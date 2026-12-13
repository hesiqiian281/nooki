'use strict';
// Copy only reviewed shared modules; monolith adaptations stay candidate-local.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),candidate=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r35-shared-settings');
assert(!fs.existsSync(path.join(candidate,'manifest.json')),'R35 sealed');
const engine=path.join(candidate,'bundle/win-unpacked/resources/engine');
for(const name of ['core/reminders.py','core/r28_delivery_contract.py','core/r28_runtime.py','core/desktop_daily_delivery.py','core/desktop_relation.py','core/relation.py','plugins/reminder_cmd.py','plugins/console.py'])fs.copyFileSync(path.join(root,'engine',name),path.join(engine,name));
const app=path.join(candidate,'stage/app');
for(const name of ['ui/r26-capabilities.js','ui/chat-interactions.js','desktop/chat-context-menu.js'])fs.copyFileSync(path.join(root,name),path.join(app,name));
const release=path.join(app,'desktop/daily-release.js');let source=fs.readFileSync(release,'utf8');
if(!source.includes('environment.WHALE_SHARED_SETTINGS'))source=source.replace("  environment.WHALE_R28_UNIFIED = '1';","  environment.WHALE_R28_UNIFIED = '1';\n  environment.WHALE_SHARED_SETTINGS = '1';");
assert(source.includes("environment.WHALE_SHARED_SETTINGS = '1';"));fs.writeFileSync(release,source);
const appFile=path.join(app,'ui/app.js');source=fs.readFileSync(appFile,'utf8');
source=source.replace("function setChatModeDisabled(value){$('chat-mode').disabled=Boolean(value||state.relationship?.shared_settings?.configured);}\n\n",'');
source=source.replace(/setChatModeDisabled\(([^;\r\n]+)\);/g,(_match,value)=>"$('chat-mode').disabled = Boolean(("+value+") || state.relationship?.shared_settings?.configured);");
source=source.replace(/\$\('chat-mode'\)\.disabled = (false|true|value|pending \|\| state.busy);/g,(_match,value)=>"$('chat-mode').disabled = Boolean(("+value+") || state.relationship?.shared_settings?.configured);");
fs.writeFileSync(appFile,source);
const plugin=path.join(engine,'plugins/desktop_app.py');source=fs.readFileSync(plugin,'utf8').replace('revision="ph1-r34-reply-protocol"','revision="ph1-r35-shared-settings"');fs.writeFileSync(plugin,source);
console.log('R35 shared reminders service / original relation settings; no sticker changes.');
