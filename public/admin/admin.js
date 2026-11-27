'use strict';

const $ = (id) => document.getElementById(id);
let state = null;
let editingCreds = false;

// ---- Utilità ----------------------------------------------------------------

async function api(method, path, body, headers = {}) {
  const isRaw = body instanceof Blob;
  const r = await fetch(path, {
    method,
    headers: { 'X-Requested-With': 'dashboard', ...(body && !isRaw ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? (isRaw ? body : JSON.stringify(body)) : undefined,
  });
  if (r.status === 401) { location.reload(); throw new Error('Sessione scaduta'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Errore ${r.status}`);
  return data;
}

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}
const fmtTime = (ms) => ms ? new Date(ms).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—';
const fmtDate = (v) => v ? new Date(v).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' }) : '—';
const setDot = (el, cls) => { el.className = 'dot' + (cls ? ' ' + cls : ''); };
const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message); } };

// ---- Render -----------------------------------------------------------------

const ES_LABEL = { idle: 'Non attivo', connecting: 'Connessione…', connected: 'Connesso', reconnecting: 'Riconnessione…', error: 'Errore' };

function render() {
  if (!state) return;
  const { twitch, stream, overlay } = state;
  const a = twitch.auth;
  const svc = twitch.service;

  // Pill
  const esOk = svc.state === 'connected';
  $('pillTwitch').textContent = a.authorized ? `Twitch · ${ES_LABEL[svc.state] || svc.state}` : 'Twitch non collegato';
  setDot($('pillTwitchDot'), a.authorized ? (esOk ? 'ok' : 'warn') : 'bad');
  $('pillLive').textContent = stream.live ? 'In live' : 'Offline';
  setDot($('pillLiveDot'), stream.live ? 'live' : '');
  $('pillObs').textContent = overlay.connected ? `OBS · ${overlay.connected}` : 'OBS non connesso';
  setDot($('pillObsDot'), overlay.connected ? 'ok' : 'warn');

  // Twitch card
  const err = a.error || svc.error;
  $('twitchError').hidden = !err;
  $('twitchError').textContent = err || '';
  const showCreds = !a.configured || editingCreds;
  $('credsBox').hidden = !showCreds;
  $('connectBox').hidden = showCreds || a.authorized || !!a.device;
  $('deviceBox').hidden = showCreds || !a.device;
  $('connectedBox').hidden = showCreds || !a.authorized;
  $('esState').textContent = a.authorized ? (ES_LABEL[svc.state] || '') : '';
  $('secretHint').textContent = a.hasSecret ? '(configurato)' : '(consigliato)';
  if (a.credentialsFromEnv) {
    $('clientId').disabled = $('clientSecret').disabled = $('saveCreds').disabled = true;
    $('clientId').value = '(definito nel file .env)';
  }
  $('editCreds').hidden = a.credentialsFromEnv;
  if (a.device) {
    $('deviceCode').textContent = a.device.userCode;
    $('deviceLink').href = a.device.verificationUri;
    $('deviceLink').textContent = 'twitch.tv/activate';
    $('deviceExp').textContent = `Scade alle ${fmtTime(a.device.expiresAt)}`;
  }
  if (a.authorized) {
    const b = svc.broadcaster;
    $('bcName').textContent = b ? b.displayName : a.login;
    $('bcLogin').textContent = b && b.login !== a.login ? `Canale ${b.login} · autorizzato da ${a.login}` : `@${a.login}`;
    if (b?.avatarUrl && !badAvatars.has(b.avatarUrl)) { if ($('bcAvatar').getAttribute('src') !== b.avatarUrl) $('bcAvatar').src = b.avatarUrl; }
    else $('bcAvatar').removeAttribute('src');
    $('esDetail').textContent = (ES_LABEL[svc.state] || svc.state) + (svc.connectedAt && esOk ? ` dalle ${fmtTime(svc.connectedAt)}` : '');
    $('tokDetail').textContent = a.expiresAt ? `rinnovo automatico · scade ${fmtDate(a.expiresAt)}` : 'attivo';
  }

  // Live
  $('liveState').textContent = stream.live ? 'In live 🔴' : 'Offline';
  $('streamId').textContent = stream.streamId || '—';
  $('startedAt').textContent = fmtDate(stream.startedAt);
  $('notifiedCount').textContent = stream.notifiedCount;
  $('obsCount').textContent = overlay.connected;
  const base = overlay.publicUrl || location.origin;
  $('obsUrl').textContent = `${base}/overlay?key=${overlay.key}`;

  // Preview iframe
  const src = `/overlay?key=${encodeURIComponent(overlay.key)}&preview=1${$('previewSound').checked ? '&previewSound=1' : ''}`;
  if ($('previewFrame').dataset.src !== src) { $('previewFrame').dataset.src = src; $('previewFrame').src = src; }

  renderSound();

  renderSettings();
}

function renderSettings() {
  const s = state.settings;
  document.querySelectorAll('[data-k]').forEach((el) => {
    if (el === document.activeElement) return;
    const v = s[el.dataset.k];
    if (el.type === 'checkbox') el.checked = !!v;
    else if (el.tagName === 'TEXTAREA') el.value = (v || []).join(', ');
    else el.value = v;
  });
  $('volLabel').textContent = Math.round(s.volume * 100) + '%';
  $('durLabel').textContent = s.durationSec + ' s';
}

function renderNotified(list) {
  const body = $('notifiedBody');
  body.replaceChildren();
  if (!list.length) {
    const tr = document.createElement('tr');
    tr.innerHTML = '<td colspan="4" class="empty">Nessun utente ancora</td>';
    body.append(tr);
    return;
  }
  for (const u of list) {
    const tr = document.createElement('tr');
    const name = document.createElement('td');
    const strong = document.createElement('strong');
    strong.textContent = u.displayName;
    name.append(strong);
    if (u.login && u.login !== (u.displayName || '').toLowerCase()) name.append(` (${u.login})`);
    if (u.simulated) { const t = document.createElement('span'); t.className = 'tag'; t.textContent = 'SIMULATO'; name.append(t); }
    const time = document.createElement('td');
    time.textContent = fmtTime(u.notifiedAt);
    const msg = document.createElement('td');
    msg.className = 'msg';
    msg.textContent = u.message || '';
    msg.title = u.message || '';
    const act = document.createElement('td');
    const b = document.createElement('button');
    b.className = 'btn sm';
    b.textContent = 'Rimuovi';
    b.title = 'Al prossimo messaggio riceverà di nuovo la notifica';
    b.onclick = guard(async () => { await api('DELETE', `/api/notified/${encodeURIComponent(u.userId)}`); toast(`${u.displayName} rimosso`); });
    act.append(b);
    tr.append(name, time, msg, act);
    body.append(tr);
  }
}

const logsEl = $('logs');
function addLog(e) {
  const d = document.createElement('div');
  d.className = e.level;
  const t = document.createElement('time');
  t.textContent = fmtTime(e.t);
  d.append(t, e.msg + (e.data ? ' ' + JSON.stringify(e.data) : ''));
  const stick = logsEl.scrollTop + logsEl.clientHeight >= logsEl.scrollHeight - 20;
  logsEl.append(d);
  while (logsEl.children.length > 300) logsEl.firstChild.remove();
  if (stick) logsEl.scrollTop = logsEl.scrollHeight;
}

// ---- Anteprima scalata --------------------------------------------------------

function fitPreview() {
  const box = $('preview');
  $('previewFrame').style.transform = `scale(${box.clientWidth / 1920})`;
}
new ResizeObserver(fitPreview).observe($('preview'));
const badAvatars = new Set();
$('bcAvatar').addEventListener('error', () => { badAvatars.add($('bcAvatar').getAttribute('src')); $('bcAvatar').removeAttribute('src'); });

// ---- WebSocket ----------------------------------------------------------------

let retry = 0;
function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/admin`);
  ws.onopen = () => { retry = 0; $('wsBanner').hidden = true; };
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.type === 'state') { state = m.state; render(); }
    else if (m.type === 'notified') renderNotified(m.list);
    else if (m.type === 'logs') { logsEl.replaceChildren(); m.entries.forEach(addLog); }
    else if (m.type === 'log') addLog(m.entry);
  };
  ws.onclose = (ev) => {
    $('wsBanner').hidden = false;
    if (ev.code === 1006 && retry > 2) fetch('/api/state', { headers: { 'X-Requested-With': 'dashboard' } }).then((r) => { if (r.status === 401) location.reload(); }).catch(() => {});
    setTimeout(connect, Math.min(10000, 500 * 2 ** retry++));
  };
}
connect();

// ---- Impostazioni -------------------------------------------------------------

let saveTimer;
let pending = {};
function queueSave(k, v) {
  pending[k] = v;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(guard(async () => {
    const patch = pending;
    pending = {};
    state.settings = await api('PUT', '/api/settings', patch);
    renderSettings();
    $('saved').textContent = 'Salvato';
    setTimeout(() => { $('saved').textContent = ''; }, 1500);
  }), 300);
}
document.querySelectorAll('[data-k]').forEach((el) => {
  const ev = el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input';
  el.addEventListener(ev, () => {
    const k = el.dataset.k;
    let v;
    if (el.type === 'checkbox') v = el.checked;
    else if (el.type === 'range' || el.type === 'number') { v = Number(el.value); if (el.value === '' || !Number.isFinite(v)) return; }
    else v = el.value;
    if (k === 'volume') $('volLabel').textContent = Math.round(v * 100) + '%';
    if (k === 'durationSec') $('durLabel').textContent = v + ' s';
    queueSave(k, v);
  });
});

// ---- Azioni -------------------------------------------------------------------

$('logout').onclick = guard(async () => { await api('POST', '/api/logout'); location.reload(); });
$('saveCreds').onclick = guard(async () => {
  await api('PUT', '/api/twitch/credentials', { clientId: $('clientId').value, clientSecret: $('clientSecret').value });
  $('clientSecret').value = '';
  editingCreds = false;
  toast('Credenziali salvate');
});
$('editCreds').onclick = () => { editingCreds = true; $('clientId').value = ''; render(); };
$('connect').onclick = guard(async () => { await api('POST', '/api/twitch/connect'); });
$('cancelDevice').onclick = guard(async () => { await api('POST', '/api/twitch/cancel'); });
$('disconnect').onclick = guard(async () => {
  if (!confirm('Scollegare l\'account Twitch? Le notifiche si fermeranno.')) return;
  await api('POST', '/api/twitch/disconnect');
});
$('reconnect').onclick = guard(async () => { await api('POST', '/api/twitch/reconnect'); toast('Riconnessione avviata'); });

$('copyUrl').onclick = guard(async () => {
  const text = $('obsUrl').textContent;
  try { await navigator.clipboard.writeText(text); }
  catch {
    const r = document.createRange(); r.selectNodeContents($('obsUrl'));
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); document.execCommand('copy');
  }
  toast('URL copiato');
});
$('rotateKey').onclick = guard(async () => {
  if (!confirm('Generare una nuova chiave? L\'URL attuale in OBS smetterà di funzionare.')) return;
  await api('POST', '/api/overlay-key/rotate');
  toast('Nuova chiave: aggiorna l\'URL in OBS');
});

$('previewSound').onchange = () => {
  if ($('previewSound').checked) {
    // Il clic su questo interruttore vale come interazione: sblocca l'audio nell'iframe.
    try { $('previewFrame').contentWindow.FCSound?.unlock(); } catch { /* */ }
  }
  render();
};
$('test').onclick = guard(async () => {
  try { $('previewFrame').contentWindow.FCSound?.unlock(); } catch { /* */ }
  const r = await api('POST', '/api/test', { name: $('testName').value || 'UtenteDiProva' });
  toast(r.widgets ? `Prova inviata a ${r.widgets} widget OBS` : 'Prova inviata (nessun widget OBS connesso: visibile solo in anteprima)');
});

const dlg = $('resetDialog');
$('reset').onclick = () => dlg.showModal();
$('resetCancel').onclick = () => dlg.close();
$('resetConfirm').onclick = guard(async () => {
  const r = await api('POST', '/api/reset', { confirm: 'RESET' });
  dlg.close();
  toast(`Lista azzerata (${r.removed} utenti)`);
});

const SIM_RESULT = {
  notify: '✅ Primo messaggio: notifica inviata',
  already: '⏭️ Utente già notificato in questa live: ignorato',
  duplicate: '⏭️ Messaggio duplicato: ignorato',
  disabled: '⏸️ Notifiche disattivate',
  ignored: '🚫 Utente ignorato dai filtri',
  offline: '💤 Canale offline: attiva “Anche quando sei offline”',
};
$('simSend').onclick = guard(async () => {
  const name = $('simName').value.trim() || 'Mario';
  const r = await api('POST', '/api/simulate', { name, userId: name.toLowerCase(), message: $('simMsg').value });
  $('simResult').textContent = `${name}: ${SIM_RESULT[r.action] || r.action}`;
});
const NAMES = ['Luca', 'Giulia', 'Marco', 'Sara', 'Paolo', 'Elena', 'Davide', 'Chiara', 'Andrea', 'Francesca', 'PixelPirata', 'NotteFonda', 'Gattosauro'];
$('simRandom').onclick = () => {
  $('simName').value = NAMES[Math.floor(Math.random() * NAMES.length)] + Math.floor(Math.random() * 100);
  $('simSend').click();
};


// ---- Suono notifiche ----------------------------------------------------------

const fmtSize = (b) => b >= 1048576 ? `${+(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;
const SOUND_EXT = ['mp3', 'wav', 'ogg', 'm4a'];
let playTimer = null;
let lastSoundHash;

function renderSound() {
  const snd = state.overlay.sound;
  const max = state.overlay.soundMaxBytes || 10 * 1048576;
  $('soundMax').textContent = fmtSize(max);
  $('soundBadge').textContent = snd ? 'Personalizzato' : 'Predefinito';
  $('soundBadge').className = 'badge' + (snd ? ' custom' : '');
  $('soundName').textContent = snd ? snd.name : 'Ding di sistema';
  $('soundName').title = snd ? snd.name : '';
  $('soundDetail').textContent = snd
    ? `${snd.format.toUpperCase()} · ${fmtSize(snd.size)} · caricato ${fmtDate(snd.uploadedAt)}`
    : 'Suono sintetizzato, royalty-free';
  $('soundPick').textContent = snd ? 'Sostituisci audio' : 'Carica audio';
  $('soundRemove').hidden = !snd;
  // Precarica il file nella dashboard per l'anteprima (stesso decoder del widget).
  const hash = snd ? snd.hash : null;
  if (hash !== lastSoundHash) {
    lastSoundHash = hash;
    window.FCSound?.setCustom(hash, state.overlay.key).then((st) => {
      if (st === 'error' && lastSoundHash === hash) setUpload('error', 'Il browser non riesce a decodificare questo file: verrà usato il suono predefinito');
    });
  }
}

function setPlaying(on) {
  $('soundPlay').classList.toggle('playing', on);
  $('soundPlay').setAttribute('aria-label', on ? 'Interrompi anteprima' : 'Ascolta il suono');
  $('soundPlay').title = on ? 'Stop' : 'Ascolta';
}

async function playPreview() {
  clearTimeout(playTimer);
  await FCSound.unlock();
  FCSound.stop();
  const vol = Number($('volume').value);
  const secs = FCSound.play(vol > 0 ? vol : 0.7);
  setPlaying(true);
  playTimer = setTimeout(() => setPlaying(false), Math.max(300, secs * 1000 + 100));
}

$('soundPlay').onclick = guard(async () => {
  if ($('soundPlay').classList.contains('playing')) { FCSound.stop(); clearTimeout(playTimer); setPlaying(false); return; }
  if (FCSound.customState === 'loading') { toast('Caricamento del suono in corso…'); return; }
  await playPreview();
});

let uploadHideTimer;
function setUpload(kind, text, pct) {
  const box = $('uploadStatus');
  clearTimeout(uploadHideTimer);
  box.hidden = false;
  box.className = 'upload-status' + (kind === 'error' ? ' error' : kind === 'ok' ? ' ok' : '');
  $('uploadText').textContent = text;
  $('uploadPct').textContent = pct != null && kind === 'progress' ? `${pct}%` : '';
  $('uploadBar').style.width = `${kind === 'progress' ? pct || 0 : 100}%`;
  if (kind === 'ok') uploadHideTimer = setTimeout(() => { box.hidden = true; }, 4000);
}

function uploadSound(file) {
  if (!file) return;
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  const max = state.overlay.soundMaxBytes || 10 * 1048576;
  if (!SOUND_EXT.includes(ext)) return setUpload('error', 'Formato non supportato: usa MP3, WAV, OGG o M4A');
  if (file.size > max) return setUpload('error', `File troppo grande (${fmtSize(file.size)}, massimo ${fmtSize(max)})`);
  if (!file.size) return setUpload('error', 'Il file è vuoto');

  // XMLHttpRequest per avere l'avanzamento del caricamento.
  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/api/sound');
  xhr.setRequestHeader('X-Requested-With', 'dashboard');
  xhr.setRequestHeader('Content-Type', 'application/octet-stream');
  xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
  xhr.upload.onprogress = (e) => { if (e.lengthComputable) setUpload('progress', `Caricamento di ${file.name}…`, Math.round((e.loaded / e.total) * 100)); };
  xhr.onload = () => {
    let body = {};
    try { body = JSON.parse(xhr.responseText); } catch { /* */ }
    if (xhr.status === 401) return location.reload();
    if (xhr.status >= 200 && xhr.status < 300) {
      setUpload('ok', `✓ ${body.name} caricato: il widget OBS lo userà dalla prossima notifica`);
      state.overlay.sound = body;
      renderSound();
    } else {
      setUpload('error', body.error || `Caricamento non riuscito (${xhr.status})`);
    }
  };
  xhr.onerror = () => setUpload('error', 'Connessione al server non riuscita');
  setUpload('progress', `Caricamento di ${file.name}…`, 0);
  xhr.send(file);
}

$('soundFile').onchange = () => { const f = $('soundFile').files[0]; $('soundFile').value = ''; uploadSound(f); };
const dz = $('dropzone');
['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, () => dz.classList.remove('over')));
dz.addEventListener('drop', (e) => { e.preventDefault(); uploadSound(e.dataTransfer.files[0]); });

$('soundRemove').onclick = guard(async () => {
  if (!confirm('Eliminare il suono personalizzato e tornare al suono predefinito?')) return;
  FCSound.stop();
  setPlaying(false);
  await api('DELETE', '/api/sound');
  state.overlay.sound = null;
  renderSound();
  setUpload('ok', 'Suono predefinito ripristinato');
});

$('soundTest').onclick = guard(async () => {
  try { $('previewFrame').contentWindow.FCSound?.unlock(); } catch { /* */ }
  const r = await api('POST', '/api/test', { name: $('testName').value || 'UtenteDiProva' });
  // Ascolto locale, salvo se l'anteprima ha già l'audio attivo (eviterebbe il doppio suono).
  if (!$('previewSound').checked && state.settings.soundEnabled) await playPreview();
  toast(r.widgets ? `Notifica di prova inviata a ${r.widgets} widget OBS` : 'Notifica di prova inviata (nessun widget OBS connesso)');
});
