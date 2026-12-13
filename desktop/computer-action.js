'use strict';

const { mapNormalizedPoint, validRect } = require('./computer-geometry');

const TOOL_TO_ACTION = Object.freeze({
  computer_click: 'click',
  computer_double_click: 'double_click',
  computer_scroll: 'scroll',
  computer_drag: 'drag',
  computer_type_text: 'type_text',
  computer_hotkey: 'hotkey',
});

// DPI bounds are the ones the host already applies to a reported window DPI
// (desktop/computer-geometry-diagnostics.js:59 DPI_MIN=48 / DPI_MAX=768). That module keeps
// them private, so they are repeated here rather than left unenforced: Number.isInteger alone
// accepted 0 and -96, and a binding reporting such a DPI can never be reproduced by the native
// helper, so the action would be issued against geometry that cannot be re-verified.
const DPI_MIN = 48;
const DPI_MAX = 768;

// The expected geometry is carried into the action and trusted by the native helper, so it has
// to be a real rectangle before it leaves here; a bare spread of geometry.windowRect used to
// copy whatever arrived. validRect is the host's existing rectangle contract
// (desktop/computer-geometry.js:7): four integers, positive extents, and zero/width edges
// inside RECT_LIMIT = 32768 px — far beyond any real display topology (3840x2160 per screen),
// and the same bound desktop/computer-geometry.js:4 and diagnostics.js:59 already use.
function validGeometry(geometry) {
  return Boolean(geometry && validRect(geometry.windowRect) && validRect(geometry.clientRect)
    && Number.isInteger(geometry.dpi) && geometry.dpi >= DPI_MIN && geometry.dpi <= DPI_MAX);
}

function mapComputerInputAction(toolName, args, mapping, clientRect, geometry) {
  const type = TOOL_TO_ACTION[toolName];
  if (!type || !args || typeof args !== 'object' || Array.isArray(args)
      || !validGeometry(geometry)) return null;
  const action = {
    type,
    expectedWindowRect: { ...geometry.windowRect },
    expectedClientRect: { ...geometry.clientRect },
    expectedDpi: geometry.dpi,
  };
  const point = (x, y) => mapNormalizedPoint(mapping, x, y, clientRect);
  if (toolName === 'computer_click' || toolName === 'computer_double_click') {
    action.point = point(args.x, args.y);
    if (!action.point) return null;
  } else if (toolName === 'computer_scroll') {
    action.point = point(args.x, args.y);
    if (!action.point || !['up', 'down'].includes(args.direction)
        || !Number.isInteger(args.notches) || args.notches < 1 || args.notches > 5) return null;
    action.direction = args.direction;
    action.notches = args.notches;
  } else if (toolName === 'computer_drag') {
    action.start = point(args.start_x, args.start_y);
    action.end = point(args.end_x, args.end_y);
    if (!action.start || !action.end || !Number.isInteger(args.duration_ms)
        || args.duration_ms < 100 || args.duration_ms > 1500) return null;
    action.durationMs = args.duration_ms;
  } else if (toolName === 'computer_type_text') {
    action.point = point(args.x, args.y);
    if (!action.point || typeof args.text !== 'string' || !args.text.trim() || args.text.length > 280) return null;
    action.text = args.text;
  } else if (toolName === 'computer_hotkey') {
    if (typeof args.combo !== 'string' || args.combo.length > 32) return null;
    action.combo = args.combo.toUpperCase();
  }
  return action;
}

module.exports = { mapComputerInputAction };
