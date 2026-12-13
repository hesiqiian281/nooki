'use strict';
(function (root) {
  const KEY = 'whalebuddy-sidebar-order-v1';
  const allowed = { daily: ['chat', 'surf', 'memory', 'pet'], tools: ['qq', 'console', 'computer', 'screen'] };
  function normalize(saved, group, keys) {
    const valid = group === 'personas' ? keys : (allowed[group] || []).filter(x => keys.includes(x));
    const list = Array.isArray(saved) ? saved.filter(x => typeof x === 'string' && valid.includes(x)) : [];
    return [...new Set([...list, ...valid])];
  }
  function move(keys, from, to) {
    const next = [...keys], a = next.indexOf(from), b = next.indexOf(to);
    if (a < 0 || b < 0) return next;
    next.splice(a, 1); next.splice(b, 0, from); return next;
  }
  function install({ document, storage }) {
    let saved = {}, active = null, suppress = false;
    try { const value = JSON.parse(storage.getItem(KEY)); if (value && typeof value === 'object' && !Array.isArray(value)) saved = value; } catch {}
    const bound = new WeakSet();
    const motions = new Map();
    const key = node => node.dataset.page || node.dataset.personaId;
    const children = group => [...group.children].filter(node => node.tagName === 'BUTTON');
    const persist = () => { try { storage.setItem(KEY, JSON.stringify(saved)); } catch {} };
    function animate(group, before) {
      if (root.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
      for (const node of children(group)) {
        motions.get(node)?.cancel(); motions.delete(node);
        const old = before.get(node), now = node.getBoundingClientRect();
        if (old && Math.abs(old.top - now.top) > 1) motions.set(node, node.animate?.([
          { transform: `translateY(${old.top - now.top}px)` }, { transform: 'translateY(0)' }
        ], { duration: 190, easing: 'cubic-bezier(.2,.75,.3,1)' }));
      }
    }
    function place(group, order, before, quiet = false) {
      const nodes = children(group);
      before ||= new Map(nodes.map(node => [node, node.getBoundingClientRect()]));
      for (const node of nodes) { motions.get(node)?.cancel(); motions.delete(node); node.style.transform = ''; node.style.transition = ''; }
      const map = new Map(nodes.map(node => [key(node), node]));
      for (const id of order) if (map.has(id)) group.append(map.get(id));
      if (!quiet) animate(group, before);
    }
    function preview(item, y) {
      const nodes = children(item.group), boxes = item.boxes, own = boxes.get(item.node);
      const rect = item.group.getBoundingClientRect();
      const delta = Math.max(rect.top - own.top, Math.min(rect.bottom - own.bottom, y - item.y));
      const center = own.top + own.height / 2 + delta;
      const others = nodes.filter(node => node !== item.node);
      // Swap when crossing the halfway boundary between slots, not the
      // neighbor's center (which required dragging a middle item to the edge).
      const ownIndex = nodes.indexOf(item.node);
      const at = others.filter(node => {
        const index = nodes.indexOf(node), other = boxes.get(node);
        const adjacent = boxes.get(nodes[index < ownIndex ? index + 1 : index - 1]);
        const midpoint = (other.top + other.height / 2 + adjacent.top + adjacent.height / 2) / 2;
        return center > midpoint || (center === midpoint && delta > 0);
      }).length;
      const next = others.slice(); next.splice(at, 0, item.node); item.order = next.map(key);
      item.moved ||= Math.abs(delta) > 8;
      for (const node of nodes) {
        const target = boxes.get(nodes[next.indexOf(node)]);
        node.style.transform = `translateY(${node === item.node ? delta : target.top - boxes.get(node).top}px)`;
      }
    }
    function finish(cancelled) {
      if (!active) return;
      const item = active; active = null; root.clearTimeout(item.timer);
      if (item.started) {
        suppress = true;
        root.setTimeout(() => { suppress = false; }, 0);
        // Capture the visible preview BEFORE clearing transforms. Reparent and
        // FLIP from these rectangles in one task, without a snap to old slots.
        const before = new Map(children(item.group).map(node => [node, node.getBoundingClientRect()]));
        item.group.classList.remove('sidebar-dragging');
        // Commit once AFTER capture has been released. Reparenting a captured
        // button during pointermove loses capture in Chromium and cancels drag.
        if (item.node.hasPointerCapture?.(item.pointer)) item.node.releasePointerCapture(item.pointer);
        const changed = !cancelled && item.moved && item.order.join() !== item.before.join();
        place(item.group, changed ? item.order : item.before, before);
        if (changed) { saved[item.group.dataset.orderGroup] = item.order; persist(); }
        item.node.classList.remove('sidebar-reordering');
        item.node.setAttribute('aria-grabbed', 'false');
      }
    }
    function refresh() {
      for (const group of document.querySelectorAll('[data-order-group]')) {
        const nodes = children(group), keys = nodes.map(key), name = group.dataset.orderGroup;
        if (active?.group === group) {
          if (active.node.isConnected && keys.join() === active.before.join()) continue;
          finish(true);
        }
        const normalized = normalize(saved[name], name, keys);
        if (keys.join() !== normalized.join()) place(group, normalized, undefined, true);
        if (bound.has(group)) continue;
        bound.add(group);
        group.addEventListener('pointerdown', event => {
          if (event.button !== 0 || active) return;
          const node = event.target.closest('button'); if (!node || node.parentNode !== group) return;
          const item = { group, node, pointer: event.pointerId, x: event.clientX, y: event.clientY,
            before: children(group).map(key), started: false, moved: false };
          item.order = item.before;
          active = item;
          item.timer = root.setTimeout(() => {
            if (active !== item || !node.isConnected) return;
            item.started = true; node.classList.add('sidebar-reordering'); node.setAttribute('aria-grabbed', 'true');
            for (const child of children(group)) { motions.get(child)?.cancel(); motions.delete(child); }
            item.boxes = new Map(children(group).map(child => [child, child.getBoundingClientRect()]));
            group.classList.add('sidebar-dragging');
            for (const child of children(group)) child.style.transition = child === node ? 'none' : 'transform 160ms ease';
            node.setPointerCapture?.(item.pointer);
          }, 450);
        });
        document.addEventListener('pointermove', event => {
          const item = active; if (!item || item.group !== group || event.pointerId !== item.pointer) return;
          if (!item.started) { if (Math.hypot(event.clientX - item.x, event.clientY - item.y) > 8) finish(true); return; }
          event.preventDefault();
          const rect = group.getBoundingClientRect();
          if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) return;
          preview(item, event.clientY);
        });
        group.addEventListener('lostpointercapture', event => { if (active?.pointer === event.pointerId) finish(true); });
        group.addEventListener('keydown', event => {
          if (event.key === 'Escape') { finish(true); return; }
          if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
          const node = event.target.closest('button'), nodes = children(group), index = nodes.indexOf(node);
          if (index < 0) return;
          const target = nodes[index + (event.key === 'ArrowUp' ? -1 : 1)]; if (!target) return;
          event.preventDefault(); place(group, move(nodes.map(key), key(node), key(target)));
          saved[name] = children(group).map(key); persist(); node.focus();
        });
        group.title = '长按拖动排序，仅限本分类；也可按 Alt + 上下方向键。';
      }
    }
    root.addEventListener?.('blur', () => finish(true));
    // Capture also sees releases outside the group or stopped by a button.
    document.addEventListener('pointerup', event => { if (active?.pointer === event.pointerId) finish(false); }, true);
    document.addEventListener('pointercancel', event => { if (active?.pointer === event.pointerId) finish(true); }, true);
    document.addEventListener('click', event => {
      if (suppress) { suppress = false; event.preventDefault(); event.stopImmediatePropagation(); }
    }, true);
    document.addEventListener('keydown', event => { if (event.key === 'Escape') finish(true); });
    refresh(); return { refresh };
  }
  const api = { normalize, move, install };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.whaleSidebarOrder = Object.freeze(api);
})(typeof window === 'undefined' ? globalThis : window);
