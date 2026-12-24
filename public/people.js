// How people on this server are shown: their picture (or initial) and display name. The user name stays
// beside a display name wherever it matters who someone is: display names are free text.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** "Alex Smith" and, if that isn't the user name, the user name after it. */
export const nameHTML = (name, p) => (p?.displayName && p.displayName !== name ? `<b>${esc(p.displayName)}</b> <span class="note">${esc(name)}</span>` : `<b>${esc(name)}</b>`);
export const avatarHTML = (name, p) => `<span class="avatar" aria-hidden="true">${esc([...(p?.displayName || name || '?')][0].toUpperCase())}` +
  `${p?.avatar ? `<img src="${esc(p.avatar)}" alt="" referrerpolicy="no-referrer" loading="lazy">` : ''}</span>`;
// A picture that can't load (offline, gone from the provider) leaves the initial under it.
document.addEventListener('error', (e) => { if (e.target.matches?.('.avatar img')) e.target.remove(); }, true);
