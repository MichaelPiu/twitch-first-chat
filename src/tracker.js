import { EventEmitter } from 'node:events';

// Cuore del progetto: decide se un messaggio chat è il PRIMO di quell'utente
// nella live corrente.
//
// - L'utente è identificato dal Twitch User ID (chatter_user_id), mai dal nome.
// - La "sessione" è legata allo stream ID che Twitch assegna a ogni live:
//   una nuova live ha un nuovo ID e quindi una lista vuota; una breve caduta
//   della connessione dello streamer mantiene lo stesso ID e non azzera nulla.
// - Lo stato è in SQLite: riavvii del backend o riconnessioni non generano
//   notifiche doppie.
// - Ogni messaggio Twitch ha un message_id: i duplicati vengono scartati.

const SEEN_TTL_MS = 6 * 60 * 60 * 1000;
const SESSION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export class FirstChatTracker extends EventEmitter {
  constructor({ db, kv, log, settings }) {
    super();
    this.db = db;
    this.kv = kv;
    this.log = log;
    this.settings = settings; // SettingsStore

    this.q = {
      markSeen: db.prepare('INSERT OR IGNORE INTO seen_events (id, seen_at) VALUES (?, ?)'),
      pruneSeen: db.prepare('DELETE FROM seen_events WHERE seen_at < ?'),
      insertNotified: db.prepare(`INSERT OR IGNORE INTO notified
        (session_key, user_id, login, display_name, message, simulated, notified_at) VALUES (?, ?, ?, ?, ?, ?, ?)`),
      listNotified: db.prepare('SELECT user_id, login, display_name, message, simulated, notified_at FROM notified WHERE session_key = ? ORDER BY notified_at DESC'),
      countNotified: db.prepare('SELECT COUNT(*) AS n FROM notified WHERE session_key = ?'),
      deleteSession: db.prepare('DELETE FROM notified WHERE session_key = ?'),
      deleteUser: db.prepare('DELETE FROM notified WHERE session_key = ? AND user_id = ?'),
      upsertSession: db.prepare(`INSERT INTO sessions (session_key, stream_id, started_at, created_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(session_key) DO UPDATE SET ended_at = NULL`),
      endSession: db.prepare('UPDATE sessions SET ended_at = ? WHERE session_key = ?'),
      oldSessions: db.prepare('SELECT session_key FROM sessions WHERE created_at < ?'),
      dropSession: db.prepare('DELETE FROM sessions WHERE session_key = ?'),
    };

    // { live: bool, streamId: string|null, startedAt: string|null, updatedAt }
    this.stream = kv.get('stream', { live: false, streamId: null, startedAt: null, updatedAt: 0 });
    this.prune();
  }

  // Chiave della sessione: lo stream ID dell'ultima live. Senza alcuna live
  // conosciuta (prima installazione) si usa "offline".
  get sessionKey() {
    return this.stream.streamId ? `live:${this.stream.streamId}` : 'offline';
  }

  state() {
    return {
      live: this.stream.live,
      streamId: this.stream.streamId,
      startedAt: this.stream.startedAt,
      sessionKey: this.sessionKey,
      notifiedCount: this.q.countNotified.get(this.sessionKey).n,
    };
  }

  notifiedList() {
    return this.q.listNotified.all(this.sessionKey).map((r) => ({
      userId: r.user_id, login: r.login, displayName: r.display_name,
      message: r.message, simulated: Boolean(r.simulated), notifiedAt: r.notified_at,
    }));
  }

  _saveStream(patch) {
    this.stream = { ...this.stream, ...patch, updatedAt: Date.now() };
    this.kv.set('stream', this.stream);
  }

  // Evento stream.online (o stato letto da Helix all'avvio/riconnessione).
  streamOnline(streamId, startedAt = null) {
    streamId = String(streamId);
    if (streamId === this.stream.streamId) {
      if (!this.stream.live) {
        this._saveStream({ live: true });
        this.log.info('Live ripresa con lo stesso stream ID: lista utenti mantenuta', { streamId });
        this.emit('stream', this.state());
      }
      return false;
    }
    const prev = this.sessionKey;
    if (this.stream.streamId) this.q.endSession.run(Date.now(), prev);
    this._saveStream({ live: true, streamId, startedAt });
    this.q.upsertSession.run(this.sessionKey, streamId, startedAt, Date.now());
    this.log.info('Nuova live rilevata: lista utenti notificati azzerata', { streamId, startedAt });
    this.emit('reset', { reason: 'new_stream', state: this.state() });
    this.emit('stream', this.state());
    return true;
  }

  streamOffline() {
    if (!this.stream.live) return;
    this._saveStream({ live: false });
    if (this.stream.streamId) this.q.endSession.run(Date.now(), this.sessionKey);
    this.log.info('Live terminata', { streamId: this.stream.streamId });
    this.emit('stream', this.state());
  }

  // Allineamento con lo stato reale letto da Helix (GET /streams).
  syncStream(info) {
    if (info && info.id) this.streamOnline(info.id, info.started_at || null);
    else this.streamOffline();
  }

  /**
   * Elabora un evento channel.chat.message.
   * @returns {{ action: string, notification?: object }}
   *   action: notify | already | duplicate | ignored | offline | disabled | invalid
   */
  handleChatMessage(event, { broadcasterId, simulated = false } = {}) {
    const userId = event?.chatter_user_id ? String(event.chatter_user_id) : '';
    const msgId = event?.message_id ? String(event.message_id) : '';
    if (!userId || !msgId) return { action: 'invalid' };

    // 1. Duplicati: lo stesso message_id viene elaborato una sola volta.
    if (this.q.markSeen.run(`chat:${msgId}`, Date.now()).changes === 0) {
      this.log.debug('Messaggio duplicato ignorato', { msgId });
      return { action: 'duplicate' };
    }

    const s = this.settings.get();
    const login = String(event.chatter_user_login || '').toLowerCase();

    // 2. Filtri.
    if (!s.enabled) return { action: 'disabled' };
    if (s.ignoreBroadcaster && broadcasterId && userId === String(broadcasterId)) return { action: 'ignored', reason: 'broadcaster' };
    if (login && s.ignoreUsers.includes(login)) return { action: 'ignored', reason: 'ignore_list' };
    const source = event.source_broadcaster_user_id;
    if (!s.includeSharedChat && source && broadcasterId && String(source) !== String(broadcasterId)) {
      return { action: 'ignored', reason: 'shared_chat' };
    }
    if (!this.stream.live && !s.notifyWhenOffline && !simulated) return { action: 'offline' };

    // 3. Primo messaggio? INSERT OR IGNORE sulla chiave (sessione, user_id):
    //    se la riga esiste già l'utente è stato notificato in questa live.
    const text = String(event.message?.text || '').slice(0, 300);
    const displayName = String(event.chatter_user_name || login || userId);
    const now = Date.now();
    const res = this.q.insertNotified.run(this.sessionKey, userId, login, displayName, text, simulated ? 1 : 0, now);
    if (res.changes === 0) return { action: 'already' };

    const notification = {
      id: `fc_${msgId}`,
      kind: 'first_chat',
      userId, login, displayName,
      message: text,
      color: event.color || null,
      simulated,
      at: now,
    };
    this.log.info(`Primo messaggio in chat: ${displayName}`, { userId, simulated });
    this.emit('notified', notification);
    return { action: 'notify', notification };
  }

  resetCurrent(reason = 'manual') {
    const n = this.q.deleteSession.run(this.sessionKey).changes;
    this.log.info('Lista utenti notificati azzerata manualmente', { removed: n });
    this.emit('reset', { reason, state: this.state() });
    return n;
  }

  removeUser(userId) {
    const n = this.q.deleteUser.run(this.sessionKey, String(userId)).changes;
    if (n) {
      this.log.info('Utente rimosso dalla lista: riceverà una nuova notifica al prossimo messaggio', { userId });
      this.emit('reset', { reason: 'user_removed', state: this.state() });
    }
    return n;
  }

  prune() {
    const now = Date.now();
    this.q.pruneSeen.run(now - SEEN_TTL_MS);
    for (const { session_key } of this.q.oldSessions.all(now - SESSION_RETENTION_MS)) {
      if (session_key === this.sessionKey) continue;
      this.q.deleteSession.run(session_key);
      this.q.dropSession.run(session_key);
    }
  }
}
