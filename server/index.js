#!/usr/bin/env node
// Tickmark server: serves the PWA, exposes each user's vault over a small JSON API, keeps the
// SQLite index fresh via a file watcher, and runs CalDAV sync.
//
// Modes:
//   single-user  no users.json and no OIDC: one vault at TICKMARK_VAULT (optionally behind
//                TICKMARK_USER/TICKMARK_PASS Basic auth). This is how Tickmark always worked.
//   multi-user   users.json has users, or OIDC is configured: people sign in (password and/or SSO)
//                and each gets <TICKMARK_VAULT>/<name> and <TICKMARK_DATA>/users/<name>.
//
// Single-user becomes multi-user without a restart when the first admin is created in Settings → Users.
// SSO settings come from the environment, or from Settings → Single sign-on (server-settings.js), and
// are re-applied without a restart when an admin saves them.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { VaultError } from './vault.js';
import net from 'node:net';
import { CalDAV, CalDAVError, destinationPolicy, refusePrivate } from './caldav.js';
import { eventsFromICS, buildEvent, changeEvent, withNoteId } from './events.js';
import { Workspace } from './workspace.js';
import { globalSyncMinutes } from './config.js';
import { Profiles, idpProfile } from './profiles.js';
import { UserStore, Sessions, LoginLimiter, AuthError, normName, archiveUserFolders } from './users.js';
import { OIDC, OIDCError } from './oidc.js';
import { settingsCipher } from './secrets.js';
import { ServerSettings, SSO_FIELDS } from './server-settings.js';
import { Branding } from './branding.js';
import { Tokens } from './tokens.js';
import { apiEndpoint } from './api.js';
import { AttachmentError } from './attachments.js';
import { updateCheck } from './update-check.js';
import { Shares, shareBlocker } from './shares.js';
import { FolderShares, FolderSharing } from './folder-shares.js';
import { lineDiff } from './history.js';
import { DEMO, DemoSessions, demoBlocked } from './demo.js';
import { sendZip, notesFiles, serverFiles, backupName } from './backup.js';
import { addDays } from '../public/shared/habits.js';
import { parseTaskList, runTaskList } from '../public/shared/task-list-query.js';
import { normTag } from '../public/shared/tasks.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.resolve(process.env.TICKMARK_DATA || path.join(ROOT, 'data'));
const VAULT = path.resolve(process.env.TICKMARK_VAULT || path.join(ROOT, 'vault'));
const PORT = Number(process.env.PORT || 8087);
const HOST = process.env.HOST || '127.0.0.1';
const AUTH_USER = process.env.TICKMARK_USER;
const AUTH_PASS = process.env.TICKMARK_PASS;
const PUBLIC = path.join(ROOT, 'public');
// Behind a reverse proxy, the client's address is the last X-Forwarded-For hop (for sign-in limits).
const TRUST_PROXY = /^(1|true|yes)$/i.test(process.env.TICKMARK_TRUST_PROXY || '');
// Extra host names the server answers to without sign-in (see allowedHost).
const ALLOWED_HOSTS = (process.env.TICKMARK_ALLOWED_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
const COOKIE = 'tm_session';

// Fail early with a fix, instead of EACCES on the first save. The usual cause: Docker created a
// missing bind-mount folder as root while the container runs as an unprivileged user.
function ensureWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
  } catch (e) {
    const uid = process.getuid?.();
    const err = new Error(`Tickmark can't write to ${dir} (${e.code}). It runs as uid ${uid}; ` +
      `give that user the folder, e.g. on the host: sudo chown -R ${uid}:${process.getgid?.()} <folder mounted at ${dir}>`);
    err.status = 500;
    throw err;
  }
}
try { ensureWritable(DATA); ensureWritable(VAULT); } catch (e) { console.error(e.message); process.exit(1); }
/** Settings, the search index (full note text), history and users are only for the user Tickmark runs as. */
const privateDir = (dir) => { try { fs.chmodSync(dir, 0o700); } catch {} };
privateDir(DATA);
privateDir(path.join(DATA, 'users'));

const users = new UserStore(DATA);
const profiles = new Profiles(DATA, users);
const serverSettings = new ServerSettings(DATA);
const branding = new Branding(DATA);
const tokens = new Tokens(DATA);
const shares = new Shares(DATA);
const limiter = new LoginLimiter();
// Password changes (per IP and user) and Basic auth (per IP) are limited the same way as sign-ins.
const pwLimiter = new LoginLimiter({ message: 'Too many wrong passwords. Try again in a few minutes.' });
const basicLimiter = new LoginLimiter();
const workspaces = new Map();
// Folders shared between people here (server/folder-shares.js).
const folderShares = new FolderSharing({
  store: new FolderShares(DATA), people: users, active: () => MULTI,
  workspaceFor: (name) => workspaceFor(name), openWorkspace: (name) => workspaces.get(name), openWorkspaces: () => [...workspaces.values()],
  profileOf: (name) => { const u = users.get(name); return u ? profiles.of(u) : null; },
  featuresOf(name) {
    const ws = workspaces.get(name), u = !ws && users.get(name);
    if (ws) return ws.config.get().features;
    try { return JSON.parse(fs.readFileSync(path.join(users.paths(u, { dataRoot: DATA, vaultRoot: VAULT }).data, 'config.json'), 'utf8')).features; } catch { return null; }
  },
  renamed: (name, from, to) => shares.moved(name, from, to), trashed: (name, rel) => shares.removed(name, rel),
});
let single = null;

// Sign-in state. Rebuilt by applyAuth() when SSO settings change or the first admin is created.
let oidc, cipher, LOCAL_LOGIN, MULTI = false, sessions = null;
function applyAuth() {
  const env = serverSettings.effectiveEnv();
  if (serverSettings.problem) console.error('  ⚠ ' + serverSettings.problem);
  const wasMulti = MULTI;
  oidc = new OIDC(env);
  cipher = settingsCipher(env, { oidcEnabled: oidc.enabled });
  LOCAL_LOGIN = !/^(0|false|no|off)$/i.test(env.TICKMARK_LOCAL_LOGIN || 'true');
  MULTI = !DEMO && (oidc.enabled || users.exists()); // a demo has no sign-in: each visitor gets a sandbox
  if (MULTI && !sessions) sessions = new Sessions(DATA);
  // Open workspaces hold the old encryption key; they reopen with the new one on their next request.
  for (const name of [...workspaces.keys()]) closeWorkspace(name);
  if (MULTI && !wasMulti && single) { single.close(); single = null; }
}
applyAuth();

// ---------------------------------------------------------------- workspaces
const demo = DEMO ? new DemoSessions({ dataRoot: DATA, seedDir: path.join(ROOT, 'demo') }) : null;
if (!MULTI && !DEMO) {
  try { single = new Workspace({ dataDir: DATA, vaultDir: VAULT, cipher }); } catch (e) { console.error(e.message); process.exit(1); }
}

/** The single-user notes and settings become the first multi-user account's. */
function adoptLegacy(u) {
  shares.adopt(u.name);
  const legacy = ['config.json', 'index.sqlite', 'index.sqlite-wal', 'index.sqlite-shm'].filter((f) => fs.existsSync(path.join(DATA, f)));
  if (!legacy.length) return;
  const p = users.paths(u, { dataRoot: DATA, vaultRoot: VAULT });
  if (fs.existsSync(path.join(p.data, 'config.json'))) return;
  fs.mkdirSync(p.data, { recursive: true });
  for (const f of legacy) fs.renameSync(path.join(DATA, f), path.join(p.data, f));
  let moved = 0;
  if (!u.vault) {
    fs.mkdirSync(p.vault, { recursive: true });
    const others = new Set(users.list().map((x) => x.name));
    for (const ent of fs.readdirSync(VAULT)) {
      if (others.has(ent)) continue;
      fs.renameSync(path.join(VAULT, ent), path.join(p.vault, ent));
      moved++;
    }
  }
  console.log(`Moved the single-user settings${moved ? ` and ${moved} vault item(s)` : ''} to ${u.name}.`);
}
if (MULTI) {
  const first = users.admins()[0] || users.list()[0];
  if (first) adoptLegacy(first);
}

// With several users, only admins may point CalDAV at addresses inside the network (a user could
// otherwise use the server to probe the LAN). TICKMARK_ALLOW_PRIVATE_CALDAV=true lifts that.
const PRIVATE_CALDAV = /^(1|true|yes)$/i.test(process.env.TICKMARK_ALLOW_PRIVATE_CALDAV || '');
destinationPolicy.guard = (owner) => MULTI && !PRIVATE_CALDAV && !(owner && users.get(owner)?.admin);
destinationPolicy.check = async (url, owner) => {
  if (destinationPolicy.guard(owner)) await refusePrivate(url);
};

/**
 * The saved password of account `saved`, but only for a URL on that account's own server: otherwise
 * anyone with a session could send it to a server of their choosing and read it there.
 */
function savedPassword(saved, url) {
  if (!saved?.password) return '';
  const origin = (u) => { try { return new URL(u).origin; } catch { return null; } };
  const target = origin(url);
  if (target && [saved.url, saved.calendarUrl].some((u) => u && origin(u) === target)) return saved.password;
  throw Object.assign(new Error('That is a different server from the saved one: enter the password for it'), { status: 400 });
}

function workspaceFor(name) {
  if (!MULTI) return single;
  let ws = workspaces.get(name);
  if (ws) return ws;
  const u = users.get(name);
  if (!u) throw new AuthError('Not signed in', 401);
  const p = users.paths(u, { dataRoot: DATA, vaultRoot: VAULT });
  // A vault must not contain (or be inside) anyone else's, or one user could read another's notes.
  for (const o of users.list()) {
    if (o.name === u.name) continue;
    const ov = users.paths(o, { dataRoot: DATA, vaultRoot: VAULT }).vault;
    if (p.vault === VAULT || p.vault === ov || p.vault.startsWith(ov + path.sep) || ov.startsWith(p.vault + path.sep)) {
      throw Object.assign(new Error(`${u.name}'s vault (${p.vault}) overlaps ${o.name}'s. Give each user a separate folder.`), { status: 500 });
    }
  }
  ensureWritable(p.data);
  privateDir(p.data);
  ensureWritable(p.vault);
  ws = new Workspace({ name, dataDir: p.data, vaultDir: p.vault, cipher });
  workspaces.set(name, ws);
  folderShares.attach(ws);
  return ws;
}

function closeWorkspace(name) {
  workspaces.get(name)?.close();
  workspaces.delete(name);
}

// ---------------------------------------------------------------- helpers
const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
};
const redirect = (res, to, headers = {}) => { res.writeHead(302, { Location: to, 'Cache-Control': 'no-store', ...headers }); res.end(); };

/**
 * A JSON request body. Only application/json is accepted: a page on another site can send a form or
 * a "simple" text/plain request without asking, but not JSON, so this closes off forged requests.
 */
async function readBody(req, max = 20 * 1024 * 1024) {
  if (Number(req.headers['content-length'] || 0) > max) throw new VaultError('Body too large', 413);
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > max) throw new VaultError('Body too large', 413);
    chunks.push(c);
  }
  if (size && !/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) throw new VaultError('Send JSON (Content-Type: application/json)', 415);
  const s = Buffer.concat(chunks).toString('utf8');
  if (!s) return {};
  try { return JSON.parse(s); } catch { throw new VaultError('Invalid JSON'); }
}

// A fingerprint of the app's files. Open apps compare it with theirs when you come back to them and
// reload when it changed, so a phone never keeps running (or caching) an old version.
function buildId() {
  const h = crypto.createHash('sha1');
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else if (e.isFile()) h.update(path.relative(PUBLIC, abs)).update(fs.readFileSync(abs));
    }
  };
  try { walk(PUBLIC); } catch {}
  return h.digest('hex').slice(0, 12);
}
const BUILD = buildId();
// Libraries for diagrams and maths: big, and loaded only by notes that use them, so not part of the
// offline copy made at install. Their folder names their version: an address never changes content.
const LIBS = /^\/vendor\/(mermaid|katex)-[\d.]+\//;
/** Every app file, for the service worker to cache when it installs (so the app opens offline). */
const SHELL_FILES = (() => {
  const out = ['/'];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else if (e.isFile() && !/^(sw\.js|share\.html)$/.test(e.name) && !LIBS.test('/' + path.relative(PUBLIC, abs).split(path.sep).join('/'))) out.push('/' + path.relative(PUBLIC, abs).split(path.sep).join('/'));
    }
  };
  try { walk(PUBLIC); } catch {}
  return out;
})();
const PKG = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')); } catch { return { version: '?' }; } })();
const STARTED_AT = new Date().toISOString();
// Is a newer version published on GitHub? (server/update-check.js; TICKMARK_UPDATE_CHECK=off turns it off)
const updates = updateCheck({ current: PKG.version, off: DEMO });
const updateStatus = () => updates.status();

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};
// The app's page: scripts only from this server (so a link or note can't run code), no framing.
const APP_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src * data: blob:; " +
    "connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
};
// The hidden page diagrams are drawn in (public/diagram-frame.js): Tickmark's scripts, the styles
// Mermaid writes, and nothing else: no pictures, fonts, requests or forms. Only our own pages frame it.
const FRAME_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'no-referrer',
};
/** The manifest in the page's theme colour (splash screen, title bar). theme.js keeps the colour in a
 *  tm_bg cookie (the page asks for the manifest with credentials), so the address stays the same and an
 *  installed app picks up the colour when its manifest is next checked; ?bg=<hex> is the older way. */
function themedManifest(src, q, cookie = '') {
  const c = /(?:^|;\s*)tm_bg=([0-9a-f]{6})(?:;|$)/i.exec(cookie || '')?.[1];
  const v = c || q.get('bg') || '';
  const bg = /^[0-9a-f]{6}$/i.test(v) ? '#' + v.toLowerCase() : null;
  if (!bg) return src;
  const m = JSON.parse(src);
  m.background_color = m.theme_color = bg;
  return JSON.stringify(m, null, 2);
}
/** The app page painted in the theme's background from its first frame: theme.js does the same from
 *  localStorage, but only once it has loaded, and before that an installed app on a phone can show the
 *  browser's own white for a moment. The colour comes from the tm_bg cookie theme.js keeps; theme.js
 *  removes it again once the stylesheet is in, as it does for its own. */
function paintedIndex(html, cookie = '') {
  const c = /(?:^|;\s*)tm_bg=([0-9a-f]{6})(?:;|$)/i.exec(cookie || '')?.[1]?.toLowerCase();
  if (!c) return html;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16));
  const scheme = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.5 ? 'dark' : 'light';
  return html
    .replace(/<html lang="en">/, `<html lang="en" style="background-color:#${c};color-scheme:${scheme}">`)
    .replace(/<meta name="color-scheme" content="light dark">/, `<meta name="color-scheme" content="${scheme}">`)
    .replace(/<meta name="theme-color" content="#[0-9a-f]{6}">/i, `<meta name="theme-color" content="#${c}">`);
}
/** The account an event belongs to; it must have an events calendar. */
function eventsAccount(ws, id) {
  const a = ws.config.account(String(id || ''));
  if (!a || !a.url || !a.eventsUrl) throw Object.assign(new Error('That account has no events calendar (Settings → CalDAV accounts)'), { status: 400 });
  return a;
}
/** An event's URL from its href: only inside that account's events calendar. */
function eventUrl(a, href) {
  const base = new URL(a.eventsUrl.replace(/\/?$/, '/'));
  let url;
  try { url = new URL(String(href || ''), base); } catch { url = null; }
  // Encoded slashes or dot segments could mean another place to a server that decodes them: refused.
  let dec = '';
  try { dec = decodeURIComponent(url?.pathname || ''); } catch { url = null; }
  if (!url || url.origin !== base.origin || !url.pathname.startsWith(base.pathname) || !/\.ics$/i.test(url.pathname) ||
    /%2f|%5c/i.test(url.pathname) || dec.split('/').some((s) => s === '..' || s === '.')) throw Object.assign(new Error('Not an event in that calendar'), { status: 400 });
  return url.href;
}
// ---- compression: the app's own files (pages, scripts, styles, icons) go out compressed when the
// browser accepts it, about a quarter of the size. Each file is compressed once per content and kept.
// Only these: API answers carry private data next to text others can influence (notes, shared
// links), and compressing such a mix can leak the private part (BREACH), so they stay as they are.
const COMPRESSIBLE = /^(text\/|application\/(json|manifest\+json)|image\/svg)/;
const packed = new Map();
function packFor(req, body, type, fast = false) {
  if (body.length < 1024 || !COMPRESSIBLE.test(type || '')) return null;
  const accept = String(req.headers['accept-encoding'] || '');
  const enc = /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;
  if (!enc) return null;
  const key = enc + (fast ? 'f:' : ':') + crypto.createHash('sha1').update(body).digest('hex');
  let out = packed.get(key);
  if (!out) {
    out = enc === 'br'
      ? zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: fast ? 4 : 9, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length } })
      : zlib.gzipSync(body, { level: fast ? 5 : 9 });
    if (packed.size > 300) packed.clear(); // one build's files are far fewer; an old build's go
    packed.set(key, out);
  }
  return { enc, out };
}
/** Send an app file, compressed when the browser takes it (see packFor). `fast`: for a file that
 *  differs per request (the app page painted in a cookie's colour, the themed manifest), so anyone can
 *  ask for new copies without signing in: quick compression (about 1 ms, not 5) keeps that cheap. */
function sendFile(req, res, headers, body, { fast = false } = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const p = packFor(req, buf, headers['Content-Type'], fast);
  res.writeHead(200, { ...headers, Vary: 'Accept-Encoding', ...(p ? { 'Content-Encoding': p.enc } : {}), 'Content-Length': (p ? p.out : buf).length });
  res.end(req.method === 'HEAD' ? undefined : p ? p.out : buf);
}
/** `from './x.js'` and `import('./x.js')` → `…/x.js?v=<build>`. */
const versionImports = (src) => src.replace(/(\bfrom\s*|\bimport\s*\(\s*|^import\s*)(['"])(\.{1,2}\/[^'"?\n]+\.js)\2/gm, `$1$2$3?v=${BUILD}$2`);
function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { return json(res, 400, { error: 'Bad path' }); }
  if (rel.startsWith('/branding/')) {
    if (!branding.serve(rel.slice(10), res)) json(res, 404, { error: 'Not found' });
    return;
  }
  if (rel === '/' || !path.extname(rel)) rel = '/index.html';
  if (rel === '/share.html') return json(res, 404, { error: 'Not found' }); // only served for /s/<token>, with its own headers
  // The app shell and manifest carry the server's branding.
  if (rel === '/index.html' || rel === '/manifest.webmanifest') {
    return fs.readFile(path.join(PUBLIC, rel), 'utf8', (err, src) => {
      if (err) return json(res, 404, { error: 'Not found' });
      const out = rel === '/index.html' ? paintedIndex(branding.html(src), req.headers.cookie).replace('content="dev"', `content="${BUILD}"`).replace(/(href|src)="\/(style\.css|app\.js|theme\.js)"/g, `$1="/$2?v=${BUILD}"`)
        : themedManifest(branding.manifest(src), new URL(req.url, 'http://x').searchParams, req.headers.cookie);
      sendFile(req, res, { 'Content-Type': MIME[path.extname(rel)], 'Cache-Control': 'no-cache', ...(rel === '/index.html' ? APP_HEADERS : {}), 'X-Content-Type-Options': 'nosniff' }, out, { fast: true });
    });
  }
  // The service worker's cache is named after the build, so a new version replaces the old cache.
  if (rel === '/sw.js') {
    return fs.readFile(path.join(PUBLIC, 'sw.js'), 'utf8', (err, src) => {
      if (err) return json(res, 404, { error: 'Not found' });
      sendFile(req, res, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/' },
        src.replace(/const CACHE = '[^']*'/, `const CACHE = 'tickmark-${BUILD}'`)
          .replace(/const SHELL = \[[^\]]*\]/, `const SHELL = ${JSON.stringify(SHELL_FILES)}`));
    });
  }
  const abs = path.resolve(PUBLIC, '.' + rel);
  if (!abs.startsWith(PUBLIC + path.sep)) return json(res, 403, { error: 'Forbidden' });
  // A module's imports carry the build too, so one build's files only ever load each other: an old
  // cached app.js can't pull in newer shared modules (or the reverse) and fail to start after an update.
  if (rel.endsWith('.js') && !rel.startsWith('/vendor/')) {
    return fs.readFile(abs, 'utf8', (err, src) => {
      if (err) return json(res, 404, { error: 'Not found' });
      sendFile(req, res, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' },
        versionImports(src).replace(/'__TICKMARK_BUILD__'/g, JSON.stringify(BUILD)));
    });
  }
  fs.stat(abs, (err, st) => {
    if (err || !st.isFile()) return json(res, 404, { error: 'Not found' });
    const headers = { 'Content-Type': MIME[path.extname(abs)] || 'application/octet-stream', 'Cache-Control': LIBS.test(rel) ? 'public, max-age=31536000, immutable' : 'no-cache', 'X-Content-Type-Options': 'nosniff', ...(rel === '/diagram-frame.html' ? FRAME_HEADERS : {}) };
    // Text files (styles, the vendored Markdown parser, icons) are read whole and compressed; images and fonts stream as they are.
    if (COMPRESSIBLE.test(headers['Content-Type']) && st.size < 4 * 1048576) {
      return fs.readFile(abs, (e, buf) => (e ? json(res, 404, { error: 'Not found' }) : sendFile(req, res, headers, buf)));
    }
    res.writeHead(200, headers);
    fs.createReadStream(abs).pipe(res);
  });
}

const PUBLIC_STREAMS_PER_LINK = 30, PUBLIC_STREAMS_TOTAL = 300, PUBLIC_STREAMS_PER_IP = 4;
/** End the live pages of a link that was removed or changed, so they reconnect with what it allows now. */
/** Is add-on `f` (Settings → Features, see config.js FEATURES) switched on for this workspace's owner? */
const featureOn = (ws, f) => ws.config.get().features?.[f] !== false;
/** Live collaboration belongs to public links: with those off, it is too. */
const collabOn = (ws) => featureOn(ws, 'publicLinks') && featureOn(ws, 'collab');
// Habits: only a habit that exists now can be marked, skipped or hidden, and only for days in reach,
// so a request can't fill the log with made-up keys or dates (a demo visitor's sandbox included).
const HABIT_DAYS_BACK = 731;
/** A note's path for its history; a note in a folder shared with you keeps its history with its owner. */
function historyPath(p) {
  const rel = String(p || '');
  if (/^\/*\.shared(\/|$)/i.test(rel)) throw Object.assign(new Error("A shared note's history is its owner's"), { status: 404 });
  return rel;
}
function habitKeyOf(ws, body) {
  const key = String(body.key || '');
  if (!key || key.length > 2000 || !ws.index.habits().some((h) => h.key === key)) throw Object.assign(new Error('Which habit?'), { status: 400 });
  return key;
}
const OFF_NAMES = { folderShare: 'Shared folders and notes', habits: 'Habits', mentions: 'Unlinked mentions', writingStats: 'Writing stats', calendar: 'The Calendar', meetingNotes: 'Meeting notes', api: 'The API', publicLinks: 'Public links', collab: 'Live collaboration' };
function needFeature(ws, f) {
  if (!featureOn(ws, f)) throw Object.assign(new Error(`${OFF_NAMES[f] || f} is switched off (Settings → Features)`), { status: 404 });
}
/**
 * What each add-on still needs before it can work here (Settings → Features greys it out with this
 * reason until it's set up); add-ons that need nothing aren't listed.
 */
function featureNeeds() {
  const out = {};
  const blocker = DEMO ? 'Public links are off in the demo.' : shareBlocker(oidc.publicUrl);
  if (blocker) out.publicLinks = blocker;
  if (blocker) out.collab = 'Live collaboration is part of public links, and they need a public URL with a domain name (TICKMARK_PUBLIC_URL).';
  if (!MULTI) out.folderShare = DEMO ? 'Sharing with people is off in the demo.' : 'Sharing with someone here takes two people with their own sign-in (Settings → Users).';
  return out;
}
function closePublic(ws, token) { for (const c of ws.publicClients) if (c.token === token) c.res.end(); }

/** Live updates for a public page: "change" whenever its note (or a note in its folder) changes. */
function publicEvents(req, res, token, sub) {
  let ws, entry;
  try {
    const s = shares.get(token);
    publicShare(token, sub); // validates the token and the path
    ws = workspaceFor(s.owner ?? undefined);
    entry = { res, token, ip: clientIp(req), kind: s.kind, path: s.kind === 'folder' && sub ? `${s.path}/${sub}` : s.path, edit: !!s.edit && collabOn(ws) };
    if (s.kind === 'folder' && sub) entry.kind = 'note';
    // An editable link's page has an id, so its caret shows to others (see POST …/presence).
    const pid = String(req.url && new URL(req.url, 'http://x').searchParams.get('pid') || '').slice(0, 64);
    if (pid && entry.edit) entry.pid = 'g-' + pid;
  } catch (e) { return json(res, e.status || 404, { error: e.message }); }
  // Anyone with the link can open these, so there are only so many per link and in all.
  // One address gets a few (tabs), so a single client can't take every place on a link.
  let perLink = 0, all = 0, perIp = 0;
  for (const w of MULTI ? workspaces.values() : [single]) for (const c of w.publicClients) { all++; if (c.token === token) { perLink++; if (c.ip === entry.ip) perIp++; } }
  if (perIp >= PUBLIC_STREAMS_PER_IP) return json(res, 429, { error: 'This page is open in too many tabs here: close one and reload' });
  if (perLink >= PUBLIC_STREAMS_PER_LINK || all >= PUBLIC_STREAMS_TOTAL) return json(res, 429, { error: 'Too many people have this page open right now' });
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Robots-Tag': 'noindex' });
  res.write(': hi\n\n');
  ws.publicClients.add(entry);
  ws.broadcastPresence(); // editors see the visitor count go up
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => { ws.publicClients.delete(entry); clearInterval(ping); if (entry.pid) ws.presence.delete(entry.pid); ws.broadcastPresence(); });
}

/**
 * Live collaboration is on for a note in multi-user mode, or when it has an active public link
 * (which needs a domain-based public URL).
 */
function collabAllowed(user, rel) {
  if (MULTI) return true;
  if (shareBlocker(oidc.publicUrl)) return false;
  return shares.list(owner(user)).some((s) => (s.kind === 'note' ? s.path === rel : rel.startsWith(s.path + '/')));
}
const deviceName = (ua = '') => {
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
};

function serveShareShell(res) {
  fs.readFile(path.join(PUBLIC, 'share.html'), 'utf8', (err, src) => {
    if (err) return json(res, 404, { error: 'Not found' });
    res.writeHead(200, {
      'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'self'; img-src * data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    });
    res.end(branding.html(src));
  });
}

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
const isHttps = (req) => req.socket.encrypted || /^https$/i.test(String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim()) ||
  oidc.publicUrl.startsWith('https:');
function cookie(req, name, value, { maxAge, path: p = '/' } = {}) {
  return `${name}=${encodeURIComponent(value)}; Path=${p}; HttpOnly; SameSite=Lax${isHttps(req) ? '; Secure' : ''}` +
    (maxAge !== undefined ? `; Max-Age=${maxAge}` : '');
}
const sessionCookie = (req, token) => cookie(req, COOKIE, token, { maxAge: 30 * 86400 });
const clientIp = (req) => {
  if (TRUST_PROXY) { const hops = String(req.headers['x-forwarded-for'] || '').split(',').map((h) => h.trim()).filter(Boolean); if (hops.length) return hops.at(-1); }
  return req.socket.remoteAddress || '?';
};
/** Host names that are this server's, for requests to change something (see sameOrigin). */
function ownHosts(req) {
  // X-Forwarded-Host counts only behind a proxy you've said to trust (anyone can send the header).
  const fwd = TRUST_PROXY ? String(req.headers['x-forwarded-host'] || '').split(',') : [];
  const out = new Set([req.headers.host, ...fwd].map((h) => String(h || '').trim().toLowerCase()).filter(Boolean));
  if (oidc.publicUrl) out.add(new URL(oidc.publicUrl).host.toLowerCase());
  return out;
}
/** A request to change something must come from Tickmark's own pages, when the browser says where from. */
function sameOrigin(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  const o = req.headers.origin;
  if (!o) return true; // not a browser, or an old one; JSON-only bodies still stop forged form posts
  try { return ownHosts(req).has(new URL(o).host.toLowerCase()); } catch { return false; }
}
/**
 * With no sign-in at all, a web page could reach the server through a name of its own that it points
 * at this machine (DNS rebinding). So it answers only to addresses, local names and names it was given.
 */
function allowedHost(req) {
  if (MULTI || AUTH_USER || DEMO) return true; // other sites' pages don't get the session or password; a demo has nothing to steal
  const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  if (!host || net.isIP(host) || !host.includes('.') || ALLOWED_HOSTS.includes(host)) return true;
  if (oidc.publicUrl && new URL(oidc.publicUrl).hostname.toLowerCase() === host) return true;
  return /\.(local|lan|home|home\.arpa|internal|localdomain|localhost|ts\.net)$/.test(host);
}
const origin = (req) => `${isHttps(req) ? 'https' : 'http'}://${(TRUST_PROXY && String(req.headers['x-forwarded-host'] || '').split(',')[0].trim()) || req.headers.host}`;

/** Basic auth in single-user mode (TICKMARK_USER/PASS). */
function checkBasic(req) {
  if (!AUTH_USER) return true;
  const h = req.headers.authorization || '';
  const [user, ...rest] = Buffer.from(h.replace(/^Basic\s+/i, ''), 'base64').toString().split(':');
  const ok = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
  if (!h) return false;
  // Wrong passwords count against the address; after 10 in 15 minutes even the right one is refused for a while.
  const ip = clientIp(req);
  if (basicLimiter.locked(ip)) return false;
  const good = ok(user, AUTH_USER) && ok(rest.join(':'), AUTH_PASS || '');
  if (good) basicLimiter.ok(ip); else basicLimiter.fail(ip);
  return good;
}

/** The signed-in user for a request in multi-user mode, or null. */
function sessionUser(req) {
  const token = cookies(req)[COOKIE];
  const s = sessions.get(token);
  if (!s) return null;
  const u = users.get(s.user);
  if (!u || s.created < (u.sessionsAfter || 0)) return null;
  return u;
}

const signedIn = (user) => { if (!MULTI || !user) throw new AuthError('Profiles need sign-in (Settings → Users)', 404); };
const publicUser = (u) => ({ name: u.name, admin: !!u.admin, sso: !!u.oidc, ssoLabel: u.oidc?.label || null, ssoPending: u.oidcPending || null,
  hasPassword: !!u.hash, created: u.created, ...profiles.of(u) });

// ---------------------------------------------------------------- SSO
async function oidcSignIn(claims) {
  const groups = oidc.groups(claims);
  if (oidc.allowedGroups.length && !groups.some((g) => oidc.allowedGroups.includes(g))) {
    throw new OIDCError("Your account isn't in a group that may use Tickmark.");
  }
  const admin = oidc.adminGroups.length ? groups.some((g) => oidc.adminGroups.includes(g)) : undefined;
  // The label (their email or provider username) is only for admins to see who is linked.
  const label = String(claims.email || claims[oidc.usernameClaim] || '').slice(0, 120) || null;
  const link = { iss: claims.iss, sub: claims.sub, ...(label ? { label } : {}) };

  let u = users.byOidc(link.iss, link.sub);
  const keepProfile = (x) => { const idp = idpProfile(claims, oidc.usernameClaim); return JSON.stringify(x.idp || null) === JSON.stringify(idp) ? x : users.update(x.name, { idp }); };
  if (u && label && u.oidc.label !== label) u = users.update(u.name, { oidc: link });
  // An admin paired a local user with this SSO account before it ever signed in (Settings → Users).
  if (!u) {
    const paired = users.byPendingOidc([claims.email_verified === false ? null : claims.email, claims[oidc.usernameClaim], oidc.username(claims)]);
    if (paired) { u = users.update(paired.name, { oidc: link, oidcPending: null }); console.log(`Paired SSO sign-in with user ${u.name}`); }
  }
  if (!u && oidc.matchUsername) {
    const local = users.get(oidc.username(claims));
    if (local && !local.oidc) u = users.update(local.name, { oidc: link });
  }
  if (!u) {
    if (!oidc.autoCreate) throw new OIDCError(`No Tickmark account is linked to ${claims.email || oidc.username(claims)}. Ask an admin to add you.`);
    const first = users.list().length === 0;
    let name = oidc.username(claims);
    for (let i = 2; users.get(name); i++) name = `${oidc.username(claims).slice(0, 29)}-${i}`;
    if (!first) archiveUserFolders(normName(name), { dataRoot: DATA, vaultRoot: VAULT }); // leftovers of an earlier user of that name
    u = users.add({ name, admin: admin ?? first, oidc: link });
    if (first) adoptLegacy(u);
    console.log(`Created user ${u.name} from SSO sign-in`);
  } else if (admin !== undefined && admin !== !!u.admin) {
    // Admin rights follow the provider's groups, but never remove the last admin.
    try { users.update(u.name, { admin }); } catch {}
  }
  return keepProfile(u);
}

// ---------------------------------------------------------------- API
/** The note list's shape (paths of notes and folders, not their dates): changes only when one is added, renamed, moved or removed. */
const treeSig = (t) => crypto.createHash('sha1').update(JSON.stringify([t.files.map((f) => f.path).sort(), [...t.folders].sort()])).digest('hex').slice(0, 16);
const fileMtime = (ws, rel) => { try { return fs.statSync(ws.vault.resolve(rel)).mtimeMs; } catch { return undefined; } };
// Handlers get (ctx, query, body); ctx = { ws, user, req, res }.
const routes = {
  'GET /api/tree': ({ ws }) => { const t = ws.vault.list(); return { ...t, sig: treeSig(t), inbox: ws.config.get().accounts[0]?.inboxFile || 'Inbox.md', ...(featureOn(ws, 'wordGoal') ? { goals: ws.index.goals() } : {}) }; },
  // What an app coming back (from the background, offline, a dropped stream) needs to tell what it missed:
  // the current hash and modified time of the notes it shows (null: gone), and the note list's signature
  // (changes only when notes or folders are added, renamed, moved or removed). One small request instead
  // of downloading everything again.
  'POST /api/versions': ({ ws }, q, body) => {
    const files = {};
    for (const p of (Array.isArray(body?.paths) ? body.paths : []).slice(0, 100)) {
      const rel = String(p);
      try { const f = ws.vault.read(rel); files[rel] = { hash: f.hash, ...ws.statOf(rel) }; } catch { files[rel] = null; }
    }
    return { files, tree: treeSig(ws.vault.list()) };
  },
  'GET /api/file': ({ ws }, q) => ws.vault.read(q.get('path')),
  // The X-Tickmark-Tab header (the app tab's id) marks the change notices this save sends as that tab's own,
  // and mtime lets it update its note list without downloading it again.
  'PUT /api/file': ({ ws, req }, q, body) => {
    const r = ws.writing(req.headers['x-tickmark-tab'], () => ws.vault.save(q.get('path'), String(body.content ?? ''), { baseContent: body.baseContent ?? null }));
    return { path: r.path, hash: r.hash, merged: r.merged, conflicts: r.conflicts || 0, content: r.merged ? r.content : undefined, mtime: fileMtime(ws, r.path) };
  },
  'POST /api/file': ({ ws, req }, q, body) => {
    const r = ws.writing(req.headers['x-tickmark-tab'], () => ws.vault.create(String(body.path), String(body.content ?? '')));
    return { path: r.path, hash: r.hash, mtime: fileMtime(ws, r.path) };
  },
  'DELETE /api/file': ({ ws, user }, q) => {
    ws.vault.trash(q.get('path'));
    const rel = ws.vault.rel(ws.vault.resolve(q.get('path')));
    shares.removed(owner(user), rel);
    if (MULTI) folderShares.removed(user.name, rel);
    return { ok: true };
  },
  'POST /api/rename': ({ ws, user }, q, body) => {
    const updated = ws.rename(String(body.from), String(body.to));
    const from = ws.vault.rel(ws.vault.resolve(String(body.from))), to = ws.vault.rel(ws.vault.resolve(String(body.to)));
    shares.moved(owner(user), from, to);
    if (MULTI) folderShares.moved(user.name, from, to);
    return { ok: true, updated };
  },
  // ---- live collaboration: which note each open tab is on
  'POST /api/presence': ({ ws, user, req }, q, body) => {
    const id = String(body.id || '').slice(0, 64);
    if (!id) throw Object.assign(new Error('Missing id'), { status: 400 });
    const rel = body.path ? String(body.path) : null;
    // A note someone here can edit with you is always live; otherwise it takes Live collaboration.
    if (!rel || !((collabOn(ws) && collabAllowed(user, rel)) || (MULTI && folderShares.editedWith(user.name, rel)))) { ws.dropPresence(id); return { allowed: false }; }
    const int = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
    ws.setPresence({ id, path: rel, line: int(body.line), col: int(body.col), name: user?.name || null, ...(user ? { displayName: profiles.of(user).displayName } : {}), device: deviceName(req.headers['user-agent']) });
    return { allowed: true };
  },
  'DELETE /api/presence': ({ ws }, q) => { ws.dropPresence(String(q.get('id') || '')); return { ok: true }; },
  // ---- "still typing here": sync leaves the note alone until Save or leaving it (see Workspace.holds)
  'POST /api/hold': ({ ws }, q, body) => {
    const rel = ws.vault.rel(ws.vault.resolve(String(body.path || ''), { md: true }));
    if (body.on) {
      if (!ws.holds.has(rel) && ws.holds.size >= 100) throw Object.assign(new Error('Too many notes held at once'), { status: 429 });
      ws.holds.set(rel, Date.now() + 10 * 60000);
    } else ws.holds.delete(rel);
    return { ok: true, held: [...ws.holds.keys()] };
  },
  // ---- version history of a note (git, in the data folder)
  'GET /api/history': async ({ ws }, q) => {
    const versions = await ws.history.versions(historyPath(q.get('path')));
    return versions ? { available: true, versions } : { available: false, versions: [] };
  },
  'GET /api/history/version': async ({ ws }, q) => {
    const rel = historyPath(q.get('path'));
    const old = await ws.history.contentAt(rel, String(q.get('hash') || ''));
    let now = '';
    try { now = ws.vault.read(rel).content; } catch {}
    return { content: old, diff: lineDiff(old, now) };
  },
  'POST /api/history/restore': async ({ ws }, q, body) => {
    const rel = historyPath(body.path);
    const old = await ws.history.contentAt(rel, String(body.hash || ''));
    const r = ws.vault.save(rel, old);
    await ws.history.commit();
    return { ok: true, hash: r.hash, content: old };
  },
  // ---- Settings → About: versions and what this server is running on
  'GET /api/about': async ({ ws, user }) => {
    const list = ws.vault.list();
    return {
      version: PKG.version, build: BUILD,
      // What the server runs on is for whoever runs it: admins, or the only user.
      // A newer version, for everyone (the version is shown to all anyway); only those who can
      // update the server get told how.
      ...(!DEMO ? { update: updateStatus() } : {}),
      ...(!DEMO && (!MULTI || user?.admin) ? { node: process.versions.node, os: `${os.type()} ${os.release()}`, arch: process.arch, docker: fs.existsSync('/.dockerenv'), startedAt: STARTED_AT, uptime: Math.round(process.uptime()) } : {}),
      mode: DEMO ? 'demo' : MULTI ? 'multi' : 'single', users: MULTI && user?.admin ? users.list().length : null,
      sso: oidc.enabled, passwordSignIn: MULTI ? LOCAL_LOGIN : null, publicUrl: !DEMO && !shareBlocker(oidc.publicUrl),
      history: await ws.history.init(),
      notes: list.files.length, folders: list.folders.length,
      accounts: ws.config.get().accounts.filter((a) => a.url && a.calendarUrl).length,
    };
  },
  // Check now, from Settings → About: anyone signed in; GitHub is still asked at most once a
  // minute for the whole server (FORCED_GAP), however many people press it.
  'POST /api/about/update-check': async () => {
    if (DEMO) throw new AuthError('Not in the demo', 403);
    await updates.refresh({ force: true });
    return updateStatus();
  },
  'GET /api/tasks/all': ({ ws }) => ws.index.allTasks(),
  // A ```tasks block: the tasks its lines ask for (public/shared/task-list-query.js). `today` and `week`
  // (the week's first day, 0 = Sunday) are the browser's.
  'GET /api/tasks/list': ({ ws }, q) => {
    const today = /^\d{4}-\d{2}-\d{2}$/.test(q.get('today') || '') ? q.get('today') : ws.index.today();
    const query = parseTaskList(q.get('q') || '');
    if (query.errors.length) throw Object.assign(new Error(query.errors[0].message), { status: 400 });
    return runTaskList(query, ws.index.listTasks(), { today, weekStart: /^[0-6]$/.test(q.get('week') || '') ? +q.get('week') : 1, syncTags: new Set(ws.index.tagOpts.itemTags.map(normTag)) });
  },
  // The sidebar's overdue number; `today` is the browser's own date (it may be in another time zone).
  'GET /api/tasks/overdue': ({ ws }, q) => {
    const today = /^\d{4}-\d{2}-\d{2}$/.test(q.get('today') || '') ? q.get('today') : ws.index.today();
    return { overdue: ws.index.overdueCount(today) };
  },
  // ---- habits: repeating tasks and how well they get done (public/habits.js)
  'GET /api/habits': ({ ws }) => { needFeature(ws, 'habits'); ws.checkGoals(); return { today: ws.index.today(), habits: ws.index.habits({ scope: ws.config.get().habitScope }) }; },
  'POST /api/habits/mark': ({ ws }, q, body) => {
    needFeature(ws, 'habits');
    const key = habitKeyOf(ws, body), day = String(body.day || ''), today = ws.index.today();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day > today || day < addDays(today, -HABIT_DAYS_BACK)) throw Object.assign(new Error('Pick a day up to today, at most two years back'), { status: 400 });
    ws.index.habitMark(key, day, body.done === true);
    return { ok: true };
  },
  'POST /api/habits/skip': ({ ws }, q, body) => {
    needFeature(ws, 'habits');
    const key = habitKeyOf(ws, body), occ = String(body.occ || ''), today = ws.index.today();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(occ) || occ < addDays(today, -HABIT_DAYS_BACK) || occ > addDays(today, HABIT_DAYS_BACK)) throw Object.assign(new Error('Which day?'), { status: 400 });
    ws.index.habitSkip(key, occ, body.undo === true);
    return { ok: true };
  },
  'POST /api/habits/hide': ({ ws }, q, body) => {
    needFeature(ws, 'habits');
    ws.index.habitHide(habitKeyOf(ws, body), body.hidden === true);
    return { ok: true };
  },
  // Edit goal… renamed a habit without a ^id, so its key changed: carry its log over to the new key.
  // `to` must be a habit now and `from` must not be one any more (two live habits never merge); this
  // only moves rows that are already there, so it can't grow the log.
  'POST /api/habits/rekey': ({ ws }, q, body) => {
    needFeature(ws, 'habits');
    const to = habitKeyOf(ws, { key: body.to }), from = String(body.from || '');
    if (!from || from.length > 2000 || from === to) throw Object.assign(new Error('Which habit?'), { status: 400 });
    if (ws.index.habits().some((h) => h.key === from)) throw Object.assign(new Error('That habit is still in its note'), { status: 409 });
    ws.index.habitRekey(from, to);
    return { ok: true };
  },
  // ---- the README, for Help
  'GET /api/readme': () => {
    try { return { markdown: fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8') }; } catch { return { markdown: null }; }
  },
  // ---- the changelog, for Settings → About
  'GET /api/changelog': () => {
    try { return { markdown: fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8') }; } catch { return { markdown: null }; }
  },
  // ---- public links
  'GET /api/shares': ({ user }) => {
    const blocker = shareBlocker(oidc.publicUrl);
    return { blocker, shares: blocker ? [] : shares.list(owner(user)).map(shareInfo) };
  },
  'POST /api/shares': ({ ws, user }, q, body) => {
    needFeature(ws, 'publicLinks');
    const blocker = shareBlocker(oidc.publicUrl);
    if (blocker) throw Object.assign(new Error(blocker), { status: 400 });
    const rel = String(body.path || '').replace(/^\/+|\/+$/g, '');
    let st;
    try { st = fs.statSync(ws.vault.resolve(rel)); } catch { throw Object.assign(new Error('That note or folder no longer exists'), { status: 404 }); }
    if (st.isFile() && !rel.toLowerCase().endsWith('.md')) throw Object.assign(new Error('Only notes and folders can be shared'), { status: 400 });
    return shareInfo(shares.create(owner(user), rel, st.isDirectory() ? 'folder' : 'note'));
  },
  'PUT /api/shares': ({ ws, user }, q, body) => {
    needFeature(ws, 'publicLinks');
    const s = shares.setEdit(owner(user), String(body.token || ''), !!body.edit);
    if (!s) throw Object.assign(new Error('That link no longer exists'), { status: 404 });
    closePublic(ws, s.token);
    return shareInfo(s);
  },
  'DELETE /api/shares': ({ ws, user }, q) => {
    const ok = shares.remove(owner(user), q.get('token'));
    if (ok) closePublic(ws, q.get('token'));
    return { ok };
  },
  // Admins: everyone's links, by user, and stopping any of them.
  'GET /api/shares/all': ({ user }) => {
    admin(user);
    const blocker = shareBlocker(oidc.publicUrl);
    return { blocker, users: blocker ? [] : shares.byOwner().map((g) => ({ owner: g.owner, shares: g.shares.map(shareInfo) })) };
  },
  'DELETE /api/shares/all': ({ user }, q) => {
    admin(user);
    const s = shares.get(q.get('token'));
    if (!s) return { ok: false };
    const ok = shares.remove(s.owner, s.token);
    const ws = MULTI ? workspaces.get(s.owner) : single;
    if (ok && ws) closePublic(ws, s.token);
    return { ok };
  },
  // ---- folders shared with other people here (server/folder-shares.js; a shared note's own requests are
  // answered by folderShares.handle before these routes are looked at)
  'GET /api/folder-shares': ({ ws, user }) => { needSharing(ws); return folderShares.overview(user, ws); },
  'POST /api/folder-shares': ({ ws, user }, q, body) => { needSharing(ws); return folderShares.share(user, ws, body); },
  'PUT /api/folder-shares': ({ ws, user }, q, body) => { needSharing(ws); return folderShares.setEdit(user, body); },
  'DELETE /api/folder-shares': ({ ws, user }, q) => { needSharing(ws); return folderShares.end(user, q.get('id')); },
  // ---- the vault's .trash folder
  'GET /api/trash': ({ ws }) => ws.vault.listTrash(),
  'POST /api/trash/restore': ({ ws, user }, q, body) => ({ path: ws.vault.restoreTrash(String(body.name || '')) }),
  'DELETE /api/trash': ({ ws }, q) => ({ deleted: ws.vault.deleteTrash(String(q.get('name') || '')) }),
  'POST /api/folder': ({ ws }, q, body) => { ws.vault.mkdir(String(body.path)); return { ok: true }; },
  'GET /api/search': ({ ws }, q) => ws.index.search(q.get('q') || ''),
  'GET /api/backlinks': ({ ws }, q) => ws.index.backlinks(q.get('path') || ''),
  // ---- writing tools (public/writing-tools.js): unlinked mentions of a note, and words written per day
  'GET /api/writing/mentions': ({ ws }, q) => { needFeature(ws, 'mentions'); return ws.index.mentions(q.get('path') || ''); },
  'GET /api/writing/stats': ({ ws }) => { needFeature(ws, 'writingStats'); return ws.index.writingStats(); },
  'GET /api/config': ({ ws }) => ({ ...ws.config.public(), featureNeeds: featureNeeds() }),
  'PUT /api/config': ({ ws, user }, q, body) => {
    const c = ws.updateConfig(body);
    if (MULTI && body.features) folderShares.featuresChanged(user.name);
    return { ...c, featureNeeds: featureNeeds() };
  },
  'POST /api/caldav/discover': async ({ ws, user }, q, body) => {
    const saved = body.accountId ? ws.config.account(body.accountId) : null;
    const client = new CalDAV({
      owner: user?.name ?? null,
      url: body.url || saved?.url,
      username: body.username ?? saved?.username,
      password: body.password || savedPassword(saved, body.url || saved?.url),
    });
    return { calendars: await client.discover(body.kind === 'VEVENT' ? 'VEVENT' : 'VTODO') };
  },
  'POST /api/caldav/calendars': async ({ ws, user }, q, body) => {
    const saved = body.accountId ? ws.config.account(body.accountId) : null;
    const client = new CalDAV({
      owner: user?.name ?? null,
      url: body.url || saved?.url,
      username: body.username ?? saved?.username,
      password: body.password || savedPassword(saved, body.url || saved?.url),
    });
    return await client.createCalendar(body.name);
  },
  // ---- calendar events (VEVENT) in each account's events calendar: see server/events.js
  'GET /api/calendar/events': async ({ ws, user }, q) => {
    needFeature(ws, 'calendar');
    const from = new Date(q.get('from') || ''), to = new Date(q.get('to') || '');
    if (Number.isNaN(+from) || Number.isNaN(+to) || to <= from || to - from > 100 * 86400000) throw Object.assign(new Error('Bad date range'), { status: 400 });
    const accounts = ws.config.get().accounts.filter((a) => a.url && a.eventsUrl);
    // From the stored copy (filled on first look); a copy older than a few minutes is refreshed in the
    // background, and open Calendars reload when it changed (the 'events' stream event).
    const { events, errors } = await ws.events.list(accounts, from, to);
    ws.events.refreshAll(accounts);
    return { events: events.map(withNoteId), errors, calendars: accounts.map((a) => ({ account: a.id, name: a.name, calendar: a.eventsName || a.name })) };
  },
  // Meeting notes: which notes belong to an event (the browser matches them to the events it shows).
  'GET /api/calendar/event-notes': ({ ws }) => { needFeature(ws, 'calendar'); needFeature(ws, 'meetingNotes'); return ws.index.eventNotes(); },
  'POST /api/calendar/events': async ({ ws, user }, q, body) => {
    needFeature(ws, 'calendar');
    const a = eventsAccount(ws, body.account);
    const { uid, ics } = buildEvent(body);
    const url = new URL(encodeURIComponent(uid) + '.ics', a.eventsUrl.replace(/\/?$/, '/')).href;
    const { etag } = await new CalDAV({ ...a, owner: user?.name ?? null }).put(url, ics, { create: true });
    const rows = eventsFromICS(ics, { href: new URL(url).pathname, etag, account: a.id });
    ws.events.put(a, rows[0].href, rows);
    return withNoteId(rows[0]);
  },
  'PUT /api/calendar/events': async ({ ws, user }, q, body) => {
    needFeature(ws, 'calendar');
    const a = eventsAccount(ws, body.account);
    const url = eventUrl(a, body.href);
    const client = new CalDAV({ ...a, owner: user?.name ?? null });
    const cur = await client.get(url);
    const ics = changeEvent(cur.ics, body);
    const { etag } = await client.put(url, ics, { etag: cur.etag || undefined });
    const rows = eventsFromICS(ics, { href: body.href, etag, account: a.id });
    ws.events.put(a, body.href, rows);
    return withNoteId(rows[0]);
  },
  'DELETE /api/calendar/events': async ({ ws, user }, q) => {
    needFeature(ws, 'calendar');
    const a = eventsAccount(ws, q.get('account'));
    await new CalDAV({ ...a, owner: user?.name ?? null }).delete(eventUrl(a, q.get('href')));
    ws.events.remove(a, q.get('href'));
    return { ok: true };
  },
  // ---- recently deleted synced tasks (kept 30 days)
  'GET /api/deleted': ({ ws }) => {
    const names = new Map(ws.config.get().accounts.map((a) => [a.id, a.name]));
    return ws.index.listDeleted().map(({ line, ...d }) => ({ ...d, accountName: names.get(d.account) || null }));
  },
  'POST /api/deleted/restore': async ({ ws }, q, body) => ws.sync.restore(Number(body.id)),
  'DELETE /api/deleted': ({ ws }, q) => {
    if (q.get('id') === 'all') ws.index.clearDeleted();
    else ws.index.removeDeleted(Number(q.get('id')));
    return { ok: true };
  },
  'GET /api/sync': ({ ws }) => ws.sync.status,
  // The last runs of one account's sync, newest first: what was sent and received, and any errors.
  'GET /api/sync/history': ({ ws }, q) => {
    const id = String(q.get('account') || '');
    if (!ws.config.get().accounts.some((a) => a.id === id)) throw Object.assign(new Error('No such account'), { status: 404 });
    return ws.sync.syncHistory(id);
  },
  'POST /api/sync': async ({ ws }, q, body) => {
    // Save sends the note it was holding along with the sync, so the release can't arrive after it.
    if (body.release) { try { ws.holds.delete(ws.vault.rel(ws.vault.resolve(String(body.release), { md: true }))); } catch {} }
    try {
      return { ok: true, result: await ws.sync.run({ force: !!body.force, background: !!body.background && !body.release }) };
    } catch (e) {
      return { ok: false, error: e.message, needsForce: !!e.needsForce, result: e.result };
    }
  },

  // ---- signed-in user
  'GET /api/account/profile': ({ user }) => { signedIn(user); return profiles.own(user); },
  'PUT /api/account/profile': ({ user }, q, body) => {
    signedIn(user);
    const r = profiles.update(user.name, { displayName: body.displayName, email: body.email, avatar: body.avatar });
    folderShares.profileChanged(user.name);
    return r;
  },
  'PUT /api/account/password': ({ user, req, res }, q, body) => {
    if (!LOCAL_LOGIN) throw new AuthError('Password sign-in is turned off on this server');
    const key = `${clientIp(req)}|${user.name}`;
    pwLimiter.check(key);
    if (user.hash && !users.verify(user.name, String(body.current || ''))) { pwLimiter.fail(key); throw new AuthError('Current password is wrong', 403); }
    pwLimiter.ok(key);
    users.update(user.name, { password: String(body.password || '') }); // signs out every other session…
    res.setHeader('Set-Cookie', sessionCookie(req, sessions.create(user.name))); // …but keeps this one
    return { ok: true };
  },

  // ---- branding (server-wide: admins, or anyone in single-user mode)
  'PUT /api/branding': ({ user }, q, body) => { if (MULTI) admin(user); return branding.update(body); },
  // ---- admin: single sign-on
  'GET /api/admin/sso': ({ user, req }) => { admin(user); return ssoState(req); },
  'PUT /api/admin/sso': ({ user, req }, q, body) => {
    admin(user);
    const v = (k) => (body[k] === undefined ? undefined : String(body[k] ?? '').trim());
    // Never leave the admin making the change unable to sign in.
    const issuerOff = v('TICKMARK_OIDC_ISSUER') === '' || (v('TICKMARK_OIDC_ISSUER') === undefined && !oidc.enabled);
    const passwordsOff = /^(0|false|no|off)$/i.test(v('TICKMARK_LOCAL_LOGIN') ?? (LOCAL_LOGIN ? 'true' : 'false'));
    if (passwordsOff && issuerOff) throw new AuthError('Turning off both SSO and password sign-in would lock everyone out');
    if (passwordsOff && !user.oidc) throw new AuthError('Sign in with SSO once before turning off password sign-in, so you can still get in');
    if (issuerOff && oidc.enabled && !user.hash) throw new AuthError('Set a password for yourself (Your account) before turning SSO off, or you couldn’t sign in afterwards');
    const patch = {};
    for (const f of SSO_FIELDS) if (body[f.key] !== undefined) patch[f.key] = body[f.key];
    serverSettings.save(patch);
    applyAuth();
    console.log(`SSO settings changed by ${user.name}: ${oidc.enabled ? `on, via ${oidc.issuer}` : 'off'}`);
    return ssoState(req);
  },
  'POST /api/admin/sso/test': async ({ user }, q, body) => {
    admin(user);
    const probe = new OIDC({ TICKMARK_OIDC_ISSUER: String(body.issuer || '').trim() || oidc.issuer, TICKMARK_OIDC_CLIENT_ID: 'probe' });
    if (!probe.issuer) throw new AuthError('Enter the issuer URL first');
    try {
      const doc = await probe.discover();
      return { ok: true, issuer: doc.issuer, scopes: doc.scopes_supported || null, claims: doc.claims_supported || null };
    } catch (e) { return { ok: false, error: e.message }; }
  },

  // ---- admin: users
  // ---- attachments: files pasted or dropped into notes (Settings → Attachments)
  'GET /api/attachments': ({ ws }) => {
    const notes = ws.vault.list().files.map((f) => { try { return { path: f.path, content: ws.vault.read(f.path).content }; } catch { return null; } }).filter(Boolean);
    return ws.attachments.list(notes);
  },
  'POST /api/attachments': ({ ws }, q, body) => {
    const m = String(body.data || '').match(/^(?:data:[^;,]*;base64,)?([A-Za-z0-9+/=\s]+)$/);
    if (!m) throw new AttachmentError('Send { name, data } with the file as base64');
    const note = typeof body.note === 'string' && ws.vault.exists(body.note) ? ws.vault.rel(ws.vault.resolve(body.note)) : null;
    return ws.attachments.add(String(body.name || 'file'), Buffer.from(m[1], 'base64'), { note });
  },
  'PUT /api/attachments': ({ ws }, q, body) => {
    const from = String(body.from || '');
    const info = ws.attachments.rename(from, String(body.to || ''));
    // Links to it in notes follow the new name.
    const olds = [`/attachments/${encodeURIComponent(from)}`, `/attachments/${from}`];
    let notes = 0;
    if (info.name !== from) {
      for (const f of ws.vault.list().files) {
        if (ws.vault.modify(f.path, (t) => { let n = t; for (const o of olds) n = n.split(o + ')').join(info.url + ')').split(o + '>').join(info.url + '>'); return n; })) notes++;
      }
    }
    return { ...info, notes };
  },
  'DELETE /api/attachments': ({ ws }, q) => { ws.attachments.remove(String(q.get('name') || '')); return { ok: true }; },
  // ---- personal API tokens (Settings → API)
  'GET /api/tokens': ({ user }) => tokens.list(owner(user)),
  'POST /api/tokens': ({ user }, q, body) => tokens.create(owner(user), { name: body.name, scope: body.scope, days: body.days }),
  'DELETE /api/tokens': ({ user }, q) => { tokens.remove(owner(user), String(q.get('id') || '')); return { ok: true }; },
  'GET /api/users': ({ user }) => { admin(user); return users.list().map(publicUser); },
  'POST /api/users': ({ user }, q, body) => {
    admin(user);
    if (!body.password && !oidc.enabled) throw new AuthError('Set a password (SSO is not configured, so it is the only way to sign in)');
    if (!users.get(normName(body.name))) archiveUserFolders(normName(body.name), { dataRoot: DATA, vaultRoot: VAULT }); // leftovers of an earlier user of that name
    const u = users.add({ name: body.name, password: body.password || null, admin: !!body.admin });
    return publicUser(u);
  },
  'PUT /api/users': ({ user }, q, body) => {
    admin(user);
    const patch = {};
    if (body.admin !== undefined) {
      if (normName(body.name) === user.name && !body.admin) throw new AuthError("You can't remove your own admin rights");
      patch.admin = !!body.admin;
    }
    if (body.password) patch.password = String(body.password);
    if (body.unlinkSso) { patch.oidc = null; patch.idp = null; } // what the provider said goes with it
    // Pair this user with an SSO account: either the one another user is signed in with (that user
    // loses it and is signed out), or one that hasn't signed in yet, by its username or email.
    if (body.pairWith !== undefined || body.ssoPending !== undefined) {
      const target = users.get(body.name);
      if (!target) throw new AuthError('No such user', 404);
      if (target.oidc && !body.unlinkSso) throw new AuthError(`${target.name} is already linked to an SSO account; unlink it first`);
      if (body.pairWith) {
        const from = users.get(body.pairWith);
        if (!from?.oidc) throw new AuthError(`${body.pairWith} isn't signed in with SSO`);
        if (from.name === target.name) throw new AuthError('Pick another user');
        const link = from.oidc;
        users.update(from.name, { oidc: null, idp: null });
        sessions.destroyUser(from.name);
        patch.oidc = link; patch.oidcPending = null;
      } else {
        const v = String(body.ssoPending || '').trim().toLowerCase().slice(0, 120);
        if (v && !/^[^\s]+$/.test(v)) throw new AuthError('Give the SSO username or email, without spaces');
        patch.oidcPending = v || null;
      }
    }
    return publicUser(users.update(body.name, patch));
  },
  'DELETE /api/users': ({ user }, q) => {
    admin(user);
    const name = normName(q.get('name'));
    if (name === user.name) throw new AuthError("You can't remove yourself");
    const old = users.get(name);
    users.remove(name);
    profiles.removeFiles(name);
    sessions.destroyUser(name);
    shares.removeOwner(name);
    tokens.removeOwner(name);
    folderShares.userRemoved(name);
    closeWorkspace(name);
    // Kept, but moved aside, so a new user with this name starts empty.
    const moved = archiveUserFolders(name, { dataRoot: DATA, vaultRoot: VAULT, vault: old?.vault });
    if (moved.length) console.log(`Removed user ${name}; their folders were moved to ${moved.join(', ')}`);
    return { ok: true };
  },
};
const owner = (user) => (MULTI ? user.name : null);
const shareInfo = ({ owner: _, ...s }) => ({ ...s, url: `${oidc.publicUrl}/s/${s.token}` });

/**
 * What a public link shows: the note, or for a folder its notes and (with `sub`) one of them.
 * Anything wrong (unknown token, sharing no longer possible, path outside the folder) is a plain 404.
 */
function publicShare(token, sub) {
  const gone = () => { throw Object.assign(new Error("This link doesn't exist, or is no longer shared."), { status: 404 }); };
  const s = shares.get(token);
  if (!s || shareBlocker(oidc.publicUrl)) gone();
  if (MULTI ? !s.owner || !users.get(s.owner) : s.owner !== null) gone();
  const ws = workspaceFor(s.owner ?? undefined);
  if (!featureOn(ws, 'publicLinks')) gone(); // the owner switched public links off: every link stops
  const read = (rel) => { try { return ws.vault.read(rel).content; } catch { return gone(); } };
  const name = (rel) => rel.split('/').pop().replace(/\.md$/i, '');
  const edit = !!s.edit && collabOn(ws); // guests editing is live collaboration: read-only without it
  if (s.kind === 'note') return { kind: 'note', name: name(s.path), content: read(s.path), edit, rel: s.path, ws };
  const files = ws.vault.list().files.map((f) => f.path).filter((p) => p.startsWith(s.path + '/'))
    .map((p) => p.slice(s.path.length + 1)).sort((a, b) => a.localeCompare(b));
  if (!files.length && !fs.existsSync(ws.vault.resolve(s.path))) gone();
  const out = { kind: 'folder', name: name(s.path), files, path: null, content: null, edit, ws };
  if (sub) {
    if (!files.includes(sub)) gone();
    out.path = sub;
    out.rel = s.path + '/' + sub;
    out.content = read(out.rel);
  }
  return out;
}

function needSharing(ws) { if (!folderShares.on(ws)) throw Object.assign(new Error('Shared folders and notes is switched off (Settings → Features)'), { status: 404 }); }
function admin(user) { if (!user?.admin) throw new AuthError('Only admins can do that', 403); }

function ssoState(req) {
  return {
    ...serverSettings.describe(),
    enabled: oidc.enabled,
    encrypted: cipher.enabled,
    redirectUri: oidc.redirectUri(origin(req)),
    suggestedPublicUrl: origin(req),
    problem: serverSettings.problem,
  };
}

// Routes that work without a session.
const authRoutes = {
  // Branding shows on the sign-in screen too.
  'GET /api/branding': () => branding.public(),
  'GET /api/version': () => ({ build: BUILD }),
  'GET /api/auth/me': ({ req, res }) => {
    if (DEMO) { demo.get(req, res); return { mode: 'single', demo: demo.info() }; } // makes the sandbox now, before the app's other calls race to
    if (!MULTI) return { mode: 'single', canSetup: true };
    const u = sessionUser(req);
    return {
      mode: 'multi', user: u ? publicUser(u) : null, localLogin: LOCAL_LOGIN,
      sso: oidc.enabled ? { label: oidc.label } : null,
    };
  },
  'POST /api/auth/login': ({ req, res }, q, body) => {
    if (!MULTI) throw new AuthError('Tickmark is in single-user mode', 404);
    if (!LOCAL_LOGIN) throw new AuthError('Password sign-in is turned off on this server; use SSO', 403);
    const ip = clientIp(req);
    limiter.check(ip);
    const u = users.verify(String(body.username || '').trim(), String(body.password || ''));
    if (!u) { limiter.fail(ip); throw new AuthError('Wrong user name or password', 401); }
    limiter.ok(ip);
    res.setHeader('Set-Cookie', sessionCookie(req, sessions.create(u.name)));
    return { user: publicUser(u) };
  },
  // Turning sign-in on from the browser: the first admin takes over the single-user notes and settings.
  // No session is issued: the browser that did this signs in like everyone else, which also confirms
  // the new password works.
  'POST /api/setup/admin': ({ req }, q, body) => {
    if (MULTI) throw new AuthError('Sign-in is already on', 409);
    if (AUTH_USER && !checkBasic(req)) throw new AuthError('Not signed in', 401);
    const u = users.add({ name: body.name, password: String(body.password || ''), admin: true });
    single?.close();
    single = null;
    adoptLegacy(u);
    applyAuth();
    console.log(`Sign-in turned on: ${u.name} created as admin from Settings`);
    return { user: publicUser(u) };
  },
  'POST /api/auth/logout': ({ req, res }) => {
    if (!MULTI) return { ok: true };
    const token = cookies(req)[COOKIE];
    if (token) sessions.destroy(token);
    res.setHeader('Set-Cookie', cookie(req, COOKIE, '', { maxAge: 0 }));
    return { ok: true };
  },
};

async function handleOidc(req, res, url) {
  const fail = (msg) => redirect(res, '/?login_error=' + encodeURIComponent(msg), { 'Set-Cookie': cookie(req, 'tm_oidc', '', { maxAge: 0, path: '/auth/oidc' }) });
  if (!oidc.enabled) return json(res, 404, { error: 'SSO is not configured' });
  try {
    if (url.pathname === '/auth/oidc/login') {
      const { url: to, state } = await oidc.start(origin(req));
      return redirect(res, to, { 'Set-Cookie': cookie(req, 'tm_oidc', state, { maxAge: 600, path: '/auth/oidc' }) });
    }
    if (url.pathname === '/auth/oidc/callback') {
      const claims = await oidc.finish(url.searchParams, cookies(req).tm_oidc);
      const u = await oidcSignIn(claims);
      return redirect(res, '/', { 'Set-Cookie': [sessionCookie(req, sessions.create(u.name)), cookie(req, 'tm_oidc', '', { maxAge: 0, path: '/auth/oidc' })] });
    }
    return json(res, 404, { error: 'Not found' });
  } catch (e) {
    if (!(e instanceof OIDCError) && !(e instanceof AuthError)) console.error('SSO sign-in failed:', e);
    else console.warn('SSO sign-in failed:', e.message);
    return fail(e.message);
  }
}

/**
 * The REST API (server/api.js). A script signs in with a personal token (`Authorization: Bearer tm_…`,
 * made in Settings → API); the app's own pages (Settings → API's "Try it") use their session.
 */
async function handleApi(req, res, url) {
  try {
    if (DEMO) return json(res, 404, { error: "The API isn't available in the demo" });
    const ep = apiEndpoint(req.method, url.pathname);
    let user = null, who;
    const bearer = /^Bearer\s/i.test(req.headers.authorization || '');
    if (bearer) {
      const t = tokens.check(req.headers.authorization);
      // A token belongs to a user (or, with sign-in off, to the one-user setup): it stops when they do.
      const u = t && (MULTI ? users.get(t.owner) : t.owner === null ? {} : null);
      if (!t || !u) return json(res, 401, { error: 'That token is not valid (deleted, expired, or mistyped)' }, { 'WWW-Authenticate': 'Bearer' });
      user = MULTI ? u : null;
      who = { name: MULTI ? u.name : null, via: 'token', token: t.name, scope: t.scope };
      if (ep && ep.scope === 'write' && t.scope !== 'write') return json(res, 403, { error: 'This token can only read' });
    } else {
      if (!MULTI && !checkBasic(req)) { res.writeHead(401, { 'WWW-Authenticate': 'Bearer, Basic realm="Tickmark"' }); return res.end('Authentication required'); }
      user = MULTI ? sessionUser(req) : null;
      if (MULTI && !user) return json(res, 401, { error: 'Send a token: Authorization: Bearer tm_… (Settings → API)' }, { 'WWW-Authenticate': 'Bearer' });
      who = { name: user?.name ?? null, via: 'session', scope: 'write' };
    }
    if (!ep) return json(res, 404, { error: 'Unknown endpoint (GET /api/v1 lists them)' });
    const body = ['POST', 'PUT'].includes(req.method) ? await readBody(req, 6 * 1024 * 1024) : {};
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw Object.assign(new Error('Send a JSON object'), { status: 400 });
    const ws = workspaceFor(user?.name);
    if (!featureOn(ws, 'api')) return json(res, 404, { error: 'The API is switched off (Settings → Features)' });
    const onTrash = (p) => { const rel = ws.vault.rel(ws.vault.resolve(p)); shares.removed(owner(user), rel); if (MULTI) folderShares.removed(user.name, rel); };
    json(res, 200, await ep.run({ ws, user, who, onTrash }, url.searchParams, body));
  } catch (e) {
    const known = e instanceof CalDAVError || Number.isInteger(e.status);
    const status = e instanceof CalDAVError ? (e.status === 403 ? 403 : 502) : known ? e.status : 500;
    if (!known) console.error(e);
    json(res, status, { error: known ? e.message : 'Something went wrong (see the server log)' });
  }
}

/** A file pasted into a note: for whoever's signed in (or holds a token), from their own vault. */
function serveAttachment(req, res, url) {
  let name;
  try { name = decodeURIComponent(url.pathname.slice('/attachments/'.length)); } catch { return json(res, 400, { error: 'Bad name' }); }
  let ws;
  if (DEMO) ws = demo.get(req, res);
  else {
    const t = /^Bearer\s/i.test(req.headers.authorization || '') ? tokens.check(req.headers.authorization) : null;
    let user = null;
    if (t) { user = MULTI ? users.get(t.owner) : null; if (MULTI ? !user : t.owner !== null) return json(res, 401, { error: 'Not signed in' }); }
    else if (MULTI) { user = sessionUser(req); if (!user) return json(res, 401, { error: 'Not signed in' }); }
    else if (!checkBasic(req)) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Tickmark"' }); return res.end('Authentication required'); }
    ws = workspaceFor(user?.name);
  }
  if (!ws.attachments.serve(name, res, { download: url.searchParams.has('download') })) json(res, 404, { error: 'No such attachment' });
}

/** An attachment on a public page: only one that a note the link shares actually links to. */
function publicAttachment(req, res, token, raw) {
  try {
    const name = decodeURIComponent(raw);
    const s = shares.get(token);
    publicShare(token, null); // validates the link
    const ws = workspaceFor(s.owner ?? undefined);
    const notes = s.kind === 'note' ? [s.path] : ws.vault.list().files.map((f) => f.path).filter((p) => p.startsWith(s.path + '/'));
    // It must have been pasted into one of the shared notes (so a guest who can edit one can't link
    // in the owner's other files), and still be linked from one of them.
    const from = ws.attachments.origin(name);
    const needles = [`/attachments/${encodeURIComponent(name)}`, `/attachments/${name}`];
    const used = from && notes.includes(from) &&
      notes.some((p) => { try { const c = ws.vault.read(p).content; return needles.some((n) => c.includes(n)); } catch { return false; } });
    if (!used || !ws.attachments.serve(name, res)) json(res, 404, { error: 'Not found' });
  } catch (e) { json(res, e.status || 404, { error: e.status ? e.message : 'Not found' }); }
}

const backupsRunning = new Set(); // user names with a backup download in progress (see /api/backup)
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (!allowedHost(req)) {
    return json(res, 421, { error: `Tickmark doesn't answer to the name ${String(req.headers.host).replace(/[^\w.:-]/g, '')} without sign-in. Add it to TICKMARK_ALLOWED_HOSTS, or turn sign-in on.` });
  }
  if (!sameOrigin(req)) return json(res, 403, { error: "Requests from other sites aren't allowed" });
  // Public links: no sign-in, read-only, and nothing else of the instance is reachable through them.
  if (DEMO && (/^\/s\//.test(url.pathname) || url.pathname.startsWith('/api/public/'))) return json(res, 404, { error: 'Public links are off in the demo' });
  if (req.method === 'GET' && /^\/s\/[\w-]+(\/.*)?$/.test(url.pathname)) return serveShareShell(res);
  const pubEvents = req.method === 'GET' && url.pathname.match(/^\/api\/public\/([\w-]+)\/events$/);
  if (pubEvents) return publicEvents(req, res, pubEvents[1], url.searchParams.get('path'));
  const pubPresence = req.method === 'POST' && url.pathname.match(/^\/api\/public\/([\w-]+)\/presence$/);
  if (pubPresence) {
    // Someone editing through an editable link: where their caret is, so others see it (as a guest).
    try {
      const { ws, rel, edit } = publicShare(pubPresence[1], url.searchParams.get('path'));
      if (!edit) throw Object.assign(new Error('This link is read-only'), { status: 403 });
      if (!rel) throw Object.assign(new Error('Open one of the folder\'s notes first'), { status: 400 });
      const body = await readBody(req, 4096);
      const id = String(body.id || '').slice(0, 64);
      if (!id) throw Object.assign(new Error('Missing id'), { status: 400 });
      // Only a page with this note's live stream open has a caret (so the number of guests is bounded).
      if (![...ws.publicClients].some((c) => c.pid === 'g-' + id && c.path === rel)) throw Object.assign(new Error('Open the page first'), { status: 409 });
      const int = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
      ws.setPresence({ id: 'g-' + id, path: rel, line: int(body.line), col: int(body.col), name: 'Guest', device: deviceName(req.headers['user-agent']), guest: true });
      return json(res, 200, { ok: true }, { 'X-Robots-Tag': 'noindex' });
    } catch (e) {
      if (!e.status) console.error(e);
      return json(res, e.status || 500, { error: e.status ? e.message : 'Something went wrong' });
    }
  }
  const pub = (req.method === 'GET' || req.method === 'PUT') && url.pathname.match(/^\/api\/public\/([\w-]+)$/);
  if (pub) {
    try {
      const { ws, rel, ...data } = publicShare(pub[1], url.searchParams.get('path'));
      if (req.method === 'PUT') {
        // An editable link: save the shared note (merged with changes made meanwhile), nothing else.
        if (!data.edit) throw Object.assign(new Error('This link is read-only'), { status: 403 });
        if (!rel) throw Object.assign(new Error('Open one of the folder\'s notes first'), { status: 400 });
        const body = await readBody(req, 6 * 1024 * 1024);
        const content = String(body.content ?? '');
        if (content.length > 2 * 1024 * 1024) throw Object.assign(new Error('That note is too large'), { status: 413 });
        const r = ws.vault.save(rel, content, { baseContent: typeof body.baseContent === 'string' ? body.baseContent : null });
        return json(res, 200, { merged: r.merged, conflicts: r.conflicts || 0, content: r.merged ? r.content : content }, { 'X-Robots-Tag': 'noindex' });
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
      // An editable link files finished items like the owner's app does.
      const moveCompleted = data.edit ? ws.config.get().moveCompleted !== false : undefined;
      return res.end(JSON.stringify({ ...data, moveCompleted, diagrams: ws.config.get().prefs?.diagrams === true, brand: branding.public() }));
    } catch (e) {
      if (!e.status) console.error(e);
      return json(res, e.status || 500, { error: e.status ? e.message : 'Something went wrong' });
    }
  }
  if (url.pathname === '/api/v1' || url.pathname.startsWith('/api/v1/')) return handleApi(req, res, url);
  if (req.method === 'GET' && url.pathname.startsWith('/attachments/')) return serveAttachment(req, res, url);
  const pubAttach = req.method === 'GET' && url.pathname.match(/^\/api\/public\/([\w-]+)\/attachments\/([^/]+)$/);
  if (pubAttach) return publicAttachment(req, res, pubAttach[1], pubAttach[2]);
  // The app's own scripts, styles and icons are public (a public link's page needs them, and they're
  // the published source anyway); the app page itself and everything under /api/ still ask for the password.
  const asset = req.method === 'GET' && !url.pathname.startsWith('/api/') && !url.pathname.startsWith('/auth/') &&
    !!path.extname(url.pathname) && !/^\/index\.html$/i.test(url.pathname);
  if (!MULTI && !asset && !checkBasic(req)) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Tickmark"' });
    return res.end('Authentication required');
  }
  if (url.pathname.startsWith('/auth/oidc/')) return handleOidc(req, res, url);
  // The app shell is public in multi-user mode (it shows the sign-in screen); data is not.
  if (!url.pathname.startsWith('/api/')) return serveStatic(req, res, url.pathname);

  const key = `${req.method} ${url.pathname}`;
  try {
    if (DEMO && demoBlocked(key)) return json(res, 403, { error: 'That isn\'t available in the demo' });
    if (authRoutes[key]) {
      const body = ['POST', 'PUT'].includes(req.method) ? await readBody(req, 64 * 1024) : {};
      return json(res, 200, await authRoutes[key]({ req, res }, url.searchParams, body));
    }
    const user = MULTI ? sessionUser(req) : null;
    if (MULTI && !user) return json(res, 401, { error: 'Not signed in' });

    const wsOf = () => (DEMO ? demo.get(req, res) : workspaceFor(user?.name));
    if (key === 'GET /api/avatar') {
      // Your own picture, an admin's view of anyone's, or someone you can share with; anything else is just "not found".
      const u = user && users.get(url.searchParams.get('user'));
      const may = u && (u.name === user.name || user.admin || folderShares.knows(user, u.name));
      if (!may || !profiles.serve(u, res)) json(res, 404, { error: 'Not found' });
      return;
    }
    if (url.pathname === '/api/events') {
      const ws = wsOf();
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`event: sync\ndata: ${JSON.stringify(ws.sync.status)}\n\n`);
      ws.clients.add(res);
      // Coming back after a while: check the CalDAV servers now rather than at the next tick.
      const reach = ws.sync.status.reach;
      if (ws.pingMs && !DEMO && (!reach || Date.now() - Date.parse(reach.at) > ws.pingMs)) ws.sync.ping().catch(() => {});
      res.write(`event: presence\ndata: ${JSON.stringify(ws.presenceState())}\n\n`);
      const pid = url.searchParams.get('pid');
      const ping = setInterval(() => res.write(': ping\n\n'), 25000);
      req.on('close', () => { ws.clients.delete(res); clearInterval(ping); if (pid) { ws.dropPresence(pid); if (MULTI) folderShares.leaveNotes(user, pid); } });
      return;
    }
    // ---- Backups (Settings → Backup): streamed zips, so not through json(). Your own notes for
    // everyone; the whole server (data folder and every vault) for admins, or the only user.
    if (key === 'GET /api/backup/notes' || key === 'GET /api/backup/server') {
      if (DEMO) return json(res, 403, { error: 'Backups aren\'t available in the demo' });
      if (key === 'GET /api/backup/server' && MULTI && !user.admin) return json(res, 403, { error: 'Only admins can download the server backup' });
      // One backup at a time per person: each one compresses a whole vault, so many at once would
      // tie up the server for everyone.
      const who = user?.name || '';
      if (backupsRunning.has(who)) return json(res, 429, { error: 'A backup is already being made: wait for that download to finish' });
      backupsRunning.add(who);
      try {
        if (key === 'GET /api/backup/notes') {
          const ws = wsOf();
          return await sendZip(res, backupName('notes', user?.name), notesFiles({ vaultDir: ws.vault.root, dataDir: ws.dataDir }));
        }
        return await sendZip(res, backupName('server'), serverFiles({ dataRoot: DATA, vaultRoot: VAULT, history: url.searchParams.get('history') === '1' }));
      } finally { backupsRunning.delete(who); }
    }
    // A picture or file in a note someone shared: streamed, so not through json().
    const sharedFile = MULTI && req.method === 'GET' && url.pathname.match(/^\/api\/folder-shares\/([\w-]{22})\/attachments\/([^/]+)$/);
    if (sharedFile) {
      let name;
      try { name = decodeURIComponent(sharedFile[2]); } catch { return json(res, 400, { error: 'Bad name' }); }
      needSharing(wsOf());
      return folderShares.attachment(user, sharedFile[1], name, res, { download: url.searchParams.has('download') });
    }
    const handler = routes[key];
    if (!handler) return json(res, 404, { error: 'Unknown endpoint' });
    if (!MULTI && /^\/api\/(users|account|admin)/.test(url.pathname)) {
      return json(res, 404, { error: 'Tickmark is in single-user mode' });
    }
    const body = ['POST', 'PUT'].includes(req.method) ? await readBody(req) : {};
    // The workspace opens on first use, so admin pages still work if a user's settings can't be
    // decrypted (that's exactly when an admin needs to fix the SSO settings).
    if (DEMO) {
      if (key === 'PUT /api/config' && body.accounts) throw Object.assign(new Error('CalDAV accounts are off in the demo'), { status: 403 });
      if (/^(PUT|POST) \/api\/(file|folder|trash\/restore|history\/restore|attachments)$/.test(key)) demo.checkSize(wsOf());
    }
    const ctx = { user, req, res, get ws() { return wsOf(); } };
    if (MULTI) {
      const r = folderShares.handle(key, { user, req, own: () => ctx.ws, deviceName }, url.searchParams, body);
      if (r?.merge) { const all = await handler(ctx, url.searchParams, body); return json(res, 200, { ...all, files: { ...all.files, ...r.merge } }); }
      if (r) return json(res, 200, r);
    }
    json(res, 200, await handler(ctx, url.searchParams, body));
  } catch (e) {
    const known = e instanceof CalDAVError || Number.isInteger(e.status);
    const status = e instanceof CalDAVError ? (e.status === 403 ? 403 : 502) : known ? e.status : 500;
    if (!known) console.error(e);
    // An unexpected error's message can hold server paths: the log has it, the browser gets less.
    json(res, status, { error: known ? e.message : 'Something went wrong (see the server log)', ...(e.needsForce ? { needsForce: true } : {}) });
  }
});

// `kill -USR2 <pid>` (or `docker exec tickmark kill -USR2 1`) syncs every user's notes now and logs when
// each is done: a way to get a current sync from the host without signing in.
process.on('SIGUSR2', async () => {
  const names = DEMO ? [] : MULTI ? users.list().map((u) => u.name) : [null];
  for (const name of names) {
    const tag = name ? `[${name}] ` : '';
    let ws;
    try { ws = workspaceFor(name ?? undefined); } catch (e) { console.log(`${tag}sync on signal: skipped (${e.message})`); continue; }
    if (!(ws.config.get().accounts || []).some((a) => a.url && a.calendarUrl)) { console.log(`${tag}sync on signal: no CalDAV account`); continue; }
    try {
      const r = await ws.sync.run();
      console.log(`${tag}sync on signal: done (${r.created} created, ${r.pushed} sent, ${r.pulled} received, ${r.imported} imported, ${r.deletedLocal + r.deletedRemote} deleted)`);
    } catch (e) { console.log(`${tag}sync on signal: failed (${e.message.split('\n')[0]})`); }
  }
  console.log('sync on signal: finished');
});

server.listen(PORT, HOST, () => {
  console.log(`Tickmark on http://${HOST}:${PORT}`);
  setTimeout(() => updates.refresh(), 15000).unref?.(); // first look for a newer version, shortly after start
  console.log(`  vault: ${VAULT}${MULTI ? '/<user>' : ''}`);
  console.log(`  data:  ${DATA}`);
  const syncEvery = globalSyncMinutes();
  if (syncEvery !== null) console.log(`  background sync: ${syncEvery ? `every ${syncEvery} min` : 'off'} for everyone (TICKMARK_SYNC_MINUTES)`);
  else if (process.env.TICKMARK_SYNC_MINUTES?.trim()) console.warn('  ⚠ TICKMARK_SYNC_MINUTES is not a number of minutes, so it is ignored');
  if (DEMO) {
    console.log(`  demo mode: a sandbox per visitor from ${demo.seed}, wiped after ${demo.idleMinutes} min idle (up to ${demo.max} at once)`);
  } else if (MULTI) {
    console.log(`  multi-user: ${users.list().length} user(s)${oidc.enabled ? `, SSO via ${oidc.issuer}` : ''}${LOCAL_LOGIN ? '' : ', password sign-in off'}`);
    if (AUTH_USER) console.warn('  TICKMARK_USER/TICKMARK_PASS are ignored in multi-user mode');
    if (cipher.enabled) console.log('  settings: CalDAV accounts encrypted with the OIDC client secret');
    else if (oidc.enabled) console.warn('  ⚠ settings are not encrypted: SSO has no client secret (public client)');
    if (oidc.enabled && !oidc.publicUrl) console.warn('  TICKMARK_PUBLIC_URL is not set; the SSO redirect URI is guessed from each request');
    if (oidc.enabled && !users.list().length && !oidc.adminGroups.length && !oidc.allowedGroups.length) {
      console.warn('  ⚠ no users yet: the first person to sign in with SSO becomes admin. Set TICKMARK_OIDC_ALLOWED_GROUPS or _ADMIN_GROUPS to control this.');
    }
  } else if (!AUTH_USER && HOST !== '127.0.0.1' && HOST !== 'localhost') {
    console.warn('  ⚠ listening beyond localhost without sign-in (set TICKMARK_USER/TICKMARK_PASS, or add users)');
  }
});
