// Public links: share a note read-only or editable by link, list and edit your links, and (admins)
// everyone's links. Part of the "Public links" add-on (Settings → Features).
// app.js calls the init function once with what this needs from the app (the `ctx` names below are its
// whole interface) and gets back what the app uses of it.

export function initPublicLinks(ctx) {
  const { $, api, basename, confirmDlg, dirname, enc, esc, feat, isAdmin, S, toast } = ctx;

  // ---- public links
  /** Which notes and folders are shared (for the bottom bar's "Public link"). */
  async function loadShareIndex() {
    try { S.shares = (await api('GET', '/api/shares')).shares || []; } catch { return; }
    renderShareBadge();
  }
  const shareOf = (path) => (S.shares || []).find((x) => (x.kind === 'note' && x.path === path) || (x.kind === 'folder' && (path || '').startsWith(x.path + '/')));
  function renderShareBadge() {
    const b = $('#wc-share'), sh = S.mode === 'note' ? shareOf(S.path) : null;
    b.hidden = !sh;
    if (!sh) return;
    const folder = sh.kind === 'folder';
    b.innerHTML = `<svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>` +
      `Public link${sh.edit && feat('collab') ? ' · anyone can edit' : ''}${folder ? ` · via folder ${esc(sh.path.split('/').pop())}` : ''}`;
    b.title = `${folder ? `The folder “${sh.path}” is` : 'This note is'} shared: ${sh.url}`;
    b.onclick = () => openShare(sh.path, folder);
  }
  const shareDlg = $('#dlg-share');
  const shareState = { path: null, folder: false, share: null };
  async function openShare(path, folder) {
    Object.assign(shareState, { path, folder, share: null });
    const name = folder ? path.split('/').pop() : basename(path);
    $('#share-title').textContent = `Share “${name}”`;
    shareWhat();
    $('#share-off').hidden = $('#share-on').hidden = true;
    $('#share-blocked').hidden = true;
    if (!shareDlg.open) shareDlg.showModal();
    let r;
    try { r = await api('GET', '/api/shares'); } catch (e) { toast(e.message); return; }
    if (r.blocker) { $('#share-blocked').textContent = r.blocker; $('#share-blocked').hidden = false; return; }
    shareState.share = r.shares.find((x) => x.path === path && x.kind === (folder ? 'folder' : 'note')) || null;
    renderShare();
  }
  function shareWhat() {
    const edit = !!shareState.share?.edit && feat('collab'), folder = shareState.folder; // read-only without live collaboration
    $('#share-what').textContent = folder
      ? `Anyone with the link can read${edit ? ' and edit' : ''} every note in this folder, including notes added later. ${edit ? 'They can\'t create, rename or delete notes, or' : 'They can\'t change anything or'} see your other notes.`
      : `Anyone with the link can read${edit ? ' and edit' : ''} this note. ${edit ? 'Their edits merge with yours as they type. They can\'t' : 'They can\'t change it or'} see your other notes.`;
  }
  function renderShare() {
    const sh = shareState.share;
    $('#share-off').hidden = !!sh;
    $('#share-on').hidden = !sh;
    if (sh) { $('#share-url').value = sh.url; $('#share-open').href = sh.url; $('#share-edit').checked = !!sh.edit; }
    // Guests editing is live collaboration: without it the server serves every link read-only, so the box goes.
    const collab = feat('collab');
    $('#share-edit').closest('label').hidden = !collab;
    $('#share-edit-off').hidden = collab;
    shareWhat();
  }
  $('#share-edit').onchange = async (e) => {
    const want = e.target.checked;
    try {
      shareState.share = await api('PUT', '/api/shares', { token: shareState.share.token, edit: want });
      renderShare();
      loadShareIndex();
      toast(want ? 'People with the link can now edit' : 'The link is read-only again');
    } catch (err) { e.target.checked = !want; toast(err.message); }
  };
  $('#btn-share-create').onclick = async () => {
    try {
      shareState.share = await api('POST', '/api/shares', { path: shareState.path });
      renderShare();
      loadShareIndex();
      $('#share-url').select();
      try { await navigator.clipboard.writeText(shareState.share.url); toast('Link created and copied'); } catch { toast('Link created'); }
    } catch (e) { toast(e.message); }
  };
  $('#btn-share-copy').onclick = async () => {
    $('#share-url').select();
    try { await navigator.clipboard.writeText($('#share-url').value); toast('Link copied'); } catch { document.execCommand('copy'); toast('Link copied'); }
  };
  $('#btn-share-stop').onclick = async () => {
    if (!(await confirmDlg('Stop sharing? The link stops working, and sharing again makes a new one.', { ok: 'Stop sharing', danger: true }))) return;
    try { await api('DELETE', `/api/shares?token=${enc(shareState.share.token)}`); shareState.share = null; renderShare(); loadShareIndex(); toast('No longer shared'); } catch (e) { toast(e.message); }
  };

  /** One public link as a Settings row: what it shares, its URL, Copy and Stop. */
  function shareRow(sh, onStop) {
    const li = document.createElement('li');
    const label = sh.kind === 'folder' ? `📁 ${sh.path}` : basename(sh.path) + (dirname(sh.path) ? ` (${dirname(sh.path)})` : '');
    li.innerHTML = `<span class="who"><b>${esc(label)}</b>${sh.edit && feat('collab') ? '<span class="badge">can edit</span>' : ''}<span class="shares-list-url">${esc(sh.url)}</span></span>` +
      `<button type="button" class="btn" data-act="copy">Copy</button><button type="button" class="btn danger" data-act="stop">Stop</button>`;
    li.querySelector('[data-act="copy"]').onclick = async () => { try { await navigator.clipboard.writeText(sh.url); toast('Link copied'); } catch { toast(sh.url); } };
    li.querySelector('[data-act="stop"]').onclick = async () => {
      if (!(await confirmDlg(`Stop sharing “${label}”? The link stops working.`, { ok: 'Stop sharing', danger: true }))) return;
      try { await onStop(); } catch (e) { toast(e.message); }
    };
    return li;
  }

  async function loadShares() {
    const ul = $('#shares-list');
    let r;
    try { r = await api('GET', '/api/shares'); } catch (e) { ul.innerHTML = `<li class="note err">${esc(e.message)}</li>`; return; }
    $('#shares-blocked').hidden = !r.blocker;
    $('#shares-blocked').textContent = r.blocker || '';
    $('#shares-empty').hidden = !!r.blocker || r.shares.length > 0;
    ul.hidden = !r.shares.length;
    ul.innerHTML = '';
    for (const sh of r.shares) {
      ul.append(shareRow(sh, async () => { await api('DELETE', `/api/shares?token=${enc(sh.token)}`); loadShares(); loadShareIndex(); }));
    }
    loadAllShares(!!r.blocker);
  }

  /** Admins: every user's links, one list per user. */
  async function loadAllShares(blocked) {
    const box = $('#shares-all');
    box.hidden = !isAdmin() || blocked;
    if (box.hidden) return;
    const groups = $('#shares-all-groups');
    let r;
    try { r = await api('GET', '/api/shares/all'); } catch (e) { groups.innerHTML = `<p class="note err">${esc(e.message)}</p>`; return; }
    groups.innerHTML = '';
    $('#shares-all-empty').hidden = r.users.length > 0;
    for (const g of r.users) {
      const h = document.createElement('h5');
      h.className = 'shares-owner';
      h.textContent = g.owner === S.me.user.name ? `${g.owner} (you)` : g.owner;
      const ul = document.createElement('ul');
      ul.className = 'users';
      for (const sh of g.shares) {
        ul.append(shareRow(sh, async () => { await api('DELETE', `/api/shares/all?token=${enc(sh.token)}`); loadShares(); loadShareIndex(); }));
      }
      groups.append(h, ul);
    }
  }

  return { loadShareIndex, loadShares, openShare, renderShareBadge };
}
