'use strict';
// Main-process activity metadata only; no message text or renderer-supplied busy flags.
let personaId='',epoch=0,busy=0;
function select(pid){if(typeof pid!=='string'||!/^p_[a-f0-9]{8}$/.test(pid)){personaId='';epoch++;return current();}if(pid!==personaId){personaId=pid;epoch++;}return current();}
function begin(pid){if(pid!==personaId)select(pid);busy++;epoch++;let ended=false;return()=>{if(!ended){ended=true;busy=Math.max(0,busy-1);epoch++;}};}
function current(){return{personaId,epoch,busy:busy>0};}
function touch(){epoch++;return current();}
module.exports={select,begin,current,touch};
