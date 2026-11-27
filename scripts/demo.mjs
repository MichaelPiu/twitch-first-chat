// Demo locale senza account Twitch: avvia un finto Twitch e il servizio.
// Uso: npm run demo  → dashboard http://localhost:3977/admin (password: demo)
import { startMockTwitch } from '../test/mock-twitch.js';
import { createApp } from '../src/server.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mock = await startMockTwitch();
mock.approved = true;
const app = await createApp({
  port: Number(process.env.PORT) || 3977, host: '127.0.0.1', // Cartella temporanea nuova a ogni avvio: il finto Twitch emette token nuovi.
  dataDir: mkdtempSync(join(tmpdir(), 'first-chat-demo-')),
  clientId: 'democlientid123', clientSecret: 'demo', adminPassword: 'demo', logLevel: 'info',
  authBase: mock.base, apiBase: `${mock.base}/helix`, eventsubUrl: mock.wsUrl,
});
await app.start();
if (!app.auth.isAuthorized()) await app.auth.startDeviceFlow();
await mock.waitFor(() => app.twitch.eventsub.state === 'connected', 10000);
if (!app.tracker.stream.live) mock.online(`demo-${Date.now()}`);

const people = [['501', 'mario'], ['502', 'luca'], ['503', 'giulia'], ['504', 'pixelpirata']];
let i = 0;
setInterval(() => {
  const [id, login] = people[i % people.length];
  mock.chat(id, login, `messaggio ${++i}`);
}, Number(process.env.DEMO_EVERY_MS) || 4000);
console.log('Demo attiva: dashboard http://localhost:%d/admin (password: demo)', app.server.address().port);
