'use strict';

// Text lookup for windows whose own control labels do not name what the user sees. Windows OCR
// runs locally over the same picture the model was given, so this costs no extra model round trip
// and no word of that picture leaves the process: only the box that matched, which the caller maps
// back to a screen point and re-tests before anything is clicked.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mapNormalizedPoint, NORMALIZED_COORDINATE_MAX } = require('./computer-geometry');

const OCR_SCRIPT = 'windows-ocr.ps1';
// One-shot helper: a cold powershell plus WinRT OCR measured at ~0.4-0.6s on this machine.
// The budget is generous because this only runs on the already-failing lookup path.
const OCR_TIMEOUT_MS = 9000;
const OCR_DATA_URL_PREFIX = 'data:image/png;base64,';
const OCR_STATUSES = Object.freeze([
  'text_found', 'text_missing', 'text_ambiguous',
  'image_missing', 'text_invalid', 'ocr_unavailable', 'invalid_argument',
]);
const OCR_RULES = Object.freeze(['exact', 'contains', 'none']);

function integer(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max;
}

function readBox(box, imageWidth, imageHeight) {
  if (!box || typeof box !== 'object' || Array.isArray(box)) return null;
  if (!integer(box.left, 0, imageWidth - 1) || !integer(box.top, 0, imageHeight - 1)) return null;
  if (!integer(box.width, 1, imageWidth) || !integer(box.height, 1, imageHeight)) return null;
  if (!integer(box.centerX, 0, imageWidth - 1) || !integer(box.centerY, 0, imageHeight - 1)) return null;
  if (box.left + box.width > imageWidth || box.top + box.height > imageHeight) return null;
  return Object.freeze({
    left: box.left, top: box.top, width: box.width, height: box.height,
    centerX: box.centerX, centerY: box.centerY,
  });
}

// The helper prints one JSON object and nothing else, but a failed WinRT load can leave a
// PowerShell record on stdout first, so the last line that parses is the one that counts.
function parseOcrResult(stdout) {
  if (typeof stdout !== 'string' || stdout.trim() === '') return null;
  const lines = stdout.split(/\r?\n/).filter((line) => line.trim() !== '');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (!line.startsWith('{')) continue;
    let parsed;
    try { parsed = JSON.parse(line); } catch { continue; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    if (typeof parsed.ok !== 'boolean' || !OCR_STATUSES.includes(parsed.status)) continue;
    const imageWidth = parsed.imageWidth;
    const imageHeight = parsed.imageHeight;
    const found = parsed.status === 'text_found';
    if (found && (!integer(imageWidth, 2, 8192) || !integer(imageHeight, 2, 8192)
        || !OCR_RULES.includes(parsed.rule) || parsed.rule === 'none')) return null;
    if (found && !readBox(parsed.box, imageWidth, imageHeight)) return null;
    return Object.freeze({
      ok: parsed.ok === true && found,
      status: parsed.status,
      rule: OCR_RULES.includes(parsed.rule) ? parsed.rule : 'none',
      matches: integer(parsed.matches, 0, 4096) ? parsed.matches : 0,
      lines: integer(parsed.lines, 0, 100000) ? parsed.lines : 0,
      ms: integer(parsed.ms, 0, 600000) ? parsed.ms : 0,
      engine: typeof parsed.engine === 'string' ? parsed.engine.slice(0, 32) : '',
      box: found ? readBox(parsed.box, imageWidth, imageHeight) : null,
      imageWidth: integer(imageWidth, 2, 8192) ? imageWidth : 0,
      imageHeight: integer(imageHeight, 2, 8192) ? imageHeight : 0,
    });
  }
  return null;
}

// The box is in the pixels of the picture the helper read. That has to be the same picture the
// capture mapping describes, or the projection means nothing: a re-captured or resized frame
// would silently move the point onto another row.
function ocrScreenPoint(result, mapping, clientRect) {
  if (!result || result.ok !== true || !result.box) return null;
  if (!mapping || !integer(mapping.imageWidth, 2, 8192) || !integer(mapping.imageHeight, 2, 8192)) return null;
  if (mapping.imageWidth !== result.imageWidth || mapping.imageHeight !== result.imageHeight) return null;
  const x = Math.round(result.box.centerX * NORMALIZED_COORDINATE_MAX / (result.imageWidth - 1));
  const y = Math.round(result.box.centerY * NORMALIZED_COORDINATE_MAX / (result.imageHeight - 1));
  if (x < 0 || x > NORMALIZED_COORDINATE_MAX || y < 0 || y > NORMALIZED_COORDINATE_MAX) return null;
  return mapNormalizedPoint(mapping, x, y, clientRect);
}

// Diagnostics only: what was recognised stays out of the log, because a line of a window can be
// a person or a chat. Coordinates and counters are enough to tell a miss from a bad projection.
function describeOcrResult(result) {
  if (!result) return 'status=null';
  const box = result.box ? result.box.left + ',' + result.box.top + ' ' + result.box.width + 'x' + result.box.height : 'none';
  return 'status=' + result.status + '; rule=' + result.rule + '; matches=' + result.matches
    + '; lines=' + result.lines + '; ms=' + result.ms + '; engine=' + (result.engine || 'none')
    + '; image=' + result.imageWidth + 'x' + result.imageHeight + '; box=' + box;
}

// The whole lookup: write the picture the model already saw to a temporary file, let the
// one-shot helper read it, project the matched box back onto the screen. Returns null-safe
// data - a missing picture, a crashed helper or a re-captured frame all end as no evidence,
// which leaves the caller on the refusal path it was already on.
async function findTextPoint(options) {
  const settings = options || {};
  const dataUrl = typeof settings.dataUrl === 'string' ? settings.dataUrl : '';
  const text = typeof settings.text === 'string' ? settings.text.trim() : '';
  if (!dataUrl.startsWith(OCR_DATA_URL_PREFIX) || text === '' || text.length > 80) return { ok: false, status: 'no_picture' };
  const base64 = dataUrl.slice(OCR_DATA_URL_PREFIX.length);
  if (!/^[A-Za-z0-9+/=\r\n]+$/.test(base64.slice(0, 64)) || base64.length < 128) return { ok: false, status: 'no_picture' };
  const tempDir = typeof settings.tempDir === 'string' && settings.tempDir ? settings.tempDir : os.tmpdir();
  const scriptPath = typeof settings.scriptPath === 'string' && settings.scriptPath
    ? settings.scriptPath : path.join(__dirname, OCR_SCRIPT);
  const imagePath = path.join(tempDir, 'whale-ocr-' + process.pid + '-' + Date.now() + '.png');
  let stdout = '';
  try {
    fs.writeFileSync(imagePath, Buffer.from(base64, 'base64'));
    const run = typeof settings.runScript === 'function' ? settings.runScript : (args) => {
      const child = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive',
        '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Image', args.imagePath, '-Text', args.text],
      { timeout: Number.isInteger(settings.timeoutMs) ? settings.timeoutMs : OCR_TIMEOUT_MS,
        maxBuffer: 1024 * 1024, windowsHide: true, encoding: 'utf8' });
      return typeof child.stdout === 'string' ? child.stdout : '';
    };
    stdout = run({ imagePath, text }) || '';
  } catch (error) {
    return { ok: false, status: 'ocr_unavailable', error: String(error && error.message ? error.message : error).slice(0, 120) };
  } finally {
    try { fs.rmSync(imagePath, { force: true }); } catch { /* a leftover temp frame is not worth a failure */ }
  }
  const result = parseOcrResult(stdout);
  if (!result) return { ok: false, status: 'ocr_unreadable', result: null };
  const point = ocrScreenPoint(result, settings.mapping, settings.clientRect);
  if (result.ok && !point) return { ok: false, status: 'ocr_off_frame', result, point: null };
  return { ok: result.ok === true && Boolean(point), status: result.status, result, point };
}

module.exports = {
  OCR_DATA_URL_PREFIX,
  OCR_RULES,
  OCR_SCRIPT,
  OCR_STATUSES,
  OCR_TIMEOUT_MS,
  describeOcrResult,
  findTextPoint,
  ocrScreenPoint,
  parseOcrResult,
};
