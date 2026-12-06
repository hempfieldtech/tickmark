// Footnotes and callouts: two Markdown extensions for longer writing, in the same syntax as Obsidian
// and GitHub so notes stay portable.
//
//   Text with a note.[^1]          [^1]: The note, gathered at the bottom of the preview.
//                                        Lines indented under it belong to it.
//
//   > [!warning] Optional title    A quote whose first line is [!type] is a coloured box with an icon;
//   > The box's text.              [!type]- starts folded, [!type]+ foldable and open.
//
// `writingExtensions` are marked extensions (strings only, no DOM: also used by the Word export, which
// reads marked's tokens). After rendering, `drawFootnotes(root)` numbers the references and gathers the
// notes at the end of `root`. Nothing here uses element ids (an id could clash with the app's own), so
// jumping between a reference and its note is done by `footnoteClick`. The HTML still goes through
// cleanHtml (shared/html.js) like everything a note renders.

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Callout types: Obsidian's and GitHub's names → [kind used for the colour, icon]. */
export const CALLOUTS = {
  note: ['note', '✎'], info: ['note', 'ℹ'], todo: ['note', '☐'], important: ['important', '❢'],
  abstract: ['note', '≡'], summary: ['note', '≡'], tldr: ['note', '≡'],
  tip: ['tip', '💡'], hint: ['tip', '💡'], success: ['tip', '✓'], check: ['tip', '✓'], done: ['tip', '✓'],
  question: ['question', '?'], help: ['question', '?'], faq: ['question', '?'],
  warning: ['warning', '⚠'], caution: ['warning', '⚠'], attention: ['warning', '⚠'],
  failure: ['danger', '✗'], fail: ['danger', '✗'], missing: ['danger', '✗'],
  danger: ['danger', '⚡'], error: ['danger', '⚡'], bug: ['danger', '🐞'],
  example: ['example', '❖'], quote: ['quote', '❝'], cite: ['quote', '❝'],
};

/** The head of a callout's first line ("[!tip]- Title"), or null. */
export function parseCalloutHead(line) {
  const m = /^\[!([A-Za-z][\w-]*)\]([+-]?)[ \t]*(.*)$/.exec(line);
  if (!m) return null;
  const type = m[1].toLowerCase();
  const [kind, icon] = CALLOUTS[type] || ['note', '✎'];
  return { type, kind, icon, fold: m[2], title: m[3].trim() };
}

const FN_DEF = /^\[\^([^\]\s]+)\]:[ \t]*([^\n]*(?:\n(?:[ \t]{2,}|\t)[^\n]*)*)(?:\n+|$)/;
const CALLOUT = /^ {0,3}>[ \t]?(\[![A-Za-z][\w-]*\][+-]?[^\n]*)((?:\n {0,3}>[^\n]*)*)(?:\n+|$)/;

export const writingExtensions = [
  {
    name: 'footnoteDef', level: 'block',
    start(src) { const m = /^\[\^[^\]\s]+\]:/m.exec(src); return m ? m.index : undefined; },
    tokenizer(src) {
      const m = FN_DEF.exec(src);
      if (!m) return;
      const text = m[2].split('\n').map((l) => l.trim()).join('\n');
      return { type: 'footnoteDef', raw: m[0], id: m[1], text, tokens: this.lexer.inlineTokens(text) };
    },
    renderer(t) { return `<div class="fn-def" data-fn="${esc(t.id)}">${this.parser.parseInline(t.tokens)}</div>\n`; },
  },
  {
    name: 'footnoteRef', level: 'inline',
    start(src) { const i = src.indexOf('[^'); return i < 0 ? undefined : i; },
    tokenizer(src) {
      const m = /^\[\^([^\]\s]+)\](?!:)/.exec(src);
      if (m) return { type: 'footnoteRef', raw: m[0], id: m[1] };
    },
    renderer(t) { return `<sup class="fn-ref" data-fn="${esc(t.id)}"><a href="#">${esc(t.id)}</a></sup>`; },
  },
  {
    name: 'callout', level: 'block',
    start(src) { const m = /^ {0,3}>[ \t]?\[!/m.exec(src); return m ? m.index : undefined; },
    tokenizer(src) {
      const m = CALLOUT.exec(src);
      const head = m && parseCalloutHead(m[1].trim());
      if (!head) return;
      const body = m[2].split('\n').slice(1).map((l) => l.replace(/^ {0,3}> ?/, '')).join('\n');
      return { type: 'callout', raw: m[0], name: head.type, kind: head.kind, icon: head.icon, fold: head.fold, title: head.title, titleTokens: this.lexer.inlineTokens(head.title), tokens: this.lexer.blockTokens(body, []) };
    },
    renderer(t) {
      const title = t.title ? this.parser.parseInline(t.titleTokens) : esc(t.name[0].toUpperCase() + t.name.slice(1));
      const head = `<span class="callout-icon" aria-hidden="true">${t.icon}</span> <span class="callout-label">${title}</span>`;
      const body = t.tokens.length ? `<div class="callout-body">${this.parser.parse(t.tokens)}</div>` : '';
      const attrs = `class="callout" data-callout="${esc(t.kind)}" data-type="${esc(t.name)}"`;
      if (t.fold) return `<details ${attrs}${t.fold === '+' ? ' open' : ''}><summary class="callout-title">${head}</summary>${body}</details>\n`;
      return `<div ${attrs}><div class="callout-title">${head}</div>${body}</div>\n`;
    },
  },
];

/**
 * Footnotes in the rendered `root`: number the references in reading order and gather the notes in a
 * list at the end. A reference without a note shows as it was typed; a note nobody refers to still
 * goes in the list. Embedded notes (`.embed`) inside `root` keep their own.
 */
export function drawFootnotes(root) {
  const mine = (n) => n.closest('.embed') === root.closest('.embed');
  const defs = [...root.querySelectorAll('.fn-def')].filter(mine);
  const refs = [...root.querySelectorAll('sup.fn-ref')].filter(mine);
  root.querySelector(':scope > section.footnotes')?.remove();
  if (!defs.length && !refs.length) return;
  const byId = new Map();
  for (const d of defs) if (!byId.has(d.dataset.fn)) byId.set(d.dataset.fn, d);
  const order = [];
  for (const r of refs) {
    const id = r.dataset.fn;
    if (!byId.has(id)) { r.replaceWith(document.createTextNode(`[^${id}]`)); continue; }
    if (!order.includes(id)) order.push(id);
    r.firstChild.textContent = String(order.indexOf(id) + 1);
  }
  for (const id of byId.keys()) if (!order.includes(id)) order.push(id);
  const section = document.createElement('section');
  section.className = 'footnotes';
  const ol = document.createElement('ol');
  for (const id of order) {
    const li = document.createElement('li');
    li.dataset.fn = id;
    li.append(...byId.get(id).childNodes);
    if (order.indexOf(id) < order.length && refs.some((r) => r.dataset.fn === id && root.contains(r))) {
      const back = document.createElement('a');
      back.href = '#'; back.className = 'fn-back'; back.textContent = '↩';
      back.setAttribute('aria-label', 'Back to the text');
      li.append(' ', back);
    }
    ol.append(li);
  }
  section.append(ol);
  for (const d of defs) d.remove();
  root.append(section);
}

/**
 * A click on a footnote number or its ↩: scroll to the other end (and flash it). Returns true when
 * the click was one of those (the caller then stops it from following the link).
 */
export function footnoteClick(e) {
  const a = e.target.closest?.('sup.fn-ref a, a.fn-back');
  if (!a) return false;
  e.preventDefault();
  const home = a.closest('.embed-body') || a.closest('.md, #doc, #preview') || document.body;
  const ref = a.closest('sup.fn-ref');
  const id = ref ? ref.dataset.fn : a.closest('li[data-fn]')?.dataset.fn;
  const same = (n) => n.dataset.fn === id && (n.closest('.embed-body') || home) === (a.closest('.embed-body') || home);
  const to = ref
    ? [...home.querySelectorAll('section.footnotes li[data-fn]')].find(same)
    : [...home.querySelectorAll('sup.fn-ref')].find(same);
  if (to) {
    to.scrollIntoView({ block: 'center', behavior: 'smooth' });
    to.classList.remove('fn-flash'); void to.offsetWidth; to.classList.add('fn-flash');
  }
  return true;
}
