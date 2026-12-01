// Backups: a .zip of someone's notes (Settings → Backup → Download my notes), or for admins the whole
// server (its data folder and every vault). Written as it goes, one file at a time, so a big vault
// never sits in memory. No dependencies: a plain zip writer (deflate from node:zlib), no ZIP64, so a
// backup holds at most 65,535 files and 4 GB; a bigger one is refused before anything is sent.
//
// Symbolic links are skipped (never followed), as is anything that isn't a regular file, so a link
// planted in a vault can't pull in files from elsewhere on the server.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';

const deflateRaw = promisify(zlib.deflateRaw);
const MAX_FILES = 0xffff;
const MAX_BYTES = 0xffffffff;

/**
 * Every regular file under `root` as { abs, name, size, mtime }, `name` prefixed with `prefix`.
 * `skip(rel, isDir)` leaves out a path (rel uses '/').
 */
export function listFiles(root, prefix, skip = () => false) {
  const out = [];
  const walk = (dir, rel) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      const abs = path.join(dir, e.name);
      let st;
      try { st = fs.lstatSync(abs); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) { if (!skip(r, true)) walk(abs, r); continue; }
      if (!st.isFile() || skip(r, false)) continue;
      out.push({ abs, name: prefix + r, size: st.size, mtime: st.mtime });
    }
  };
  if (fs.existsSync(root)) walk(path.resolve(root), '');
  return out;
}

function dosTime(d) {
  const y = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** A consistent copy of a SQLite database that may be open (WAL) right now, as a Buffer. */
function sqliteCopy(abs) {
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tickmark-backup-')), 'copy.sqlite');
  try {
    const db = new DatabaseSync(abs, { readOnly: true });
    try { db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`); } finally { db.close(); }
    return fs.readFileSync(tmp);
  } finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
}

/** Refuses (status 413) a set of files a plain zip can't hold. */
export function checkLimits(files) {
  const total = files.reduce((n, f) => n + f.size, 0);
  if (files.length > MAX_FILES || total > MAX_BYTES * 0.9) {
    throw Object.assign(new Error(`That backup is too big for one zip (${files.length} files, ${Math.round(total / 1e6)} MB): back up the folders directly instead`), { status: 413 });
  }
}

/**
 * Write a zip of `files` to the HTTP response `res`. Waits for the client to keep up, and stops if it
 * goes away. SQLite files (.sqlite) are copied through SQLite so a database in use is still consistent.
 */
export async function sendZip(res, filename, files) {
  checkLimits(files);
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="${filename.replace(/[^\w.-]/g, '_')}"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  let offset = 0;
  let gone = false;
  res.on('close', () => { gone = true; });
  const write = async (buf) => {
    if (gone) throw new Error('client went away');
    offset += buf.length;
    if (offset > MAX_BYTES) throw new Error('zip over 4 GB');
    if (!res.write(buf)) await new Promise((r) => { res.once('drain', r); res.once('close', r); });
  };
  const central = [];
  try {
    for (const f of files) {
      let data;
      try { data = /\.sqlite$/.test(f.abs) ? sqliteCopy(f.abs) : fs.readFileSync(f.abs); } catch { continue; } // gone meanwhile
      const crc = zlib.crc32(data);
      let method = 8, body = await deflateRaw(data);
      if (body.length >= data.length) { method = 0; body = data; }
      const name = Buffer.from(f.name, 'utf8');
      const { time, date } = dosTime(f.mtime);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0x0800, 6); // names are UTF-8
      local.writeUInt16LE(method, 8);
      local.writeUInt16LE(time, 10);
      local.writeUInt16LE(date, 12);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(body.length, 18);
      local.writeUInt32LE(data.length, 22);
      local.writeUInt16LE(name.length, 26);
      local.writeUInt16LE(0, 28);
      const at = offset;
      await write(local); await write(name); await write(body);
      central.push({ name, crc, csize: body.length, usize: data.length, method, time, date, at });
    }
    const cdStart = offset;
    for (const c of central) {
      const h = Buffer.alloc(46);
      h.writeUInt32LE(0x02014b50, 0);
      h.writeUInt16LE(0x0314, 4); // made on Unix, zip 2.0
      h.writeUInt16LE(20, 6);
      h.writeUInt16LE(0x0800, 8);
      h.writeUInt16LE(c.method, 10);
      h.writeUInt16LE(c.time, 12);
      h.writeUInt16LE(c.date, 14);
      h.writeUInt32LE(c.crc, 16);
      h.writeUInt32LE(c.csize, 20);
      h.writeUInt32LE(c.usize, 24);
      h.writeUInt16LE(c.name.length, 28);
      h.writeUInt32LE((0o100600 << 16) >>> 0, 38); // a private regular file
      h.writeUInt32LE(c.at, 42);
      await write(h); await write(c.name);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(central.length, 8);
    end.writeUInt16LE(central.length, 10);
    end.writeUInt32LE(offset - cdStart, 12);
    end.writeUInt32LE(cdStart, 16);
    await write(end);
    res.end();
  } catch (e) {
    if (!gone) console.error('Backup stopped:', e.message);
    res.destroy();
  }
}

// What goes in. Notes: the whole vault (with .attachments, .trash, and the hidden folders the app
// keeps there), plus that person's settings (config.json) and index.sqlite, which besides the search
// index holds the sync state, sync history and Deleted tasks. Note history (history.git) is only in
// the server backup, and only if asked for.
const SQLITE_SIDE = /\.sqlite-(wal|shm|journal)$/; // copied through SQLite instead
const TEMP = /\.tmp$/;

/** Files for one person's notes backup. */
export function notesFiles({ vaultDir, dataDir }) {
  return [
    ...listFiles(vaultDir, 'notes/', (rel) => TEMP.test(rel)),
    ...listFiles(dataDir, 'settings/', (rel, isDir) => isDir || !['config.json', 'index.sqlite'].includes(rel)),
  ];
}

/** Files for the whole server: the data folder and the vault folder(s). */
export function serverFiles({ dataRoot, vaultRoot, history = false }) {
  const skipData = (rel, isDir) => {
    const base = rel.split('/').pop();
    if (isDir) return (base === 'history.git' && !history) || (rel === 'demo');
    return SQLITE_SIDE.test(rel) || TEMP.test(rel);
  };
  const files = listFiles(dataRoot, 'data/', skipData);
  // A vault inside the data folder (or the other way round) is only listed once.
  const v = path.resolve(vaultRoot), d = path.resolve(dataRoot);
  if (!v.startsWith(d + path.sep) && v !== d) {
    files.push(...listFiles(vaultRoot, 'vault/', (rel, isDir) => (isDir ? path.join(v, rel) === d : TEMP.test(rel))));
  }
  return files;
}

export const backupName = (kind, who) => `tickmark-${kind}${who ? '-' + who : ''}-${new Date().toISOString().slice(0, 10)}.zip`;
