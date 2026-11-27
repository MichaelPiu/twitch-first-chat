// Finto Twitch per i test: OAuth (device flow, refresh, validate), Helix
// (users, streams, eventsub/subscriptions) ed EventSub WebSocket.
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { randomUUID } from 'node:crypto';

export async function startMockTwitch() {
  const m = {
    approved: false,
    tokenN: 0,
    validTokens: new Set(),
    refreshTokens: new Set(),
    stream: null,                // { id, started_at } se in live
    subscriptions: [],           // sottoscrizioni create
    conns: [],                   // connessioni EventSub aperte
    users: {
      '1000': { id: '1000', login: 'streamer', display_name: 'Streamer', profile_image_url: 'https://static-cdn.jtvnw.net/x/streamer.png' },
    },
    requests: [],
  };

  const issue = () => {
    m.tokenN++;
    const access = `at_${m.tokenN}`;
    const refresh = `rt_${m.tokenN}`;
    m.validTokens.add(access);
    m.refreshTokens.add(refresh);
    return { access_token: access, refresh_token: refresh, expires_in: 14400, scope: ['user:read:chat'], token_type: 'bearer' };
  };

  const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(body ? JSON.stringify(body) : ''); };
  const readBody = async (req) => { let s = ''; for await (const c of req) s += c; return s; };
  const bearer = (req) => (req.headers.authorization || '').replace(/^(Bearer|OAuth) /, '');

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    m.requests.push(`${req.method} ${p}`);
    const raw = await readBody(req);

    if (p === '/oauth2/device' && req.method === 'POST') {
      return json(res, 200, { device_code: 'devcode', user_code: 'ABCD-1234', verification_uri: 'https://www.twitch.tv/activate?device-code=ABCD-1234', expires_in: 1800, interval: 1 });
    }
    if (p === '/oauth2/token' && req.method === 'POST') {
      const f = new URLSearchParams(raw);
      if (f.get('grant_type') === 'urn:ietf:params:oauth:grant-type:device_code') {
        if (!m.approved) return json(res, 400, { status: 400, message: 'authorization_pending' });
        return json(res, 200, issue());
      }
      if (f.get('grant_type') === 'refresh_token') {
        if (!m.refreshTokens.has(f.get('refresh_token'))) return json(res, 400, { status: 400, message: 'Invalid refresh token' });
        return json(res, 200, issue());
      }
      return json(res, 400, { message: 'bad grant' });
    }
    if (p === '/oauth2/validate') {
      if (!m.validTokens.has(bearer(req))) return json(res, 401, { status: 401, message: 'invalid access token' });
      return json(res, 200, { client_id: 'testclientid123', login: 'streamer', user_id: '1000', scopes: ['user:read:chat'], expires_in: 14000 });
    }
    if (p === '/oauth2/revoke') { return json(res, 200); }

    // Helix
    if (p.startsWith('/helix/')) {
      if (!m.validTokens.has(bearer(req))) return json(res, 401, { error: 'Unauthorized', status: 401, message: 'Invalid OAuth token' });
      if (p === '/helix/users') {
        const id = url.searchParams.get('id');
        const login = url.searchParams.get('login');
        const u = id ? (m.users[id] || { id, login: `user${id}`, display_name: `User${id}`, profile_image_url: `https://static-cdn.jtvnw.net/x/${id}.png` })
          : Object.values(m.users).find((x) => x.login === login);
        return json(res, 200, { data: u ? [u] : [] });
      }
      if (p === '/helix/streams') {
        return json(res, 200, { data: m.stream ? [{ id: m.stream.id, user_id: '1000', type: 'live', started_at: m.stream.started_at }] : [] });
      }
      if (p === '/helix/eventsub/subscriptions' && req.method === 'POST') {
        const body = JSON.parse(raw);
        const conn = m.conns.find((c) => c.sessionId === body.transport.session_id);
        if (!conn) return json(res, 400, { message: 'websocket transport session does not exist or has already disconnected' });
        const sub = { id: randomUUID(), status: 'enabled', ...body };
        m.subscriptions.push(sub);
        conn.subs.push(sub);
        return json(res, 202, { data: [sub], total: 1 });
      }
    }
    json(res, 404, { message: 'not found' });
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/ws') return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      const from = url.searchParams.get('from');
      const prev = from ? m.conns.find((c) => c.sessionId === from) : null;
      const conn = { ws, sessionId: prev ? prev.sessionId : randomUUID(), subs: prev ? prev.subs : [], reconnectOf: prev || null };
      m.conns.push(conn);
      ws.on('close', () => { m.conns = m.conns.filter((c) => c !== conn); });
      ws.send(JSON.stringify({
        metadata: { message_id: randomUUID(), message_type: 'session_welcome', message_timestamp: new Date().toISOString() },
        payload: { session: { id: conn.sessionId, status: 'connected', keepalive_timeout_seconds: 10, reconnect_url: null } },
      }));
    });
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  m.base = `http://127.0.0.1:${port}`;
  m.wsUrl = `ws://127.0.0.1:${port}/ws`;

  m.active = () => m.conns.filter((c) => c.ws.readyState === 1 && c.subs.length > 0);
  m.waitFor = async (fn, ms = 5000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 20)); }
    throw new Error('waitFor timeout');
  };

  // Invia una notifica a tutte le connessioni con sottoscrizione del tipo dato.
  m.emit = (type, event, { messageId = randomUUID(), conns } = {}) => {
    const targets = (conns || m.active()).filter((c) => c.subs.some((s) => s.type === type));
    for (const c of targets) {
      const sub = c.subs.find((s) => s.type === type);
      c.ws.send(JSON.stringify({
        metadata: { message_id: messageId, message_type: 'notification', message_timestamp: new Date().toISOString(), subscription_type: type, subscription_version: '1' },
        payload: { subscription: sub, event },
      }));
    }
    return messageId;
  };

  let chatN = 0;
  m.chat = (userId, login, text, extra = {}) => {
    const chatId = extra.message_id || `msg-${++chatN}`;
    const metaId = m.emit('channel.chat.message', {
      broadcaster_user_id: '1000', broadcaster_user_login: 'streamer', broadcaster_user_name: 'Streamer',
      chatter_user_id: String(userId), chatter_user_login: login, chatter_user_name: login[0].toUpperCase() + login.slice(1),
      message_id: chatId, message: { text, fragments: [] }, color: '#FF0000', badges: [], message_type: 'text',
      source_broadcaster_user_id: null, ...extra,
    }, { messageId: extra.metaId });
    return { chatId, metaId };
  };

  m.online = (id) => { m.stream = { id, started_at: new Date().toISOString() }; m.emit('stream.online', { id, broadcaster_user_id: '1000', type: 'live', started_at: m.stream.started_at }); };
  m.offline = () => { m.stream = null; m.emit('stream.offline', { broadcaster_user_id: '1000' }); };

  // Twitch chiede di migrare a un nuovo URL (session_reconnect).
  m.requestReconnect = () => {
    for (const c of m.active()) {
      c.ws.send(JSON.stringify({
        metadata: { message_id: randomUUID(), message_type: 'session_reconnect', message_timestamp: new Date().toISOString() },
        payload: { session: { id: c.sessionId, status: 'reconnecting', reconnect_url: `${m.wsUrl}?from=${c.sessionId}` } },
      }));
    }
  };

  // Caduta improvvisa: Twitch elimina le sottoscrizioni della sessione.
  m.dropAll = () => { for (const c of [...m.conns]) { c.subs.length = 0; c.ws.terminate(); } };

  m.close = () => new Promise((r) => { for (const c of m.conns) c.ws.terminate(); wss.close(); server.close(() => r()); });
  return m;
}
