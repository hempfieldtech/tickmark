// Calendar events (VEVENT) for the Calendar view: read from, and written to, the events calendar each
// CalDAV account can name (Settings → CalDAV → Events calendar). Events aren't in any note: they live on
// the CalDAV server only, so the Calendar shows them next to your dated tasks and can add, move and
// delete them.
//
// Times go to the browser as ISO strings it can read: "2026-11-29" for an all-day event,
// "2026-11-29T14:00:00.000Z" for a timed one (UTC, also when the event names a time zone), or
// "2026-11-29T14:00" (no zone: floating, the same wall-clock time everywhere).

import crypto from 'node:crypto';
import { parseICS, serializeICS, escapeText, unescapeText } from './ical.js';

const getProp = (c, name) => c.props.find((p) => p.name === name);

/** Offset (ms) of a time zone at a UTC instant, or null for a zone this runtime doesn't know. */
function tzOffset(utcMs, tz) {
  try {
    const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const v = Object.fromEntries(f.formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
    return Date.UTC(+v.year, +v.month - 1, +v.day, +v.hour % 24, +v.minute, +v.second) - utcMs;
  } catch { return null; }
}
/** A wall-clock time in a time zone, as a UTC instant (ms), or null when the zone is unknown. */
function zonedToUtc(y, mo, d, h, mi, s, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  const o1 = tzOffset(guess, tz);
  if (o1 == null) return null;
  const o2 = tzOffset(guess - o1, tz);
  return guess - (o2 ?? o1);
}

/** "-0430" in ms, or null. */
function offsetMs(v) {
  const m = /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec(String(v || '').trim());
  return m && (m[1] === '-' ? -1 : 1) * ((+m[2] * 60 + +m[3]) * 60 + (+m[4] || 0)) * 1000;
}
const wallMs = (v) => { const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?)?/.exec(v || ''); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] || 0, +m[5] || 0, +m[6] || 0) : null; };
/** When a VTIMEZONE's yearly rule ("the 2nd Sunday of March") starts in a year, as wall-clock ms, or null. */
function onsetIn(year, rule, first) {
  const r = Object.fromEntries(rule.toUpperCase().split(';').map((x) => x.split('=')));
  const day = /^([+-]?\d)(SU|MO|TU|WE|TH|FR|SA)$/.exec(r.BYDAY || '');
  if (r.FREQ !== 'YEARLY' || !day || (r.UNTIL && year > +r.UNTIL.slice(0, 4))) return null;
  const month = (+r.BYMONTH || new Date(first).getUTCMonth() + 1) - 1, n = +day[1];
  const wd = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'].indexOf(day[2]);
  const edge = new Date(Date.UTC(year, n > 0 ? month : month + 1, n > 0 ? 1 : 0));
  const date = n > 0 ? 1 + (wd - edge.getUTCDay() + 7) % 7 + (n - 1) * 7 : edge.getUTCDate() - (edge.getUTCDay() - wd + 7) % 7 + (n + 1) * 7;
  return Date.UTC(year, month, date) + ((first % 86400000) + 86400000) % 86400000;
}
/** A wall-clock time (ms) as a UTC instant by the zone's own rules in the file. Outlook and Exchange name
 *  zones their own way ("Pacific Standard Time", "Customized Time Zone"), which only the file explains. */
function zoneFileToUtc(wall, zone) {
  let best = null, fallback = null;
  for (const c of zone?.components || []) {
    const to = offsetMs(getProp(c, 'TZOFFSETTO')?.value), first = wallMs(getProp(c, 'DTSTART')?.value);
    if (to == null || first == null) continue;
    if (fallback == null || c.name === 'STANDARD') fallback = to;
    const rule = getProp(c, 'RRULE')?.value, year = new Date(wall).getUTCFullYear();
    const starts = [first, ...c.props.filter((p) => p.name === 'RDATE').flatMap((p) => p.value.split(',').map(wallMs)), ...(rule ? [year - 1, year].map((y) => onsetIn(y, rule, first)) : [])];
    for (const at of starts) if (at != null && at >= first && at <= wall && (!best || at > best.at)) best = { at, to };
  }
  const off = best ? best.to : fallback;
  return off == null ? null : wall - off;
}

/** An iCal DATE / DATE-TIME property as { value, allDay } in the form described at the top. `zones` are
 *  the file's VTIMEZONEs, for zone names this runtime doesn't know. */
export function icalTime(prop, zones = []) {
  if (!prop) return null;
  const m = prop.value.trim().match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s = '00', z] = m;
  if (prop.params.VALUE === 'DATE' || !h) return { value: `${y}-${mo}-${d}`, allDay: true };
  if (z) return { value: new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s)).toISOString(), allDay: false };
  const id = prop.params.TZID;
  const tz = id && (zonedToUtc(+y, +mo, +d, +h, +mi, +s, id.replace(/^\//, ''))
    ?? zoneFileToUtc(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s), zones.find((c) => getProp(c, 'TZID')?.value === id)));
  if (tz != null) return { value: new Date(tz).toISOString(), allDay: false };
  return { value: `${y}-${mo}-${d}T${h}:${mi}`, allDay: false };
}

/** iCal DURATION (P1D, PT1H30M, P1W…) in ms. */
function durationMs(v) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(v || '').trim());
  if (!m) return 0;
  const ms = ((+m[2] || 0) * 7 * 86400 + (+m[3] || 0) * 86400 + (+m[4] || 0) * 3600 + (+m[5] || 0) * 60 + (+m[6] || 0)) * 1000;
  return m[1] === '-' ? -ms : ms;
}
const addDays = (date, n) => { const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
function addMs(value, ms) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return addDays(value, Math.round(ms / 86400000));
  if (/Z$/.test(value)) return new Date(Date.parse(value) + ms).toISOString();
  const d = new Date(Date.parse(value + ':00Z') + ms); // floating: shift the wall-clock time
  return d.toISOString().slice(0, 16);
}

/** The events in one calendar object (several when the server expanded a repeating one). */
export function eventsFromICS(ics, { href, etag, account }) {
  const root = parseICS(ics);
  const cal = root.components.find((c) => c.name === 'VCALENDAR') || root;
  const zones = cal.components.filter((c) => c.name === 'VTIMEZONE');
  const out = [];
  for (const ev of cal.components.filter((c) => c.name === 'VEVENT')) {
    const start = icalTime(getProp(ev, 'DTSTART'), zones);
    if (!start) continue;
    let end = icalTime(getProp(ev, 'DTEND'), zones);
    if (!end) {
      const dur = getProp(ev, 'DURATION');
      end = { value: dur ? addMs(start.value, durationMs(dur.value)) : start.allDay ? addDays(start.value, 1) : start.value, allDay: start.allDay };
    }
    const status = (getProp(ev, 'STATUS')?.value || '').toUpperCase();
    out.push({
      account, href, etag,
      uid: getProp(ev, 'UID')?.value || '',
      recurrenceId: getProp(ev, 'RECURRENCE-ID')?.value || null,
      // Which occurrence of a repeating event this is, however it was moved (for its meeting note).
      occ: icalTime(getProp(ev, 'RECURRENCE-ID'), zones)?.value || start.value,
      recurring: !!(getProp(ev, 'RRULE') || getProp(ev, 'RECURRENCE-ID')),
      title: unescapeText(getProp(ev, 'SUMMARY')?.value || ''),
      location: unescapeText(getProp(ev, 'LOCATION')?.value || ''),
      description: unescapeText(getProp(ev, 'DESCRIPTION')?.value || ''),
      start: start.value, end: end.value, allDay: start.allDay,
      cancelled: status === 'CANCELLED',
    });
  }
  return out;
}

/** An event for the browser, with `nid`: a short code for its UID, which its meeting note keeps
 *  (public/shared/meeting-note.js). Copies stored before meeting notes existed get their `occ` here. */
export function withNoteId(e) {
  const id = e.uid || `${e.account}|${e.href}`;
  return { ...e, nid: crypto.createHash('sha256').update(id).digest('hex').slice(0, 12),
    occ: e.occ || icalTime(e.recurrenceId ? { value: e.recurrenceId, params: {} } : null)?.value || e.start };
}

const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
/** A start/end from the browser as an iCal property line. */
function timeProp(name, value) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return `${name};VALUE=DATE:${value.replace(/-/g, '')}`;
  const t = Date.parse(value);
  if (Number.isNaN(t)) throw Object.assign(new Error(`Bad ${name === 'DTSTART' ? 'start' : 'end'} time`), { status: 400 });
  return `${name}:${stamp(new Date(t))}`;
}
/** Check and tidy an event's times from the browser: all-day (dates, end exclusive) or timed (ISO instants). */
export function cleanTimes({ start, end, allDay }) {
  start = String(start || ''); end = String(end || '');
  if (allDay) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) throw Object.assign(new Error('Pick a day'), { status: 400 });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(end) || end <= start) end = addDays(start, 1);
  } else {
    if (Number.isNaN(Date.parse(start))) throw Object.assign(new Error('Pick a start time'), { status: 400 });
    if (Number.isNaN(Date.parse(end)) || Date.parse(end) < Date.parse(start)) end = new Date(Date.parse(start) + 3600000).toISOString();
  }
  return { start, end, allDay: !!allDay };
}

/** A new event as a calendar object: { uid, ics }. */
export function buildEvent({ title, start, end, allDay, location = '', description = '' }) {
  const uid = crypto.randomUUID();
  const t = cleanTimes({ start, end, allDay });
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Tickmark//Calendar//EN', 'BEGIN:VEVENT', `UID:${uid}`, `DTSTAMP:${stamp()}`, `CREATED:${stamp()}`,
    timeProp('DTSTART', t.start), timeProp('DTEND', t.end), `SUMMARY:${escapeText(String(title || '').trim() || 'New event')}`];
  if (String(location).trim()) lines.push(`LOCATION:${escapeText(String(location).trim())}`);
  if (String(description).trim()) lines.push(`DESCRIPTION:${escapeText(String(description).trim())}`);
  lines.push('END:VEVENT', 'END:VCALENDAR');
  // serializeICS folds long lines; go through it for that.
  return { uid, ics: serializeICS(parseICS(lines.join('\r\n'))) };
}

/** An existing (non-repeating) event with new times and/or title; other properties are kept as they were. */
export function changeEvent(ics, { start, end, allDay, title }) {
  const root = parseICS(ics);
  const cal = root.components.find((c) => c.name === 'VCALENDAR') || root;
  const evs = cal.components.filter((c) => c.name === 'VEVENT');
  if (evs.length !== 1 || getProp(evs[0], 'RRULE')) throw Object.assign(new Error('Change repeating events in your calendar app'), { status: 409 });
  const ev = evs[0];
  const set = (name, raw) => {
    const at = ev.props.findIndex((p) => p.name === name);
    const p = { name, params: {}, value: '', raw };
    if (at >= 0) ev.props[at] = p; else ev.props.push(p);
  };
  if (start) {
    const t = cleanTimes({ start, end, allDay });
    ev.props = ev.props.filter((p) => p.name !== 'DURATION');
    set('DTSTART', timeProp('DTSTART', t.start));
    set('DTEND', timeProp('DTEND', t.end));
  }
  if (title != null) set('SUMMARY', `SUMMARY:${escapeText(String(title).trim() || 'Event')}`);
  set('DTSTAMP', `DTSTAMP:${stamp()}`);
  const seq = getProp(ev, 'SEQUENCE');
  set('SEQUENCE', `SEQUENCE:${(parseInt(seq?.value, 10) || 0) + 1}`);
  return serializeICS(root);
}

// ---- Stored events. Each account's events calendar is copied into the index database, so the
// Calendar shows every event straight away and without waiting on the server: a refresh pulls a
// window of events (a year back, two ahead; the server expands repeating ones), and adding, moving or
// deleting one updates the copy too. Like tasks, "Only show new events" (eventsNewOnly) leaves the
// events already there when it was turned on out of view. Months outside the window are read live.

const DAY = 86400000;
const BACK_DAYS = 366, AHEAD_DAYS = 2 * 366;
/** An event start/end ("2026-11-29", ISO instant, or floating) as ms, for range checks (a day's slack covers zones). */
const toMs = (v) => Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(v) ? v + 'T00:00:00Z' : /Z$/.test(v) ? v : v + ':00Z');

export class EventStore {
  /** `index`: the user's Index (its sqlite db + meta); `client(account)`: a CalDAV client for it. */
  constructor({ index, client, onChange = () => {}, log = () => {}, staleMs = 5 * 60000 }) {
    Object.assign(this, { index, client, onChange, log, staleMs });
    this.db = index.db;
    this.db.exec(`CREATE TABLE IF NOT EXISTS events (account TEXT, href TEXT, uid TEXT, s INTEGER, e INTEGER, data TEXT);
      CREATE INDEX IF NOT EXISTS events_account ON events(account, s)`);
    this.running = new Map(); // account id → refresh promise
  }

  meta(a) { try { return JSON.parse(this.index.getMeta('events:' + a.id) || 'null'); } catch { return null; } }
  /** The stored copy is of this account's current events calendar. */
  fresh(a) { const m = this.meta(a); return !!m && m.url === a.eventsUrl; }

  /** Pull the account's events into the store (one refresh at a time per account). */
  refresh(a) {
    if (this.running.has(a.id)) return this.running.get(a.id);
    const p = this._refresh(a).finally(() => this.running.delete(a.id));
    this.running.set(a.id, p);
    return p;
  }
  async _refresh(a) {
    const now = Date.now(), from = new Date(now - BACK_DAYS * DAY), to = new Date(now + AHEAD_DAYS * DAY);
    const before = this.meta(a);
    let objs;
    try { objs = await this.client(a).listEvents(a.eventsUrl, from, to); }
    catch (e) {
      if (before) this.index.setMeta('events:' + a.id, JSON.stringify({ ...before, error: e.message, tried: new Date(now).toISOString() }));
      throw e;
    }
    const rows = objs.flatMap((o) => eventsFromICS(o.ics, { href: o.href, etag: o.etag, account: a.id }));
    // "Only show new events": remember the events there when it was turned on (or the calendar changed).
    const key = 'evnewonly:' + a.id;
    if (!a.eventsNewOnly) this.index.deleteMeta(key);
    else {
      let snap = null;
      try { snap = JSON.parse(this.index.getMeta(key) || 'null'); } catch {}
      if (!snap || snap.url !== a.eventsUrl) snap = { url: a.eventsUrl, since: new Date(now).toISOString(), uids: [...new Set(rows.map((r) => r.uid))] };
      this.index.setMeta(key, JSON.stringify(snap));
    }
    const sig = (r) => `${r.href}|${r.etag}|${r.start}|${r.end}|${r.title}`;
    const old = this.db.prepare('SELECT data FROM events WHERE account = ?').all(a.id).map((x) => sig(JSON.parse(x.data)));
    const changed = !before || before.url !== a.eventsUrl || old.length !== rows.length || old.sort().join('\n') !== rows.map(sig).sort().join('\n');
    this.index.tx(() => {
      this.db.prepare('DELETE FROM events WHERE account = ?').run(a.id);
      const ins = this.db.prepare('INSERT INTO events (account, href, uid, s, e, data) VALUES (?,?,?,?,?,?)');
      for (const r of rows) ins.run(a.id, r.href, r.uid, toMs(r.start), toMs(r.end), JSON.stringify(r));
      this.index.setMeta('events:' + a.id, JSON.stringify({ url: a.eventsUrl, from: from.toISOString(), to: to.toISOString(), at: new Date(now).toISOString(), count: rows.length }));
    });
    if (changed) this.onChange(a.id);
    return { count: rows.length, changed };
  }

  /** Refresh every events calendar whose copy is older than `staleMs` (or all, with force). */
  refreshAll(accounts, { force = false } = {}) {
    return Promise.all(accounts.filter((a) => a.url && a.eventsUrl).map((a) => {
      const m = this.fresh(a) && this.meta(a);
      if (!force && m && Date.now() - Date.parse(m.tried && m.tried > m.at ? m.tried : m.at) < this.staleMs) return null;
      return this.refresh(a).catch((e) => this.log(`events refresh (${a.name}): ${e.message}`));
    }));
  }

  hidden(a) {
    if (!a.eventsNewOnly) return null;
    try { return new Set(JSON.parse(this.index.getMeta('evnewonly:' + a.id) || 'null')?.uids || []); } catch { return null; }
  }

  /**
   * Events of `accounts` between `from` and `to` (Dates): from the store when the range is inside its
   * window, else live from the server. The first look at a calendar fills the store.
   */
  async list(accounts, from, to) {
    const events = [], errors = [];
    await Promise.all(accounts.filter((a) => a.url && a.eventsUrl).map(async (a) => {
      try {
        if (!this.fresh(a)) await this.refresh(a);
        const m = this.meta(a), hide = this.hidden(a);
        const keep = (r) => !hide || !hide.has(r.uid);
        if (+from >= Date.parse(m.from) && +to <= Date.parse(m.to)) {
          const rows = this.db.prepare('SELECT data FROM events WHERE account = ? AND s < ? AND e > ?').all(a.id, +to + DAY, +from - DAY);
          events.push(...rows.map((x) => JSON.parse(x.data)).filter(keep));
          if (m.error) errors.push({ account: a.id, name: a.name, error: `Showing saved events: ${m.error}`, stale: true });
        } else {
          for (const o of await this.client(a).listEvents(a.eventsUrl, from, to)) events.push(...eventsFromICS(o.ics, { href: o.href, etag: o.etag, account: a.id }).filter(keep));
        }
      } catch (e) { errors.push({ account: a.id, name: a.name, error: e.message }); }
    }));
    return { events, errors };
  }

  /** After adding or changing an event here: store its new version. */
  put(a, href, rows) {
    if (!this.fresh(a)) return;
    this.index.tx(() => {
      this.db.prepare('DELETE FROM events WHERE account = ? AND href = ?').run(a.id, href);
      const ins = this.db.prepare('INSERT INTO events (account, href, uid, s, e, data) VALUES (?,?,?,?,?,?)');
      for (const r of rows) ins.run(a.id, href, r.uid, toMs(r.start), toMs(r.end), JSON.stringify(r));
    });
  }
  remove(a, href) { this.db.prepare('DELETE FROM events WHERE account = ? AND href = ?').run(a.id, href); }

  /** Drop the copies of accounts (or events calendars) that are gone. */
  prune(accounts) {
    const live = new Set(accounts.filter((a) => a.url && a.eventsUrl).map((a) => a.id));
    for (const { account } of this.db.prepare('SELECT DISTINCT account FROM events').all()) {
      if (!live.has(account)) this.db.prepare('DELETE FROM events WHERE account = ?').run(account);
    }
    for (const { key } of this.db.prepare("SELECT key FROM meta WHERE key LIKE 'events:%' OR key LIKE 'evnewonly:%'").all()) {
      if (!live.has(key.slice(key.indexOf(':') + 1))) this.index.deleteMeta(key);
    }
  }
}
