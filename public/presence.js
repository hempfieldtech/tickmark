// Live collaboration, presence part: each tab tells the server which note it has open and where its
// cursor is; chips in the title bar show who else is in the note. On for notes people here can edit
// together, and with Live collaboration (Settings → Features) for public links too.
// app.js calls the init function once with what this needs from the app (the `ctx` names below are its
// whole interface) and gets back what the app uses of it.

export function initPresence(ctx) {
  const { $, api, debounce, el, enc, esc, feat, hue, lineCol, renderCursors, S } = ctx;

  // ---------------------------------------------------------------- live collaboration (presence)
  // Each tab says which note it has open (and the cursor's line). When others are on the same note,
  // edits save within a second and theirs merge in as they arrive; chips show who's there.
  const PID = Math.random().toString(36).slice(2) + Date.now().toString(36);
  S.presence = { people: [], publicViewers: {} };
  const othersHere = () => (S.mode === 'note' && S.collab ? S.presence.people.filter((p) => p.path === S.path && p.id !== PID) : []);
  const cursorAt = () => lineCol(el.editor);
  async function sendPresence() {
    const path = S.mode === 'note' ? S.path : null;
    const at = path ? cursorAt() : { line: null, col: null };
    if (path && path === sendPresence.path && at.line === sendPresence.line && at.col === sendPresence.col && Date.now() - sendPresence.at < 20000) return;
    Object.assign(sendPresence, { path, ...at, at: Date.now() });
    try {
      const r = await api('POST', '/api/presence', { id: PID, path, ...at });
      if (S.collab !== r.allowed) { S.collab = r.allowed; renderPresence(); }
    } catch {}
  }
  const slowPresence = debounce(sendPresence, 600), quickPresence = debounce(sendPresence, 150);
  // With someone else in the note, cursors move for them within a moment.
  // `again`: what's shared changed, so the server is asked again even if the cursor didn't move.
  const reportPresence = ({ again = false } = {}) => {
    if (again) sendPresence.at = 0;
    if (!feat('collab') && !feat('sharing')) { if (S.collab) { S.collab = false; renderPresence(); } return; }
    if (othersHere().length) quickPresence(); else slowPresence();
  };
  setInterval(() => { if (document.visibilityState === 'visible' && S.mode === 'note') reportPresence(); }, 25000);
  el.editor.addEventListener('keyup', () => reportPresence());
  el.editor.addEventListener('click', () => reportPresence());
  el.editor.addEventListener('input', () => reportPresence());
  addEventListener('pagehide', () => { fetch(`/api/presence?id=${enc(PID)}`, { method: 'DELETE', keepalive: true }).catch(() => {}); });
  function renderPresence() {
    const box = $('#presence');
    const others = othersHere();
    const watching = S.collab && S.mode === 'note' ? S.presence.publicViewers?.[S.path] || 0 : 0;
    box.innerHTML = others.map((p) => {
      const who = p.displayName && p.displayName !== p.name ? `${p.displayName} (${p.name})` : p.name || 'You';
      const label = `${who} · ${p.device}${p.line != null ? ` · line ${p.line + 1}` : ''}`;
      return `<span class="pchip" style="--h:${hue(p.id)}" title="${esc(label)}">${esc([...(p.displayName || p.name || p.device || '?')][0].toUpperCase())}</span>`;
    }).join('') + (watching ? `<span class="pchip watch" title="${watching} ${watching === 1 ? 'person is' : 'people are'} viewing through the public link">👁 ${watching}</span>` : '');
    box.title = others.length ? 'Also editing this note' : '';
    renderCursors();
  }

  return { othersHere, PID, renderPresence, reportPresence };
}
