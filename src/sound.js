import { mkdirSync, existsSync, readFileSync, renameSync, unlinkSync, readdirSync } from 'node:fs';
import { writeFile, rename, unlink, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';

// Suono personalizzato delle notifiche.
//
// - Il formato si ricava dal CONTENUTO del file (firma binaria), mai dal nome
//   o dal Content-Type dichiarato dal browser: un eseguibile rinominato in
//   .mp3 viene rifiutato.
// - Il file è salvato con un nome fisso (data/sounds/custom.<ext>): il nome
//   scelto dall'utente serve solo per la visualizzazione e non tocca mai il
//   filesystem (nessun path traversal possibile).
// - Scrittura atomica (file temporaneo + rename): un upload interrotto non
//   lascia un suono corrotto.

export const SOUND_FORMATS = {
  mp3: { mime: 'audio/mpeg', label: 'MP3' },
  wav: { mime: 'audio/wav', label: 'WAV' },
  ogg: { mime: 'audio/ogg', label: 'OGG' },
  m4a: { mime: 'audio/mp4', label: 'M4A' },
};

const ascii = (buf, start, len) => buf.subarray(start, start + len).toString('latin1');

// Firme note dei formati audio supportati.
export function detectAudioFormat(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  // WAV: "RIFF" .... "WAVE"
  if (ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 4) === 'WAVE') return 'wav';
  // OGG (Vorbis/Opus): "OggS"
  if (ascii(buf, 0, 4) === 'OggS') return 'ogg';
  // M4A / MP4 audio: box "ftyp" con brand audio o MP4 generico
  if (ascii(buf, 4, 4) === 'ftyp') {
    const brand = ascii(buf, 8, 4);
    if (['M4A ', 'M4B ', 'mp42', 'mp41', 'isom', 'iso2', 'dash', 'MSNV', 'F4A '].includes(brand)) return 'm4a';
    return null;
  }
  // MP3 con tag ID3v2 ("ID3" + versione 2..4) seguito da frame MPEG
  if (ascii(buf, 0, 3) === 'ID3' && buf[3] >= 2 && buf[3] <= 4) return 'mp3';
  // MP3 senza tag: frame sync MPEG-1/2 Layer III
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0 && (buf[1] & 0x06) === 0x02 && (buf[2] & 0xf0) !== 0xf0) return 'mp3';
  return null;
}

// Nome solo per la visualizzazione: niente percorsi, caratteri di controllo o lunghezze eccessive.
export function cleanDisplayName(raw) {
  let s = String(raw || '');
  try { s = decodeURIComponent(s); } catch { /* già decodificato */ }
  s = s.split(/[\\/]/).pop();
  s = s.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').replace(/^\.+/, '').trim();
  return (s || 'suono').slice(0, 80);
}

export class SoundStore {
  constructor({ dataDir, kv, log, maxBytes }) {
    this.dir = join(dataDir, 'sounds');
    this.kv = kv;
    this.log = log;
    this.maxBytes = maxBytes;
    mkdirSync(this.dir, { recursive: true });
    this._migrateLegacy(dataDir);
  }

  // Versione 1.0 salvava data/custom-sound senza estensione.
  _migrateLegacy(dataDir) {
    const legacy = join(dataDir, 'custom-sound');
    if (!existsSync(legacy)) return;
    try {
      const buf = readFileSync(legacy);
      const fmt = detectAudioFormat(buf);
      const old = this.kv.get('sound.custom', null);
      if (fmt && !this.meta()) {
        renameSync(legacy, this._file(fmt));
        this.kv.set('sound.custom', this._makeMeta(buf, fmt, old?.name || 'suono'));
        this.log.info('Suono personalizzato migrato nella cartella data/sounds');
      } else {
        unlinkSync(legacy);
      }
    } catch (e) {
      this.log.warn('Migrazione del suono precedente non riuscita', { error: e.message });
    }
  }

  _file(ext) { return join(this.dir, `custom.${ext}`); }

  _makeMeta(buf, ext, name) {
    return {
      name: cleanDisplayName(name),
      format: ext,
      type: SOUND_FORMATS[ext].mime,
      size: buf.length,
      hash: createHash('sha256').update(buf).digest('hex').slice(0, 16),
      uploadedAt: Date.now(),
    };
  }

  // Metadati pubblici (nessun percorso del server).
  meta() {
    const m = this.kv.get('sound.custom', null);
    if (!m || !m.format || !SOUND_FORMATS[m.format] || !existsSync(this._file(m.format))) return null;
    return m;
  }

  async save(buf, name) {
    if (buf.length > this.maxBytes) throw httpError(413, `File troppo grande (massimo ${formatMB(this.maxBytes)})`);
    if (buf.length < 64) throw httpError(400, 'File audio vuoto o troppo corto');
    const ext = detectAudioFormat(buf);
    if (!ext) throw httpError(415, 'Il file non è un audio supportato (MP3, WAV, OGG o M4A)');

    const meta = this._makeMeta(buf, ext, name);
    const tmp = join(this.dir, `.upload-${randomBytes(6).toString('hex')}`);
    await writeFile(tmp, buf, { mode: 0o600 });
    await rename(tmp, this._file(ext));
    // Rimuovi il file precedente se aveva un altro formato.
    for (const other of Object.keys(SOUND_FORMATS)) {
      if (other !== ext) await unlink(this._file(other)).catch(() => {});
    }
    this.kv.set('sound.custom', meta);
    this.log.info(`Suono personalizzato caricato: ${meta.name}`, { format: SOUND_FORMATS[ext].label, size: meta.size });
    return meta;
  }

  async remove() {
    for (const ext of Object.keys(SOUND_FORMATS)) await unlink(this._file(ext)).catch(() => {});
    const had = Boolean(this.kv.get('sound.custom', null));
    this.kv.delete('sound.custom');
    if (had) this.log.info('Suono personalizzato eliminato: ripristinato il suono predefinito');
    return had;
  }

  async read() {
    const m = this.meta();
    if (!m) return null;
    return { meta: m, data: await readFile(this._file(m.format)) };
  }

  cleanupTemp() {
    for (const f of readdirSync(this.dir)) if (f.startsWith('.upload-')) unlink(join(this.dir, f)).catch(() => {});
  }
}

export function httpError(status, message) { return Object.assign(new Error(message), { status }); }
export const formatMB = (b) => `${Math.round((b / 1048576) * 10) / 10} MB`;
