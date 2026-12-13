'use strict';
// Fixed own-source probes only, no caller path/model/policy options.
const R3_CASES=Object.freeze(['normal','metadata-denied','body-denied','late-body-cancel','source-change','navigation',
  'window-close','renderer-crash','stale-ref','close-idle','audit-failure','source-root-mismatch','source-cancel',
  'source-revision-change','late-source-cancel','budget-exhausted','source-death','candidate-before-body','candidate-after-capture',
  'source-approval-denied','source-approval-error','late-source-approval-cancel']);
function expectedR3Exit(scenario){
  if(!R3_CASES.includes(scenario))throw Error('launch_request_invalid');
  return ['source-death','audit-failure'].includes(scenario)?3:['source-change','source-root-mismatch','source-revision-change','source-approval-denied','source-approval-error'].includes(scenario)?1:0;
}
module.exports=Object.freeze({R3_CASES,expectedR3Exit});
