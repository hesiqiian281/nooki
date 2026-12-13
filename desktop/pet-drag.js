'use strict';

const DRAG_THRESHOLD = 4;
const MIN_VISIBLE_PIXELS = 48;
const MAX_COORDINATE = 10_000_000;

function isFinitePoint(point) {
  return Number.isFinite(point?.x) && Number.isFinite(point?.y)
    && Math.abs(point.x) <= MAX_COORDINATE && Math.abs(point.y) <= MAX_COORDINATE;
}

function createPetDragSession(senderId, pointer, bounds) {
  if (!Number.isInteger(senderId) || senderId <= 0 || !isFinitePoint(pointer)
      || !Number.isFinite(bounds?.x) || !Number.isFinite(bounds?.y)
      || !Number.isFinite(bounds?.width) || !Number.isFinite(bounds?.height)
      || bounds.width <= 0 || bounds.height <= 0) return null;
  return {
    senderId,
    pointerX: pointer.x,
    pointerY: pointer.y,
    windowX: bounds.x,
    windowY: bounds.y,
    width: bounds.width,
    height: bounds.height,
  };
}

function overlapArea(bounds, area) {
  const width = Math.max(0, Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x));
  const height = Math.max(0, Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y));
  return width * height;
}

function centerDistanceSquared(bounds, area) {
  const x = bounds.x + bounds.width / 2 - (area.x + area.width / 2);
  const y = bounds.y + bounds.height / 2 - (area.y + area.height / 2);
  return x * x + y * y;
}

function clampPetBounds(bounds, workAreas) {
  const validAreas = (Array.isArray(workAreas) ? workAreas : []).filter((area) =>
    Number.isFinite(area?.x) && Number.isFinite(area?.y)
      && Number.isFinite(area?.width) && Number.isFinite(area?.height)
      && area.width > 0 && area.height > 0);
  if (!validAreas.length) return null;

  const area = [...validAreas].sort((left, right) =>
    overlapArea(bounds, right) - overlapArea(bounds, left)
      || centerDistanceSquared(bounds, left) - centerDistanceSquared(bounds, right))[0];
  const visibleX = Math.min(MIN_VISIBLE_PIXELS, bounds.width, area.width);
  const visibleY = Math.min(MIN_VISIBLE_PIXELS, bounds.height, area.height);
  return {
    ...bounds,
    x: Math.max(area.x - bounds.width + visibleX,
      Math.min(bounds.x, area.x + area.width - visibleX)),
    y: Math.max(area.y - bounds.height + visibleY,
      Math.min(bounds.y, area.y + area.height - visibleY)),
  };
}

function updatePetDragSession(session, senderId, pointer, workAreas) {
  if (!session || session.senderId !== senderId || !isFinitePoint(pointer)) return null;
  const dx = pointer.x - session.pointerX;
  const dy = pointer.y - session.pointerY;
  if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return { moved: false, bounds: null };

  const bounds = clampPetBounds({
    x: Math.round(session.windowX + dx),
    y: Math.round(session.windowY + dy),
    width: session.width,
    height: session.height,
  }, workAreas);
  return bounds ? { moved: true, bounds } : null;
}

module.exports = { DRAG_THRESHOLD, MIN_VISIBLE_PIXELS, clampPetBounds, createPetDragSession, updatePetDragSession };
