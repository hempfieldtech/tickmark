// Recurring tasks: plain-English rules (Obsidian Tasks style) ⇄ iCalendar RRULE, and next-occurrence math.
// Shared by the server (sync) and the browser (checking an item in the preview).
//
//   🔁 every day | every 3 days | every other week | every weekday | every weekend
//   🔁 every week on Monday, Friday | every Tuesday and Thursday | every 2 weeks on Sat
//   🔁 every second Tuesday = every other Tuesday = every 2 weeks on Tuesday (an interval)
//   🔁 every month | on the 15th | on the 1st and 15th | on the last day | on the 2nd-to-last day
//   🔁 every month on the 2nd Tuesday | on the last Friday | on the 1st and 3rd Monday | on the last weekday
//   🔁 every 2nd Tuesday of the month | every last Friday (the same, said the other way round)
//   🔁 every year | every year on March 3 | every year on the 4th Thursday of November
//   … until 2027-06-01        (stops after that date)
//   … when done               (next date counts from when you complete it, not from the due date)
//   🔁 FREQ=MONTHLY;BYDAY=-1FR (any raw RRULE; Tickmark computes FREQ/INTERVAL/BYDAY/BYMONTHDAY/BYMONTH/BYSETPOS/WKST/COUNT/UNTIL)
//
// A rule is kept in canonical RRULE form, e.g. "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR". "When done" is
// stored as the extra part X-WHEN=DONE, which is written to CalDAV as a separate X- property.
// A rule's words always read back as the same rule; one with no words for it is shown as the RRULE.

const WD = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const WD_ORDER = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
const DAY_NAMES = { MO: 'Monday', TU: 'Tuesday', WE: 'Wednesday', TH: 'Thursday', FR: 'Friday', SA: 'Saturday', SU: 'Sunday' };
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const ORD = { first: 1, '1st': 1, second: 2, '2nd': 2, third: 3, '3rd': 3, fourth: 4, '4th': 4, fifth: 5, '5th': 5, last: -1 };
const UNITS = { day: 'DAILY', week: 'WEEKLY', month: 'MONTHLY', year: 'YEARLY' };
const UNIT_OF = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' };
const KNOWN = new Set(['FREQ', 'INTERVAL', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'BYSETPOS', 'COUNT', 'UNTIL', 'WKST', 'X-WHEN']);
const PART_ORDER = ['FREQ', 'INTERVAL', 'BYMONTH', 'BYMONTHDAY', 'BYDAY', 'BYSETPOS', 'COUNT', 'UNTIL', 'WKST', 'X-WHEN'];

const WEEKDAYS = 'MO,TU,WE,TH,FR', WEEKEND = 'SA,SU', ALL_DAYS = WD_ORDER.join(',');

function dayCode(word) {
  const w = word.toLowerCase().replace(/\.$/, '');
  if (w.length < 2) return null;
  for (const c of WD_ORDER) if (DAY_NAMES[c].toLowerCase().startsWith(w) && (w.length >= 3 || c.toLowerCase() === w)) return c;
  return null;
}
const ordinal = (n) => {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
};

// ---------------------------------------------------------------- canonical RRULE strings
export function parseRRule(s) {
  const o = {};
  for (const part of String(s || '').replace(/^RRULE:/i, '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) o[part.slice(0, i).trim().toUpperCase()] = part.slice(i + 1).trim().toUpperCase();
  }
  return o;
}

/** Apps write some rules in more than one way: turn each into the one form Tickmark has words for. */
function sameRule(r) {
  // "The last Friday" as the last of the month's Fridays (BYDAY=FR;BYSETPOS=-1) is BYDAY=-1FR, and the last
  // of all its days (BYDAY=MO,…,SU;BYSETPOS=-1) is BYMONTHDAY=-1.
  const oneMonth = r.FREQ === 'MONTHLY' || (r.FREQ === 'YEARLY' && /^\d+$/.test(r.BYMONTH || ''));
  if (r.BYSETPOS && r.BYDAY && !r.BYMONTHDAY && oneMonth) {
    const pos = r.BYSETPOS.split(',').map(Number);
    if (/^[A-Z]{2}$/.test(r.BYDAY) && pos.every((n) => n && Math.abs(n) <= 5)) {
      r.BYDAY = pos.sort((a, b) => a - b).map((n) => n + r.BYDAY).join(',');
      delete r.BYSETPOS;
    } else if (r.BYDAY === ALL_DAYS && pos.every((n) => n && Math.abs(n) <= 31)) {
      r.BYMONTHDAY = pos.join(',');
      delete r.BYDAY; delete r.BYSETPOS;
    }
  }
  // The week's first day only matters to "every 2 weeks" (or a place in the week) with days on both sides of it.
  if (r.WKST) {
    const at = WD_ORDER.indexOf(r.WKST), days = (r.BYDAY || '').split(',').map((d) => WD_ORDER.indexOf(d.slice(-2)));
    if (!(r.FREQ === 'WEEKLY' && (+r.INTERVAL > 1 || r.BYSETPOS) && days.some((d) => d < at) && days.some((d) => d >= at))) delete r.WKST;
  }
}

/** Stable form, so the same rule written by two clients compares equal. */
export function formatRRule(o) {
  const r = { ...o };
  if (r.INTERVAL === '1') delete r.INTERVAL;
  if (r.BYDAY) {
    const rank = (d) => { const m = d.match(/^([+-]?\d+)?([A-Z]{2})$/); return m ? (m[1] ? +m[1] * 10 : 0) * 10 + WD_ORDER.indexOf(m[2]) : 999; };
    r.BYDAY = r.BYDAY.split(',').filter(Boolean).map((d) => d.replace(/^\+/, '')).sort((a, b) => rank(a) - rank(b)).join(',');
  }
  sameRule(r);
  for (const k of ['BYMONTHDAY', 'BYMONTH', 'BYSETPOS']) if (r[k]) r[k] = r[k].split(',').map(Number).sort((a, b) => a - b).join(',');
  if (r.UNTIL) r.UNTIL = r.UNTIL.slice(0, 8);
  const keys = Object.keys(r).filter((k) => r[k] !== undefined && r[k] !== '')
    .sort((a, b) => (PART_ORDER.indexOf(a) + 1 || 99) - (PART_ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b));
  return keys.map((k) => `${k}=${r[k]}`).join(';');
}

export const normalizeRRule = (s) => {
  const o = parseRRule(s);
  return o.FREQ && UNIT_OF[o.FREQ] ? formatRRule(o) : null;
};

// ---------------------------------------------------------------- text → rule
/** A place in the month: "2nd" → 2, "last" → -1, "2nd-to-last" → -2; null if it's none. */
function place(w) {
  const m = w.match(/^(?:(\w+?)(?:-to-|[ -])last|(\w+))$/);
  if (!m) return null;
  const k = ORD[m[1] || m[2]] ?? (/^\d{1,2}(st|nd|rd|th)?$/.test(m[1] || m[2]) ? parseInt(m[1] || m[2], 10) : null);
  return !k ? null : m[1] ? (k > 1 ? -k : null) : k;
}
/**
 * "the 15th", "the 1st and 3rd Monday", "the last weekday", "the 1st Monday and 3rd Friday": the rule parts
 * for those days of a month (or year, with `most` higher), or null. A place without a day takes the next one's.
 */
function placesOf(text, most = 5) {
  const items = text.replace(/^day\s+/, '').replace(/(\w+) to last/g, '$1-to-last').split(/\s*(?:,\s*and\b|,|\band\b|&)\s*/).map((x) => x.replace(/^the\s+/, ''));
  let noun = null;
  const out = [];
  for (const it of items.reverse()) {
    const m = it.match(/^(\S+)(?:\s+(.+))?$/);
    const at = m && place(m[1]);
    if (!at) return null;
    if (m[2]) noun = /^days?$/.test(m[2]) ? 'day' : /^weekdays?$/.test(m[2]) ? 'weekday' : /^weekend days?$/.test(m[2]) ? 'weekend' : dayCode(m[2]);
    else if (!noun) noun = 'day';
    if (!noun) return null;
    out.push([at, noun]);
  }
  const nouns = new Set(out.map(([, n]) => n)), nums = out.map(([n]) => n);
  if (nouns.has('day')) return nouns.size === 1 && nums.every((n) => Math.abs(n) <= 31) ? { BYMONTHDAY: nums.join(',') } : null;
  if (nouns.has('weekday') || nouns.has('weekend')) return nouns.size === 1 && nums.every((n) => Math.abs(n) <= 23) ? { BYDAY: nouns.has('weekday') ? WEEKDAYS : WEEKEND, BYSETPOS: nums.join(',') } : null;
  return nums.every((n) => Math.abs(n) <= most) ? { BYDAY: out.map(([n, d]) => n + d).join(',') } : null;
}
const monthOn = (r, on) => { const p = placesOf(on); return p && formatRRule({ ...r, FREQ: 'MONTHLY', ...p }); };
const monthNo = (w) => (w.length >= 3 ? MONTHS.findIndex((x) => x.startsWith(w)) + 1 : 0);
/** "march 3", "3 march", "the 4th thursday of november", "the 1st of march, june", "the last friday of the year". */
function yearOn(r, on) {
  r = { ...r, FREQ: 'YEARLY' };
  const md = on.match(/^([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?$/), dm = on.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)$/);
  if (md || dm) {
    const mon = monthNo(md ? md[1] : dm[2]), day = +(md ? md[2] : dm[1]);
    return mon && day >= 1 && day <= 31 ? formatRRule({ ...r, BYMONTH: String(mon), BYMONTHDAY: String(day) }) : null;
  }
  const m = on.match(/^(.+) (?:of|in) (.+)$/);
  if (!m) return null;
  if (/^(the|each|every) year$/.test(m[2])) {
    const p = placesOf(m[1], 53);
    return p?.BYDAY && !p.BYSETPOS ? formatRRule({ ...r, ...p }) : null;
  }
  const months = m[2].split(/\s*(?:,\s*and\b|,|\band\b|&)\s*/).map(monthNo), p = placesOf(m[1]);
  // "The last weekday of March and June" has no RRULE: a place counts through the whole year's days.
  return p && months.every(Boolean) && !(p.BYSETPOS && months.length > 1) ? formatRRule({ ...r, BYMONTH: months.join(','), ...p }) : null;
}

/** Parse the text after 🔁. Returns a canonical rule, or null if it isn't understood. */
export function parseRecurrence(text) {
  let s = String(text || '').trim().replace(/\s+/g, ' ');
  if (!s) return null;
  if (/^(rrule:)?freq=/i.test(s)) return normalizeRRule(s.replace(/\s+/g, ''));
  s = s.toLowerCase().replace(/[.,]$/, '');
  const r = {};
  const wd = s.match(/\s+when done$/);
  if (wd) { r['X-WHEN'] = 'DONE'; s = s.slice(0, wd.index); }
  const until = s.match(/\s+until (\d{4})-(\d{2})-(\d{2})$/);
  if (until) { r.UNTIL = until[1] + until[2] + until[3]; s = s.slice(0, until.index); }
  const m = s.match(/^every\s+(.+)$/);
  if (!m) return null;
  let rest = m[1].replace(/^other\s+/, '2 ');

  const days = (list) => {
    const codes = list.split(/\s*(?:,|\band\b|&)\s*/).filter(Boolean).map(dayCode);
    return codes.length && codes.every(Boolean) ? codes.join(',') : null;
  };
  // "every second Tuesday", "every 3rd week": an interval, like "every other". In the month it's
  // "every 2nd Tuesday of the month" (or "every month on the 2nd Tuesday").
  const of = rest.match(/^(?:the )?(.+?) (?:of|in) (.+)$/);
  if (of && !/ on /.test(of[1])) return /^(the|each|every) month$/.test(of[2]) ? monthOn(r, of[1]) : yearOn(r, rest.replace(/^the /, ''));
  // "Every last Friday", "every 1st and 3rd Monday": no interval could mean these, so the month it is.
  if (/^(first|1st|last|\w+(-| )to(-| )last)\s/.test(rest) || /^\w+\s*(,|and|&).*\s[a-z]+$/.test(rest)) {
    const m1 = placesOf(rest);
    if (m1?.BYDAY) return formatRRule({ ...r, FREQ: 'MONTHLY', ...m1 });
  }
  const nthOf = rest.match(/^(second|third|fourth|fifth|\d{1,2}(?:nd|rd|th|st))\s+(.+)$/);
  if (nthOf) { const k = ORD[nthOf[1]] || parseInt(nthOf[1], 10); if (k > 1) rest = `${k} ${nthOf[2]}`; }
  const every = rest.match(/^(\d{1,3})\s+(.+)$/);
  const some = every && +every[1] >= 1 && days(every[2]);
  if (some) return formatRRule({ ...r, FREQ: 'WEEKLY', INTERVAL: String(+every[1]), BYDAY: some });
  if (rest === 'weekday') return formatRRule({ ...r, FREQ: 'WEEKLY', BYDAY: 'MO,TU,WE,TH,FR' });
  if (rest === 'weekend') return formatRRule({ ...r, FREQ: 'WEEKLY', BYDAY: 'SA,SU' });
  const bare = days(rest);
  if (bare) return formatRRule({ ...r, FREQ: 'WEEKLY', BYDAY: bare });

  const u = rest.match(/^(?:(\d+)\s+)?(day|week|month|year)s?(?:\s+on\s+(?:the\s+)?(.+))?$/);
  if (!u) return null;
  const n = u[1] ? parseInt(u[1], 10) : 1;
  if (!(n >= 1 && n <= 999)) return null;
  r.FREQ = UNITS[u[2]];
  if (n > 1) r.INTERVAL = String(n);
  const on = u[3];
  if (!on) return formatRRule(r);

  if (r.FREQ === 'WEEKLY') {
    const d = days(on);
    if (!d) return null;
    r.BYDAY = d;
    return formatRRule(r);
  }
  if (r.FREQ === 'MONTHLY') {
    return monthOn(r, on.replace(/ of (?:the|each|every) month$/, ''));
  }
  if (r.FREQ === 'YEARLY') return yearOn(r, on);
  return null;
}

// ---------------------------------------------------------------- rule → text
const placeText = (n) => (n === -1 ? 'last' : n < 0 ? `${ordinal(-n)}-to-last` : ordinal(n));
/** 1, 2, … then …, -2, -1: the order they come in a month. */
const inMonth = (a, b) => (a > 0 ? a : a + 1000) - (b > 0 ? b : b + 1000);
/** The days of a month a rule names, as placesOf() reads them ("1st and 3rd Monday"); null if there are no words for it. */
function placesText(r, most = 5) {
  if (r.BYDAY && r.BYMONTHDAY) return null;
  const join = (list) => list.join(' and ');
  const ints = (v, max) => { const l = v.split(',').map(Number); return l.every((n) => Number.isInteger(n) && n && Math.abs(n) <= max) ? l.sort(inMonth) : null; };
  if (r.BYMONTHDAY) {
    const ds = !r.BYSETPOS && ints(r.BYMONTHDAY, 31);
    return ds ? join(ds.map(placeText)) + (ds.at(-1) < 0 ? ' day' : '') : null;
  }
  if (!r.BYDAY) return null;
  if (r.BYSETPOS) {
    const ps = ints(r.BYSETPOS, 23), noun = { [WEEKDAYS]: 'weekday', [WEEKEND]: 'weekend day' }[r.BYDAY];
    return ps && noun ? `${join(ps.map(placeText))} ${noun}` : null;
  }
  const ds = r.BYDAY.split(',').map((d) => d.match(/^(-?\d{1,2})([A-Z]{2})$/)).map((m) => m && DAY_NAMES[m[2]] && +m[1] && Math.abs(+m[1]) <= most && [+m[1], DAY_NAMES[m[2]]]);
  if (!ds.every(Boolean)) return null;
  ds.sort((a, b) => inMonth(a[0], b[0]));
  return join(ds.map(([n, d], i) => placeText(n) + (ds[i + 1]?.[1] === d ? '' : ` ${d}`)));
}

/** Plain-English form of a rule. Falls back to the raw RRULE when there's no simple phrase for it. */
export function describeRecurrence(rule) {
  const r = parseRRule(rule);
  const raw = () => formatRRule(r);
  if (!UNIT_OF[r.FREQ] || r.COUNT || Object.keys(r).some((k) => !KNOWN.has(k))) return raw();
  const n = +(r.INTERVAL || 1);
  const unit = UNIT_OF[r.FREQ];
  let s = n === 1 ? `every ${unit}` : `every ${n} ${unit}s`;
  const byday = r.BYDAY ? r.BYDAY.split(',') : [];
  const plain = byday.every((d) => /^[A-Z]{2}$/.test(d));
  if (r.FREQ === 'DAILY' && (byday.length || r.BYMONTHDAY || r.BYMONTH || r.BYSETPOS)) return raw();
  if (r.FREQ === 'WEEKLY') {
    if (r.BYMONTHDAY || r.BYMONTH || r.BYSETPOS || !plain) return raw();
    if (n === 1 && r.BYDAY === 'MO,TU,WE,TH,FR') s = 'every weekday';
    else if (n === 1 && r.BYDAY === 'SA,SU') s = 'every weekend';
    else if (byday.length) s += ' on ' + byday.map((d) => DAY_NAMES[d]).join(', ');
  }
  if (r.WKST) return raw();
  if (r.FREQ === 'MONTHLY') {
    if (r.BYMONTH) return raw();
    if (byday.length || r.BYMONTHDAY || r.BYSETPOS) {
      const p = placesText(r);
      if (!p) return raw();
      s += ` on the ${p}`;
    }
  }
  if (r.FREQ === 'YEARLY' && (byday.length || r.BYMONTH || r.BYMONTHDAY || r.BYSETPOS)) {
    const months = r.BYMONTH ? r.BYMONTH.split(',').map((m) => MONTHS[m - 1]).map((m) => m && m[0].toUpperCase() + m.slice(1)) : [];
    if (months.some((m) => !m)) return raw();
    if (months.length === 1 && !byday.length && !r.BYSETPOS && /^([1-9]|[12]\d|3[01])$/.test(r.BYMONTHDAY || '')) s += ` on ${months[0]} ${+r.BYMONTHDAY}`;
    else {
      const p = placesText(r, months.length ? 5 : 53);
      if (!p || (!months.length && (r.BYMONTHDAY || r.BYSETPOS)) || (months.length > 1 && r.BYSETPOS)) return raw();
      s += ` on the ${p} of ${months.join(' and ') || 'the year'}`;
    }
  }
  if (r.UNTIL) s += ` until ${r.UNTIL.slice(0, 4)}-${r.UNTIL.slice(4, 6)}-${r.UNTIL.slice(6, 8)}`;
  if (r['X-WHEN'] === 'DONE') s += ' when done';
  return s;
}

/**
 * The monthly choices the Repeats menus offer for a date (YYYY-MM-DD, or '' for none picked yet): its
 * weekday's place in the month ("2nd Tuesday", and "last Friday" in the last week), then the last weekday and
 * last day. Each is { value, label }; the value is the rule in the words describeRecurrence gives.
 */
export function monthlyChoices(date) {
  const at = [];
  if (/^\d{4}-\d{2}-\d{2}$/.test(date || '')) {
    const d = toD(date), k = d.getUTCDate(), wd = WD[d.getUTCDay()];
    if (k <= 28) at.push(Math.ceil(k / 7) + wd);
    if (k > dim(d.getUTCFullYear(), d.getUTCMonth()) - 7) at.push(-1 + wd);
  }
  return [...at.map((x) => `FREQ=MONTHLY;BYDAY=${x}`), `FREQ=MONTHLY;BYDAY=${WEEKDAYS};BYSETPOS=-1`, 'FREQ=MONTHLY;BYMONTHDAY=-1']
    .map(describeRecurrence).map((value) => ({ value, label: value[0].toUpperCase() + value.slice(1) }));
}

// ---------------------------------------------------------------- next occurrence
const toD = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const fromD = (d) => d.toISOString().slice(0, 10);
const dim = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

const mondayOf = (n) => n - ((n + 3) % 7 + 7) % 7; // day numbers count from 1970-01-01, a Thursday
const dayNo = (d) => Math.round(d.getTime() / 86400000);
const list = (v) => (v ? v.split(',') : []);
/** Can Tickmark work out this rule's dates? (Not with BYWEEKNO, BYYEARDAY or hourly parts, or a malformed value.) */
export function canCompute(rule) {
  const r = typeof rule === 'string' ? parseRRule(rule) : rule;
  const ints = (v, max) => list(v).every((x) => /^[+-]?\d+$/.test(x) && +x && Math.abs(+x) <= max);
  return !!UNIT_OF[r.FREQ] && Object.keys(r).every((k) => KNOWN.has(k)) && /^[1-9]\d{0,3}$/.test(r.INTERVAL || '1') &&
    list(r.BYDAY).every((d) => /^([+-]?[1-9]\d?)?(MO|TU|WE|TH|FR|SA|SU)$/.test(d)) && ints(r.BYMONTHDAY, 31) && ints(r.BYSETPOS, 366) &&
    list(r.BYMONTH).every((m) => /^\d+$/.test(m) && +m >= 1 && +m <= 12) && (!r.BYSETPOS || !!(r.BYDAY || r.BYMONTHDAY || r.BYMONTH));
}
/** Which round of the rule (day, week, month or year, as a running number) a date is in. */
function roundOf(r, d) {
  if (r.FREQ === 'DAILY') return dayNo(d);
  if (r.FREQ === 'WEEKLY') { const off = Math.max(0, WD_ORDER.indexOf(r.WKST || 'MO')); return (mondayOf(dayNo(d) - off) + 3) / 7; }
  return r.FREQ === 'MONTHLY' ? d.getUTCFullYear() * 12 + d.getUTCMonth() : d.getUTCFullYear();
}
/** The rule's dates (day numbers, in order) in one round, as RFC 5545 says. `anchor` is a date it's known to
 *  fall on: the weekday or day of the month when the rule names none. */
function datesIn(r, round, anchor) {
  const byday = list(r.BYDAY), dom = list(r.BYMONTHDAY).map(Number), months = list(r.BYMONTH).map(Number);
  const wdOf = (n) => WD[(((n + 4) % 7) + 7) % 7];
  /** The days of one stretch (a month, or a year for a BYDAY place in the year) that match BYMONTHDAY and BYDAY. */
  const within = (from, len) => {
    const out = [];
    for (let i = 0; i < len; i++) {
      const n = from + i, wd = wdOf(n);
      if (dom.length && !dom.some((x) => x === i + 1 || x === i - len)) continue;
      if (byday.length && !byday.some((b) => b.slice(-2) === wd && (b.length === 2 || +b.slice(0, -2) === Math.floor(i / 7) + 1 || +b.slice(0, -2) === -Math.floor((len - 1 - i) / 7) - 1))) continue;
      out.push(n);
    }
    return out;
  };
  const month = (y, m) => {
    const from = dayNo(new Date(Date.UTC(y, m, 1))), len = dim(y, m);
    // "every month" from the 31st lands on the last day of shorter months.
    return dom.length || byday.length ? within(from, len) : [from + Math.min(anchor.getUTCDate(), len) - 1];
  };
  let out;
  if (r.FREQ === 'DAILY' || r.FREQ === 'WEEKLY') {
    const start = r.FREQ === 'DAILY' ? round : round * 7 - 3 + Math.max(0, WD_ORDER.indexOf(r.WKST || 'MO'));
    const days = byday.length ? byday.map((b) => b.slice(-2)) : r.FREQ === 'WEEKLY' ? [WD[anchor.getUTCDay()]] : WD;
    out = [...Array(r.FREQ === 'DAILY' ? 1 : 7)].map((_, i) => start + i).filter((n) => {
      const d = new Date(n * 86400000), k = d.getUTCDate();
      return days.includes(wdOf(n)) && (!months.length || months.includes(d.getUTCMonth() + 1)) &&
        (!dom.length || dom.some((x) => x === k || x === k - dim(d.getUTCFullYear(), d.getUTCMonth()) - 1));
    });
  } else if (r.FREQ === 'MONTHLY') {
    const y = Math.floor(round / 12), m = round - y * 12;
    out = months.length && !months.includes(m + 1) ? [] : month(y, m);
  } else if (months.length || dom.length) out = (months.length ? months : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]).flatMap((m) => month(round, m - 1));
  else if (byday.length) { const from = dayNo(new Date(Date.UTC(round, 0, 1))); out = within(from, dayNo(new Date(Date.UTC(round + 1, 0, 1))) - from); }
  else out = month(round, anchor.getUTCMonth());
  if (!r.BYSETPOS) return out;
  return [...new Set(list(r.BYSETPOS).map((p) => out[p > 0 ? p - 1 : out.length + +p]).filter((n) => n !== undefined))].sort((a, b) => a - b);
}

/** Does the rule fall on `day`? `anchor` is a date it's known to fall on (both YYYY-MM-DD). UNTIL and COUNT aren't looked at. */
export function fallsOn(rule, anchor, day) {
  // Habits asks for hundreds of days of one rule in a row: keep the rule read, and its last round's dates.
  if (last.rule !== rule || last.anchor !== anchor) {
    const r = parseRRule(rule);
    last = { rule, anchor, r: canCompute(r) ? r : null, a: toD(anchor), round: null, dates: [] };
    if (last.r) last.from = roundOf(r, last.a);
  }
  if (!last.r) return false;
  const d = toD(day), round = roundOf(last.r, d);
  if ((round - last.from) % +(last.r.INTERVAL || 1) !== 0) return false;
  if (last.round !== round) Object.assign(last, { round, dates: datesIn(last.r, round, last.a) });
  return last.dates.includes(dayNo(d));
}
let last = {};

// How many rounds to look ahead before saying there's no next one (29 February, a 5th Friday every 12 months…).
const LOOK = { DAILY: 10500, WEEKLY: 600, MONTHLY: 480, YEARLY: 60 };
/** The rule's first date after `base`, counting its rounds from the one `base` is in. */
function nextDate(r, base, anchor) {
  const n = +(r.INTERVAL || 1), first = roundOf(r, base), after = dayNo(base);
  for (let k = 0; k <= LOOK[r.FREQ]; k++) {
    const hit = datesIn(r, first + k * n, anchor).find((d) => d > after);
    if (hit !== undefined) return new Date(hit * 86400000);
  }
  return null;
}

/**
 * The occurrence after this one. `due` is "YYYY-MM-DD[ HH:MM]" or null; `doneDate` is the completion
 * date (used for "when done" rules, and when there's no due date). Returns { due, rule } with the
 * rule updated (COUNT counts down), or null when the series is over or the rule can't be computed.
 * A rule that repeats from the due date skips on past `today` (overdue done late → next date after today).
 */
export function nextOccurrence(rule, { due = null, doneDate = null, today, stepOnce = false, landToday = false }) {
  const r = parseRRule(rule);
  if (!canCompute(r)) return null;
  if (r.COUNT && +r.COUNT <= 1) return null;
  const time = due && due.includes(' ') ? due.slice(11) : null;
  const fromDone = r['X-WHEN'] === 'DONE' || !due;
  const baseStr = fromDone ? (doneDate || today) : due.slice(0, 10);
  const base = toD(baseStr);
  // The day of the month "every month" keeps comes from the due date; the weekday of a rule that names none
  // and counts from when it's done is the day it was done
  // (or its month, for a yearly one).
  let anchor = due && !(fromDone && r.FREQ === 'WEEKLY') ? toD(due.slice(0, 10)) : base;
  if (fromDone && r.FREQ === 'YEARLY') {
    const y = base.getUTCFullYear(), m = base.getUTCMonth();
    anchor = new Date(Date.UTC(y, m, Math.min(anchor.getUTCDate(), dim(y, m))));
  }
  let next = nextDate(r, base, anchor);
  if (!next) return null;
  // An overdue task done late lands on its first date after today, like task apps do, instead of
  // one step on from the old date (which would often still be overdue). Pass `stepOnce` for the old step.
  // `landToday`: today counts as well (skipping an overdue one leaves today's occurrence due).
  if (!fromDone && today && !stepOnce) {
    const t = toD(today);
    for (let k = 0; next && (landToday ? next < t : next <= t) && k < 5000; k++) next = nextDate(r, next, anchor);
    if (!next) return null;
  }
  if (r.UNTIL && fromD(next).replace(/-/g, '') > r.UNTIL.slice(0, 8)) return null;
  if (r.COUNT) r.COUNT = String(+r.COUNT - 1);
  return { due: fromD(next) + (time ? ' ' + time : ''), rule: formatRRule(r) };
}
