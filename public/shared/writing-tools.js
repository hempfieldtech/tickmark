// Writing tools (the "writing" add-on, plus the bottom bar's reading time and selection count):
// pure functions shared by the app (public/writing-tools.js) and the server (server/db.js), unit-tested in
// test/writing.test.js. Nothing here touches the page or the disk.

import { countWords } from './words.js';
import { dailyName, dailyDayOf } from './template-vars.js';

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;
const FENCE = /^\s*(`{3,}|~{3,})/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const TAGS = /(^|\s)#[\p{L}\p{N}_/-]+/gu;

// ---------------------------------------------------------------- reading time and prose stats

/** Words a minute an adult reads (silent reading of non-fiction, the usual estimate). */
export const WPM = 230;
/** Minutes to read `words` words, rounded, at least 1 for any text at all. */
export const readingMinutes = (words) => (words > 0 ? Math.max(1, Math.round(words / WPM)) : 0);
export const readingTime = (words) => { const m = readingMinutes(words); return m < 60 ? `${m} min read` : `${Math.floor(m / 60)} h ${m % 60} min read`; };

/** The lines a reader sees as prose: no frontmatter, code blocks, headings, rules, tables or HTML-only lines. */
function proseBlocks(text) {
  const lines = String(text || '').replace(FRONTMATTER, '').split(/\r?\n/);
  const blocks = [];
  let cur = [], fence = null;
  const end = () => { if (cur.length) blocks.push(cur.join(' ')); cur = []; };
  for (const line of lines) {
    const f = line.match(FENCE);
    if (f && (!fence || (f[1][0] === fence[0] && f[1].length >= fence.length))) { fence = fence ? null : f[1]; end(); continue; }
    if (fence) continue;
    if (!line.trim() || HEADING.test(line) || /^\s*([-*_])(\s*\1){2,}\s*$/.test(line) || /^\s*\|/.test(line) || /^\s*<[^>]+>\s*$/.test(line)) { end(); continue; }
    // Each list item is a paragraph of its own (a list of short items isn't one long paragraph).
    if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) end();
    cur.push(line.replace(/^\s*(?:>\s*)*(?:[-*+]|\d+[.)])?\s*(?:\[[ xX/-]\]\s*)?/, ''));
  }
  end();
  return blocks.filter((b) => /[\p{L}\p{N}]/u.test(b));
}

/** { words, sentences, paragraphs, avgSentence } of a note's prose. A sentence ends in . ! ? or …
 *  (a run of them counts once); a paragraph's last words count as a sentence even without one. */
export function proseStats(text) {
  const blocks = proseBlocks(text);
  let sentences = 0;
  for (const b of blocks) {
    // Leave out what isn't a sentence end: decimals (3.5), dots in links and file names (a.md), e.g., i.e.
    const s = b.replace(/\]\([^)]*\)/g, ']').replace(/\b(?:e\.g|i\.e|etc|vs|Mr|Mrs|Ms|Dr|St)\./gi, 'x').replace(/(\S)\.(\S)/g, '$1$2');
    const parts = s.split(/[.!?…]+(?=\s|$|["'”’)\]])/u);
    sentences += parts.filter((p) => /[\p{L}\p{N}]/u.test(p)).length;
  }
  const words = countWords(text);
  return { words, sentences, paragraphs: blocks.length, avgSentence: sentences ? Math.round((words / sentences) * 10) / 10 : 0 };
}

// ---------------------------------------------------------------- outline

/** The note's headings, in order: { level, name, line, end } where `end` is the line after its
 *  section (the next heading of the same or a higher level, or the end of the note). Headings in
 *  code blocks and the frontmatter don't count; tags are left out of the name. */
export function outline(text) {
  const lines = String(text || '').split('\n');
  const out = [];
  let fence = null, i = 0;
  const fm = String(text || '').match(FRONTMATTER);
  if (fm) i = fm[0].split('\n').length - 1;
  for (; i < lines.length; i++) {
    const f = lines[i].match(FENCE);
    if (f && (!fence || (f[1][0] === fence[0] && f[1].length >= fence.length))) { fence = fence ? null : f[1]; continue; }
    if (fence) continue;
    const h = HEADING.exec(lines[i]);
    if (!h) continue;
    out.push({ level: h[1].length, name: h[2].replace(TAGS, '').trim() || h[2].trim(), line: i, end: lines.length });
  }
  for (let a = 0; a < out.length; a++) {
    for (let b = a + 1; b < out.length; b++) if (out[b].level <= out[a].level) { out[a].end = out[b].line; break; }
  }
  return out;
}

/** The outline entry whose section holds line `ln` (the innermost one), or -1 above the first heading. */
export function sectionAt(items, ln) {
  let at = -1;
  for (let i = 0; i < items.length; i++) if (items[i].line <= ln) at = i; else break;
  return at;
}

/** The note with the section that starts at heading line `from` moved to just before line `to` (a
 *  heading's line, or the number of lines for the end of the note). The section keeps its text, its
 *  sub-headings and the blank lines it ends with. Unchanged text when the move goes nowhere. */
export function moveSection(text, from, to) {
  const nl = text.endsWith('\n');
  const lines = (nl ? text.slice(0, -1) : text).split('\n');
  const items = outline(lines.join('\n'));
  const sec = items.find((h) => h.line === from);
  if (!sec || to < 0 || to > lines.length) return text;
  if (to >= sec.line && to <= sec.end) return text; // into itself, or where it already is
  const block = lines.slice(sec.line, sec.end);
  // The block moves with a blank line after it, so it never runs into the heading it lands on.
  if (to < lines.length && block[block.length - 1].trim()) block.push('');
  const rest = [...lines.slice(0, sec.line), ...lines.slice(sec.end)];
  let at = to > sec.line ? to - (sec.end - sec.line) : to;
  // At the end of the note: a blank line before it if the text above doesn't end with one.
  if (at >= rest.length) { if (rest.length && rest[rest.length - 1].trim()) rest.push(''); at = rest.length; }
  rest.splice(at, 0, ...block);
  while (rest.length > 1 && rest[rest.length - 1] === '' && !nl) rest.pop();
  let out = rest.join('\n');
  if (nl) out = out.replace(/\n*$/, '\n');
  return out;
}

/** Move a section one step up or down among its neighbours: up, before the heading above it of the
 *  same or a higher level; down, after the section that follows it. */
export function moveSectionStep(text, from, dir) {
  const items = outline(text.endsWith('\n') ? text.slice(0, -1) : text);
  const i = items.findIndex((h) => h.line === from);
  if (i < 0) return text;
  const me = items[i];
  if (dir < 0) {
    for (let j = i - 1; j >= 0; j--) if (items[j].level <= me.level) return moveSection(text, from, items[j].line);
    return text;
  }
  const next = items.find((h) => h.line === me.end);
  if (!next) return text;
  return moveSection(text, from, next.end);
}

// ---------------------------------------------------------------- word goal per note

/** A note's word goal from its frontmatter: `word-goal: 1500` and, optionally, `word-goal-due: 2026-12-31`. */
export function noteGoal(text) {
  const m = String(text || '').match(FRONTMATTER);
  if (!m) return null;
  const g = m[0].match(/^word-goal\s*:\s*["']?(\d{1,7})["']?\s*$/im);
  if (!g || +g[1] < 1) return null;
  const d = m[0].match(/^word-goal-due\s*:\s*["']?(\d{4}-\d{2}-\d{2})["']?\s*$/im);
  return { goal: +g[1], due: d ? d[1] : null };
}

const dayNum = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86400000;
/** How a note stands against its goal: share done (0 to 1), words left, and with a due date the days
 *  left (today included) and the words a day still needed. */
export function goalProgress(words, goal, today) {
  const g = goal?.goal || 0;
  const out = { words, goal: g, pct: g ? Math.min(1, words / g) : 0, left: Math.max(0, g - words), met: g > 0 && words >= g, due: goal?.due || null, daysLeft: null, perDay: null, late: false };
  if (out.due && today) {
    out.daysLeft = dayNum(out.due) - dayNum(today) + 1;
    out.late = out.daysLeft < 1 && !out.met;
    if (out.daysLeft >= 1) out.perDay = Math.ceil(out.left / out.daysLeft);
  }
  return out;
}

// ---------------------------------------------------------------- daily note

export const addDay = (d, n) => new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10) + n)).toISOString().slice(0, 10);
/** Where the daily note for `day` lives: <folder>/<name>.md, the name from the pattern (2026-12-06 by
 *  default; see template-vars.js). The folder may be empty: the vault's root. */
export const cleanFolder = (f) => String(f || '').trim().replace(/^\/+|\/+$/g, '').replace(/\/{2,}/g, '/');
export const dailyPath = (folder, day, name = '') => (cleanFolder(folder) ? `${cleanFolder(folder)}/` : '') + `${dailyName(name, day)}.md`;
/** The day a path is the daily note of (with this folder and name pattern), or null. */
export function dailyDay(folder, path, name = '') {
  const f = cleanFolder(folder);
  const m = String(path || '').match(/^(?:(.*)\/)?([^/]+)\.md$/i);
  if (!m || (m[1] || '').toLowerCase() !== f.toLowerCase()) return null;
  return dailyDayOf(name, m[2]);
}
/** The nearest existing daily note before (dir -1) or after (dir 1) `day`, from the note paths, or null. */
export function nearbyDaily(folder, paths, day, dir, name = '') {
  let best = null;
  for (const p of paths) {
    const d = dailyDay(folder, p, name);
    if (!d || (dir < 0 ? d >= day : d <= day)) continue;
    if (!best || (dir < 0 ? d > best : d < best)) best = d;
  }
  return best;
}

// ---------------------------------------------------------------- unlinked mentions

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Places in `content` that mention `name` as plain text, not linked: [{ line, col, len, text }],
 *  `text` being the sentence (or a piece of the line) around it. Skips the frontmatter, code (fenced
 *  and inline), wikilinks and embeds, Markdown links and their addresses, bare URLs and tags. */
export function findMentions(content, name, { limit = 20 } = {}) {
  name = String(name || '').trim();
  if (name.length < 3) return [];
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escRe(name)}(?![\\p{L}\\p{N}_])`, 'giu');
  const lines = String(content || '').split('\n');
  const out = [];
  let fence = null, i = 0;
  const fm = String(content || '').match(FRONTMATTER);
  if (fm) i = fm[0].split('\n').length - 1;
  for (; i < lines.length && out.length < limit; i++) {
    const line = lines[i];
    const f = line.match(FENCE);
    if (f && (!fence || (f[1][0] === fence[0] && f[1].length >= fence.length))) { fence = fence ? null : f[1]; continue; }
    if (fence) continue;
    // Blank out what can't hold a mention, keeping every other character where it is.
    const masked = line
      .replace(/`[^`]*`/g, (m) => ' '.repeat(m.length))
      .replace(/!?\[\[[^\]]*\]\]/g, (m) => ' '.repeat(m.length))
      .replace(/!?\[[^\]]*\]\([^)]*\)/g, (m) => ' '.repeat(m.length))
      .replace(/<[^>]*>/g, (m) => ' '.repeat(m.length))
      .replace(/\b(?:https?:\/\/|mailto:)\S+/g, (m) => ' '.repeat(m.length))
      .replace(/(^|\s)#[\p{L}\p{N}_/-]+/gu, (m) => ' '.repeat(m.length))
      .replace(/\s\^[A-Za-z0-9-]+\s*$/, (m) => ' '.repeat(m.length));
    for (const m of masked.matchAll(re)) {
      out.push({ line: i, col: m.index, len: m[0].length, text: around(line, m.index, m[0].length) });
      if (out.length >= limit) break;
    }
  }
  return out;
}
/** The sentence around a match, trimmed to about 160 characters, without list or task marks. */
function around(line, col, len) {
  let a = 0, b = line.length;
  for (const m of line.slice(0, col).matchAll(/[.!?…]\s+/g)) a = m.index + m[0].length;
  const end = line.slice(col + len).search(/[.!?…](\s|$)/);
  if (end >= 0) b = col + len + end + 1;
  if (col - a > 80) a = line.lastIndexOf(' ', col - 60) + 1;
  if (b - col > 100) b = line.indexOf(' ', col + len + 60) > 0 ? line.indexOf(' ', col + len + 60) : b;
  const s = line.slice(a, b).replace(/^\s*(?:>\s*)*(?:[-*+]|\d+[.)])?\s*(?:\[[ xX/-]\]\s*)?/, '').trim();
  return (a > 0 && !/[.!?…]\s*$/.test(line.slice(0, a)) ? '…' : '') + s + (b < line.length && !/[.!?…]$/.test(s) ? '…' : '');
}
/** `content` with the mention at line/col (len characters) turned into a link to `target`: [[target]]
 *  if the text is the target's name as written, else [[target|text]]. Null if the text there isn't
 *  that name any more (the note changed meanwhile). */
export function linkMention(content, { line, col, len }, name, target = name) {
  const lines = String(content).split('\n');
  const l = lines[line];
  if (l == null) return null;
  const text = l.slice(col, col + len);
  if (text.toLowerCase() !== String(name).toLowerCase()) return null;
  const link = text === target ? `[[${target}]]` : `[[${target}|${text}]]`;
  lines[line] = l.slice(0, col) + link + l.slice(col + len);
  return lines.join('\n');
}

// ---------------------------------------------------------------- writing stats

/** Words written from the per-note daily counts (rows of { path, day, start, now }: a note's growth
 *  that day, a shrink counting as 0, the same rule as the words-written habit goal). Returns words by
 *  day, totals for the last 7 days, this month, the last 30 days and everything kept, the current and
 *  best streak of days with writing, the best day, and the notes and folders written most in the
 *  last 30 days. */
export function writingStats(rows, today, { top = 8 } = {}) {
  const days = {}, notes = new Map(), folders = new Map();
  const from30 = addDay(today, -29), from7 = addDay(today, -6), month = today.slice(0, 7);
  let first = null;
  for (const r of rows) {
    if (!r || r.day > today) continue;
    if (!first || r.day < first) first = r.day;
    const n = Math.max(0, (r.now ?? 0) - (r.start ?? 0));
    if (!n) continue;
    days[r.day] = (days[r.day] || 0) + n;
    if (r.day >= from30) {
      notes.set(r.path, (notes.get(r.path) || 0) + n);
      const dir = r.path.includes('/') ? r.path.slice(0, r.path.lastIndexOf('/')) : '';
      folders.set(dir, (folders.get(dir) || 0) + n);
    }
  }
  let week = 0, month30 = 0, thisMonth = 0, total = 0, bestDay = null;
  for (const [d, n] of Object.entries(days)) {
    total += n;
    if (d >= from7) week += n;
    if (d >= from30) month30 += n;
    if (d.slice(0, 7) === month) thisMonth += n;
    if (!bestDay || n > bestDay.words) bestDay = { day: d, words: n };
  }
  // Current streak: days in a row with writing, ending today (or yesterday, while today is still open).
  let streak = 0;
  for (let d = days[today] ? today : addDay(today, -1); days[d]; d = addDay(d, -1)) streak++;
  let best = 0, run = 0;
  for (const d of Object.keys(days).sort()) { run = days[addDay(d, -1)] ? run + 1 : 1; best = Math.max(best, run); }
  const rank = (m) => [...m].sort((a, b) => b[1] - a[1]).slice(0, top);
  return {
    today, first, days, week, thisMonth, month30, total, streak, best, bestDay,
    notes: rank(notes).map(([path, words]) => ({ path, words })),
    folders: rank(folders).map(([folder, words]) => ({ folder, words })),
  };
}
