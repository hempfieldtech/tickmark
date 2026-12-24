// Signing in and accounts: your account and the user list (multi-user mode), turning sign-in on
// (single-user mode), single sign-on setup (admins) and the sign-in form itself.
// app.js calls the init function once with what this needs from the app (the `ctx` names below are its
// whole interface) and gets back what the app uses of it.

import { avatarHTML, nameHTML } from './people.js';
import { viewCache } from './view-cache.js';

export function initAccounts(ctx) {
  const { $, api, applyLoginLook, ask, confirmDlg, enc, esc, flushSave, isAdmin, isLoginPreview, isMulti,
    openPicker, reloadFor, S, showMenu, store, toast } = ctx;

  // ---------------------------------------------------------------- your account & users (multi-user mode)
  function renderMe() {
    const multi = isMulti();
    $('#setup-admin').hidden = multi;
    $('#users-admin').hidden = !isAdmin();
    if (!multi) return;
    const u = S.me.user;
    $('#me-name').textContent = u.name;
    $('#me-badges').innerHTML = (u.admin ? '<span class="badge">admin</span>' : '') + (u.sso ? '<span class="badge">SSO</span>' : '');
    $('#me-name2').textContent = u.name;
    // Someone who only signs in through the provider has no password to change here.
    $('#me-password').hidden = !S.me.localLogin || !u.hasPassword;
    $('#me-password-title').textContent = u.hasPassword ? 'Change password' : 'Set a password';
    $('#me-current-wrap').hidden = !u.hasPassword;
    $('#me-current').value = $('#me-new').value = '';
    $('#btn-change-password').textContent = u.hasPassword ? 'Change' : 'Set password';
    $('#new-user-password').placeholder = S.me.sso ? 'optional with SSO' : '';
    $('#users-note').textContent = 'Each user gets their own notes and CalDAV accounts.' +
      (S.me.sso ? ' People who sign in with SSO get an account automatically, unless the server is set up otherwise.' : '');
  }

  // ---- your profile: how others here see you (server/profiles.js)
  let prof = null;
  function renderProfile(r) {
    prof = r;
    Object.assign(S.me.user, { displayName: r.displayName, email: r.email, avatar: r.avatar });
    store.set('me', S.me);
    $('#me-avatar').innerHTML = avatarHTML(S.me.user.name, r);
    $('#btn-avatar-remove').hidden = !r.own.avatar;
    $('#me-display').value = r.own.displayName;
    $('#me-display').placeholder = r.idp?.name || S.me.user.name;
    $('#me-email').value = r.own.email;
    $('#me-email-row').hidden = !!r.idp?.email;
    const rows = [['Name', r.idp?.name], ['User name at the provider', r.idp?.username], ['Email', r.idp?.email]].filter(([, v]) => v);
    $('#me-idp').hidden = !rows.length;
    $('#me-idp-fields').innerHTML = rows.map(([k, v]) => `<label>${esc(k)} <input readonly value="${esc(v)}"></label>`).join('');
  }
  async function loadProfile() {
    if (!isMulti()) return;
    try { renderProfile(await api('GET', '/api/account/profile')); } catch (e) { toast(e.message); }
  }
  async function saveProfile(patch, done) {
    try { renderProfile(await api('PUT', '/api/account/profile', patch)); toast(done); } catch (e) { toast(e.message); }
  }
  $('#me-profile').addEventListener('submit', (e) => {
    e.preventDefault();
    saveProfile({ displayName: $('#me-display').value, ...(prof?.idp?.email ? {} : { email: $('#me-email').value }) }, 'Profile saved');
  });
  $('#btn-avatar').onclick = () => $('#avatar-file').click();
  $('#btn-avatar-remove').onclick = () => saveProfile({ avatar: null }, 'Picture removed');
  $('#avatar-file').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    // The middle square at 256 × 256, so a phone photo stays small (and leaves its location data behind).
    let url;
    try {
      const img = await createImageBitmap(file), side = Math.min(img.width, img.height), c = document.createElement('canvas');
      c.width = c.height = 256;
      c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 256, 256);
      url = c.toDataURL('image/png');
    } catch { return toast('That picture can\'t be read: use a PNG, JPEG, WebP or GIF'); }
    saveProfile({ avatar: url }, 'Picture saved');
  };

  async function signOut() {
    if (!(await confirmDlg('Sign out of Tickmark on this device?', { ok: 'Sign out' }))) return;
    await flushSave();
    try { await api('POST', '/api/auth/logout'); } catch {}
    await clearApiCache();
    viewCache(store).clear(); // the Calendar's and Habits' copies of this person's tasks
    location.replace('/');
  }
  $('#btn-logout').onclick = () => signOut();

  $('#btn-change-password').onclick = async () => {
    const pw = $('#me-new').value;
    if (pw.length < 8) return toast('Use at least 8 characters');
    try {
      await api('PUT', '/api/account/password', { current: $('#me-current').value, password: pw });
      S.me.user.hasPassword = true;
      renderMe();
      toast('Password changed. Other devices were signed out.');
    } catch (e) { toast(e.message); }
  };

  async function loadUsers() {
    if (!S.me?.user?.admin) return;
    const ul = $('#users-list');
    let list;
    try { list = await api('GET', '/api/users'); } catch (e) { ul.innerHTML = `<li class="note err">${esc(e.message)}</li>`; return; }
    ul.innerHTML = '';
    for (const u of list) {
      const li = document.createElement('li');
      li.innerHTML = `${avatarHTML(u.name, u)}<span class="who">${nameHTML(u.name, u)}${u.admin ? '<span class="badge">admin</span>' : ''}` +
        `${u.sso ? `<span class="badge">SSO</span>` : ''}` +
        `${u.ssoPending ? `<span class="badge pending" title="Will be paired with the SSO account ${esc(u.ssoPending)} when it first signs in">SSO: ${esc(u.ssoPending)}?</span>` : ''}` +
        `${u.email || (u.sso && u.ssoLabel) ? ` <span class="note">${esc(u.email || u.ssoLabel)}</span>` : ''}` +
        `${!u.hasPassword && !u.sso ? ' <span class="note">(no password)</span>' : ''}</span>` +
        `<button type="button" class="icon-btn" aria-label="Actions for ${esc(u.name)}"><svg viewBox="0 0 24 24"><circle cx="12" cy="5" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="12" cy="19" r="1.4"/></svg></button>`;
      const self = u.name === S.me.user.name;
      li.querySelector('button').onclick = (e) => showMenu(e.currentTarget, [
        ...(self ? [] : [{ label: u.admin ? 'Remove admin rights' : 'Make admin', run: () => userAction('PUT', { name: u.name, admin: !u.admin }) }]),
        ...(S.me.localLogin ? [{ label: u.hasPassword ? 'Reset password…' : 'Set password…', run: async () => {
          const pw = await ask(`New password for ${u.name} (at least 8 characters)`);
          if (pw) userAction('PUT', { name: u.name, password: pw }, `${u.name}'s password was changed and their sessions signed out.`);
        } }] : []),
        ...(!u.sso && oidcOn() ? [{ label: u.ssoPending ? 'Change SSO pairing…' : 'Pair with SSO account…', run: () => pairSso(u, list) }] : []),
        ...(u.ssoPending ? [{ label: 'Cancel SSO pairing', run: () => userAction('PUT', { name: u.name, ssoPending: '' }) }] : []),
        ...(u.sso && !self ? [{ label: 'Unlink SSO identity', run: () => userAction('PUT', { name: u.name, unlinkSso: true }) }] : []),
        ...(self ? [] : [{ label: 'Remove user…', danger: true, run: async () => {
          if ((await confirmDlg(`Remove ${u.name}? They can no longer sign in. Their notes and settings stay on the server's disk.`, { ok: 'Remove', danger: true }))) userAction('DELETE', { name: u.name });
        } }]),
      ]);
      ul.append(li);
    }
  }
  /**
   * Pair a user who signs in with a password (or not at all yet) with an SSO account: one another user
   * already signs in with (an account SSO created by itself, say), or one that hasn't signed in yet.
   */
  async function pairSso(u, list) {
    const others = list.filter((x) => x.sso && x.name !== u.name);
    const items = [
      ...others.map((x) => ({ label: `${x.name}'s SSO account`, detail: x.ssoLabel || '', run: async () => {
        if (!(await confirmDlg(`Pair ${u.name} with the SSO account ${x.name} signs in with${x.ssoLabel ? ` (${x.ssoLabel})` : ''}?\n\n` +
          `From then on that SSO sign-in opens ${u.name}'s notes. ${x.name} is signed out and ${x.hasPassword ? 'can still sign in with a password' : "can't sign in any more (remove it if you don't need its notes)"}.`, { ok: 'Pair' }))) return;
        userAction('PUT', { name: u.name, pairWith: x.name }, `${u.name} now signs in with that SSO account.`);
      } })),
      { label: 'An SSO account that hasn’t signed in yet…', detail: 'by username or email', run: async () => {
        const v = await ask(`SSO username or email to pair with ${u.name} (on its first sign-in)`, u.ssoPending || '');
        if (v != null && v.trim()) userAction('PUT', { name: u.name, ssoPending: v.trim() }, `The next SSO sign-in as ${v.trim()} opens ${u.name}'s notes.`);
      } },
    ];
    openPicker((q) => items.filter((it) => !q || (it.label + ' ' + it.detail).toLowerCase().includes(q.toLowerCase())), `Pair ${u.name} with…`);
  }
  const oidcOn = () => !!S.me?.sso;
  async function userAction(method, body, done) {
    try {
      if (method === 'DELETE') await api('DELETE', `/api/users?name=${enc(body.name)}`);
      else await api(method, '/api/users', body);
      if (done) toast(done);
      loadUsers();
    } catch (e) { toast(e.message); }
  }
  $('#btn-add-user').onclick = async () => {
    const name = $('#new-user-name').value.trim(), password = $('#new-user-password').value;
    if (!name) return $('#new-user-name').focus();
    try {
      await api('POST', '/api/users', { name, password: password || undefined, admin: $('#new-user-admin').checked });
      $('#new-user-name').value = $('#new-user-password').value = '';
      $('#new-user-admin').checked = false;
      toast(`Added ${name.toLowerCase()}`);
      loadUsers();
    } catch (e) { toast(e.message); }
  };

  // ---------------------------------------------------------------- turning sign-in on (single-user mode)
  $('#btn-setup-admin').onclick = async () => {
    const name = $('#setup-name').value.trim(), pw = $('#setup-password').value;
    if (!name) return $('#setup-name').focus();
    if (pw.length < 8) return toast('Use at least 8 characters for the password');
    if (pw !== $('#setup-password2').value) return toast("The passwords don't match");
    if (!(await confirmDlg(`Turn on sign-in with “${name.toLowerCase()}” as admin? Everyone, including you, will need to sign in from now on, starting right after this.`, { ok: 'Turn on sign-in' }))) return;
    await flushSave();
    try {
      const { user } = await api('POST', '/api/setup/admin', { name, password: pw });
      // Start over at the sign-in screen, as everyone else will.
      try {
        sessionStorage.setItem('tickmark:notice', `Sign-in is on. Sign in as ${user.name} to continue.`);
        sessionStorage.setItem('tickmark:username', user.name);
      } catch {}
      await clearApiCache();
      location.replace('/');
    } catch (e) { toast(e.message); }
  };

  // ---------------------------------------------------------------- single sign-on (admins)
  const ssoForm = $('#sso-form');
  const ssoFields = () => [...ssoForm.querySelectorAll('[data-k]')];
  let ssoState = null;

  async function loadSso() {
    $('#sso-needs-admin').hidden = isMulti();
    $('#sso-body').hidden = $('#sso-foot').hidden = !isAdmin();
    if (!isAdmin()) return;
    try { ssoState = await api('GET', '/api/admin/sso'); } catch (e) { toast(e.message); return; }
    renderSso();
  }

  function renderSso() {
    const st = ssoState;
    const locked = new Set(st.locked);
    $('#sso-status').innerHTML = `<span class="dot${st.enabled ? ' on' : ''}"></span>` + (st.enabled
      ? `SSO is on, via <b>${esc(st.values.TICKMARK_OIDC_ISSUER)}</b>. ${st.encrypted ? 'CalDAV settings are stored encrypted with the client secret.' : 'No client secret, so CalDAV settings are not encrypted.'}`
      : 'SSO is off. Fill in your provider’s details and save to turn it on.');
    $('#sso-problem').hidden = !st.problem;
    $('#sso-problem').textContent = st.problem || '';
    $('#sso-redirect').value = st.redirectUri;
    // Set up in the environment: one banner, every field read-only (Copy and Test still work).
    const fromEnv = !!st.fromEnv;
    $('#sso-env-banner').hidden = !fromEnv;
    $('#sso-foot').hidden = fromEnv || !isAdmin();
    $('#btn-sso-off').hidden = !st.enabled || locked.has('TICKMARK_OIDC_ISSUER');
    for (const el of ssoFields()) {
      const k = el.dataset.k;
      const isLocked = locked.has(k);
      if (el.type === 'checkbox') {
        const v = st.values[k];
        el.checked = v ? /^(1|true|yes|on)$/i.test(v) : el.dataset.default === 'true';
      } else if (k === 'TICKMARK_OIDC_CLIENT_SECRET') {
        el.value = '';
        el.placeholder = st.secretSet ? '•••••• (unchanged)' : '';
      } else {
        el.value = st.values[k] || '';
      }
      if (k === 'TICKMARK_PUBLIC_URL') el.placeholder = st.suggestedPublicUrl;
      el.disabled = fromEnv || isLocked || (k === 'TICKMARK_OIDC_CLIENT_SECRET' && !st.masterKey);
    }
    $('#sso-locked-note').hidden = fromEnv || !locked.size;
    $('#sso-secret-note').textContent = fromEnv || locked.has('TICKMARK_OIDC_CLIENT_SECRET') ? ''
      : st.masterKey ? 'Stored encrypted in Tickmark’s database, with TICKMARK_SECRET_KEY from .env as the key. It also becomes the key for everyone’s CalDAV settings.'
      : 'To save a client secret here, first set TICKMARK_SECRET_KEY in .env (for example the output of: openssl rand -base64 32) and restart Tickmark.';
    $('#sso-test-msg').textContent = '';
  }

  $('#btn-copy-redirect').onclick = async () => {
    try { await navigator.clipboard.writeText($('#sso-redirect').value); toast('Redirect URI copied'); }
    catch { $('#sso-redirect').select(); }
  };

  $('#btn-sso-test').onclick = async () => {
    const msg = $('#sso-test-msg');
    msg.className = 'note';
    msg.textContent = 'Contacting the provider…';
    try {
      const r = await api('POST', '/api/admin/sso/test', { issuer: ssoForm.querySelector('[data-k="TICKMARK_OIDC_ISSUER"]').value });
      if (r.ok) {
        msg.textContent = `✓ Found the provider (${r.issuer}).` + (r.scopes?.includes('groups') ? ' It offers a “groups” scope; add it under Advanced if groups don’t come through.' : '');
      } else { msg.className = 'note err'; msg.textContent = r.error; }
    } catch (e) { msg.className = 'note err'; msg.textContent = e.message; }
  };

  async function saveSso(patch, done) {
    try {
      ssoState = await api('PUT', '/api/admin/sso', patch);
      renderSso();
      S.me = await api('GET', '/api/auth/me');
      store.set('me', S.me);
      renderMe();
      toast(done);
    } catch (e) { toast(e.message); }
  }

  ssoForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const patch = {};
    for (const el of ssoFields()) {
      if (el.disabled) continue;
      if (el.type === 'checkbox') patch[el.dataset.k] = el.checked ? 'true' : 'false';
      else if (el.dataset.k === 'TICKMARK_OIDC_CLIENT_SECRET') { if (el.value) patch[el.dataset.k] = el.value; }
      else patch[el.dataset.k] = el.value.trim();
    }
    if (!patch.TICKMARK_OIDC_ISSUER && !ssoState.enabled && !ssoState.locked.includes('TICKMARK_OIDC_ISSUER')) return toast('Enter the issuer URL');
    saveSso(patch, ssoState.enabled || patch.TICKMARK_OIDC_ISSUER ? 'SSO settings saved and applied' : 'Saved');
  });

  $('#btn-sso-off').onclick = async () => {
    if (!(await confirmDlg('Turn off single sign-on? People who only sign in with SSO won’t be able to get in until it’s back on. The client secret is kept, so encrypted settings stay readable.', { ok: 'Turn off', danger: true }))) return;
    saveSso({ TICKMARK_OIDC_ISSUER: '' }, 'SSO is off');
  };

  // ---------------------------------------------------------------- sign-in
  async function clearApiCache() {
    try {
      for (const k of await caches.keys()) {
        const c = await caches.open(k);
        for (const req of await c.keys()) if (new URL(req.url).pathname.startsWith('/api/')) await c.delete(req);
      }
    } catch {}
  }

  let loginWaiter = null;
  function showLogin(message = '', kind = 'err') {
    const me = S.me || {};
    // Someone else may sign in on this device: the last user's custom CSS doesn't style the sign-in page.
    window.tickmarkCss?.apply('');
    $('#login-local').hidden = me.localLogin === false;
    $('#login-sso').hidden = !me.sso;
    $('#login-sso').textContent = me.sso?.label || 'Sign in with SSO';
    $('#login-or').hidden = me.localLogin === false || !me.sso;
    $('#login-msg').textContent = message;
    $('#login-msg').className = `note ${kind}`;
    applyLoginLook(S.brand?.login);
    $('#login').hidden = false;
    if (me.localLogin !== false) setTimeout(() => $('#login-form').username.focus(), 50);
    return loginWaiter || (loginWaiter = new Promise((res) => { showLogin.done = res; }));
  }
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isLoginPreview()) return $('#login-msg').textContent = 'This is a preview: sign-in is off here.';
    const f = e.currentTarget;
    $('#login-msg').textContent = '';
    try {
      const { user } = await api('POST', '/api/auth/login', { username: f.username.value.trim(), password: f.password.value });
      f.password.value = '';
      // Signing in as someone else mid-session: start clean rather than mix two people's state.
      if (S.me?.user && S.me.user.name !== user.name) { await clearApiCache(); return location.replace('/'); }
      S.me = { ...S.me, user };
      // Session ended mid-use: reload so live updates reconnect and edits held on the device get saved.
      if (S.booted) return reloadFor('signed in again after the session ended');
      $('#login').hidden = true;
      loginWaiter = null;
      showLogin.done?.(user);
    } catch (err) { $('#login-msg').textContent = err.message; }
  });

  return { clearApiCache, loadProfile, loadSso, loadUsers, renderMe, showLogin, signOut };
}
