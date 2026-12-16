import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { eventsFromICS, buildEvent, changeEvent, cleanTimes, icalTime, EventStore } from '../server/events.js';
import { Index } from '../server/db.js';
import { kanbanCards, cardBits, staticBoardHTML, sectionRange } from '../public/shared/kanban.js';
import { fillDemoDates } from '../server/demo.js';

const wrap = (body) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:x\r\nBEGIN:VEVENT\r\nUID:u1\r\n${body}END:VEVENT\r\nEND:VCALENDAR\r\n`;

test('events: times read as all-day dates, UTC instants (zones converted) or floating', () => {
  assert.deepEqual(icalTime({ value: '20261201', params: { VALUE: 'DATE' } }), { value: '2026-12-01', allDay: true });
  assert.deepEqual(icalTime({ value: '20261201T150000Z', params: {} }), { value: '2026-12-01T15:00:00.000Z', allDay: false });
  assert.deepEqual(icalTime({ value: '20260701T090000', params: { TZID: 'Europe/Berlin' } }), { value: '2026-07-01T07:00:00.000Z', allDay: false });
  assert.deepEqual(icalTime({ value: '20261201T090000', params: {} }), { value: '2026-12-01T09:00', allDay: false });
  const [e] = eventsFromICS(wrap('DTSTART;VALUE=DATE:20261203\r\nSUMMARY:Trip\\, long\r\n'), { href: '/c/u1.ics', etag: 'e', account: 'a' });
  assert.equal(e.title, 'Trip, long');
  assert.equal(e.end, '2026-12-04', 'no DTEND: an all-day event lasts one day');
  const [d] = eventsFromICS(wrap('DTSTART:20261201T100000Z\r\nDURATION:PT1H30M\r\nRRULE:FREQ=WEEKLY\r\n'), {});
  assert.equal(d.end, '2026-12-01T11:30:00.000Z');
  assert.equal(d.recurring, true);
});

test('events: Outlook zone names are read from the file\'s own rules', () => {
  const zone = (id, std, dst) => `BEGIN:VTIMEZONE\r\nTZID:${id}\r\nBEGIN:STANDARD\r\nDTSTART:16010101T020000\r\nTZOFFSETFROM:${dst}\r\nTZOFFSETTO:${std}\r\nRRULE:FREQ=YEARLY;BYDAY=1SU;BYMONTH=11\r\nEND:STANDARD\r\nBEGIN:DAYLIGHT\r\nDTSTART:16010101T020000\r\nTZOFFSETFROM:${std}\r\nTZOFFSETTO:${dst}\r\nRRULE:FREQ=YEARLY;BYDAY=2SU;BYMONTH=3\r\nEND:DAYLIGHT\r\nEND:VTIMEZONE\r\n`;
  const at = (id, when, z = zone(id, '-0800', '-0700')) => eventsFromICS(wrap(`DTSTART;TZID=${id}:${when}\r\n`).replace('BEGIN:VEVENT', z + 'BEGIN:VEVENT'), {})[0].start;
  const P = 'Pacific Standard Time';
  // Every day of two years, against the same zone by its usual name.
  for (let d = Date.UTC(2026, 0, 1); d < Date.UTC(2028, 0, 1); d += 86400000) {
    const when = new Date(d).toISOString().slice(0, 10).replace(/-/g, '') + 'T100000';
    assert.equal(at(P, when), icalTime({ value: when, params: { TZID: 'America/Los_Angeles' } }).value, when);
  }
  const W = 'W. Europe Standard Time', eu = zone(W, '+0100', '+0200').replace('1SU;BYMONTH=11', '-1SU;BYMONTH=10').replace('2SU', '-1SU');
  for (const [w, u] of [['20261024T100000', '08'], ['20261025T100000', '09'], ['20260328T100000', '09'], ['20260329T100000', '08']]) assert.equal(at(W, w, eu).slice(11, 13), u, w);
  assert.equal(at('India Standard Time', '20260701T100000', 'BEGIN:VTIMEZONE\r\nTZID:India Standard Time\r\nBEGIN:STANDARD\r\nDTSTART:16010101T000000\r\nTZOFFSETFROM:+0530\r\nTZOFFSETTO:+0530\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\n'), '2026-07-01T04:30:00.000Z');
  assert.equal(at(P, '20260701T100000', ''), '2026-07-01T10:00', 'no rules for it: as before');
});

test('events: built, moved and renamed; repeating ones refused', () => {
  const { uid, ics } = buildEvent({ title: 'Dinner; with friends', start: '2026-12-01T23:00:00.000Z', end: '2026-12-02T01:00:00.000Z', allDay: false });
  const [e] = eventsFromICS(ics, {});
  assert.equal(e.uid, uid);
  assert.equal(e.title, 'Dinner; with friends');
  assert.equal(e.start, '2026-12-01T23:00:00.000Z');
  const moved = eventsFromICS(changeEvent(ics, { start: '2026-12-05', allDay: true, title: 'Brunch' }), {})[0];
  assert.deepEqual([moved.start, moved.end, moved.allDay, moved.title], ['2026-12-05', '2026-12-06', true, 'Brunch']);
  assert.match(changeEvent(ics, { title: 'x' }), /SEQUENCE:1/);
  assert.throws(() => changeEvent(wrap('DTSTART:20261201T100000Z\r\nRRULE:FREQ=DAILY\r\n'), { start: '2026-12-02', allDay: true }), /repeating/);
  assert.deepEqual(cleanTimes({ start: '2026-12-01', end: '2026-11-01', allDay: true }), { start: '2026-12-01', end: '2026-12-02', allDay: true });
  assert.throws(() => cleanTimes({ start: 'nope', allDay: false }), /start time/);
});

test('kanban (shared): cards, bits, sections and the read-only board', () => {
  const text = '# B\n## Now\n- [ ] Milk 📅 2026-11-30 ⏫\n  - [x] sub\n- [/] Bread `📅 2026-01-01`\n## Later\n- [ ] Eggs\n';
  const cards = kanbanCards(text);
  assert.deepEqual(cards.map((c) => [c.line, c.ch, c.subs.length]), [[2, ' ', 1], [4, '/', 0], [6, ' ', 0]]);
  assert.deepEqual(cardBits(cards[0].body), { due: '2026-11-30', prio: '⏫', recur: false, title: 'Milk' });
  assert.equal(cardBits(cards[1].body).due, null, 'a date in code is text');
  const r = sectionRange(text, 'Now');
  assert.deepEqual(r, { from: 1, to: 5 });
  const html = staticBoardHTML(text, r, '2026-12-01');
  assert.match(html, /Milk/);
  assert.doesNotMatch(html, /Eggs/);
  assert.doesNotMatch(html, /kb-more|draggable/, 'read-only: no menu, no dragging');
  assert.match(html, /class="overdue"/);
});

test('demo: {{today±n}} in the sample notes become dates', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-demo-'));
  try {
    fs.mkdirSync(path.join(dir, 'sub'));
    fs.writeFileSync(path.join(dir, 'sub', 'a.md'), '- [ ] x 📅 {{today}} y 📅 {{today+2}} z {{today-1}} {{date}}');
    fillDemoDates(dir, new Date(2026, 10, 29, 12));
    assert.equal(fs.readFileSync(path.join(dir, 'sub', 'a.md'), 'utf8'), '- [ ] x 📅 2026-11-29 y 📅 2026-12-01 z 2026-11-28 {{date}}');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('events: stored copy of the events calendar, refreshed, written through, and "only show new"', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-ev-'));
  const index = new Index(path.join(dir, 'index.sqlite'));
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10).replace(/-/g, '');
  const obj = (uid, n) => ({ href: `/cal/${uid}.ics`, etag: '"1"', ics: wrap(`DTSTART;VALUE=DATE:${day(n)}\r\nSUMMARY:${uid}\r\n`).replace('UID:u1', `UID:${uid}`) });
  let server = [obj('old', -200), obj('soon', 3)], calls = 0, ranges = [];
  const changes = [];
  const store = new EventStore({ index, client: () => ({ listEvents: async (u, from, to) => { calls++; ranges.push([from, to]); return server; } }), onChange: (id) => changes.push(id), staleMs: 0 });
  const a = { id: 'a1', name: 'A', url: 'https://dav.example/', eventsUrl: 'https://dav.example/cal/' };
  const month = (n) => [new Date(Date.now() + (n - 20) * 86400000), new Date(Date.now() + (n + 20) * 86400000)];

  let r = await store.list([a], ...month(0));
  assert.deepEqual(r.events.map((e) => e.title), ['soon'], 'first look fills the store');
  assert.equal(calls, 1);
  assert.ok(ranges[0][1] - ranges[0][0] > 900 * 86400000, 'pulls a wide window, not just the month');
  r = await store.list([a], ...month(-200));
  assert.deepEqual(r.events.map((e) => e.title), ['old'], 'past events are in the copy too');
  assert.equal(calls, 1, 'months inside the window come from the store');
  await store.list([a], ...month(5000));
  assert.equal(calls, 2, 'far months are read live');

  server = [...server, obj('later', 4)];
  await store.refreshAll([a]);
  assert.deepEqual(changes, ['a1', 'a1'], 'a refresh that changes something says so');
  assert.deepEqual((await store.list([a], ...month(0))).events.map((e) => e.title).sort(), ['later', 'soon']);

  const [added] = eventsFromICS(obj('mine', 2).ics, { href: '/cal/mine.ics', etag: 'x', account: 'a1' });
  store.put(a, '/cal/mine.ics', [added]);
  store.remove(a, '/cal/soon.ics');
  assert.deepEqual((await store.list([a], ...month(0))).events.map((e) => e.title).sort(), ['later', 'mine'], 'writes go to the copy straight away');

  const b = { ...a, eventsNewOnly: true };
  await store.refresh(b);
  assert.deepEqual((await store.list([b], ...month(0))).events, [], 'only new: what was there stays hidden');
  server = [...server, obj('fresh', 1)];
  await store.refresh(b);
  assert.deepEqual((await store.list([b], ...month(0))).events.map((e) => e.title), ['fresh']);
  assert.deepEqual((await store.list([a], ...month(0))).events.map((e) => e.title).sort(), ['fresh', 'later', 'soon'], 'turned off, everything shows again');

  calls = 0;
  const moved = { ...a, eventsUrl: 'https://dav.example/other/' };
  await store.list([moved], ...month(0));
  assert.equal(calls, 1, 'another events calendar is pulled in afresh');
  store.prune([]);
  assert.equal(index.db.prepare('SELECT COUNT(*) n FROM events').get().n, 0, 'removed calendars are dropped');
  index.db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
