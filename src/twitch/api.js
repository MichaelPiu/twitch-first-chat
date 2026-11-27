import { AuthError } from './auth.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class HelixError extends Error {
  constructor(status, message, body) { super(message); this.status = status; this.body = body; }
}

// Client Helix minimale: rinnovo token su 401, attesa su 429, retry su 5xx.
export class Helix {
  constructor({ config, auth, log }) {
    this.config = config;
    this.auth = auth;
    this.log = log;
  }

  async request(method, path, { query, body } = {}) {
    const url = new URL(this.config.apiBase + path);
    if (query) for (const [k, v] of Object.entries(query)) {
      for (const val of [].concat(v)) if (val !== undefined && val !== null) url.searchParams.append(k, String(val));
    }
    let refreshed = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      const token = await this.auth.getAccessToken();
      let res;
      try {
        res = await fetch(url, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            'Client-Id': this.auth.clientId,
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(15000),
        });
      } catch (e) {
        if (attempt === 3) throw new Error(`Twitch API non raggiungibile: ${e.message}`);
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      let data = null;
      if (res.status !== 204) { try { data = await res.json(); } catch { /* */ } }
      if (res.ok) return data;

      if (res.status === 401 && !refreshed) {
        refreshed = true;
        await this.auth.refresh();
        continue;
      }
      if (res.status === 429) {
        const reset = Number(res.headers.get('ratelimit-reset')) * 1000;
        const wait = Math.min(30000, Math.max(1000, reset ? reset - Date.now() : 2000));
        this.log.warn('Limite richieste Twitch raggiunto, attendo', { ms: wait });
        await sleep(wait);
        continue;
      }
      if (res.status >= 500 && attempt < 3) { await sleep(1000 * 2 ** attempt); continue; }
      if (res.status === 401) throw new AuthError(data?.message || 'Token non valido');
      throw new HelixError(res.status, data?.message || `Errore Twitch API ${res.status}`, data);
    }
    throw new Error('Twitch API: troppi tentativi');
  }

  async getUserById(id) {
    const r = await this.request('GET', '/users', { query: { id } });
    return r?.data?.[0] || null;
  }

  async getUserByLogin(login) {
    const r = await this.request('GET', '/users', { query: { login } });
    return r?.data?.[0] || null;
  }

  // Restituisce lo stream in corso o null se il canale è offline.
  async getStream(userId) {
    const r = await this.request('GET', '/streams', { query: { user_id: userId, type: 'live' } });
    return r?.data?.[0] || null;
  }

  async createSubscription(sub) {
    try {
      return await this.request('POST', '/eventsub/subscriptions', { body: sub });
    } catch (e) {
      if (e instanceof HelixError && e.status === 409) return null; // già esistente
      throw e;
    }
  }
}
