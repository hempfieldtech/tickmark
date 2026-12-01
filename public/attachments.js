// Attachments lists: ⋯ → Attachments (the open note's files) and Settings → Attachments (files no
// note uses any more).
// app.js calls the init function once with what this needs from the app (the `ctx` names below are its
// whole interface) and gets back what the app uses of it.

export function initAttachments(ctx) {
  const { $, api, ask, basename, confirmDlg, copyText, enc, esc, fmtSize, open, pickAttachment, relTime, S,
    showMenu, toast } = ctx;

  // ---- attachments lists: ⋯ → Attachments (the open note's files) and Settings → Attachments (unused ones)
  let attachList = [];
  const ATT_VIEWS = {
    note: { ul: '#attach-list', filter: (a) => a.usedIn.includes(S.path) },
    set: { ul: '#att-list', filter: (a) => !a.usedIn.length },
  };
  async function loadAttachments(view = 'set') {
    const ul = $(ATT_VIEWS[view].ul);
    try { attachList = await api('GET', '/api/attachments'); } catch (e) { ul.innerHTML = `<li class="note err">${esc(e.message)}</li>`; return; }
    renderAttachments(view);
  }
  function renderAttachments(view = 'set') {
    const v = ATT_VIEWS[view];
    const ul = $(v.ul);
    const q = view === 'set' ? $('#att-filter').value.trim().toLowerCase() : '';
    const mine = attachList.filter(v.filter);
    const list = mine.filter((a) => !q || a.name.toLowerCase().includes(q));
    const size = fmtSize(mine.reduce((n, a) => n + a.size, 0));
    if (view === 'set') {
      $('#att-summary').textContent = attachList.length
        ? (mine.length ? `${mine.length} unused file${mine.length > 1 ? 's' : ''}, ${size}` : 'Every attachment is used in a note.') + ` (${attachList.length} in all)`
        : '';
      $('#btn-att-clean').disabled = !mine.length;
    } else {
      $('#attach-scope').textContent = mine.length ? `${mine.length} file${mine.length > 1 ? 's' : ''} in ${basename(S.path)}, ${size}.` : '';
    }
    ul.dataset.view = view;
    const others = (a) => a.usedIn.filter((p) => p !== S.path);
    ul.innerHTML = list.length ? list.map((a) => `<li data-name="${esc(a.name)}">` +
      `<a class="att-thumb" href="${esc(a.url)}" target="_blank" rel="noopener">${a.image ? `<img src="${esc(a.url)}" alt="" loading="lazy">` : `<span>${esc((a.name.split('.').pop() || '?').slice(0, 4).toUpperCase())}</span>`}</a>` +
      `<span class="att-info"><b>${esc(a.name)}</b><span class="note">${fmtSize(a.size)} · ${relTime(a.modified)}` +
      (view === 'set' ? ' · <span class="att-unused">not used</span>'
        : others(a).length ? ` · also in ${others(a).map((p) => `<a href="#" data-open="${esc(p)}">${esc(basename(p))}</a>`).join(', ')}` : '') + '</span></span>' +
      `<button type="button" class="icon-btn" data-act="menu" aria-label="Actions for ${esc(a.name)}"><svg viewBox="0 0 24 24"><circle cx="12" cy="5" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="12" cy="19" r="1.4"/></svg></button></li>`).join('')
      : `<li class="note">${view === 'set'
      ? (mine.length ? 'Nothing matches.' : 'No unused attachments.')
      : 'No attachments in this note yet. Paste or drop a file (a screenshot, a PDF) into it, or use Attach file below.'}</li>`;
  }
  function openAttachments() {
    if (S.mode !== 'note') return;
    $('#attach-title').textContent = `Attachments in ${basename(S.path)}`;
    $('#attach-list').innerHTML = '<li class="note">Loading…</li>';
    $('#attach-scope').textContent = '';
    const d = $('#dlg-attach');
    if (!d.open) d.showModal();
    loadAttachments('note');
  }
  $('#btn-attach-add').onclick = () => { $('#dlg-attach').close(); pickAttachment(); };
  $('#att-filter').addEventListener('input', () => renderAttachments('set'));
  function attachmentClick(e) {
    const ul = e.currentTarget, view = ul.dataset.view || 'set';
    const o = e.target.closest('[data-open]');
    if (o) { e.preventDefault(); ul.closest('dialog')?.close(); open(o.dataset.open); return; }
    const b = e.target.closest('[data-act="menu"]');
    if (!b) return;
    const a = attachList.find((x) => x.name === b.closest('li').dataset.name);
    showMenu(b, [
      { label: 'Copy link', run: () => copyText(`![${a.name.replace(/\.[^.]*$/, '')}](${a.url})`, 'Link copied: paste it into a note') },
      { label: 'Download', run: () => { const x = document.createElement('a'); x.href = a.url + '?download'; x.download = a.name; x.click(); } },
      { label: 'Open', run: () => window.open(a.url, '_blank', 'noopener') },
      { label: 'Rename…', run: async () => {
        const to = await ask('New name', a.name);
        if (!to || to === a.name) return;
        try {
          const r = await api('PUT', '/api/attachments', { from: a.name, to });
          toast(r.notes ? `Renamed; links in ${r.notes} note${r.notes > 1 ? 's' : ''} updated` : 'Renamed');
          loadAttachments(view); // notes that link to it are rewritten on the server, and an open one reloads
        } catch (err) { toast(err.message); }
      } },
      { label: 'Delete…', danger: true, run: async () => {
        if (!(await confirmDlg(`Delete ${a.name} for good?${a.usedIn.length ? `\n\nIt's still used in ${a.usedIn.length} note${a.usedIn.length > 1 ? 's' : ''} (${a.usedIn.map(basename).join(', ')}), which will show a broken link.` : ''}`, { ok: 'Delete', danger: true }))) return;
        try { await api('DELETE', `/api/attachments?name=${enc(a.name)}`); loadAttachments(view); } catch (err) { toast(err.message); }
      } },
    ]);
  }
  $('#att-list').addEventListener('click', attachmentClick);
  $('#attach-list').addEventListener('click', attachmentClick);
  $('#btn-att-clean').onclick = async () => {
    const unused = attachList.filter((a) => !a.usedIn.length);
    if (!unused.length || !(await confirmDlg(`Delete the ${unused.length} attachment${unused.length > 1 ? 's' : ''} no note uses (${fmtSize(unused.reduce((n, a) => n + a.size, 0))})? This can't be undone.`, { ok: 'Delete', danger: true }))) return;
    for (const a of unused) { try { await api('DELETE', `/api/attachments?name=${enc(a.name)}`); } catch (e) { toast(e.message); } }
    loadAttachments();
  };

  return { loadAttachments, openAttachments };
}
