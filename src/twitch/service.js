import { EventEmitter } from 'node:events';
import { EventSubClient } from './eventsub.js';
import { AuthError } from './auth.js';
import { HelixError } from './api.js';

// Orchestrazione: autorizzazione -> canale -> EventSub -> tracker.
export class TwitchService extends EventEmitter {
  constructor({ config, auth, helix, tracker, log }) {
    super();
    this.config = config;
    this.auth = auth;
    this.helix = helix;
    this.tracker = tracker;
    this.log = log;
    this.broadcaster = null; // { id, login, display_name }
    this.lastError = null;
    this.avatarCache = new Map();

    this.eventsub = new EventSubClient({
      url: config.eventsubUrl,
      log,
      subscribe: (sessionId) => this._subscribe(sessionId),
    });
    this.eventsub.on('state', () => this.emit('change'));
    this.eventsub.on('ready', () => this._syncStream());
    this.eventsub.on('notification', (n) => this._onNotification(n));
    this.eventsub.on('revocation', (sub) => this._onRevocation(sub));
    this.eventsub.on('subscribe_error', (e) => {
      if (e instanceof AuthError || (e instanceof HelixError && (e.status === 401 || e.status === 403))) {
        this.lastError = e.status === 403
          ? 'Permessi Twitch insufficienti: ricollega l\'account'
          : 'Autorizzazione Twitch non valida: ricollega l\'account';
        this.stop();
        this.emit('change');
      }
    });

    auth.on('authorized', () => this.restart());
    auth.on('unauthorized', () => this.stop());
  }

  close() { this.closed = true; this.stop(); }

  async start() {
    if (this.closed) return;
    this.lastError = null;
    if (!this.auth.isAuthorized()) { this.emit('change'); return; }
    try {
      await this.auth.validate();
      if (!this.auth.isAuthorized()) return;
      this.broadcaster = await this._resolveBroadcaster();
      this.log.info(`Canale monitorato: ${this.broadcaster.display_name}`, { id: this.broadcaster.id });
      this.eventsub.start();
    } catch (e) {
      this.lastError = e.message;
      this.log.error('Avvio servizio Twitch non riuscito, nuovo tentativo tra 30 s', { error: e.message });
      clearTimeout(this._retry);
      this._retry = setTimeout(() => this.start(), 30_000);
      this._retry.unref?.();
    }
    this.emit('change');
  }

  stop() {
    clearTimeout(this._retry);
    this.eventsub.stop();
    this.emit('change');
  }

  async restart() { this.stop(); await this.start(); }

  async _resolveBroadcaster() {
    const login = this.config.channel;
    const user = login ? await this.helix.getUserByLogin(login) : await this.helix.getUserById(this.auth.userId);
    if (!user) throw new Error(`Canale Twitch "${login || this.auth.login}" non trovato`);
    return { id: user.id, login: user.login, display_name: user.display_name, profile_image_url: user.profile_image_url };
  }

  async _subscribe(sessionId) {
    const b = this.broadcaster.id;
    const transport = { method: 'websocket', session_id: sessionId };
    const subs = [
      { type: 'channel.chat.message', version: '1', condition: { broadcaster_user_id: b, user_id: this.auth.userId } },
      { type: 'stream.online', version: '1', condition: { broadcaster_user_id: b } },
      { type: 'stream.offline', version: '1', condition: { broadcaster_user_id: b } },
    ];
    // In sequenza: Twitch chiude la sessione se non arriva una sottoscrizione entro 10 s.
    for (const s of subs) await this.helix.createSubscription({ ...s, transport });
  }

  // Lettura una tantum dello stato live (all'avvio e a ogni nuova connessione
  // EventSub, per recuperare eventi persi mentre eravamo disconnessi).
  async _syncStream() {
    try {
      const stream = await this.helix.getStream(this.broadcaster.id);
      if (this.closed) return;
      this.tracker.syncStream(stream);
    } catch (e) {
      this.log.warn('Lettura stato live non riuscita', { error: e.message });
    }
  }

  async _onNotification({ type, event }) {
    if (this.closed) return;
    switch (type) {
      case 'channel.chat.message': {
        const r = this.tracker.handleChatMessage(event, { broadcasterId: this.broadcaster?.id });
        if (r.action === 'notify') this.emit('first_chat', await this.enrich(r.notification));
        return;
      }
      case 'stream.online':
        if (event.type && event.type !== 'live') return;
        this.tracker.streamOnline(event.id, event.started_at);
        return;
      case 'stream.offline':
        this.tracker.streamOffline();
        return;
      default:
    }
  }

  _onRevocation(sub) {
    if (['authorization_revoked', 'user_removed'].includes(sub?.status)) {
      this.lastError = 'Twitch ha revocato l\'autorizzazione: ricollega l\'account';
      this.auth._clearTokens(this.lastError);
    } else {
      this.lastError = `Sottoscrizione ${sub?.type} revocata (${sub?.status})`;
      this.eventsub.restart();
    }
    this.emit('change');
  }

  // Aggiunge l'avatar (con timeout breve: la notifica non deve ritardare).
  async enrich(n) {
    if (n.simulated || n.avatarUrl) return n;
    const cached = this.avatarCache.get(n.userId);
    if (cached && cached.until > Date.now()) return { ...n, avatarUrl: cached.url };
    try {
      const user = await Promise.race([
        this.helix.getUserById(n.userId),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 1200)),
      ]);
      const url = user?.profile_image_url || null;
      this.avatarCache.set(n.userId, { url, until: Date.now() + 6 * 3600_000 });
      if (this.avatarCache.size > 2000) this.avatarCache.delete(this.avatarCache.keys().next().value);
      return { ...n, avatarUrl: url };
    } catch {
      return n;
    }
  }

  status() {
    return {
      state: this.eventsub.state,
      connectedAt: this.eventsub.connectedAt,
      broadcaster: this.broadcaster ? { id: this.broadcaster.id, login: this.broadcaster.login, displayName: this.broadcaster.display_name, avatarUrl: this.broadcaster.profile_image_url } : null,
      error: this.lastError,
    };
  }
}
