'use strict';
// R2-C1 review PRECONDITION only. No body grant, dispatch, filesystem or model.
const crypto=require('node:crypto'),wire=require('./local-code-channel');
const {isLocalCopyParent}=require('./project-read-local-parent');
const {heldMetadataView}=require('./project-read-selected-metadata-port');
const VERSION='selected-copy-body-review-v1',TICKETS=new WeakMap(),ATTEMPTED=new WeakSet();
function fail(){const e=new Error('body_review_invalid');e.code='body_review_invalid';throw e;}
const digest=value=>crypto.createHash('sha256').update(wire.encode(value)).digest('hex');
function snapshot(source,parent,owner){const v=heldMetadataView(source,parent,owner);
  const reviewDigest=digest({version:VERSION,sourceRef:v.sourceRef,runId:v.runId,scopeDigest:v.scopeDigest,
    metadataDigest:v.metadata.digest,expiresAtMs:v.expiresAtMs,policyRevision:v.policyRevision,recipientRevision:v.recipientRevision,generation:v.generation});
  return Object.freeze({version:VERSION,reviewDigest,metadataDigest:v.metadata.digest,expiresAtMs:v.expiresAtMs,
    selectedFiles:v.metadata.manifest.files.length,selectedBytes:v.metadata.manifest.selectedBytes,
    sourceLifetime:'same-worker-held-metadata',authorizesBodyRead:false,modelForwardingAllowed:false,sourceWriteAllowed:false,codeExecutionAllowed:false});}
async function createBodyReview(options={}){
  const enabled=options.enabled??false;if(typeof enabled!=='boolean')fail();if(!enabled)return null;
  if(!wire.exact(options,['enabled','parent','owner','source'])||!isLocalCopyParent(options.parent))fail();
  const {parent,owner,source}=options;snapshot(source,parent,owner);
  if(ATTEMPTED.has(source))fail();ATTEMPTED.add(source); // cannot refresh a failed review with a new deadline
  await source.revalidateMetadata();const summary=snapshot(source,parent,owner),ticket=Object.freeze({});
  TICKETS.set(ticket,{parent,owner,source,summary});return Object.freeze({ticket,summary});
}
async function takeBodyReview(options){
  if(!wire.exact(options,['ticket','parent','owner','source']))fail();
  const {ticket,parent,owner,source}=options,row=TICKETS.get(ticket);TICKETS.delete(ticket);
  if(!row||row.parent!==parent||row.owner!==owner||row.source!==source)fail();
  snapshot(source,parent,owner);await source.revalidateMetadata();const fresh=snapshot(source,parent,owner);
  if(fresh.reviewDigest!==row.summary.reviewDigest)fail();return fresh;
}
module.exports=Object.freeze({createBodyReview,takeBodyReview,VERSION});
