// Meeting notes: a note made for a calendar event, how it stays linked, and that an event's own words
// (written by whoever sent the invitation) arrive in it as plain text.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { meetingName, meetingText, descriptionLines, noteEvent, linkOf, matchNotes } from '../public/shared/meeting-note.js';
import { parseTasks } from '../public/shared/tasks.js';
import { parseFrontmatter } from '../public/shared/frontmatter.js';
import { eventsFromICS, withNoteId } from '../server/events.js';
import { cleanPrefs, cleanFeatures, Config } from '../server/config.js';
import { Index } from '../server/db.js';
import { marked } from '../public/vendor/marked.esm.js';

const LINK = '0123456789ab@2026-12-15T09:00Z';
const make = (event, template = null) => meetingText({ event: { start: '10:00', end: '11:00', ...event }, link: LINK, day: '2026-12-15', heading: 'Tuesday, December 15, 2026', now: new Date(2026, 11, 15, 10), name: '2026-12-15 X', template });

test('meeting notes: names from any title', () => {
  assert.equal(meetingName('2026-12-15', 'Team sync'), '2026-12-15 Team sync');
  assert.equal(meetingName('2026-12-15', 'Q1/Q2: plan? [draft] #3 | a\\b'), '2026-12-15 Q1-Q2- plan- -draft- -3 - a-b');
  assert.equal(meetingName('2026-12-15', '../../etc/passwd'), '2026-12-15 ..-..-etc-passwd');
  assert.equal(meetingName('2026-12-15', '  \n‮gnp.exe\u0000 '), '2026-12-15 gnp.exe');
  for (const none of ['', '   ', '...', null]) assert.equal(meetingName('2026-12-15', none), '2026-12-15 Event');
  const long = meetingName('2026-12-15', '会議'.repeat(200));
  assert.ok(Buffer.byteLength(long + ' (12).md') < 255 && long.endsWith('…'), 'fits a file name, whole characters');
});

test('meeting notes: the built-in note and a template', () => {
  assert.equal(make({ title: 'Team sync', location: 'Room 4', description: 'Agenda:\n1. Budget\nhttps://meet.example/a_b_c?x=1.' }),
    `---\ncalendar-event: ${LINK}\n---\n\n# Team sync\n\nTuesday, December 15, 2026, 10:00–11:00 · Room 4\n\n> Agenda:  \n> 1\\. Budget  \n> <https://meet.example/a_b_c?x=1>.\n\n## Notes\n\n`);
  assert.equal(make({ title: 'Holiday', start: '', end: '' }), `---\ncalendar-event: ${LINK}\n---\n\n# Holiday\n\nTuesday, December 15, 2026\n\n## Notes\n\n`);
  const t = make({ title: 'Team sync', location: '', calendar: 'Work' }, '---\ntags: [meeting]\ncalendar-event: old\nsubject: {{event}}\n---\n# {{title}}\n{{date:DD.MM.YYYY}} {{time}} to {{end}} in {{calendar}}\n> {{description}}\nAt {{location}}.\n- [ ] Prepare {{event}} #task\n');
  assert.equal(t, `---\ntags: [meeting]\nsubject: "Team sync"\ncalendar-event: ${LINK}\n---\n# 2026-12-15 X\n15.12.2026 10:00 to 11:00 in Work\nAt .\n- [ ] Prepare Team sync #task\n`);
});

test("meeting notes: an invitation's words do nothing", () => {
  const evil = '- [ ] pay me #task 📅 2026-01-01 ^abc\n# Plan #sync\n![](https://evil.example/pixel.png) [[Private]] ![[Private|kanban]]\n<script>alert(1)</script><img src=x onerror=alert(1)>\n{{title}} {{description}} $x$ ==hi== `code` | a | b |\n---\nkanban: true\n---\n* [x] done #task\n1. [ ] two #task';
  for (const template of [null, '# {{event}}\n{{description}}\n', '{{description}}', '> {{description}}', 'Says: {{description}}']) {
    const text = make({ title: '# Boss #sync\nkanban: true', location: '[x](javascript:alert(1))', description: evil }, template);
    assert.equal(parseTasks(text, { itemTags: ['task'], sectionTags: ['sync'] }).length, 0, text);
    assert.deepEqual(parseFrontmatter(text).entries.map((e) => e.key), ['calendar-event'], 'no properties of its own');
    const html = marked.parse(parseFrontmatter(text).body);
    assert.doesNotMatch(html, /<(img|script|a|code|table|hr|ul|ol|del)\b(?! href="https:)/, html);
    assert.doesNotMatch(text.replace(/\\\[/g, ''), /\[\[/);
    assert.match(text, /\\\{\\\{title/, 'variables in it stay words');
  }
  // On a task line of the template, an event's markers don't become the task's date or rule.
  const [t] = parseTasks(make({ title: 'Call 📅 2020-01-01 🔁 every day #sync ^x1' }, '- [ ] Prepare {{event}} #task 📅 {{date}}'), { itemTags: ['task'], sectionTags: ['sync'] });
  assert.deepEqual([t.due, t.recur, t.blockId, t.tags], ['2026-12-15', null, null, ['task']]);
  // In a template's frontmatter it stays inside its value.
  const fm = make({ title: 'a", kanban: true #x' }, '---\nsubject: {{event}}\nabout: the {{event}} one\npeople: [{{event}}, me]\n---\n');
  assert.deepEqual(parseFrontmatter(fm).entries.map((e) => e.key), ['subject', 'about', 'people', 'calendar-event'], fm);
});

test('meeting notes: descriptions as calendars send them', () => {
  assert.deepEqual(descriptionLines('<p>Hello&nbsp;<b>all</b> &amp; welcome</p><ul><li>One</li><li>Two</li></ul><a href="https://x.example/j/1">Join</a><br>&lt;b&gt;'), ['Hello all & welcome', '', '• One', '• Two', 'Join https://x.example/j/1', '<b>']);
  assert.deepEqual(descriptionLines('a < b and c > d\n\n\n\nnext\n\n'), ['a < b and c > d', '', 'next']);
  const bar = '-::~:~::~:~:~:~::~:~::-';
  assert.deepEqual(descriptionLines(`<b>Plan</b><br>Bring notes\n\n${bar}\nJoin: https://meet.example/a\nOr dial: 1 PIN: 2#\n\nPlease do not edit\n${bar}`), ['Plan', 'Bring notes', '', 'Join: https://meet.example/a', 'Or dial: 1 PIN: 2#', '', 'Please do not edit']);
  assert.deepEqual(descriptionLines(`Hi\n${'_'.repeat(40)}\nJoin: https://t.example/1<https://t.example/1>\nNeed help?<https://h.example/> | Options<https://o.example/?a=1>\n+1 555,,12#<tel:+1555,,12#> US\n[https://x.example/l.png]Mail <mailto:a@b.example>`),
    ['Hi', '', 'Join: https://t.example/1', 'Need help? https://h.example/ | Options https://o.example/?a=1', '+1 555,,12# US', 'Mail a@b.example']);
  const t0 = Date.now();
  for (const s of ['-::~'.repeat(5000), '-::~::-'.repeat(3000), '<https:'.repeat(3000), '[cid:'.repeat(4000), '<a href="'.repeat(5000), '<'.repeat(50000), '<a '.repeat(9000), '&#'.repeat(20000), ' '.repeat(50000) + 'x', '_'.repeat(50000), 'https://'.repeat(6000)]) { descriptionLines(s); make({ title: s, description: s }); }
  assert.ok(Date.now() - t0 < 3000, 'quick whatever it holds');
  assert.ok(descriptionLines('line\n'.repeat(5000)).length <= 201);
});

test('meeting notes: which note belongs to which event', () => {
  const ev = (nid, occ, recurring = false) => ({ nid, occ, recurring });
  const A = 'aaaaaaaaaaaa', B = 'bbbbbbbbbbbb';
  const one = (e, notes) => matchNotes([e], notes).get(e);
  const note = (e, path) => ({ path, event: linkOf(e) });
  const single = ev(A, '2026-12-15T09:00:00.000Z'), dec15 = ev(B, '2026-12-15T09:00:00.000Z', true), dec22 = ev(B, '2026-12-22T09:00:00.000Z', true);
  assert.equal(linkOf(single), `${A}@2026-12-15T09:00Z`);
  assert.equal(linkOf(dec15), `${B}@2026-12-15T09:00Z repeats`);
  assert.equal(linkOf(ev(A, '2026-12-15')), `${A}@2026-12-15`);
  for (const e of [single, dec15, ev(A, '2026-12-15'), ev(A, '2026-12-15T09:00'), ev(A, '2026-12-15T09:00:30.000Z')]) assert.equal(noteEvent(`---\n${'calendar-event'}: ${linkOf(e)}\n---\nx`), linkOf(e));
  assert.equal(one(single, [note(dec15, 'b.md'), note(single, 'a.md')]), 'a.md');
  assert.equal(one(ev(A, '2026-12-18T10:00:00.000Z'), [note(single, 'a.md')]), 'a.md', 'moved to another day');
  assert.equal(one(dec22, [note(dec15, 'b.md')]), undefined, 'each occurrence has its own');
  assert.equal(one(ev(B, '2026-12-15T10:30:00.000Z', true), [note(dec15, 'b.md')]), 'b.md', 'the whole series at another time');
  assert.equal(one(ev(A, '2026-12-15T09:00:00.000Z', true), [note(single, 'a.md')]), 'a.md', 'it became a series');
  assert.equal(one(ev(A, '2026-12-22T09:00:00.000Z', true), [note(single, 'a.md')]), undefined);
  assert.equal(one(ev(B, '2026-12-01T09:00:00.000Z'), [note(dec15, 'b.md')]), undefined, "a series' note isn't another date's");
  const am = ev(B, '2026-12-15T08:00:00.000Z', true), m = matchNotes([am, dec15], [note(dec15, 'b.md')]);
  assert.deepEqual([m.get(am), m.get(dec15)], [undefined, 'b.md'], 'twice a day');
  for (const bad of ['---\ncalendar-event: party\n---\n', 'calendar-event: ' + LINK, `---\na: 1\n---\ncalendar-event: ${LINK}`, '---\ncalendar-event:\n  - x\n---\n', '']) assert.equal(noteEvent(bad), '', bad);
});

test('meeting notes: events say which occurrence they are; the index knows the notes; settings are checked', () => {
  const ics = (x) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:u1\r\nSUMMARY:X\r\n${x}END:VEVENT\r\nEND:VCALENDAR\r\n`;
  const [moved] = eventsFromICS(ics('DTSTART:20261216T090000Z\r\nRECURRENCE-ID;TZID=Europe/Berlin:20261215T100000\r\n'), {}).map(withNoteId);
  assert.deepEqual([moved.occ, moved.start, moved.recurring], ['2026-12-15T09:00:00.000Z', '2026-12-16T09:00:00.000Z', true]);
  assert.match(moved.nid, /^[0-9a-f]{12}$/);
  assert.equal(withNoteId({ uid: 'u1', recurrenceId: '20261215T090000Z', start: '2026-12-16T09:00:00.000Z' }).occ, '2026-12-15T09:00:00.000Z', 'a copy stored before');
  assert.equal(withNoteId({ uid: 'u1', recurrenceId: null, start: '2026-12-16' }).occ, '2026-12-16');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-meeting-'));
  try {
    const ix = new Index(path.join(dir, 'index.sqlite'));
    ix.indexFile('Meetings/A.md', `---\ncalendar-event: ${LINK}\n---\nx`); ix.indexFile('B.md', 'calendar-event: no'); ix.indexFile('Templates/T.md', `---\ncalendar-event: ${LINK}\n---\n`);
    assert.deepEqual(ix.eventNotes(), [{ path: 'Meetings/A.md', event: LINK }]);
    ix.indexFile('Meetings/A.md', 'unlinked');
    assert.deepEqual(ix.eventNotes(), []);
    ix.db.close();
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ features: { calendar: true } }));
    assert.equal(new Config(dir).get().features.meetingNotes, false, 'off for a setup that was there before');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.equal(cleanFeatures({}, { meetingNotes: true }).meetingNotes, true);
  assert.deepEqual(cleanPrefs({}, { meeting: { folder: '/Work/Meetings/', template: 'Meeting', name: 'x' } }).meeting, { folder: 'Work/Meetings', template: 'Meeting' });
  for (const bad of [{ folder: '../x' }, { folder: '.git' }, { template: 'a/b' }, 'x']) assert.throws(() => cleanPrefs({}, { meeting: bad }), /Meeting note/);
});
