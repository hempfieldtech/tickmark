import test from 'node:test';
import assert from 'node:assert/strict';
import { formatDate, fillVars, dailyName, dailyDayOf, dailyPattern } from '../public/shared/template-vars.js';

const d = new Date(2026, 11, 8, 14, 5, 9); // Tue 8 Dec 2026, 14:05:09

test('formatDate: tokens', () => {
  assert.equal(formatDate(d), '2026-12-08');
  assert.equal(formatDate(d, 'DD.MM.YYYY'), '08.12.2026');
  assert.equal(formatDate(d, 'dddd, D MMMM YY'), 'Tuesday, 8 December 26');
  assert.equal(formatDate(d, 'ddd D MMM'), 'Tue 8 Dec');
  assert.equal(formatDate(d, 'HH:mm:ss'), '14:05:09');
  assert.equal(formatDate(d, 'h:mm A'), '2:05 PM');
  assert.equal(formatDate(d, 'hh:mm a'), '02:05 pm');
  assert.equal(formatDate(d, '[Week of] YYYY-MM-DD'), 'Week of 2026-12-08');
  assert.equal(formatDate(new Date(2026, 0, 3, 0, 7), 'h:mm a'), '12:07 am');
});

test('formatDate: yyyy-mm-dd means the date, mm is minutes next to hours', () => {
  assert.equal(formatDate(d, 'yyyy-mm-dd'), '2026-12-08');
  assert.equal(formatDate(d, 'dd/mm/yy'), '08/12/26');
  assert.equal(formatDate(d, 'yyyy-MM-dd HH:mm'), '2026-12-08 14:05');
});

test('fillVars: plain, formatted, title', () => {
  const t = 'A {{date}} B {{ time }} C {{datetime}} D {{title}} E {{date:dddd}} F {{ date : DD.MM }} G {{time:h A}}';
  assert.equal(fillVars(t, { now: d, title: 'Plan' }), 'A 2026-12-08 B 14:05 C 2026-12-08 14:05 D Plan E Tuesday F 08.12 G 2 PM');
  assert.equal(fillVars('{{DATE}} {{Title}}', { now: d, title: 'x' }), '2026-12-08 x');
  assert.equal(fillVars('{{title}} {{date}}', { now: d }), '{{title}} 2026-12-08', 'a title with no value stays');
  assert.equal(fillVars('{{date:MMMM D}} {{time}}', { day: '2026-03-01', now: d }), 'March 1 14:05', 'day is the date, now the clock');
  assert.equal(fillVars('{{date:}}', { now: d }), '2026-12-08', 'an empty format is the default');
  assert.equal(fillVars('{{other}} {{date', { now: d }), '{{other}} {{date', 'others stay as written');
});

test('daily names', () => {
  assert.equal(dailyName('', '2026-12-08'), '2026-12-08');
  assert.equal(dailyName('{{date}}', '2026-12-08'), '2026-12-08');
  assert.equal(dailyName('Journal', '2026-12-08'), 'Journal 2026-12-08', 'no date variable: the date is added');
  assert.equal(dailyPattern('Journal {{time}}'), 'Journal {{time}} {{date}}');
  assert.equal(dailyName('{{date:dddd D MMMM YYYY}}', '2026-12-08'), 'Tuesday 8 December 2026');
  assert.equal(dailyName('Log {{date:DD/MM/YYYY}}', '2026-12-08'), 'Log 08-12-2026', 'slashes and such become dashes');
  assert.equal(dailyName('#Day [[{{date}}]]', '2026-12-08'), '-Day --2026-12-08--');
});

test('dailyDayOf reads the day back', () => {
  const cases = ['', 'Journal', '{{date:dddd D MMMM YYYY}}', 'Log {{date:DD/MM/YYYY}}', '{{date:YY.M.D}} notes', '{{date:MMM D, YYYY}}', '{{date:yyyy-mm-dd}}'];
  for (const p of cases) for (const day of ['2026-12-08', '2027-01-01', '2026-02-28']) {
    assert.equal(dailyDayOf(p, dailyName(p, day)), day, `${p} ${day}`);
    assert.equal(dailyDayOf(p, dailyName(p, day).toUpperCase()), day, `case-insensitive: ${p}`);
  }
  assert.equal(dailyDayOf('', 'Shopping'), null);
  assert.equal(dailyDayOf('', '2026-13-01'), null);
  assert.equal(dailyDayOf('', '2026-02-31'), null, 'no such day');
  assert.equal(dailyDayOf('{{date:dddd D MMMM YYYY}}', 'Monday 8 December 2026'), null, 'wrong weekday');
  assert.equal(dailyDayOf('{{date:MMMM YYYY}}', 'December 2026'), null, 'a pattern without a day names no single day');
  assert.equal(dailyDayOf('Journal', '2026-12-08'), null, 'the added date comes with the name');
});
