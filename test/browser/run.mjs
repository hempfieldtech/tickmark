// node test/browser/run.mjs            every spec in test/browser/specs
// node test/browser/run.mjs board      only specs whose file name contains "board"
import fs from 'node:fs';
import path from 'node:path';
import { failures } from './lib.mjs';
const dir = path.join(import.meta.dirname, 'specs');
const want = process.argv.slice(2);
const specs = fs.readdirSync(dir).filter((f) => f.endsWith('.mjs') && (!want.length || want.some((w) => f.includes(w)))).sort();
for (const f of specs) {
  console.log(`\n# ${f}`);
  try { await (await import(path.join(dir, f))).default(); } catch (e) { console.log(`FAIL ${f} crashed — ${e.stack || e.message}`); process.exitCode = 1; }
}
const n = failures();
console.log(n ? `\n${n} check(s) failed` : '\nall checks passed');
if (n) process.exitCode = 1;
process.exit();
