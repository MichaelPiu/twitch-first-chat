import http from 'node:http';
import { stat } from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import { join, extname, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';

import { config as baseConfig } from './config.js';
import { Logger } from './logger.js';
import { openDb } from './db.js';
import { SettingsStore, overlaySettings } from './settings.js';
import { FirstChatTracker } from './tracker.js';
import { TwitchAuth } from './twitch/auth.js';
import { Helix } from './twitch/api.js';
import { TwitchService } from './twitch/service.js';
import { Hub } from './hub.js';
import { AdminAuth } from './adminAuth.js';
import { SoundStore, formatMB } from './sound.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = join(ROOT, 'public');
const require = createRequire(import.meta.url);
const VERSION = require('../package.json').version;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json',
};

function fontFile() {
  try {
    const pkg = dirname(require.resolve('@fontsource-variable/inter/package.json'));
    const f = join(pkg, 'files', 'inter-latin-wght-normal.woff2');
    return existsSync(f) ? f : null;
  } catch { return null; }
}

export async function createApp(overrides = {}) {
  const config = { ...baseConfig, ...overrides };
  const log = new Logger(config.logLevel);
  const { db, kv, close: closeDb } = openDb(config.dataDir);
  const settings = new SettingsStore(kv);
  const tracker = new FirstChatTracker({ db, kv, log, settings });
  const auth = new TwitchAuth({ config, kv, log });
  const helix = new Helix({ config, auth, log });
  const twitch = new TwitchService({ config, auth, helix, tracker, log });
  const hub = new Hub({ log });
  const admin = new AdminAuth({ config, kv, log });
  const FONT = fontFile();
  const sounds = new SoundStore({ dataDir: config.dataDir, kv, log, maxBytes: config.soundMaxBytes });
  sounds.cleanupTemp();

  const overlayPayload = () => ({ ...overlaySettings(settings.get()), customSound: sounds.meta()?.hash || null });

  let overlayKey = kv.get('overlay.key');
  if (!overlayKey) { overlayKey = randomBytes(18).toString('base64url'); kv.set('overlay.key', overlayKey); }

  // ---- Stato per la dashboard ---------------------------------------------

  const fullState = () => ({
    twitch: { auth: auth.status(), service: twitch.status() },
    stream: tracker.state(),
    settings: settings.get(),
    overlay: { key: overlayKey, connected: hub.liveOverlayCount(), sound: sounds.meta(), soundMaxBytes: config.soundMaxBytes, publicUrl: config.publicUrl || null },
    version: VERSION,
  });
  const pushState = () => hub.admins.size && hub.admin({ type: 'state', state: fullState() });
  const pushNotified = () => hub.admin({ type: 'notified', list: tracker.notifiedList(), stream: tracker.state() });

  let stateTimer = null;
  const schedulePush = () => { clearTimeout(stateTimer); stateTimer = setTimeout(pushState, 50); };

  auth.on('change', schedulePush);
  twitch.on('change', schedulePush);
  tracker.on('stream', schedulePush);
  tracker.on('reset', () => { pushNotified(); schedulePush(); });
  tracker.on('notified', () => pushNotified());
  log.on('entry', (e) => hub.admin({ type: 'log', entry: e }));

  twitch.on('first_chat', (n) => hub.notify(n));

  hub.onOverlayConnect = (ws) => hub.sendSettingsTo(ws, overlayPayload());
  hub.onClientsChange = schedulePush;
  hub.onAdminConnect = (ws) => {
    ws.send(JSON.stringify({ type: 'state', state: fullState() }));
    ws.send(JSON.stringify({ type: 'notified', list: tracker.notifiedList(), stream: tracker.state() }));
    ws.send(JSON.stringify({ type: 'logs', entries: log.recent(150) }));
  };

  const pruneTimer = setInterval(() => tracker.prune(), 3600_000);
  pruneTimer.unref?.();

  // ---- HTTP helpers ---------------------------------------------------------

  const clientIp = (req) => (config.trustProxy && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress;

  function send(res, status, body, headers = {}) {
    const isJson = typeof body === 'object' && !(body instanceof Buffer);
    const data = isJson ? JSON.stringify(body) : body;
    res.writeHead(status, {
      'Content-Type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      ...headers,
    });
    res.end(data);
  }

  async function readBody(req, limit = 64 * 1024) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > limit) throw Object.assign(new Error('Richiesta troppo grande'), { status: 413 });
      chunks.push(c);
    }
    return Buffer.concat(chunks);
  }

  async function readJson(req) {
    const buf = await readBody(req);
    if (!buf.length) return {};
    try { return JSON.parse(buf.toString('utf8')); } catch { throw Object.assign(new Error('JSON non valido'), { status: 400 }); }
  }

  const SEC_HEADERS = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };
  const CSP_ADMIN = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://static-cdn.jtvnw.net; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
  const CSP_OVERLAY = "default-src 'self'; img-src 'self' data: https://static-cdn.jtvnw.net; connect-src 'self'; media-src 'self' blob:; frame-ancestors 'self'; base-uri 'none'";

  async function serveFile(res, file, extraHeaders = {}) {
    try {
      const st = await stat(file);
      if (!st.isFile()) return send(res, 404, 'Not found');
      const type = MIME[extname(file)] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': st.size,
        'Cache-Control': type.startsWith('font/') ? 'public, max-age=31536000, immutable' : 'no-cache',
        ...SEC_HEADERS,
        ...extraHeaders,
      });
      createReadStream(file).pipe(res);
    } catch {
      send(res, 404, 'Not found');
    }
  }

  function staticPath(urlPath) {
    const p = normalize(decodeURIComponent(urlPath)).replace(/^([/\\])+/, '');
    const full = join(PUBLIC, p);
    if (!full.startsWith(PUBLIC)) return null;
    return full;
  }

  const requireAdmin = (req, res) => {
    if (!admin.isAuthed(req)) { send(res, 401, { error: 'Accesso richiesto' }); return false; }
    // Protezione CSRF: le richieste di modifica devono arrivare dal JS della dashboard.
    if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'dashboard') { send(res, 403, { error: 'Richiesta non valida' }); return false; }
    return true;
  };

  // ---- API ------------------------------------------------------------------

  async function api(req, res, url) {
    const path = url.pathname;
    const m = req.method;

    if (path === '/api/login' && m === 'POST') {
      const { password } = await readJson(req);
      const r = admin.checkPassword(String(password || ''), clientIp(req));
      if (!r.ok) return send(res, r.locked ? 429 : 401, { error: r.locked ? 'Troppi tentativi: riprova tra 5 minuti' : 'Password errata' });
      const token = admin.createSession();
      return send(res, 200, { ok: true }, { 'Set-Cookie': admin.cookie(token) });
    }
    if (path === '/api/logout' && m === 'POST') {
      admin.destroySession(admin.tokenFromReq(req));
      return send(res, 200, { ok: true }, { 'Set-Cookie': admin.cookie('', 0) });
    }

    if (!requireAdmin(req, res)) return;

    if (path === '/api/state' && m === 'GET') return send(res, 200, fullState());
    if (path === '/api/notified' && m === 'GET') return send(res, 200, { list: tracker.notifiedList(), stream: tracker.state() });
    if (path === '/api/logs' && m === 'GET') return send(res, 200, { entries: log.recent(200) });

    if (path === '/api/settings' && m === 'PUT') {
      const s = settings.update(await readJson(req));
      hub.sendOverlaySettings(overlayPayload());
      schedulePush();
      return send(res, 200, s);
    }

    if (path === '/api/twitch/credentials' && m === 'PUT') {
      auth.setCredentials(await readJson(req));
      return send(res, 200, auth.status());
    }
    if (path === '/api/twitch/connect' && m === 'POST') return send(res, 200, { device: await auth.startDeviceFlow() });
    if (path === '/api/twitch/cancel' && m === 'POST') { auth.cancelDeviceFlow(); return send(res, 200, { ok: true }); }
    if (path === '/api/twitch/disconnect' && m === 'POST') { await auth.disconnect(); return send(res, 200, { ok: true }); }
    if (path === '/api/twitch/reconnect' && m === 'POST') { twitch.restart(); return send(res, 200, { ok: true }); }

    if (path === '/api/test' && m === 'POST') {
      const body = await readJson(req);
      const name = String(body.name || 'UtenteDiProva').slice(0, 25);
      const n = {
        id: `test_${Date.now()}_${randomBytes(3).toString('hex')}`, kind: 'test', userId: 'test', login: name.toLowerCase(),
        displayName: name, message: String(body.message || 'Ciao a tutti! 👋').slice(0, 300),
        avatarUrl: twitch.broadcaster?.profile_image_url || null, at: Date.now(),
      };
      hub.notify(n);
      log.info('Notifica di prova inviata', { name });
      return send(res, 200, { ok: true, widgets: hub.liveOverlayCount() });
    }

    // Simulatore: passa dalla stessa logica dei messaggi reali.
    if (path === '/api/simulate' && m === 'POST') {
      const b = await readJson(req);
      const name = String(b.name || '').trim().slice(0, 25) || 'Simulato';
      const userId = `sim-${String(b.userId || name.toLowerCase()).replace(/[^a-z0-9_-]/gi, '').slice(0, 30)}`;
      const event = {
        chatter_user_id: userId, chatter_user_login: name.toLowerCase().replace(/[^a-z0-9_]/g, ''), chatter_user_name: name,
        message_id: `sim-${Date.now()}-${randomBytes(4).toString('hex')}`, message: { text: String(b.message || 'Ciao!') },
      };
      const r = tracker.handleChatMessage(event, { broadcasterId: twitch.broadcaster?.id, simulated: true });
      if (r.action === 'notify') hub.notify(r.notification);
      return send(res, 200, { action: r.action, reason: r.reason });
    }

    if (path === '/api/reset' && m === 'POST') {
      const { confirm } = await readJson(req);
      if (confirm !== 'RESET') return send(res, 400, { error: 'Conferma mancante' });
      return send(res, 200, { removed: tracker.resetCurrent('manual') });
    }
    const um = path.match(/^\/api\/notified\/([^/]+)$/);
    if (um && m === 'DELETE') return send(res, 200, { removed: tracker.removeUser(decodeURIComponent(um[1])) });

    if (path === '/api/overlay-key/rotate' && m === 'POST') {
      overlayKey = randomBytes(18).toString('base64url');
      kv.set('overlay.key', overlayKey);
      for (const ws of hub.overlays) ws.close(4401, 'key rotated');
      log.info('Chiave del widget rigenerata: aggiorna l\'URL in OBS');
      schedulePush();
      return send(res, 200, { key: overlayKey });
    }

    if (path === '/api/sound' && m === 'POST') {
      // Rifiuta subito i file troppo grandi (prima di riceverli).
      const declared = Number(req.headers['content-length']);
      if (Number.isFinite(declared) && declared > config.soundMaxBytes) {
        // Scarta il corpo senza salvarlo (fino a un tetto), poi rispondi: chiudere
        // subito la connessione farebbe fallire l'invio lato browser senza messaggio.
        const tooBig = `File troppo grande (massimo ${formatMB(config.soundMaxBytes)})`;
        if (declared > config.soundMaxBytes * 4) { send(res, 413, { error: tooBig }, { Connection: 'close' }); return req.destroy(); }
        req.resume();
        await new Promise((r) => { req.on('end', r); req.on('close', r); });
        return send(res, 413, { error: tooBig });
      }
      const buf = await readBody(req, config.soundMaxBytes);
      const meta = await sounds.save(buf, req.headers['x-file-name']);
      // I widget OBS ricevono il nuovo hash e scaricano il file senza ricaricare la pagina.
      hub.sendOverlaySettings(overlayPayload());
      schedulePush();
      return send(res, 200, meta);
    }
    if (path === '/api/sound' && m === 'DELETE') {
      await sounds.remove();
      hub.sendOverlaySettings(overlayPayload());
      schedulePush();
      return send(res, 200, { ok: true });
    }

    send(res, 404, { error: 'Endpoint sconosciuto' });
  }

  // ---- Router ---------------------------------------------------------------

  async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    try {
      if (path.startsWith('/api/')) return await api(req, res, url);


      if (path === '/healthz') return send(res, 200, { ok: true, version: VERSION, eventsub: twitch.eventsub.state, live: tracker.stream.live });

      if (path === '/') { res.writeHead(302, { Location: '/admin' }); return res.end(); }

      if (path === '/overlay' || path === '/overlay/') {
        return serveFile(res, join(PUBLIC, 'overlay', 'index.html'), { 'Content-Security-Policy': CSP_OVERLAY });
      }
      if (path === '/admin' || path === '/admin/') {
        const page = admin.isAuthed(req) ? 'index.html' : 'login.html';
        return serveFile(res, join(PUBLIC, 'admin', page), { 'Content-Security-Policy': CSP_ADMIN });
      }
      if (path === '/fonts/inter.woff2') {
        if (!FONT) return send(res, 404, 'Not found');
        return serveFile(res, FONT, { 'Access-Control-Allow-Origin': '*' });
      }
      if (path === '/sound/custom') {
        if (url.searchParams.get('key') !== overlayKey && !admin.isAuthed(req)) return send(res, 403, 'Forbidden');
        const file = await sounds.read();
        if (!file) return send(res, 404, 'Not found');
        // L'URL contiene l'hash (?v=): un nuovo file ha un nuovo URL, quindi la cache è sicura.
        res.writeHead(200, { 'Content-Type': file.meta.type, 'Content-Length': file.data.length, 'Cache-Control': 'private, max-age=86400', ETag: `"${file.meta.hash}"`, ...SEC_HEADERS });
        return res.end(file.data);
      }
      if (req.method === 'GET' && (path.startsWith('/overlay/') || path.startsWith('/admin/') || path.startsWith('/shared/'))) {
        const file = staticPath(path);
        if (file && !file.endsWith('.html')) return serveFile(res, file);
      }
      send(res, 404, 'Not found');
    } catch (e) {
      const status = e.status || 500;
      if (status >= 500) log.error('Errore richiesta', { path, error: e.message });
      if (!res.headersSent) send(res, status, { error: e.message });
      else res.end();
    }
  }

  const server = http.createServer(handler);
  server.keepAliveTimeout = 65_000;

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://localhost');
    socket.on('error', () => socket.destroy());
    if (url.pathname === '/ws/overlay') {
      if (url.searchParams.get('key') !== overlayKey) {
        // Chiave errata: accetta e chiudi con un codice esplicito per il widget.
        return hub.wss.handleUpgrade(req, socket, head, (ws) => ws.close(4401, 'invalid key'));
      }
      return hub.handleUpgrade(req, socket, head, 'overlay', { preview: url.searchParams.get('preview') === '1' });
    }
    if (url.pathname === '/ws/admin') {
      if (!admin.isAuthed(req)) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }
      return hub.handleUpgrade(req, socket, head, 'admin');
    }
    socket.destroy();
  });

  async function start() {
    await new Promise((resolve) => server.listen(config.port, config.host, resolve));
    const addr = server.address();
    log.info(`Twitch First Chat ${VERSION} avviato su http://${config.host}:${addr.port}`, { dashboard: '/admin', overlay: '/overlay?key=…' });
    if (!auth.isConfigured()) log.warn('Client ID Twitch non configurato: aprire la dashboard');
    else if (!auth.isAuthorized()) log.warn('Twitch non collegato: aprire la dashboard e premere "Collega Twitch"');
    auth.start();
    twitch.start();
    return addr.port;
  }

  async function stop() {
    clearTimeout(stateTimer);
    for (const em of [twitch, auth, tracker, log]) em.removeAllListeners();
    twitch.close();
    auth.stop();
    hub.closeAll();
    clearInterval(pruneTimer);
    const closed = new Promise((r) => server.close(() => r()));
    server.closeAllConnections?.();
    await closed;
    closeDb();
  }

  return { start, stop, server, config, log, kv, tracker, auth, twitch, hub, settings, get overlayKey() { return overlayKey; }, admin };
}

// Avvio diretto (non durante i test).
if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  const app = await createApp();
  await app.start();
  let stopping = false;
  const shutdown = async (sig) => {
    if (stopping) return;
    stopping = true;
    app.log.info(`Arresto del servizio (${sig})`);
    const force = setTimeout(() => process.exit(0), 5000);
    try { await app.stop(); } finally { clearTimeout(force); process.exit(0); }
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (e) => app.log.error('Promise non gestita', { error: String(e?.message || e) }));
  process.on('uncaughtException', (e) => app.log.error('Eccezione non gestita', { error: String(e?.stack || e) }));
}
