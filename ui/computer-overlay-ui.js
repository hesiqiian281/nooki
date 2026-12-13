'use strict';
let seq = 0;
window.whaleDecoration.onUpdate(value => {
  if (!Number.isInteger(value?.seq) || value.seq <= seq || !['observing', 'prepared', 'issued', 'verified', 'paused', 'confirming'].includes(value.phase)) return;
  const rect = value.frame;
  if (!rect || ['x', 'y', 'width', 'height'].some(key => !Number.isFinite(rect[key]) || Math.abs(rect[key]) > 32768)) return;
  seq = value.seq; document.body.dataset.phase = value.phase;
  const frame = document.getElementById('frame');
  Object.assign(frame.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  const label = document.getElementById('label');
  label.hidden = value.labelTop === null; label.style.top = `${Number(value.labelTop) || 0}px`;
  label.textContent = String(value.label || '').slice(0, 50);
  const svg = document.getElementById('markers'); svg.replaceChildren();
  const points = Array.isArray(value.points) ? value.points.slice(0, 2).filter(p => Number.isFinite(p.x) && Number.isFinite(p.y)) : [];
  if (points.length === 2) {
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    ['x1', 'y1', 'x2', 'y2'].forEach((key, index) => line.setAttribute(key, points[Math.floor(index / 2)][index % 2 ? 'y' : 'x'])); svg.append(line);
  }
  points.forEach(point => {
    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    circle.setAttribute('cx', point.x); circle.setAttribute('cy', point.y); circle.setAttribute('r', value.action === 'computer_double_click' ? '13' : '9'); svg.append(circle);
  });
});
