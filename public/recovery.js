// Getting things back: each CalDAV account's sync history, Deleted tasks (tasks removed by sync or by
// hand, restorable for 30 days) and the Trash (deleted notes).
// app.js calls the init function once with what this needs from the app (the `ctx` names below are its
// whole interface) and gets back what the app uses of it.

export function initRecovery(ctx) {
  const { $, api, basename, confirmDlg, describeRecurrence, dirname, el, enc, esc, fmtSize, loadTree, open, openSettings, reloadIfClean, relTime, S, scheduleSync, setDlg, showMenu, syncConfigured, toast } = ctx;

  // ---------------------------------------------------------------- sync history (per account)
  const logDlg = $('#dlg-synclog');
  const PRIO = { 1: '🔺 high', 5: '🔼 medium', 9: '🔽 low' };
  function showValue(field, v) {
    if (v == null || v === '' || v === 0) return field === 'done' ? 'not done' : '—';
    if (field === 'done') return v ? 'done' : 'not done';
    if (field === 'priority') return PRIO[v] || String(v);
    if (field === 'repeats') return describeRecurrence(v);
    if (field === 'title') return `“${v}”`;
    return String(v);
  }
  async function openSyncLog(id, name) {
    logDlg.dataset.id = id;
    $('#synclog-title').textContent = `Sync history · ${name}`;
    $('#synclog-list').innerHTML = '<li class="note">Loading…</li>';
    if (!logDlg.open) logDlg.showModal();
    try { logDlg.runs = await api('GET', `/api/sync/history?account=${enc(id)}`); } catch (e) { $('#synclog-list').innerHTML = `<li class="note err">${esc(e.message)}</li>`; return; }
    renderSyncLog();
  }
  function renderSyncLog() {
    const only = $('#synclog-changes').checked;
    const changed = (r) => r.error || r.errors?.length || Object.values(r.counts || {}).some(Boolean);
    const runs = (logDlg.runs || []).filter((r) => !only || changed(r));
    const ul = $('#synclog-list');
    if (!runs.length) { ul.innerHTML = `<li class="note">${only ? 'No syncs changed anything lately.' : 'No syncs yet. They show up here from now on.'}</li>`; return; }
    ul.innerHTML = runs.map((r) => {
      const c = r.counts || {};
      const sent = (c.created || 0) + (c.pushed || 0) + (c.deletedRemote || 0), got = (c.pulled || 0) + (c.imported || 0) + (c.deletedLocal || 0);
      const summary = r.error ? esc(r.error) : sent || got || r.errors?.length
        ? [sent && `↑ ${sent} sent`, got && `↓ ${got} received`, r.errors?.length && `${r.errors.length} failed`].filter(Boolean).join(' · ')
        : 'No changes';
      const items = (r.items || []).map((it) => {
        const what = { created: 'new task', updated: 'changed', deleted: 'deleted', new: 'new task' }[it.kind] || it.kind;
        const ch = (it.changes || []).map((x) => `${esc(x.field)}: ${esc(showValue(x.field, x.from))} → ${esc(showValue(x.field, x.to))}`).join('; ');
        return `<li class="${it.dir}"><span class="arrow" title="${it.dir === 'sent' ? 'Sent to the server' : 'Received from the server'}">${it.dir === 'sent' ? '↑' : '↓'}</span>` +
          `<span><b>${esc(it.title || '(untitled)')}</b> <span class="meta">${esc(what)}${it.path ? ` · ${esc(basename(it.path))}` : ''}</span>${ch ? `<span class="chg">${ch}</span>` : ''}</span></li>`;
      }).join('') + (r.more ? `<li class="note">…and ${r.more} more</li>` : '') + (r.errors || []).map((e) => `<li class="err"><span class="arrow">!</span><span>${esc(e)}</span></li>`).join('');
      const d = new Date(r.at);
      return `<li class="run ${r.error ? 'bad' : changed(r) ? 'changed' : 'quiet'}"><details${items ? '' : ' class="no-items"'}><summary>` +
        `<span class="dot"></span><span class="when" title="${esc(d.toLocaleString())}">${esc(d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }))}</span>` +
        `<span class="sum">${summary}</span></summary>${items ? `<ul class="items">${items}</ul>` : ''}</details></li>`;
    }).join('');
  }
  $('#synclog-changes').onchange = renderSyncLog;

  // ---------------------------------------------------------------- deleted tasks
  const SOURCE = { notes: 'removed from your notes', remote: 'deleted in a task app', both: 'deleted in both places' };

  /** Tasks a sync put in Deleted tasks. Removing a tag deletes the todo but keeps the line, so it isn't counted. */
  const trashedCount = (r) => (r ? r.trashed ?? r.deletedLocal + r.deletedRemote : 0);
  /**
   * After any sync (this device's, another's, or the server's timer) that brought in new tasks or
   * deleted some, say so, with a way to look: open the note they arrived in, or Deleted tasks.
   */
  function noticeDeletions(st) {
    const r = st.lastResult;
    const gone = trashedCount(r), added = r?.imported || 0;
    if ((!gone && !added) || !st.lastRun || st.lastRun === S.deletionsNoticed) return;
    S.deletionsNoticed = st.lastRun;
    if (Date.now() - new Date(st.lastRun) > 60000) return; // an old result replayed on connect
    const notes = r.importedNotes || [];
    const parts = [], actions = [];
    if (added) {
      parts.push(`${added} new task${added === 1 ? '' : 's'}${notes.length === 1 ? ` in ${basename(notes[0])}` : ''}`);
      if (notes.length) actions.push({ label: gone ? 'Review new' : 'Review', run: () => openNewTasks(notes) });
    }
    if (gone) {
      parts.push(`${gone} synced task${gone === 1 ? ' was' : 's were'} deleted`);
      actions.push({ label: added ? 'Review deleted' : 'Review', run: () => openSettings('deleted') });
    }
    toast(parts.join(' · '), actions);
  }
  /** Open the note new tasks arrived in (a menu to pick one if they went to several). */
  function openNewTasks(notes) {
    if (notes.length === 1) return open(notes[0]);
    showMenu(el.sync, notes.map((p) => ({ label: basename(p), run: () => open(p) })));
  }

  const delDlg = $('#dlg-deleted');
  /** The Deleted tasks dialog: every note's, or (with `path`) just the tasks deleted from that note. */
  function openDeleted({ path = null } = {}) {
    S.deletedScope = path;
    loadDeleted();
    if (!delDlg.open) delDlg.showModal();
  }

  /** The Deleted tasks list, in its dialog ('dlg', which can be one note's) or in Settings ('set'). */
  const DEL_VIEWS = {
    dlg: { ul: '#deleted-list', empty: '#deleted-empty', btn: '#btn-empty-deleted' },
    set: { ul: '#set-deleted-list', empty: '#set-deleted-empty', btn: '#btn-set-empty-deleted' },
  };
  async function loadDeleted(view = 'dlg') {
    const v = DEL_VIEWS[view];
    const ul = $(v.ul);
    let list;
    try { list = await api('GET', '/api/deleted'); } catch (e) { ul.innerHTML = `<li class="note err">${esc(e.message)}</li>`; return; }
    const scope = view === 'dlg' ? S.deletedScope : null;
    if (scope) list = list.filter((d) => d.path === scope);
    if (view === 'dlg') {
      const scopeEl = $('#deleted-scope');
      scopeEl.hidden = !scope;
      if (scope) scopeEl.querySelector('b').textContent = basename(scope);
    }
    $(v.empty).textContent = scope ? 'Nothing deleted from this note recently.' : 'Nothing deleted recently.';
    $(v.empty).hidden = list.length > 0;
    $(v.btn).hidden = !list.length || !!scope;
    ul.hidden = !list.length;
    ul.innerHTML = '';
    for (const d of list) {
      const li = document.createElement('li');
      const account = d.accountName && S.config?.accounts?.length > 1 ? d.accountName : null;
      // Where it was: the note, and the heading it sat under, so similar tasks are easy to tell apart.
      // (A note's own title heading, like "# Work" in Work.md, adds nothing.)
      const section = d.section && d.section.toLowerCase() !== basename(d.path || '').toLowerCase() ? d.section : null;
      const where = d.path ? `<span class="where">${esc(basename(d.path))}${section ? ` <span class="sep">›</span> <span class="section">${esc(section)}</span>` : ''}</span>` : '';
      li.innerHTML = `<span class="what"><b class="${d.model.done ? 'done-title' : ''}">${esc(d.title || '(untitled)')}</b>` +
        (where ? `<span class="meta">${where}</span>` : '') +
        `<span class="meta">${esc(SOURCE[d.source] || 'deleted')} ${esc(relTime(d.deleted_at))}${account ? ' · ' + esc(account) : ''}</span></span>` +
        `<span class="acts"><button type="button" class="btn" data-act="restore">Restore</button>` +
        `<button type="button" class="icon-btn" data-act="forget" aria-label="Delete ${esc(d.title)} forever" title="Delete forever">` +
        `<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></span>`;
      li.querySelector('[data-act="restore"]').onclick = async (e) => {
        e.currentTarget.disabled = true;
        try {
          const r = await api('POST', '/api/deleted/restore', { id: d.id });
          const into = r.section && r.section.toLowerCase() !== basename(r.path).toLowerCase() ? ` › ${r.section}` : '';
          toast(`Restored “${d.title}” to ${basename(r.path)}${into}`, { label: 'Open', run: () => { delDlg.close(); if (setDlg.open) setDlg.close(); open(r.path); } });
          loadDeleted(view);
          if (r.path === S.path) reloadIfClean();
          if (syncConfigured()) scheduleSync(1500);
        } catch (err) { toast(err.message); e.currentTarget.disabled = false; }
      };
      li.querySelector('[data-act="forget"]').onclick = async () => {
        if (!(await confirmDlg(`Delete “${d.title}” forever? It can't be restored after this.`, { ok: 'Delete forever', danger: true }))) return;
        try { await api('DELETE', `/api/deleted?id=${d.id}`); loadDeleted(view); } catch (err) { toast(err.message); }
      };
      ul.append(li);
    }
  }
  $('#btn-deleted-all').onclick = () => { S.deletedScope = null; loadDeleted(); };
  for (const [view, v] of Object.entries(DEL_VIEWS)) {
    $(v.btn).onclick = async () => {
      if (!(await confirmDlg("Delete everything in Deleted tasks forever? None of it can be restored after this.", { ok: 'Delete all', danger: true }))) return;
      try { await api('DELETE', '/api/deleted?id=all'); loadDeleted(view); } catch (e) { toast(e.message); }
    };
  }

  // ---------------------------------------------------------------- trash (the sidebar's Trash button)
  const trashDlg = $('#dlg-trash');
  function openTrash() { loadTrash(); if (!trashDlg.open) trashDlg.showModal(); }

  $('#btn-trash').onclick = () => openTrash();
  /** How many things are in the trash, beside the sidebar's Trash button. */
  async function updateTrashCount() {
    try { const n = (await api('GET', '/api/trash')).length; $('#trash-count').textContent = n ? String(n) : ''; } catch {}
  }
  async function loadTrash() {
    const ul = $('#trash-list');
    let list;
    try { list = await api('GET', '/api/trash'); } catch (e) { ul.innerHTML = `<li class="note err">${esc(e.message)}</li>`; return; }
    $('#trash-count').textContent = list.length ? String(list.length) : '';
    $('#trash-empty').hidden = list.length > 0;
    $('#btn-trash-empty').hidden = !list.length;
    ul.hidden = !list.length;
    ul.innerHTML = '';
    for (const t of list) {
      const li = document.createElement('li');
      const name = t.folder ? t.path.split('/').pop() : basename(t.path);
      const where = dirname(t.path);
      li.innerHTML = `<span class="what"><b>${t.folder ? '📁 ' : ''}${esc(name)}</b>` +
        `<span class="meta">${where ? `from <span class="where">${esc(where)}</span> · ` : ''}deleted ${esc(relTime(t.deletedAt))} · ` +
        `${t.folder ? `${t.notes} note${t.notes === 1 ? '' : 's'}, ` : ''}${fmtSize(t.size)}</span></span>` +
        `<span class="acts"><button type="button" class="btn" data-act="restore">Restore</button>` +
        `<button type="button" class="icon-btn" data-act="forget" aria-label="Delete ${esc(name)} forever" title="Delete forever">` +
        `<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></span>`;
      li.querySelector('[data-act="restore"]').onclick = async () => {
        try {
          const r = await api('POST', '/api/trash/restore', { name: t.name });
          await loadTree();
          loadTrash();
          toast(`Restored ${t.folder ? 'folder' : ''} “${name}”${r.path !== t.path ? ` as ${r.path}` : ''}`,
            t.folder ? undefined : { label: 'Open', run: () => { trashDlg.close(); open(r.path); } });
        } catch (e) { toast(e.message); }
      };
      li.querySelector('[data-act="forget"]').onclick = async () => {
        if (!(await confirmDlg(`Delete “${name}” forever? It can't be restored after this.`, { ok: 'Delete forever', danger: true }))) return;
        try { await api('DELETE', `/api/trash?name=${enc(t.name)}`); loadTrash(); } catch (e) { toast(e.message); }
      };
      ul.append(li);
    }
  }
  $('#btn-trash-empty').onclick = async () => {
    if (!(await confirmDlg('Delete everything in the trash forever? None of it can be restored after this.', { ok: 'Empty trash', danger: true }))) return;
    try { await api('DELETE', '/api/trash?name=all'); loadTrash(); } catch (e) { toast(e.message); }
  };

  return { loadDeleted, noticeDeletions, openDeleted, openSyncLog, openTrash, trashedCount,
    updateTrashCount };
}
