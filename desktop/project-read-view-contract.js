'use strict';
// Main-private extension; the C2 capture-only profile is not widened.
const body=require('./project-read-body-contract'),wire=require('./local-code-channel');
const PROFILES=new WeakMap();
const RECORD='local-copy-parent-view-audit-v1',AUDIT='local-copy-view-audit-v1',PIPE='local-copy-view-audit-pipe-v1';
function createBodyViewProfile(options={}){
  const enabled=options.enabled??false;if(typeof enabled!=='boolean')throw Error('view_profile_invalid');if(!enabled)return null;
  if(!wire.exact(options,['enabled']))throw Error('view_profile_invalid');
  const profile=Object.freeze({});PROFILES.set(profile,body.createBodyReadProfile({enabled:true}));return profile;
}
function bodyProfile(profile){const value=PROFILES.get(profile);if(!value)throw Error('view_profile_invalid');return value;}
module.exports=Object.freeze({createBodyViewProfile,isBodyViewProfile:p=>PROFILES.has(p),bodyProfile,RECORD,AUDIT,PIPE});
