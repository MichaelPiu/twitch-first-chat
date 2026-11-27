// Impostazioni modificabili dalla dashboard, con valori di default e
// validazione. Salvate nel database (chiave "settings").

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,              // notifiche attive
  soundEnabled: true,         // suono attivo
  volume: 0.7,                // 0..1
  durationSec: 5,             // permanenza a schermo
  theme: 'light',             // light | dark
  position: 'center',         // center | left | right
  width: 440,                 // larghezza in px riferita a 1920x1080
  topOffset: 28,              // distanza dal bordo superiore (px a 1080p)
  scale: 0,                   // 0 = automatica (larghezza sorgente / 1920)
  opacity: 0.74,              // opacità del vetro (leggibilità sopra la scena)
  showAvatar: true,           // avatar dell'utente (altrimenti icona Twitch)
  showMessage: false,         // mostra anche il testo del primo messaggio
  appName: 'Twitch',
  subtitle: 'ha scritto per la prima volta in chat',
  timeLabel: 'adesso',
  notifyWhenOffline: false,   // notifiche anche quando il canale non è in live
  ignoreBroadcaster: true,    // ignora i messaggi dello streamer
  includeSharedChat: false,   // conta anche i chatter delle chat condivise
  ignoreUsers: ['nightbot', 'streamelements', 'streamlabs', 'moobot', 'fossabot', 'wizebot', 'sery_bot', 'soundalerts'],
});

// Sottoinsieme inviato al widget OBS (nessun dato sensibile).
export const OVERLAY_KEYS = ['enabled', 'soundEnabled', 'volume', 'durationSec', 'theme', 'position', 'width',
  'topOffset', 'scale', 'opacity', 'showAvatar', 'showMessage', 'appName', 'subtitle', 'timeLabel'];

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const text = (v, max) => String(v ?? '').replace(/[\u0000-\u001f]/g, '').slice(0, max);

export function sanitizeSettings(input, base = DEFAULT_SETTINGS) {
  const out = { ...DEFAULT_SETTINGS, ...base };
  if (!input || typeof input !== 'object') return out;
  const has = (k) => Object.prototype.hasOwnProperty.call(input, k);
  const bool = (k) => { if (has(k)) out[k] = Boolean(input[k]); };
  const num = (k, lo, hi) => { if (has(k) && Number.isFinite(Number(input[k]))) out[k] = clamp(Number(input[k]), lo, hi); };

  ['enabled', 'soundEnabled', 'showAvatar', 'showMessage', 'notifyWhenOffline', 'ignoreBroadcaster', 'includeSharedChat'].forEach(bool);
  num('volume', 0, 1);
  num('durationSec', 2, 30);
  num('width', 280, 900);
  num('topOffset', 0, 400);
  num('scale', 0, 4);
  num('opacity', 0.4, 1);
  if (has('theme') && ['light', 'dark'].includes(input.theme)) out.theme = input.theme;
  if (has('position') && ['center', 'left', 'right'].includes(input.position)) out.position = input.position;
  if (has('appName')) out.appName = text(input.appName, 30);
  if (has('subtitle')) out.subtitle = text(input.subtitle, 80);
  if (has('timeLabel')) out.timeLabel = text(input.timeLabel, 20);
  if (has('ignoreUsers')) {
    const list = Array.isArray(input.ignoreUsers) ? input.ignoreUsers : String(input.ignoreUsers).split(/[\s,;]+/);
    out.ignoreUsers = [...new Set(list.map((u) => String(u).trim().toLowerCase().replace(/^@/, '')).filter((u) => /^[a-z0-9_]{1,25}$/.test(u)))].slice(0, 200);
  }
  return out;
}

export function overlaySettings(s) {
  return Object.fromEntries(OVERLAY_KEYS.map((k) => [k, s[k]]));
}

export class SettingsStore {
  constructor(kv) {
    this.kv = kv;
    this.current = sanitizeSettings(kv.get('settings', {}), DEFAULT_SETTINGS);
  }
  get() { return this.current; }
  update(patch) {
    this.current = sanitizeSettings(patch, this.current);
    this.kv.set('settings', this.current);
    return this.current;
  }
}
