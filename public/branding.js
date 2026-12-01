// Branding (admins): the server-wide name, logo and favicon, and the sign-in screen's look, previewed
// in Settings → Appearance as you change it.
// app.js calls the init function once with what this needs from the app (the `ctx` names below are its
// whole interface) and gets back what the app uses of it.

export function initBranding(ctx) {
  const { $, api, basename, confirmDlg, esc, form, isAdmin, isMulti, openSettings, S, setDlg, THEMES, toast } = ctx;

  // ---- branding: server-wide name, logo and favicon
  /** Show the server's branding everywhere it appears (the server also fills it into the page it sends). */
  /**
   * The sign-in screen's look (Settings → Appearance → Sign-in screen) on `box`: the real #login, or
   * the small preview in Settings. `look` = { theme, accent, bg, dim, message, image }.
   */
  function applyLoginLook(look = {}, box = $('#login')) {
    if (look.theme) box.dataset.theme = look.theme; else delete box.dataset.theme;
    box.style.setProperty('--login-accent', look.accent || '');
    if (look.accent) box.style.setProperty('--accent', look.accent); else box.style.removeProperty('--accent');
    const img = look.image ? `url("${String(look.image).replace(/["\\\n]/g, '')}")` : '';
    const shade = img && look.dim ? 'linear-gradient(rgba(0,0,0,.45), rgba(0,0,0,.45)), ' : '';
    box.style.background = img ? `${shade}${img} center / cover no-repeat, ${look.bg || 'var(--bg)'}` : look.bg || '';
    box.classList.toggle('has-picture', !!img);
    const msg = box.querySelector('.login-message, .ll-msg');
    if (msg) { msg.textContent = look.message || ''; msg.hidden = !look.message; }
  }

  function applyBranding(b) {
    if (!b) return;
    S.brand = b;
    if (!loginPreview) applyLoginLook(b.login);
    document.querySelectorAll('.brand-name').forEach((x) => (x.textContent = b.name));
    document.querySelectorAll('.brand img').forEach((x) => (x.src = b.logo));
    const fav = document.querySelector('link[rel="icon"]');
    if (fav && fav.getAttribute('href') !== b.favicon) { fav.removeAttribute('type'); fav.href = b.favicon; }
    document.title = S.mode === 'note' && S.path ? `${basename(S.path)} · ${b.name}` : b.name;
  }
  const brandDraft = {}; // kind → data: URL, or null to go back to the default
  const canBrand = () => !S.me?.demo && (!isMulti() || isAdmin());
  function renderBranding() {
    const b = S.brand || { name: 'Tickmark', logo: '/icons/icon.svg', favicon: '/icons/icon.svg' };
    for (const k of Object.keys(brandDraft)) delete brandDraft[k];
    $('#brand-name').value = b.customName ? b.name : '';
    const editable = canBrand();
    $('#branding-wrap').hidden = !editable; // only admins see (and change) branding
    $('#brand-admin-note').hidden = editable || !!S.me?.demo;
    for (const x of document.querySelectorAll('.brand-pane input, .brand-pane button')) x.disabled = !editable;
    renderBrandImages();
    $('#btn-brand-reset').disabled = !editable || !(b.customName || b.hasLogo || b.hasFavicon);
    $('#brand-state').textContent = '';
    renderLoginLook();
  }
  function renderBrandImages() {
    const b = S.brand || {};
    for (const card of document.querySelectorAll('.brand-img')) {
      const k = card.dataset.kind;
      const draft = brandDraft[k];
      const logo = brandDraft.logo !== undefined ? brandDraft.logo || '/icons/icon.svg' : b.logo || '/icons/icon.svg';
      card.querySelector('.brand-preview').src = draft !== undefined ? draft || (k === 'favicon' ? logo : '/icons/icon.svg')
        : k === 'favicon' ? (b.hasFavicon ? b.favicon : logo) : b.logo || '/icons/icon.svg';
      const custom = draft !== undefined ? !!draft : k === 'logo' ? !!b.hasLogo : !!b.hasFavicon;
      card.querySelector('[data-act="clear"]').disabled = !custom || !canBrand();
    }
  }
  for (const card of document.querySelectorAll('.brand-img')) {
    const input = card.querySelector('input[type=file]');
    card.querySelector('[data-act="pick"]').onclick = () => input.click();
    card.querySelector('[data-act="clear"]').onclick = () => { brandDraft[card.dataset.kind] = null; renderBrandImages(); };
    input.onchange = () => {
      const f = input.files[0];
      input.value = '';
      if (!f) return;
      if (f.size > 1024 * 1024) return toast('Images must be 1 MB or smaller');
      const r = new FileReader();
      r.onload = () => { brandDraft[card.dataset.kind] = r.result; renderBrandImages(); };
      r.readAsDataURL(f);
    };
  }
  $('#btn-brand-reset').onclick = async () => {
    if (!(await confirmDlg('Put back the Tickmark name, logo and favicon for everyone?', { ok: 'Reset', danger: true }))) return;
    try {
      applyBranding(await api('PUT', '/api/branding', { name: '', logo: null, favicon: null }));
      renderBranding();
      $('#brand-state').textContent = 'Back to the defaults';
    } catch (e) { toast(e.message); }
  };
  $('#btn-brand-save').onclick = async () => {
    try {
      const b = await api('PUT', '/api/branding', { name: $('#brand-name').value, ...brandDraft });
      applyBranding(b);
      renderBranding();
      $('#brand-state').textContent = 'Saved';
    } catch (e) { toast(e.message); }
  };

  // ---- Settings → Appearance → Sign-in screen (admins): changes show in the small preview as you
  // make them; Save puts them on the real sign-in screen, Full-screen preview shows that before saving.
  const llDraft = { look: null, image: undefined }; // image: data: URL, null (remove), undefined (unchanged)
  let loginPreview = false;
  /** True while Settings shows the sign-in screen preview (the sign-in form then only explains itself). */
  const isLoginPreview = () => loginPreview;
  function llLook() {
    const accentOn = $('#ll-accent-on').checked, bgOn = $('#ll-bg-on').checked;
    const saved = S.brand?.login || {};
    return {
      theme: $('#ll-theme').value || undefined,
      accent: accentOn ? $('#ll-accent').value : undefined,
      bg: bgOn ? $('#ll-bg').value : undefined,
      dim: $('#ll-dim').checked,
      message: $('#ll-message').value.trim(),
      image: llDraft.image !== undefined ? llDraft.image : saved.image || null,
    };
  }
  function renderLoginLook() {
    const wrap = $('#login-look-wrap');
    wrap.hidden = !canBrand() || S.me?.demo;
    if (wrap.hidden) return;
    $('#login-look-off').hidden = isMulti();
    const sel = $('#ll-theme');
    if (sel.options.length < 2) sel.insertAdjacentHTML('beforeend', THEMES.filter(([id]) => id !== 'system').map(([id, name]) => `<option value="${esc(id)}">${esc(name)}</option>`).join(''));
    const l = S.brand?.login || {};
    llDraft.image = undefined;
    sel.value = l.theme || '';
    $('#ll-accent-on').checked = !!l.accent; $('#ll-accent').value = l.accent || '#2f7d6d';
    $('#ll-bg-on').checked = !!l.bg; $('#ll-bg').value = l.bg || '#f7f6f3';
    $('#ll-dim').checked = !!l.dim;
    $('#ll-message').value = l.message || '';
    $('#ll-state').textContent = '';
    llPreview();
  }
  function llPreview() {
    const look = llLook();
    $('#ll-accent').disabled = !$('#ll-accent-on').checked;
    $('#ll-bg').disabled = !$('#ll-bg-on').checked;
    $('#ll-image-clear').disabled = !look.image;
    $('#ll-dim').disabled = !look.image;
    const box = $('#ll-preview');
    applyLoginLook(look, box);
    box.querySelector('#ll-logo').src = S.brand?.logo || '/icons/icon.svg';
    box.querySelector('.ll-name').textContent = S.brand?.name || 'Tickmark';
    if (loginPreview) applyLoginLook(look);
  }
  for (const id of ['ll-theme', 'll-accent-on', 'll-accent', 'll-bg-on', 'll-bg', 'll-dim', 'll-message']) $('#' + id).addEventListener('input', llPreview);
  $('#ll-image-pick').onclick = () => $('#ll-image-file').click();
  $('#ll-image-file').onchange = (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > 3 * 1024 * 1024) return toast('The background picture must be 3 MB or smaller');
    const r = new FileReader();
    r.onload = () => { llDraft.image = r.result; if (!$('#ll-dim').checked && !S.brand?.login?.image) $('#ll-dim').checked = true; llPreview(); };
    r.readAsDataURL(f);
  };
  $('#ll-image-clear').onclick = () => { llDraft.image = null; llPreview(); };
  $('#btn-ll-save').onclick = async () => {
    const { image, ...look } = llLook();
    try {
      const b = await api('PUT', '/api/branding', { login: look, ...(llDraft.image !== undefined ? { loginbg: llDraft.image } : {}) });
      applyBranding(b);
      renderLoginLook();
      $('#ll-state').textContent = 'Saved';
    } catch (e) { toast(e.message); }
  };
  $('#btn-ll-reset').onclick = async () => {
    if (!(await confirmDlg('Put the sign-in screen back to its default look for everyone?', { ok: 'Reset', danger: true }))) return;
    try {
      applyBranding(await api('PUT', '/api/branding', { login: null, loginbg: null }));
      renderLoginLook();
      $('#ll-state').textContent = 'Back to the default';
    } catch (e) { toast(e.message); }
  };
  $('#btn-ll-full').onclick = () => {
    loginPreview = true;
    const me = S.me || {};
    $('#login-local').hidden = me.localLogin === false;
    $('#login-sso').hidden = !me.sso;
    $('#login-or').hidden = me.localLogin === false || !me.sso;
    $('#login-msg').textContent = '';
    $('#login-preview-close').hidden = false;
    applyLoginLook(llLook());
    setDlg.close();
    $('#login').hidden = false;
    $('#login-preview-close').focus();
  };
  $('#login-preview-close').onclick = () => {
    loginPreview = false;
    $('#login').hidden = true;
    $('#login-preview-close').hidden = true;
    applyLoginLook(S.brand?.login);
    openSettings('appearance');
    setTimeout(() => $('#login-look').scrollIntoView({ block: 'start' }), 50);
  };

  return { applyBranding, applyLoginLook, isLoginPreview, renderBranding };
}
