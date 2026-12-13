'use strict';
// Original 8 fake-clock tests, exactly the final sealed R47 module bytes.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict'),asar=require('@electron/asar'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..'),c=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r47-sticker-protocol');
const proof=JSON.parse(fs.readFileSync(path.join(c,'asar-stage-proof.json'),'utf8'));
const bytes=asar.extractFile(path.join(c,'bundle/win-unpacked/resources/app.asar'),'ui\\chat-burst.js');
assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),proof['ui/chat-burst.js']);
const compiled=new Module(path.join(c,'stage/app/ui/chat-burst.js'),module);compiled._compile(bytes.toString(),compiled.id);
const file=path.join(root,'desktop/chat-burst.test.js'),checks=new Module(file,module),baseRequire=checks.require.bind(checks);
checks.require=name=>name==='../ui/chat-burst'?compiled.exports:baseRequire(name);
checks._compile(fs.readFileSync(file,'utf8'),file);
