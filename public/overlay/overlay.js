/* Widget OBS: riceve le notifiche dal backend via WebSocket e le mostra una
   alla volta. Nessun elemento visibile quando non c'è una notifica. */
(function () {
  'use strict';

  var params = new URLSearchParams(location.search);
  var KEY = params.get('key') || '';
  var PREVIEW = params.get('preview') === '1';
  var PREVIEW_SOUND = params.get('previewSound') === '1';
  var URL_SCALE = parseFloat(params.get('scale') || '');
  var URL_WIDTH = parseFloat(params.get('width') || '');
  var IS_OBS = !!window.obsstudio;

  var root = document.documentElement;
  var banner = document.getElementById('banner');
  var icon = document.getElementById('icon');
  var avatar = document.getElementById('avatar');
  var titleEl = document.getElementById('title');
  var bodyEl = document.getElementById('body');
  var msgEl = document.getElementById('msg');
  var timeEl = document.getElementById('time');
  var unlockBtn = document.getElementById('unlock');
  var sheen = banner.querySelector('.lg-sheen i');

  // Rifrazione SVG nel backdrop: solo nei motori Chromium (OBS usa Chromium/CEF).
  if (window.chrome && window.CSS && CSS.supports('backdrop-filter', 'url(#lg-refract) blur(1px)')) banner.classList.add('refract');

  var settings = {
    enabled: true, soundEnabled: true, volume: 0.7, durationSec: 5, theme: 'light', position: 'center',
    width: 440, topOffset: 28, scale: 0, opacity: 0.74, showAvatar: true, showMessage: false,
    appName: 'Twitch', subtitle: 'ha scritto per la prima volta in chat', timeLabel: 'adesso', customSound: null
  };

  var queue = [];
  var showing = false;
  var seen = [];
  var reducedMotion = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---- Aspetto ------------------------------------------------------------

  function computeScale() {
    if (URL_SCALE > 0) return URL_SCALE;
    var auto = (window.innerWidth || 1920) / 1920;
    return settings.scale > 0 ? settings.scale * auto : auto;
  }

  function applySettings() {
    root.dataset.theme = settings.theme;
    root.dataset.position = settings.position;
    root.style.setProperty('--s', computeScale().toFixed(4));
    root.style.setProperty('--w', (URL_WIDTH > 0 ? URL_WIDTH : settings.width) + 'px');
    root.style.setProperty('--top', settings.topOffset + 'px');
    root.style.setProperty('--bg-alpha', String(settings.opacity));
    timeEl.textContent = settings.timeLabel;
    if (window.FCSound) FCSound.setCustom(settings.customSound, KEY);
  }
  window.addEventListener('resize', applySettings);

  // ---- Audio --------------------------------------------------------------

  function refreshUnlock() {
    // In OBS l'autoplay è consentito. In un browser normale serve un clic
    // iniziale: mostriamo il pulsante solo in quel caso.
    var need = !IS_OBS && (!PREVIEW || PREVIEW_SOUND) && FCSound.needsUnlock();
    unlockBtn.hidden = !need;
  }
  function unlock() { FCSound.unlock().then(refreshUnlock, refreshUnlock); }
  unlockBtn.addEventListener('click', unlock);
  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('keydown', unlock);

  // ---- Coda e animazioni --------------------------------------------------

  function enqueue(n, playSound) {
    if (!n || !n.id || seen.indexOf(n.id) !== -1) return;
    seen.push(n.id);
    if (seen.length > 300) seen.shift();
    if (!settings.enabled && n.kind !== 'test') return;
    queue.push({ n: n, playSound: playSound });
    if (queue.length > 30) queue.shift();
    if (!showing) next();
  }

  // Colore chat dell'utente (#RRGGBB) per il riflesso colorato del vetro.
  function accentRgb(hex) {
    var m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return '145 70 255';
    var v = parseInt(m[1], 16);
    return ((v >> 16) & 255) + ' ' + ((v >> 8) & 255) + ' ' + (v & 255);
  }

  function fill(n) {
    root.style.setProperty('--accent-rgb', accentRgb(n.color));
    titleEl.textContent = n.displayName || n.login || 'Utente';
    bodyEl.textContent = settings.subtitle;
    msgEl.textContent = settings.showMessage && n.message ? n.message : '';
    banner.setAttribute('aria-label', settings.appName + ': ' + titleEl.textContent + ' ' + settings.subtitle);
    var useAvatar = settings.showAvatar && n.avatarUrl;
    icon.classList.toggle('no-avatar', !useAvatar);
    if (useAvatar) avatar.src = n.avatarUrl; else avatar.removeAttribute('src');
  }

  function waitImage() {
    if (icon.classList.contains('no-avatar') || avatar.complete) return Promise.resolve();
    return new Promise(function (resolve) {
      var done = function () { resolve(); };
      avatar.addEventListener('load', done, { once: true });
      avatar.addEventListener('error', function () { icon.classList.add('no-avatar'); resolve(); }, { once: true });
      setTimeout(done, 700);
    });
  }

  function hiddenY() {
    var h = banner.offsetHeight || 80;
    var top = banner.getBoundingClientRect().top;
    return -(h + Math.max(0, top) + 40);
  }

  function next() {
    var item = queue.shift();
    if (!item) { showing = false; return; }
    showing = true;
    fill(item.n);
    waitImage().then(function () { present(item); });
  }

  function present(item) {
    banner.getAnimations().forEach(function (a) { a.cancel(); });
    banner.style.transform = 'translate3d(0,' + hiddenY() + 'px,0)';
    banner.classList.add('on');
    var y0 = hiddenY();

    if (item.playSound || (PREVIEW && PREVIEW_SOUND)) {
      if (settings.soundEnabled) FCSound.play(settings.volume);
    }

    // Comparsa: discesa dall'alto con leggera espansione del vetro
    // (parte più stretto e compatto, si allarga con un piccolo overshoot e si
    // assesta). Solo transform/opacity: animazione interamente su GPU.
    var enter = reducedMotion
      ? banner.animate([{ transform: 'translate3d(0,0,0)', opacity: 0 }, { transform: 'translate3d(0,0,0)', opacity: 1 }], { duration: 220, fill: 'forwards' })
      : banner.animate([
          { transform: 'translate3d(0,' + y0 + 'px,0) scale(.86,.80)', opacity: 0.5, easing: 'cubic-bezier(.2,.85,.25,1)' },
          { transform: 'translate3d(0,6px,0) scale(1.018,1.03)', opacity: 1, offset: 0.58, easing: 'cubic-bezier(.35,0,.35,1)' },
          { transform: 'translate3d(0,-1.5px,0) scale(.996,.994)', opacity: 1, offset: 0.8, easing: 'cubic-bezier(.4,0,.5,1)' },
          { transform: 'translate3d(0,0,0) scale(1,1)', opacity: 1 }
        ], { duration: 780, fill: 'forwards' });

    // Se arrivano molte notifiche insieme, la permanenza si accorcia un po'.
    var hold = Math.max(2500, settings.durationSec * 1000 - Math.min(queue.length, 6) * 400);

    // Riflesso di luce che attraversa il vetro all'arrivo, poi una lenta
    // deriva della luce durante la permanenza.
    var sweep = null;
    if (!reducedMotion && sheen) {
      sheen.getAnimations().forEach(function (a) { a.cancel(); });
      var w = banner.offsetWidth || 440;
      sheen.animate([
        { transform: 'translate3d(0,0,0) skewX(-12deg)', opacity: 0 },
        { transform: 'translate3d(' + (w * 0.9) + 'px,0,0) skewX(-12deg)', opacity: 1, offset: 0.45 },
        { transform: 'translate3d(' + (w * 1.75) + 'px,0,0) skewX(-12deg)', opacity: 0 }
      ], { duration: 1100, delay: 260, easing: 'cubic-bezier(.3,.1,.3,1)', fill: 'forwards' });
      sweep = banner.querySelector('.lg-sheen').animate([
        { transform: 'translate3d(0,0,0)' },
        { transform: 'translate3d(' + (w * 0.04) + 'px,0,0)' }
      ], { duration: hold + 1200, easing: 'ease-in-out', fill: 'forwards' });
    }

    enter.finished.then(function () {
      setTimeout(function () {
        var exit = banner.animate([
          { transform: 'translate3d(0,0,0) scale(1,1)', opacity: 1, easing: 'cubic-bezier(.4,0,.7,.2)' },
          { transform: 'translate3d(0,5px,0) scale(1.008,1.008)', opacity: 1, offset: 0.14, easing: 'cubic-bezier(.5,0,.8,.3)' },
          { transform: 'translate3d(0,' + hiddenY() + 'px,0) scale(.94,.9)', opacity: 0 }
        ], { duration: reducedMotion ? 200 : 540, fill: 'forwards' });
        exit.finished.then(function () {
          banner.classList.remove('on');
          if (sweep) sweep.cancel();
          setTimeout(next, 260);
        });
      }, hold);
    });
  }

  // ---- WebSocket ----------------------------------------------------------

  var retry = 0;
  function connect() {
    var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    var url = proto + '//' + location.host + '/ws/overlay?key=' + encodeURIComponent(KEY) + (PREVIEW ? '&preview=1' : '');
    var ws;
    try { ws = new WebSocket(url); } catch (e) { return schedule(5000); }
    ws.onopen = function () { retry = 0; };
    ws.onmessage = function (ev) {
      var msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.type === 'settings') { for (var k in msg.settings) settings[k] = msg.settings[k]; applySettings(); }
      else if (msg.type === 'notify') enqueue(msg.notification, !!msg.playSound);
    };
    ws.onclose = function (ev) {
      // 4401 = chiave non valida: riprova lentamente (l'URL potrebbe essere aggiornato).
      schedule(ev.code === 4401 ? 30000 : Math.min(10000, 500 * Math.pow(2, retry++)));
    };
    ws.onerror = function () { /* gestito da onclose */ };
  }
  function schedule(ms) { setTimeout(connect, ms); }

  applySettings();
  refreshUnlock();
  if (KEY) connect();

  // Hook per l'anteprima nella dashboard (stessa origine).
  window.FCOverlay = { show: function (n) { enqueue(n, false); } };
})();
