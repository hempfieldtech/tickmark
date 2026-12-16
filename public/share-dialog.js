// The Share dialog of a note or folder: the people who sign in here first ("Shared folders and notes"),
// then a public link for anyone ("Public links"). Each is a row with what they can do. Everything
// applies at once. Which part shows depends on the add-ons that are on (Settings → Features).
// app.js calls the init function once with what this needs from the app (the `ctx` names below are its
// whole interface) and gets back what the app uses of it.

export function initShareDialog(ctx) {
  const { $, api, basename, confirmDlg, enc, esc, feat, loadShareIndex, S, SF, toast } = ctx;
  const dlg = $('#dlg-share'), peopleBox = $('#share-people'), publicBox = $('#share-public'), access = $('#share-public-access');
  const st = { path: null, folder: false, share: null, blocker: '' };
  const it = () => (st.folder ? 'folder' : 'note');
  const ACCESS = [['', 'No access'], ['read', 'Can read'], ['edit', 'Can edit']];
  const options = (now, list = ACCESS) => list.map(([v, name]) => `<option value="${v}"${v === now ? ' selected' : ''}>${name}</option>`).join('');

  async function openShare(path, folder) {
    Object.assign(st, { path, folder: !!folder, share: null, blocker: '' });
    $('#share-title').textContent = `Share “${folder ? path.split('/').pop() : basename(path)}”`;
    renderPeople(); renderPublic();
    access.disabled = true; // until the server says whether there is a link
    if (!dlg.open) dlg.showModal();
    await Promise.all([SF()?.loadShared(), loadPublic()]);
  }

  // ---------------------------------------------------------------- people here
  function renderPeople() {
    const sf = SF();
    peopleBox.hidden = !sf?.sharingOn();
    if (peopleBox.hidden) return;
    const list = sf.peopleOf(st.path);
    $('#share-people-list').innerHTML = list.map((p) => `<li data-to="${esc(p.name)}"><span class="who"><b>${esc(p.name)}</b>`
      + `${p.paused ? ' <span class="badge pending">paused: they switched sharing off</span>' : ''}${p.via ? `<span class="note">through the folder “${esc(p.via)}”</span>` : ''}</span>`
      + (p.via ? `<span class="note">${p.access === 'edit' ? 'Can edit' : 'Can read'}</span>` : `<select aria-label="What ${esc(p.name)} can do">${options(p.access)}</select>`) + '</li>').join('');
    $('#share-people-list').hidden = !list.length;
    $('#share-people-none').hidden = !!list.length;
    $('#share-people-what').hidden = !list.length;
    $('#share-people-what').textContent = st.folder
      ? 'They see every note in this folder, also ones you add later, and nothing else of yours. Someone who can edit can also add, rename and delete notes in it. There is one copy, yours: its tasks sync with your task list only, and what they delete goes to your trash.'
      : 'They see this note and nothing else of yours. Only you can rename, move or delete it. There is one copy, yours: its tasks sync with your task list only.';
  }
  peopleBox.addEventListener('change', async (e) => {
    const li = e.target.closest('li[data-to]');
    if (!li) return;
    const to = li.dataset.to, want = e.target.value;
    e.target.disabled = true;
    try {
      await SF().setAccess(st.path, to, want);
      toast(!want ? `No longer shared with ${to}` : want === 'edit' ? `${to} can edit this ${it()}` : `${to} can read this ${it()}`);
    } catch (err) { toast(err.message); }
    renderPeople();
    peopleBox.querySelector(`li[data-to="${CSS.escape(to)}"] select`)?.focus();
  });

  // ---------------------------------------------------------------- anyone with the link
  async function loadPublic() {
    if (!feat('publicLinks')) return;
    const { path, folder } = st;
    let r;
    try { r = await api('GET', '/api/shares'); } catch (e) { toast(e.message); return; }
    if (path !== st.path || folder !== st.folder) return; // another note's dialog by now
    st.blocker = r.blocker || '';
    st.share = r.shares.find((x) => x.path === path && x.kind === it()) || null;
    access.disabled = false;
    renderPublic();
  }
  function renderPublic() {
    publicBox.hidden = !feat('publicLinks');
    const sh = st.share, collab = feat('collab'); // guests editing is live collaboration: without it every link is read-only
    $('#share-blocked').hidden = !st.blocker;
    $('#share-blocked').textContent = st.blocker;
    $('#share-public-row').hidden = !!st.blocker;
    access.innerHTML = options(!sh ? '' : sh.edit && collab ? 'edit' : 'read', ACCESS.filter(([v]) => v !== 'edit' || collab));
    $('#share-on').hidden = !sh || !!st.blocker;
    if (sh) { $('#share-url').value = sh.url; $('#share-open').href = sh.url; }
    $('#share-edit-off').hidden = collab || !sh;
    const edit = sh?.edit && collab;
    $('#share-what').hidden = !!st.blocker;
    const all = st.folder ? 'every note in this folder, including notes added later' : 'this note';
    $('#share-what').textContent = !sh ? `There is no link. With one, anyone who has it can open ${all}, without signing in.`
      : `Anyone with the link can read${edit ? ' and edit' : ''} ${all}. ${!edit ? 'They can\'t change anything or' : st.folder ? 'They can\'t create, rename or delete notes, or' : 'Their edits merge with yours as they type. They can\'t'} see your other notes.`;
  }
  async function copy(done = 'Link copied') {
    $('#share-url').select();
    try { await navigator.clipboard.writeText($('#share-url').value); toast(done); return true; } catch { return false; }
  }
  access.onchange = async () => {
    const want = access.value, had = st.share;
    access.disabled = true;
    try {
      if (!want) {
        if (!(await confirmDlg('Stop the public link? It stops working, and sharing again makes a new one.', { ok: 'Stop the link', danger: true }))) return;
        await api('DELETE', `/api/shares?token=${enc(had.token)}`);
        st.share = null;
        toast('The link no longer works');
      } else {
        if (!had) st.share = await api('POST', '/api/shares', { path: st.path });
        if (!!st.share.edit !== (want === 'edit')) st.share = await api('PUT', '/api/shares', { token: st.share.token, edit: want === 'edit' });
        renderPublic();
        if (had) toast(want === 'edit' ? 'People with the link can now edit' : 'The link is read-only now');
        else if (!(await copy('Link created and copied'))) toast('Link created');
      }
      loadShareIndex();
    } catch (e) { toast(e.message); } finally { access.disabled = false; renderPublic(); }
  };
  $('#btn-share-copy').onclick = async () => { if (!(await copy())) { document.execCommand('copy'); toast('Link copied'); } };

  return { openShare, renderSharePeople: () => { if (dlg.open) renderPeople(); } };
}
