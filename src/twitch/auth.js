import { EventEmitter } from 'node:events';

// OAuth Twitch con Device Code Flow: non serve alcun redirect HTTPS verso il
// server di casa. L'operatore apre twitch.tv/activate, inserisce il codice e
// il backend riceve i token. I token restano solo nel database del server.

export const SCOPES = ['user:read:chat'];
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

export class TwitchAuth extends EventEmitter {
  constructor({ config, kv, log }) {
    super();
    this.config = config;
    this.kv = kv;
    this.log = log;
    this.device = null;       // flusso di autorizzazione in corso
    this.lastError = null;
    this._refreshing = null;
    this._validateTimer = null;
  }

  get clientId() { return this.config.clientId || this.kv.get('twitch.clientId', ''); }
  get clientSecret() { return this.config.clientSecret || this.kv.get('twitch.clientSecret', ''); }
  get tokens() { return this.kv.get('twitch.tokens', null); }
  get credentialsFromEnv() { return Boolean(this.config.clientId); }

  isConfigured() { return Boolean(this.clientId); }
  isAuthorized() { return Boolean(this.tokens?.access_token); }
  get userId() { return this.tokens?.user_id || null; }
  get login() { return this.tokens?.login || null; }

  setCredentials({ clientId, clientSecret }) {
    if (this.credentialsFromEnv) throw new Error('Credenziali definite nel file .env: modificale lì');
    const id = String(clientId || '').trim();
    if (!/^[a-z0-9]{10,64}$/i.test(id)) throw new Error('Client ID non valido');
    const changed = id !== this.clientId;
    this.kv.set('twitch.clientId', id);
    if (clientSecret !== undefined && clientSecret !== null && String(clientSecret).trim() !== '') {
      this.kv.set('twitch.clientSecret', String(clientSecret).trim());
    }
    if (changed && this.isAuthorized()) this._clearTokens('Client ID cambiato: autorizza di nuovo');
    this.emit('change');
  }

  status() {
    const t = this.tokens;
    return {
      configured: this.isConfigured(),
      credentialsFromEnv: this.credentialsFromEnv,
      hasSecret: Boolean(this.clientSecret),
      authorized: Boolean(t?.access_token),
      login: t?.login || null,
      userId: t?.user_id || null,
      scopes: t?.scopes || [],
      expiresAt: t?.expires_at || null,
      device: this.device ? {
        userCode: this.device.user_code,
        verificationUri: this.device.verification_uri,
        expiresAt: this.device.expiresAt,
      } : null,
      error: this.lastError,
    };
  }

  async _post(path, params) {
    const res = await fetch(this.config.authBase + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(15000),
    });
    let body = null;
    try { body = await res.json(); } catch { /* corpo vuoto */ }
    return { status: res.status, body };
  }

  // ---- Device Code Flow -------------------------------------------------

  async startDeviceFlow() {
    if (!this.isConfigured()) throw new Error('Configura prima il Client ID Twitch');
    this.cancelDeviceFlow();
    const { status, body } = await this._post('/oauth2/device', { client_id: this.clientId, scopes: SCOPES.join(' ') });
    if (status !== 200 || !body?.device_code) {
      throw new Error(`Twitch ha rifiutato la richiesta (${status}): ${body?.message || 'errore sconosciuto'}`);
    }
    this.device = { ...body, expiresAt: Date.now() + body.expires_in * 1000, timer: null };
    this.lastError = null;
    this.log.info('Autorizzazione Twitch avviata: in attesa del codice su twitch.tv/activate');
    this._scheduleDevicePoll((body.interval || 5) * 1000);
    this.emit('change');
    return this.status().device;
  }

  cancelDeviceFlow() {
    if (this.device?.timer) clearTimeout(this.device.timer);
    const had = Boolean(this.device);
    this.device = null;
    if (had) this.emit('change');
  }

  _scheduleDevicePoll(ms) {
    if (!this.device) return;
    this.device.timer = setTimeout(() => this._pollDevice().catch((e) => {
      this.log.warn('Errore durante l\'attesa dell\'autorizzazione', { error: e.message });
      this._scheduleDevicePoll(ms);
    }), ms);
  }

  async _pollDevice() {
    const d = this.device;
    if (!d) return;
    if (Date.now() > d.expiresAt) {
      this.device = null;
      this.lastError = 'Codice scaduto: riprova';
      this.emit('change');
      return;
    }
    const params = { client_id: this.clientId, scopes: SCOPES.join(' '), device_code: d.device_code, grant_type: DEVICE_GRANT };
    let { status, body } = await this._post('/oauth2/token', params);
    // Alcune configurazioni "Confidential" richiedono anche il client secret.
    if (status >= 400 && /secret/i.test(body?.message || '') && this.clientSecret) {
      ({ status, body } = await this._post('/oauth2/token', { ...params, client_secret: this.clientSecret }));
    }
    if (this.device !== d) return; // annullato nel frattempo
    if (status === 200 && body?.access_token) {
      this.device = null;
      await this._storeTokens(body);
      this.log.info(`Twitch collegato come ${this.login}`);
      this.emit('authorized');
      this.emit('change');
      return;
    }
    const msg = String(body?.message || '');
    if (/authorization_pending/i.test(msg)) return this._scheduleDevicePoll((d.interval || 5) * 1000);
    if (/slow_down/i.test(msg)) return this._scheduleDevicePoll(((d.interval || 5) + 5) * 1000);
    this.device = null;
    this.lastError = /denied/i.test(msg) ? 'Autorizzazione negata su Twitch' : `Autorizzazione non riuscita: ${msg || status}`;
    this.log.warn(this.lastError);
    this.emit('change');
  }

  async _storeTokens(body, prev = null) {
    const tokens = {
      access_token: body.access_token,
      refresh_token: body.refresh_token || prev?.refresh_token || null,
      expires_at: body.expires_in ? Date.now() + body.expires_in * 1000 : null,
      scopes: body.scope || prev?.scopes || [],
      user_id: prev?.user_id || null,
      login: prev?.login || null,
    };
    this.kv.set('twitch.tokens', tokens);
    const v = await this._validateToken(tokens.access_token);
    if (v.ok) {
      tokens.user_id = v.body.user_id;
      tokens.login = v.body.login;
      tokens.scopes = v.body.scopes || tokens.scopes;
      if (v.body.expires_in) tokens.expires_at = Date.now() + v.body.expires_in * 1000;
      this.kv.set('twitch.tokens', tokens);
    }
    this.lastError = null;
    this._startValidateTimer();
    return tokens;
  }

  // ---- Token ------------------------------------------------------------

  async getAccessToken() {
    const t = this.tokens;
    if (!t?.access_token) throw new AuthError('Twitch non collegato');
    if (t.expires_at && t.expires_at - Date.now() < 120_000) return (await this.refresh()).access_token;
    return t.access_token;
  }

  async refresh() {
    if (this._refreshing) return this._refreshing;
    this._refreshing = (async () => {
      const t = this.tokens;
      if (!t?.refresh_token) { this._clearTokens('Sessione Twitch scaduta: autorizza di nuovo'); throw new AuthError('Nessun refresh token'); }
      const params = { grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: this.clientId };
      if (this.clientSecret) params.client_secret = this.clientSecret;
      let res;
      try { res = await this._post('/oauth2/token', params); }
      catch (e) { throw new Error(`Rinnovo token non riuscito (rete): ${e.message}`); }
      if (res.status === 200 && res.body?.access_token) {
        this.log.info('Token Twitch rinnovato');
        const out = await this._storeTokens(res.body, t);
        this.emit('change');
        return out;
      }
      if (res.status === 400 || res.status === 401) {
        this._clearTokens('Sessione Twitch non più valida: autorizza di nuovo');
        throw new AuthError(`Refresh rifiutato: ${res.body?.message || res.status}`);
      }
      throw new Error(`Rinnovo token non riuscito (${res.status})`);
    })();
    try { return await this._refreshing; } finally { this._refreshing = null; }
  }

  async _validateToken(token) {
    const res = await fetch(this.config.authBase + '/oauth2/validate', {
      headers: { Authorization: `OAuth ${token}` },
      signal: AbortSignal.timeout(15000),
    });
    let body = null;
    try { body = await res.json(); } catch { /* */ }
    return { ok: res.status === 200, status: res.status, body };
  }

  // Twitch richiede di validare il token periodicamente (ogni ora).
  async validate() {
    const t = this.tokens;
    if (!t?.access_token) return false;
    try {
      const v = await this._validateToken(t.access_token);
      if (v.ok) return true;
      if (v.status === 401) { await this.refresh(); return true; }
      return false;
    } catch (e) {
      if (e instanceof AuthError) return false;
      this.log.warn('Validazione token non riuscita (riproverò)', { error: e.message });
      return true;
    }
  }

  _startValidateTimer() {
    clearInterval(this._validateTimer);
    this._validateTimer = setInterval(() => this.validate(), 55 * 60 * 1000);
    this._validateTimer.unref?.();
  }

  start() { if (this.isAuthorized()) this._startValidateTimer(); }
  stop() { clearInterval(this._validateTimer); this.cancelDeviceFlow(); }

  _clearTokens(reason) {
    this.kv.delete('twitch.tokens');
    this.lastError = reason || null;
    if (reason) this.log.warn(reason);
    clearInterval(this._validateTimer);
    this.emit('unauthorized');
    this.emit('change');
  }

  async disconnect() {
    const t = this.tokens;
    if (t?.access_token) {
      try { await this._post('/oauth2/revoke', { client_id: this.clientId, token: t.access_token }); }
      catch (e) { this.log.warn('Revoca token non riuscita', { error: e.message }); }
    }
    this.kv.delete('twitch.tokens');
    this.lastError = null;
    clearInterval(this._validateTimer);
    this.log.info('Account Twitch scollegato');
    this.emit('unauthorized');
    this.emit('change');
  }
}

export class AuthError extends Error {}
