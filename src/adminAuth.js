import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const COOKIE = 'tfc_session';
const SESSION_TTL_MS = 30 * 24 * 3600_000;
const sha = (s) => createHash('sha256').update(String(s)).digest();

// Accesso alla dashboard con password + cookie di sessione HttpOnly.
export class AdminAuth {
  constructor({ config, kv, log }) {
    this.config = config;
    this.kv = kv;
    this.log = log;
    this.password = config.adminPassword || this._generatedPassword();
    this.attempts = new Map(); // ip -> { n, until }
  }

  _generatedPassword() {
    const file = join(this.config.dataDir, 'admin-password.txt');
    if (existsSync(file)) return readFileSync(file, 'utf8').trim();
    const pwd = randomBytes(12).toString('base64url');
    writeFileSync(file, pwd + '\n', { mode: 0o600 });
    this.log.warn(`ADMIN_PASSWORD non impostata: password generata e salvata in ${file}`);
    console.log(`\n  Password dashboard: ${pwd}\n`);
    return pwd;
  }

  _sessions() {
    const now = Date.now();
    return (this.kv.get('admin.sessions', []) || []).filter((s) => s.exp > now);
  }

  checkPassword(input, ip) {
    const a = this.attempts.get(ip);
    if (a && a.until > Date.now()) return { ok: false, locked: true };
    const ok = timingSafeEqual(sha(input), sha(this.password));
    if (!ok) {
      const n = (a?.n || 0) + 1;
      this.attempts.set(ip, { n, until: n >= 5 ? Date.now() + 5 * 60_000 : 0 });
      this.log.warn('Tentativo di accesso alla dashboard non riuscito', { ip });
      return { ok: false, locked: n >= 5 };
    }
    this.attempts.delete(ip);
    return { ok: true };
  }

  createSession() {
    const token = randomBytes(32).toString('base64url');
    const list = this._sessions();
    list.push({ h: sha(token).toString('hex'), exp: Date.now() + SESSION_TTL_MS });
    this.kv.set('admin.sessions', list.slice(-20));
    return token;
  }

  destroySession(token) {
    if (!token) return;
    const h = sha(token).toString('hex');
    this.kv.set('admin.sessions', this._sessions().filter((s) => s.h !== h));
  }

  isValid(token) {
    if (!token) return false;
    const h = sha(token).toString('hex');
    return this._sessions().some((s) => s.h === h);
  }

  tokenFromReq(req) {
    const raw = req.headers.cookie || '';
    for (const part of raw.split(';')) {
      const [k, ...v] = part.trim().split('=');
      if (k === COOKIE) return decodeURIComponent(v.join('='));
    }
    return null;
  }

  isAuthed(req) { return this.isValid(this.tokenFromReq(req)); }

  cookie(token, maxAgeSec = SESSION_TTL_MS / 1000) {
    return `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${this.config.secureCookies ? '; Secure' : ''}`;
  }
}
