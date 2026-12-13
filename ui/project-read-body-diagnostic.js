'use strict';
(()=>{
  const el=id=>document.getElementById(id),api=window.ownedProjectRead;
  let state=null,root=null,dir=null,listCursor=null,searchCursor=null,file=null,offset=0,busy=false,epoch=0,retiring=false,lastError=null;
  const clear=()=>{for(const id of ['text','matches','entries'])el(id).textContent='';el('filename').textContent='尚未选择文件';file=null;offset=0;root=null;dir=null;listCursor=searchCursor=null;};
  function show(s){if(retiring&&s.phase!=='stopped')return;state=s;if(!s.view)clear();else root=s.view.rootDirRef;
    const ready=s.phase==='ready'&&Boolean(s.view);el('begin').disabled=s.phase!=='idle'||busy;el('confirm').disabled=s.phase!=='awaiting_body'||busy;
    for(const id of ['root','search'])el(id).disabled=!ready||busy;el('more').disabled=!ready||!listCursor||busy;el('searchMore').disabled=!ready||!searchCursor||busy;el('next').disabled=!ready||!file||busy;
    const independent=document.documentElement.dataset.sourceMode==='independent-copy';
    el('status').textContent=({'idle':independent?'就绪，请开始核对固定副本':'就绪，请核对本次样例','metadata':'正在核对元数据','awaiting_body':'元数据已核对，正文尚未读取','body_confirmation':'等待正文确认','ready':'正文已在本窗口可读','stopped':'本次任务已停止，内容已清除'})[s.phase]||s.phase;
    if(s.phase==='metadata'&&s.sourceAdmission?.phase==='confirming_source')el('status').textContent='等待来源范围确认，尚未打开目录选择器';
    if(s.phase==='metadata'&&s.sourceAdmission?.phase==='picking')el('status').textContent='等待选择本次约定的根，正文尚未读取';
    if(lastError)el('status').textContent+=`；操作未完成：${lastError}`;
    if(s.sourceFailure)el('status').textContent+=`；${s.sourceFailure.message}`;
    el('facts').textContent=`原因：${s.parent.reason}；动作 ${s.parent.actionsUsed}/${s.parent.maxActions}；正文物理读取 ${s.parent.io.readBytes} 字节；回收 ${s.parent.cleanup}。`;
  }
  async function action(op,args={}){if(!state)return null;const revision=epoch;lastError=null;const r=await api.action(state.documentRef,op,args);if(revision!==epoch)return null;
    if(!r.ok)lastError=r.code;else if(r.result&&!r.result.ok)lastError=r.result.code;if(r.state)show(r.state);return r;}
  async function run(fn){if(busy)return;busy=true;if(state)show(state);try{await fn();}catch{clear();el('status').textContent='主机连接已结束，未重试。';}finally{busy=false;if(state)show(state);}}
  async function list(ref,cursor=null){const r=await action('list',{dirRef:ref,pageSize:8,cursor});if(!r?.result?.ok)return;
    dir=ref;listCursor=r.result.result.nextCursor;if(!cursor)el('entries').textContent='';
    for(const row of r.result.result.entries){const li=document.createElement('li'),button=document.createElement('button');button.textContent=`${row.kind==='directory'?'目录':'文件'} ${row.name}`;
      button.onclick=()=>run(async()=>{if(row.kind==='directory')await list(row.ref);else{file=row.ref;offset=0;el('text').textContent='';el('filename').textContent=row.relativePath;await read();}});li.append(button);el('entries').append(li);}}
  async function read(){if(!file)return;const r=await action('read',{fileRef:file,offset,maxBytes:4096});if(!r?.result?.ok)return;
    const value=r.result.result;el('text').textContent+=value.text;offset=value.nextOffset;if(value.eof)file=null;}
  async function search(cursor=null){const r=await action('search',{dirRef:root,query:el('query').value,maxMatches:8,cursor});if(!r?.result?.ok)return;
    const value=r.result.result;searchCursor=value.nextCursor;if(!cursor)el('matches').textContent='';for(const hit of value.matches)el('matches').textContent+=`${hit.relativePath}:${hit.line} ${hit.match}\n`;}
  el('begin').onclick=()=>run(()=>action('begin'));el('confirm').onclick=()=>run(async()=>{await action('confirm');if(root)await list(root);});
  function stop(op){epoch++;retiring=true;clear();for(const id of ['begin','confirm','root','search','more','searchMore','next'])el(id).disabled=true;void action(op);}
  el('clear').onclick=()=>stop('clear');el('cancel').onclick=()=>stop('cancel');
  el('root').onclick=()=>run(()=>list(root));el('more').onclick=()=>run(()=>list(dir,listCursor));el('next').onclick=()=>run(read);el('search').onclick=()=>run(()=>search());el('searchMore').onclick=()=>run(()=>search(searchCursor));
  async function poll(){const revision=epoch;try{const r=await api.state();if(revision!==epoch)return;if(r.ok)show(r.state);else{clear();el('status').textContent='页面身份已失效，内容已清除。';}}catch{clear();}finally{setTimeout(poll,300);}}
  void poll();
})();
