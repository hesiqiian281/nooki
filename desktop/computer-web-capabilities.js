'use strict';
// Static declarations only, never runtime authority. Both runtimes read the
// SAME engine resource (already included by the engine extraResources rule).
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
function manifestPath(moduleDir = __dirname, resources = process.resourcesPath) {
  const packaged = resources && /[\\/]app(?:\.asar(?:\.unpacked)?)?[\\/]desktop$/.test(moduleDir);
  return path.join(packaged ? resources : path.resolve(moduleDir, '..'), 'engine', 'core', 'computer_web_capabilities.json');
}
const bytes = fs.readFileSync(manifestPath());
const raw = JSON.parse(bytes.toString('utf8'));
if (bytes.length > 4096 || raw.version !== 1 || Object.keys(raw).sort().join() !== 'prepare,version'
    || raw.prepare?.name !== 'web_prepare_site_submit' || raw.prepare.receiptKind !== 'site_transaction_prepared'
    || raw.prepare.resultKey !== 'sitePreparation' || typeof raw.prepare.description !== 'string'
    || raw.prepare.contentCategory !== 'bounded-site-preparation-status'
    || JSON.stringify(raw.prepare.parameters) !== '{"type":"object","additionalProperties":false,"required":[],"properties":{}}') throw Error('web_capability_manifest_denied');
const PREPARE = Object.freeze({ ...raw.prepare, parameters: Object.freeze({ ...raw.prepare.parameters,
  required: Object.freeze([]), properties: Object.freeze({}) }) });
const MANIFEST = Object.freeze({ version: raw.version, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
module.exports = { PREPARE, MANIFEST, manifestPath };
