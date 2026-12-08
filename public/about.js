// Settings → About (version, server, updates, this device) and Settings → Tasks (every checklist
// item across your notes, by state), plus the task state icons and labels shared with the Calendar.
// app.js calls the init function once with what this needs from the app (the `ctx` names below are its
// whole interface) and gets back what the app uses of it.

export function initAbout(ctx) {
  const { $, api, basename, BUILD, copyText, debounce, esc, isAdmin, isMulti, live, localDate, syncTitle, open, plural, setDlg, showSection, store, toast } = ctx;

  // ---- Settings → About
  // ---- Diagnostics (About, below the list): for tracking down a problem on one device, so off by default
  // and remembered per device. Everything here comes from this device; Copy puts it on the clipboard.
  const DIAG_KEY = 'tickmark:diagnostics';
  const diagOn = () => { try { return localStorage.getItem(DIAG_KEY) === '1'; } catch { return false; } };
  /** The reloads the app did by itself on this device in the last day (see tickmarkReload in theme.js). */
  function recentReloads() {
    let list = [];
    try { list = JSON.parse(localStorage.getItem('tickmark:reloads') || '[]'); } catch {}
    list = list.filter((r) => Date.now() - Date.parse(r.at) < 86400000);
    return list.length ? list.map((r) => `${new Date(r.at).toLocaleString()}: ${r.reason}`).join('\n') : 'None in the last day';
  }
  /** How the theme started on this device's last few opens (see START_KEY in theme.js). */
  function themeStarts() {
    let list = [];
    try { list = JSON.parse(localStorage.getItem('tickmark:themeStarts') || '[]'); } catch {}
    return list.length ? list.map((s) => `${new Date(s.at).toLocaleString()}: system ${s.system}, theme ${s.theme}` +
      `${s.painted ? `, painted ${s.painted}` : ', not painted'}${s.steps?.length ? '\n  ' + s.steps.join('\n  ') : ''}`).join('\n') : 'Nothing yet';
  }
  const ago = (t) => (t ? new Date(t).toLocaleTimeString() : 'never');
  async function diagRows() {
    const reg = await navigator.serviceWorker?.getRegistration().catch(() => null);
    const caches_ = await (globalThis.caches?.keys().catch(() => []) || []);
    let waiting = 0;
    try { for (let i = 0; i < localStorage.length; i++) if (/(^|:)pending:/.test(localStorage.key(i).replace(/^tickmark:(u:[^:]*:)?/, ''))) waiting++; } catch {}
    const est = await navigator.storage?.estimate?.().catch(() => null);
    const mb = (b) => `${(b / 1048576).toFixed(1)} MB`;
    const l = live() || {};
    return [
      ['Reloaded itself', recentReloads(), 'scroll'],
      ['Theme at start', themeStarts(), 'scroll'],
      ['Offline copy', reg?.active ? `Service worker active · ${caches_.filter((k) => k.startsWith('tickmark-')).join(', ') || 'no cache'}` : 'No service worker'],
      ['Waiting to upload', waiting ? `${waiting} note${waiting === 1 ? '' : 's'} with offline edits` : 'Nothing'],
      ['Live connection', `${l.state || 'not started'}${l.at ? ` since ${ago(l.at)}` : ''}${l.caughtUpAt ? ` · last caught up ${ago(l.caughtUpAt)}` : ''}`],
      ['Online', navigator.onLine ? 'The device says online' : 'The device says offline'],
      ...(est ? [['Storage', `${mb(est.usage || 0)} used${est.quota ? ` of ${mb(est.quota)}` : ''}`]] : []),
      ['Browser', navigator.userAgent],
    ];
  }
  async function renderDiagnostics() {
    const on = diagOn();
    $('#about-diag-on').checked = on;
    $('#about-diag').hidden = !on;
    if (!on) return;
    $('#about-diag-list').innerHTML = (await diagRows()).map(([k, v, cls]) => `<dt>${esc(k)}</dt><dd${cls ? ` class="${cls}"` : ''}>${esc(v)}</dd>`).join('');
  }
  $('#about-diag-on').addEventListener('change', (e) => {
    try { localStorage.setItem(DIAG_KEY, e.target.checked ? '1' : '0'); } catch {}
    renderDiagnostics();
  });
  $('#about-diag-copy').onclick = async () => {
    const about = [...$('#about-list').querySelectorAll('dt')].map((dt) => `${dt.textContent}: ${dt.nextElementSibling?.textContent || ''}`);
    const diag = (await diagRows()).map(([k, v]) => `${k}: ${v}`);
    copyText([`Tickmark diagnostics, ${new Date().toLocaleString()}`, '', ...about, '', ...diag].join('\n'), 'Diagnostics copied');
  };
  /** The Updates row: a newer release, or for the :dev image, how far develop has moved on. */
  function updateText(u) {
    if (!u.enabled) return 'Not checked (TICKMARK_UPDATE_CHECK=off)';
    if (u.error && !u.latest) return `Couldn't check GitHub: ${u.error}`;
    if (!u.latest) return 'Checking…';
    const when = u.checkedAt ? ` (checked ${new Date(u.checkedAt).toLocaleString()})` : '';
    if (u.channel !== 'dev') return u.available ? `${u.latest} is available` : `Up to date${when}`;
    if (!u.commit) return `develop is at ${u.latest}; this build doesn't know its commit (built without TICKMARK_COMMIT)`;
    return u.available ? `${plural(u.behind, 'newer commit')} on develop (now at ${u.latest})` : `Up to date with develop${when}`;
  }
  const OFFLINE_NOTE = '<b>Tickmark is running offline.</b> Any changes to your notes are kept on this device and sync once the connection is back. Until then, About, Appearance and Editor work here; the rest of Settings needs the server.';
  function deviceRow() {
    const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    return ['This device', `${standalone ? 'Installed app' : 'Browser tab'} · ${navigator.serviceWorker?.controller ? 'works offline'
      : !isSecureContext ? 'online only: browsers only allow offline use over HTTPS, and this address is plain http' : 'online only'}`];
  }
  async function loadAbout() {
    renderDiagnostics();
    const dl = $('#about-list');
    let a;
    let offlineAt = null; // offline: what the server said last time, kept on this device
    try { a = await api('GET', '/api/about'); store.set('about', { a, at: Date.now() }); } catch (e) {
      if (!e.offline) { dl.innerHTML = `<dt class="note err">${esc(e.message)}</dt>`; return; }
      const saved = store.get('about');
      if (!saved?.a) { // never seen online on this device: only what it knows by itself
        $('#about-update').hidden = false;
        $('#about-update').innerHTML = `<p>${OFFLINE_NOTE}</p>`;
        dl.innerHTML = [deviceRow(), ['This app\'s build', BUILD]].map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
        return;
      }
      ({ a } = saved); offlineAt = saved.at;
    }
    const dur = (s) => (s < 3600 ? `${Math.max(1, Math.round(s / 60))} min` : s < 86400 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} days`);
    const u = a.update, dev = u?.channel === 'dev';
    const rows = [
      ['Tickmark', a.version + (dev ? ` · :dev image (develop branch${u.commit ? `, commit ${u.commit}` : ''})` : '')],
      ['Server build', a.build],
      ['This app\'s build', BUILD === 'dev' ? 'dev (not served by Tickmark)' : BUILD + (BUILD === a.build ? ' (up to date)' : ' (reload to update)')],
      ...(a.node ? [['Running on', a.os ? `Node.js ${a.node} · ${a.os} (${a.arch})${a.docker ? ' · Docker' : ''}` : `Node.js ${a.node}`],
        ...(offlineAt ? [] : [['Up since', `${new Date(a.startedAt).toLocaleString()} (${dur(a.uptime)})`]])] : []),
      ['Sign-in', a.mode === 'demo' ? 'Off (demo: a private sandbox per visitor)' : a.mode === 'multi' ? `On${a.users != null ? `, ${plural(a.users, 'user')}` : ''}${a.sso ? ' · SSO' : ''}${a.passwordSignIn === false ? ' · no passwords' : ''}` : 'Off (single user)'],
      ['Public links', a.publicUrl ? 'Available' : 'Need a public URL (TICKMARK_PUBLIC_URL)'],
      ['Note history', a.history ? 'On (git)' : 'Off: git isn\'t installed on the server'],
      ['Your notes', `${plural(a.notes, 'note')} in ${plural(a.folders, 'folder')}`],
      ['CalDAV accounts', a.accounts ? String(a.accounts) : 'None set up'],
      deviceRow(),
      ...(u ? [['Updates', updateText(u)]] : []),
    ];
    // At the top: that this is the :dev image, and a newer version or newer develop commits, with how to get them.
    const notes = [];
    if (offlineAt) notes.push(`${OFFLINE_NOTE} The server details below are as of ${esc(new Date(offlineAt).toLocaleString())}.`);
    if (dev) notes.push('<b>This server runs the :dev image</b>: the develop branch, the next release as it is being made, not a stable release.');
    if (u?.available) {
      const how = !isMulti() || isAdmin() ? 'To update a Docker install: <code>docker compose pull &amp;&amp; docker compose up -d</code>. ' : 'Whoever runs this server can update it. ';
      notes.push(dev
        ? `<b>${esc(plural(u.behind, 'newer commit'))} on develop</b> (this server runs ${esc(u.commit)}). ${how}` +
          `<a href="https://github.com/hempfieldtech/tickmark/compare/${esc(u.commit)}...develop" target="_blank" rel="noopener">See what changed</a>`
        : `<b>Tickmark ${esc(u.latest)} is available</b> (this server runs ${esc(u.current)}). ${how}` +
          `<a href="https://github.com/hempfieldtech/tickmark/tags" target="_blank" rel="noopener">See versions</a>`);
    }
    $('#about-update').hidden = !notes.length;
    $('#about-update').innerHTML = notes.map((n) => `<p>${n}</p>`).join('');
    // Check now asks GitHub straight away (the server otherwise checks every 12 hours).
    const checkBtn = a.update?.enabled && !offlineAt ? ' <button type="button" class="link-btn" id="about-check">Check now</button>' : '';
    dl.innerHTML = rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}${k === 'Updates' ? checkBtn : ''}</dd>`).join('') +
      `<dt>Source</dt><dd><a href="https://github.com/hempfieldtech/tickmark" target="_blank" rel="noopener">github.com/hempfieldtech/tickmark</a></dd>`;
  }
  $('#about-list').addEventListener('click', async (e) => {
    const b = e.target.closest('#about-check');
    if (!b) return;
    b.disabled = true; b.textContent = 'Checking…';
    try {
      const u = await api('POST', '/api/about/update-check', {});
      await loadAbout();
      toast(u.error ? `Couldn't check GitHub: ${u.error}` : u.channel === 'dev' ? updateText(u)
        : u.available ? `Tickmark ${u.latest} is available` : `Up to date (newest published: ${u.latest || 'none'})`);
    } catch (err) { toast(err.message); b.disabled = false; b.textContent = 'Check now'; }
  });

  // ---- Settings → Tasks: every checklist item across your notes, by state
  const AT_STATES = [['all', 'All'], ['todo', 'To do'], ['doing', 'In progress'], ['done', 'Done'], ['cancelled', 'Cancelled']];
  const atBox = (inner) => `<svg viewBox="0 0 16 16"><rect x="1.5" y="1.5" width="13" height="13" rx="3"/>${inner}</svg>`;
  const AT_ICON = {
    todo: atBox(''),
    doing: atBox('<path class="fill" d="M4 12V4h4v8z"/>'),
    done: atBox('<path d="M4.5 8.3l2.4 2.4 4.6-5"/>'),
    cancelled: atBox('<path d="M4.5 8h7"/>'),
  };
  const AT_LABEL = { todo: 'To do', doing: 'In progress', done: 'Done', cancelled: 'Cancelled' };
  const at = { tasks: [], filter: 'todo', q: '' };
  async function loadAboutTasks() {
    at.filter = store.get('aboutTaskFilter', 'todo');
    $('#at-sort').value = store.get('aboutTaskSort', 'note');
    try { at.tasks = await api('GET', '/api/tasks/all'); } catch (e) { $('#at-list').innerHTML = `<p class="note err">${esc(e.message)}</p>`; return; }
    renderAboutTasks();
  }
  function renderAboutTasks() {
    // The counts follow the search too: each chip says how many of the matching tasks are in that state.
    const q = at.q.toLowerCase();
    const matching = q ? at.tasks.filter((t) => t.title.toLowerCase().includes(q) || t.path.toLowerCase().includes(q)) : at.tasks;
    const count = (k) => (k === 'all' ? matching.length : matching.filter((t) => t.state === k).length);
    $('#at-chips').innerHTML = AT_STATES.map(([k, label]) =>
      `<button type="button" role="radio" data-f="${k}" aria-checked="${k === at.filter}">${esc(label)}<b>${count(k)}</b></button>`).join('');
    const shown = matching.filter((t) => at.filter === 'all' || t.state === at.filter);
    if (!shown.length) {
      $('#at-list').innerHTML = `<p class="note">${at.tasks.length ? 'No tasks match.' : 'No checklist items in your notes yet.'}</p>`;
      return;
    }
    const today = localDate(new Date());
    const sort = $('#at-sort').value;
    const row = (t, withNote) => {
      const overdue = t.due && t.due.slice(0, 10) < today && (t.state === 'todo' || t.state === 'doing');
      return `<li><button type="button" class="at-task ${t.state}" data-open="${esc(t.path)}" data-line="${t.line}" title="${esc(AT_LABEL[t.state])}">` +
        `<span class="at-st" aria-label="${esc(AT_LABEL[t.state])}">${AT_ICON[t.state]}</span><span class="t">${esc(t.title || '(empty)')}</span>` +
        (t.priority && t.priority <= 4 ? '<span class="meta" title="High priority">⏫</span>' : t.priority >= 6 ? '<span class="meta" title="Low priority">🔽</span>' : '') +
        (withNote ? `<span class="meta at-in">${esc(basename(t.path))}</span>` : '') +
        (t.due ? `<span class="meta${overdue ? ' overdue' : ''}">${esc(t.due)}</span>` : '') +
        (t.synced ? `<span class="meta" title="${esc(syncTitle(t))}">⇅</span>` : '') + '</button></li>';
    };
    if (sort !== 'note') {
      // One list across notes: by due date (undated last) or priority (highest first), then due date.
      const pr = (t) => (t.priority ? t.priority : 5.5);
      const due = (t) => t.due || '\uffff';
      const sorted = [...shown].sort((a, b) => (sort === 'priority' ? pr(a) - pr(b) : 0) || (due(a) < due(b) ? -1 : due(a) > due(b) ? 1 : 0) || a.path.localeCompare(b.path) || a.line - b.line);
      $('#at-list').innerHTML = `<div class="at-note"><ul>${sorted.map((t) => row(t, true)).join('')}</ul></div>`;
      return;
    }
    const groups = new Map();
    for (const t of shown) { if (!groups.has(t.path)) groups.set(t.path, []); groups.get(t.path).push(t); }
    $('#at-list').innerHTML = [...groups].map(([path, list]) => `<div class="at-note"><h5><button type="button" data-open="${esc(path)}">${esc(path.replace(/\.md$/i, ''))}</button></h5><ul>` +
      list.map((t) => row(t, false)).join('') + '</ul></div>').join('') +
      (at.tasks.length >= 5000 ? '<p class="note">Showing the first 5,000 tasks.</p>' : '');
  }
  $('#at-sort').addEventListener('change', (e) => { store.set('aboutTaskSort', e.target.value); renderAboutTasks(); });
  $('#at-chips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-f]');
    if (!b) return;
    at.filter = b.dataset.f;
    store.set('aboutTaskFilter', at.filter);
    renderAboutTasks();
  });
  $('#at-search').addEventListener('input', debounce((e) => { at.q = e.target.value.trim(); renderAboutTasks(); }, 150));
  $('#at-list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-open]');
    if (!b) return;
    setDlg.close();
    open(b.dataset.open, b.dataset.line != null ? { line: Number(b.dataset.line) } : {});
  });

  setDlg.querySelectorAll('.set-nav [data-sec]').forEach((b) => (b.onclick = () => showSection(b.dataset.sec)));
  // Settings → Backup: plain download links (the server streams the zip); history only when asked for.
  $('#backup-history').addEventListener('change', (e) => { $('#backup-server').href = '/api/backup/server' + (e.target.checked ? '?history=1' : ''); });
  // On a phone the sections are a drawer (CSS, max-width 760px): the hamburger opens it; picking a
  // section or one of its headings, tapping outside, or Esc closes it.

  return { at, AT_ICON, AT_LABEL, loadAbout, loadAboutTasks };
}
