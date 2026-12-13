'use strict';
// Narrow candidate-only repair. The trusted release metadata is the authority;
// UI/backend stamps are checked against it again before sealing.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),candidate=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r36-build-identity');
assert(!fs.existsSync(path.join(candidate,'manifest.json')),'R36 already sealed');
const app=path.join(candidate,'stage/app'),metadata=JSON.parse(fs.readFileSync(path.join(app,'package.json'),'utf8'));
const revision=metadata.whaleExperienceRevision;assert.equal(revision,'ph1-r36-build-identity');
function edit(name,before,after){const file=path.join(app,name),source=fs.readFileSync(file,'utf8');assert.equal(source.split(before).length,2,name+' unique anchor');fs.writeFileSync(file,source.replace(before,after));}
edit('desktop/r28-daily-ipc.js',"const PID = /^p_[a-f0-9]{8}$/;", "const BUILD_REVISION = require('../package.json').whaleExperienceRevision;\nconst PID = /^p_[a-f0-9]{8}$/;");
edit('desktop/r28-daily-ipc.js',"result?.revision==='ph1-r30-daily-integration'", "typeof BUILD_REVISION==='string' && BUILD_REVISION.length>0 && result?.revision===BUILD_REVISION");
edit('ui/index.html','data-shared-settings="true"','data-shared-settings="true" data-build-revision="'+revision+'"');
edit('ui/app.js',"configuredGallery: true, revision: 'ph1-r34-reply-protocol',", "configuredGallery: true, revision: document.documentElement.dataset.buildRevision,");
const plugin=path.join(candidate,'bundle/win-unpacked/resources/engine/plugins/desktop_app.py');
let source=fs.readFileSync(plugin,'utf8');assert.equal(source.split('revision="ph1-r35-shared-settings"').length,2);
fs.writeFileSync(plugin,source.replace('revision="ph1-r35-shared-settings"','revision='+JSON.stringify(revision)));
console.log(JSON.stringify({revision,candidateOnly:true,changedBusinessModules:0,stickerChanges:false,realApiCalls:0}));
