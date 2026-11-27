/* Suono di notifica (condiviso da widget OBS e dashboard).
   Predefinito: un "ding" a due note sintetizzato con Web Audio (originale,
   royalty-free, nessun file Apple). In alternativa il file caricato dalla
   dashboard, scaricato dal backend e decodificato una sola volta: quando
   l'hash cambia il nuovo file sostituisce il precedente senza ricaricare. */
(function () {
  'use strict';
  var ctx = null;
  var customBuffer = null;
  var customHash = null;
  var customState = 'none'; // none | loading | ready | error
  var active = [];          // sorgenti in riproduzione (per stop)

  function context() {
    if (!ctx) {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC({ latencyHint: 'interactive' });
    }
    return ctx;
  }

  function track(node, until) {
    var item = { node: node, until: until };
    active.push(item);
    node.onended = function () { active = active.filter(function (a) { return a !== item; }); };
  }

  function bell(ac, out, t, freq, peak) {
    // Fondamentale + armoniche con attacco rapido e decadimento esponenziale:
    // suono "vetro" morbido.
    [[1, 1], [2.01, 0.28], [3.98, 0.06]].forEach(function (p) {
      var o = ac.createOscillator();
      var g = ac.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(freq * p[0], t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(peak * p[1], t + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.55 / Math.sqrt(p[0]));
      o.connect(g).connect(out);
      o.start(t);
      o.stop(t + 0.7);
      track(o);
    });
  }

  function playSynth(ac, volume) {
    var out = ac.createGain();
    out.gain.value = volume;
    var lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 7000;
    out.connect(lp).connect(ac.destination);
    var t = ac.currentTime + 0.02;
    bell(ac, out, t, 1318.5, 0.38);        // Mi6
    bell(ac, out, t + 0.105, 1760, 0.32);  // La6
    return 0.85;
  }

  function stopAll() {
    active.forEach(function (a) { try { a.node.stop(); } catch (e) { /* già fermo */ } });
    active = [];
  }

  window.FCSound = {
    get state() { return ctx ? ctx.state : 'none'; },
    get customState() { return customState; },
    get customHash() { return customHash; },
    needsUnlock: function () { var ac = context(); return !!ac && ac.state === 'suspended'; },
    unlock: function () { var ac = context(); return ac && ac.state !== 'running' ? ac.resume() : Promise.resolve(); },

    // Carica (o rimuove, con hash nullo) il suono personalizzato.
    setCustom: function (hash, key) {
      if (hash === customHash) return Promise.resolve(customState);
      customHash = hash || null;
      customBuffer = null;
      if (!hash) { customState = 'none'; return Promise.resolve(customState); }
      customState = 'loading';
      var url = '/sound/custom?v=' + encodeURIComponent(hash) + (key ? '&key=' + encodeURIComponent(key) : '');
      return fetch(url, { credentials: 'same-origin' })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); })
        .then(function (b) {
          var ac = context();
          // decodeAudioData: versione a callback per compatibilità con CEF più vecchi.
          return new Promise(function (res, rej) { ac.decodeAudioData(b, res, rej); });
        })
        .then(function (buf) {
          if (customHash !== hash) return customState;
          customBuffer = buf;
          customState = 'ready';
          return customState;
        })
        .catch(function () {
          if (customHash === hash) { customBuffer = null; customState = 'error'; }
          return customState; // in caso di errore si usa il suono predefinito
        });
    },

    /**
     * Riproduce il suono. opts.useDefault forza il suono sintetizzato.
     * Restituisce la durata stimata in secondi (0 se non riprodotto).
     */
    play: function (volume, opts) {
      var ac = context();
      if (!ac || !(volume > 0)) return 0;
      if (ac.state === 'suspended') ac.resume();
      if (customBuffer && !(opts && opts.useDefault)) {
        var src = ac.createBufferSource();
        var g = ac.createGain();
        g.gain.value = Math.min(1, volume);
        src.buffer = customBuffer;
        src.connect(g).connect(ac.destination);
        src.start();
        track(src);
        return customBuffer.duration;
      }
      return playSynth(ac, Math.min(1, volume));
    },

    stop: stopAll,
    isPlaying: function () { return active.length > 0; }
  };
})();
