import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { SettingsCipher, isSealed } from './secrets.js';

// One CalDAV account = one server login + one task list + the tags that route items to it.
const ACCOUNT_DEFAULTS = {
  name: '', url: '', username: '', password: '', calendarUrl: '', calendarName: '',
  // Optional: a calendar for events (VEVENT), shown and added to in the Calendar view.
  eventsUrl: '', eventsName: '',
  // Its events' colour on the Calendar (#rrggbb), or '' for the theme's.
  eventsColor: '',
  itemTags: ['task'], sectionTags: ['sync'], inboxFile: 'Inbox.md',
  // Leave the tasks already on the server alone: only todos created after this was turned on come in.
  newOnly: false,
  // The same for the events calendar: the events already there stay out of the Calendar.
  eventsNewOnly: false,
};

const DEFAULTS = {
  accounts: [],
  // Client-triggered sync runs on save/focus; this is an optional server-side timer (0 = off).
  serverSyncMinutes: 0,
  clientSyncMinutes: 5,
  // Checked items move under a "Complete" heading at the end of their section.
  moveCompleted: true,
  // Your own CSS, applied on top of the theme on every device you use.
  customCss: '',
  // Themes made in Settings → Appearance → Theme editor: [{ id, name, dark, colors: { bg, panel, … } }].
  customThemes: [],
  // Per-user display and editor choices, so they follow you to every device and survive a cleared cache.
  prefs: {},
};

// Add-ons (Settings → Features): built-in features outside Tickmark's core (notes, CalDAV task sync,
// sign-in) that each person can switch on or off. A new setup starts with Calendar and Kanban on and
// the rest off (TICKMARK_FEATURES changes that); a setup saved before add-ons existed keeps all of
// them on, so an upgrade takes nothing away. An add-on that came later (Habits, Writing tools, Meeting notes, Shared folders) starts off for setups
// that already had switches: nobody's app changes under them.
// The writing tools have a switch each; they were one (`writing`), which still sets them all.
export const WRITING = ['outline', 'wordGoal', 'writingStats', 'dailyNote', 'mentions'];
export const FEATURES = ['calendar', 'kanban', 'vim', 'api', 'collab', 'publicLinks', 'habits', ...WRITING, 'meetingNotes', 'folderShare'];
const BEFORE_ADDONS = ['calendar', 'kanban', 'vim', 'api', 'collab', 'publicLinks'];
const allFeatures = (on) => Object.fromEntries(FEATURES.map((f) => [f, on]));
const DEFAULT_FEATURES = 'calendar,kanban';
/** What a new setup starts with: Calendar and Kanban, or TICKMARK_FEATURES ("all", "none", or names like "calendar,api"). */
function newSetupFeatures(env = process.env) {
  const v = String(env.TICKMARK_FEATURES ?? DEFAULT_FEATURES).trim().toLowerCase();
  if (v === 'all') return allFeatures(true);
  const want = new Set(v.split(/[\s,]+/).filter(Boolean));
  return Object.fromEntries(FEATURES.map((f) => [f, want.has(f.toLowerCase()) || (want.has('writing') && WRITING.includes(f))]));
}
/** Merge a features patch into the saved switches; unknown names are dropped. */
export function cleanFeatures(prev, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw Object.assign(new Error('Features must be an object'), { status: 400 });
  const out = allFeatures(false);
  for (const f of FEATURES) if (prev?.[f] !== undefined) out[f] = prev[f] === true;
  if (patch.writing !== undefined) for (const f of WRITING) out[f] = patch.writing === true;
  for (const f of FEATURES) if (patch[f] !== undefined) out[f] = patch[f] === true;
  return out;
}

const PREF_BOOLS = ['vim', 'lineNumbers', 'zen', 'zenAvail', 'zeroCounts', 'wide', 'diagrams'];
/** What the app opens on (Settings → Editor → Start on): last | none | calendar | habits | note:<path>. */
function cleanHome(v) {
  const s = String(v);
  if (['last', 'none', 'calendar', 'habits'].includes(s)) return s;
  const m = s.match(/^note:(.{1,500})$/su);
  if (m && !/[\x00-\x1f]/.test(m[1]) && !m[1].split('/').some((p) => p === '..' || p === '.' || p === '')) return s;
  throw bad('Start on is last, none, calendar, habits or note:<path>');
}
/** Notes and folders pinned to the top of their folder in the file tree: note paths ("Inbox.md") and
 *  folder paths ending in "/" ("Work/"). Kept in the order given, without duplicates (case ignored). */
function cleanPinned(v) {
  if (!Array.isArray(v)) throw bad('Pinned is a list of notes and folders');
  if (v.length > 200) throw bad('Pin at most 200 notes and folders');
  const out = [];
  for (const x of v) {
    const s = String(x ?? '').replace(/^\/+/, '');
    const parts = s.replace(/\/$/, '').split('/');
    if (!s || s.length > 500 || /[\x00-\x1f]/.test(s) || parts.some((p) => p === '..' || p === '.' || p === '') || !(s.endsWith('/') || /\.md$/i.test(s))) throw bad(`Not a note or folder: ${String(x).slice(0, 80)}`);
    if (!out.some((o) => o.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  return out;
}
/** The daily note's folder (relative, may be '' for the vault's root), template name ('' for none) and name
 *  pattern ('' for the date alone; see public/shared/template-vars.js). */
function cleanDaily(v, what = 'Daily note') {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad(`${what} settings must be an object`);
  const folder = String(v.folder ?? '').trim().replace(/^\/+|\/+$/g, '').replace(/\/{2,}/g, '/');
  const template = String(v.template ?? '').trim();
  const badPath = (s) => s.length > 200 || /[\x00-\x1f\\]/.test(s) || s.split('/').some((p) => p === '..' || p === '.' || p.startsWith('.'));
  if (folder && badPath(folder)) throw bad(`${what} folder must be a folder in your notes (no .., no leading dot)`);
  if (template && (badPath(template) || template.includes('/'))) throw bad(`${what} template must be a template name`);
  const name = String(v.name ?? '').trim();
  const plain = name.replace(/\{\{[^{}]*\}\}/g, 'x'); // a variable's format may hold a "/": it comes out as "-"
  if (name.length > 120 || /[\x00-\x1f]/.test(name) || /[\\/]/.test(plain) || plain.startsWith('.')) throw bad('Daily note name must be a note name, without / or a leading dot');
  return { folder, template, name };
}

/** Where Habits looks for repeating tasks (Settings → Features): note paths and folders ending in "/";
 *  empty is every note. */
export function cleanHabitScope(v) {
  if (!Array.isArray(v)) throw bad('Habits scope is a list of notes and folders');
  if (v.length > 500) throw bad('Pick at most 500 notes and folders for Habits');
  const out = [];
  for (const x of v) {
    const s = String(x ?? '').trim().replace(/^\/+/, '');
    if (!s || s.length > 500 || /[\x00-\x1f]/.test(s) || s.replace(/\/$/, '').split('/').some((p) => p === '..' || p === '.' || p === '')) throw bad(`Not a note or folder: ${String(x).slice(0, 80)}`);
    if (!out.some((o) => o.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  return out;
}
/** Merge a prefs patch into the saved prefs; unknown keys and odd values are dropped. */
export function cleanPrefs(prev, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw bad('Preferences must be an object');
  const out = { ...(prev || {}) };
  if (patch.theme !== undefined) {
    const t = String(patch.theme);
    if (!/^[a-z0-9-]{1,40}$/.test(t)) throw bad('Bad theme');
    out.theme = t;
  }
  // The theme for light and the one for dark (`theme`: the single one from before there were two).
  if (patch.themes !== undefined) {
    if (!patch.themes || typeof patch.themes !== 'object' || Array.isArray(patch.themes)) throw bad('themes must be an object');
    const themes = { light: 'light', dark: 'dark', ...(out.themes || {}) };
    for (const k of ['light', 'dark']) if (patch.themes[k] !== undefined) {
      if (!/^[a-z0-9-]{1,40}$/.test(String(patch.themes[k]))) throw bad('Bad theme');
      themes[k] = String(patch.themes[k]);
    }
    out.themes = themes;
  }
  for (const k of PREF_BOOLS) if (patch[k] !== undefined) out[k] = patch[k] === true;
  if (patch.home !== undefined) out.home = cleanHome(patch.home);
  // Start on per device: { <device id>: value | null }, null forgets a device. The newest 30 are kept.
  if (patch.homes !== undefined) {
    if (!patch.homes || typeof patch.homes !== 'object' || Array.isArray(patch.homes)) throw bad('homes must be an object');
    const homes = { ...(out.homes || {}) };
    for (const [id, v] of Object.entries(patch.homes)) {
      if (!/^[a-z0-9]{8,24}$/.test(id)) throw bad('Bad device id');
      delete homes[id];
      if (v !== null) homes[id] = cleanHome(v);
    }
    const ids = Object.keys(homes);
    for (const id of ids.slice(0, Math.max(0, ids.length - 30))) delete homes[id];
    out.homes = homes;
  }
  if (patch.daily !== undefined) out.daily = cleanDaily(patch.daily);
  // Meeting notes (an event's note, Calendar): which folder they go in and the template they're made from.
  if (patch.meeting !== undefined) { const { folder, template } = cleanDaily(patch.meeting, 'Meeting note'); out.meeting = { folder, template }; }
  if (patch.pinned !== undefined) out.pinned = cleanPinned(patch.pinned);
  return out;
}

export const THEME_COLORS = ['bg', 'panel', 'surface', 'line', 'text', 'muted', 'accent', 'accentSoft', 'danger', 'warn', 'mark', 'codeBg'];
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
/** Check and tidy the custom themes a client sent; anything odd is refused rather than stored. */
export function cleanThemes(list) {
  if (!Array.isArray(list)) throw bad('Themes must be a list');
  if (list.length > 30) throw bad('You can keep up to 30 themes');
  const ids = new Set();
  return list.map((t) => {
    const id = String(t?.id || '');
    if (!/^my-[a-z0-9]{4,16}$/.test(id) || ids.has(id)) throw bad('A theme has a bad id');
    ids.add(id);
    const name = String(t.name || '').trim().slice(0, 40) || 'My theme';
    const colors = {};
    for (const k of THEME_COLORS) {
      const c = String(t.colors?.[k] || '').toLowerCase();
      if (!/^#[0-9a-f]{6}$/.test(c)) throw bad(`“${name}” has a bad colour for ${k}`);
      colors[k] = c;
    }
    return { id, name, dark: t.dark === true, colors };
  });
}

/** Sync intervals in minutes: 0 is off, anything else at least 1 (a tiny one would flood the CalDAV server). */
export const syncMinutes = (v) => { const n = Number(v) || 0; return n <= 0 ? 0 : Math.min(Math.max(1, n), 7 * 24 * 60); };

/** The background sync interval set for the whole server (TICKMARK_SYNC_MINUTES, 0 = off), or null: each person's own. */
export function globalSyncMinutes(env = process.env) {
  const v = String(env.TICKMARK_SYNC_MINUTES ?? '').trim();
  return v !== '' && Number(v) >= 0 ? syncMinutes(v) : null; // not a number: as if unset (index.js warns)
}

const tagList = (v) => [...new Set((typeof v === 'string' ? v.split(/[,\s]+/) : v || [])
  .map((t) => String(t).replace(/^#/, '').trim().toLowerCase()).filter(Boolean))];

const mdPath = (v, fallback) => {
  let p = String(v || fallback).replace(/^\/+/, '').trim() || fallback;
  if (!p.toLowerCase().endsWith('.md')) p += '.md';
  return p;
};

/** Older configs had a single `caldav` object with tags at the top level. */
function migrate(saved) {
  if (saved.accounts || !saved.caldav) return saved;
  const { caldav, itemTags, sectionTags, inboxFile, ...rest } = saved;
  const hasAccount = caldav.url || caldav.calendarUrl;
  return {
    ...rest,
    accounts: hasAccount ? [{
      id: 'a1', ...caldav, name: caldav.calendarName || 'CalDAV',
      itemTags: itemTags ?? ACCOUNT_DEFAULTS.itemTags, sectionTags: sectionTags ?? ACCOUNT_DEFAULTS.sectionTags,
      inboxFile: inboxFile || 'Inbox.md',
    }] : [],
  };
}

export class Config {
  /**
   * @param cipher  encrypts the CalDAV accounts at rest when enabled (see secrets.js)
   * @param owner   binds the encrypted blob to this user, so it can't be moved to another
   */
  constructor(dataDir, { cipher = new SettingsCipher(), owner = '' } = {}) {
    this.file = path.join(dataDir, 'config.json');
    this.cipher = cipher;
    this.aad = `tickmark:accounts:${owner}`;
    fs.mkdirSync(dataDir, { recursive: true });
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch {}
    let rewrite = false;
    if (isSealed(saved.accounts)) {
      const { value, stale } = cipher.open(saved.accounts, this.aad); // throws a clear error if it can't
      saved = { ...saved, accounts: value };
      rewrite = stale || !cipher.enabled; // re-encrypt with the new secret, or store plain again if SSO was turned off
    } else if (cipher.enabled && (saved.accounts?.length || saved.caldav)) {
      rewrite = true; // SSO was just turned on: encrypt what's there
    }
    const existed = Object.keys(saved).length > 0;
    const m = migrate(saved);
    this.data = { ...DEFAULTS, ...m, accounts: (m.accounts || []).map((a) => ({ ...ACCOUNT_DEFAULTS, ...a })) };
    const legacy = Object.fromEntries(BEFORE_ADDONS.map((f) => [f, true]));
    this.data.features = cleanFeatures(existed ? (m.features ? {} : legacy) : newSetupFeatures(), m.features || {});
    for (const k of ['serverSyncMinutes', 'clientSyncMinutes']) this.data[k] = syncMinutes(this.data[k]); // older saves had no floor
    if (m !== saved || rewrite) this.write();
  }

  get encrypted() { return this.cipher.enabled; }

  get() { return this.data; }

  /** Minutes between background syncs. The server-wide setting wins; the person's own is kept for when it's gone. */
  get serverSyncMinutes() { return globalSyncMinutes() ?? this.data.serverSyncMinutes; }

  /** Every tag that syncs somewhere (the index and the editor only need to know "synced or not"). */
  allTags() {
    const acc = this.data.accounts;
    return { itemTags: [...new Set(acc.flatMap((a) => a.itemTags))], sectionTags: [...new Set(acc.flatMap((a) => a.sectionTags))] };
  }

  account(id) { return this.data.accounts.find((a) => a.id === id) || null; }

  /** Config safe to send to the browser (no passwords). */
  public() {
    return {
      ...this.data,
      ...this.allTags(),
      serverSyncMinutes: this.serverSyncMinutes,
      serverSyncGlobal: globalSyncMinutes() !== null,
      encrypted: this.cipher.enabled,
      accounts: this.data.accounts.map(({ password, ...a }) => ({ ...a, hasPassword: !!password })),
    };
  }

  update(patch) {
    const next = { ...this.data };
    if (patch.accounts) {
      const prev = new Map(this.data.accounts.map((a) => [a.id, a]));
      const owner = new Map(); // tag → index of the account that has it, to reject a tag routed to two accounts
      const calendars = new Map(); // calendar URL → account name
      next.accounts = patch.accounts.map((p, i) => {
        const old = prev.get(p.id);
        // Only the first account gets the default tags and inbox; later ones would just clash with it.
        const defaults = i === 0 ? ACCOUNT_DEFAULTS : { ...ACCOUNT_DEFAULTS, itemTags: [], sectionTags: [], inboxFile: '' };
        const a = { ...defaults, ...(old || {}), ...p, id: old ? old.id : 'a' + crypto.randomBytes(4).toString('hex') };
        // An empty password field from the UI means "unchanged".
        if (!p.password) a.password = old?.password || '';
        for (const k of ['url', 'username', 'calendarUrl', 'calendarName', 'eventsUrl', 'eventsName']) a[k] = String(a[k] || '').trim();
        // A kept password only ever goes to the servers it was saved for: pointing the account, its task
        // list or its events calendar at another server needs the password typed again (else a stolen
        // session could have the next sync send it anywhere).
        if (!p.password && a.password && old) {
          const origin = (u) => { try { return new URL(u).origin; } catch { return null; } };
          const known = new Set([old.url, old.calendarUrl, old.eventsUrl].filter(Boolean).map(origin));
          const away = [a.url, a.calendarUrl, a.eventsUrl].filter(Boolean).map(origin).find((o) => !known.has(o));
          if (away !== undefined) throw Object.assign(new Error(`“${a.name || old.name}” now points at ${away || 'a different server'}: enter its password again to use it there`), { status: 400 });
        }
        a.name = String(a.name || '').trim() || a.calendarName || `Account ${i + 1}`;
        a.itemTags = tagList(a.itemTags);
        a.sectionTags = tagList(a.sectionTags);
        a.newOnly = !!a.newOnly;
        a.eventsNewOnly = !!a.eventsNewOnly;
        a.eventsColor = /^#[0-9a-f]{6}$/i.test(String(a.eventsColor || '')) ? String(a.eventsColor).toLowerCase() : '';
        if (!a.itemTags.length && !a.sectionTags.length) throw Object.assign(new Error(`“${a.name}” needs at least one tag, or nothing would sync to it`), { status: 400 });
        for (const t of [...a.itemTags, ...a.sectionTags]) {
          if (owner.has(t) && owner.get(t) !== i) {
            throw Object.assign(new Error(`#${t} is used by both “${patch.accounts[owner.get(t)].name || `Account ${owner.get(t) + 1}`}” and “${a.name}”. Each tag can go to one account.`), { status: 400 });
          }
          owner.set(t, i);
        }
        if (a.calendarUrl) {
          const key = a.calendarUrl.replace(/\/?$/, '/');
          if (calendars.has(key)) throw Object.assign(new Error(`“${calendars.get(key)}” and “${a.name}” sync the same task list. Pick a different list for one of them.`), { status: 400 });
          calendars.set(key, a.name);
        }
        a.inboxFile = mdPath(a.inboxFile, i === 0 ? 'Inbox.md' : `Inbox (${a.name}).md`);
        return a;
      });
      const inboxes = next.accounts.map((a) => a.inboxFile.toLowerCase());
      const dup = inboxes.find((x, i) => inboxes.indexOf(x) !== i);
      if (dup) throw Object.assign(new Error(`Two accounts use the same inbox note (${dup}). Give each its own.`), { status: 400 });
    }
    for (const k of ['serverSyncMinutes', 'clientSyncMinutes']) {
      if (k === 'serverSyncMinutes' && globalSyncMinutes() !== null) continue; // set for the whole server
      if (patch[k] !== undefined) next[k] = syncMinutes(patch[k]);
    }
    if (patch.customCss !== undefined) {
      const css = String(patch.customCss ?? '');
      if (css.length > 100_000) throw Object.assign(new Error('Custom CSS is limited to 100 KB'), { status: 400 });
      next.customCss = css;
    }
    if (patch.customThemes !== undefined) next.customThemes = cleanThemes(patch.customThemes);
    if (patch.prefs !== undefined) next.prefs = cleanPrefs(this.data.prefs, patch.prefs);
    if (patch.features !== undefined) next.features = cleanFeatures(this.data.features, patch.features);
    if (patch.habitScope !== undefined) next.habitScope = cleanHabitScope(patch.habitScope);
    if (patch.moveCompleted !== undefined) next.moveCompleted = patch.moveCompleted === true || patch.moveCompleted === 'true';
    this.data = next;
    this.write();
    return this.data;
  }

  write() {
    const out = this.cipher.enabled ? { ...this.data, accounts: this.cipher.seal(this.data.accounts, this.aad) } : this.data;
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}
