'use strict';

const path = require('node:path');

const PET_SCHEME = 'whalepet:';
const PET_HOST = 'app';

function resolvePetAssetPath(assetRoot, requestUrl) {
  let url;
  try {
    url = new URL(requestUrl);
  } catch {
    return null;
  }
  if (url.protocol !== PET_SCHEME || url.hostname !== PET_HOST) return null;

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (!decodedPath.startsWith('/') || decodedPath.includes('\0')) return null;

  const root = path.resolve(assetRoot);
  const resolved = path.resolve(root, `.${decodedPath}`);
  const relative = path.relative(root, resolved);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return null;
  }
  return resolved;
}

function petAssetContentType(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  const types = {
    '.css': 'text/css; charset=utf-8',
    '.frag': 'text/plain; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.moc3': 'application/octet-stream',
    '.png': 'image/png',
    '.vert': 'text/plain; charset=utf-8',
  };
  return types[extension] || 'application/octet-stream';
}

module.exports = { PET_HOST, PET_SCHEME, petAssetContentType, resolvePetAssetPath };
