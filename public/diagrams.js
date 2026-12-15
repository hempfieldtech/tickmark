// Draws the maths and diagrams that shared/math-md.js found, wherever a note is shown: the preview,
// embeds, descriptions, public pages and the HTML export. The libraries (public/vendor/) load only
// when the page has something to draw.
//
// - Maths: KaTeX, as HTML. `trust` is off, so \href, \includegraphics and \htmlStyle do nothing.
// - Diagrams: Mermaid in a hidden frame (diagram-frame.js). What comes back is shown as a picture
//   (<img>), where a browser runs no scripts, follows no links and loads nothing from outside.
//
// Results are kept by source (and colours), so redrawing an unchanged block costs nothing, and one that
// was drawn before is filled in at once.

const KATEX = '/vendor/katex-0.19.1/';
const MAX_TEX = 5000, MAX_DIAGRAM = 20000, MAX_SVG = 3e6; // characters
const DRAW_MS = 10000;
const KEEP = 80; // results kept of each kind

const remember = (map, k, v) => { map.delete(k); map.set(k, v); if (map.size > KEEP) map.delete(map.keys().next().value); return v; };
const span = (cls, text) => { const s = document.createElement('span'); s.className = cls; s.textContent = text; return s; };

// ---- maths
const texDone = new Map(); // "d|i|m" + tex → { html } or { error }
let katexLoad = null;
function loadKatex() {
  katexLoad ??= (async () => {
    const css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = KATEX + 'katex.min.css';
    const styled = new Promise((r) => { css.onload = css.onerror = r; });
    document.head.prepend(css); // before the app's own styles, which win ties
    await import(KATEX + 'katex.min.js');
    await styled;
    return window.katex;
  })();
  katexLoad.catch(() => { katexLoad = null; }); // offline: the next draw tries again
  return katexLoad;
}
function tex(source, display, output) {
  const key = (output === 'mathml' ? 'm' : '') + (display ? 'd|' : 'i|') + source;
  if (texDone.has(key)) return texDone.get(key);
  if (!window.katex && source.length <= MAX_TEX) return null;
  try {
    if (source.length > MAX_TEX) throw new Error(`Too long to draw (over ${MAX_TEX} characters)`);
    return remember(texDone, key, { html: window.katex.renderToString(source, { displayMode: display, output, trust: false, strict: 'ignore', maxSize: 50, maxExpand: 500, throwOnError: true }) });
  } catch (e) { return remember(texDone, key, { error: String(e?.message || e).replace(/^KaTeX parse error:\s*/, '').slice(0, 200) }); }
}
function fillTex(el, output) {
  const r = tex(el.dataset.tex, el.classList.contains('tm-math-block') || el.classList.contains('tm-math-display'), output);
  if (!r) return false;
  if (r.html) el.innerHTML = r.html;
  else { el.classList.add('tm-math-error'); el.title = r.error; if (el.classList.contains('tm-math-block')) el.append(span('tm-draw-msg', r.error)); }
  el.dataset.drawn = '1';
  return true;
}

// ---- diagrams
const diagramDone = new Map(); // colours + source → { url, w, h, label } or { error }
let frame = null, ready = null, waiting = new Map(), seq = 0, queue = Promise.resolve();
addEventListener('message', (e) => {
  if (!frame || e.source !== frame.contentWindow || e.origin !== location.origin) return;
  if (e.data?.diagramReady) frame.ready();
  else if (e.data?.diagram) { waiting.get(e.data.diagram)?.(e.data); waiting.delete(e.data.diagram); }
});
function dropFrame() { frame?.remove(); frame = ready = null; waiting.clear(); }
function openFrame() {
  if (ready) return ready;
  frame = document.createElement('iframe');
  frame.src = '/diagram-frame.html';
  frame.className = 'tm-diagram-frame'; // off the screen, but laid out: Mermaid measures text in it
  frame.tabIndex = -1; frame.setAttribute('aria-hidden', 'true'); frame.title = '';
  ready = new Promise((r) => { frame.ready = () => r(true); });
  document.body.append(frame);
  return ready;
}
const late = (ms) => new Promise((r) => setTimeout(r, ms, null));
async function drawNow(source, colors) {
  if (!await Promise.race([openFrame(), late(20000)])) { dropFrame(); return { error: 'The diagram tools couldn’t load. They need a connection the first time.', again: true }; }
  const id = ++seq;
  const answer = new Promise((r) => waiting.set(id, r));
  frame.contentWindow.postMessage({ diagram: id, source, colors }, location.origin);
  const r = await Promise.race([answer, late(DRAW_MS)]);
  if (!r) { dropFrame(); return { error: 'This diagram took too long to draw' }; }
  if (r.net) { dropFrame(); return { error: 'This kind of diagram couldn’t load. It needs a connection the first time.', again: true }; }
  if (r.error) return { error: r.error };
  if (r.svg.length > MAX_SVG) return { error: 'This diagram is too big to show' };
  return { url: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(r.svg), w: r.w, h: r.h, label: r.label };
}

const PAPER = { dark: false, bg: '#ffffff', panel: '#f4f3f0', soft: '#e4f1ed', line: '#bbbbbb', text: '#222222', muted: '#666666', accent: '#2f7d6d' };
const NIGHT = { dark: true, bg: '#1e1f22', panel: '#2a2c30', soft: '#26403a', line: '#55585e', text: '#e6e6e6', muted: '#a0a3a8', accent: '#6fbfae' };
/** The theme's colours as #rrggbb. */
function themeColors() {
  const probe = document.createElement('i');
  probe.hidden = true;
  document.body.append(probe);
  const rgb = (name) => {
    probe.style.color = `var(--${name})`;
    const m = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(getComputedStyle(probe).color);
    return m && m.slice(1).map(Number);
  };
  const hex = (c) => '#' + c.map((n) => n.toString(16).padStart(2, '0')).join('');
  const bg = rgb('surface') || rgb('bg');
  const dark = bg ? (0.2126 * bg[0] + 0.7152 * bg[1] + 0.0722 * bg[2]) / 255 < 0.5 : document.documentElement.dataset.theme === 'dark';
  const out = { ...(dark ? NIGHT : PAPER) };
  if (bg) out.bg = hex(bg);
  for (const [k, v] of Object.entries({ panel: 'panel', soft: 'accent-soft', line: 'line', text: 'text', muted: 'muted', accent: 'accent' })) { const c = rgb(v); if (c) out[k] = hex(c); }
  probe.remove();
  return out;
}

const diagramSource = (box) => box.querySelector('pre')?.textContent || '';
function show(box, r, colors) {
  box.querySelectorAll(':scope > :not(pre)').forEach((n) => n.remove());
  box.classList.toggle('drawn', !!r.url);
  box.classList.remove('tm-stale');
  if (r.error) { box.append(span('tm-draw-msg', r.error)); return; }
  box.append(picture(r, colors));
}
function picture(r, colors) {
  const img = document.createElement('img');
  img.src = r.url; img.width = r.w; img.height = r.h; img.alt = r.label || 'Diagram'; img.decoding = 'sync';
  if (colors?.dark) img.dataset.dark = '';
  return img;
}
function fillDiagram(box, colors, key) {
  const source = diagramSource(box);
  const k = key + source;
  if (source.length > MAX_DIAGRAM) { show(box, { error: `Too long to draw (over ${MAX_DIAGRAM} characters)` }); return null; }
  if (!source.trim()) return null;
  if (diagramDone.has(k)) { show(box, diagramDone.get(k), colors); return null; }
  return (queue = queue.then(async () => {
    // Typed over or left meanwhile: only what's still on the page is worth drawing.
    if (!box.tmKeep && !box.isConnected) return;
    const r = diagramDone.get(k) || await drawNow(source, colors);
    if (!r.again) remember(diagramDone, k, r);
    show(box, r, colors);
  }).catch((e) => show(box, { error: String(e?.message || e) })));
}

/** An item's own line is a task's title, which syncs as plain text: it shows as typed. */
function leaveTaskLines(root) {
  for (const m of root.querySelectorAll('span.tm-math')) {
    if (m.closest('.item-notes')) continue;
    const li = m.closest('li');
    if (li?.querySelector(':scope > input[type=checkbox], :scope > p > input[type=checkbox]')) m.replaceWith(m.textContent);
  }
}

const lastShown = new WeakMap(); // root → the pictures it showed, in order
/**
 * Draw everything in `root` that isn't drawn yet. Pieces drawn before are filled in right away, the rest
 * when ready (the promise resolves then). `forFile`: for the HTML export, which has no styles or fonts
 * of ours: maths as MathML, which browsers draw themselves, and diagrams in colours for white paper.
 */
export async function drawRich(root, { forFile = false } = {}) {
  leaveTaskLines(root);
  const output = forFile ? 'mathml' : 'htmlAndMathml';
  const work = [];
  const left = [...root.querySelectorAll('.tm-math[data-tex]:not([data-drawn])')].filter((m) => !fillTex(m, output));
  if (left.length) work.push(loadKatex().then(() => left.forEach((m) => fillTex(m, output)), () => {})); // not loaded: the source stays
  const boxes = [...root.querySelectorAll('.tm-diagram')];
  if (boxes.length) {
    const colors = forFile ? PAPER : themeColors(), key = JSON.stringify(colors);
    const before = lastShown.get(root) || [];
    boxes.forEach((box, i) => {
      if (box.dataset.colors === key) return;
      box.dataset.colors = key;
      if (forFile) box.tmKeep = true;
      const w = fillDiagram(box, colors, key);
      if (!w) return;
      // While typing, the picture as it was stays (dimmed) until the new one is there.
      if (!box.querySelector('img') && before.length === boxes.length && before[i]) { box.append(before[i].cloneNode()); box.classList.add('drawn', 'tm-stale'); }
      work.push(w);
    });
    const note = () => lastShown.set(root, boxes.map((b) => b.querySelector(':scope > img')));
    if (work.length) work.push(Promise.all(work.slice()).then(note)); else note();
  }
  await Promise.all(work);
}

// Another theme (or the system going dark): the diagrams on the page follow.
let themeTimer = 0;
const recolor = () => { clearTimeout(themeTimer); themeTimer = setTimeout(() => {
  const roots = new Set([...document.querySelectorAll('.tm-diagram')].map((b) => b.closest('.embed-body, .md-desc, #preview, #doc') || b.parentElement));
  for (const r of roots) drawRich(r);
}, 60); };
if (typeof document !== 'undefined') {
  new MutationObserver(recolor).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  addEventListener('tickmark-theme', recolor);
}
