'use strict';
// Hidden, isolated renderers + loopback synthetic API; no bot, model or native input.
const { app, BrowserWindow } = require('electron');
const fs=require('node:fs'), path=require('node:path'), http=require('node:http'), assert=require('node:assert/strict');
const { pathToFileURL }=require('node:url');
const root=path.resolve(__dirname,'..'), output=path.join(root,'.runtime-cache','unified-management');
fs.mkdirSync(output,{recursive:true}); app.setPath('userData',path.join(output,'profile-'+process.pid));
app.disableHardwareAcceleration(); app.commandLine.appendSwitch('disable-gpu');
const timeout=setTimeout(()=>{process.stderr.write('Offline UI probe timed out\n');app.exit(1);},60000);
const settle=()=>new Promise(resolve=>setTimeout(resolve,160));
async function resize(win,width,height,zoom) {
  win.webContents.setZoomFactor(zoom); win.setContentSize(width,height);
  for(let i=0;i<25;i++) {
    await settle();
    const size=await win.webContents.executeJavaScript('({width:innerWidth,height:innerHeight})');
    if(Math.abs(size.width-width/zoom)<=1&&Math.abs(size.height-height/zoom)<=1) return;
  }
  throw new Error('Viewport did not settle at '+width+'x'+height+' / '+zoom);
}
let profile={version:1,enabled:false,style_id:'original',relationship_kind:'friendship',active_stage:'low',
  stages:Object.fromEntries(['low','medium','high'].map(key=>[key,{tone:'',closeness:'',initiative:'',address:'',emotion:'',boundaries:[],examples:[]}]))};
const roles=[{id:'p_12345678',name:'小鲸（合成测试）'},{id:'p_87654321',name:'第二角色'}];
const relation={enabled:true,tracking_enabled:true,affection:40,trust:30,mood:2,arousal:25,
  level:'熟悉',growth_revision:1,stage_profile_enabled:true,stage_label:'中阶段',stage_selection:'auto',stage_reason:'合成阶段说明',relation_events:[]};
let posts=[];
const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1');
  if(url.pathname.startsWith('/console/api/desktop/')) {
    let body=''; for await(const chunk of req) body+=chunk; const data=body?JSON.parse(body):{};
    if(req.method==='POST') posts.push({operation:url.pathname.split('/').pop(),data});
    const op=url.pathname.split('/').pop();
    if(op==='stage'&&req.method==='POST') profile=data.profile;
    const view={ok:true,persona_id:url.searchParams.get('persona_id')||data.persona_id||roles[0].id,
      persona_name:roles[0].name,revision:'1'.repeat(64),profile,warnings:[]};
    const value=op==='personas'?{ok:true,personas:roles}:op==='history'?{ok:true,messages:[],relationship:relation}
      :op==='stage'?view:op==='stage-preview'?{ok:true,combined:'<script>仅文本</script>\n规则预览',note:'合成预览'}
      :op==='events'?{ok:true,events:[]}:op==='tracking'?{ok:true,relationship:{...relation,tracking_enabled:data.enabled}}
      :{ok:true,relationship:relation};
    res.setHeader('Content-Type','application/json'); res.end(JSON.stringify(value)); return;
  }
  const name=url.pathname==='/console/desktop'?'index.html':url.pathname.split('/').pop();
  const allow=new Set(['index.html','management.css','api.js','management.js','stage-profile-editor.js','relation-events.js','tokens.css']);
  if(!allow.has(name)){res.writeHead(404);res.end();return;}
  res.setHeader('Content-Type',name.endsWith('.html')?'text/html':name.endsWith('.css')?'text/css':'text/javascript');
  res.end(fs.readFileSync(path.join(root,'engine/webadmin/desktop',name)));
});
app.whenReady().then(async()=>{
  const errors=[], results=[], windows=[];
  const make=options=>{
    const win=new BrowserWindow({show:false,width:1100,height:700,...options});
    win.webContents.on('console-message',details=>{if(details.level==='error') errors.push(details.message);});
    windows.push(win); return win;
  };
  try {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const base='http://127.0.0.1:'+server.address().port;
    const main=make({webPreferences:{preload:path.join(__dirname,'relation-layout-preload.cjs'),contextIsolation:true,sandbox:false,nodeIntegration:false,backgroundThrottling:false,offscreen:true}});
    await main.loadURL(pathToFileURL(path.join(root,'ui/index.html')).href);
    const management=make({webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false,backgroundThrottling:false,offscreen:true}});
    await management.loadURL(base+'/console/desktop?theme=pearl&persona_id=p_12345678');
    await management.webContents.executeJavaScript(`(async()=>{
      for(let i=0;i<80&&!document.getElementById('stage-role').value;i++) await new Promise(r=>setTimeout(r,20));
      if(!document.getElementById('stage-role').value) throw new Error('Editor not loaded');
      const tone=document.getElementById('stage-tone'); tone.value='合成阶段草稿'; tone.dispatchEvent(new Event('input',{bubbles:true}));
      document.getElementById('stage-preview').click();
      for(let i=0;i<80&&document.getElementById('stage-preview-output').hidden;i++) await new Promise(r=>setTimeout(r,20));
      if(document.getElementById('stage-preview-text').querySelector('script')) throw new Error('Unsafe preview');
      document.getElementById('stage-save').click();
      for(let i=0;i<80&&whaleStageEditor.hasUnsaved();i++) await new Promise(r=>setTimeout(r,20));
      if(whaleStageEditor.hasUnsaved()) throw new Error('Save failed');
    })()`);
    assert.equal(posts.filter(row=>row.operation==='stage').length,1);
    assert.equal(profile.stages.low.tone,'合成阶段草稿');
    for(const [width,height,zoom] of [[1100,700,1],[900,620,1],[1100,700,1.25],[900,620,1.25]]) {
      for(const theme of ['deepsea','pearl']) {
        await resize(main,width,height,zoom);
        results.push(await main.webContents.executeJavaScript(`(async()=>{
          document.documentElement.dataset.theme='${theme}';setPage('chat');
          document.getElementById('page-chat').style.animation='none';
          const send=document.getElementById('send-button').getBoundingClientRect();
          const list=document.getElementById('message-list').getBoundingClientRect();
          setPage('settings'); const page=document.getElementById('page-settings');
          const last=document.getElementById('save-preferences');last.scrollIntoView({block:'end'});
          const bottom=last.getBoundingClientRect(); const settingsReachable=bottom.top>=0&&bottom.bottom<=innerHeight+1;
          setPage('memory');await whaleMemoryPanel.load();const memory=document.getElementById('page-memory');
          return {kind:'main',theme:'${theme}',width:innerWidth,height:innerHeight,zoom:${zoom},
            chatHeight:list.height,sendReachable:send.bottom<=innerHeight+1,sendWidth:send.width,settingsReachable,
            memoryReachable:memory.scrollWidth<=memory.clientWidth+1,bodyFont:getComputedStyle(document.body).fontFamily};
        })()`));
        await resize(management,width,height,zoom);
        results.push(await management.webContents.executeJavaScript(`(()=>{
          document.documentElement.dataset.theme='${theme}';
          const action=document.getElementById('stage-save');action.scrollIntoView({block:'center'});
          const r=action.getBoundingClientRect();
          return {kind:'management',theme:'${theme}',width:innerWidth,height:innerHeight,zoom:${zoom},
            noHorizontalOverflow:document.documentElement.scrollWidth<=innerWidth+1,
            saveReachable:r.top>=0&&r.bottom<=innerHeight+1,bodyFont:getComputedStyle(document.body).fontFamily};
        })()`));
      }
    }
    for(const result of results) {
      if(result.kind==='main') assert(result.chatHeight>60&&result.sendReachable&&result.sendWidth>=70&&result.settingsReachable&&result.memoryReachable,JSON.stringify(result));
      else assert(result.noHorizontalOverflow&&result.saveReachable,JSON.stringify(result));
    }
    await resize(main,1100,700,1);
    await main.webContents.executeJavaScript("document.documentElement.dataset.theme='pearl';setPage('chat');document.getElementById('page-chat').style.animation='none'");
    await settle();
    fs.writeFileSync(path.join(output,'chat-pearl.png'),(await main.webContents.capturePage()).toPNG());
    await resize(management,1100,700,1);
    await management.webContents.executeJavaScript("document.documentElement.dataset.theme='pearl';scrollTo(0,0)");
    await settle();
    fs.writeFileSync(path.join(output,'console-relations-pearl.png'),(await management.webContents.capturePage()).toPNG());
    assert.equal(errors.length,0,errors.join('\n'));
    fs.writeFileSync(path.join(output,'report.json'),JSON.stringify({results,errors,postOperations:posts.map(row=>row.operation)},null,2));
    process.stdout.write(JSON.stringify({checks:results.length,errors,postOperations:posts.map(row=>row.operation),output})+'\n');
  }catch(error){process.stderr.write(String(error.stack||error)+'\n');process.exitCode=1;}
  finally{clearTimeout(timeout);for(const win of windows)win.destroy();server.close();app.exit(process.exitCode||0);}
});
