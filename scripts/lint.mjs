// Controlli statici leggeri (nessuna dipendenza): sintassi JS, JSON valido,
// niente fine riga Windows, niente spazi finali, niente segreti evidenti.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, extname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = fileURLToPath(new URL('..', import.meta.url));
const skip = new Set(['node_modules', '.git', 'data', 'backups', '.claude']);
const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (skip.has(name) || name === '.DS_Store') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full);
    else files.push(full);
  }
})(root);

const errors = [];
const SECRET = /(gho_|ghp_|github_pat_)[A-Za-z0-9_]{20,}|oauth:[a-z0-9]{30}|-----BEGIN [A-Z ]*PRIVATE KEY-----/;
for (const f of files) {
  const rel = relative(root, f);
  const ext = extname(f);
  if (!['.js', '.mjs', '.json', '.html', '.css', '.md', '.yml', '.yaml', '.sh', '.svg', ''].includes(ext)) continue;
  const text = readFileSync(f, 'utf8');
  if (text.includes('\r\n')) errors.push(`${rel}: fine riga CRLF`);
  text.split('\n').forEach((line, i) => {
    if (/[ \t]+$/.test(line) && ext !== '.md') errors.push(`${rel}:${i + 1}: spazi a fine riga`);
  });
  if (SECRET.test(text) && !rel.startsWith('scripts/lint.mjs')) errors.push(`${rel}: possibile segreto nel file`);
  if (ext === '.js' || ext === '.mjs') {
    try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); }
    catch (e) { errors.push(`${rel}: ${e.stderr.toString().split('\n').slice(0, 4).join(' ')}`); }
  }
  if (ext === '.json') { try { JSON.parse(text); } catch (e) { errors.push(`${rel}: JSON non valido (${e.message})`); } }
}

if (errors.length) { console.error(errors.join('\n')); console.error(`\n${errors.length} problemi`); process.exit(1); }
console.log(`lint ok: ${files.length} file controllati`);
