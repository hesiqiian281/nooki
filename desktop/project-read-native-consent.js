'use strict';
// Trusted main-only dialogs; the renderer has no approval or pathname channel.
const wire=require('./local-code-channel');
function createNativeCopyConfirmations({enabled=false,window,dialog}={}){
  if(typeof enabled!=='boolean')throw Error('configuration_invalid');if(!enabled)return null;
  if(!window||typeof window.isDestroyed!=='function'||typeof dialog?.showMessageBox!=='function')throw Error('configuration_invalid');
  async function ask(detail,message,text){
    if(window.isDestroyed()||detail.signal?.aborted||!Number.isSafeInteger(detail.expiresAtMs)||detail.expiresAtMs<=Date.now())return false;
    const result=await dialog.showMessageBox(window,{type:'question',title:'本次自有副本只读',message,detail:text,
      buttons:['取消','允许本次操作'],defaultId:0,cancelId:0,noLink:true,signal:detail.signal});
    return !window.isDestroyed()&&!detail.signal.aborted&&Date.now()<detail.expiresAtMs
      &&wire.exact(result,['response','checkboxChecked'])&&result.response===1&&result.checkboxChecked===false;
  }
  return Object.freeze({
    async confirmMetadata(d){
      const accepted=await ask(d,'允许核对这些文件的元数据？',`仅核对名称、大小与身份，不读取正文。\n根：${d.rootPath}\n文件：${d.relativeFiles.join('\n')}\n范围摘要：${d.scopeDigest}\n随后读取正文仍需另一次确认。`);
      return {accepted,contractVersion:d.contractVersion,scopeDigest:d.scopeDigest};
    },
    async confirmBody(d){
      const files=d.manifest.files.map(f=>`${f.relative} (${f.byteCount} 字节)`).join('\n');
      const accepted=await ask(d,'允许读取并在本窗口显示这些正文？',`本次最多读取 ${d.manifest.selectedBytes} 字节；不回传模型、不修改或执行文件。\n根：${d.rootPath}\n${files}\n元数据摘要：${d.metadataDigest}\n正文许可摘要：${d.bodyDigest}\n沿用原任务期限和动作额度，不重试。`);
      return {accepted,version:d.version,bodyDigest:d.bodyDigest};
    }
  });
}
module.exports=Object.freeze({createNativeCopyConfirmations});
