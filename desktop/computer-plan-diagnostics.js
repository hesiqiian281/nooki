'use strict';
// Both runtimes read the installed engine resource. Labels cannot grant input.
const fs = require('node:fs'), path = require('node:path');
const { manifestPath } = require('./computer-web-capabilities');
const bytes = fs.readFileSync(path.join(path.dirname(manifestPath()), 'computer_plan_diagnostics.json'));
const raw = JSON.parse(bytes.toString('utf8'));
if (bytes.length > 8192 || Object.keys(raw).sort().join() !== 'messages,version' || raw.version !== 1
    || !raw.messages || typeof raw.messages !== 'object' || Array.isArray(raw.messages)
    || Object.keys(raw.messages).length !== 14
    || Object.entries(raw.messages).some(([key, value]) => !/^web_plan_[a-z_]{1,32}$/.test(key)
      || typeof value !== 'string' || value.length < 1 || value.length > 160)) throw Error('plan_diagnostic_catalogue_denied');
const PLAN_FAILURE_MESSAGES = Object.freeze({ ...raw.messages });
const isPlanFailureCode = value => typeof value === 'string' && Object.hasOwn(PLAN_FAILURE_MESSAGES, value);
module.exports = { PLAN_FAILURE_MESSAGES, isPlanFailureCode };
