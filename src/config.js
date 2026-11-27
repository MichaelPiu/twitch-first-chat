// Configurazione da variabili d'ambiente. I segreti restano solo nel backend.
const env = process.env;

export const config = {
  port: Number(env.PORT) || 3977,
  host: env.HOST || '0.0.0.0',
  dataDir: env.DATA_DIR || './data',
  logLevel: env.LOG_LEVEL || 'info',

  // Credenziali dell'app Twitch (dev.twitch.tv/console). Se vuote si possono
  // inserire dalla dashboard: vengono salvate nel database del server.
  clientId: env.TWITCH_CLIENT_ID || '',
  clientSecret: env.TWITCH_CLIENT_SECRET || '',
  // Canale da monitorare. Vuoto = il canale dell'account che autorizza.
  channel: (env.TWITCH_CHANNEL || '').trim().toLowerCase(),

  // Password della dashboard. Se vuota ne viene generata una al primo avvio
  // (stampata nei log e salvata in DATA_DIR/admin-password.txt).
  adminPassword: env.ADMIN_PASSWORD || '',
  // Imposta a "true" solo se la dashboard è servita in HTTPS (reverse proxy).
  secureCookies: env.SECURE_COOKIES === 'true',
  // Fidati di X-Forwarded-* solo dietro un reverse proxy che conosci.
  trustProxy: env.TRUST_PROXY === 'true',
  // Dimensione massima del suono personalizzato (MB).
  soundMaxBytes: Math.round((Number(env.SOUND_MAX_MB) || 10) * 1024 * 1024),

  // URL base mostrato nella dashboard per OBS, es. http://umbrel.local:3977
  publicUrl: (env.PUBLIC_URL || '').replace(/\/+$/, ''),

  // Endpoint Twitch (sovrascrivibili solo per i test automatici).
  authBase: env.TWITCH_AUTH_BASE || 'https://id.twitch.tv',
  apiBase: env.TWITCH_API_BASE || 'https://api.twitch.tv/helix',
  eventsubUrl: env.TWITCH_EVENTSUB_URL || 'wss://eventsub.wss.twitch.tv/ws',
};
