import { EventEmitter } from 'node:events';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

// Logger minimale: stampa su stdout (docker logs) e tiene in memoria gli
// ultimi eventi per la dashboard. Non passare mai token o segreti qui.
export class Logger extends EventEmitter {
  constructor(level = 'info', max = 300) {
    super();
    this.min = LEVELS[level] ?? 20;
    this.max = max;
    this.buffer = [];
  }

  log(level, msg, data) {
    if ((LEVELS[level] ?? 20) < this.min) return;
    const entry = { t: Date.now(), level, msg, ...(data ? { data } : {}) };
    this.buffer.push(entry);
    if (this.buffer.length > this.max) this.buffer.shift();
    const line = `${new Date(entry.t).toISOString()} ${level.toUpperCase().padEnd(5)} ${msg}${data ? ' ' + JSON.stringify(data) : ''}`;
    (level === 'error' || level === 'warn' ? console.error : console.log)(line);
    this.emit('entry', entry);
  }

  debug(m, d) { this.log('debug', m, d); }
  info(m, d) { this.log('info', m, d); }
  warn(m, d) { this.log('warn', m, d); }
  error(m, d) { this.log('error', m, d); }

  recent(n = 100) { return this.buffer.slice(-n); }
}
