// Tickmark service worker.
// - App files are cached when it installs (the server fills in SHELL with every file under public/),
//   and the cache is named after the build, so a new version replaces it.
// - Files the page asks for as …?v=<build> never change for that build: served from the cache first.
//   The server stamps module imports with the build too, so one build's files only load each other.
// - Everything else is network-first, falling back to the cache when offline; a page load waits at
//   most a few seconds for a slow network before showing the cached app.
const CACHE = 'tickmark-v34';
const SHELL = ['/', '/index.html', '/style.css', '/theme.js', '/app.js', '/vendor/marked.esm.js', '/manifest.webmanifest', '/icons/icon.svg'];
// API reads worth keeping for offline viewing; everything else under /api is network-only.
const CACHEABLE_API = /^\/api\/(tree|file|config|backlinks|branding)$/;
// Libraries for diagrams and maths: kept from their first use, in a cache of their own that outlives
// updates of the app. The version is in the folder's name, so what's kept never goes stale.
const LIBS = 'tickmark-libs';
const LIB = /^\/vendor\/((?:mermaid|katex)-)[\d.]+\//;
async function lib(req, url) {
  const cache = await caches.open(LIBS);
  const hit = await cache.match(url.pathname);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    await cache.put(url.pathname, res.clone()).catch(() => {});
    const [here, name] = LIB.exec(url.pathname); // another version of it isn't needed any more
    for (const k of await cache.keys()) { const p = new URL(k.url).pathname; if (p.startsWith('/vendor/' + name) && !p.startsWith(here)) await cache.delete(k); }
  }
  return res;
}
const NAV_TIMEOUT = 4000;
const BUILD = CACHE.replace(/^tickmark-/, '');

self.addEventListener('install', (e) => {
  // One missing file shouldn't stop the worker from installing: cache what's there.
  // Straight from the server (cache: 'reload'), never the browser's HTTP cache: these addresses carry no
  // build, and Firefox once kept answering /app.js from an old build there, so every start after an
  // update mixed versions and had to repair itself (reload) again. Scripts and styles are kept under
  // the address the page asks for (…?v=<build>), which no older build ever used.
  e.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(SHELL.map((u) => c.add(new Request(/\.(js|css)$/.test(u) ? `${u}?v=${BUILD}` : u, { cache: 'reload' }))))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE && k !== LIBS).map((k) => caches.delete(k)));
    if (self.registration.navigationPreload) await self.registration.navigationPreload.disable().catch(() => {});
    await self.clients.claim();
  })());
});

self.addEventListener('message', (e) => { if (e.data === 'skipWaiting') self.skipWaiting(); });

// An API read answered from the saved copy says so, so the app knows it's offline (X-Tickmark-Offline).
const offlineCopy = (res) => {
  const headers = new Headers(res.headers);
  headers.set('X-Tickmark-Offline', '1');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
};

const timeout = (ms) => new Promise((_, no) => setTimeout(() => no(new Error('timeout')), ms));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') && !CACHEABLE_API.test(url.pathname)) return;
  // A note someone else shared isn't kept for offline: when they stop sharing it, no copy stays behind.
  if (url.pathname === '/api/file' && url.searchParams.get('path')?.startsWith('.shared/')) return;
  if (url.pathname.startsWith('/p/') || url.pathname === '/sw.js') return; // public pages and this file: always fresh

  if (LIB.test(url.pathname)) { e.respondWith(lib(req, url)); return; }

  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // Only this build's files: after an update, the old worker (still in charge until the page
    // reloads) must not answer a request for the new build with what it cached for the old one.
    const versioned = url.searchParams.get('v') === BUILD && !url.pathname.startsWith('/api/');
    if (versioned) {
      const hit = await cache.match(req) || await cache.match(url.pathname);
      if (hit) return hit;
    }
    try {
      const net = fetch(req);
      const res = await (req.mode === 'navigate' ? Promise.race([net, timeout(NAV_TIMEOUT)]) : net);
      if (res.ok) {
        const copy = res.clone();
        e.waitUntil(cache.put(req, copy).catch(() => {}));
      }
      return res;
    } catch (err) {
      // App files are requested as /app.js?v=<build>; offline, any cached copy of them will do.
      const hit = await cache.match(req) || (!url.pathname.startsWith('/api/') ? await cache.match(req, { ignoreSearch: true }) : null) ||
        (req.mode === 'navigate' ? await cache.match('/index.html') || await cache.match('/') : null);
      if (hit) return url.pathname.startsWith('/api/') ? offlineCopy(hit) : hit;
      throw err;
    }
  })());
});
