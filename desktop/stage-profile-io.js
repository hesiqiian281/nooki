'use strict';

const fs = require('node:fs/promises');
const MAX_BYTES = 64 * 1024;
const validId = value => typeof value === 'string' && /^p_[a-f0-9]{8}$/.test(value);
function bodyFor(payload, kind) {
  if (!payload || !validId(payload.personaId)) throw new Error('请选择一个独立角色。');
  if (!payload.profile || typeof payload.profile !== 'object' || Array.isArray(payload.profile)) throw new Error('阶段配置必须是对象。');
  const value = { persona_id: payload.personaId, profile: payload.profile };
  if (kind === 'save') {
    if (typeof payload.revision !== 'string' || !/^[a-f0-9]{64}$/.test(payload.revision)) throw new Error('保存版本标识无效。');
    value.revision = payload.revision;
  } else if (kind === 'preview') {
    if (!['low', 'medium', 'high'].includes(payload.stage)
        || !['work', 'hybrid', 'companion'].includes(payload.mode)) throw new Error('预览阶段或模式无效。');
    value.stage = payload.stage;
    value.mode = payload.mode;
  } else throw new Error('不支持的阶段操作。');
  const body = JSON.stringify(value);
  if (Buffer.byteLength(body) > MAX_BYTES) throw new Error('阶段配置超过 64 KB。');
  return body;
}
function encodeBundle(bundle) {
  if (!bundle || bundle.format !== 'whale-stage-profile' || bundle.version !== 1
      || !bundle.profile || Array.isArray(bundle.profile) || typeof bundle.profile !== 'object') {
    throw new Error('不是有效的阶段配置文件。');
  }
  const bytes = Buffer.from(JSON.stringify(bundle, null, 2), 'utf8');
  if (bytes.length > MAX_BYTES) throw new Error('阶段配置超过 64 KB。');
  return bytes;
}
async function readBundle(file) {
  if (typeof file !== 'string' || !/\.json$/i.test(file)) throw new Error('请选择 JSON 阶段配置文件。');
  // The path must come from the native chooser, never a renderer payload.
  const handle = await fs.open(file, 'r');
  try {
    if (!(await handle.stat()).isFile()) throw new Error('请选择普通文件。');
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > MAX_BYTES) throw new Error('阶段配置超过 64 KB。');
    const bundle = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size)).replace(/^\uFEFF/, ''));
    encodeBundle(bundle);
    return bundle;
  } finally { await handle.close(); }
}
module.exports = { MAX_BYTES, validId, bodyFor, encodeBundle, readBundle };
