'use strict';

const POINTER_TOOLS = new Set(['computer_click', 'computer_double_click', 'computer_drag', 'computer_type_text', 'computer_scroll']);
const BUTTON_TOOLS = new Set(['computer_click', 'computer_double_click', 'computer_drag', 'computer_type_text']);
function rect(value) {
  return value && ['x', 'y', 'width', 'height'].every(key => Number.isFinite(value[key]) && Math.abs(value[key]) <= 1e7)
    && value.width > 0 && value.height > 0 ? value : null;
}

// Conservative heuristic for custom-drawn/unlabelled caption buttons, NOT a
// claim to recognize a close button. Use the physical WHOLE window, never the
// image or zoom corner. Named UIA controls are protected separately by policy.
function isWindowControlPoint(tool, point, binding) {
  const window = rect(binding?.windowRect), dpi = binding?.dpi;
  if (!BUTTON_TOOLS.has(tool) || !window || !Number.isFinite(dpi) || dpi < 48 || dpi > 768
      || !Number.isFinite(point?.screenX) || !Number.isFinite(point?.screenY)) return false;
  const scale = dpi / 96;
  const width = Math.min(138 * scale, window.width / 3);
  const height = Math.min(48 * scale, window.height / 5);
  return point.screenX >= window.x + window.width - width && point.screenX < window.x + window.width
    && point.screenY >= window.y && point.screenY < window.y + height;
}

// Local structural evidence only. Whitelist strings and bounded numeric geometry;
// never serialize a task, label, title, user text, path or screenshot.
function pointerIssuedDiagnostic(tool, args, mapped, mapping, binding) {
  if (!POINTER_TOOLS.has(tool)) return '';
  const number = value => Number.isFinite(value) && Math.abs(value) <= 1e7 ? Math.round(value) : '?';
  const pair = (x, y) => `${number(x)},${number(y)}`;
  const rectangle = value => rect(value) ? ['x', 'y', 'width', 'height'].map(key => number(value[key])).join(',') : '?';
  const view = ['zoom', 'client', 'window'].includes(mapping?.kind) ? mapping.kind : 'unknown';
  const points = mapped?.start && mapped?.end ? [mapped.start, mapped.end] : [mapped?.point];
  const normalized = tool === 'computer_drag' ? [pair(args?.start_x, args?.start_y), pair(args?.end_x, args?.end_y)] : [pair(args?.x, args?.y)];
  return `tool=${tool}; view=${view}; norm=${normalized.join('>')}; image=${pair(mapping?.imageWidth, mapping?.imageHeight)}`
    + `; pixel=${points.map(point => pair(point?.imageX, point?.imageY)).join('>')}`
    + `; screen=${points.map(point => pair(point?.screenX, point?.screenY)).join('>')}`
    + `; viewRect=${rectangle(mapping?.screenRect)}; windowRect=${rectangle(binding?.windowRect)}`
    + `; clientRect=${rectangle(binding?.clientRect)}; dpi=${number(binding?.dpi)}`;
}

function observationFailureDiagnostic(result) {
  const allowed = new Set(['target_changed', 'target_closed', 'target_not_visible', 'target_not_foreground',
    'target_geometry_changed', 'target_dpi_changed', 'locked', 'cancelled', 'timeout', 'capture_failed',
    'capture_empty', 'lease_refresh_failed', 'paused']);
  return allowed.has(result?.status) ? result.status : allowed.has(result?.error) ? result.error : 'observation_unknown';
}

module.exports = { isWindowControlPoint, pointerIssuedDiagnostic, observationFailureDiagnostic };
