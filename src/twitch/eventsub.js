import { EventEmitter } from 'node:events';
import WebSocket from 'ws';

// Client Twitch EventSub via WebSocket: nessun endpoint pubblico richiesto.
// Gestisce: welcome + sottoscrizioni entro 10 s, keepalive (watchdog),
// session_reconnect (nuova connessione prima di chiudere la vecchia, senza
// perdere le sottoscrizioni), riconnessione con backoff, revoche e
// deduplicazione dei message_id.

const BACKOFF = [1000, 2000, 5000, 10000, 20000, 30000, 60000];
const DEDUPE_WINDOW_MS = 15 * 60 * 1000;

export class EventSubClient extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.url  URL EventSub
   * @param {(sessionId: string) => Promise<void>} o.subscribe  crea le sottoscrizioni
   */
  constructor({ url, subscribe, log, keepaliveSeconds = 30 }) {
    super();
    this.url = url;
    this.subscribe = subscribe;
    this.log = log;
    this.keepaliveSeconds = keepaliveSeconds;
    this.active = null;   // connessione con sottoscrizioni attive
    this.pending = null;  // connessione in apertura
    this.stopped = true;
    this.attempt = 0;
    this.retryTimer = null;
    this.seen = new Map(); // message_id -> timestamp
    this.state = 'idle';   // idle | connecting | connected | reconnecting | error
    this.sessionId = null;
    this.connectedAt = null;
  }

  _setState(state, extra) {
    this.state = state;
    this.emit('state', { state, ...extra });
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.attempt = 0;
    this._open(`${this.url}${this.url.includes('?') ? '&' : '?'}keepalive_timeout_seconds=${this.keepaliveSeconds}`, false);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    for (const c of [this.active, this.pending]) if (c) this._kill(c, 1000);
    this.active = this.pending = null;
    this.sessionId = null;
    this._setState('idle');
  }

  restart() { this.stop(); this.start(); }

  _open(url, isReconnect) {
    const conn = { ws: new WebSocket(url, { handshakeTimeout: 15000 }), isReconnect, welcomed: false, dead: false, watchdog: null, keepaliveMs: (this.keepaliveSeconds + 10) * 1000 };
    this.pending = conn;
    if (!isReconnect) this._setState(this.attempt ? 'reconnecting' : 'connecting');
    // Il welcome deve arrivare in pochi secondi.
    conn.watchdog = setTimeout(() => {
      this.log.warn('EventSub: welcome non ricevuto, nuova connessione');
      this._kill(conn, 4000);
    }, 20000);

    conn.ws.on('message', (data) => {
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      this._feed(conn);
      this._onMessage(conn, msg).catch((e) => this.log.error('EventSub: errore elaborazione messaggio', { error: e.message }));
    });
    conn.ws.on('close', (code, reason) => this._onClose(conn, code, reason?.toString()));
    conn.ws.on('error', (e) => this.log.warn('EventSub: errore socket', { error: e.message }));
  }

  _feed(conn) {
    if (!conn.welcomed) return;
    clearTimeout(conn.watchdog);
    conn.watchdog = setTimeout(() => {
      this.log.warn('EventSub: keepalive scaduto, riconnessione');
      this._kill(conn, 4000);
    }, conn.keepaliveMs);
  }

  _kill(conn, code = 1000) {
    if (conn.dead) return;
    conn.dead = true;
    clearTimeout(conn.watchdog);
    try {
      if (conn.ws.readyState === WebSocket.OPEN) conn.ws.close(code < 4000 ? code : 1000);
      else conn.ws.terminate();
    } catch { /* */ }
    // Chiusura forzata: simula subito l'evento close se il socket non risponde.
    setTimeout(() => { try { conn.ws.terminate(); } catch { /* */ } }, 3000).unref?.();
    if (conn === this.active || conn === this.pending) this._onClose(conn, code, 'killed');
  }

  async _onMessage(conn, msg) {
    const type = msg?.metadata?.message_type;
    switch (type) {
      case 'session_welcome': {
        const session = msg.payload.session;
        conn.welcomed = true;
        conn.sessionId = session.id;
        conn.keepaliveMs = ((session.keepalive_timeout_seconds || this.keepaliveSeconds) + 10) * 1000;
        this._feed(conn);
        if (this.pending === conn) this.pending = null;

        if (conn.isReconnect && this.active && !this.active.dead) {
          // session_reconnect: le sottoscrizioni passano alla nuova connessione.
          const old = this.active;
          this.active = conn;
          old.replaced = true;
          this._kill(old, 1000);
          this.sessionId = session.id;
          this.log.info('EventSub: migrazione a nuova connessione completata');
          this._setState('connected', { sessionId: session.id });
          return;
        }

        this.active = conn;
        this.sessionId = session.id;
        try {
          await this.subscribe(session.id);
          if (conn.dead) return;
          this.attempt = 0;
          this.connectedAt = Date.now();
          this.log.info('EventSub: connesso e sottoscritto', { session: session.id.slice(0, 8) });
          this._setState('connected', { sessionId: session.id });
          this.emit('ready', { fresh: true });
        } catch (e) {
          this.log.error('EventSub: sottoscrizione non riuscita', { error: e.message });
          this._setState('error', { error: e.message });
          this.emit('subscribe_error', e);
          this._kill(conn, 4000);
        }
        return;
      }
      case 'session_keepalive':
        return;
      case 'notification': {
        const id = msg.metadata.message_id;
        if (this._isDuplicate(id)) { this.log.debug('EventSub: notifica duplicata scartata', { id }); return; }
        this.emit('notification', { type: msg.metadata.subscription_type, event: msg.payload.event, messageId: id, timestamp: msg.metadata.message_timestamp });
        return;
      }
      case 'session_reconnect': {
        const url = msg.payload?.session?.reconnect_url;
        this.log.info('EventSub: Twitch richiede una riconnessione');
        if (url) this._open(url, true);
        return;
      }
      case 'revocation': {
        const sub = msg.payload?.subscription;
        this.log.warn('EventSub: sottoscrizione revocata', { type: sub?.type, status: sub?.status });
        this.emit('revocation', sub);
        return;
      }
      default:
        this.log.debug('EventSub: messaggio sconosciuto', { type });
    }
  }

  _isDuplicate(id) {
    if (!id) return false;
    const now = Date.now();
    if (this.seen.has(id)) return true;
    this.seen.set(id, now);
    if (this.seen.size > 5000) {
      for (const [k, t] of this.seen) { if (now - t > DEDUPE_WINDOW_MS || this.seen.size > 4000) this.seen.delete(k); else break; }
    }
    return false;
  }

  _onClose(conn, code, reason) {
    if (conn.closedHandled) return;
    conn.closedHandled = true;
    conn.dead = true;
    clearTimeout(conn.watchdog);
    if (conn.replaced || this.stopped) return;

    if (conn === this.pending) {
      this.pending = null;
      // Tentativo di migrazione fallito ma la vecchia connessione è viva: ok.
      if (conn.isReconnect && this.active && !this.active.dead) {
        this.log.warn('EventSub: nuova connessione di migrazione fallita, resto sulla precedente');
        return;
      }
    }
    if (conn === this.active) this.active = null;
    if (this.active || this.pending) return;

    this.sessionId = null;
    this.log.warn('EventSub: connessione chiusa', { code, reason: reason || undefined });
    this.emit('disconnected', { code });
    this._scheduleRetry();
  }

  _scheduleRetry() {
    if (this.stopped) return;
    clearTimeout(this.retryTimer);
    const base = BACKOFF[Math.min(this.attempt, BACKOFF.length - 1)];
    const delay = Math.round(base * (0.8 + Math.random() * 0.4));
    this.attempt++;
    this._setState('reconnecting', { retryInMs: delay });
    this.log.info('EventSub: nuovo tentativo di connessione', { inMs: delay, attempt: this.attempt });
    this.retryTimer = setTimeout(() => this._open(`${this.url}${this.url.includes('?') ? '&' : '?'}keepalive_timeout_seconds=${this.keepaliveSeconds}`, false), delay);
  }
}
