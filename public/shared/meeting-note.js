// Meeting notes: a note for a calendar event (Calendar → click an event → Make a note). Used by the
// browser (public/meeting-note.js) and by the server's index.
//
// The link is kept in the note, as one frontmatter property, and nothing is written to the event:
//
//   calendar-event: 4f2a9c01d7be@2026-12-15T09:00Z            an event that doesn't repeat
//   calendar-event: 4f2a9c01d7be@2026-12-15T09:00Z repeats    one occurrence of a repeating event
//
// The first part is a short code made from the event's UID (it says nothing about the event to someone
// reading the note), then which occurrence it is. So the note can be renamed, moved or edited in any
// other app, and the event retitled or moved, and they still belong together.
//
// An event's words come from whoever sent the invitation. They go into the note as plain text: Markdown,
// tags, task markers, HTML and embeds in them do nothing.

import { fillVars } from './template-vars.js';
import { parseFrontmatter, writeFrontmatter } from './frontmatter.js';

export const EVENT_KEY = 'calendar-event';
const LINK = /^([0-9a-f]{12})@(\S{10,30}?)( repeats)?$/;

/** Which event a note belongs to: its calendar-event property, or '' (what the index keeps). */
export function noteEvent(content) {
  if (!/^---\r?\n/.test(content) || !content.includes(EVENT_KEY)) return '';
  const e = parseFrontmatter(content).entries.find((x) => x.key === EVENT_KEY && x.kind === 'text');
  const v = e ? e.value.trim().replace(/^(["'])(.*)\1$/, '$2') : '';
  return LINK.test(v) ? v : '';
}

const occText = (v) => String(v).replace(/(?::00)?\.000Z$/, 'Z');
/** The property's value for an event ({ nid, occ, recurring }, from the server). */
export const linkOf = (e) => `${e.nid}@${occText(e.occ)}${e.recurring ? ' repeats' : ''}`;

/**
 * Which event has which note. `events` are the server's (nid: the UID's code, occ: which occurrence),
 * `notes` is [{ path, event }]. Returns Map(event → path). The same occurrence comes first; then one of the
 * same event on the same day (the series moved to another time, or a single event became a series); an event
 * that doesn't repeat also keeps its note when it moves to another day.
 */
export function matchNotes(events, notes) {
  const byId = new Map(), out = new Map(), used = new Set();
  for (const n of notes) {
    const m = LINK.exec(n.event);
    if (m) byId.set(m[1], [...(byId.get(m[1]) || []), { path: n.path, occ: m[2], repeats: !!m[3] }]);
  }
  if (!byId.size) return out;
  const pass = (fits) => {
    for (const e of events) {
      if (out.has(e)) continue;
      const n = (byId.get(e.nid) || []).find((x) => !used.has(x) && fits(x, e));
      if (n) { out.set(e, n.path); used.add(n); }
    }
  };
  pass((n, e) => n.occ === occText(e.occ));
  pass((n, e) => n.occ.slice(0, 10) === occText(e.occ).slice(0, 10));
  pass((n, e) => !e.recurring && !n.repeats);
  return out;
}

// ---------------------------------------------------------------- names
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g; // and invisible or direction-changing ones
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').replace(CONTROL, '').trim();
/** Characters a note name can't hold (paths, links, block ids) become "-"; a very long title is cut. */
export function meetingName(day, title) {
  let t = oneLine(title).replace(/[\\/:*?"<>|#^[\]]/g, '-').replace(/\s+/g, ' ').trim();
  const bytes = (s) => new TextEncoder().encode(s).length;
  if (bytes(t) > 160) { const ch = [...t]; while (bytes(ch.join('')) > 157) ch.pop(); t = ch.join('').trim() + '…'; }
  return `${day} ${t.replace(/[. ]+$/, '') || 'Event'}`;
}

// ---------------------------------------------------------------- an event's words as plain text
const URL = /https?:\/\/[^\s<>"'`]+/gi;
/** Web addresses stay links (as <https://…>); everything Markdown or Tickmark would act on is escaped. */
function plain(s) {
  const esc = (t) => t.replace(/[\\`*[\]<>|~$^{}]/g, '\\$&').replace(/(^|[^\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, (m) => m.replace('_', '\\_'))
    .replace(/(^|[\s(])#/g, '$1\\#').replace(/==/g, '\\=\\=').replace(/^(\s*)([-+=]|\d+(?=[.)]))/, (m, sp, c) => (/\d/.test(c) ? `${sp}${c}\\` : `${sp}\\${c}`));
  let out = '', at = 0;
  for (const m of s.matchAll(URL)) {
    const url = m[0].replace(/[.,;:!?)\]]+$/, '');
    out += esc(s.slice(at, m.index)) + `<${url.replace(/[[\]{}|^\\]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())}>`;
    at = m.index + url.length;
  }
  return out + esc(s.slice(at));
}
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
/** The lines Google (-::~:~::-) and Teams (______) draw around their meeting details. */
const RULER = /^(?:-::~[:~]*::-|_{10,})$/;
const GOOGLE_PART = /-::~[:~]*::-[^]*?-::~[:~]*::-/g; // plain text, also when the rest is HTML
/** Outlook writes a link as "Meeting options<https://…>", and pictures as "[https://….png]". */
const outlookLinks = (s) => s.replace(/\[(?:cid:[^[\]\s]*|https?:[^[\]\s]*\.(?:png|gif|jpe?g))\]/gi, '')
  .replace(/<(?:(https?:[^<>\s]*)|(tel|mailto):([^<>\s]*))>/gi, (m, url, kind, to, at, all) => {
    const t = url || to, before = all.slice(Math.max(0, at - t.length - 1), at).trim();
    return before.endsWith(t) || (/^tel$/i.test(kind || '') && /[\d#]$/.test(before)) ? ' ' : ` ${t} `;
  });
/** A description as lines of text. Google Calendar and Outlook send HTML: its line breaks stay, its tags go. */
export function descriptionLines(text) {
  let t = outlookLinks(String(text || '').slice(0, 20000));
  if (/<(br|p|a|b|i|u|ul|ol|li|div|span|html|body|strong|em)\b[^<>]*>/i.test(t)) {
    t = t.replace(GOOGLE_PART, (m) => `<br>${m.replace(/\r?\n/g, '<br>')}<br>`).replace(/\r?\n/g, ' ').replace(/<a\b[^<>]*\bhref="(https?:[^"<>]*)"[^<>]*>([^<>]*)<\/a>/gi, (m, href, label) => (label.trim() && !href.includes(label.trim()) ? `${label} ${href}` : ` ${href} `))
      .replace(/<li\b[^<>]*>/gi, '\n• ').replace(/<(br|\/p|\/div|\/ul|\/ol|\/h\d|\/tr)\b[^<>]*>/gi, '\n').replace(/<[^<>]*>/g, '')
      .replace(/&(amp|lt|gt|quot|apos|nbsp|#\d{1,7});/gi, (m, e) => { const n = +e.slice(1); return e[0] !== '#' ? ENT[e.toLowerCase()] : n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''; });
  }
  const lines = t.split(/\r?\n/).map(oneLine).map((l) => (RULER.test(l) ? '' : l)).filter((l, i, all) => l || (i && all[i - 1]));
  while (lines.length && !lines.at(-1)) lines.pop();
  const cut = lines.slice(0, 200);
  let size = 0;
  const out = cut.filter((l) => (size += l.length + 1) <= 8000);
  return out.length < lines.length ? [...out, '…'] : out;
}

// ---------------------------------------------------------------- the note
const VARS = /\{\{\s*(event|start|end|location|calendar|description)\s*\}\}/gi;
const TASK = /^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[.\]/;
/** What a task's line would read as its date, priority, repeat rule… */
const MARKS = /[📅⏳🛫⏫🔼🔽🔺⏬🔁✅❌➕🎯]\ufe0f?|\bdue:/gu;

/**
 * The new note's text. `event` is { title, location, description, calendar, start, end } with the times
 * already as words ("10:00", '' for an all-day event); `day` (YYYY-MM-DD) and `heading` (the day in words) come
 * from the browser, `name` is the note's. `template` is a template's text, or null for the built-in note.
 * A template can use {{date}}, {{time}} (the event's day and start), {{title}} (the note's name) and {{event}},
 * {{start}}, {{end}}, {{location}}, {{calendar}}, {{description}}.
 */
export function meetingText({ event, link, day, heading, now, name, template = null }) {
  const raw = { event: oneLine(event.title) || 'Event', start: event.start || '', end: event.end || '', location: oneLine(event.location), calendar: oneLine(event.calendar) };
  const desc = descriptionLines(event.description);
  const value = (k) => (k === 'description' ? oneLine(desc.join(' ')) : raw[k]);
  if (template == null) {
    const when = [heading, event.start && (event.end ? `${event.start}–${event.end}` : event.start)].filter(Boolean).join(', ');
    template = `# {{event}}\n\n${when}${raw.location ? ' · {{location}}' : ''}\n\n${desc.length ? '> {{description}}\n\n' : ''}## Notes\n\n`;
  } else template = fillVars(template, { day, now, title: name });
  const head = parseFrontmatter(template);
  // In the frontmatter a value is quoted, so it can't add properties of its own.
  const entries = head.entries.filter((e) => e.key !== EVENT_KEY).map((e) => {
    const fill = (s) => (/^\s*\{\{[^{}]*\}\}\s*$/.test(s) ? s.replace(VARS, (m, k) => JSON.stringify(value(k.toLowerCase())))
      : s.replace(VARS, (m, k) => value(k.toLowerCase()).replace(/["'\\:#{}[\]]/g, ' ').replace(/\s+/g, ' ').trim()));
    return { ...e, value: Array.isArray(e.value) ? e.value.map((v) => v.replace(VARS, (m, k) => value(k.toLowerCase()))) : fill(e.value) };
  });
  entries.push({ key: EVENT_KEY, kind: 'text', value: link });
  const body = head.body.split('\n').flatMap((line) => {
    const only = /^([\s>]*)\{\{\s*description\s*\}\}\s*$/i.exec(line);
    // None: the line goes. Two spaces at the end keep the description's own line breaks in the preview.
    if (only) return desc.map((l, i) => (only[1] + plain(l)).trimEnd() + (l && desc[i + 1] ? '  ' : ''));
    const task = TASK.test(line);
    return line.replace(VARS, (m, k) => { const v = value(k.toLowerCase()); return plain(task ? oneLine(v.replace(MARKS, ' ')) : v); });
  }).join('\n');
  return writeFrontmatter(head.has ? body : `\n${body}`, entries);
}
