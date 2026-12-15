// Maths and diagrams in notes, in the syntax Obsidian and GitHub use:
//
//   $x^2$  or  $`x^2`$      maths in a line             ```math      a block of maths
//   $$ … $$                 maths on its own             ```mermaid   a diagram
//
// This is the detection only (strings in, strings out; tested in test/math.test.js): each piece becomes
// a placeholder that holds its source as text, which still goes through cleanHtml like the rest of a
// note. public/diagrams.js then draws the placeholders with KaTeX and Mermaid, loaded when needed. Until
// then (or with a mistake in it, or offline the first time) the source is simply what shows.
//
// Money must stay money ("$5 and $10", "US$5"), code stays code, and a checklist line is never taken:
// the preview and the server count checkboxes separately, so maths must not swallow one.

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const MAX_INLINE = 2000, MAX_BLOCK = 8000; // characters of one formula: in a line, on its own

let on = false;
/** Settings → Editor → Diagrams and maths (a public page: its owner's choice). */
export const setMath = (v) => { on = !!v; };

const CHECKBOX_LINE = /^[ \t]*(?:>[ \t]*)*(?:[-*+]|\d+[.)])[ \t]+\[.\]/m;
// "5 and CA", "20/month or 200": an amount followed by words, not a formula.
const MONEY = /^\d[\d.,]*(?:[kKmM]|\/\p{L}+)?\s+\p{L}{2,}/u;

/** Maths at the very start of `src`, after the character `prev`: { raw, tex, display } or null. */
export function mathAt(src, prev = '') {
  if (src[0] !== '$' || /[\p{L}\p{N}_$\\]/u.test(prev)) return null;
  let m = /^\$`([^`\n]+)`\$(?![\p{L}\p{N}$])/u.exec(src);
  if (m) return { raw: m[0], tex: m[1].trim(), display: false };
  m = /^\$\$((?:\\[^\n]|[^\\$`\n])+)\$\$(?!\$)/.exec(src);
  if (m && m[1].trim()) return { raw: m[0], tex: m[1].trim(), display: true };
  m = /^\$(?![\s$])((?:\\[^\n]|[^\\$`\n])+)\$(?![\p{L}\p{N}$])/u.exec(src);
  if (!m || /\s$/.test(m[1]) || MONEY.test(m[1])) return null;
  return { raw: m[0], tex: m[1], display: false };
}

/** A `$$ … $$` block at the start of `src` (no blank line and no checklist item inside), or null. */
export function mathBlockAt(src) {
  const m = /^ {0,3}\$\$((?:\\[\s\S]|[^\\$]|\$(?!\$))+)\$\$[ \t]*(?:\n+|$)/.exec(src);
  if (!m || !m[1].trim() || /\n[ \t]*\n/.test(m[1]) || CHECKBOX_LINE.test(m[1])) return null;
  return { raw: m[0], tex: m[1].trim() };
}

const inlineHTML = (t) => `<span class="tm-math${t.display ? ' tm-math-display' : ''}" data-tex="${esc(t.text)}">${esc(t.raw)}</span>`;
const blockHTML = (tex, raw) => `<div class="tm-math tm-math-block" data-tex="${esc(tex)}">${esc(raw)}</div>\n`;

export const mathExtensions = [
  {
    name: 'mathBlock', level: 'block',
    start(src) {
      if (!on) return;
      let n = 0;
      for (const m of src.matchAll(/^ {0,3}\$\$/gm)) if (mathBlockAt(src.slice(m.index, m.index + MAX_BLOCK)) || ++n > 500) return m.index;
    },
    tokenizer(src) { const m = on && mathBlockAt(src.slice(0, MAX_BLOCK)); if (m) return { type: 'mathBlock', raw: m.raw, text: m.tex }; },
    renderer(t) { return blockHTML(t.text, t.raw.trim()); },
  },
  {
    name: 'mathInline', level: 'inline',
    // Only a $ that does start a formula: stopping at every one would make a text full of them slow.
    start(src) {
      if (!on) return;
      for (let i = src.indexOf('$'), n = 0; i >= 0; i = src.indexOf('$', i + 1)) {
        if (mathAt(src.slice(i, i + MAX_INLINE), i ? src[i - 1] : '') || ++n > 500) return i;
      }
    },
    tokenizer(src, tokens) {
      if (!on || src[0] !== '$') return;
      const m = mathAt(src.slice(0, MAX_INLINE), (tokens?.at(-1)?.raw || '').slice(-1));
      if (m) return { type: 'mathInline', raw: m.raw, text: m.tex, display: m.display };
    },
    renderer(t) { return inlineHTML(t); },
  },
];

/** A fenced block that is a diagram or maths, as its placeholder; null for any other language. */
export function mathCode(text, lang) {
  if (!on) return null;
  const l = String(lang || '').trim().split(/\s+/)[0].toLowerCase();
  if (l === 'mermaid') return `<div class="codeblock tm-diagram" data-lang="Mermaid"><pre><code>${esc(text.replace(/\n$/, ''))}</code></pre></div>\n`;
  if (l === 'math' && text.trim()) return blockHTML(text.trim(), text.trim());
  return null;
}
