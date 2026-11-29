import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { eventsFromICS, buildEvent, changeEvent, cleanTimes, icalTime } from '../server/events.js';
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
