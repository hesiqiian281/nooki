'use strict';
const crypto=require('node:crypto'),wire=require('./local-code-channel'),parents=require('./project-read-local-parent'),profiles=require('./project-read-view-contract');
const {createCopyAuditPort}=require('./project-read-copy-audit-port'),{createSelectedBodyPort}=require('./project-read-selected-metadata-port');
const {createBodyReview}=require('./project-read-body-review'),{createCapturedScope}=require('./project-read-captured-view');
const {isSourceGate}=require('./project-read-source-gate'),{sourceResult}=require('./project-read-source-result');
const STATE='project-read-owned:state',ACTION='project-read-owned:action';
async function createBodyReadUI(options={}){
  const enabled=options.enabled??false;if(typeof enabled!=='boolean')throw Error('configuration_invalid');if(!enabled)return null;
  const {window,ipcMain,pageURL,app,powerMonitor,backend,recipient,policy,current,chooseSource,confirmMetadata,confirmBody}=options;
  const sourceGate=options.sourceGate;
  if(sourceGate!==undefined&&(!isSourceGate(sourceGate)||Object.hasOwn(options,'chooseSource')))throw Error('configuration_invalid');
  if(!window?.webContents||typeof ipcMain?.handle!=='function'||typeof ipcMain?.removeHandler!=='function'
    ||![sourceGate?.chooseSource||chooseSource,confirmMetadata,confirmBody,current].every(f=>typeof f==='function')||typeof pageURL!=='string')throw Error('configuration_invalid');
  const auditFactory=options.auditFactory||createCopyAuditPort;
  if(typeof auditFactory!=='function')throw Error('configuration_invalid');
  const profile=profiles.createBodyViewProfile({enabled:true}),bodyProfile=profiles.bodyProfile(profile);
  const contents=window.webContents,frame=contents.mainFrame,pid=frame?.processId,route=frame?.routingId;
  const documentRef=crypto.randomBytes(24).toString('hex');
  let audit,auditStarting=null,auditStartFailed=false,parent,owner,source,review,view,busy=false,phase='idle',summary=null,closed=false,retired=false,shutdown=null;
  const handlers=[],listeners=[];
  const auditState=()=>audit?.status()||{started:false,starting:Boolean(auditStarting)&&!auditStartFailed,
    cleanup:auditStartFailed?'unknown':auditStarting?'pending':'complete',error:auditStartFailed?'audit_start_failed':null,terminalVerified:false};
  async function appendAudit(record){
    if(!auditStarting)auditStarting=(async()=>{
      try{audit=await auditFactory({enabled:true,bodyProfile,viewProfile:profile});audit.bindParent(parent);return audit;}
      catch(error){auditStartFailed=true;throw error;}
    })();
    const port=await auditStarting;return port.append(record); // tracked by the SAME original accepted audit Promise
  }
  const auth=e=>!window.isDestroyed()&&!contents.isDestroyed()&&window.webContents===contents&&contents.mainFrame===frame
    &&frame.parent===null&&frame.detached!==true&&frame.processId===pid&&frame.routingId===route&&frame.url===pageURL&&e?.sender===contents&&e?.senderFrame===frame;
  function state(){
    const p=parent.state();if(p.reason!=='none'){phase='stopped';summary=null;}
    let descriptor=null;if(view&&!view.status().closed&&p.reason==='none')try{descriptor=view.describe();}catch{/* original fixed reason */}
    return {documentRef,phase,busy,closed,parent:p,source:source?.state()||null,audit:auditState(),summary,view:descriptor,
      ...(sourceGate?{sourceAdmission:sourceGate.status(),sourceFailure:sourceResult(sourceGate.status())}:{}),
      localReadOnly:true,arbitraryRootsSupported:false,realUserAcceptance:false,productionReady:false};
  }
  async function close(reason='released'){
    if(shutdown)return shutdown;
    retired=true;phase='stopped';summary=null;parent?.dispose(reason);sourceGate?.dispose();
    shutdown=(async()=>{
      if(source)await source.close();if(view)await view.close();if(sourceGate)await sourceGate.settled();if(parent)await parent.settled();if(audit)await audit.close();
      for(const channel of handlers.splice(0))ipcMain.removeHandler(channel);
      for(const [port,event,fn]of listeners.splice(0))port.removeListener(event,fn);
      closed=true;return parent?state():{closed:true};
    })();return shutdown;
  }
  function stopped(reason){retired=true;phase='stopped';summary=null;parent.dispose(reason);}
  try{
    parent=parents.createLocalCopyParent({enabled:true,bodyProfile,viewProfile:profile,window,pageURL,app,powerMonitor,backend,recipient,policy,current,
      chooseSource:sourceGate?sourceGate.chooseSource:chooseSource,confirmMetadata,confirmBody,appendAudit});
    const on=(port,name,fn)=>{port.on(name,fn);listeners.push([port,name,fn]);};
    on(contents,'did-start-navigation',(_e,_u,_p,main)=>{if(main!==false)stopped('document_changed');});
    on(contents,'render-process-gone',()=>stopped('owner_gone'));on(window,'closed',()=>stopped('owner_gone'));
    ipcMain.handle(STATE,(event,args)=>auth(event)&&wire.exact(args,[])?{ok:true,state:state()}:{ok:false,code:'document_changed'});handlers.push(STATE);
    ipcMain.handle(ACTION,async(event,request)=>{
      const deny=code=>({ok:false,code});
      if(!auth(event)||!wire.exact(request,['documentRef','operation','arguments'])||request.documentRef!==documentRef
        ||!['begin','confirm','list','read','search','clear','cancel'].includes(request.operation)||!wire.exact(request.arguments,Object.keys(request.arguments||{})))return deny('arguments_invalid');
      const op=request.operation,args=request.arguments;
      if(['begin','confirm','clear','cancel'].includes(op)&&!wire.exact(args,[]))return deny('arguments_invalid');
      if(op==='cancel'||op==='clear'){stopped(op==='cancel'?'cancelled':'released');
        if(source)await source.close();if(view)await view.close();await parent.settled();return {ok:true,state:state()};}
      if(retired||closed)return deny('parent_retired');if(busy)return deny('busy');busy=true;
      try{
        let result=null;
        if(op==='begin'){
          if(owner)return deny('parent_retired');phase='metadata';const d=parent.descriptor();
          owner=await parent.begin(event,{intentVersion:d.intentVersion,documentRef:d.documentRef,operation:d.operation});
          if(sourceGate)sourceGate.bind({parent,owner,event});
          const scope=await parent.selectScope(owner,event);source=createSelectedBodyPort({enabled:true,parent,owner,scope});await source.readMetadata();
          const made=await createBodyReview({enabled:true,parent,owner,source});review=made.ticket;summary=made.summary;phase='awaiting_body';
        }else if(op==='confirm'){
          if(!owner||!review||phase!=='awaiting_body')return deny('not_selected');
          phase='body_confirmation';const ticket=review;review=null;
          const grant=await parent.requestBodyConsent(owner,source,ticket),capture=await source.capture(grant);
          view=createCapturedScope({enabled:true,parent,owner,capture});summary=null;phase='ready';
        }else{
          if(!view||phase!=='ready')return deny('not_ready');
          result=await view.execute({version:'local-code-snapshot-v1',binding:view.describe().binding,requestId:crypto.randomBytes(24).toString('hex'),operation:op,arguments:args});
        }
        if(!auth(event)||retired||parent.state().reason!=='none')return {ok:false,code:parent.state().reason==='none'?'document_changed':parent.state().reason,state:state()};
        return {ok:true,...(result?{result}:{}),state:state()};
      }catch(error){
        const reason=parent.state().reason;stopped(reason==='none'?'source_unavailable':reason);
        if(source)await source.close();if(view)await view.close();await parent.settled();
        return {ok:false,code:parent.state().reason,state:state(),...(error?.code==='identity_changed'?{sourceReason:'identity_changed'}:{})};
      }finally{busy=false;}
    });handlers.push(ACTION);
    return Object.freeze({state,close,inspect:()=>({parent:parent.state(),source:source?.state()||null,audit:auditState(),auditEvidence:audit?.evidence?.()||null,handlers:handlers.length,listeners:listeners.length,
      ...(sourceGate?{sourceAdmission:sourceGate.status(),sourceFailure:sourceResult(sourceGate.status())}:{})})});
  }catch(error){await close('host_failed');throw error;}
}
module.exports=Object.freeze({createBodyReadUI,STATE,ACTION});
