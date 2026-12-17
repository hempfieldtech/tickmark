// Public links: which notes and folders have one (the bottom bar), and Settings → Sharing: what you share
// with people here, your links, and (admins) everyone's links. Sharing itself is in share-dialog.js.
// app.js calls the init function once with what this needs from the app (the `ctx` names below are its
// whole interface) and gets back what the app uses of it.

export function initPublicLinks(ctx) {
  const { $, api, basename, confirmDlg, dirname, enc, esc, feat, isAdmin, openShare, S, SF, toast } = ctx;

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

  /** What you share with people here, one row per person. */
  async function loadPeopleShares() {
    const sf = SF(), box = $('#shares-people');
    box.hidden = !sf?.sharingOn();
    if (box.hidden) return;
    await sf.loadShared();
    const list = S.shared?.outgoing || [], ul = $('#shares-people-list');
    $('#shares-people-empty').hidden = !!list.length;
    ul.hidden = !list.length;
    ul.innerHTML = '';
    for (const x of list) {
      const folder = x.kind === 'folder', label = folder ? `📁 ${x.path}` : basename(x.path) + (dirname(x.path) ? ` (${dirname(x.path)})` : '');
      const li = document.createElement('li');
      li.innerHTML = `<span class="who"><b>${esc(label)}</b> with ${esc(x.to)}<span class="badge">${x.edit ? 'can edit' : 'read only'}</span>${x.paused ? '<span class="badge pending">paused: they switched sharing off</span>' : ''}</span>`
        + '<button type="button" class="btn" data-act="change">Change…</button><button type="button" class="btn danger" data-act="stop">Stop</button>';
      li.querySelector('[data-act="change"]').onclick = () => openShare(x.path, folder);
      li.querySelector('[data-act="stop"]').onclick = async () => {
        if (!(await confirmDlg(`Stop sharing “${label}” with ${x.to}?`, { ok: 'Stop sharing', danger: true }))) return;
        try { await sf.setAccess(x.path, x.to, ''); } catch (e) { toast(e.message); }
        loadPeopleShares();
      };
      ul.append(li);
    }
  }

  async function loadShares() {
    loadPeopleShares();
    $('#shares-public').hidden = !feat('publicLinks') && !isAdmin();
    if ($('#shares-public').hidden) return;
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

  // Changed from here (Change…): the lists follow when the dialog closes.
  $('#dlg-share').addEventListener('close', () => { if ($('#dlg-settings').open && S.settingsSection === 'shares') loadShares(); });

  return { loadShareIndex, loadShares, renderShareBadge };
}
