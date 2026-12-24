// Shared folders and notes (Settings → Features): "Shared with me" under the file tree, and who you share
// what with (the dialog is share-dialog.js). A note someone shared is at ".shared/<share id>/<path in the
// folder>" (or just its file name, when it's shared by itself): the
// server knows whose note that is and checks every request (server/folder-shares.js). Here those notes
// stay out of S.files, so the Calendar, Habits, boards and [[links]] of your own notes never mix with
// them.
// app.js calls the init function once with what this needs from the app (the `ctx` names below are its
// whole interface) and gets back what the app uses of it.

const PATH = /^\.shared\/([A-Za-z0-9_-]{22})\/([^]+)$/;
export const isShared = (p) => typeof p === 'string' && p.startsWith('.shared/');

export function initSharedFolders(ctx) {
  const { $, api, ask, atPointer, basename, CHEV, closeNote, cmp, confirmDlg, dirname, el, enc, esc, feat, loadTree, open, openTab, pendingKey, S, showMenu, store, tabsActive, toast, trashPath } = ctx;
  const on = () => S.me?.mode === 'multi' && S.config?.features?.folderShare === true && feat('folderShare');

  // ---------------------------------------------------------------- what's shared
  S.shared = null; // { people, outgoing, incoming }, once loaded
  const incoming = () => S.shared?.incoming || [];
  /** The shared folder a note is in ({ id, name, owner, edit, syncs, itemTags, … }), or null. */
  const folderOf = (p) => { const m = PATH.exec(p || ''); return m ? incoming().find((x) => x.id === m[1]) || null : null; };
  const what = (s) => (s.kind === 'note' ? 'note' : 'folder');
  /** Can you rename, move or delete it? Only inside a folder: a note shared by itself is its owner's to move. */
  const canMove = (p) => !isShared(p) || (canEdit(p) && folderOf(p).kind !== 'note');
  const canEdit = (p) => !isShared(p) || folderOf(p)?.edit === true;
  const files = (p) => folderOf(p)?.files || [];
  const known = (p) => !S.shared || files(p).some((f) => f.path === p);
  /** Where a shared note is, in words: "alex › Projects › Notes". */
  function where(p) {
    const s = folderOf(p), sub = dirname(PATH.exec(p)?.[2] || '');
    return s ? [s.owner, ...(s.kind === 'note' ? [] : [s.name]), ...(sub ? sub.split('/') : [])].join(' / ') + ' /' : '';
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
    ctx.renderSharePeople();
    if (!(await leaveLost()) && S.mode === 'note' && isShared(S.path) && had != null && had !== canEdit(S.path)) {
      const text = el.editor.value;
      if (!canEdit(S.path) && text !== S.base) {
        const p = S.path, base = S.base;
        el.editor.value = base; S.clean = null;
        if (!(await rescue(p, text))) keep(p, text, base);
      }
      toast(canEdit(S.path) ? `You can edit this ${what(folderOf(S.path))} now` : `${folderOf(S.path).owner} made this ${what(folderOf(S.path))} read-only for you`);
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
      try { await api('POST', '/api/file', { path: to, content: text }); } catch (e) { if (e.status === 409) continue; toast(`Couldn't copy your changes into your own notes yet (${e.message}). They're kept on this device and it tries again.`); return false; }
      await loadTree();
      toast(`Your unsaved changes are kept in your own notes as “${basename(to)}”`);
      return true;
    }
    return false;
  }
  /** Rescue failed (offline, say): keep the text queued on this device, where the next upload tries again. */
  function keep(p, text, baseContent) {
    store.set(pendingKey(p), { content: text, baseContent });
  }
  /** The open note isn't shared with you any more (or was moved or deleted): close it. True if it was. */
  async function leaveLost() {
    if (S.mode !== 'note' || !isShared(S.path) || known(S.path)) return false;
    const p = S.path, text = el.editor.value, changed = text !== S.base;
    const now = folderOf(p)?.kind === 'note' && files(p)[0]?.path; // the one note of its share: its owner renamed it
    const pend = store.get(pendingKey(p));
    store.del(pendingKey(p));
    el.editor.value = S.base; S.clean = null; // nothing left to save there
    if (changed && !(await rescue(p, text))) keep(p, text, pend ? pend.baseContent : S.base); // the next upload tries again
    await closeNote();
    if (now) { await open(now); return true; }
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
    const single = (s) => s.files.map((f) => `<div class="t-row file${S.mode === 'note' && f.path === S.path ? ' active' : ''}" data-path="${esc(f.path)}" data-share="${s.id}" title="${esc(`${s.owner} shared this with you${s.edit ? '' : ' to read'}`)}">${FILE}<span class="name">${esc(s.name)}</span><span class="t-from">${esc(s.owner)}${s.edit ? '' : ' · read-only'}</span>${MORE}</div>`).join('');
    box.innerHTML = `<div class="shared-head">${PEOPLE}<span>Shared with me</span></div>` + list.map((s) => (s.kind === 'note' ? single(s) : folder(s, `.shared/${s.id}`, s.name, true))).join('');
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
      ...(!isFolder && canMove(p) ? [{ label: 'Rename…', run: () => ctx.renamePath(p, false) }, { label: `Move to ${s.owner}'s trash`, danger: true, run: () => trashPath(p, false) }] : []),
      ...(row.dataset.share ? [{ label: `Leave this ${what(s)}…`, danger: true, run: () => leave(s) }] : []),
      ...(isFolder && !s.edit && !row.dataset.share ? [{ label: 'Read-only', run: () => {} }] : []),
    ]);
  }
  async function leave(s) {
    if (!(await confirmDlg(`Leave “${s.name}”? You won't see ${s.owner}'s ${what(s)} any more; ${s.owner} keeps it and would have to share it again.`, { ok: 'Leave', danger: true }))) return;
    try { await api('DELETE', `/api/folder-shares?id=${enc(s.id)}`); await loadShared(); } catch (e) { toast(e.message); }
  }
  /** A new note in a shared folder (made in the owner's vault, so only while the server answers). */
  async function newShared(dir, name) {
    const s = folderOf(dir + '/x');
    if (!s) return;
    if (!s.edit) return toast(`${s.owner} shared “${s.name}” with you to read, not to change`);
    if (s.kind === 'note') return toast(`${s.owner} shared only this note with you, so a new one can't go beside it`);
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

  // ---------------------------------------------------------------- yours, shared with others
  /** A small mark on the folders and notes you share. */
  function markShared() {
    el.tree.querySelectorAll('.t-people').forEach((x) => x.remove());
    for (const p of new Set((S.shared?.outgoing || []).map((x) => x.path))) {
      const name = el.tree.querySelector(`.t-row.folder[data-folder="${CSS.escape(p)}"] > .name, .t-row.file[data-path="${CSS.escape(p)}"] > .name`);
      name?.insertAdjacentHTML('afterend', PEOPLE);
    }
  }
  /** Everyone you can share `path` with, and what they can do: { name, access: '' | 'read' | 'edit', via, paused }. */
  function peopleOf(path) {
    const out = S.shared?.outgoing || [], rows = new Map();
    for (const name of S.shared?.people || []) rows.set(name, { name, access: '' });
    for (const x of out) {
      const via = x.kind === 'folder' && path.startsWith(x.path + '/') ? x.path : '';
      if (x.path === path || (via && !rows.get(x.to)?.access)) rows.set(x.to, { name: x.to, access: x.edit ? 'edit' : 'read', via, paused: x.paused });
    }
    for (const r of rows.values()) r.profile = S.shared?.profiles?.[r.name] || null;
    return [...rows.values()].sort((a, b) => cmp(a.name, b.name));
  }
  /** Give `to` access to a note or folder of yours ('read' or 'edit'), change it, or end it (''). */
  async function setAccess(path, to, access) {
    const now = (S.shared?.outgoing || []).find((x) => x.path === path && x.to === to);
    try {
      if (!access) { if (now) await api('DELETE', `/api/folder-shares?id=${enc(now.id)}`); }
      else if (now) await api('PUT', '/api/folder-shares', { id: now.id, edit: access === 'edit' });
      else await api('POST', '/api/folder-shares', { path, to, edit: access === 'edit' });
    } finally { await loadShared(); }
  }

  return { canEdit, canMove, fileUrls, files, folderOf, known, loadShared, markShared, newShared, peopleOf, renderShared: render, rescue, scheduleShared: schedule, setAccess, sharingOn: on, where };
}
