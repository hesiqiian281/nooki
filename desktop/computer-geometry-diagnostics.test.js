'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { GEOMETRY_KEYS, GEOMETRY_STAGES, normalizeNativeGeometry, buildGeometryDiagnostics,
  geometryDiagnosticsDigest, describeGeometryDiagnostics } = require('./computer-geometry-diagnostics');

const native = over => ({ windowRect: { x: 1000, y: 60, width: 816, height: 601 },
  clientRect: { x: 1000, y: 100, width: 800, height: 561 },
  monitorRect: { x: 0, y: 0, width: 2560, height: 1440 },
  dpi: 144, requestedX: 1399, requestedY: 380, pointInWindow: true, pointInClient: false,
  foreground: true, ...over });
const build = over => buildGeometryDiagnostics({ stage: 'point_outside_client',
  mapping: { kind: 'client', scaleX: 1, scaleY: 1 }, imageWidth: 800, imageHeight: 561,
  request: { normX: 500, normY: 500, imageX: 399, imageY: 280, screenX: 1399, screenY: 380 },
  expected: { expWindowRect: { x: 1000, y: 60, width: 816, height: 601 },
    expClientRect: { x: 1000, y: 100, width: 800, height: 561 }, expDpi: 144 },
  native: native(), inputIssued: false, displayDevice: '\\?\\DISPLAY1', ...over });

test('a refusal becomes a bounded record of numbers and enums with an exact key set', () => {
  const value = build();
  assert.deepEqual(Object.keys(value).sort(), [...GEOMETRY_KEYS].sort());
  assert.equal(value.v, 1); assert.equal(value.stage, 'point_outside_client'); assert.equal(value.mapping, 'client');
  assert.equal(value.imgW, 800); assert.equal(value.imgH, 561);
  assert.equal(value.scaleX10k, 10000); assert.equal(value.normX, 500); assert.equal(value.scrX, 1399);
  assert.equal(value.expCliX, 1000); assert.equal(value.actCliW, 800); assert.equal(value.expDpi, 144);
  assert.equal(value.inCli, 0); assert.equal(value.fg, 1); assert.equal(value.issued, 0);
  assert.match(value.dispHash, /^[a-f0-9]{16}$/);
  // The offset answers "by how much": this point sits 401 past the right edge.
  assert.equal(value.offR, 1399 - (1000 + 800));
  assert.equal(value.offB, 380 - (100 + 561));
  for (const [key, entry] of Object.entries(value))
    assert.ok(entry === null || typeof entry === 'number' || typeof entry === 'string', `${key} carried an object`);
});

test('issued evidence distinguishes delivered, rejected and uncertain inputs without guessing', () => {
  for (const [inputIssued, expected] of [[true, 1], [false, 0], [null, null]]) {
    const value = build({ inputIssued }); assert.equal(value.issued, expected);
    assert.match(describeGeometryDiagnostics(value), expected === null ? /已发出输入=未测到/ : new RegExp(`已发出输入=${expected}`));
  }
});

test('no native text can ride this channel: unknown statuses collapse and extra fields are ignored', () => {
  // A status the allowlist does not know becomes `unknown`, never the raw string.
  for (const stage of ['secret_document_name', 'C:\\Users\\me\\notes.txt', '', null, undefined, 42, {}])
    assert.equal(build({ stage }).stage, 'unknown', JSON.stringify(stage));
  for (const stage of GEOMETRY_STAGES) assert.equal(build({ stage }).stage, stage, stage);
  // An unknown mapping kind collapses to `none`.
  for (const kind of ['client-ish', '', 'C:\\x', null]) assert.equal(build({ mapping: { kind } }).mapping, 'none', String(kind));
  // Leaked fields in the native block are dropped, not forwarded.
  const leaked = build({ native: native({ title: 'Secret Document.txt', path: 'C:\\Users\\me\\notes.txt',
    password: 'hunter2', processId: 4242 }) });
  const flat = JSON.stringify(leaked) + describeGeometryDiagnostics(leaked);
  for (const secret of ['Secret', 'notes.txt', 'hunter2', '4242', 'C:\\Users']) {
    assert.equal(flat.includes(secret), false, secret);
  }
  // The native block itself refuses to keep them either.
  assert.deepEqual(Object.keys(normalizeNativeGeometry(native({ title: 'x' }))).sort(),
    ['cliH', 'cliW', 'cliX', 'cliY', 'dpi', 'foreground', 'inClient', 'inWindow', 'monH', 'monW', 'monX', 'monY',
      'winH', 'winW', 'winX', 'winY', 'x', 'y'].sort());
});

test('out-of-range or malformed measurements become null rather than being guessed', () => {
  const value = build({ imageWidth: 0, imageHeight: 999999, mapping: { kind: 'client', scaleX: -1, scaleY: 1e9 },
    request: { normX: 5000, normY: -1, imageX: 1e9, imageY: 2, screenX: 1, screenY: null },
    expected: { expWindowRect: { x: 0, y: 0, width: 0, height: 10 }, expClientRect: null, expDpi: 5 },
    native: native({ dpi: 5000, requestedX: 1e9, pointInClient: 'yes' }), displayDevice: 42 });
  assert.equal(value.imgW, null); assert.equal(value.imgH, null);
  assert.equal(value.scaleX10k, null); assert.equal(value.scaleY10k, null);
  assert.equal(value.normX, null); assert.equal(value.normY, null); assert.equal(value.imgX, null);
  assert.equal(value.scrY, null);
  assert.equal(value.expWinX, null); assert.equal(value.expWinW, null); // an unusable rect is not half-reported
  assert.equal(value.expCliX, null); assert.equal(value.expCliW, null);
  assert.equal(value.expDpi, null);
  // An unusable DPI is refused while a still-valid rect is reported as measured.
  assert.equal(value.actDpi, null); assert.equal(value.actCliX, 1000); assert.equal(value.actCliW, 800);
  // A non-boolean flag is not coerced either way.
  assert.equal(value.inCli, null);
  assert.equal(value.dispHash, null);
  // A rect whose right edge leaves the sane window space is dropped entirely.
  const wide = build({ native: native({ clientRect: { x: 32700, y: 0, width: 800, height: 100 } }) });
  assert.equal(wide.actCliX, null); assert.equal(wide.actCliW, null);
});

test('offsets are only computed when both the point and the real client area were measured', () => {
  const noNative = build({ native: null });
  assert.equal(noNative.actCliX, null); assert.equal(noNative.offL, null); assert.equal(noNative.offR, null);
  const noPoint = build({ request: { normX: 1, normY: 1 } });
  assert.equal(noPoint.scrX, null); assert.equal(noPoint.offL, null); assert.equal(noPoint.offR, null);
  const inside = build({ request: { normX: 10, normY: 10, screenX: 1100, screenY: 200 } });
  assert.equal(inside.offL, 100); assert.equal(inside.offT, 100);
  assert.equal(inside.offR, 1100 - 1800); assert.equal(inside.offB, 200 - 661);
});

test('the digest is stable, changes with any field, and never accepts a malformed record', () => {
  const base = geometryDiagnosticsDigest(build());
  assert.match(base, /^[a-f0-9]{64}$/);
  assert.equal(geometryDiagnosticsDigest(build()), base);
  for (const variant of [build({ stage: 'point_obscured' }), build({ mapping: { kind: 'window', scaleX: 1, scaleY: 1 } }),
    build({ imageWidth: 801, imageHeight: 561 }), build({ inputIssued: true }),
    build({ native: native({ pointInClient: true }) }), build({ displayDevice: '\\?\\DISPLAY2' })])
    assert.notEqual(geometryDiagnosticsDigest(variant), base);
  assert.equal(geometryDiagnosticsDigest(null), null);
  assert.equal(geometryDiagnosticsDigest({ v: 1 }), null);
  assert.equal(geometryDiagnosticsDigest({ ...build(), extra: 1 }), null);
});

test('the human line is assembled only from those numbers, and explains the failing check', () => {
  const text = describeGeometryDiagnostics(build());
  assert.match(text, /坐标检查未通过：坐标落在目标客户区之外（point_outside_client）/);
  assert.match(text, /截图 800×561/); assert.match(text, /映射基准 client/);
  assert.match(text, /屏幕 \(1399, 380\)/);
  assert.match(text, /实际客户区 1000,100 800×561 DPI 144/);
  assert.match(text, /右 -401/);
  assert.match(text, /已发出输入=0/);
  for (const stage of GEOMETRY_STAGES) {
    const line = describeGeometryDiagnostics(build({ stage }));
    assert.equal(typeof line, 'string'); assert.ok(line.length > 0); assert.match(line, /坐标检查未通过/);
  }
  // Every cause the native helpers can put in `error` must survive the allowlist, or a
  // refusal would be logged as `unknown` and the cause lost again.
  for (const code of ['point_outside_client', 'point_obscured', 'target_not_foreground', 'target_dpi_changed',
    'lease_owner_changed', 'lease_runtime_changed', 'lease_process_changed', 'action_not_allowed',
    'cursor_move_failed', 'input_uncertain']) {
    assert.equal(build({ stage: code }).stage, code, code);
  }
  // Unmeasured pieces say so instead of inventing a value.
  assert.match(describeGeometryDiagnostics(build({ native: null })), /未测到/);
  assert.equal(describeGeometryDiagnostics(null), '');
  assert.equal(describeGeometryDiagnostics({ v: 1 }), '');
});
