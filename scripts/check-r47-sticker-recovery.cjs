'use strict';
// Reuse the existing tiny DOM fixture; final R47 UI modules, no gallery files.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict'),test=require('node:test'),asar=require('@electron/asar'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..'),c=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r47-sticker-protocol');
const proof=JSON.parse(fs.readFileSync(path.join(c,'asar-stage-proof.json'),'utf8'));
function load(name){const bytes=asar.extractFile(path.join(c,'bundle/win-unpacked/resources/app.asar'),name.replaceAll('/',path.sep));assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),proof[name]);const m=new Module(path.join(c,'stage/app',name),module);m._compile(bytes.toString(),m.id);return m.exports;}
const create=load('ui/r28-daily-ui.js').create,view=load('ui/desktop-sticker-view.js');
const source=fs.readFileSync(path.join(root,'desktop/r28-daily-ui.test.js'),'utf8');
const helpers=source.slice(source.indexOf('class Element'),source.indexOf("test('manual build"))+source.slice(source.indexOf('function fixture('),source.indexOf('function controls('));
const {Element,fixture}=new Function('create','require',`const A='p_12345678',ID='u_'+'a'.repeat(32);${helpers};return {Element,fixture};`)(create,name=>{assert.equal(name,'../ui/desktop-sticker-view');return view;});
const A='p_12345678',ID='u_'+'a'.repeat(32);
for(const failure of ['request_rejected','image_error','image_timeout'])test('sealed desktop sticker '+failure+' keeps notice and permits next message',async()=>{
 let calls=0,acks=0;const timers=[];
 const f=fixture({loadSticker:async()=>{calls++;if(failure==='request_rejected'&&calls===1)throw Error('owned failure');return {asset_id:ID,mime:'image/png',base64:'YWJj'};},stickerPresented:async()=>{acks++;}});
 // Existing create seam only: no wall-clock sleeps or replacement sender.
 const ui=create({createElement:tag=>new Element(tag)},{...f.api},{getPersona:()=>A,isVisible:()=>true,stickerSource:view.source,schedule:fn=>{timers.push(fn);return timers.length;},clear:()=>{}});ui.setPersona(A);
 const first=new Element('div');await ui.renderSticker(first,{personaId:A,messageId:'first',asset_id:ID});
 const firstImage=first.children.find(x=>x.tag==='img');
 if(failure==='image_error')firstImage.events.error();
 if(failure==='image_timeout')timers[0]();
 assert.equal(first.children.some(x=>x.tag==='img'),false);assert.match(first.children[0].textContent,/未能显示，文字回复已保留/);assert.equal(calls,1);assert.equal(acks,0);
 const next=new Element('div');assert.equal(await ui.renderSticker(next,{personaId:A,messageId:'next',asset_id:ID}),true);
 next.children.find(x=>x.tag==='img').events.load();
 assert.equal(calls,2);assert.equal(acks,1);assert.equal(next.children[0].textContent,'');
});
