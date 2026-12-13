'use strict';
const fs = require('node:fs'), path = require('node:path');
const test = require('node:test'), assert = require('node:assert/strict');
const { normalizePreferences, DEFAULT_PREFERENCES } = require('./preferences');
const read = file => fs.readFileSync(path.join(__dirname,'..',file),'utf8');
test('themes are explicit, safe by default, and persisted by preference normalization', () => {
  assert.equal(DEFAULT_PREFERENCES.theme,'deepsea');
  assert.equal(normalizePreferences({theme:'pearl'}).theme,'light');
  assert.equal(normalizePreferences({theme:'light'}).theme,'light');
  for (const theme of ['system','PEARL','pearl ','url(evil)',{},null,[]]) assert.equal(normalizePreferences({theme}).theme,'deepsea');
});
test('palette copies match and all transformed stylesheet colour references resolve', () => {
  const palette=read('ui/tokens.css');
  assert.equal(palette,read('engine/webadmin/desktop/tokens.css'));
  const declared = new Set([...palette.matchAll(/(--paint-[a-f\d]+):/g)].map(row=>row[1]));
  for (const file of ['app','chat','preferences','memory','screen','layout-fixes','pet']) {
    const css=read('ui/'+file+'.css');
    for(const [,name] of css.matchAll(/var\((--paint-[a-f\d]+)\)/g)) assert(declared.has(name),file+': '+name);
  }
  assert.match(palette,/data-theme="light"/);
  assert.match(read('ui/index.html'),/tokens.css/); assert.match(read('ui/pet.html'),/tokens.css/);
});
test('stage and evidence management have a single console UI, no hidden settings duplicate', () => {
  const ui=read('ui/index.html'), consoleUI=read('engine/webadmin/desktop/index.html');
  assert(!ui.includes('id="stage-profile-editor"'));
  assert(!ui.includes('id="relation-events-panel"'));
  assert(consoleUI.includes('id="stage-profile-editor"'));
  assert(consoleUI.includes('id="relation-events-panel"'));
  assert.match(ui,/data-page="memory"/);
  assert.match(ui,/id="open-relationship"/);
  assert(!ui.includes('class="eyebrow"'));
  for (const text of [ui,consoleUI]) {
    const ids=[...text.matchAll(/\bid="([^"]+)"/g)].map(row=>row[1]);
    assert.equal(ids.length,new Set(ids).size);
  }
});
test('console management bridge is bounded and exposes no Electron or computer control', () => {
  const source=read('engine/webadmin/desktop/api.js');
  assert(!source.includes('ipcRenderer')); assert(!source.includes('/app/api/'));
  assert.match(source,/console\/api\/desktop\//);
  assert.match(source,/AbortSignal.timeout\(15000\)/);
  assert.match(read('ui/app.js'),/event.origin !== new URL\(state.baseUrl\).origin/);
});
test('management page normalizes theme and keeps the exact source and origin gate', async () => {
  const vm=require('node:vm'), source=read('engine/webadmin/desktop/management.js');
  function harness(search=''){
    const elements=new Map(), listeners={};
    const element=id=>{ if(!elements.has(id)) elements.set(id,{id,href:'',value:'',checked:false,disabled:false,textContent:'',addEventListener(){},append(){}}); return elements.get(id); };
    const document={ documentElement:{dataset:{}}, getElementById:element, createElement:()=>({value:'',textContent:''}) };
    const window={ parent:{postMessage(){}}, addEventListener(type,fn){(listeners[type]||(listeners[type]=[])).push(fn);},
      whaleApp:{personas:async()=>({personas:[]}),history:async()=>({messages:[],relationship:null}),setRelationTracking:async()=>({relationship:null})},
      whaleRelationEvents:{bind(){},render(){}}, whaleStageEditor:{hasUnsaved:()=>false,allowUnloadOnce(){},show:async()=>{}} };
    const context={window,document,location:{search,origin:'http://127.0.0.1:18181'},confirm:()=>true,URLSearchParams,URL,Promise,setTimeout,console};
    vm.createContext(context); vm.runInContext(source,context,{filename:'management.js'});
    return { window, theme:()=>document.documentElement.dataset.theme, back:()=>element('management-back').href,
      fire:event=>{ for(const fn of listeners.message||[]) fn(event); } };
  }
  const expectedBack=theme=>'/console?theme='+theme+'#tab-f_relation';
  const light=harness('?theme=light');
  assert.equal(light.theme(),'light'); assert.equal(light.back(),expectedBack('light'));
  const pearl=harness('?theme=pearl');
  assert.equal(pearl.theme(),'light'); assert.equal(pearl.back(),expectedBack('light'));
  for (const bad of ['', '?theme=deepsea ', '?theme=PEARL', '?theme=%3Cscript%3E']) {
    const h=harness(bad); assert.equal(h.theme(),'deepsea',bad); assert.equal(h.back(),expectedBack('deepsea'),bad);
  }
  const h=harness(''), parent=h.window.parent, origin='http://127.0.0.1:18181';
  h.fire({source:parent,origin:'null',data:{type:'whale-theme',theme:'light'}});
  assert.equal(h.theme(),'light'); assert.equal(h.back(),expectedBack('light'));
  h.fire({source:parent,origin,data:{type:'whale-theme',theme:'pearl'}});
  assert.equal(h.theme(),'light'); assert.equal(h.back(),expectedBack('light'));
  h.fire({source:parent,origin,data:{type:'whale-theme',theme:'deepsea'}});
  assert.equal(h.theme(),'deepsea');
  for (const data of [{type:'whale-theme',theme:'evil'},{type:'whale-theme',theme:'light '},{type:'other',theme:'light'},null]) {
    h.fire({source:parent,origin,data}); assert.equal(h.theme(),'deepsea',JSON.stringify(data));
  }
  h.fire({source:{},origin,data:{type:'whale-theme',theme:'light'}});
  assert.equal(h.theme(),'deepsea','wrong source rejected');
  h.fire({source:parent,origin:'https://evil.example',data:{type:'whale-theme',theme:'light'}});
  assert.equal(h.theme(),'deepsea','remote origin rejected');
  h.fire({source:parent,origin:'http://127.0.0.1:18182',data:{type:'whale-theme',theme:'light'}});
  assert.equal(h.theme(),'deepsea','same host wrong port rejected');
  const gate=source.indexOf("['null', location.origin].includes(event.origin)"), apply=source.indexOf('dataset.theme = nextTheme');
  assert(gate>0 && gate<apply,'origin gate stays before apply');
  await new Promise(resolve=>setTimeout(resolve,0));
});
