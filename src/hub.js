import { WebSocketServer } from 'ws';

// Distribuzione in tempo reale verso i widget OBS e la dashboard.
//
// Audio: tra i widget "veri" (non anteprima) connessi, solo il più vecchio
// riproduce il suono. Così una seconda Browser Source aperta per errore non
// raddoppia l'audio.
// Coda: se nessun widget è connesso (es. OBS sta ricaricando la sorgente) le
// notifiche restano in attesa per un minuto e vengono consegnate alla
// riconnessione.

const PENDING_TTL_MS = 60_000;
const PENDING_MAX = 20;

export class Hub {
  constructor({ log }) {
    this.log = log;
    this.overlays = new Set();
    this.admins = new Set();
    this.pending = [];
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
    this._seq = 0;
    this._heartbeat = setInterval(() => this._ping(), 30_000);
    this._heartbeat.unref?.();
  }

  _ping() {
    for (const ws of [...this.overlays, ...this.admins]) {
      if (ws.isAlive === false) { ws.terminate(); continue; }
      ws.isAlive = false;
      try { ws.ping(); } catch { /* */ }
    }
  }

  handleUpgrade(req, socket, head, kind, meta = {}) {
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      ws.isAlive = true;
      ws.on('pong', () => { ws.isAlive = true; });
      ws.meta = { ...meta, connectedAt: Date.now(), seq: ++this._seq };
      if (kind === 'overlay') this._addOverlay(ws);
      else this._addAdmin(ws);
    });
  }

  _send(ws, msg) {
    if (ws.readyState === 1) ws.send(JSON.stringify(msg));
  }

  get soundOwner() {
    let owner = null;
    for (const ws of this.overlays) if (!ws.meta.preview && (!owner || ws.meta.seq < owner.meta.seq)) owner = ws;
    return owner;
  }

  liveOverlayCount() {
    let n = 0;
    for (const ws of this.overlays) if (!ws.meta.preview) n++;
    return n;
  }

  _addOverlay(ws) {
    this.overlays.add(ws);
    const preview = Boolean(ws.meta.preview);
    if (!preview) this.log.info('Widget OBS connesso', { widgets: this.liveOverlayCount() });
    this.onOverlayConnect?.(ws);
    ws.on('close', () => {
      this.overlays.delete(ws);
      if (!preview) this.log.info('Widget OBS disconnesso', { widgets: this.liveOverlayCount() });
      this.onClientsChange?.();
    });
    ws.on('message', () => { /* il widget non invia comandi */ });
    if (!preview) this._flushPending();
    this.onClientsChange?.();
  }

  _addAdmin(ws) {
    this.admins.add(ws);
    this.onAdminConnect?.(ws);
    ws.on('close', () => this.admins.delete(ws));
    ws.on('message', () => { /* comandi solo via API REST */ });
  }

  sendOverlaySettings(settings) {
    for (const ws of this.overlays) this._send(ws, { type: 'settings', settings });
  }

  sendSettingsTo(ws, settings) { this._send(ws, { type: 'settings', settings }); }

  notify(notification) {
    if (this.liveOverlayCount() === 0 && notification.kind !== 'test') {
      this.pending.push({ notification, until: Date.now() + PENDING_TTL_MS });
      if (this.pending.length > PENDING_MAX) this.pending.shift();
      this.log.warn('Nessun widget OBS connesso: notifica in attesa', { user: notification.displayName });
    }
    const owner = this.soundOwner;
    for (const ws of this.overlays) {
      this._send(ws, { type: 'notify', notification, playSound: ws === owner });
    }
  }

  _flushPending() {
    const now = Date.now();
    const items = this.pending.filter((p) => p.until > now);
    this.pending = [];
    if (!items.length) return;
    this.log.info('Consegna notifiche in attesa', { count: items.length });
    setTimeout(() => {
      const owner = this.soundOwner;
      for (const { notification } of items) {
        for (const ws of this.overlays) if (!ws.meta.preview) this._send(ws, { type: 'notify', notification, playSound: ws === owner });
      }
    }, 800);
  }

  admin(msg) {
    for (const ws of this.admins) this._send(ws, msg);
  }

  closeAll() {
    clearInterval(this._heartbeat);
    for (const ws of [...this.overlays, ...this.admins]) { try { ws.close(1001); } catch { /* */ } }
  }
}
