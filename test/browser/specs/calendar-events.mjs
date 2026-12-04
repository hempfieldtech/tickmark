// The Calendar's note filter narrows the tasks, not the events: events belong to no note, so with
// Show events ticked they stay when one note is picked. Needs CALDAV_TEST_URL; skipped otherwise.
import { ok, sleep, startServer, startBrowser, tab, testCalendar } from '../lib.mjs';

const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export default async function () {
  const cal = await testCalendar();
  if (!cal) return console.log('SKIP calendar-events: set CALDAV_TEST_URL');
  const T = day(0), compact = T.replace(/-/g, '');
  // An events calendar holding one event today.
  const evUrl = new URL(`/${cal.user}/events-${Date.now()}/`, cal.url).href;
  await fetch(evUrl, { method: 'MKCALENDAR', headers: { 'Content-Type': 'application/xml' },
    body: '<?xml version="1.0"?><c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><d:displayname>Events</d:displayname><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set></d:prop></d:set></c:mkcalendar>' });
  await fetch(evUrl + 'dentist.ics', { method: 'PUT', headers: { 'Content-Type': 'text/calendar' },
    body: `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//test//EN\r\nBEGIN:VEVENT\r\nUID:dentist-1\r\nDTSTAMP:${compact}T080000Z\r\nDTSTART;VALUE=DATE:${compact}\r\nDTEND;VALUE=DATE:${day(1).replace(/-/g, '')}\r\nSUMMARY:Dentist\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n` });
  const srv = await startServer({
    notes: { 'Work.md': `# Work\n- [ ] Report 📅 ${T}\n- [ ] Old one 📅 ${day(-2)}\n- [x] Old done 📅 ${day(-3)}\n`, 'Home.md': `# Home\n- [ ] Laundry 📅 ${T}\n` },
    config: { accounts: [{ ...cal.account, eventsUrl: evUrl }], serverSyncMinutes: 0, clientSyncMinutes: 0 },
  });
  const br = await startBrowser();
  const t = await tab(br, { width: 1300, height: 850 });
  const { ev } = t;
  try {
    await t.goto(srv.url + '/'); await sleep(3800);
    // The sidebar's overdue number comes from the count-only request (not every dated task).
    ok('the Calendar link shows 1 overdue', (await ev(`document.querySelector('#cal-count').textContent`)) === '1', await ev(`document.querySelector('#cal-count').textContent`));
    await t.goto(srv.url + '/#:calendar'); await sleep(2500);
    const shown = () => ev(`({ events: [...document.querySelectorAll('#cal-grid .cal-event')].map(e => e.textContent).join('|'), tasks: document.querySelector('#cal-grid').textContent })`);
    let s = await shown();
    ok('all notes: the event shows', /Dentist/.test(s.events), JSON.stringify(s));
    ok('all notes: both tasks show', /Report/.test(s.tasks) && /Laundry/.test(s.tasks));
    await ev(`document.querySelector('#cal-note').click()`); await sleep(300);
    await ev(`[...document.querySelectorAll('#menu .menu-pick-list button')].find(b => /Work/.test(b.textContent)).click()`); await sleep(500);
    s = await shown();
    ok('one note picked: only its tasks', /Report/.test(s.tasks) && !/Laundry/.test(s.tasks), s.tasks);
    ok('one note picked: the event still shows', /Dentist/.test(s.events), JSON.stringify(s));
    await ev(`document.querySelector('#cal-show-events').click()`); await sleep(300);
    ok('Show events off: the event goes', !/Dentist/.test((await shown()).events));
    await ev(`document.querySelector('#cal-show-events').click()`);
    ok('no page errors', !t.errors.length, t.errors.join('\n'));
  } finally { await t.close(); await br.stop(); await srv.stop(); }
}
