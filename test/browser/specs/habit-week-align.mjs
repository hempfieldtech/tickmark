// Overview's "This week" table: each day's circle sits under its day heading, on a phone and on a
// computer, whatever the streak or menu at the end of a row (a long streak and none at all).
import { ok, sleep, startServer, startBrowser, tab } from '../lib.mjs';

const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export default async function () {
  const note = `# Routine\n\n- [ ] Stretch 🔁 every day 📅 ${day(0)}\n- [ ] Long walk with a rather long name 🔁 every week 📅 ${day(3)}\n- [ ] Read 🔁 every day 📅 ${day(0)}\n`;
  const srv = await startServer({ notes: { 'Routine.md': note } });
  const br = await startBrowser();
  try {
    const key = (await srv.api('GET', '/api/habits')).habits.find((h) => h.title === 'Stretch').key;
    for (let n = -120; n < 0; n++) await srv.api('POST', '/api/habits/mark', { key, day: day(n), done: true });
    for (const [label, opts] of [['computer', { width: 1300, height: 850 }], ['phone', { width: 390, height: 844, mobile: true }]]) {
      const t = await tab(br, opts);
      try {
        await t.goto(srv.url + '/#:habits'); await sleep(1500);
        const m = await t.ev(`(() => {
          const mid = (e) => { const r = e.getBoundingClientRect(); return Math.round(r.left + r.width / 2); };
          const head = [...document.querySelectorAll('.hv-mixhead > span')].slice(1, 8).map(mid);
          const rows = [...document.querySelectorAll('.hv-mixweek .hv-row')].map((r) => [...r.children].slice(1, 8).map(mid));
          return { head, rows };
        })()`);
        const off = Math.max(...m.rows.flatMap((r) => r.map((x, i) => Math.abs(x - m.head[i]))));
        ok(`${label}: every row's circles sit under their day headings`, m.rows.length === 3 && m.head.length === 7 && off <= 1, JSON.stringify(m));
        ok(`${label}: no page errors`, !t.errors.length, t.errors.join('\n'));
      } finally { await t.close(); }
    }
  } finally { await br.stop(); await srv.stop(); }
}
