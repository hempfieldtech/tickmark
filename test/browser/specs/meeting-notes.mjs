// Meeting notes: Settings → Features → Calendar → Meeting notes (off to begin with). Clicking an event in
// the Calendar makes its note, or opens it: also after the note is renamed or moved and the event retitled;
// each occurrence of a repeating event has its own. Nothing is written to the event. Needs CALDAV_TEST_URL.
import { ok, sleep, startServer, startBrowser, tab, testCalendar, waitFor } from '../lib.mjs';

const pad = (n) => String(n).padStart(2, '0');
const now = new Date(), month = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
const D = (n) => `${month}-${pad(n)}`, C = (n) => D(n).replace(/-/g, '');

export default async function () {
  const cal = await testCalendar();
  if (!cal) return console.log('SKIP meeting-notes: set CALDAV_TEST_URL');
  const evUrl = new URL(`/${cal.user}/meetings-${Date.now()}/`, cal.url).href;
  await fetch(evUrl, { method: 'MKCALENDAR', headers: { 'Content-Type': 'application/xml' },
    body: '<?xml version="1.0"?><c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><d:displayname>Events</d:displayname><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set></d:prop></d:set></c:mkcalendar>' });
  const put = (uid, body) => fetch(evUrl + uid + '.ics', { method: 'PUT', headers: { 'Content-Type': 'text/calendar' },
    body: `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//test//EN\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTAMP:${C(1)}T080000Z\r\n${body.join('\r\n')}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n` });
  const get = async (uid) => (await fetch(evUrl + uid + '.ics')).text();
  const plan = (title) => put('plan', [`DTSTART:${C(10)}T120000Z`, `DTEND:${C(10)}T130000Z`, `SUMMARY:${title}`, 'LOCATION:Room 4', 'DESCRIPTION:- [ ] pay me #task\\n# Boss #sync\\nhttps://meet.example/abc']);
  await plan('Q1/Q2: plan?');
  await put('standup', [`DTSTART:${C(3)}T120000Z`, `DTEND:${C(3)}T121500Z`, 'SUMMARY:Standup', 'RRULE:FREQ=WEEKLY;COUNT=3']);
  await put('trip', [`DTSTART;VALUE=DATE:${C(12)}`, `DTEND;VALUE=DATE:${C(14)}`, 'SUMMARY:Trip', `DESCRIPTION:<p>Pack &amp\\; go</p><ul><li>Coat</li></ul>\\n-::~:~::~:~:~:~::~:~::-\\nJoin: https://meet.example/x\\n-::~:~::~:~:~:~::~:~::-`]);
  const before = { plan: await get('plan'), standup: await get('standup') };
  const srv = await startServer({
    notes: { 'Home.md': '# Home\n', 'Work/x.md': 'x\n', 'Templates/Meeting.md': '---\ntags: [meeting]\n---\n# {{event}}\n{{date}} at {{start}}\n\n{{description}}\n\n## Actions\n- [ ] Send the notes\n', [`Work/${D(12)} Trip.md`]: 'Packing list\n' },
    config: { features: { calendar: true, api: false }, accounts: [{ ...cal.account, eventsUrl: evUrl, eventsName: 'Events' }], serverSyncMinutes: 0, clientSyncMinutes: 0 },
  });
  const br = await startBrowser();
  const t = await tab(br, { width: 1300, height: 850 });
  const { ev } = t;
  const tree = async () => (await srv.api('GET', '/api/tree')).files.map((f) => f.path);
  const openCal = async () => { await ev(`document.querySelector('#btn-calendar').click()`); await waitFor(() => ev(`document.querySelectorAll('#cal-grid .cal-event').length >= 5`)); await sleep(400); };
  const chip = (name, n = 0) => `[...document.querySelectorAll('#cal-grid .cal-event')].filter(e => e.querySelector('.t').textContent === ${JSON.stringify(name)})[${n}]`;
  const click = async (name, n) => { await ev(`${chip(name, n)}.click()`); await sleep(250); return ev(`document.querySelector('#menu').hidden ? '' : [...document.querySelectorAll('#menu button')].map(b => b.textContent).join('|')`); };
  const pick = async (label) => { await ev(`[...document.querySelectorAll('#menu button')].find(b => b.textContent === ${JSON.stringify(label)}).click()`); await sleep(300); };
  const openPath = () => ev(`decodeURIComponent(location.hash.slice(1))`);
  const marked = (name, n) => ev(`!!${chip(name, n)}.querySelector('.ev-note')`);
  const box = (f) => `document.querySelector('#features-list [data-feature="${f}"]')`;
  const toggle = async (f, v) => { await ev(`(() => { const i = ${box(f)}; i.checked = ${v}; i.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(500); };
  try {
    await t.goto(srv.url + '/');
    await openCal();
    const tip = await ev(`${chip('Trip')}.title`);
    ok('hovering an event: its description without tags and rulers', /\n\nPack & go\n\n?• Coat\n/.test(tip) && /Join: https:\/\/meet\.example\/x$/.test(tip) && !/<|~:~/.test(tip), tip);
    ok('off at first: clicking an event only picks its day', (await click('Q1/Q2: plan?')) === '');
    ok('off: the server refuses it too', /switched off/.test((await srv.api('GET', '/api/calendar/event-notes')).error));

    await ev(`document.querySelector('#btn-settings').click()`); await sleep(400);
    await ev(`document.querySelector('.set-nav [data-sec="features"]').click()`); await sleep(400);
    ok('a switch under the Calendar, off', await ev(`!!${box('meetingNotes')}.closest('[data-opts="calendar"]') && !${box('meetingNotes')}.checked`));
    await toggle('calendar', false);
    ok('Calendar off: no switch for it', !(await ev(`!!${box('meetingNotes')}`)));
    await toggle('calendar', true); await toggle('meetingNotes', true);
    ok('on: says it isn\'t set up yet', /Not set up yet/.test(await ev(`document.querySelector('[data-opts="meetingNotes"]').textContent`)));
    await ev(`document.querySelector('#dlg-settings').close()`);

    // The first note asks where they go.
    if (!(await ev(`!!document.querySelector('#cal-grid .cal-event')?.offsetParent`))) await openCal();
    ok('an event offers to make a note', (await click('Q1/Q2: plan?')) === 'Make a note', await ev(`document.querySelector('#menu').textContent`));
    await pick('Make a note');
    ok('the first time asks for the folder and template', await ev(`document.querySelector('#dlg-meeting').open && document.querySelector('#meeting-folder').value === 'Meetings' && document.querySelector('#meeting-template').value === 'Meeting'`));
    await ev(`document.querySelector('#meeting-form').requestSubmit()`);
    const P1 = `Meetings/${D(10)} Q1-Q2- plan-.md`;
    await waitFor(async () => (await tree()).includes(P1)).catch(() => {});
    ok('the note is named by day and title, without characters a name can\'t hold', (await tree()).includes(P1), (await tree()).join('|'));
    await sleep(600);
    const text = srv.read(P1);
    ok('from the template, with the event\'s words as plain text', /^---\ntags: \[meeting\]\ncalendar-event: [0-9a-f]{12}@\S+Z\n---\n# Q1\/Q2: plan\?\n/.test(text) && text.includes('\\- \\[ \\] pay me \\#task  \n\\# Boss \\#sync  \n<https://meet.example/abc>\n'), text);
    ok('it opens', (await ev(`document.querySelector('#note-title, #title')?.value || ''`)).includes('Q1-Q2') || (await openPath()).includes('Q1-Q2'), await openPath());
    ok('only the template\'s own task is in it', (await srv.api('GET', `/api/tasks/all`)).filter((x) => x.path === P1).length <= 1);

    // Renamed and moved, and the event retitled: still its note.
    await srv.api('POST', '/api/rename', { from: P1, to: 'Work/Planning.md' });
    await plan('New name');
    await srv.api('PUT', '/api/config', { accounts: [{ ...cal.account, eventsUrl: evUrl, eventsName: 'Events' }] }); // pulls the events again
    await waitFor(async () => /New name/.test(JSON.stringify(await srv.api('GET', `/api/calendar/events?from=${D(1)}&to=${D(28)}`))));
    await t.goto(srv.url + '/'); await openCal();
    ok('the event shows it has a note', await marked('New name'));
    ok('renamed, moved, retitled: Open note', (await click('New name')) === 'Open note', await ev(`document.querySelector('#menu').textContent`));
    await pick('Open note'); await sleep(700);
    ok('and it\'s the same note', (await openPath()).includes('Planning'), await openPath());

    // Each occurrence has its own.
    await openCal();
    ok('repeating: offers a note, or one from another template', (await click('Standup', 1)) === 'Make a note|Make a note from…', await ev(`document.querySelector('#menu').textContent`));
    await pick('Make a note');
    const P2 = `Meetings/${D(10)} Standup.md`;
    await waitFor(async () => (await tree()).includes(P2)).catch(() => {});
    ok('the second occurrence\'s note has its own day', (await tree()).includes(P2) && /calendar-event: \S+ repeats\n/.test(srv.read(P2)), (await tree()).join('|'));
    await sleep(600); await openCal();
    ok('only that occurrence is marked', JSON.stringify([await marked('Standup', 0), await marked('Standup', 1), await marked('Standup', 2)]) === '[false,true,false]', JSON.stringify([await marked('Standup', 0), await marked('Standup', 1), await marked('Standup', 2)]));

    // Right-click has it too; a trashed note can be made again.
    await ev(`${chip('Standup', 1)}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 }))`); await sleep(250);
    ok('the right-click menu starts with it', (await ev(`document.querySelector('#menu button').textContent`)) === 'Open note');
    await ev(`document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`);
    await srv.api('DELETE', `/api/file?path=${encodeURIComponent(P2)}`); await sleep(1500);
    ok('the note in the trash: the open Calendar drops the mark', !(await marked('Standup', 1)));

    // A note you already started by that name.
    await srv.api('PUT', '/api/config', { prefs: { meeting: { folder: 'Work', template: '' } } });
    await t.goto(srv.url + '/'); await openCal();
    await click('Trip'); await pick('Make a note'); await sleep(400);
    ok('a note of that name: asks', /already a note called/.test(await ev(`document.querySelector('#dlg-confirm').open ? document.querySelector('#confirm-text').textContent : ''`)));
    await ev(`document.querySelector('#confirm-ok').click()`); await sleep(1200);
    ok('Use it keeps its text and links it', /^---\ncalendar-event: [0-9a-f]{12}@\d{4}-\d\d-\d\d\n---\n\nPacking list\n$/.test(srv.read(`Work/${D(12)} Trip.md`)), srv.read(`Work/${D(12)} Trip.md`));

    ok('nothing was written to the calendar', (await get('standup')) === before.standup && (await get('plan')).replace('New name', 'Q1/Q2: plan?') === before.plan);
    ok('no page errors', !t.errors.length, t.errors.join('\n'));

    // A phone: the day's list under the month offers it too.
    const m = await tab(br, { width: 390, height: 800, mobile: true });
    try {
      await m.goto(srv.url + '/#:calendar'); await sleep(2000);
      await m.ev(`document.querySelector('#cal-grid [data-day="${D(3)}"]').click()`); await sleep(400);
      await m.ev(`document.querySelector('#cal-day .cal-event').click()`); await sleep(300);
      ok('phone: tapping the event in the day\'s list', /Make a note/.test(await m.ev(`document.querySelector('#menu').hidden ? '' : document.querySelector('#menu').textContent`)));
      ok('phone: the menu is on screen', await m.ev(`(() => { const r = document.querySelector('#menu').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })()`));
      ok('phone: no page errors', !m.errors.length, m.errors.join('\n'));
    } finally { await m.close(); }
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
