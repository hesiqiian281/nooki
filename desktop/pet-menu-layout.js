'use strict';

const PET_BASE_WIDTH = 320;
const PET_MENU_WIDTH = 184;
const PET_MENU_GAP = 12;
const PET_EXPANDED_WIDTH = PET_BASE_WIDTH + PET_MENU_GAP + PET_MENU_WIDTH;

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function getPetMenuBounds(bounds, area, open, currentSide = 'right') {
  if (!bounds || !area || ![bounds.x, bounds.y, bounds.width, bounds.height,
    area.x, area.y, area.width, area.height].every(Number.isFinite)) return null;

  const height = Math.min(Math.round(bounds.height), Math.round(area.height));
  const y = clamp(Math.round(bounds.y), Math.round(area.y), Math.round(area.y + area.height - height));
  if (!open) {
    const side = currentSide === 'left' ? 'left' : 'right';
    const x = side === 'left' ? bounds.x + bounds.width - PET_BASE_WIDTH : bounds.x;
    return {
      bounds: {
        x: clamp(Math.round(x), Math.round(area.x), Math.round(area.x + area.width - PET_BASE_WIDTH)),
        y,
        width: Math.min(PET_BASE_WIDTH, Math.round(area.width)),
        height,
      },
      side,
      shift: 0,
      menuOverlay: false,
    };
  }

  const width = Math.min(PET_EXPANDED_WIDTH, Math.round(area.width));
  const baseWidth = Math.min(PET_BASE_WIDTH, width);
  const shift = Math.max(0, width - baseWidth);
  const leftRoom = bounds.x - area.x;
  const rightRoom = area.x + area.width - (bounds.x + baseWidth);
  const canOpenLeft = leftRoom >= shift;
  const canOpenRight = rightRoom >= shift;
  const side = canOpenRight && currentSide !== 'left'
    ? 'right'
    : canOpenLeft
      ? 'left'
      : canOpenRight
        ? 'right'
        : rightRoom >= leftRoom ? 'right' : 'left';
  const proposedX = side === 'left' ? bounds.x - shift : bounds.x;
  const x = clamp(Math.round(proposedX), Math.round(area.x), Math.round(area.x + area.width - width));

  // Narrow work areas cannot fit the full 184px panel beside the 320px pet.
  // Keep a usable panel width by overlaying it over the artwork in that case.
  return { bounds: { x, y, width, height }, side, shift, menuOverlay: width < PET_EXPANDED_WIDTH };
}

module.exports = { PET_BASE_WIDTH, PET_EXPANDED_WIDTH, getPetMenuBounds };
