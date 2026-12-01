// Drag and drop with a finger, for browsers that only drag with a mouse (Firefox for Android).
// Chrome for Android and Safari on iOS drag [draggable] elements with a long press themselves.
//
// Hold a draggable item for a moment, then move: the app's own dragstart / dragenter / dragover /
// dragleave / drop / dragend handlers (boards, Calendar, the sidebar) receive the same events a mouse
// drag would send, sharing one data store, so nothing else needs a touch version. Moving straight away
// still scrolls, and holding still lets the browser's long-press menu open, as before.

const HOLD = 250; // ms before a move counts as dragging (the browser's long-press menu comes at ~500)
const SLOP = 10;  // px a finger may wander while holding
const EDGE = 48;  // px from a scroll area's edge where dragging scrolls it
const SPEED = 600; // px a second at the very edge

/** True where fingers can't drag [draggable] elements natively. `tickmark:touchDrag` in localStorage
 *  ('on' / 'off') overrides the guess (used by the browser checks). */
export function needsTouchDrag(nav = globalThis.navigator, store = globalThis.localStorage) {
  let forced = null;
  try { forced = store?.getItem('tickmark:touchDrag'); } catch {}
  if (forced === 'on') return true;
  if (forced === 'off') return false;
  const ua = nav?.userAgent || '';
  return /Android/.test(ua) && /Firefox\//.test(ua) && !/Chrome\//.test(ua);
}

/** The data a drag carries, like the browser's DataTransfer (only what the app uses). */
export function dragData() {
  const data = new Map();
  return {
    types: [],
    effectAllowed: 'all',
    dropEffect: 'none',
    setData(type, value) { if (!data.has(type)) this.types.push(type); data.set(type, String(value)); },
    getData(type) { return data.get(type) ?? ''; },
    clearData(type) { if (type == null) { data.clear(); this.types.length = 0; } else if (data.delete(type)) this.types.splice(this.types.indexOf(type), 1); },
    setDragImage() {},
  };
}

function fire(type, target, x, y, dt, related = null) {
  const cancelable = !['dragleave', 'dragend'].includes(type);
  const e = new MouseEvent(type, { bubbles: true, cancelable, composed: true, clientX: x, clientY: y, relatedTarget: related });
  Object.defineProperty(e, 'dataTransfer', { value: dt });
  target.dispatchEvent(e);
  return e;
}

function scroller(el) {
  for (; el && el !== document.documentElement; el = el.parentElement) {
    const s = getComputedStyle(el);
    const y = /(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight;
    const x = /(auto|scroll)/.test(s.overflowX) && el.scrollWidth > el.clientWidth;
    if (x || y) return el;
  }
  return document.scrollingElement;
}

export function initTouchDrag(root = document) {
  document.documentElement.classList.add('touch-drag');
  let t = null; // { id, src, x0, y0, x, y, armed, timer, dragging, dt, over, ok, ghost, raf }

  const reset = () => {
    if (!t) return;
    clearTimeout(t.timer);
    cancelAnimationFrame(t.raf);
    t.ghost?.remove();
    t.src.classList.remove('touch-held');
    for (const [s, snap] of t.unsnapped || []) s.style.scrollSnapType = snap; // snaps to the nearest column again
    t = null;
  };

  root.addEventListener('touchstart', (e) => {
    if (t || e.touches.length !== 1) { if (t && !t.dragging) reset(); return; }
    const src = e.target.closest?.('[draggable="true"]');
    if (!src || e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
    const p = e.touches[0];
    t = { id: p.identifier, src, x0: p.clientX, y0: p.clientY, x: p.clientX, y: p.clientY, armed: false, dragging: false };
    t.timer = setTimeout(() => { if (t) { t.armed = true; src.classList.add('touch-held'); } }, HOLD);
  }, { passive: true });

  root.addEventListener('touchmove', (e) => {
    if (!t) return;
    const p = [...e.changedTouches].find((c) => c.identifier === t.id);
    if (!p) return;
    t.x = p.clientX; t.y = p.clientY;
    if (!t.dragging) {
      if (!t.armed) { if (Math.hypot(t.x - t.x0, t.y - t.y0) > SLOP) reset(); return; } // a scroll
      e.preventDefault();
      if (Math.hypot(t.x - t.x0, t.y - t.y0) <= SLOP / 2) return;
      start();
      if (!t) return;
    }
    e.preventDefault(); // no scrolling under a drag
    move();
  }, { passive: false });

  const end = (e, cancelled) => {
    if (!t || ![...e.changedTouches].some((c) => c.identifier === t.id)) return;
    if (t.dragging) {
      if (e.cancelable) e.preventDefault(); // no click on the dropped item
      if (!cancelled && t.over && t.ok) fire('drop', t.over, t.x, t.y, t.dt);
      else if (t.over) fire('dragleave', t.over, t.x, t.y, t.dt);
      fire('dragend', t.src, t.x, t.y, t.dt);
    }
    reset();
  };
  root.addEventListener('touchend', (e) => end(e, false), { passive: false });
  root.addEventListener('touchcancel', (e) => end(e, true), { passive: false });

  // The long-press menu: let it open while the finger holds still, not once it drags.
  root.addEventListener('contextmenu', (e) => {
    if (t?.dragging) { e.preventDefault(); e.stopImmediatePropagation(); }
    else if (t) reset();
  }, true);

  function start() {
    const src = t.src;
    t.dt = dragData();
    const ev = fire('dragstart', src, t.x0, t.y0, t.dt);
    if (ev.defaultPrevented) return reset();
    t.dragging = true;
    navigator.vibrate?.(10);
    const r = src.getBoundingClientRect();
    const g = src.cloneNode(true);
    g.removeAttribute('id');
    g.classList.remove('dragging', 'touch-held');
    g.classList.add('touch-ghost');
    Object.assign(g.style, { width: r.width + 'px', height: r.height + 'px', left: r.left + 'px', top: r.top + 'px' });
    document.body.append(g);
    t.ghost = g;
    let last = performance.now();
    const tick = (now) => {
      if (!t?.dragging) return;
      autoScroll(Math.min(50, now - last)); last = now;
      t.raf = requestAnimationFrame(tick);
    };
    t.raf = requestAnimationFrame(tick);
  }

  function move() {
    t.ghost.style.transform = `translate(${t.x - t.x0}px, ${t.y - t.y0}px)`;
    const under = document.elementFromPoint(t.x, t.y);
    if (under !== t.over) {
      if (t.over) fire('dragleave', t.over, t.x, t.y, t.dt, under);
      if (under) fire('dragenter', under, t.x, t.y, t.dt, t.over);
      t.over = under;
    }
    t.ok = !!under && fire('dragover', under, t.x, t.y, t.dt).defaultPrevented;
  }

  /** Scroll what's under the finger when it's near that area's edge, for `ms` milliseconds' worth. */
  function autoScroll(ms) {
    const under = t.over || document.elementFromPoint(t.x, t.y);
    const s = scroller(under);
    if (!s) return;
    const r = s === document.scrollingElement ? { left: 0, top: 0, right: innerWidth, bottom: innerHeight } : s.getBoundingClientRect();
    // Faster the nearer the finger is to the edge, up to SPEED px a second whatever the frame rate.
    const speed = (d) => Math.round(SPEED / 1000 * ms * Math.min(1, Math.max(0, (EDGE - d) / EDGE)));
    const sx = speed(t.x - r.left) ? -speed(t.x - r.left) : speed(r.right - t.x);
    const sy = speed(t.y - r.top) ? -speed(t.y - r.top) : speed(r.bottom - t.y);
    if (!sx && !sy) return;
    // Scroll snapping (the phone's board columns) would turn every small step into a whole column.
    t.unsnapped ||= new Map();
    if (!t.unsnapped.has(s)) { t.unsnapped.set(s, s.style.scrollSnapType); s.style.scrollSnapType = 'none'; }
    s.scrollBy(sx, sy);
    move();
  }
}
