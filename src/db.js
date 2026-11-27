import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';

// SQLite (modulo integrato di Node): stato persistente per sopravvivere ai
// riavvii durante una live. Tutte le operazioni sono sincrone e quindi
// atomiche all'interno dell'unico processo del servizio.
export function openDb(dir) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'state.db');
  const db = new DatabaseSync(file);
  try { chmodSync(file, 0o600); } catch { /* filesystem senza permessi POSIX */ }

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 3000;

    CREATE TABLE IF NOT EXISTS kv (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- Un utente per live: la chiave primaria (session_key, user_id) è la
    -- garanzia finale contro le notifiche doppie.
    CREATE TABLE IF NOT EXISTS notified (
      session_key  TEXT NOT NULL,
      user_id      TEXT NOT NULL,
      login        TEXT,
      display_name TEXT,
      message      TEXT,
      simulated    INTEGER NOT NULL DEFAULT 0,
      notified_at  INTEGER NOT NULL,
      PRIMARY KEY (session_key, user_id)
    );

    -- ID dei messaggi chat già elaborati (Twitch può ritrasmetterli).
    CREATE TABLE IF NOT EXISTS seen_events (
      id      TEXT PRIMARY KEY,
      seen_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      session_key TEXT PRIMARY KEY,
      stream_id   TEXT,
      started_at  TEXT,
      created_at  INTEGER NOT NULL,
      ended_at    INTEGER
    );
  `);

  const getStmt = db.prepare('SELECT value FROM kv WHERE key = ?');
  const setStmt = db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const delStmt = db.prepare('DELETE FROM kv WHERE key = ?');

  const kv = {
    get(key, fallback = null) {
      const row = getStmt.get(key);
      if (!row) return fallback;
      try { return JSON.parse(row.value); } catch { return fallback; }
    },
    set(key, value) { setStmt.run(key, JSON.stringify(value)); },
    delete(key) { delStmt.run(key); },
  };

  return { db, kv, close: () => db.close() };
}
