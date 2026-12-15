// Meeting notes (Settings → Features → Calendar → Meeting notes): clicking an event in the Calendar offers
// its note, or to make one, named by the event's day and title, in a folder and from a template picked the
// first time. How a note stays linked to its event is in shared/meeting-note.js. app.js calls the init
// function once (the `ctx` names below are its whole interface); the Calendar asks it for an event's menu.

import { fillVars } from './shared/template-vars.js';
import { EVENT_KEY, linkOf, matchNotes, meetingName, meetingText } from './shared/meeting-note.js';
import { parseFrontmatter, writeFrontmatter } from './shared/frontmatter.js';

const NEW_FOLDER = '//new'; // no folder starts with a slash

export function initMeetingNotes(ctx) {
  const { $, S, api, closeOnBackdrop, confirmDlg, enc, esc, feat, loadTree, open, renderFeatures, searchMenu, store, templateName, templates, toast } = ctx;
  const on = () => feat('calendar') && feat('meetingNotes');
  const pref = () => S.config?.prefs?.meeting || null;
  let notes = [];
  /** The notes that belong to events, from the server. Says whether they changed since last time. */
  async function load() {
    const was = JSON.stringify(notes);
    if (!on()) notes = [];
    else { try { notes = await api('GET', '/api/calendar/event-notes'); } catch { /* offline: the ones it had */ } }
    return JSON.stringify(notes) !== was;
  }
  const match = (events) => (on() ? matchNotes(events, notes) : new Map());

  const findFile = (p) => S.files.find((f) => f.path.toLowerCase() === p.toLowerCase());
  const hhmm = (v) => (v.length === 10 ? '' : new Date(v).toTimeString().slice(0, 5));
  async function readTemplate(name) {
    if (!name) return null;
    try { return (await api('GET', `/api/file?path=${enc(`Templates/${name}.md`)}`)).content; }
    catch (e) {
      if (e.status !== 404) throw e;
      toast(`The meeting note template “${name}” is gone: started without it`);
      return null;
    }
  }
  let making = false;
  /** Make `e`'s note (on `day`, its first day here) and open it. `template`: another one than the usual. */
  async function make(e, day, calendar, template) {
    if (making) return;
    making = true;
    try {
      const p = pref() || (await setup());
      if (!p) return;
      const name = meetingName(day, e.title), dir = p.folder ? p.folder + '/' : '', link = linkOf(e);
      let path = `${dir}${name}.md`;
      const have = findFile(path);
      // A note of that name: the one you already started for it, or another event's with the same title that day.
      if (have && !notes.some((n) => n.path === have.path)) {
        const pick = await confirmDlg(`There's already a note called “${name}”. Use it for this event?`, { ok: 'Use it', extra: 'Make another' });
        if (!pick) return;
        if (pick === true) return await adopt(have.path, link);
      }
      for (let i = 2; findFile(path); i++) path = `${dir}${name} (${i}).md`;
      const text = meetingText({
        event: { title: e.title, location: e.location, description: e.description, calendar, start: hhmm(e.start), end: e.end ? hhmm(e.end) : '' },
        link, day, name: path.slice(dir.length, -3), now: e.allDay ? new Date() : new Date(e.start),
        heading: new Date(day + 'T12:00').toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
        template: await readTemplate(template ?? p.template),
      });
      await api('POST', '/api/file', { path, content: text });
      notes.push({ path, event: link });
      await loadTree();
      await open(path);
    } catch (err) { toast(err.status ? err.message : 'Offline: a new note needs the server'); }
    finally { making = false; }
  }
  /** Link an existing note: its text stays, only the property is added. */
  async function adopt(path, link) {
    const { content } = await api('GET', `/api/file?path=${enc(path)}`);
    const { entries, body, has } = parseFrontmatter(content);
    const next = writeFrontmatter(has ? body : `\n${body}`, [...entries.filter((x) => x.key !== EVENT_KEY), { key: EVENT_KEY, kind: 'text', value: link }]);
    await api('PUT', `/api/file?path=${enc(path)}`, { content: next, baseContent: content });
    notes.push({ path, event: link });
    await open(path);
  }
  /** What an event's menu offers: [{ label, run }], nothing when the add-on is off. `path` is its note's, if it has one. */
  function menuItems(e, { path, day, calendar, anchor }) {
    if (!on() || !e.nid) return [];
    if (path) return [{ label: 'Open note', run: () => open(path) }];
    return [{ label: 'Make a note', run: () => make(e, day, calendar) },
      ...(templates().length && pref() ? [{ label: 'Make a note from…', run: () => searchMenu(anchor, 'Search templates', (q) => templates().map((f) => templateName(f.path))
        .filter((n) => n.toLowerCase().includes(q.toLowerCase())).map((n) => ({ label: n, run: () => make(e, day, calendar, n) }))) }] : [])];
  }

  // ---- which folder and template: asked the first time, and Settings → Features → Meeting notes → Change…
  const dlg = $('#dlg-meeting');
  closeOnBackdrop(dlg);
  const cleanFolder = (s) => s.trim().replace(/^\/+|\/+$/g, '').replace(/\/{2,}/g, '/');
  const folderPicked = () => ($('#meeting-folder-pick').value === NEW_FOLDER ? cleanFolder($('#meeting-folder').value) : $('#meeting-folder-pick').value);
  function renderDlg() {
    $('#meeting-newfolder-row').hidden = $('#meeting-folder-pick').value !== NEW_FOLDER;
    const folder = folderPicked();
    $('#meeting-eg').textContent = `For example ${folder ? folder + '/' : ''}${meetingName(fillVars('{{date}}'), 'Team meeting')}.md`;
  }
  for (const id of ['#meeting-folder-pick', '#meeting-folder']) $(id).addEventListener('input', renderDlg);
  /** Resolves to the saved { folder, template }, or null when cancelled. */
  function setup() {
    const p = pref();
    const folders = (S.folders || []).filter((f) => !/^templates(\/|$)/i.test(f) && !f.split('/').some((x) => x.startsWith('.')))
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));
    if (p?.folder && !folders.includes(p.folder)) folders.unshift(p.folder);
    $('#meeting-folder-pick').innerHTML = `<option value="${NEW_FOLDER}">New folder…</option><option value="">Top of your notes</option>` + folders.map((f) => `<option value="${esc(f)}">${esc(f)}</option>`).join('');
    $('#meeting-folder-pick').value = p ? p.folder : folders.find((f) => /^meetings?$/i.test(f)) || NEW_FOLDER;
    $('#meeting-folder').value = 'Meetings';
    const names = templates().map((f) => templateName(f.path));
    $('#meeting-template').innerHTML = '<option value="">None (title, time, place and description)</option>' + names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    $('#meeting-template').value = p ? (names.includes(p.template) ? p.template : '') : names.find((n) => /meeting/i.test(n)) || '';
    $('#meeting-msg').textContent = '';
    $('#meeting-ok').textContent = p ? 'Save' : 'Save and make the note';
    renderDlg();
    dlg.showModal();
    return new Promise((resolve) => {
      $('#meeting-form').onsubmit = async (e) => {
        e.preventDefault();
        const folder = folderPicked();
        if ($('#meeting-folder-pick').value === NEW_FOLDER && !folder) { $('#meeting-msg').textContent = 'Name the new folder'; $('#meeting-folder').focus(); return; }
        if (/^templates(\/|$)/i.test(folder)) { $('#meeting-msg').textContent = 'Meeting notes can\'t go in the Templates folder'; return; }
        try {
          S.config = await api('PUT', '/api/config', { prefs: { meeting: { folder, template: $('#meeting-template').value } } });
          store.set('config', S.config);
          resolve(S.config.prefs.meeting);
          dlg.close();
        } catch (err) { $('#meeting-msg').textContent = err.message; }
      };
      dlg.addEventListener('close', () => resolve(null), { once: true }); // after a save it has resolved already
    });
  }
  /** Under its switch in Settings → Features: where the notes go. */
  function settingsHTML() {
    const p = pref();
    return `<div class="row daily-row"><span class="grow">${p ? `Meeting notes go in <b>${esc(p.folder || 'the top of your notes')}</b>${p.template ? `, made from the template <b>${esc(p.template)}</b>` : ''}.` : 'Not set up yet: the first note asks where they go.'}</span>`
      + `<button type="button" class="btn" data-meeting-set>${p ? 'Change…' : 'Set up…'}</button></div>`;
  }
  $('#features-list').addEventListener('click', async (e) => { if (e.target.closest('[data-meeting-set]') && (await setup())) renderFeatures(); });

  return { on, load, match, menuItems, settingsHTML };
}
