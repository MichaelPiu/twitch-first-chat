// Test end-to-end: backend reale + finto Twitch + widget OBS simulati.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { startMockTwitch } from './mock-twitch.js';
import { createApp } from '../src/server.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let mock, app, port, dataDir, cookie;
const overlays = [];

function cfg() {
  return {
    port, host: '127.0.0.1', dataDir, logLevel: 'warn',
    clientId: 'testclientid123', clientSecret: 'secret', channel: '', adminPassword: 'pw-test',
    authBase: mock.base, apiBase: `${mock.base}/helix`, eventsubUrl: mock.wsUrl,
  };
}

function openOverlay(key, { preview = false } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/overlay?key=${encodeURIComponent(key)}${preview ? '&preview=1' : ''}`);
    const o = { ws, notes: [], closeCode: null };
    ws.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'notify') o.notes.push(m); });
    ws.on('close', (c) => { o.closeCode = c; });
    ws.on('open', () => resolve(o));
    ws.on('error', reject);
    overlays.push(o);
  });
}

async function adminFetch(method, path, body) {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { cookie, 'X-Requested-With': 'dashboard', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}

let main; // widget OBS principale
const names = () => main.notes.filter((n) => n.notification.kind === 'first_chat').map((n) => n.notification.displayName);

async function settle() { await sleep(250); }

before(async () => {
  mock = await startMockTwitch();
  dataDir = mkdtempSync(join(tmpdir(), 'tfc-test-'));
  port = 0;
  app = await createApp(cfg());
  port = await app.start();

  // Login dashboard
  const r = await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'pw-test' }) });
  assert.equal(r.status, 200);
  cookie = r.headers.get('set-cookie').split(';')[0];
});

after(async () => {
  for (const o of overlays) o.ws.terminate();
  await app?.stop();
  await mock?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

test('API admin protette: senza cookie 401, senza header anti-CSRF 403', async () => {
  const a = await fetch(`http://127.0.0.1:${port}/api/state`);
  assert.equal(a.status, 401);
  const b = await fetch(`http://127.0.0.1:${port}/api/reset`, { method: 'POST', headers: { cookie } });
  assert.equal(b.status, 403);
  const c = await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"password":"sbagliata"}' });
  assert.equal(c.status, 401);
});

test('widget con chiave errata viene rifiutato (4401)', async () => {
  const o = await openOverlay('chiave-sbagliata');
  await mock.waitFor(() => o.closeCode !== null);
  assert.equal(o.closeCode, 4401);
});

test('collegamento Twitch con Device Code Flow e sottoscrizioni EventSub', async () => {
  const r = await adminFetch('POST', '/api/twitch/connect');
  assert.equal(r.status, 200);
  assert.equal(r.body.device.userCode, 'ABCD-1234');
  mock.approved = true; // l'utente inserisce il codice su twitch.tv/activate
  await mock.waitFor(() => mock.active().length === 1 && mock.active()[0].subs.length === 3, 8000);
  const types = mock.subscriptions.map((s) => s.type).sort();
  assert.deepEqual(types, ['channel.chat.message', 'stream.offline', 'stream.online']);
  const chat = mock.subscriptions.find((s) => s.type === 'channel.chat.message');
  assert.deepEqual(chat.condition, { broadcaster_user_id: '1000', user_id: '1000' });
  assert.equal(chat.transport.method, 'websocket');

  // I token non vengono mai inviati alla dashboard.
  const st = await adminFetch('GET', '/api/state');
  assert.equal(st.body.twitch.auth.authorized, true);
  assert.ok(!JSON.stringify(st.body).includes('at_'), 'access token esposto');
  assert.ok(!JSON.stringify(st.body).includes('secret'), 'client secret esposto');
});

test('offline: nessuna notifica (impostazione predefinita)', async () => {
  main = await openOverlay(app.overlayKey);
  mock.chat('2001', 'mario', 'ciao prima della live');
  await settle();
  assert.deepEqual(names(), []);
});

test('primo messaggio per utente: Mario, Luca, nuovo utente', async () => {
  mock.online('stream-A');
  await mock.waitFor(() => app.tracker.stream.live && app.tracker.stream.streamId === 'stream-A');

  mock.chat('2001', 'mario', 'Ciao!');
  mock.chat('2001', 'mario', 'Come stai?');
  mock.chat('2001', 'mario', 'Bellissima live!');
  mock.chat('2002', 'luca', 'Buonasera!');
  for (let i = 0; i < 50; i++) mock.chat('2002', 'luca', `messaggio ${i}`);
  mock.chat('2003', 'nuovo', 'eccomi');
  await settle();

  assert.deepEqual(names(), ['Mario', 'Luca', 'Nuovo']);
  const mario = main.notes[0].notification;
  assert.equal(mario.userId, '2001');
  assert.equal(mario.avatarUrl, 'https://static-cdn.jtvnw.net/x/2001.png');
  assert.equal(main.notes[0].playSound, true);
});

test('identificazione per User ID: cambio nome non rigenera la notifica', async () => {
  mock.chat('2001', 'mario_nuovo_nome', 'ho cambiato nome');
  await settle();
  assert.deepEqual(names(), ['Mario', 'Luca', 'Nuovo']);
});

test('messaggi duplicati (stesso message_id) ignorati', async () => {
  const before = names().length;
  const { chatId, metaId } = mock.chat('2004', 'giulia', 'ciao');
  mock.chat('2004', 'giulia', 'ciao', { message_id: chatId, metaId });          // ritrasmissione identica
  mock.chat('2004', 'giulia', 'ciao', { message_id: chatId });                  // stesso messaggio, nuovo envelope
  await settle();
  assert.equal(names().length, before + 1);
});

test('bot e streamer ignorati', async () => {
  const before = names().length;
  mock.chat('3000', 'nightbot', 'comando');
  mock.chat('1000', 'streamer', 'ciao chat');
  await settle();
  assert.equal(names().length, before);
});

test('caduta della connessione EventSub: riconnessione e nessuna notifica doppia', async () => {
  const before = names().length;
  const subsBefore = mock.subscriptions.length;
  mock.dropAll();
  await mock.waitFor(() => mock.active().length === 1 && mock.active()[0].subs.length === 3, 10000);
  assert.equal(mock.subscriptions.length, subsBefore + 3, 'sottoscrizioni ricreate');
  mock.chat('2001', 'mario', 'sono tornato');
  mock.chat('2002', 'luca', 'anche io');
  await settle();
  assert.equal(names().length, before);
  mock.chat('2005', 'sara', 'prima volta');
  await settle();
  assert.equal(names().at(-1), 'Sara');
});

test('session_reconnect: migrazione senza nuove sottoscrizioni e senza duplicati', async () => {
  const subsBefore = mock.subscriptions.length;
  const before = names().length;
  const oldSession = mock.active()[0].sessionId;
  const oldWs = mock.active()[0].ws;
  mock.requestReconnect();
  await mock.waitFor(() => oldWs.readyState === WebSocket.CLOSED && mock.conns.length === 1 && app.twitch.eventsub.state === 'connected');
  assert.equal(mock.active()[0].sessionId, oldSession, 'sessione migrata');
  // Durante la migrazione Twitch può consegnare lo stesso evento due volte
  // (vecchia e nuova connessione): stesso metadata.message_id.
  const dup = mock.chat('2006', 'paolo', 'ciao durante la migrazione');
  mock.chat('2006', 'paolo', 'ciao durante la migrazione', { message_id: dup.chatId, metaId: dup.metaId });
  await settle();
  assert.equal(mock.subscriptions.length, subsBefore, 'nessuna nuova sottoscrizione');
  assert.equal(names().length, before + 1);
  assert.equal(names().filter((n) => n === 'Paolo').length, 1);
});

test('widget OBS che si riconnette non riceve né genera duplicati', async () => {
  main.ws.close();
  await sleep(100);
  main = await openOverlay(app.overlayKey);
  mock.chat('2001', 'mario', 'ancora io');
  await settle();
  assert.deepEqual(names(), []);
});

test('un solo widget riproduce il suono; l\'anteprima mai', async () => {
  const second = await openOverlay(app.overlayKey);
  const preview = await openOverlay(app.overlayKey, { preview: true });
  mock.chat('2007', 'elena', 'ciao');
  await settle();
  assert.equal(main.notes.at(-1).playSound, true);
  assert.equal(second.notes.at(-1).playSound, false);
  assert.equal(preview.notes.at(-1).playSound, false);
  second.ws.close();
  preview.ws.close();
});

test('riavvio del backend durante la live: lista conservata', async () => {
  const listBefore = (await adminFetch('GET', '/api/notified')).body.list.length;
  await app.stop();
  app = await createApp(cfg());
  await app.start();
  await mock.waitFor(() => mock.active().length === 1 && app.twitch.eventsub.state === 'connected', 8000);
  const login = await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'pw-test' }) });
  cookie = login.headers.get('set-cookie').split(';')[0];
  main = await openOverlay(app.overlayKey);

  assert.equal(app.tracker.stream.streamId, 'stream-A');
  assert.equal((await adminFetch('GET', '/api/notified')).body.list.length, listBefore);
  mock.chat('2001', 'mario', 'dopo il riavvio');
  mock.chat('2002', 'luca', 'dopo il riavvio');
  await settle();
  assert.deepEqual(names(), []);
});

test('breve offline/online con lo stesso stream ID: lista mantenuta', async () => {
  mock.offline();
  await mock.waitFor(() => !app.tracker.stream.live);
  mock.online('stream-A');
  await mock.waitFor(() => app.tracker.stream.live);
  mock.chat('2001', 'mario', 'ci sono');
  await settle();
  assert.deepEqual(names(), []);
});

test('nuova live: lista azzerata, Mario notificato di nuovo una sola volta', async () => {
  mock.offline();
  await mock.waitFor(() => !app.tracker.stream.live);
  mock.online('stream-B');
  await mock.waitFor(() => app.tracker.stream.streamId === 'stream-B');
  assert.equal((await adminFetch('GET', '/api/notified')).body.list.length, 0);
  mock.chat('2001', 'mario', 'Ciao nuova live!');
  mock.chat('2001', 'mario', 'secondo messaggio');
  await settle();
  assert.deepEqual(names(), ['Mario']);
});

test('nuova live rilevata all\'avvio anche se stream.online è andato perso', async () => {
  await app.stop();
  mock.stream = { id: 'stream-C', started_at: new Date().toISOString() }; // nessun evento: eravamo spenti
  app = await createApp(cfg());
  await app.start();
  await mock.waitFor(() => app.tracker.stream.streamId === 'stream-C', 8000);
  main = await openOverlay(app.overlayKey);
  const login = await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'pw-test' }) });
  cookie = login.headers.get('set-cookie').split(';')[0];
  mock.chat('2001', 'mario', 'live C');
  mock.chat('2001', 'mario', 'live C bis');
  await settle();
  assert.deepEqual(names(), ['Mario']);
});

test('reset manuale richiede conferma e azzera la lista', async () => {
  const no = await adminFetch('POST', '/api/reset', {});
  assert.equal(no.status, 400);
  const yes = await adminFetch('POST', '/api/reset', { confirm: 'RESET' });
  assert.equal(yes.status, 200);
  assert.equal(yes.body.removed, 1);
  mock.chat('2001', 'mario', 'dopo reset');
  await settle();
  assert.deepEqual(names(), ['Mario', 'Mario']);
});

test('notifiche disattivate: nessun trigger', async () => {
  await adminFetch('PUT', '/api/settings', { enabled: false });
  mock.chat('2010', 'davide', 'ciao');
  await settle();
  assert.ok(!names().includes('Davide'));
  await adminFetch('PUT', '/api/settings', { enabled: true });
});

test('notifica di prova e simulatore non alterano la logica', async () => {
  const before = main.notes.length;
  const t = await adminFetch('POST', '/api/test', { name: 'Prova' });
  assert.equal(t.status, 200);
  const s1 = await adminFetch('POST', '/api/simulate', { name: 'Sim', message: 'uno' });
  const s2 = await adminFetch('POST', '/api/simulate', { name: 'Sim', message: 'due' });
  assert.equal(s1.body.action, 'notify');
  assert.equal(s2.body.action, 'already');
  await settle();
  assert.equal(main.notes.length, before + 2);
  assert.equal(main.notes.at(-2).notification.kind, 'test');
});

test('token scaduto: rinnovo automatico trasparente', async () => {
  mock.validTokens.clear(); // l'access token non è più valido
  const before = mock.tokenN;
  mock.chat('2020', 'chiara', 'ciao'); // la notifica passa comunque (Helix per l'avatar rinnova)
  await settle();
  await sleep(300);
  assert.ok(names().includes('Chiara'));
  assert.ok(mock.tokenN > before, 'token rinnovato');
});
