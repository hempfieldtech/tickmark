// Kanban boards, shared by the app and public pages: a note's checklist items as cards in
// To do / In progress / Done / Cancelled (and Archived) columns.
import { sectionName, isArchiveHeading, isFinishedHeading, normTag } from './tasks.js';
import { parseFrontmatter } from './frontmatter.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const KANBAN_COLS = [[' ', 'To do'], ['/', 'In progress'], ['x', 'Done'], ['-', 'Cancelled']];
export const KB_ITEM = /^(\s*)(?:[-*+]|\d+[.)])\s+\[([ xX/-])\](?:\s+(.*))?$/;
/** The calendar mark on things that sync with a CalDAV task list. */
export const SYNC_ICON = '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></svg>';

// ---- Columns. A board starts with one column per state. The note's frontmatter can rename them, give
// them colours, and add more: an added column is a state plus a #tag (Review = in progress + #review),
// since a task app only knows the four states. A card goes in the first column of its state whose tag
// it has, else in that state's plain column. Each column is one line of `kanban-columns:`:
//   - "Review | doing | review | #c9a227"      (name | state | tag | colour; tag and colour optional)
export const COL_STATES = { todo: ' ', doing: '/', done: 'x', cancelled: '-' };
export const STATE_COL = { ' ': 'todo', '/': 'doing', x: 'done', '-': 'cancelled' };
export const COLUMNS_KEY = 'kanban-columns';
const HEX = /^#[0-9a-f]{6}$/i;
const TAG_OK = /^[\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*$/u;
/** The id a column goes by (widths, drag and drop): the state's char for a plain column, else tag:<tag>. */
export const colId = (c) => (c.tag ? 'tag:' + c.tag : c.ch === ' ' ? 'todo' : c.ch);
export const defaultColumns = () => KANBAN_COLS.map(([ch, name]) => ({ name, ch, tag: null, color: null }));
/** One `kanban-columns` line → a column, or null if it doesn't make sense. */
export function parseColumn(s) {
  const [name, state, tag, color] = String(s).split('|').map((x) => x.trim());
  const st = String(state || '').toLowerCase();
  const ch = Object.hasOwn(COL_STATES, st) ? COL_STATES[st] : undefined;
  if (!name || ch === undefined) return null;
  const t = normTag(tag || '');
  return { name: name.slice(0, 60), ch, tag: t && TAG_OK.test(t) ? t : null, color: HEX.test(color || '') ? color.toLowerCase() : null };
}
export function formatColumn(c) {
  const parts = [String(c.name).replace(/\|/g, '/').trim(), STATE_COL[c.ch], c.tag || '', c.color || ''];
  while (parts.length > 2 && !parts.at(-1)) parts.pop();
  return parts.join(' | ');
}
/** A board's columns from its note's text. Every state keeps a plain column (added at the end if the list left it out). */
export function boardColumns(text) {
  const e = parseFrontmatter(text || '').entries.find((x) => x.key?.toLowerCase() === COLUMNS_KEY);
  const raw = e ? (Array.isArray(e.value) ? e.value : String(e.value || '').split(/\s*;\s*/)) : [];
  const cols = [];
  for (const r of raw) {
    const c = parseColumn(r);
    if (c && !cols.some((x) => colId(x) === colId(c))) cols.push(c);
  }
  if (!cols.length) return defaultColumns();
  for (const d of defaultColumns()) if (!cols.some((x) => !x.tag && x.ch === d.ch)) cols.push(d);
  return cols;
}
/** True when the note sets its own columns. */
export const hasCustomColumns = (text) => parseFrontmatter(text || '').entries.some((x) => x.key?.toLowerCase() === COLUMNS_KEY);
const tagsIn = (body) => [...String(body || '').matchAll(/(^|\s)#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu)].map((m) => normTag(m[2]));
/** The column a card belongs in. */
export function columnOf(card, cols) {
  const tags = tagsIn(card.body);
  return cols.find((c) => c.tag && c.ch === card.ch && tags.includes(c.tag)) || cols.find((c) => !c.tag && c.ch === card.ch);
}
/** A card's body moved to column `to`: the other columns' tags come off, `to`'s goes on (before the
 * due date, priority, done date and ^id, like a tag typed after the name). */
export function retagBody(body, to, cols) {
  const drop = new Set(cols.filter((c) => c.tag && c.tag !== to.tag).map((c) => c.tag));
  let s = String(body || '').replace(/(^|\s)#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)(?=\s|$)/gu, (all, pre, t) => (drop.has(normTag(t)) ? pre : all)).replace(/\s{2,}/g, ' ').trim();
  if (!to.tag || tagsIn(s).includes(to.tag)) return s;
  const meta = s.search(/\s(?:🔺|⏫|🔼|🔽|⏬|🔁|📅|due:|✅|\^[A-Za-z0-9-]+\s*$)/u);
  return meta < 0 ? `${s} #${to.tag}` : `${s.slice(0, meta)} #${to.tag}${s.slice(meta)}`;
}
/** The columns with `id` moved next to `target` (before it, or after it with `after`). */
export function moveColumn(cols, id, target, after = false) {
  const from = cols.findIndex((c) => colId(c) === id);
  if (from < 0 || id === target || !cols.some((c) => colId(c) === target)) return null;
  const out = cols.slice();
  const [c] = out.splice(from, 1);
  const to = out.findIndex((x) => colId(x) === target) + (after ? 1 : 0);
  out.splice(to, 0, c);
  return out.every((x, i) => x === cols[i]) ? null : out;
}

/** Colour styles for a column (its header, edge and a faint tint), or ''. */
export const colStyle = (c) => (c.color ? `--kbc: ${c.color};` : '');

/** Cards from a note's lines (within `range`): top-level checklist items with their sub-items. */
export function kanbanCards(text, range) {
  const lines = text.split('\n');
  const from = range?.from ?? 0, to = range?.to ?? lines.length;
  const cards = [];
  let fence = false, fmEnd = -1, head = null;
  if (lines[0]?.trim() === '---') fmEnd = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l));
  for (let i = Math.max(from, fmEnd + 1); i < to; i++) {
    if (/^\s*(`{3,}|~{3,})/.test(lines[i])) { fence = !fence; continue; }
    if (fence) continue;
    const h = lines[i].match(/^#{1,6}\s+(.*)$/);
    if (h) { head = sectionName(h[1]); continue; }
    const m = lines[i].match(KB_ITEM);
    if (!m) continue;
    const ind = m[1].length;
    const c = { line: i, ch: m[2] === 'X' ? 'x' : m[2], body: m[3] || '', indent: ind, subs: [], end: i,
      archived: !!head && isArchiveHeading(head), filed: !!head && isFinishedHeading(head) };
    // Its block runs over the more-indented lines under it.
    let j = i + 1;
    while (j < to && lines[j].trim() && lines[j].match(/^\s*/)[0].length > ind) {
      const sm = lines[j].match(KB_ITEM);
      if (sm) c.subs.push({ line: j, ch: sm[2], text: sm[3] || '' });
      j++;
    }
    c.end = j - 1;
    cards.push(c);
    i = j - 1;
  }
  return cards;
}

/** A card's due date, priority, repeat and plain title. Inline `code` is just text: its contents never
 * count as a due date, priority or rule. */
export function cardBits(body) {
  const codes = [];
  const plain = body.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (all) => `\u0000${codes.push(all) - 1}\u0000`);
  const due = plain.match(/(?:📅|due:)\s*(\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2})?)/u)?.[1] || null;
  const prio = plain.match(/(🔺|⏫|🔼|🔽|⏬)/u)?.[1] || '';
  const recur = /🔁/u.test(plain);
  const title = plain.replace(/\s*\^[A-Za-z0-9-]+\s*$/, '').replace(/(?:📅|due:)\s*\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2})?/gu, '')
    .replace(/✅\s*\d{4}-\d{2}-\d{2}/gu, '').replace(/🔁\s*.+?(?=\s+(?:📅|due:|✅|⏫|🔼|🔽|🔺|⏬|#)|$)/u, '').replace(/[🔺⏫🔼🔽⏬]/gu, '').replace(/\s+/g, ' ').trim()
    .replace(/\u0000(\d+)\u0000/g, (_, n) => codes[n]);
  return { due, prio, recur, title };
}

/** A card's title as HTML: #tags coloured, `code` as code. */
export function kbInline(s) {
  return s.split(/(`+[^`][\s\S]*?`+)/).map((part, i) => {
    if (i % 2) return `<code>${esc(part.replace(/^`+\s?|\s?`+$/g, ''))}</code>`;
    return esc(part).replace(/(^|\s)#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu, '$1<span class="kb-tag">#$2</span>');
  }).join('');
}

/**
 * One card. `interactive` cards can be dragged and have a ⋯ menu; `synced` ones show the calendar mark.
 * `linked` (a Set of line numbers) marks each sub-item linked to a CalDAV task too: a quick way to see
 * which items sync and that sync has picked them up.
 */
export function cardHTML(c, col, { today, synced = false, linked = null, interactive = true, syncTitle = () => null } = {}) {
  const markTitle = (line) => esc(syncTitle(line) || 'Syncs with your CalDAV task list');
  const b = cardBits(c.body);
  const doneSubs = c.subs.filter((x) => 'xX-'.includes(x.ch)).length;
  const overdue = b.due && b.due.slice(0, 10) < today && (c.ch === ' ' || c.ch === '/');
  return `<article class="kb-card"${interactive ? ' draggable="true" tabindex="0"' : ''} data-line="${c.line}" data-st="${c.ch === ' ' ? 'todo' : c.ch}"${c.archived ? ' data-archived' : ''}>` +
    `<div class="kb-top"><span class="kb-title">${kbInline(b.title || '(empty)')}</span>` +
    (synced ? `<span class="sync-mark" title="${markTitle(c.line)}">${SYNC_ICON}</span>` : '') +
    (interactive ? `<button type="button" class="kb-more" aria-label="Move or open" title="Move to…">⋯</button>` : '') + '</div>' +
    ((b.due || b.prio || b.recur || c.subs.length || col === 'archived') ? `<div class="kb-meta">${col === 'archived' ? `<span>${c.ch === '-' ? 'Cancelled' : 'Done'}</span>` : ''}${b.prio ? `<span>${b.prio}</span>` : ''}${b.due ? `<span class="${overdue ? 'overdue' : ''}">📅 ${esc(b.due)}</span>` : ''}` +
      `${b.recur ? '<span title="Repeats">🔁</span>' : ''}${c.subs.length ? `<span class="kb-progress" title="Sub-items done">${doneSubs}/${c.subs.length}</span>` : ''}</div>` : '') +
    (c.subs.length ? `<ul class="kb-subs">${c.subs.map((x) => `<li class="${x.ch === '-' ? 'cancelled' : 'xX'.includes(x.ch) ? 'done' : ''}"><input type="checkbox" class="kb-sub" data-line="${x.line}"${'xX-'.includes(x.ch) ? ' checked' : ''}${x.ch === '/' ? ' data-progress' : ''}${interactive ? '' : ' disabled'} aria-label="${esc(cardBits(x.text).title)}"><span>${kbInline(cardBits(x.text).title)}</span>${linked?.has(x.line) ? `<span class="sync-mark" title="${markTitle(x.line)}">${SYNC_ICON}</span>` : ''}</li>`).join('')}</ul>` : '') +
    '</article>';
}

/** A read-only board (public pages): the open columns, then Done and Cancelled; archived cards left out. */
export function staticBoardHTML(text, range, today) {
  const cards = kanbanCards(text, range).filter((c) => !c.archived);
  const cols = boardColumns(text);
  return '<div class="kb-board">' + cols.map((col) => {
    const list = cards.filter((c) => columnOf(c, cols) === col);
    return `<section class="kb-col${col.color ? ' kb-colored' : ''}" data-ch="${esc(colId(col))}" data-state="${col.ch === ' ' ? 'todo' : col.ch}" aria-label="${esc(col.name)}" style="${colStyle(col)}"><h6><span class="kb-col-name">${esc(col.name)}</span> <b>${list.length}</b></h6><div class="kb-cards">` +
      list.map((c) => cardHTML(c, col.ch, { today, interactive: false })).join('') + '</div></section>';
  }).join('') + '</div>' + (cards.length ? '' : '<p class="note">No checklist items here yet.</p>');
}

/** The lines under a heading (by name, tags ignored) up to the next heading of its level or higher: { from, to }. */
export function sectionRange(text, heading) {
  const lines = text.split('\n');
  const want = heading.trim().toLowerCase();
  let start = -1, level = 0;
  for (let i = 0; i < lines.length; i++) {
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(lines[i]);
    if (!h) continue;
    if (start >= 0 && h[1].length <= level) return { from: start, to: i };
    if (start < 0 && h[2].replace(/(^|\s)#[\p{L}\p{N}_/-]+/gu, '').trim().toLowerCase() === want) { start = i; level = h[1].length; }
  }
  return start >= 0 ? { from: start, to: lines.length } : null;
}
