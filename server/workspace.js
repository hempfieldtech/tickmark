// One person's Tickmark: their vault, search index, settings, sync engine and live-update streams.
// Single-user mode has exactly one; multi-user mode opens one per user on first use.

import fs from 'node:fs';
import path from 'node:path';
import { Vault } from './vault.js';
import { Index } from './db.js';
import { Config } from './config.js';
import { SyncEngine } from './sync.js';
import { EventStore } from './events.js';
import { CalDAV } from './caldav.js';
import { movedNotes, rewriteLinks } from './links.js';
import { History } from './history.js';
import { Attachments } from './attachments.js';
import { autoSort, localDate, parseTasks, toggleLine } from '../public/shared/tasks.js';
import { isFlexible } from '../public/shared/habits.js';

/** How long after a file changes outside Tickmark to sync it (editors often write in several steps). */
const EXTERNAL_SYNC_DELAY = Number(process.env.TICKMARK_EXTERNAL_SYNC_MS) || 3000;

/** Write to a live stream; one that stopped reading (a megabyte behind) is closed instead. */
function send(res, msg) {
  if (res.destroyed) return;
  if (res.writableLength > 1024 * 1024) { res.destroy(); return; }
  res.write(msg);
}
const covers = (c, rel) => (c.kind === 'note' ? c.path === rel : rel.startsWith(c.path + '/'));

export class Workspace {
  constructor({ name = null, dataDir, vaultDir, cipher }) {
    this.name = name;
    this.dataDir = dataDir;
    this.vaultDir = vaultDir;
    this.attachments = new Attachments(vaultDir);
    this.clients = new Set();
    this.writer = null; // the app tab whose save is being written (see writing())
    // Live collaboration: who has which note open (by browser tab), and public-link viewers.
    this.presence = new Map(); // tab id → { id, name, device, path, line, at }
    this.publicClients = new Set(); // { res, kind: 'note' | 'folder', path }
    // Folders shared between people (server/folder-shares.js): who else hears of changes here, who's in
    // the notes shared with this person, and the notes someone this is shared with is typing in.
    this.onBroadcast = null;
    this.sharedPeople = null;
    this.guestHolds = new Map(); // key → { user, path, until }
    this.config = new Config(dataDir, { cipher, owner: name || '' });
    this.index = new Index(path.join(dataDir, 'index.sqlite'));
    this.index.migrateLegacyStates(this.config.get().accounts[0]?.id);
    this.index.setTagOptions(this.config.allTags());

    this.history = new History({ dataDir, vaultDir, log: (...a) => console.warn(name ? `[${name}]` : '', ...a) });
    this.vault = new Vault(vaultDir, {
      onWrite: (rel, content) => {
        this.history.changed();
        // `by`: the app tab that made this change (see writing()), so it can skip downloading its own change.
        const by = this.writer ? { by: this.writer } : {};
        // The note list only changes when a note is added (or renamed, moved, deleted: those come without
        // content); a changed note's notice carries its new modified time instead, so apps don't download
        // and rebuild the whole list for every save.
        if (rel && content != null) {
          const isNew = !this.hashOf(rel);
          if (this.index.indexFile(rel, content, { fresh: true })) this.broadcast('file', { path: rel, hash: this.hashOf(rel), ...this.statOf(rel), goal: this.index.goalOf(rel), ...by });
          this.scheduleGoals();
          if (isNew) this.broadcast('tree', by);
        } else {
          this.scheduleScan();
          this.broadcast('tree', by);
        }
      },
    });

    this.scanTimer = null;
    this.index.scan(this.vault);
    try {
      this.watcher = fs.watch(vaultDir, { recursive: true }, (_e, file) => {
        if (file && (/(^|\/)\./.test(file) || file.endsWith('.tmp'))) return;
        this.scheduleScan();
      });
    } catch (e) {
      console.warn(`File watching unavailable for ${vaultDir}, external edits need a reload:`, e.message);
    }

    // Notes someone is typing in (path → when the hold runs out): sync leaves them alone until they
    // press Save or leave the note, so half-typed items aren't sent. The app renews a hold every two
    // minutes while the note is open; one that isn't renewed (a closed laptop) runs out by itself.
    this.holds = new Map();
    this.sync = new SyncEngine({
      vault: this.vault, index: this.index,
      getConfig: () => this.config.get(),
      getHolds: () => { const now = Date.now(); for (const [p, t] of this.holds) if (t < now) this.holds.delete(p); for (const [k, h] of this.guestHolds) if (h.until < now) this.guestHolds.delete(k); return [...this.holds.keys(), ...[...this.guestHolds.values()].map((h) => h.path)]; },
      owner: name,
      onStatus: (s) => this.broadcast('sync', s),
      log: (...a) => console.log(name ? `[${name}]` : '', ...a),
    });
    // A copy of each account's events calendar, for the Calendar (server/events.js).
    this.events = new EventStore({
      index: this.index,
      client: (a) => new CalDAV({ ...a, owner: name }),
      onChange: () => this.broadcast('events', {}),
      log: (...a) => console.log(name ? `[${name}]` : '', ...a),
    });
    this.serverTimer = null;
    this.scheduleServerSync();
    // While someone has the app open, check every so often that the CalDAV servers answer, so the
    // sync status can say so between syncs (TICKMARK_CALDAV_PING_SECONDS, 0 turns it off).
    const pingSecs = Number(process.env.TICKMARK_CALDAV_PING_SECONDS ?? 60);
    this.pingMs = pingSecs > 0 ? Math.max(15, pingSecs) * 1000 : 0;
    this.pingTimer = this.pingMs ? setInterval(() => { if (this.clients.size) this.sync.ping().catch(() => {}); }, this.pingMs) : null;
    this.pingTimer?.unref?.();
    // Notes with `due-headers:` keep tasks under due-date headings; when the day changes an item due
    // tomorrow becomes "Today", so re-file them at start and whenever the date rolls over.
    this.dueDay = null;
    this.dueTimer = setInterval(() => { this.refileDue(); this.checkGoals(); }, 5 * 60 * 1000);
    this.dueTimer.unref?.();
    this.refileDue();
    this.history.changed(); // record the vault as it is at start (edits made while Tickmark was off)
  }

  /** Re-run autoSort (due-date headings) on notes that ask for it, once per day. */
  refileDue(today = localDate(new Date())) {
    if (today === this.dueDay) return 0;
    this.dueDay = today;
    let changed = 0;
    for (const f of this.vault.list().files) {
      try {
        if (this.vault.modify(f.path, (cur) => (/^due-headers\s*:/im.test(cur.slice(0, 4000)) ? autoSort(cur, today) : null))) changed++;
      } catch (e) { console.warn(this.name ? `[${this.name}]` : '', `due-date filing of ${f.path} failed:`, e.message); }
    }
    return changed;
  }

  /** Run `fn` (a note save from an app tab) with its change notices marked as that tab's own. */
  writing(by, fn) {
    this.writer = by ? String(by).slice(0, 64) : null;
    try { return fn(); } finally { this.writer = null; }
  }

  scheduleGoals(ms = 1500) {
    clearTimeout(this.goalTimer);
    this.goalTimer = setTimeout(() => this.checkGoals(), ms);
    this.goalTimer.unref?.();
  }

  /**
   * Habits with a goal (🎯, shared/habits.js): tick each one whose due day reached its goal, as if it
   * were ticked in the note (logged as 'metric' first, so the tick isn't counted twice). A due day
   * that has passed without reaching it is moved on too, logged as 'miss' (a missed day, nothing
   * kept), so the habit doesn't sit overdue for ever: only fixed-day rules, which a goal needs.
   * Returns how many notes changed.
   */
  checkGoals(today = this.index.today()) {
    if (this.config.get().features?.habits === false) return 0;
    if (today !== this.goalDay) { this.goalDay = today; this.index.pruneWordDays(today); }
    const goals = this.index.habits().filter((h) => h.goal && !isFlexible(h.rule));
    const byPath = new Map();
    for (const h of goals) if (!h.due || h.due.slice(0, 10) <= today) byPath.set(h.path, [...(byPath.get(h.path) || []), h]);
    let changed = 0;
    const tagOpts = this.config.allTags();
    for (const [rel, hs] of byPath) {
      try {
        if (this.vault.modify(rel, (cur) => {
          let text = cur;
          for (const h of hs) {
            for (let n = 0; n < 400; n++) {
              const lines = text.split('\n');
              const at = lines[h.line] === h.raw ? h.line : lines.indexOf(h.raw);
              if (at < 0) break;
              const [t] = parseTasks(lines[at], tagOpts);
              if (!t?.recur || t.done) break;
              const day = t.due ? t.due.slice(0, 10) : today;
              if (day > today) break;
              const met = this.index.goalValue(h.goal, day, h.key) >= h.goal.goal;
              if (!met && day === today) break;
              this.index.habitDone(h.key, day, day, met ? 'metric' : 'miss');
              const next = toggleLine(text, at, { today, stepOnce: true }); // one day at a time: each missed day is logged
              if (next === text) break;
              text = next;
              h.raw = text.split('\n')[at]; h.line = at;
              if (!t.due) break;
            }
          }
          return text;
        })) changed++;
      } catch (e) { console.warn(this.name ? `[${this.name}]` : '', `habit goal check of ${rel} failed:`, e.message); }
    }
    return changed;
  }

  /** A note's modified time and size on disk (for change notices), or nothing if it's gone. */
  statOf(rel) { try { const st = fs.statSync(this.vault.resolve(rel)); return { mtime: st.mtimeMs, size: st.size }; } catch { return {}; } }

  hashOf(rel) { return this.index.db.prepare('SELECT hash FROM files WHERE path=?').get(rel)?.hash; }

  /** Send a notice to this person's own open apps, and nobody else. */
  toClients(event, data) {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of this.clients) send(res, msg);
  }
  broadcast(event, data) {
    this.toClients(event, data);
    this.onBroadcast?.(event, data);
    // Public pages showing that note (or its folder) reload it.
    if (event === 'file') for (const c of this.publicClients) if (covers(c, data.path)) send(c.res, `event: change\ndata: ${JSON.stringify({})}\n\n`);
  }

  // ---- presence
  setPresence(entry) {
    this.presence.set(entry.id, { ...entry, at: Date.now() });
    this.broadcastPresence();
  }
  dropPresence(id) { if (this.presence.delete(id)) this.broadcastPresence(); }
  /** Everyone's open note and line, and how many public-link visitors each note has. */
  presenceState() {
    const cutoff = Date.now() - 60_000; // tabs that stopped reporting (closed without saying so)
    for (const [id, p] of this.presence) if (p.at < cutoff) this.presence.delete(id);
    const viewers = {};
    // Visitors editing through the link show as people (with a caret), not in the viewer count.
    for (const c of this.publicClients) if (c.kind === 'note' && !this.presence.has(c.pid)) viewers[c.path] = (viewers[c.path] || 0) + 1;
    return { people: [...[...this.presence.values()].map(({ at, user, ...p }) => p), ...(this.sharedPeople?.() || [])], publicViewers: viewers };
  }
  /** Tell everyone who's where, at most every 100 ms however often it changes. */
  broadcastPresence() {
    if (this.presenceTimer) return;
    this.presenceTimer = setTimeout(() => { this.presenceTimer = null; this.sendPresence(); }, 100);
    this.presenceTimer.unref?.();
  }
  sendPresence() {
    const state = this.presenceState();
    this.broadcast('presence', state);
    // An editable public page gets the carets in its own note, with nothing else of the instance.
    for (const c of this.publicClients) {
      if (!c.edit || c.kind !== 'note') continue;
      const people = state.people.filter((p) => p.path === c.path).map(({ id, name, device, line, col }) => ({ id, name, device, line, col }));
      send(c.res, `event: presence\ndata: ${JSON.stringify({ people })}\n\n`);
    }
  }

  scheduleScan() {
    clearTimeout(this.scanTimer);
    this.scanTimer = setTimeout(() => {
      const before = new Set(this.index.db.prepare('SELECT path FROM files').all().map((r) => r.path));
      const { changed, removed } = this.index.scan(this.vault);
      for (const p of changed) this.broadcast('file', { path: p, hash: this.hashOf(p), ...this.statOf(p), goal: this.index.goalOf(p) });
      if (changed.length || removed.length) {
        if (removed.length || changed.some((p) => !before.has(p))) this.broadcast('tree', {});
        this.history.changed();
        // In-app saves are indexed as they're written, so anything the scan finds was changed outside
        // Tickmark (another editor, a file sync tool): sync it too, rather than waiting for the next save.
        this.scheduleExternalSync();
      }
    }, 250);
  }

  scheduleExternalSync(ms = EXTERNAL_SYNC_DELAY) {
    if (!this.config.get().accounts.some((a) => a.url && a.calendarUrl)) return;
    clearTimeout(this.externalSyncTimer);
    this.history.close();
    this.externalSyncTimer = setTimeout(() => {
      // A sync already under way may have read the files before this change: go again once it's done.
      if (this.sync.running) return this.sync.running.catch(() => {}).finally(() => this.scheduleExternalSync(500));
      this.sync.run().catch(() => {});
    }, ms);
  }

  scheduleServerSync() {
    clearInterval(this.serverTimer);
    const mins = this.config.serverSyncMinutes;
    const accounts = () => this.config.get().accounts;
    const ready = accounts().some((a) => a.url && (a.calendarUrl || a.eventsUrl));
    if (mins > 0 && ready) this.serverTimer = setInterval(() => {
      if (accounts().some((a) => a.url && a.calendarUrl)) this.sync.run().catch(() => {});
      this.events.refreshAll(accounts());
    }, mins * 60000);
  }

  /**
   * Rename or move a note or folder, and update [[links]] to the notes that moved.
   * Returns the notes whose links were rewritten (at their new paths).
   */
  rename(from, to) {
    const before = this.vault.list().files.map((f) => f.path);
    const moved = movedNotes(from, to, before);
    // Notes that link anywhere, per the index (brought up to date first, in case of external edits).
    this.index.scan(this.vault);
    const linking = this.index.db.prepare('SELECT DISTINCT src FROM links').all().map((r) => r.src);
    this.vault.rename(from, to);
    // Pinned notes and folders (file tree → Pin to top) stay pinned under their new names.
    const pins = this.config.get().prefs?.pinned || [];
    if (pins.length) {
      const lc = (x) => x.toLowerCase(), f = from.replace(/\/$/, '') + '/', t = to.replace(/\/$/, '') + '/';
      const next = pins.map((p) => (lc(p) === lc(from) ? to : lc(p).startsWith(lc(f)) ? t + p.slice(f.length) : p));
      if (next.some((x, i) => x !== pins[i])) {
        try { this.updateConfig({ prefs: { pinned: next } }); } catch (e) { console.warn("Couldn't move the pins:", e.message); }
      }
    }
    if (!moved.size) return [];
    this.attachments.notesMoved([...moved]); // files pasted into them still belong to them
    // The note the app starts on (Settings → Features → Editor → Start on) moves with it.
    // Start on notes follow the move: the old shared one and each device's own.
    const prefs = this.config.get().prefs || {};
    const follow = (h) => (h?.startsWith('note:') && moved.has(h.slice(5)) ? 'note:' + moved.get(h.slice(5)) : null);
    const patch = {};
    if (follow(prefs.home)) patch.home = follow(prefs.home);
    const homes = Object.fromEntries(Object.entries(prefs.homes || {}).filter(([, h]) => follow(h)).map(([id, h]) => [id, follow(h)]));
    if (Object.keys(homes).length) patch.homes = homes;
    if (Object.keys(patch).length) {
      try { this.updateConfig({ prefs: patch }); } catch (e) { console.warn("Couldn't move the start note:", e.message); }
    }
    // So do the notes and folders Habits looks in (Settings → Features).
    const scope = this.config.get().habitScope || [];
    if (scope.length) {
      const lc = (x) => x.toLowerCase(), f = from.replace(/\/$/, '') + '/', t = to.replace(/\/$/, '') + '/';
      const next = scope.map((x) => {
        const hit = [...moved].find(([old]) => lc(old) === lc(x) || lc(old) === lc(x) + '.md');
        if (hit) return x.endsWith('.md') || !hit[1].endsWith('.md') ? hit[1] : hit[1].replace(/\.md$/i, '');
        return x.endsWith('/') && lc(x).startsWith(lc(f)) ? t + x.slice(f.length) : x;
      });
      if (next.some((x, i) => x !== scope[i])) {
        try { this.updateConfig({ habitScope: next }); } catch (e) { console.warn("Couldn't move Habits' notes:", e.message); }
      }
    }
    const after = before.map((p) => moved.get(p) || p);
    const updated = [];
    for (const src of linking) {
      const p = moved.get(src) || src;
      try {
        if (this.vault.modify(p, (text) => rewriteLinks(text, moved, before, after))) updated.push(p);
      } catch (e) { console.warn(`Couldn't update links in ${p}:`, e.message); }
    }
    return updated;
  }

  /** Apply a settings change; re-index if the set of synced tags changed. */
  updateConfig(body) {
    this.config.update(body);
    // Other open tabs and devices of this user pick up the new theme / editor options straight away.
    if (body?.prefs) this.broadcast('prefs', this.config.get().prefs);
    const onlyPrefs = body && Object.keys(body).every((k) => k === 'prefs');
    if (onlyPrefs) return this.config.public();
    if (this.index.setTagOptions(this.config.allTags())) {
      this.index.scan(this.vault, { force: true });
      this.broadcast('tree', {});
    }
    this.scheduleServerSync();
    // Events calendars: drop removed ones, and pull a new (or changed) one in now, so the Calendar
    // has every event when it's next opened ("Only show new events" takes its snapshot here too).
    const accts = this.config.get().accounts;
    this.events.prune(accts);
    this.events.refreshAll(accts, { force: true }).then(() => this.broadcast('events', {}));
    return this.config.public();
  }

  close() {
    clearTimeout(this.scanTimer);
    clearTimeout(this.externalSyncTimer);
    clearInterval(this.serverTimer);
    clearInterval(this.pingTimer);
    clearInterval(this.dueTimer);
    clearTimeout(this.goalTimer);
    clearTimeout(this.sharedTreeTimer);
    this.watcher?.close();
    for (const res of this.clients) res.end();
    this.clients.clear();
    try { this.index.db.close(); } catch {}
  }
}
