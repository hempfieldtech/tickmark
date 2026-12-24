// Folders and single notes shared between two people on this server (Settings → Features → Shared
// folders and notes). A share without a `kind` is a folder (from before notes could be shared).
//
// There is one copy of each note: the owner's, in the owner's vault, index, history and CalDAV sync. The
// person it's shared with asks for it as ".shared/<share id>/<path inside the folder>" (for a single
// note, its file name). A vault refuses
// every path with a part that starts with a dot, so that form means nothing to any endpoint except the
// few below that look the share up first: an endpoint nobody thought of is refused, not leaked.
//
// Every request checks the share again (nothing is remembered between requests), so stopping it ends
// access at once, and the live notices of an owner's notes are checked the same way as they're sent.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const SHARED_PATH = /^\.shared\/([A-Za-z0-9_-]{22})(?:\/([^]*))?$/;
const fail = (msg, status = 400) => { throw Object.assign(new Error(msg), { status }); };
const gone = () => fail("That isn't shared with you (any more)", 404);
const under = (p, dir) => p.startsWith(dir + '/');
const isNoteShare = (s) => s.kind === 'note';
/** Is the note at `p` (in the owner's vault) part of this share? */
const covers = (s, p) => (isNoteShare(s) ? p === s.path : under(p, s.path));
const what = (s) => (isNoteShare(s) ? 'note' : 'folder');
const MAX_SHARES = 200; // per owner

/** Who shares what with whom: <data>/folder-shares.json, { id: { owner, path, kind, to, edit, … } }. */
export class FolderShares {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'folder-shares.json');
    try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.data = {}; }
  }

  save() {
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  get(id) { return typeof id === 'string' && Object.hasOwn(this.data, id) ? { id, ...this.data[id] } : null; }
  all() { return Object.entries(this.data).map(([id, s]) => ({ id, ...s })); }
  by(owner) { return this.all().filter((s) => s.owner === owner).sort((a, b) => a.path.localeCompare(b.path) || a.to.localeCompare(b.to)); }
  for(to) { return this.all().filter((s) => s.to === to).sort((a, b) => a.path.localeCompare(b.path)); }

  add(share) {
    const id = crypto.randomBytes(16).toString('base64url');
    this.data[id] = share;
    this.save();
    return this.get(id);
  }
  setEdit(id, edit) { this.data[id].edit = !!edit; this.save(); return this.get(id); }

  /** Drop every share `test` picks; returns them. */
  drop(test) {
    const out = this.all().filter(test);
    for (const s of out) delete this.data[s.id];
    if (out.length) this.save();
    return out;
  }
}

/**
 * The rules, on top of the list. `people` is the UserStore; `workspaceFor(name)` opens someone's
 * workspace, `openWorkspace(name)` gives it only if it's open already; `featuresOf(name)` reads their
 * add-on switches without opening it. `renamed` / `trashed` (owner, …) tell public links what happened.
 */
export class FolderSharing {
  constructor({ store, people, active, workspaceFor, openWorkspace, openWorkspaces, featuresOf, profileOf, renamed, trashed }) {
    Object.assign(this, { store, people, active, workspaceFor, openWorkspace, openWorkspaces, featuresOf, profileOf, renamed, trashed });
    this.sigs = new Map(); // share id → the note list last announced
  }

  on(ws) { return this.active() && ws?.config.get().features?.folderShare === true; }

  /**
   * Are both people still who they were, with the add-on on? A name that was removed and added again is
   * someone else: the account's creation time has to match too.
   */
  valid(s) {
    const o = this.people.get(s.owner), t = this.people.get(s.to);
    return this.active() && !!o && !!t && o.name !== t.name && o.created === s.ownerCreated && t.created === s.toCreated;
  }
  live(s) { return this.valid(s) && this.featuresOf(s.owner)?.folderShare === true && this.featuresOf(s.to)?.folderShare === true; }

  /** The shared folder's (or note's) real place, or null when it isn't in the vault any more (or is a link). */
  placeOf(ws, s) {
    try {
      const abs = ws.vault.resolve(s.path), st = fs.lstatSync(abs);
      return (isNoteShare(s) ? st.isFile() : st.isDirectory()) ? fs.realpathSync(abs) : null;
    } catch { return null; }
  }

  /**
   * What `user` may do at `p` (".shared/<id>/…"): { ws (the owner's), rel (the path in their vault), id,
   * edit }. Throws unless it's a .md note shared with them, or inside a folder that is, writable if `write`.
   * When shares overlap (a folder moved into another shared one), the strictest one decides.
   */
  at(user, p, { write = false } = {}) {
    const m = SHARED_PATH.exec(String(p ?? ''));
    const s = m && this.store.get(m[1]), sub = m?.[2];
    if (!s || !user || s.to !== user.name || !sub || !this.live(s)) gone();
    if (/[\\\0]/.test(sub) || sub.split('/').some((x) => !x || x.startsWith('.')) || !/\.md$/i.test(sub)) gone();
    let ws;
    try { ws = this.workspaceFor(s.owner); } catch { gone(); }
    const base = this.placeOf(ws, s);
    // A note can be away for a moment while another program writes it, so only the checks in prune's
    // other callers end its share.
    if (!base) { if (!isNoteShare(s)) this.prune(ws); gone(); }
    if (isNoteShare(s) && sub !== path.posix.basename(s.path)) gone();
    const rel = isNoteShare(s) ? s.path : `${s.path}/${sub}`;
    let abs;
    try { abs = ws.vault.resolve(rel); } catch { gone(); }
    // A link inside the folder may lead elsewhere in the owner's vault: only what's really in here counts.
    let q = abs;
    const there = (x) => { try { fs.lstatSync(x); return true; } catch { return false; } };
    while (!there(q)) q = path.dirname(q);
    try { const r = fs.realpathSync(q); if (r !== base && !r.startsWith(base + path.sep)) gone(); } catch { gone(); }
    const edit = this.store.for(user.name).every((x) => x.edit || x.owner !== s.owner || !covers(x, rel));
    if (write && !edit) fail(`${s.owner} shared this ${what(s)} with you to read, not to change`, 403);
    return { ws, rel, id: s.id, share: s, edit };
  }
  /** The same note as `user` sees it. */
  virtual(s, rel) { return `.shared/${s.id}/${isNoteShare(s) ? path.posix.basename(s.path) : rel.slice(s.path.length + 1)}`; }

  // ---------------------------------------------------------------- what the two people see
  /** Names to share with: only people who have the add-on on themselves, never the whole user list. */
  partners(user) {
    return this.people.list().filter((u) => u.name !== user.name && this.featuresOf(u.name)?.folderShare === true).map((u) => u.name).sort();
  }

  /** May `user` see `name`'s picture? People they can share with, or share something with already. */
  knows(user, name) {
    return (this.featuresOf(user.name)?.folderShare === true && this.partners(user).includes(name))
      || this.store.all().some((s) => this.valid(s) && ((s.owner === user.name && s.to === name) || (s.to === user.name && s.owner === name)));
  }
  /** Someone's name or picture changed: the people they share with fetch it again. */
  profileChanged(name) { for (const s of this.store.all()) if (s.owner === name || s.to === name) this.tell(s); }

  notesIn(ws, s) {
    const all = ws.vault.list();
    return {
      files: all.files.filter((f) => covers(s, f.path)).map((f) => ({ ...f, path: this.virtual(s, f.path) })),
      folders: isNoteShare(s) ? [] : all.folders.filter((f) => under(f, s.path)).map((f) => this.virtual(s, f)),
    };
  }

  overview(user, ws) {
    this.prune(ws);
    const outgoing = this.store.by(user.name).filter((s) => this.valid(s))
      .map((s) => ({ id: s.id, path: s.path, kind: what(s), to: s.to, edit: s.edit, created: s.created, paused: !this.live(s) }));
    const incoming = [];
    for (const s of this.store.for(user.name)) {
      if (!this.live(s)) continue;
      let ows;
      try { ows = this.workspaceFor(s.owner); } catch { continue; } // theirs can't be opened right now
      if (!this.placeOf(ows, s)) { this.prune(ows); continue; }
      const cfg = ows.config.get();
      incoming.push({
        id: s.id, kind: what(s), name: path.posix.basename(s.path).replace(isNoteShare(s) ? /\.md$/i : /$^/, ''), owner: s.owner, edit: s.edit, ...this.notesIn(ows, s),
        // How the owner's checklists work, so a tick here does what it does for them.
        ...ows.config.allTags(), moveCompleted: cfg.moveCompleted !== false, syncs: cfg.accounts.some((a) => a.url && a.calendarUrl),
      });
    }
    const people = this.partners(user), profiles = {};
    for (const n of new Set([...people, ...outgoing.map((s) => s.to), ...incoming.map((s) => s.owner)])) {
      const p = this.profileOf?.(n); // how they're shown; never their email
      if (p?.displayName || p?.avatar) profiles[n] = { displayName: p.displayName, avatar: p.avatar };
    }
    return { people, profiles, outgoing, incoming };
  }

  // ---------------------------------------------------------------- sharing, stopping, leaving
  share(user, ws, body) {
    const rel = String(body.path || '').replace(/^\/+|\/+$/g, ''), to = String(body.to || '').trim().toLowerCase();
    // As the vault lists it: this refuses links, hidden folders and what's shared with you.
    const all = ws.vault.list(), kind = all.folders.includes(rel) ? 'folder' : 'note';
    if (kind === 'note' && !(/\.md$/i.test(rel) && all.files.some((f) => f.path === rel) && this.placeOf(ws, { path: rel, kind }))) fail('That note or folder no longer exists', 404);
    if (!this.partners(user).includes(to)) fail('Nobody by that name has Shared folders and notes switched on', 404);
    const mine = this.store.by(user.name).filter((s) => s.to === to && this.valid(s));
    const same = mine.find((s) => s.path === rel);
    if (same) fail(`That ${kind} is already shared with ${to}`, 409);
    const outer = mine.find((s) => !isNoteShare(s) && under(rel, s.path)), inner = mine.find((s) => under(s.path, rel));
    if (outer) fail(`“${outer.path}” is already shared with ${to}, and this ${kind} is in it`, 409);
    if (inner) fail(`“${inner.path}” in this folder is already shared with ${to}: stop sharing that first`, 409);
    if (this.store.by(user.name).length >= MAX_SHARES) fail(`You can share up to ${MAX_SHARES} notes and folders`);
    const t = this.people.get(to), o = this.people.get(user.name);
    const s = this.store.add({ owner: o.name, ownerCreated: o.created, path: rel, kind, to: t.name, toCreated: t.created, edit: body.edit === true, created: new Date().toISOString() });
    this.tell(s);
    return { id: s.id };
  }
  setEdit(user, body) {
    const s = this.store.get(String(body.id || ''));
    if (!s || s.owner !== user.name) fail("That's no longer shared", 404);
    this.store.setEdit(s.id, body.edit === true);
    if (body.edit !== true) this.letGo(s);
    this.tell(s);
    return { ok: true };
  }
  /** The owner stops sharing, or the other person leaves: the same thing. */
  end(user, id) {
    const s = this.store.get(String(id || ''));
    if (!s || (s.owner !== user.name && s.to !== user.name)) fail("That's no longer shared", 404);
    this.ended(this.store.drop((x) => x.id === s.id));
    return { ok: true };
  }
  ended(list) { for (const s of list) { this.sigs.delete(s.id); this.letGo(s); this.tell(s); } }
  /** Both people's open apps fetch what's shared again. */
  tell(s) { for (const n of [s.owner, s.to]) this.openWorkspace(n)?.toClients('folder-shares', {}); }
  /** Take the other person's cursor and typing holds out of the owner's notes. */
  letGo(s) {
    const ws = this.openWorkspace(s.owner);
    if (!ws) return;
    for (const [k, h] of ws.guestHolds) if (h.user === s.to && covers(s, h.path)) ws.guestHolds.delete(k);
    let n = 0;
    for (const [k, p] of ws.presence) if (p.user === s.to && covers(s, p.path)) { ws.presence.delete(k); n++; }
    if (n) ws.broadcastPresence();
  }

  // ---------------------------------------------------------------- things that happen to what's shared
  moved(owner, from, to) {
    let n = 0;
    for (const s of Object.values(this.store.data)) {
      if (s.owner !== owner || !(s.path === from || under(s.path, from))) continue;
      s.path = to + s.path.slice(from.length); n++;
    }
    if (!n) return;
    this.store.save();
    for (const s of this.store.by(owner)) if (s.path === to || under(s.path, to)) this.tell(s);
  }
  /** Went to the trash: no longer shared, also not when it's put back. */
  removed(owner, rel) { this.ended(this.store.drop((s) => s.owner === owner && (s.path === rel || under(s.path, rel)))); }
  userRemoved(name) { this.ended(this.store.drop((s) => s.owner === name || s.to === name)); }
  /** Someone switched the add-on on or off. */
  featuresChanged(name) { for (const s of this.store.all()) if (s.owner === name || s.to === name) { if (!this.live(s)) this.letGo(s); this.tell(s); } }
  /**
   * Shares whose folder or note was deleted or renamed outside Tickmark end, so a new one that happens to
   * get the old name isn't shared. Not while the whole vault looks empty (a disk that isn't mounted).
   */
  prune(ws) {
    const lost = this.store.by(ws.name).filter((s) => !this.placeOf(ws, s));
    if (!lost.length || !ws.vault.list().folders.length && !ws.vault.list().files.length) return;
    const ids = new Set(lost.map((s) => s.id));
    this.ended(this.store.drop((s) => ids.has(s.id)));
  }

  // ---------------------------------------------------------------- live
  /** Connect a workspace that was just opened: its notices go on to the people it shares with. */
  attach(ws) {
    ws.onBroadcast = (event, data) => this.forward(ws, event, data);
    ws.sharedPeople = () => this.peopleFor(ws);
  }
  recipients(ws) {
    return this.store.by(ws.name).map((s) => ({ s, to: this.openWorkspace(s.to) })).filter(({ s, to }) => to?.clients.size && this.live(s));
  }
  forward(ws, event, data) {
    if (event === 'file') {
      for (const { s, to } of this.recipients(ws)) {
        if (!covers(s, data.path)) continue;
        // Only their own tab's mark goes along (see writer), never the owner's.
        const own = `${s.to} `, by = data.by?.startsWith(own) ? { by: data.by.slice(own.length) } : {};
        to.toClients('file', { path: this.virtual(s, data.path), hash: data.hash, mtime: data.mtime, size: data.size, ...by });
      }
    } else if (event === 'tree') {
      // A moment later: a rename inside Tickmark moves the share right after the folder.
      clearTimeout(ws.sharedTreeTimer);
      ws.sharedTreeTimer = setTimeout(() => {
        if (this.openWorkspace(ws.name) !== ws) return;
        this.prune(ws);
        for (const { s, to } of this.recipients(ws)) {
          const l = this.notesIn(ws, s), sig = JSON.stringify([l.files.map((f) => f.path), l.folders]);
          if (this.sigs.get(s.id) === sig) continue; // something outside the folder
          this.sigs.set(s.id, sig);
          to.toClients('folder-shares', {});
        }
      }, 250);
      ws.sharedTreeTimer.unref?.();
    } else if (event === 'presence') {
      for (const to of new Set(this.recipients(ws).map((r) => r.to))) to.toClients('presence', to.presenceState());
    }
  }
  /** People in the notes shared with this workspace's user, at the paths that user knows. */
  peopleFor(ws) {
    if (!this.on(ws)) return [];
    const out = [], mine = `${ws.name} `;
    for (const s of this.store.for(ws.name)) {
      const ows = this.openWorkspace(s.owner);
      if (!ows || !this.live(s) || !this.cursors(s, ws, ows)) continue;
      for (const p of ows.presence.values()) {
        if (!covers(s, p.path)) continue;
        out.push({ id: p.id.startsWith(mine) ? p.id.slice(mine.length) : p.id, name: p.name, displayName: p.displayName, device: p.device, line: p.line, col: p.col, path: this.virtual(s, p.path) });
      }
    }
    return out;
  }
  /** Who's in the note shows live wherever both can edit; in a read-only share only if both have Live collaboration on. */
  cursors(s, ...both) { return !!s.edit || both.every((ws) => { const f = ws.config.get().features; return f?.publicLinks !== false && f?.collab !== false; }); }
  /** Does `owner` share the note at `rel` with someone who can edit it? */
  editedWith(owner, rel) { return this.store.by(owner).some((s) => s.edit && covers(s, rel) && this.live(s)); }
  /** A tab closed, or went to another note: it's gone from every shared note except one in `keep`. */
  leaveNotes(user, id, keep = null) {
    const key = `${user.name} ${id}`;
    for (const ws of this.openWorkspaces()) if (ws !== keep) ws.dropPresence(key);
  }

  // ---------------------------------------------------------------- requests about a shared note
  /**
   * Answer a request when it names a shared note, or return undefined to let the usual handler have it
   * (which refuses shared paths, see the top). `own()` opens the person's own workspace.
   */
  handle(key, { user, req, own, deviceName }, q, body) {
    const shared = (p) => typeof p === 'string' && SHARED_PATH.test(p);
    const qp = q.get('path');
    const writer = `${user.name} ${String(req.headers['x-tickmark-tab'] || '').slice(0, 40)}`;
    const saved = (a, r) => ({ path: this.virtual(a.share, a.rel), hash: r.hash, merged: r.merged, conflicts: r.conflicts || 0, content: r.merged ? r.content : undefined, mtime: a.ws.statOf(a.rel).mtime });
    const isNote = (a) => { if (!fs.existsSync(a.ws.vault.resolve(a.rel))) fail('Not found', 404); return a; };
    switch (key) {
      case 'GET /api/file': {
        if (!shared(qp)) return;
        const a = this.at(user, qp);
        return { ...a.ws.vault.read(a.rel), path: qp };
      }
      case 'PUT /api/file': {
        if (!shared(qp)) return;
        const a = isNote(this.at(user, qp, { write: true }));
        const r = a.ws.writing(writer, () => a.ws.vault.save(a.rel, String(body.content ?? ''), { baseContent: body.baseContent ?? null }));
        a.ws.scheduleExternalSync(); // the owner's sync takes its tasks; this person's never sees them
        return saved(a, r);
      }
      case 'POST /api/file': {
        if (!shared(body.path)) return;
        const a = this.at(user, body.path, { write: true });
        const r = a.ws.writing(writer, () => a.ws.vault.create(a.rel, String(body.content ?? '')));
        a.ws.scheduleExternalSync();
        return saved(a, r);
      }
      case 'DELETE /api/file': {
        if (!shared(qp)) return;
        const a = isNote(this.at(user, qp, { write: true }));
        if (isNoteShare(a.share)) fail(`Only ${a.ws.name} can delete this note. You can leave it instead.`, 403);
        a.ws.vault.trash(a.rel); // the owner's trash, which only they can open or empty
        this.trashed(a.ws.name, a.rel);
        this.removed(a.ws.name, a.rel); // it may be shared by itself with someone too
        return { ok: true };
      }
      case 'POST /api/rename': {
        if (!shared(body.from) && !shared(body.to)) return;
        const a = isNote(this.at(user, body.from, { write: true }));
        if (isNoteShare(a.share)) fail(`Only ${a.ws.name} can rename or move this note`, 403);
        const b = this.at(user, body.to, { write: true });
        if (a.id !== b.id) fail('A note can only be moved inside its shared folder');
        const updated = a.ws.rename(a.rel, b.rel);
        this.renamed(a.ws.name, a.rel, b.rel);
        this.moved(a.ws.name, a.rel, b.rel);
        // Links in the owner's other notes follow too; which notes those are stays between them.
        return { ok: true, updated: updated.filter((p) => covers(a.share, p)).map((p) => this.virtual(a.share, p)) };
      }
      case 'POST /api/versions': {
        const paths = (Array.isArray(body?.paths) ? body.paths : []).slice(0, 100).map(String).filter(shared);
        if (!paths.length) return;
        const files = {};
        for (const p of paths) { try { const a = this.at(user, p); files[p] = { hash: a.ws.vault.read(a.rel).hash, ...a.ws.statOf(a.rel) }; } catch { files[p] = null; } }
        return { merge: files };
      }
      case 'POST /api/hold': {
        if (!shared(body.path)) return;
        const m = SHARED_PATH.exec(body.path);
        if (body.on) {
          const a = isNote(this.at(user, body.path, { write: true }));
          const k = `${user.name} ${body.path}`;
          if (a.ws.guestHolds.has(k) || a.ws.guestHolds.size < 100) a.ws.guestHolds.set(k, { user: user.name, path: a.rel, until: Date.now() + 10 * 60000 });
        } else {
          const s = this.store.get(m[1]), ws = s?.to === user.name && this.openWorkspace(s.owner);
          if (ws && ws.guestHolds.delete(`${user.name} ${body.path}`)) ws.scheduleExternalSync(800);
        }
        return { ok: true, held: [] };
      }
      case 'POST /api/presence': {
        const id = String(body.id || '').slice(0, 64);
        if (!id) return;
        if (!shared(body.path)) { this.leaveNotes(user, id); return; }
        const mine = own();
        mine.dropPresence(id);
        let a = null;
        try { a = isNote(this.at(user, body.path)); } catch {}
        if (!a || !this.cursors({ edit: a.edit }, mine, a.ws)) { this.leaveNotes(user, id); return { allowed: false }; }
        this.leaveNotes(user, id, a.ws);
        const int = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
        a.ws.setPresence({ id: `${user.name} ${id}`, user: user.name, path: a.rel, line: int(body.line), col: int(body.col), name: user.name, displayName: this.profileOf?.(user.name)?.displayName, device: deviceName(req.headers['user-agent']) });
        return { allowed: true };
      }
      case 'DELETE /api/presence': { this.leaveNotes(user, String(q.get('id') || '')); return; }
      case 'POST /api/attachments': {
        if (!shared(body.note)) return;
        const a = isNote(this.at(user, body.note, { write: true }));
        const m = String(body.data || '').match(/^(?:data:[^;,]*;base64,)?([A-Za-z0-9+/=\s]+)$/);
        if (!m) fail('Send { name, data } with the file as base64');
        return a.ws.attachments.add(String(body.name || 'file'), Buffer.from(m[1], 'base64'), { note: a.rel });
      }
      default:
    }
  }

  /** A file in a shared note: only one that was pasted into a note of that share and is still linked there. */
  attachment(user, id, name, res, opts) {
    const s = this.store.get(id);
    if (!s || s.to !== user.name || !this.live(s)) gone();
    const ws = this.workspaceFor(s.owner), from = ws.attachments.origin(name);
    if (!from || !covers(s, from)) gone();
    const needles = [`/attachments/${encodeURIComponent(name)}`, `/attachments/${name}`];
    const used = this.notesIn(ws, s).files.some((f) => { try { const a = this.at(user, f.path), c = a.ws.vault.read(a.rel).content; return needles.some((n) => c.includes(n)); } catch { return false; } });
    if (!used || !ws.attachments.serve(name, res, { ...opts, cache: 'no-store' })) gone();
  }
}
