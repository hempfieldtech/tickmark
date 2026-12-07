// Applies the saved theme before the page paints (loaded as a blocking script in <head>).
// Cached in localStorage so it paints at once; the app also saves it with your settings on the server.
(() => {
  const KEY = 'tickmark:theme';
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const root = document.documentElement;
  const pref = () => { try { return JSON.parse(localStorage.getItem(KEY)) || 'system'; } catch { return 'system'; } };
  // Custom themes (Settings → Appearance → Theme editor): saved per user, cached here so a custom
  // theme is there before the page paints. Each becomes a [data-theme="my-…"] rule like the built-in ones.
  const THEMES_KEY = 'tickmark:customThemes';
  const VARS = { bg: 'bg', panel: 'panel', surface: 'surface', line: 'line', text: 'text', muted: 'muted', accent: 'accent',
    accentSoft: 'accent-soft', danger: 'danger', warn: 'warn', mark: 'mark', codeBg: 'code-bg' };
  const hex = (c) => (/^#[0-9a-f]{6}$/i.test(c) ? c : null);
  const themeCss = (list) => (Array.isArray(list) ? list : []).filter((t) => /^(my-[a-z0-9]{4,16}|__draft)$/.test(t?.id || ''))
    // :root[…] as well, so the page's own theme beats the stylesheet's :root defaults even while this
    // <style> still sits before the stylesheet (it's moved after it only at DOMContentLoaded).
    .map((t) => `[data-theme="${t.id}"], :root[data-theme="${t.id}"] { ${Object.entries(VARS).map(([k, v]) => hex(t.colors?.[k]) ? `--${v}: ${t.colors[k]};` : '').join(' ')} ` +
      `color-scheme: ${t.dark ? 'dark' : 'light'}; }`).join('\n');
  // The theme's background, remembered on this device, painted on the page itself before the
  // stylesheet has loaded: a reload (after an update, say) otherwise shows the browser's own white
  // for a moment, which flashes on a dark theme. It comes off once the stylesheet is there.
  const PAINT_KEY = 'tickmark:paint';
  try {
    const p = JSON.parse(localStorage.getItem(PAINT_KEY) || 'null');
    if (p && /^#[0-9a-f]{6}$/i.test(p.bg)) {
      root.style.backgroundColor = p.bg;
      root.style.colorScheme = p.dark ? 'dark' : 'light';
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', p.bg);
    }
  } catch {}
  addEventListener('load', () => { root.style.removeProperty('background-color'); root.style.removeProperty('color-scheme'); themeColor(); });
  let customThemes = [];
  const themeStyle = document.createElement('style');
  themeStyle.id = 'custom-themes';
  function setThemes(list, draft) {
    customThemes = Array.isArray(list) ? list : [];
    themeStyle.textContent = themeCss(draft ? [...customThemes, { ...draft, id: '__draft' }] : customThemes);
    if (!themeStyle.isConnected) (document.head || document.documentElement).append(themeStyle);
  }
  try { setThemes(JSON.parse(localStorage.getItem(THEMES_KEY)) || []); } catch { setThemes([]); }
  // After the stylesheet (which loads later in <head>), so these rules win ties with its :root defaults.
  addEventListener('DOMContentLoaded', () => document.head.append(themeStyle));
  window.tickmarkThemes = {
    list: () => customThemes,
    /** Use `list` now; `save` also caches it for the next page load. `draft` previews an unsaved theme as "__draft". */
    apply(list, { save = true, draft = null } = {}) {
      setThemes(list, draft);
      if (save) try { localStorage.setItem(THEMES_KEY, JSON.stringify(customThemes)); } catch {}
      apply();
    },
  };
  function apply() {
    let p = pref();
    if (/^my-/.test(p) && !customThemes.some((t) => t.id === p)) p = 'system'; // that custom theme is gone
    root.dataset.themePref = p;
    root.dataset.theme = p === 'system' ? (dark.matches ? 'dark' : 'light') : p;
    themeColor();
  }
  // The browser's title bar / status bar, and the installed app's manifest (splash screen and
  // window colour), follow the theme's background.
  function themeColor() {
    if (!document.body) return;
    const bg = getComputedStyle(document.body).backgroundColor;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = bg;
    const m = bg.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    
    const clear = /^rgba\(.*,\s*0\)$/.test(bg) || bg === 'transparent'; // the stylesheet isn't there yet
    if (m && !clear) {
      // Remembered for the next page load (see PAINT_KEY), with whether it's a dark background.
      const hexBg = '#' + m.slice(1, 4).map((n) => (+n).toString(16).padStart(2, '0')).join('');
      const dark = (0.2126 * m[1] + 0.7152 * m[2] + 0.0722 * m[3]) / 255 < 0.5;
      if (document.readyState !== 'loading') try { localStorage.setItem(PAINT_KEY, JSON.stringify({ bg: hexBg, dark })); } catch {}
    }
    // The installed app's splash screen: the server colours the manifest from this cookie. The
    // manifest's address stays the same, or an installed app would never pick up the new colour.
    if (m && !clear) {
      const hex = m.slice(1, 4).map((n) => (+n).toString(16).padStart(2, '0')).join('');
      if (!document.cookie.includes('tm_bg=' + hex)) document.cookie = `tm_bg=${hex}; path=/; max-age=31536000; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
    }
  }
  apply();
  // What the theme did while the page started (Settings → About → diagnostics: Theme at start): the
  // system scheme the browser reported, the theme picked, and any change in the first seconds. A phone
  // that reports light for a moment before dark shows here as a change, the likely white flash.
  const START_KEY = 'tickmark:themeStarts';
  const t0 = performance.now();
  const start = { at: new Date().toISOString(), system: dark.matches ? 'dark' : 'light', theme: root.dataset.theme,
    painted: root.style.backgroundColor || root.getAttribute('style') || '', steps: [] };
  const step = (what) => { if (start.steps.length < 12) start.steps.push(`${Math.round(performance.now() - t0)} ms ${what}`); };
  const saveStart = () => { try {
    const list = JSON.parse(localStorage.getItem(START_KEY) || '[]').filter((s) => s.at !== start.at);
    localStorage.setItem(START_KEY, JSON.stringify([start, ...list].slice(0, 6)));
  } catch {} };
  dark.addEventListener('change', () => { step(`system scheme now ${dark.matches ? 'dark' : 'light'}, theme ${root.dataset.theme}`); saveStart(); });
  let lastTheme = root.dataset.theme;
  new MutationObserver(() => { if (root.dataset.theme === lastTheme) return; lastTheme = root.dataset.theme; step(`theme changed to ${lastTheme}`); saveStart(); }).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  addEventListener('DOMContentLoaded', () => { step('page parsed'); saveStart(); });
  addEventListener('load', () => { step(`loaded, background ${getComputedStyle(document.body).backgroundColor}`); saveStart(); setTimeout(() => { step('3 s after load'); saveStart(); }, 3000); });
  saveStart();
  dark.addEventListener('change', apply);
  addEventListener('storage', (e) => { if (e.key === KEY) apply(); }); // other tabs
  addEventListener('DOMContentLoaded', apply);                     // sets theme-color once styles exist
  // Custom CSS (Settings → Appearance), cached on this device so it applies before the page paints.
  // Open Tickmark with ?nocss to skip it, should a style ever make the page unusable.
  const CSS_KEY = 'tickmark:customCss';
  const noCss = /[?&]nocss\b/.test(location.search);
  const style = document.createElement('style');
  style.id = 'custom-css';
  function setCss(css) {
    style.textContent = noCss ? '' : css || '';
    if (!style.isConnected) (document.head || document.documentElement).append(style);
    themeColor(); // the CSS may change the background
  }
  try { setCss(JSON.parse(localStorage.getItem(CSS_KEY)) || ''); } catch { setCss(''); }
  addEventListener('DOMContentLoaded', () => document.head.append(style)); // last in <head>, so it wins ties
  window.tickmarkCss = {
    disabled: noCss,
    /** Show `css` now; `save` also caches it for the next page load. */
    apply(css, { save = true } = {}) {
      setCss(css);
      if (save) try { localStorage.setItem(CSS_KEY, JSON.stringify(css || '')); } catch {}
    },
  };
  window.tickmarkTheme = {
    get: pref,
    /** `quiet` is for a choice that came from the server: it isn't sent back there. */
    set(p, { quiet = false } = {}) {
      try { localStorage.setItem(KEY, JSON.stringify(p)); } catch {}
      apply();
      if (!quiet) dispatchEvent(new CustomEvent('tickmark-theme', { detail: p }));
    },
  };
})();

// Every reload the app does by itself is noted on the device (the last 15, with why), and listed in
// Settings → About, so "it reloads a few times" can be traced to what asked for it.
window.tickmarkReload = (reason, go = () => location.reload()) => {
  try {
    const list = JSON.parse(localStorage.getItem('tickmark:reloads') || '[]');
    list.unshift({ at: new Date().toISOString(), reason, build: document.querySelector('meta[name="tickmark-build"]')?.content || '' });
    localStorage.setItem('tickmark:reloads', JSON.stringify(list.slice(0, 15)));
  } catch {}
  go();
};

// Start-up check (the app page only): if the app didn't start, usually because an update left a mix of old
// and new files in the offline cache, drop that cache and the service worker and reload, once.
(() => {
  if (/^\/s\//.test(location.pathname) || !document.querySelector('meta[name="tickmark-build"]')) return;
  const serverAnswers = async () => {
    if (navigator.onLine === false) return false;
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 4000);
      const r = await fetch('/api/version', { cache: 'no-store', signal: ctl.signal }); // the service worker leaves /api/version to the network
      clearTimeout(t);
      return r.status < 500; // any answer from Tickmark (even "sign in first"); a proxy says 502 when it's down
    } catch { return false; }
  };
  // Start over from the server: drop the offline copy (service worker and its caches) and load the
  // page with a fresh address, so nothing can answer it from an old cache. Once per two minutes.
  window.tickmarkHeal = async (force = false, reason = 'the app didn\'t start') => {
    const KEY = 'tickmark:healedAt';
    let last = 0;
    try { last = +sessionStorage.getItem(KEY) || 0; } catch {}
    if (!force && Date.now() - last < 120000) return false; // already tried just now: don't loop
    // Only with the server answering: dropping the offline copy while it can't be reached (offline, away
    // from home, VPN off) leaves nothing to load, so the reload ends on the browser's own error page, and
    // every offline start after that fails too. Offline, the saved copy is the best there is.
    if (!(await serverAnswers())) return false;
    try { sessionStorage.setItem(KEY, String(Date.now())); } catch {}
    try { for (const r of (await navigator.serviceWorker?.getRegistrations()) || []) await r.unregister(); } catch {}
    try { for (const k of await caches.keys()) if (k.startsWith('tickmark-')) await caches.delete(k); } catch {}
    // And the browser's own HTTP cache: the next offline copy is filled from these addresses.
    try { await Promise.all(['/', '/index.html', '/app.js', '/theme.js', '/style.css'].map((f) => fetch(f, { cache: 'reload' }).catch(() => {}))); } catch {}
    const u = new URL(location.href);
    u.searchParams.set('fresh', Date.now().toString(36));
    window.tickmarkReload(`Repaired the offline copy: ${reason}`, () => location.replace(u.href));
    return true;
  };
  addEventListener('load', () => setTimeout(() => {
    if (window.tickmarkStarted || !navigator.onLine) return;
    window.tickmarkHeal();
  }, 2500));
})();
