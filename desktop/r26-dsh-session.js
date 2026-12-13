'use strict';
let active=null;
function bind(bridge){if(active)throw Error('session_already_bound');active=bridge;}
async function decision(payload){return active ? active.decide(payload) : null;}
async function invalidate(){if(active)await active.invalidate();}
module.exports={bind,decision,invalidate};
