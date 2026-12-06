// Writing helpers for the editor, as pure functions on text (no DOM), so they can be unit-tested:
// formatting shortcuts (bold, italic, strikethrough, links, headings), Markdown tables (find the
// table around the caret, line its columns up, move between cells) and find and replace.
//
// Edits come back as { from, to, text, sel: [a, b] }: replace from…to with text, then select a…b
// (positions in the new text). The editor applies them as one undoable change.

const WORD = /[\p{L}\p{N}_'’-]/u;

/** The word around position p (letters, digits, _ ' -), as [start, end]; empty when p isn't in one. */
export function wordAt(text, p) {
  let a = p, b = p;
  while (a > 0 && WORD.test(text[a - 1])) a--;
  while (b < text.length && WORD.test(text[b])) b++;
  // A word may not start or end with an apostrophe or dash ("'tis" is fine to miss).
  while (a < b && /['’-]/.test(text[a])) a++;
  while (b > a && /['’-]/.test(text[b - 1])) b--;
  return [a, b];
}

/** Whether `mark` sits right before a…b and right after it, as a mark of its own (* not part of **). */
function markedAround(text, a, b, mark) {
  const m = mark.length;
  if (text.slice(a - m, a) !== mark || text.slice(b, b + m) !== mark) return false;
  if (mark === '*') { // italic * inside bold **: only if there are three (***x***), or one alone
    const before = text.slice(Math.max(0, a - 3), a), after = text.slice(b, b + 3);
    const nb = before.match(/\**$/)[0].length, na = after.match(/^\**/)[0].length;
    return nb !== 2 && na !== 2;
  }
  return true;
}

/**
 * Wrap the selection s…e in `mark` (** bold, * italic, ~~ strikethrough), or take it off again when
 * it's already wrapped. No selection: the word under the caret; not in a word: an empty pair with
 * the caret between.
 */
export function toggleWrap(text, s, e, mark) {
  const m = mark.length;
  if (s === e) {
    const [a, b] = wordAt(text, s);
    if (a === b) {
      // Caret between an empty pair (just typed with this shortcut): take the pair away.
      if (text.slice(s - m, s) === mark && text.slice(s, s + m) === mark) return { from: s - m, to: s + m, text: '', sel: [s - m, s - m] };
      return { from: s, to: s, text: mark + mark, sel: [s + m, s + m] };
    }
    const r = toggleWrap(text, a, b, mark);
    const off = s - a; // keep the caret where it was in the word
    return { ...r, sel: [r.sel[0] + off, r.sel[0] + off] };
  }
  const sel = text.slice(s, e);
  if (markedAround(text, s, e, mark)) return { from: s - m, to: e + m, text: sel, sel: [s - m, e - m] };
  if (sel.length > 2 * m && sel.startsWith(mark) && sel.endsWith(mark) && markedAround(text, s + m, e - m, mark)) {
    return { from: s, to: e, text: sel.slice(m, -m), sel: [s, e - 2 * m] };
  }
  // Spaces at the ends of a selection go outside the marks (**word ** isn't bold in Markdown).
  const lead = sel.match(/^\s*/)[0].length, trail = sel.length - sel.trimEnd().length;
  if (lead + trail >= sel.length) return { from: e, to: e, text: mark + mark, sel: [e + m, e + m] };
  const inner = sel.slice(lead, sel.length - trail);
  return { from: s + lead, to: e - trail, text: mark + inner + mark, sel: [s + lead + m, s + lead + m + inner.length] };
}

const URL_RE = /^(https?:\/\/|mailto:|www\.)\S+$/i;
export const isUrl = (t) => URL_RE.test(String(t).trim());

/** Ctrl+K: [selection](|) with the caret in the brackets for the address; a selected address goes the other way round. */
export function makeLink(text, s, e) {
  if (s === e) {
    const [a, b] = wordAt(text, s);
    if (a !== b) { s = a; e = b; }
  }
  const sel = text.slice(s, e);
  // Already a link [text](url) exactly around the selection: unlink it.
  const before = text.slice(0, s), after = text.slice(e);
  const lm = before.endsWith('[') && after.match(/^\]\([^)\s]*\)/);
  if (lm) return { from: s - 1, to: e + lm[0].length, text: sel, sel: [s - 1, s - 1 + sel.length] };
  if (sel && isUrl(sel)) return { from: s, to: e, text: `[](${sel.trim()})`, sel: [s + 1, s + 1] };
  const t = `[${sel}]()`;
  const caret = sel ? s + sel.length + 3 : s + 1;
  return { from: s, to: e, text: t, sel: [caret, caret] };
}

/** Ctrl+1…6: make the caret's line a heading of that level; the same level again makes it plain. */
export function toggleHeading(text, p, level) {
  const ls = text.lastIndexOf('\n', p - 1) + 1;
  let le = text.indexOf('\n', p);
  if (le < 0) le = text.length;
  const line = text.slice(ls, le);
  const m = line.match(/^(#{1,6})[ \t]+/) || line.match(/^(#{1,6})$/);
  const cur = m ? m[1].length : 0;
  const prefix = cur === level ? '' : '#'.repeat(level) + ' ';
  const oldLen = m ? m[0].length : 0;
  const np = Math.max(ls + prefix.length, p - oldLen + prefix.length);
  return { from: ls, to: ls + oldLen, text: prefix, sel: [np, np] };
}

// ---------------------------------------------------------------- tables

/** Split a table row into its cells (pipes inside `code` or escaped \| don't split). */
export function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '', code = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && s[i + 1] === '|') { cur += '\\|'; i++; continue; }
    if (c === '`') code = !code;
    if (c === '|' && !code) { cells.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  cells.push(cur.trim());
  return cells;
}
const isRowLine = (l) => /^\s*\|/.test(l) || (/\|/.test(l) && /\S/.test(l) && !/^\s*(```|~~~)/.test(l));
const SEP_CELL = /^:?-{1,}:?$/;
export const isSepRow = (l) => isRowLine(l) && splitRow(l).every((c) => SEP_CELL.test(c));

/**
 * The table around line `ln` of `lines`: { start, end } (end exclusive), when the lines there form a
 * Markdown table (a header row, then a separator row like |---|:--:|). Null otherwise.
 */
export function tableAt(lines, ln) {
  if (!lines[ln] || !isRowLine(lines[ln])) return null;
  let a = ln, b = ln + 1;
  while (a > 0 && isRowLine(lines[a - 1])) a--;
  while (b < lines.length && isRowLine(lines[b])) b++;
  // The separator must be the second line of the block (a header row above it).
  if (b - a < 2 || !isSepRow(lines[a + 1])) return null;
  // Rows inside a code block aren't a table.
  let fence = false;
  for (let i = 0; i < a; i++) if (/^\s*(```|~~~)/.test(lines[i])) fence = !fence;
  return fence ? null : { start: a, end: b };
}

const width = (s) => [...s].reduce((n, ch) => n + (/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]|\p{Extended_Pictographic}/u.test(ch) ? 2 : 1), 0);

/** Lay out table rows (strings) with aligned columns; `cols` forces at least that many columns. */
export function formatTable(rows, cols = 0) {
  const cells = rows.map(splitRow);
  const n = Math.max(cols, ...cells.map((r) => r.length));
  const align = (cells[1] || []).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'c' : c.endsWith(':') ? 'r' : c.startsWith(':') ? 'l' : ''));
  const w = Array.from({ length: n }, (_, i) => Math.max(3, ...cells.map((r, k) => (k === 1 ? 0 : width(r[i] ?? '')))));
  return cells.map((r, k) => '| ' + Array.from({ length: n }, (_, i) => {
    if (k === 1) {
      const a = align[i] || '';
      const dashes = '-'.repeat(w[i] - (a === 'c' ? 2 : a ? 1 : 0));
      return a === 'c' ? ':' + dashes + ':' : a === 'r' ? dashes + ':' : a === 'l' ? ':' + dashes : dashes;
    }
    const c = r[i] ?? '', pad = ' '.repeat(w[i] - width(c));
    return align[i] === 'r' ? pad + c : align[i] === 'c' ? ' '.repeat(Math.floor(pad.length / 2)) + c + ' '.repeat(Math.ceil(pad.length / 2)) : c + pad;
  }).join(' | ') + ' |');
}

/** Line starts of `text` (offset of each line). */
function lineStarts(text) {
  const out = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') out.push(i + 1);
  return out;
}
/** Which cell of a row line the column `col` is in. */
function cellIndexAt(line, col) {
  const lead = line.match(/^\s*\|?/)[0].length;
  let i = 0, code = false;
  for (let k = lead; k < col && k < line.length; k++) {
    if (line[k] === '\\' && line[k + 1] === '|') { k++; continue; }
    if (line[k] === '`') code = !code;
    if (line[k] === '|' && !code) i++;
  }
  return i;
}
/** Where cell `ci` of a formatted row starts (its text, after "| "). */
function cellStart(line, ci) {
  let k = line.indexOf('|') + 1, i = 0;
  while (i < ci) { k = line.indexOf('|', k) + 1; i++; }
  return k + (line[k] === ' ' ? 1 : 0);
}
function cellSel(line, ci) {
  const start = cellStart(line, ci);
  let end = line.indexOf('|', start);
  if (end < 0) end = line.length;
  let a = start, b = end;
  while (a < b && line[a] === ' ') a++;
  while (b > a && line[b - 1] === ' ') b--;
  return a === b ? [start, start] : [a, b]; // an empty cell: the caret after "| "
}

/**
 * Tab in a table (dir 1) or Shift+Tab (dir -1): tidy the table and select the next or previous cell's
 * text. Tab in the last cell adds a row. Null when the caret isn't in a table.
 */
export function tableTab(text, p, dir = 1) {
  const starts = lineStarts(text), lines = text.split('\n');
  let ln = starts.length - 1;
  while (starts[ln] > p) ln--;
  const t = tableAt(lines, ln);
  if (!t) return null;
  const rows = lines.slice(t.start, t.end);
  const ncols = Math.max(...rows.map((r) => splitRow(r).length));
  let r = ln - t.start, c = cellIndexAt(lines[ln], p - starts[ln]);
  if (r === 1) { r = dir > 0 ? 2 : 0; c = dir > 0 ? 0 : ncols - 1; } // on the separator: to the next real row
  else {
    c += dir;
    if (c >= ncols) { c = 0; r++; if (r === 1) r = 2; }
    if (c < 0) { c = ncols - 1; r--; if (r === 1) r = 0; }
  }
  if (r < 0) { r = 0; c = 0; }
  if (r >= rows.length) rows.push('|' + ' |'.repeat(ncols));
  const out = formatTable(rows, ncols);
  const from = starts[t.start], to = t.end < starts.length ? starts[t.end] - 1 : text.length;
  const block = out.join('\n');
  let off = from;
  for (let i = 0; i < r; i++) off += out[i].length + 1;
  const [a, b] = cellSel(out[r], c);
  return { from, to, text: block, sel: [off + a, off + b] };
}

/** Enter in a table row (not the header or separator): tidy the table and start a new row below. */
export function tableEnter(text, p) {
  const starts = lineStarts(text), lines = text.split('\n');
  let ln = starts.length - 1;
  while (starts[ln] > p) ln--;
  const t = tableAt(lines, ln);
  if (!t || ln - t.start < 1) return null;
  const rows = lines.slice(t.start, t.end);
  const ncols = Math.max(...rows.map((r) => splitRow(r).length));
  const r = Math.max(2, ln - t.start + 1);
  rows.splice(r, 0, '|' + ' |'.repeat(ncols));
  const out = formatTable(rows, ncols);
  const from = starts[t.start], to = t.end < starts.length ? starts[t.end] - 1 : text.length;
  let off = from;
  for (let i = 0; i < r; i++) off += out[i].length + 1;
  const a = cellStart(out[r], 0);
  return { from, to, text: out.join('\n'), sel: [off + a, off + a] };
}

/** Tidy the table under the caret, or add a row below the caret's row / a column after its cell. */
export function tableEdit(text, p, what = 'format') {
  const starts = lineStarts(text), lines = text.split('\n');
  let ln = starts.length - 1;
  while (starts[ln] > p) ln--;
  const t = tableAt(lines, ln);
  if (!t) return null;
  if (what === 'row') return tableEnter(text, p);
  let rows = lines.slice(t.start, t.end);
  let ncols = Math.max(...rows.map((r) => splitRow(r).length));
  const ci = cellIndexAt(lines[ln], p - starts[ln]);
  if (what === 'column') {
    rows = rows.map((row, k) => {
      const cells = splitRow(row);
      while (cells.length < ncols) cells.push('');
      cells.splice(Math.min(ci + 1, cells.length), 0, k === 1 ? '---' : '');
      return '| ' + cells.join(' | ') + ' |';
    });
    ncols++;
  }
  const out = formatTable(rows, ncols);
  const from = starts[t.start], to = t.end < starts.length ? starts[t.end] - 1 : text.length;
  let off = from;
  const r = ln - t.start;
  for (let i = 0; i < r; i++) off += out[i].length + 1;
  const c = r === 1 ? 0 : Math.min(what === 'column' ? ci + 1 : ci, ncols - 1);
  const [a, b] = r === 1 ? [out[r].length, out[r].length] : cellSel(out[r], c);
  return { from, to, text: out.join('\n'), sel: [off + a, off + (what === 'column' ? a : b)] };
}

// ---------------------------------------------------------------- find and replace

const reEscape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The search as a RegExp (global), or throws with a readable message for a bad pattern. */
export function findRegExp(q, { matchCase = false, word = false, regex = false } = {}) {
  let src = regex ? q : reEscape(q);
  if (word) src = `(?<![\\p{L}\\p{N}_])(?:${src})(?![\\p{L}\\p{N}_])`;
  try { return new RegExp(src, 'gu' + (matchCase ? '' : 'i') + (regex ? 'm' : '')); }
  catch (e) { throw new Error('Not a valid pattern: ' + e.message.replace(/^Invalid regular expression: /, '')); }
}

/** Every match of q in text, as [{ s, e, groups }] (at most `limit`); empty matches are skipped. */
export function findAll(text, q, opts = {}, limit = 10000) {
  if (!q) return [];
  const re = findRegExp(q, opts), out = [];
  let m;
  while ((m = re.exec(text)) && out.length < limit) {
    if (m[0] === '') { re.lastIndex++; continue; }
    out.push({ s: m.index, e: m.index + m[0].length, groups: m.slice(1), named: m.groups });
  }
  return out;
}

/** The replacement for one match: with a pattern, $1…$9, $& and $<name> work as in JavaScript. */
export function expand(repl, text, m, regex) {
  if (!regex) return repl;
  return repl.replace(/\$(\$|&|\d{1,2}|<([^>]+)>)/g, (all, k, name) => {
    if (k === '$') return '$';
    if (k === '&') return text.slice(m.s, m.e);
    if (name !== undefined) return m.named?.[name] ?? '';
    const g = m.groups[+k - 1];
    return g === undefined ? (+k > m.groups.length ? all : '') : g;
  });
}

/** Replace every match at once: one edit from the first match to the last (one undo step). */
export function replaceAllEdit(text, matches, repl, regex = false) {
  if (!matches.length) return null;
  const from = matches[0].s, to = matches[matches.length - 1].e;
  let out = '', at = from;
  for (const m of matches) { out += text.slice(at, m.s) + expand(repl, text, m, regex); at = m.e; }
  return { from, to, text: out, sel: [from + out.length, from + out.length], count: matches.length };
}

/** The phone bar's list button: make the caret's line a list item, or a list item a plain line again. */
export function toggleList(text, p) {
  const ls = text.lastIndexOf('\n', p - 1) + 1;
  let le = text.indexOf('\n', p);
  if (le < 0) le = text.length;
  const line = text.slice(ls, le);
  const m = line.match(/^(\s*)([-*+]|\d+[.)])\s+(\[[ xX/-]\]\s+)?/);
  if (m) {
    const cut = m[0].length - m[1].length;
    const np = Math.max(ls + m[1].length, p - cut);
    return { from: ls + m[1].length, to: ls + m[0].length, text: '', sel: [np, np] };
  }
  const ind = line.match(/^\s*/)[0].length;
  return { from: ls + ind, to: ls + ind, text: '- ', sel: [p + 2, p + 2] };
}

/** Whether position p is inside a fenced code block. */
export function inFence(text, p) {
  let fence = false;
  for (const l of text.slice(0, p).split('\n').slice(0, -1)) if (/^\s*(```|~~~)/.test(l)) fence = !fence;
  return fence;
}
