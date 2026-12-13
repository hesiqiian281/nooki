'use strict';
const token=require('node:crypto').randomBytes(32).toString('hex');
module.exports={token};
