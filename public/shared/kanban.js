// Kanban boards, shared by the app and public pages: a note's checklist items as cards in
// To do / In progress / Done / Cancelled (and Archived) columns.
import { sectionName, isArchiveHeading, isFinishedHeading } from './tasks.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const KANBAN_COLS = [[' ', 'To do'], ['/', 'In progress'], ['x', 'Done'], ['-', 'Cancelled']];
export const KB_ITEM = /^(\s*)(?:[-*+]|\d+[.)])\s+\[([ xX/-])\](?:\s+(.*))?$/;
/** The calendar mark on things that sync with a CalDAV task list. */
export const SYNC_ICON = '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></svg>';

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
export function cardHTML(c, col, { today, synced = false, linked = null, interactive = true } = {}) {
  const b = cardBits(c.body);
  const doneSubs = c.subs.filter((x) => 'xX-'.includes(x.ch)).length;
  const overdue = b.due && b.due.slice(0, 10) < today && (c.ch === ' ' || c.ch === '/');
  return `<article class="kb-card"${interactive ? ' draggable="true" tabindex="0"' : ''} data-line="${c.line}" data-st="${c.ch === ' ' ? 'todo' : c.ch}"${c.archived ? ' data-archived' : ''}>` +
    `<div class="kb-top"><span class="kb-title">${kbInline(b.title || '(empty)')}</span>` +
    (synced ? `<span class="sync-mark" title="Syncs with your CalDAV task list">${SYNC_ICON}</span>` : '') +
    (interactive ? `<button type="button" class="kb-more" aria-label="Move or open" title="Move to…">⋯</button>` : '') + '</div>' +
    ((b.due || b.prio || b.recur || c.subs.length || col === 'archived') ? `<div class="kb-meta">${col === 'archived' ? `<span>${c.ch === '-' ? 'Cancelled' : 'Done'}</span>` : ''}${b.prio ? `<span>${b.prio}</span>` : ''}${b.due ? `<span class="${overdue ? 'overdue' : ''}">📅 ${esc(b.due)}</span>` : ''}` +
      `${b.recur ? '<span title="Repeats">🔁</span>' : ''}${c.subs.length ? `<span class="kb-progress" title="Sub-items done">${doneSubs}/${c.subs.length}</span>` : ''}</div>` : '') +
    (c.subs.length ? `<ul class="kb-subs">${c.subs.map((x) => `<li class="${x.ch === '-' ? 'cancelled' : 'xX'.includes(x.ch) ? 'done' : ''}"><input type="checkbox" class="kb-sub" data-line="${x.line}"${'xX-'.includes(x.ch) ? ' checked' : ''}${x.ch === '/' ? ' data-progress' : ''}${interactive ? '' : ' disabled'} aria-label="${esc(cardBits(x.text).title)}"><span>${kbInline(cardBits(x.text).title)}</span>${linked?.has(x.line) ? `<span class="sync-mark" title="Syncs with your CalDAV task list">${SYNC_ICON}</span>` : ''}</li>`).join('')}</ul>` : '') +
    '</article>';
}

/** A read-only board (public pages): the open columns, then Done and Cancelled; archived cards left out. */
export function staticBoardHTML(text, range, today) {
  const cards = kanbanCards(text, range).filter((c) => !c.archived);
  return '<div class="kb-board">' + KANBAN_COLS.map(([ch, name]) => {
    const list = cards.filter((c) => c.ch === ch);
    return `<section class="kb-col" data-ch="${ch === ' ' ? 'todo' : ch}" aria-label="${esc(name)}"><h6>${esc(name)} <b>${list.length}</b></h6><div class="kb-cards">` +
      list.map((c) => cardHTML(c, ch, { today, interactive: false })).join('') + '</div></section>';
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
