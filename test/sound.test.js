// Test del suono personalizzato: upload, validazione del contenuto, limiti,
// sostituzione, eliminazione, persistenza, aggiornamento live del widget.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { createApp } from '../src/server.js';
import { detectAudioFormat, cleanDisplayName } from '../src/sound.js';

// ---- File di prova ----------------------------------------------------------

function wav(samples = 2000) {
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) data.writeInt16LE(Math.round(Math.sin(i / 8) * 8000), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(22050, 24); h.writeUInt32LE(44100, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
const mp3 = () => Buffer.concat([Buffer.from('ID3'), Buffer.from([3, 0, 0, 0, 0, 0, 0]), Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(600, 0x55)]);
const mp3NoTag = () => Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(600, 0x11)]);
const ogg = () => Buffer.concat([Buffer.from('OggS'), Buffer.alloc(400, 1)]);
const m4a = () => Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypM4A '), Buffer.alloc(400, 2)]);
const png = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(400)]);
const exe = () => Buffer.concat([Buffer.from('MZ'), Buffer.alloc(400)]);
const elf = () => Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(400)]);
const html = () => Buffer.from('<html><script>alert(1)</script>' + ' '.repeat(400));
const mp4video = () => Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypqt  '), Buffer.alloc(400)]);

// ---- Infrastruttura ---------------------------------------------------------

let app, port, dataDir, cookie, overlay;

const cfg = (extra = {}) => ({
  port, host: '127.0.0.1', dataDir, logLevel: 'warn', clientId: '', clientSecret: '', adminPassword: 'pw-sound',
  authBase: 'http://127.0.0.1:9', apiBase: 'http://127.0.0.1:9/helix', eventsubUrl: 'ws://127.0.0.1:9/ws', ...extra,
});
const base = () => `http://127.0.0.1:${port}`;

async function login() {
  const r = await fetch(`${base()}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'pw-sound' }) });
  cookie = r.headers.get('set-cookie').split(';')[0];
}

async function upload(buf, name = 'suono.wav', headers = {}) {
  const r = await fetch(`${base()}/api/sound`, {
    method: 'POST',
    headers: { cookie, 'X-Requested-With': 'dashboard', 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(name), ...headers },
    body: buf,
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}

async function admin(method, path, body) {
  const r = await fetch(base() + path, { method, headers: { cookie, 'X-Requested-With': 'dashboard', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}

function openOverlay() {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/overlay?key=${app.overlayKey}`);
    const o = { ws, settings: [], notes: [] };
    ws.on('message', (d) => {
      const m = JSON.parse(d);
      if (m.type === 'settings') o.settings.push(m.settings);
      if (m.type === 'notify') o.notes.push(m);
    });
    ws.on('open', () => resolve(o));
  });
}
const lastSettings = () => overlay.settings.at(-1);
const waitFor = async (fn, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return; await new Promise((r) => setTimeout(r, 20)); } throw new Error('waitFor timeout'); };
const soundFiles = () => readdirSync(join(dataDir, 'sounds')).filter((f) => !f.startsWith('.'));

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'tfc-sound-'));
  port = 0;
  app = await createApp(cfg());
  port = await app.start();
  await login();
  overlay = await openOverlay();
  await waitFor(() => overlay.settings.length > 0);
});

after(async () => {
  overlay?.ws.terminate();
  await app?.stop();
  rmSync(dataDir, { recursive: true, force: true });
});

// ---- Test -------------------------------------------------------------------

test('riconoscimento del formato dal contenuto', () => {
  assert.equal(detectAudioFormat(wav()), 'wav');
  assert.equal(detectAudioFormat(mp3()), 'mp3');
  assert.equal(detectAudioFormat(mp3NoTag()), 'mp3');
  assert.equal(detectAudioFormat(ogg()), 'ogg');
  assert.equal(detectAudioFormat(m4a()), 'm4a');
  for (const bad of [png(), exe(), elf(), html(), mp4video(), Buffer.alloc(500)]) assert.equal(detectAudioFormat(bad), null);
});

test('nomi file ripuliti: niente percorsi né caratteri pericolosi', () => {
  assert.equal(cleanDisplayName('..%2F..%2Fetc%2Fpasswd.mp3'), 'passwd.mp3');
  assert.equal(cleanDisplayName('C:\\Users\\x\\ding.wav'), 'ding.wav');
  assert.equal(cleanDisplayName('<img onerror=x>.ogg'), 'img onerror=x.ogg');
  assert.equal(cleanDisplayName(''), 'suono');
});

test('endpoint protetti: niente upload anonimi né senza header anti-CSRF', async () => {
  const anon = await fetch(`${base()}/api/sound`, { method: 'POST', body: wav() });
  assert.equal(anon.status, 401);
  const noCsrf = await fetch(`${base()}/api/sound`, { method: 'POST', headers: { cookie }, body: wav() });
  assert.equal(noCsrf.status, 403);
  const del = await fetch(`${base()}/api/sound`, { method: 'DELETE' });
  assert.equal(del.status, 401);
  assert.deepEqual(soundFiles(), []);
});

test('upload di un WAV valido: salvato, configurazione aggiornata, widget avvisato', async () => {
  const before = overlay.settings.length;
  const r = await upload(wav(), 'Mio Ding.wav');
  assert.equal(r.status, 200);
  assert.equal(r.body.format, 'wav');
  assert.equal(r.body.name, 'Mio Ding.wav');
  assert.ok(!JSON.stringify(r.body).includes(dataDir), 'percorso interno esposto');
  assert.deepEqual(soundFiles(), ['custom.wav']);

  // Il widget riceve il nuovo hash senza essere ricaricato.
  await waitFor(() => overlay.settings.length > before && lastSettings().customSound === r.body.hash);

  const st = await admin('GET', '/api/state');
  assert.equal(st.body.overlay.sound.hash, r.body.hash);
  assert.equal(st.body.overlay.soundMaxBytes, 10 * 1024 * 1024);
});

test('il widget scarica il nuovo audio (con chiave), anonimi rifiutati', async () => {
  const hash = lastSettings().customSound;
  const ok = await fetch(`${base()}/sound/custom?key=${app.overlayKey}&v=${hash}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'audio/wav');
  assert.deepEqual(Buffer.from(await ok.arrayBuffer()), wav());
  const bad = await fetch(`${base()}/sound/custom?key=sbagliata`);
  assert.equal(bad.status, 403);
});

test('file non audio rifiutati anche con estensione audio', async () => {
  for (const [buf, name] of [[png(), 'foto.mp3'], [exe(), 'virus.wav'], [elf(), 'bin.ogg'], [html(), 'pagina.m4a'], [mp4video(), 'video.m4a']]) {
    const r = await upload(buf, name, { 'Content-Type': 'audio/mpeg' });
    assert.equal(r.status, 415, name);
    assert.match(r.body.error, /non è un audio supportato/);
  }
  const empty = await upload(Buffer.alloc(0), 'vuoto.mp3');
  assert.equal(empty.status, 400);
  assert.deepEqual(soundFiles(), ['custom.wav'], 'il suono precedente resta intatto');
});

test('file troppo grande rifiutato (limite 10 MB)', async () => {
  const big = Buffer.concat([wav(), Buffer.alloc(10 * 1024 * 1024)]);
  const r = await upload(big, 'enorme.wav');
  assert.equal(r.status, 413);
  assert.match(r.body.error, /troppo grande/);
  assert.deepEqual(soundFiles(), ['custom.wav']);
});

test('sostituzione: il nuovo file prende il posto del precedente', async () => {
  const oldHash = lastSettings().customSound;
  const r = await upload(mp3(), '../../etc/passwd.mp3');
  assert.equal(r.status, 200);
  assert.equal(r.body.format, 'mp3');
  assert.equal(r.body.name, 'passwd.mp3');
  assert.notEqual(r.body.hash, oldHash);
  assert.deepEqual(soundFiles(), ['custom.mp3'], 'vecchio WAV eliminato, nessun file fuori posto');
  await waitFor(() => lastSettings().customSound === r.body.hash);
  const f = await fetch(`${base()}/sound/custom?key=${app.overlayKey}&v=${r.body.hash}`);
  assert.equal(f.headers.get('content-type'), 'audio/mpeg');

  for (const [buf, fmt] of [[ogg(), 'ogg'], [m4a(), 'm4a']]) {
    const x = await upload(buf, `s.${fmt}`);
    assert.equal(x.body.format, fmt);
    assert.deepEqual(soundFiles(), [`custom.${fmt}`]);
  }
});

test('volume e attivazione suono applicati al widget senza riavvio', async () => {
  await admin('PUT', '/api/settings', { volume: 0.3 });
  await waitFor(() => lastSettings().volume === 0.3);
  await admin('PUT', '/api/settings', { soundEnabled: false });
  await waitFor(() => lastSettings().soundEnabled === false);
  await admin('PUT', '/api/settings', { soundEnabled: true, volume: 5 });
  await waitFor(() => lastSettings().soundEnabled === true && lastSettings().volume === 1, 3000);
});

test('persistenza dopo il riavvio del backend', async () => {
  const hash = lastSettings().customSound;
  overlay.ws.terminate();
  await app.stop();
  await new Promise((r) => setTimeout(r, 100)); // il client scarta le connessioni keep-alive chiuse
  app = await createApp(cfg());
  await app.start();
  await login();
  overlay = await openOverlay();
  await waitFor(() => overlay.settings.length > 0);
  assert.equal(lastSettings().customSound, hash);
  assert.equal(lastSettings().volume, 1);
  const f = await fetch(`${base()}/sound/custom?key=${app.overlayKey}&v=${hash}`);
  assert.equal(f.status, 200);
  assert.deepEqual(Buffer.from(await f.arrayBuffer()), m4a());
});

test('eliminazione e ripristino del suono predefinito', async () => {
  const r = await admin('DELETE', '/api/sound');
  assert.equal(r.status, 200);
  await waitFor(() => lastSettings().customSound === null);
  assert.deepEqual(soundFiles(), []);
  assert.equal((await admin('GET', '/api/state')).body.overlay.sound, null);
  const f = await fetch(`${base()}/sound/custom?key=${app.overlayKey}`);
  assert.equal(f.status, 404);
});

test('la logica first-message-only non cambia con il suono', async () => {
  await upload(wav(), 'ding.wav');
  const a = await admin('POST', '/api/simulate', { name: 'Mario', message: 'ciao' });
  const b = await admin('POST', '/api/simulate', { name: 'Mario', message: 'di nuovo' });
  const c = await admin('POST', '/api/simulate', { name: 'Luca', message: 'ciao' });
  assert.deepEqual([a.body.action, b.body.action, c.body.action], ['notify', 'already', 'notify']);
  await waitFor(() => overlay.notes.length === 2);
  assert.deepEqual(overlay.notes.map((n) => [n.notification.displayName, n.playSound]), [['Mario', true], ['Luca', true]]);
});

test('migrazione del suono salvato dalla versione precedente', async () => {
  overlay.ws.terminate();
  await admin('DELETE', '/api/sound');
  app.kv.set('sound.custom', { name: 'vecchio.wav', type: 'audio/wav', size: 1, hash: 'x' });
  await app.stop();
  await new Promise((r) => setTimeout(r, 100)); // il client scarta le connessioni keep-alive chiuse
  writeFileSync(join(dataDir, 'custom-sound'), wav());
  app = await createApp(cfg());
  await app.start();
  await login();
  const st = await admin('GET', '/api/state');
  assert.equal(st.body.overlay.sound.format, 'wav');
  assert.equal(st.body.overlay.sound.name, 'vecchio.wav');
  assert.ok(!existsSync(join(dataDir, 'custom-sound')));
  assert.deepEqual(soundFiles(), ['custom.wav']);
  overlay = await openOverlay();
});
