// Template variables, shared by templates (⋯ → Apply template, new notes), daily notes and [[{{date}}]] links:
//   {{date}} 2026-12-08 · {{time}} 14:05 · {{datetime}} 2026-12-08 14:05 · {{title}} the note's name
// and the same with a format of their own, after a colon: {{date:DD.MM.YYYY}}, {{date:dddd, D MMMM}}, {{time:h:mm A}}.
//
// Format tokens (as in Obsidian and moment.js):
//   YYYY 2026 · YY 26 · MMMM December · MMM Dec · MM 12 · M 12 · DD 08 · D 8 · dddd Tuesday · ddd Tue
//   HH 14 · H 14 · hh 02 · h 2 · mm 05 (minutes) · ss 09 · A PM · a pm · [text] is kept as written.
// yyyy and dd work as YYYY and DD, and in a format with no M and no hours (like yyyy-mm-dd), mm is the month.
// Names of months and days are English, so a daily note's name is the same on every device.

export const DATE_FORMAT = 'YYYY-MM-DD';
export const TIME_FORMAT = 'HH:mm';
const DEFAULTS = { date: DATE_FORMAT, time: TIME_FORMAT, datetime: `${DATE_FORMAT} ${TIME_FORMAT}` };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const TOKEN = /\[([^\]]*)\]|YYYY|yyyy|YY|yy|MMMM|MMM|MM|M|dddd|ddd|DD|dd|D|d|HH|H|hh|h|mm|m|ss|s|A|a/g;
/** {{name}} or {{name:format}}, spaces allowed around both. */
export const VAR_RE = /\{\{\s*(date|time|datetime|title)\s*(?::([^{}]*?))?\s*\}\}/gi;

const pad = (n) => String(n).padStart(2, '0');
/** mm is the month in a format with no M and no hours (yyyy-mm-dd), else the minutes. */
const mmIsMonth = (fmt) => !/[MHh]/.test(fmt.replace(/\[[^\]]*\]/g, ''));

/** One token's value for date `d`. */
function tokenValue(tok, d, monthMm) {
  const h12 = d.getHours() % 12 || 12;
  switch (tok) {
    case 'YYYY': case 'yyyy': return String(d.getFullYear());
    case 'YY': case 'yy': return pad(d.getFullYear() % 100);
    case 'MMMM': return MONTHS[d.getMonth()];
    case 'MMM': return MONTHS[d.getMonth()].slice(0, 3);
    case 'MM': return pad(d.getMonth() + 1);
    case 'M': return String(d.getMonth() + 1);
    case 'dddd': return DAYS[d.getDay()];
    case 'ddd': return DAYS[d.getDay()].slice(0, 3);
    case 'DD': case 'dd': return pad(d.getDate());
    case 'D': case 'd': return String(d.getDate());
    case 'HH': return pad(d.getHours());
    case 'H': return String(d.getHours());
    case 'hh': return pad(h12);
    case 'h': return String(h12);
    case 'mm': return monthMm ? pad(d.getMonth() + 1) : pad(d.getMinutes());
    case 'm': return monthMm ? String(d.getMonth() + 1) : String(d.getMinutes());
    case 'ss': return pad(d.getSeconds());
    case 's': return String(d.getSeconds());
    case 'A': return d.getHours() < 12 ? 'AM' : 'PM';
    case 'a': return d.getHours() < 12 ? 'am' : 'pm';
  }
  return tok;
}

/** `d` written in `fmt` (YYYY-MM-DD when empty). */
export function formatDate(d, fmt = DATE_FORMAT) {
  fmt = String(fmt || DATE_FORMAT);
  const monthMm = mmIsMonth(fmt);
  return fmt.replace(TOKEN, (tok, lit) => (lit !== undefined ? lit : tokenValue(tok, d, monthMm)));
}

/** A Date for `day` (YYYY-MM-DD, or a Date) with the clock time of `now`. */
function dateFor(day, now) {
  if (!day) return now;
  if (day instanceof Date) return day;
  const [y, m, dd] = String(day).split('-').map(Number);
  return new Date(y, m - 1, dd, now.getHours(), now.getMinutes(), now.getSeconds());
}

/**
 * Fill the variables in `text`. `day` (YYYY-MM-DD) is the date {{date}} stands for (today by default; a daily
 * note's own day), `now` the clock for {{time}}, `title` the note's name. A variable with no value given for
 * it (title: undefined) stays as written.
 */
export function fillVars(text, { day = null, now = new Date(), title } = {}) {
  const d = dateFor(day, now);
  return String(text).replace(VAR_RE, (all, name, fmt) => {
    const k = name.toLowerCase();
    if (k === 'title') return title === undefined ? all : title;
    return formatDate(d, fmt && fmt.trim() ? fmt.trim() : DEFAULTS[k]);
  });
}

// ---------------------------------------------------------------- daily note names

export const DAILY_NAME = '{{date}}';
/** A name pattern for daily notes, with " {{date}}" added when it has no date in it (each day needs its own name). */
export function dailyPattern(name) {
  const p = String(name || '').trim() || DAILY_NAME;
  return /\{\{\s*(date|datetime)\s*(?::[^{}]*)?\}\}/i.test(p) ? p : `${p} {{date}}`;
}
/** Characters a note name can't hold (paths, links, block ids) become "-". */
const cleanName = (s) => s.replace(/[\\/:*?"<>|#^[\]]/g, '-').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
/** The daily note's name for `day` (YYYY-MM-DD) under name pattern `name`: "2026-12-08", "Journal 2026-12-08"… */
export function dailyName(name, day) {
  return cleanName(fillVars(dailyPattern(name), { day, now: dateFor(day, new Date(2000, 0, 1)), title: '' })) || day;
}

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const BAD = /[\\/:*?"<>|#^[\]]/g;
/** Literal text of a name pattern, as a regex: the characters cleanName swaps out are swapped here too. */
const litRe = (s) => escRe(s.replace(BAD, '-'));
const NAMES = (list, n) => list.map((x) => (n ? x.slice(0, n) : x)).join('|');
/** A regex for one format's output, with named parts for the year, month and day. */
function formatRe(fmt, seen) {
  const monthMm = mmIsMonth(fmt);
  const group = (key, re) => { if (seen.has(key)) return `(?:${re})`; seen.add(key); return `(?<${key}>${re})`; };
  const part = (tok, lit) => {
    if (lit !== undefined) return litRe(lit);
    switch (tok) {
      case 'YYYY': case 'yyyy': return group('y', '\\d{4}');
      case 'YY': case 'yy': return group('yy', '\\d{2}');
      case 'MMMM': return group('mname', NAMES(MONTHS));
      case 'MMM': return group('mshort', NAMES(MONTHS, 3));
      case 'MM': return group('m', '\\d{2}');
      case 'M': return group('m', '\\d{1,2}');
      case 'dddd': return `(?:${NAMES(DAYS)})`;
      case 'ddd': return `(?:${NAMES(DAYS, 3)})`;
      case 'DD': case 'dd': return group('d', '\\d{2}');
      case 'D': case 'd': return group('d', '\\d{1,2}');
      case 'mm': return monthMm ? group('m', '\\d{2}') : '\\d{2}';
      case 'm': return monthMm ? group('m', '\\d{1,2}') : '\\d{1,2}';
      case 'A': return '(?:AM|PM)';
      case 'a': return '(?:am|pm)';
      default: return '\\d{1,2}';
    }
  };
  // Text between the tokens is literal too (with the same swaps as the name).
  let re = '', last = 0;
  for (const m of fmt.matchAll(TOKEN)) { re += litRe(fmt.slice(last, m.index)) + part(m[0], m[1]); last = m.index + m[0].length; }
  return re + litRe(fmt.slice(last));
}
/** The day (YYYY-MM-DD) a note name is the daily note of, under name pattern `name`, or null. */
export function dailyDayOf(name, noteName) {
  const pattern = dailyPattern(name), seen = new Set();
  let re = '', last = 0;
  for (const m of pattern.matchAll(VAR_RE)) {
    re += litRe(pattern.slice(last, m.index));
    const k = m[1].toLowerCase();
    re += k === 'title' ? '' : formatRe((m[2] || '').trim() || DEFAULTS[k], seen);
    last = m.index + m[0].length;
  }
  re += litRe(pattern.slice(last));
  let hit;
  try { hit = new RegExp(`^\\s*${re.replace(/(\\ )+|\s+/g, '\\s*')}\\s*$`, 'i').exec(String(noteName)); } catch { return null; }
  if (!hit) return null;
  const g = hit.groups || {};
  const year = g.y ? +g.y : g.yy ? 2000 + +g.yy : null;
  const lower = (s) => s.toLowerCase();
  const month = g.m ? +g.m : g.mname ? MONTHS.map(lower).indexOf(lower(g.mname)) + 1 : g.mshort ? MONTHS.map((x) => lower(x.slice(0, 3))).indexOf(lower(g.mshort)) + 1 : null;
  const dd = g.d ? +g.d : null;
  if (!year || !month || !dd || month > 12 || dd > 31) return null;
  const day = `${year}-${pad(month)}-${pad(dd)}`;
  // Only a name this pattern would give that day counts (a wrong weekday, 31 February…).
  return dailyName(name, day).toLowerCase() === cleanName(String(noteName)).toLowerCase() ? day : null;
}
