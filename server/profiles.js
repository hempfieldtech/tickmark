// User profiles (Settings → Account): a display name, an email address and a picture. They only change
// how someone is shown; signing in, sharing and managing users always go by the user name.
//
// With single sign-on, what the provider says (name, user name, email, picture) is kept beside it as
// `idp`, refreshed at every sign-in. Those fields are read-only here; an own display name and picture
// go before the provider's. Pictures are files in <data>/avatars/, one per user.

import fs from 'node:fs';
import path from 'node:path';

const TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const MAX_PICTURE = 512 * 1024; // the app sends 256 × 256
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
/** One line of text without control or direction-changing characters (they could make a name read as another). */
const line = (v, max) => String(v ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, max);

/** What a provider's claims say about someone, or null when they say nothing. */
export function idpProfile(claims, usernameClaim = 'preferred_username') {
  const name = line(claims.name || [claims.given_name, claims.family_name].filter(Boolean).join(' '), 80);
  const username = line(claims[usernameClaim], 120), email = line(claims.email, 200);
  let picture = '';
  try { const u = new URL(String(claims.picture || '')); if (u.protocol === 'https:' && u.href.length <= 1000) picture = u.href; } catch {}
  const out = { ...(name && { name }), ...(username && { username }), ...(email && { email }), ...(picture && { picture }) };
  return Object.keys(out).length ? out : null;
}

export class Profiles {
  constructor(dataDir, users) { this.dir = path.join(dataDir, 'avatars'); this.users = users; }

  /** How a user is shown: { displayName, email, avatar } plus, for their own page, what's whose. */
  of(u) {
    const p = u.profile || {}, idp = u.oidc ? u.idp || {} : {};
    return {
      displayName: p.displayName || idp.name || null,
      email: idp.email || p.email || null,
      avatar: p.avatar ? `/api/avatar?user=${encodeURIComponent(u.name)}&v=${p.avatar.v}` : idp.picture || null,
    };
  }
  /** For the person themselves: their own choices, and the provider's fields (read-only). */
  own(u) {
    const p = u.profile || {};
    return { ...this.of(u), own: { displayName: p.displayName || '', email: p.email || '', avatar: !!p.avatar }, idp: u.oidc ? u.idp || {} : null };
  }

  /** @param patch { displayName?, email?, avatar? }: '' (or null) clears one; a picture is a data: URL. */
  update(name, patch) {
    const u = this.users.get(name);
    if (!u) throw Object.assign(new Error('No such user'), { status: 404 });
    const next = { ...(u.profile || {}) };
    if (patch.displayName !== undefined) { const v = line(patch.displayName, 61); if (v.length > 60) throw bad('Keep the display name to 60 characters or fewer'); if (v) next.displayName = v; else delete next.displayName; }
    if (patch.email !== undefined) {
      if (u.oidc && u.idp?.email) throw bad('Your email comes from your sign-in provider: change it there');
      const v = line(patch.email, 201);
      if (v && (v.length > 200 || !/^[^\s@]+@[^\s@]+$/.test(v))) throw bad('That is not an email address');
      if (v) next.email = v; else delete next.email;
    }
    let write = null;
    if (patch.avatar !== undefined) {
      if (!patch.avatar) delete next.avatar;
      else {
        const m = String(patch.avatar).match(/^data:([\w/+.-]+);base64,([A-Za-z0-9+/=]+)$/);
        const ext = m && Object.hasOwn(TYPES, m[1]) && TYPES[m[1]];
        if (!ext) throw bad('The picture must be a PNG, JPEG, WebP or GIF');
        write = Buffer.from(m[2], 'base64');
        if (!write.length || write.length > MAX_PICTURE) throw bad('The picture must be 512 KB or smaller');
        next.avatar = { type: m[1], ext, v: Date.now().toString(36) };
      }
    }
    if (patch.avatar !== undefined) this.removeFiles(u.name);
    if (write) { fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 }); fs.writeFileSync(path.join(this.dir, `${u.name}.${next.avatar.ext}`), write, { mode: 0o600 }); }
    return this.own(this.users.update(u.name, { profile: Object.keys(next).length ? next : null }));
  }

  removeFiles(name) { for (const ext of Object.values(TYPES)) fs.rmSync(path.join(this.dir, `${name}.${ext}`), { force: true }); }

  serve(u, res) {
    const a = u?.profile?.avatar;
    let buf;
    try { buf = a && fs.readFileSync(path.join(this.dir, `${u.name}.${a.ext}`)); } catch {}
    if (!buf) return false;
    res.writeHead(200, { 'Content-Type': a.type, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" });
    res.end(buf);
    return true;
  }
}
