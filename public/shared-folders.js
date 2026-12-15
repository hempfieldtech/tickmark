// Shared folders (Settings → Features): "Shared with me" under the file tree, and the dialog a folder's
// owner shares it from. A note someone shared is at ".shared/<share id>/<path in the folder>": the
// server knows whose note that is and checks every request (server/folder-shares.js). Here those notes
// stay out of S.files, so the Calendar, Habits, boards and [[links]] of your own notes never mix with
// them.
// app.js calls the init function once with what this needs from the app (the `ctx` names below are its
// whole interface) and gets back what the app uses of it.

const PATH = /^\.shared\/([A-Za-z0-9_-]{22})\/([^]+)$/;
export const isShared = (p) => typeof p === 'string' && p.startsWith('.shared/');

export function initSharedFolders(ctx) {
  const { $, api, ask, atPointer, basename, CHEV, closeNote, closeOnBackdrop, cmp, confirmDlg, dirname, el, enc, esc, feat, loadTree, open, openTab, pendingKey, S, showMenu, store, tabsActive, toast, trashPath } = ctx;
  const on = () => S.me?.mode === 'multi' && S.config?.features?.folderShare === true && feat('folderShare');

  // ---------------------------------------------------------------- what's shared
  S.shared = null; // { people, outgoing, incoming }, once loaded
  const incoming = () => S.shared?.incoming || [];
  /** The shared folder a note is in ({ id, name, owner, edit, syncs, itemTags, … }), or null. */
  const folderOf = (p) => { const m = PATH.exec(p || ''); return m ? incoming().find((x) => x.id === m[1]) || null : null; };
  const canEdit = (p) => !isShared(p) || folderOf(p)?.edit === true;
  const files = (p) => folderOf(p)?.files || [];
  const known = (p) => !S.shared || files(p).some((f) => f.path === p);
  /** Where a shared note is, in words: "alex › Projects › Notes". */
  function where(p) {
    const s = folderOf(p), sub = dirname(PATH.exec(p)?.[2] || '');
    return s ? [s.owner, s.name, ...(sub ? sub.split('/') : [])].join(' / ') + ' /' : '';
  }
  /** Files in a shared note come from its owner, through the share. */
  const fileUrls = (html, p) => {
    const m = PATH.exec(p || '');
    return m ? html.replace(/(\s(?:src|href)=")\/attachments\//g, `$1/api/folder-shares/${m[1]}/attachments/`) : html;
  };

  let seq = 0;
  async function loadShared() {
    const n = ++seq;
    if (!on()) { S.shared = { people: [], outgoing: [], incoming: [] }; render(); leaveLost(); return; }
    let r;
    try { r = await api('GET', '/api/folder-shares'); } catch { return; } // offline: what was shown stays
    if (n !== seq) return;
    const had = S.mode === 'note' ? folderOf(S.path)?.edit : null;
    S.shared = r;
    render();
    markShared();
    if (dlg.open) renderDlg();
    if (!(await leaveLost()) && S.mode === 'note' && isShared(S.path) && had != null && had !== canEdit(S.path)) {
      const text = el.editor.value;
      if (!canEdit(S.path) && text !== S.base) { el.editor.value = S.base; S.clean = null; await rescue(S.path, text); }
      toast(canEdit(S.path) ? 'You can edit this folder now' : `${folderOf(S.path).owner} made this folder read-only for you`);
      ctx.refreshNote();
    }
  }
  let timer = 0;
  const schedule = () => { clearTimeout(timer); timer = setTimeout(loadShared, 150); };

  /** Text that can't go to a shared note any more is kept as a note of your own, not lost. */
  async function rescue(p, text) {
    const base = `${basename(p)} (my unsaved copy)`;
    for (let i = 1; i < 100; i++) {
      const to = `${base}${i > 1 ? ` ${i}` : ''}.md`;
      try { await api('POST', '/api/file', { path: to, content: text }); } catch (e) { if (e.status === 409) continue; toast(`Couldn't keep your changes: ${e.message}`); return false; }
      await loadTree();
      toast(`Your unsaved changes are kept in your own notes as “${basename(to)}”`);
      return true;
    }
    return false;
  }
  /** The open note isn't shared with you any more (or was moved or deleted): close it. True if it was. */
  async function leaveLost() {
    if (S.mode !== 'note' || !isShared(S.path) || known(S.path)) return false;
    const p = S.path, text = el.editor.value, changed = text !== S.base;
    store.del(pendingKey(p));
    el.editor.value = S.base; S.clean = null; // nothing left to save there
    if (changed && !(await rescue(p, text))) { el.editor.value = text; return false; }
    await closeNote();
    toast(`“${basename(p)}” is no longer shared with you, or was moved or deleted`);
    return true;
  }

  // ---------------------------------------------------------------- the "Shared with me" part of the sidebar
  const box = document.createElement('div');
  box.id = 'shared-tree';
  box.hidden = true;
  el.tree.after(box);
  const open_ = new Set(store.get('openShared', []));
  const FILE = '<svg viewBox="0 0 24 24" style="width:15px;height:15px;color:var(--muted)"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';
  const PEOPLE = '<svg class="t-people" viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.4-3.2 2.6-5 5.5-5s5.1 1.8 5.5 5"/><path d="M15.5 5.2a3 3 0 0 1 0 5.600M17 14.2c2 .5 3.3 2.2 3.6 4.8"/></svg>';
  const MORE = '<button type="button" class="icon-btn t-more" aria-label="Actions"><svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/></svg></button>';
  function render() {
    const list = incoming();
    box.hidden = !on() || !list.length;
    if (box.hidden) { box.innerHTML = ''; return; }
    const kids = (s, dir) => {
      const inDir = (p) => dirname(p) === dir;
      return s.folders.filter(inDir).sort(cmp).map((f) => folder(s, f, f.split('/').pop())).join('')
        + s.files.filter((f) => inDir(f.path)).sort((a, b) => cmp(a.path, b.path)).map((f) => `<div class="t-row file${S.mode === 'note' && f.path === S.path ? ' active' : ''}" data-path="${esc(f.path)}">${FILE}<span class="name">${esc(basename(f.path))}</span>${MORE}</div>`).join('');
    };
    const folder = (s, p, name, top = false) => {
      const isOpen = open_.has(p);
      return `<div class="t-row folder${isOpen ? ' open' : ''}" data-folder="${esc(p)}"${top ? ` data-share="${s.id}" title="${esc(`${s.owner} shared this with you${s.edit ? '' : ' to read'}`)}"` : ''}>${CHEV}<span class="name">${esc(name)}</span>`
        + `${top ? `<span class="t-from">${esc(s.owner)}${s.edit ? '' : ' · read-only'}</span>` : ''}${MORE}</div>`
        + (isOpen ? `<div class="t-children">${kids(s, p) || '<p class="note" style="padding:4px 8px">Nothing in here.</p>'}</div>` : '');
    };
    box.innerHTML = `<div class="shared-head">${PEOPLE}<span>Shared with me</span></div>` + list.map((s) => folder(s, `.shared/${s.id}`, s.name, true)).join('');
  }
  box.addEventListener('click', (e) => {
    const row = e.target.closest('.t-row');
    if (!row) return;
    const more = e.target.closest('.t-more');
    if (more) { e.stopPropagation(); return menu(row, more); }
    const f = row.dataset.folder;
    if (f == null) return void open(row.dataset.path);
    open_.has(f) ? open_.delete(f) : open_.add(f);
    store.set('openShared', [...open_]);
    render();
  });
  box.addEventListener('contextmenu', (e) => { const row = e.target.closest('.t-row'); if (row) { e.preventDefault(); menu(row, atPointer(e)); } });
  function menu(row, anchor) {
    const p = row.dataset.folder ?? row.dataset.path, s = row.dataset.share ? incoming().find((x) => x.id === row.dataset.share) : folderOf(p);
    if (!s) return;
    const isFolder = row.dataset.folder != null;
    showMenu(anchor, [
      ...(isFolder ? [] : [{ label: 'Open', run: () => open(p) }, ...(tabsActive() ? [{ label: 'Open in new tab', run: () => openTab(p) }] : [])]),
      ...(isFolder && s.edit ? [{ label: 'New note here', run: () => newShared(p) }] : []),
      ...(!isFolder && s.edit ? [{ label: 'Rename…', run: () => ctx.renamePath(p, false) }, { label: `Move to ${s.owner}'s trash`, danger: true, run: () => trashPath(p, false) }] : []),
      ...(row.dataset.share ? [{ label: 'Leave this folder…', danger: true, run: () => leave(s) }] : []),
      ...(isFolder && !s.edit && !row.dataset.share ? [{ label: 'Read-only', run: () => {} }] : []),
    ]);
  }
  async function leave(s) {
    if (!(await confirmDlg(`Leave “${s.name}”? You won't see ${s.owner}'s folder any more; ${s.owner} keeps it and would have to share it again.`, { ok: 'Leave', danger: true }))) return;
    try { await api('DELETE', `/api/folder-shares?id=${enc(s.id)}`); await loadShared(); } catch (e) { toast(e.message); }
  }
  /** A new note in a shared folder (made in the owner's vault, so only while the server answers). */
  async function newShared(dir, name) {
    const s = folderOf(dir + '/x');
    if (!s) return;
    if (!s.edit) return toast(`${s.owner} shared “${s.name}” with you to read, not to change`);
    name = name ?? await ask(`New note in ${s.owner}'s “${s.name}”`, 'Untitled');
    if (!name) return;
    const p = `${dir}/${name.replace(/\.md$/i, '')}.md`;
    try {
      await api('POST', '/api/file', { path: p, content: '' });
      for (let d = dir; d !== '.shared' && d; d = dirname(d)) open_.add(d);
      store.set('openShared', [...open_]);
      await loadShared();
      await open(p);
    } catch (e) { toast(e.message); }
  }

  // ---------------------------------------------------------------- your folders, shared with others
  /** A small mark on the folders you share. */
  function markShared() {
    el.tree.querySelectorAll('.t-people').forEach((x) => x.remove());
    for (const p of new Set((S.shared?.outgoing || []).map((x) => x.path))) {
      const name = el.tree.querySelector(`.t-row.folder[data-folder="${CSS.escape(p)}"] > .name`);
      name?.insertAdjacentHTML('afterend', PEOPLE);
    }
  }
  const dlg = document.createElement('dialog');
  dlg.id = 'dlg-folder-share';
  dlg.className = 'dlg small share-dlg';
  dlg.setAttribute('aria-labelledby', 'fs-title');
  dlg.innerHTML = `<header class="set-head"><h3 id="fs-title"></h3><button type="button" class="icon-btn" data-x aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></header>
    <div class="set-body"><p class="note" id="fs-what"></p><ul class="users" id="fs-list"></ul>
    <div class="row" id="fs-add"><select id="fs-who" aria-label="Who to share with"></select><select id="fs-edit" aria-label="What they can do"><option value="1">Can edit</option><option value="">Can read</option></select><button type="button" class="btn primary" id="fs-go">Share</button></div>
    <p class="note" id="fs-none">There's nobody to share with yet. People show here once they turn on Shared folders themselves (Settings → Features).</p></div>`;
  document.body.append(dlg);
  dlg.querySelector('[data-x]').onclick = () => dlg.close();
  closeOnBackdrop(dlg);
  let folder = '';
  function renderDlg() {
    const name = folder.split('/').pop(), mine = (S.shared?.outgoing || []).filter((x) => x.path === folder);
    $('#fs-title').textContent = `Share “${name}” with someone here`;
    $('#fs-what').textContent = 'They see every note in this folder, also ones you add later, and nothing else of yours. There is one copy, yours: its tasks sync with your task list only, and what they delete goes to your trash. Someone who can edit can also add, rename and delete notes in it.';
    $('#fs-list').innerHTML = mine.map((x) => `<li data-id="${x.id}"><span class="who"><b>${esc(x.to)}</b>${x.paused ? ' <span class="badge pending">paused: they switched Shared folders off</span>' : ''}</span>`
      + `<select data-act="edit" aria-label="What ${esc(x.to)} can do"><option value="1"${x.edit ? ' selected' : ''}>Can edit</option><option value=""${x.edit ? '' : ' selected'}>Can read</option></select><button type="button" class="btn danger" data-act="stop">Stop</button></li>`).join('');
    const left = (S.shared?.people || []).filter((n) => !mine.some((x) => x.to === n));
    $('#fs-who').innerHTML = left.map((n) => `<option>${esc(n)}</option>`).join('');
    $('#fs-add').hidden = !left.length;
    $('#fs-none').hidden = !!left.length || !!mine.length;
  }
  async function openFolderShare(p) {
    folder = p;
    await loadShared();
    renderDlg();
    if (!dlg.open) dlg.showModal();
  }
  const act = async (fn) => { try { await fn(); } catch (e) { toast(e.message); } await loadShared(); };
  dlg.querySelector('#fs-go').onclick = () => act(async () => {
    const to = $('#fs-who').value;
    await api('POST', '/api/folder-shares', { path: folder, to, edit: !!$('#fs-edit').value });
    toast(`Shared with ${to}`);
  });
  dlg.addEventListener('change', (e) => {
    if (e.target.dataset.act !== 'edit') return;
    act(() => api('PUT', '/api/folder-shares', { id: e.target.closest('li').dataset.id, edit: !!e.target.value }));
  });
  dlg.addEventListener('click', (e) => {
    const li = e.target.dataset.act === 'stop' && e.target.closest('li');
    if (li) act(async () => { await api('DELETE', `/api/folder-shares?id=${enc(li.dataset.id)}`); toast('No longer shared: they can\'t open it any more'); });
  });

  return { canEdit, fileUrls, files, folderOf, known, loadShared, markShared, newShared, openFolderShare, renderShared: render, rescue, scheduleShared: schedule, where };
}
