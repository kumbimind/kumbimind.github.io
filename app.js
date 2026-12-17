/* =========================================================
   Kumbi · Mind Sanctuary  —  app.js
   Quiet little plays that run with no outside libraries.
   ========================================================= */

(function () {
  'use strict';

  /* ---------------------------------------------------------
     Small helpers
     --------------------------------------------------------- */
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  };

  var reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  function clamp(value, min, max) {
    if (value < min) return min;
    if (value > max) return max;
    return value;
  }

  function rand(min, max) {
    return min + Math.random() * (max - min);
  }

  function distance(x1, y1, x2, y2) {
    var dx = x2 - x1;
    var dy = y2 - y1;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function shuffleArray(list) {
    for (var i = list.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var tmp = list[i];
      list[i] = list[j];
      list[j] = tmp;
    }
    return list;
  }

  function setText(node, text) {
    if (node) node.textContent = text;
  }

  function fitCanvas(canvas) {
    var rect = canvas.getBoundingClientRect();
    // Draw at the screen's own density (up to 2.5x) so lines and sand stay
    // crisp rather than soft, without spending memory a phone does not have.
    var dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    var w = Math.max(1, Math.round(canvas.clientWidth || rect.width));
    var h = Math.max(1, Math.round(canvas.clientHeight || rect.height));
    var pw = Math.round(w * dpr);
    var ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
    return { w: w, h: h, dpr: dpr, ctx: ctx };
  }

  // A page that is put away should not keep drawing.
  function onVisibility(fn) {
    document.addEventListener('visibilitychange', function () {
      fn(!document.hidden);
    });
  }

  function localPoint(canvas, ev) {
    var rect = canvas.getBoundingClientRect();
    return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
  }

  function capture(ev) {
    var el = ev.currentTarget;
    if (el && el.setPointerCapture) {
      try { el.setPointerCapture(ev.pointerId); } catch (err) { /* ignore */ }
    }
  }

  /* ---------------------------------------------------------
     Quiet measurement (GA4)
     Sends an event only when the Google tag is actually on the page.
     In the mini-app, or with analytics blocked, gtag is absent or inert,
     so this is a no-op and never throws.
     --------------------------------------------------------- */
  var Track = (function () {
    function send(name, params) {
      try {
        if (typeof window.gtag !== 'function') return;
        window.gtag('event', name, params || {});
      } catch (err) { /* measurement must never interrupt a play */ }
    }
    return { event: send };
  })();

  /* ---------------------------------------------------------
     A calmer mode
     Fewer drifting lights, no entrance motion, gentler transitions.
     It also follows the phone's own reduce-motion setting until the
     listener decides for themselves.
     --------------------------------------------------------- */
  var Calm = (function () {
    var KEY = 'kumbi.calm';
    var on = false;

    function read() {
      try { return window.localStorage.getItem(KEY); } catch (err) { return null; }
    }

    function paint() {
      document.documentElement.classList.toggle('is-calm', on);
      var btn = $('#calmToggle');
      if (!btn) return;
      btn.classList.toggle('is-on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.setAttribute('aria-label', on ? 'Low-stimulation mode is on' : 'Low-stimulation mode is off');
      btn.setAttribute('title', on ? 'Low-stimulation mode is on' : 'Low-stimulation mode is off');
    }

    function set(next, remember) {
      on = !!next;
      paint();
      if (remember) {
        try { window.localStorage.setItem(KEY, on ? 'on' : 'off'); } catch (err) { /* ignore */ }
      }
    }

    function init() {
      var saved = read();
      if (saved === 'on') on = true;
      else if (saved === 'off') on = false;
      else on = reduceMotion;
      paint();
      var btn = $('#calmToggle');
      if (btn) {
        btn.addEventListener('click', function () { set(!on, true); });
      }
    }

    return { init: init, on: function () { return on; } };
  })();

  function motionOff() {
    return reduceMotion || Calm.on();
  }

  /* ---------------------------------------------------------
     Sound — one setting for the whole place.
     A quiet ambient track belongs to the home screen, played through an
     <audio> element so the phone's web view can hear it too. The other
     screens keep their own soft chimes. The track sounds on the home
     screen only; anywhere else it is paused at once.
     --------------------------------------------------------- */
  var Sound = (function () {
    var PREF_KEY = 'kumbi.sound';
    // The track file is a clean master with about 4 dB of headroom and its
    // own fade in and out, so it needs no help from us. The phone's web view
    // ignores an audio element's volume and plays the file at its own level;
    // this number is the gentle ceiling for the browsers that do honour it.
    var HOME_VOLUME = 0.75;
    var ctx = null;
    var master = null;
    var enabled = true;
    var padStarted = false;
    var padGain = null;
    var breathOsc = null;
    var breathGain = null;
    var rainSrc = null;
    var rainGain = null;
    var listeners = [];
    var homeAudio = null;
    var homeWanted = true;

    function readPref() {
      try { return window.localStorage.getItem(PREF_KEY); } catch (err) { return null; }
    }

    function writePref(value) {
      try { window.localStorage.setItem(PREF_KEY, value); } catch (err) { /* ignore */ }
    }

    // Sound starts on, and stays off once the listener has turned it off.
    enabled = readPref() !== 'off';

    function ensure() {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      if (!ctx) {
        try {
          ctx = new AC();
        } catch (err) {
          return null;
        }
        master = ctx.createGain();
        // The context is made on the first real sound, so the master has to
        // start at the right level: quiet (not silent) when sound is on.
        master.gain.value = enabled ? 0.9 : 0.0001;
        master.connect(ctx.destination);
      }
      if (ctx.state === 'suspended' && ctx.resume) {
        try { ctx.resume(); } catch (err2) { /* ignore */ }
      }
      return ctx;
    }

    /* --- the home screen's ambient track (an <audio> element) --- */

    // Plays live in their own folder (/sand-garden/ and so on), so a page
    // there says where the site root is with data-base="../".
    function basePath() {
      var b = document.body ? document.body.getAttribute('data-base') : '';
      return b || '';
    }

    function homeEl() {
      if (homeAudio) return homeAudio;
      homeAudio = document.getElementById('homeMusic');
      if (!homeAudio) {
        homeAudio = document.createElement('audio');
        homeAudio.id = 'homeMusic';
        homeAudio.src = basePath() + 'audio/home-ambient.mp3';
        homeAudio.preload = 'auto';
        homeAudio.setAttribute('playsinline', '');
        homeAudio.setAttribute('aria-hidden', 'true');
        document.body.appendChild(homeAudio);
      }
      homeAudio.loop = true;
      return homeAudio;
    }

    // The file itself fades in and out, so the element's volume is set once
    // and then left alone. Walking el.volume up in a timer every 60 ms makes
    // the phone's web view crackle (zipper noise), which is the very thing
    // the file's own fades are here to spare us.
    function homePlay() {
      if (!enabled || !homeWanted) return;
      var el = homeEl();
      if (el.volume !== HOME_VOLUME) el.volume = HOME_VOLUME;
      if (!el.paused && !el.ended) return;
      var start;
      try {
        start = el.play();
      } catch (err) {
        return;
      }
      if (start && start.catch) {
        start.catch(function () {
          // Held back until the listener touches the screen; that tap tries again.
        });
      }
    }

    // Pausing is what silences the track — the element's volume is never
    // touched again after the first tap, so no jump in it can crackle.
    function homeStop() {
      if (!homeAudio) return;
      try {
        homeAudio.pause();
      } catch (err) { /* ignore */ }
    }

    function isHomePlaying() {
      return !!homeAudio && !homeAudio.paused && !homeAudio.ended;
    }

    // Called by the router: the ambient track belongs to the home screen alone.
    // The Sound Room can hold it back while its own mix is still playing.
    var homeHeld = false;

    function onViewChange(name) {
      homeWanted = name === 'home';
      if (homeWanted) {
        if (enabled && !homeHeld) homePlay();
      } else {
        homeStop();
      }
    }

    function setHomeHold(hold) {
      homeHeld = !!hold;
      if (homeHeld) {
        homeStop();
      } else if (homeWanted && enabled) {
        homePlay();
      }
    }

    function buildPad() {
      var c = ensure();
      if (!c || padStarted) return;
      padStarted = true;
      padGain = c.createGain();
      padGain.gain.value = 0.0001;
      var filter = c.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 760;
      padGain.connect(filter);
      filter.connect(master);

      var voices = [196.0, 293.66, 392.0];
      var levels = [0.45, 0.26, 0.13];
      for (var i = 0; i < voices.length; i++) {
        var osc = c.createOscillator();
        osc.type = 'sine';
        osc.frequency.value = voices[i];
        var g = c.createGain();
        g.gain.value = levels[i];
        osc.connect(g);
        g.connect(padGain);
        osc.start();
      }

      var lfo = c.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 0.07;
      var lfoGain = c.createGain();
      lfoGain.gain.value = 0.01;
      lfo.connect(lfoGain);
      lfoGain.connect(padGain.gain);
      lfo.start();

      padGain.gain.linearRampToValueAtTime(0.05, c.currentTime + 4);
    }

    function setEnabled(next) {
      enabled = !!next;
      if (enabled) {
        // The chimes need an AudioContext; the phone's web view may not have
        // one, and the music still plays through the <audio> element.
        if (!ctx) ensure();
        if (ctx && master) {
          master.gain.cancelScheduledValues(ctx.currentTime);
          master.gain.setValueAtTime(Math.max(master.gain.value, 0.0001), ctx.currentTime);
          master.gain.linearRampToValueAtTime(0.9, ctx.currentTime + 1.1);
        }
        if (homeWanted) homePlay();
      } else {
        if (ctx && master) {
          master.gain.cancelScheduledValues(ctx.currentTime);
          master.gain.setValueAtTime(Math.max(master.gain.value, 0.0001), ctx.currentTime);
          master.gain.linearRampToValueAtTime(0.0001, ctx.currentTime + 0.6);
        }
        homeStop();
        rainStop();
        breathStop(true);
      }
      writePref(enabled ? 'on' : 'off');
      for (var i = 0; i < listeners.length; i++) listeners[i](enabled);
      return enabled;
    }

    function chime(freq, duration, volume) {
      if (!enabled) return;
      var c = ensure();
      if (!c) return;
      var t = c.currentTime;
      var f = freq || 528;
      var dur = duration || 1.8;
      var vol = volume === undefined ? 0.1 : volume;
      var g = c.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + 0.04);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      g.connect(master);
      var mults = [1, 2.002, 3.01];
      var levels = [1, 0.26, 0.08];
      for (var i = 0; i < mults.length; i++) {
        var o = c.createOscillator();
        o.type = 'sine';
        o.frequency.value = f * mults[i];
        var og = c.createGain();
        og.gain.value = levels[i];
        o.connect(og);
        og.connect(g);
        o.start(t);
        o.stop(t + dur + 0.06);
      }
    }

    function rainStart() {
      if (!enabled) return;
      var c = ensure();
      if (!c || rainSrc) return;
      var len = Math.floor(c.sampleRate * 2);
      var buffer = c.createBuffer(1, len, c.sampleRate);
      var data = buffer.getChannelData(0);
      var last = 0;
      for (var i = 0; i < len; i++) {
        var white = Math.random() * 2 - 1;
        last = (last + 0.03 * white) / 1.03;
        data[i] = last * 3.2;
      }
      rainSrc = c.createBufferSource();
      rainSrc.buffer = buffer;
      rainSrc.loop = true;
      var hp = c.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 320;
      var bp = c.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1350;
      bp.Q.value = 0.55;
      rainGain = c.createGain();
      rainGain.gain.value = 0.0001;
      rainSrc.connect(hp);
      hp.connect(bp);
      bp.connect(rainGain);
      rainGain.connect(master);
      rainSrc.start();
      rainGain.gain.linearRampToValueAtTime(0.5, c.currentTime + 2.4);
    }

    function rainStop() {
      if (!rainSrc || !ctx) return;
      var src = rainSrc;
      var g = rainGain;
      var t = ctx.currentTime;
      rainSrc = null;
      rainGain = null;
      try {
        g.gain.cancelScheduledValues(t);
        g.gain.setValueAtTime(Math.max(g.gain.value, 0.0001), t);
        g.gain.linearRampToValueAtTime(0.0001, t + 1.1);
        src.stop(t + 1.3);
      } catch (err) { /* already stopped */ }
    }

    function breathStart() {
      if (!enabled) return;
      var c = ensure();
      if (!c) return;
      breathStop(true);
      breathOsc = c.createOscillator();
      breathOsc.type = 'sine';
      breathOsc.frequency.value = 208;
      breathGain = c.createGain();
      breathGain.gain.value = 0.0001;
      breathOsc.connect(breathGain);
      breathGain.connect(master);
      breathOsc.start();
    }

    function breathPhase(kind, seconds) {
      if (!enabled) return;
      if (!breathOsc) breathStart();
      if (!breathOsc || !breathGain || !ctx) return;
      var t = ctx.currentTime;
      var g = breathGain.gain;
      var f = breathOsc.frequency;
      g.cancelScheduledValues(t);
      f.cancelScheduledValues(t);
      g.setValueAtTime(Math.max(g.value, 0.0001), t);
      f.setValueAtTime(f.value, t);
      if (kind === 'in') {
        g.linearRampToValueAtTime(0.055, t + seconds);
        f.linearRampToValueAtTime(329.63, t + seconds);
      } else if (kind === 'hold') {
        g.linearRampToValueAtTime(0.042, t + seconds);
        f.linearRampToValueAtTime(329.63, t + seconds);
      } else {
        g.linearRampToValueAtTime(0.0001, t + seconds);
        f.linearRampToValueAtTime(196.0, t + seconds);
      }
    }

    function breathStop(immediate) {
      if (!breathOsc || !ctx) return;
      var osc = breathOsc;
      var g = breathGain;
      var t = ctx.currentTime;
      breathOsc = null;
      breathGain = null;
      try {
        var fade = immediate ? 0.08 : 0.8;
        g.gain.cancelScheduledValues(t);
        g.gain.setValueAtTime(Math.max(g.gain.value, 0.0001), t);
        g.gain.linearRampToValueAtTime(0.0001, t + fade);
        osc.stop(t + fade + 0.06);
      } catch (err) { /* ignore */ }
    }

    return {
      setEnabled: setEnabled,
      isEnabled: function () { return enabled; },
      chime: chime,
      rainStart: rainStart,
      rainStop: rainStop,
      breathStart: breathStart,
      breathPhase: breathPhase,
      breathStop: breathStop,
      onViewChange: onViewChange,
      setHomeHold: setHomeHold,
      // A page that holds one play has no home screen for the track to belong to.
      setHomeWanted: function (wanted) {
        homeWanted = !!wanted;
        if (!homeWanted) homeStop();
      },
      ctx: function () { return ensure(); },
      bus: function () { if (!ensure() || !master) return null; return master; },
      isHomeHeld: function () { return homeHeld; },
      resumeHome: homePlay,
      isHomePlaying: isHomePlaying,
      onChange: function (fn) { if (typeof fn === 'function') listeners.push(fn); }
    };
  })();

  function setSoundUI(on) {
    var btn = $('#soundToggle');
    if (btn) {
      btn.classList.toggle('is-on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.setAttribute('aria-label', on ? 'Turn sound off' : 'Turn sound on');
      btn.setAttribute('title', on ? 'Turn sound off' : 'Turn sound on');
    }
    setText($('#soundStatus'), on ? 'Sound is on.' : 'Sound is off.');
  }

  // Browsers hold audio back until the listener touches the page, so the
  // first tap anywhere quietly starts the home music.
  function listenForFirstSound() {
    var types = ['pointerdown', 'touchstart', 'keydown', 'click'];
    function stop() {
      for (var i = 0; i < types.length; i++) {
        document.removeEventListener(types[i], onGesture, true);
      }
    }
    function onGesture(ev) {
      var t = ev && ev.target;
      if (t && t.closest && t.closest('#soundToggle, #rainSoundBtn')) return;
      if (!Sound.isEnabled()) {
        stop();
        return;
      }
      Sound.resumeHome();
      window.setTimeout(function () {
        if (Sound.isHomePlaying() || !Sound.isEnabled()) stop();
      }, 1200);
    }
    for (var i = 0; i < types.length; i++) {
      document.addEventListener(types[i], onGesture, true);
    }
  }

  function initSoundUI() {
    var btn = $('#soundToggle');
    if (btn) {
      btn.addEventListener('click', function () {
        var on = Sound.setEnabled(!Sound.isEnabled());
        setSoundUI(on);
        Track.event('ambient_toggle', { enabled: on ? 'on' : 'off' });
      });
    }
    setSoundUI(Sound.isEnabled());
    if (Sound.isEnabled()) {
      // Try straight away; if the browser refuses, the first tap starts it.
      Sound.resumeHome();
      listenForFirstSound();
    }
  }

  /* ---------------------------------------------------------
     Saving a picture of what you made
     A PNG is drawn on a clean sheet in the site's paper colour, with a
     small wordmark, then handed to the phone's download/share sheet.
     --------------------------------------------------------- */
  var Save = (function () {
    function stamp() {
      var d = new Date();
      function p(n) { return (n < 10 ? '0' : '') + n; }
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
        '-' + p(d.getHours()) + p(d.getMinutes());
    }

    function fileName(name) {
      return 'kumbi-' + name + '-' + stamp() + '.png';
    }

    function trigger(url, name) {
      var a = document.createElement('a');
      a.href = url;
      a.download = fileName(name);
      a.rel = 'noopener';
      a.style.position = 'fixed';
      a.style.left = '-9999px';
      a.style.top = '0';
      document.body.appendChild(a);
      a.click();
      window.setTimeout(function () {
        if (url.indexOf('blob:') === 0) {
          try { URL.revokeObjectURL(url); } catch (err) { /* ignore */ }
        }
        if (a.parentNode) a.parentNode.removeChild(a);
      }, 8000);
    }

    function deliver(canvas, name) {
      if (!canvas.toBlob) {
        try { trigger(canvas.toDataURL('image/png'), name); return true; } catch (err) { return false; }
      }
      canvas.toBlob(function (blob) {
        if (!blob) return;
        try { trigger(URL.createObjectURL(blob), name); } catch (err) { /* ignore */ }
      }, 'image/png');
      return true;
    }

    function wordmark(c, w, h) {
      var s = Math.max(0.6, w / 760);
      c.save();
      c.font = (13 * s).toFixed(1) + 'px "Lora", Georgia, serif';
      c.fillStyle = 'rgba(92, 86, 72, 0.40)';
      c.textAlign = 'right';
      c.textBaseline = 'bottom';
      c.fillText('Kumbi · Mind Sanctuary', w - 20 * s, h - 18 * s);
      c.restore();
    }

    function fromCanvas(src, name, paper) {
      if (!src || !src.width) return false;
      var out = document.createElement('canvas');
      out.width = src.width;
      out.height = src.height;
      var c = out.getContext('2d');
      c.fillStyle = paper || '#faf5ec';
      c.fillRect(0, 0, out.width, out.height);
      try {
        c.drawImage(src, 0, 0);
      } catch (err) {
        return false;
      }
      wordmark(c, out.width, out.height);
      return deliver(out, name);
    }

    // The mandala is drawn in SVG; it is copied into a canvas so the file
    // that comes out is a picture anyone can open.
    function fromSvg(svg, name, paper) {
      if (!svg) return false;
      var size = 1000;
      var clone = svg.cloneNode(true);
      clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      clone.setAttribute('width', String(size));
      clone.setAttribute('height', String(size));
      var style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
      style.textContent = '.piece{stroke:rgba(110,109,96,0.26);stroke-width:0.8;}'
        + ' .piece.is-filled{stroke:rgba(110,109,96,0.16);}';
      clone.insertBefore(style, clone.firstChild);

      var data;
      try {
        data = new XMLSerializer().serializeToString(clone);
      } catch (err) {
        return false;
      }
      var url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(data);

      var out = document.createElement('canvas');
      out.width = size;
      out.height = size;
      var c = out.getContext('2d');
      c.fillStyle = paper || '#faf5ec';
      c.fillRect(0, 0, size, size);

      var img = new Image();
      img.onload = function () {
        try {
          c.drawImage(img, 0, 0, size, size);
        } catch (err) { /* leave the plain sheet */ }
        wordmark(c, size, size);
        deliver(out, name);
      };
      img.onerror = function () { /* nothing to save */ };
      img.src = url;
      return true;
    }

    // A picture that was already drawn (the letting-go card is made before the
    // button is pressed, so the share sheet opens on the tap itself).
    function download(url, name) {
      trigger(url, name);
      return true;
    }

    return { fromCanvas: fromCanvas, fromSvg: fromSvg, download: download };
  })();

  /* ---------------------------------------------------------
     Arrival check-in
     One gentle question on the home screen. The answer only decides which
     cards are marked; nothing is scored, and choosing again is always fine.
     --------------------------------------------------------- */
  var Arrival = (function () {
    var KEY = 'kumbi.arrival';
    var MOODS = [
      { id: 'wound', label: 'Wound up', picks: ['breath', 'sound', 'release'] },
      { id: 'foggy', label: 'Foggy', picks: ['rain', 'hue', 'sound'] },
      { id: 'heavy', label: 'Heavy heart', picks: ['release', 'breath', 'memory'] },
      { id: 'curious', label: 'Just curious', picks: ['sand', 'mandala', 'choseong'] }
    ];
    var chosen = null;
    var chips = null;
    var note = null;
    // The order the page was written in, so clearing an answer can restore it.
    var order0 = null;

    function moodId(id) {
      for (var i = 0; i < MOODS.length; i++) {
        if (MOODS[i].id === id) return MOODS[i];
      }
      return null;
    }

    function paint() {
      if (chips) {
        $$('.arrival-chip', chips).forEach(function (btn) {
          var on = btn.getAttribute('data-mood') === chosen;
          btn.classList.toggle('is-on', on);
          btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
      }

      var mood = chosen ? moodId(chosen) : null;
      var picks = mood ? mood.picks : [];
      var cards = $$('.garden-card');
      cards.forEach(function (card) {
        var view = card.getAttribute('data-activity') || '';
        var hit = picks.indexOf(view) !== -1;
        card.classList.toggle('is-suggested', hit);
        var flag = card.querySelector('.garden-card__flag');
        if (hit && !flag) {
          flag = document.createElement('span');
          flag.className = 'garden-card__flag';
          flag.textContent = 'A gentle place to start';
          card.appendChild(flag);
        } else if (!hit && flag && flag.parentNode) {
          flag.parentNode.removeChild(flag);
        }
      });

      // The plays that suit the answer come first, so the recommendation is a
      // real order and not only a mark. Clearing the answer puts them back in
      // the order the page was written in.
      var grid = $('.garden-grid');
      if (grid) {
        var base = order0 && order0.length ? order0 : cards;
        var order = base.slice();
        if (picks.length) {
          var front = [];
          picks.forEach(function (view) {
            for (var i = 0; i < base.length; i++) {
              if (base[i].getAttribute('data-activity') === view) {
                front.push(base[i]);
                return;
              }
            }
          });
          order = front.concat(base.filter(function (card) {
            return front.indexOf(card) === -1;
          }));
        }
        for (var i = 0; i < order.length; i++) grid.appendChild(order[i]);
      }

      if (note) note.hidden = !mood;
    }

    function choose(id) {
      chosen = chosen === id ? null : id;
      try {
        if (chosen) window.localStorage.setItem(KEY, chosen);
        else window.localStorage.removeItem(KEY);
      } catch (err) { /* ignore */ }
      paint();
      Sound.chime(chosen ? 659.25 : 523.25, 0.8, 0.025);
      if (chosen) Track.event('checkin_select', { mood: chosen });
    }

    function init() {
      chips = $('#arrivalChips');
      note = $('#arrivalNote');
      var box = $('#arrival');
      if (!chips) return;
      order0 = $$('.garden-card');

      MOODS.forEach(function (m) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'arrival-chip';
        btn.setAttribute('data-mood', m.id);
        btn.setAttribute('aria-pressed', 'false');
        btn.textContent = m.label;
        btn.addEventListener('click', function () { choose(m.id); });
        chips.appendChild(btn);
      });

      var saved = null;
      try { saved = window.localStorage.getItem(KEY); } catch (err) { saved = null; }
      if (saved && moodId(saved)) chosen = saved;

      var clearBtn = $('#arrivalClear');
      if (clearBtn) {
        clearBtn.addEventListener('click', function () {
          chosen = null;
          try { window.localStorage.removeItem(KEY); } catch (err) { /* ignore */ }
          paint();
        });
      }

      paint();
      if (box) box.hidden = false;
    }

    return { init: init, paint: paint };
  })();

  /* ---------------------------------------------------------
     Where you left off
     One quiet line on the home screen, never a streak or a tally.
     --------------------------------------------------------- */
  var LastPlay = (function () {
    var KEY = 'kumbi.last';
    var NAMES = {
      sand: 'Sand Garden',
      rain: 'Rainy Window',
      untangle: 'Untangle',
      stones: 'Stone Stacking',
      mandala: 'Mandala Coloring',
      hue: 'Hue Harmony',
      memory: 'Calm Memory',
      choseong: 'Choseong Cards',
      release: 'Let It Go',
      breath: 'Breathe',
      sound: 'Sound Room'
    };

    function remember(name) {
      if (!NAMES[name]) return;
      try { window.localStorage.setItem(KEY, name); } catch (err) { /* ignore */ }
    }

    function render() {
      var line = $('#resumeLine');
      var link = $('#resumeLink');
      if (!line || !link) return;
      var name = null;
      try { name = window.localStorage.getItem(KEY); } catch (err) { name = null; }
      if (!name || !NAMES[name]) {
        line.hidden = true;
        return;
      }
      link.href = VIEW_PATHS[name] || '#' + name;
      link.setAttribute('data-activity', name);
      link.textContent = 'Pick up where you left off · ' + NAMES[name];
      line.hidden = false;
    }

    return { remember: remember, render: render };
  })();

  /* ---------------------------------------------------------
     Today's one small thing
     The date picks one play and one sentence, so the home screen has a
     quiet suggestion that changes daily. Nothing is fetched and nothing is
     stored: the same day gives the same pick to everyone, and leaving the
     suggestion alone costs nothing.
     --------------------------------------------------------- */
  var DayPick = (function () {
    // A fixed order, picked by the date. The sentences are the whole of the
    // suggestion — one line, in the voice of the place.
    var PICKS = [
      { view: 'release', line: 'Put one worry into a sentence and give it a quiet minute.' },
      { view: 'rain', line: 'Wipe a little mist from the glass and let the rain fall.' },
      { view: 'sand', line: 'Rake a few lines through the sand and set down one pebble.' },
      { view: 'breath', line: 'Three slow rounds of breathing, and then stop.' },
      { view: 'untangle', line: 'Pull one thread at a time until nothing crosses.' },
      { view: 'sound', line: 'Mix a small room of sound and let it sit under the day.' },
      { view: 'stones', line: 'Set one pebble on another and find the balance.' },
      { view: 'mandala', line: 'Fill a single petal with whatever color draws you.' },
      { view: 'hue', line: 'Blend the two ends of the row into one soft flow.' },
      { view: 'memory', line: 'Turn over two cards. Nothing here is being timed.' },
      { view: 'choseong', line: 'Three Korean words behind their first letters. Turn one over.' }
    ];

    function pad(n) { return n < 10 ? '0' + n : String(n); }

    // The listener's own date, so the pick turns over at their midnight.
    function dayKey(date) {
      var d = date || new Date();
      return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    }

    function seed(text) {
      var h = 2166136261;
      for (var i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul ? Math.imul(h, 16777619) : (h * 16777619);
      }
      return Math.abs(h >>> 0);
    }

    function render() {
      var box = $('#dayPick');
      var link = $('#dayPickLink');
      if (!box || !link) return;
      var pick = PICKS[seed(dayKey()) % PICKS.length];
      // The card already on the page lends its name, its picture and its
      // colors, so the suggestion looks like the play it suggests.
      var card = $('.garden-card[data-activity="' + pick.view + '"]');
      if (!card) {
        box.hidden = true;
        return;
      }
      var titleNode = card.querySelector('.garden-card__title');
      var emojiNode = card.querySelector('.garden-card__emoji');
      setText($('#dayPickTitle'), titleNode ? titleNode.textContent : '');
      setText($('#dayPickLine'), pick.line);
      setText($('#dayPickEmoji'), emojiNode ? emojiNode.textContent : '🌿');
      link.setAttribute('href', card.getAttribute('href') || '#/');
      link.setAttribute('data-activity', pick.view);
      link.setAttribute('aria-label', 'Today’s one small thing — ' + (titleNode ? titleNode.textContent : '') + '. ' + pick.line);
      ['--accent', '--accent-soft', '--accent-ink'].forEach(function (name) {
        var value = card.style.getPropertyValue(name);
        if (value) link.style.setProperty(name, value);
      });
      box.hidden = false;
    }

    function init() {
      render();
      var link = $('#dayPickLink');
      if (link) {
        link.addEventListener('click', function () {
          Track.event('daily_pick_click', { activity: link.getAttribute('data-activity') || '' });
        });
      }
      // A phone left open overnight should wake to the new day's pick.
      onVisibility(function (visible) {
        if (visible) render();
      });
    }

    return { init: init, render: render };
  })();

  /* ---------------------------------------------------------
     Seven quiet days
     One small mark for each of the last seven days on which a play was
     opened. It lives only in this browser and it is a record, never a task:
     no streak, no count, no reminder, and a skipped day simply stays empty.
     --------------------------------------------------------- */
  var QuietWalk = (function () {
    var KEY = 'kumbi.walk';
    var DAYS = 7;
    // Today's mark is drawn once, when it is new in this visit; after that the
    // row simply sits there.
    var justFilled = false;
    var WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
      'August', 'September', 'October', 'November', 'December'];

    function pad(n) { return n < 10 ? '0' + n : String(n); }

    function keyOf(date) {
      return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
    }

    function read() {
      var raw = null;
      try { raw = window.localStorage.getItem(KEY); } catch (err) { return []; }
      if (!raw) return [];
      var list = null;
      try { list = JSON.parse(raw); } catch (err) { list = null; }
      if (!list || !list.length) return [];
      var out = [];
      for (var i = 0; i < list.length; i++) {
        if (typeof list[i] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(list[i])) out.push(list[i]);
      }
      return out;
    }

    function write(list) {
      try { window.localStorage.setItem(KEY, JSON.stringify(list.slice(-70))); } catch (err) { /* ignore */ }
    }

    // Called when a play opens. One date a day, however many plays that day.
    function mark(name) {
      if (!name || name === 'home') return false;
      var list = read();
      var today = keyOf(new Date());
      if (list.indexOf(today) !== -1) return false;
      list.push(today);
      write(list);
      justFilled = true;
      Track.event('quiet_day_filled', { activity: name });
      return true;
    }

    function render() {
      var box = $('#quietWalk');
      var row = $('#quietWalkDays');
      if (!box || !row) return;
      var list = read();
      if (!list.length) {
        box.hidden = true;
        return;
      }
      var today = new Date();
      var todayKey = keyOf(today);
      row.innerHTML = '';
      var filled = 0;
      // Oldest on the left, today on the right, so the marks read like a walk.
      for (var i = DAYS - 1; i >= 0; i--) {
        var d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
        var k = keyOf(d);
        var on = list.indexOf(k) !== -1;
        if (on) filled += 1;
        var cell = document.createElement('span');
        cell.className = 'walk__day' + (on ? ' is-on' : '') + (k === todayKey ? ' is-today' : '') +
          (justFilled && on && k === todayKey ? ' is-new' : '');
        cell.setAttribute('role', 'img');
        cell.setAttribute('title', WEEKDAYS[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()]);
        cell.setAttribute('aria-label', WEEKDAYS[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()] +
          (on ? ' — you were here' : ' — quiet'));
        row.appendChild(cell);
      }
      var note = $('#quietWalkNote');
      if (note) {
        note.textContent = filled >= DAYS
          ? 'Seven small pauses, one for each of the last seven days.'
          : 'A small mark for a day you were here. Nothing is counted, and nothing is lost by skipping one.';
      }
      box.hidden = false;
      justFilled = false;
    }

    function init() {
      render();
      onVisibility(function (visible) {
        if (visible) render();
      });
    }

    return { init: init, mark: mark, render: render };
  })();

  /* ---------------------------------------------------------
     The quiet nudge for the home music
     Shown on the home screen alone, and only while sound is on but the
     browser is still holding the ambient track back. The first touch of
     the screen starts it, and the nudge fades away by itself.
     --------------------------------------------------------- */
  var MusicHint = (function () {
    var el = null;
    var showTimer = null;
    var hideTimer = null;
    var ready = false;

    function shouldShow() {
      return ready && Sound.isEnabled() && !Sound.isHomeHeld() &&
        currentView === 'home' && !Sound.isHomePlaying();
    }

    function show() {
      if (!el) return;
      window.clearTimeout(hideTimer);
      hideTimer = null;
      if (!el.hidden && !el.classList.contains('is-hiding')) return;
      el.classList.add('is-hiding');
      el.hidden = false;
      void el.offsetWidth;
      window.requestAnimationFrame(function () {
        if (el && !el.hidden) el.classList.remove('is-hiding');
      });
    }

    function hide() {
      if (!el || el.hidden) return;
      el.classList.add('is-hiding');
      window.clearTimeout(hideTimer);
      hideTimer = window.setTimeout(function () {
        el.hidden = true;
        el.classList.remove('is-hiding');
      }, reduceMotion ? 0 : 480);
    }

    // Let a moment pass first: where the browser does allow autoplay the
    // music is already going, and the nudge never appears at all.
    function sync() {
      window.clearTimeout(showTimer);
      showTimer = null;
      if (!shouldShow()) {
        hide();
        return;
      }
      showTimer = window.setTimeout(function () {
        if (shouldShow()) show();
      }, 900);
    }

    function init() {
      el = $('#musicHint');
      ready = true;
      var audio = document.getElementById('homeMusic');
      if (audio) {
        audio.addEventListener('playing', sync);
        audio.addEventListener('pause', sync);
        audio.addEventListener('ended', sync);
      }
      Sound.onChange(sync);
      sync();
    }

    return { init: init, sync: sync };
  })();

  /* ---------------------------------------------------------
     Hue Harmony
     --------------------------------------------------------- */
  var Hue = (function () {
    var SLOTS = 8;
    var START = { h: 36, s: 44, l: 89 };
    var END = { h: 154, s: 26, l: 38 };

    var board = null;
    var statusEl = null;
    var hintBar = null;
    var order = [];
    var selected = null;
    var solved = false;
    var dragFrom = null;
    var hintTimer = null;

    function colorAt(step) {
      var t = step / (SLOTS - 1);
      var h = START.h + (END.h - START.h) * t;
      var s = START.s + (END.s - START.s) * t;
      var l = START.l + (END.l - START.l) * t;
      return 'hsl(' + h.toFixed(1) + ' ' + s.toFixed(1) + '% ' + l.toFixed(1) + '%)';
    }

    function gradientCss() {
      var stops = [];
      for (var i = 0; i < SLOTS; i++) stops.push(colorAt(i));
      return 'linear-gradient(90deg, ' + stops.join(', ') + ')';
    }

    function build() {
      if (!board) return;
      board.innerHTML = '';
      for (var i = 0; i < SLOTS; i++) {
        var tile = document.createElement('div');
        tile.className = 'tile';
        tile.setAttribute('data-slot', String(i));
        if (i === 0 || i === SLOTS - 1) {
          tile.classList.add('tile--fixed');
          tile.setAttribute('role', 'img');
          tile.setAttribute('aria-label', i === 0 ? 'Starting color, a fixed tile' : 'Ending color, a fixed tile');
        } else {
          tile.setAttribute('role', 'button');
          tile.setAttribute('tabindex', '0');
          tile.setAttribute('aria-label', 'A color tile you can move');
          tile.setAttribute('draggable', 'true');
        }
        board.appendChild(tile);
      }
      if (hintBar) hintBar.style.background = gradientCss();
    }

    function paint() {
      if (!board) return;
      $$('.tile', board).forEach(function (tile) {
        var slot = Number(tile.getAttribute('data-slot'));
        var step = slot === 0 ? 0 : slot === SLOTS - 1 ? SLOTS - 1 : order[slot];
        tile.style.backgroundColor = colorAt(step === undefined ? 0 : step);
      });
      board.classList.toggle('is-solved', solved);
    }

    function clearSelection() {
      selected = null;
      if (!board) return;
      $$('.tile.is-selected', board).forEach(function (t) {
        t.classList.remove('is-selected');
        t.setAttribute('aria-pressed', 'false');
      });
    }

    function selectTile(slot) {
      clearSelection();
      selected = slot;
      var tile = board.querySelector('.tile[data-slot="' + slot + '"]');
      if (tile) {
        tile.classList.add('is-selected');
        tile.setAttribute('aria-pressed', 'true');
      }
    }

    function swap(a, b) {
      var tmp = order[a];
      order[a] = order[b];
      order[b] = tmp;
      var ta = board.querySelector('.tile[data-slot="' + a + '"]');
      var tb = board.querySelector('.tile[data-slot="' + b + '"]');
      [ta, tb].forEach(function (tile) {
        if (!tile) return;
        tile.classList.remove('is-swapping');
        void tile.offsetWidth;
        tile.classList.add('is-swapping');
      });
      paint();
      Sound.chime(rand(520, 600), 0.9, 0.045);
      checkSolved();
    }

    function checkSolved() {
      for (var i = 1; i < SLOTS - 1; i++) {
        if (order[i] !== i) return false;
      }
      if (solved) return true;
      solved = true;
      board.classList.add('is-solved');
      setText(statusEl, 'Every color found its place. I hope your mind feels a little lighter too.');
      Sound.chime(523.25, 3, 0.12);
      window.setTimeout(function () { Sound.chime(783.99, 3.2, 0.08); }, 460);
      Track.event('activity_complete', { activity: 'hue' });
      return true;
    }

    function scramble() {
      var values = [];
      for (var i = 1; i < SLOTS - 1; i++) values.push(i);
      shuffleArray(values);
      var alreadyRight = 0;
      for (var k = 0; k < values.length; k++) {
        if (values[k] === k + 1) alreadyRight++;
      }
      if (alreadyRight === values.length) {
        var tmp = values[0];
        values[0] = values[1];
        values[1] = tmp;
      }
      order = [0].concat(values, [SLOTS - 1]);
      solved = false;
      if (board) board.classList.remove('is-solved');
      clearSelection();
      paint();
    }

    function showHint() {
      if (!hintBar) return;
      hintBar.classList.add('is-visible');
      setText(statusEl, 'This is how the two end colors can flow into each other.');
      if (hintTimer) window.clearTimeout(hintTimer);
      hintTimer = window.setTimeout(function () {
        hintBar.classList.remove('is-visible');
      }, 4500);
    }

    function onClick(ev) {
      var tile = ev.target.closest ? ev.target.closest('.tile') : null;
      if (!tile || solved) return;
      var slot = Number(tile.getAttribute('data-slot'));
      if (slot === 0 || slot === SLOTS - 1) return;
      if (selected === null) {
        selectTile(slot);
      } else if (selected === slot) {
        clearSelection();
      } else {
        var from = selected;
        clearSelection();
        swap(from, slot);
      }
    }

    function onKey(ev) {
      if (ev.key !== 'Enter' && ev.key !== ' ' && ev.key !== 'Spacebar') return;
      var tile = ev.target.closest ? ev.target.closest('.tile') : null;
      if (!tile) return;
      ev.preventDefault();
      onClick({ target: tile });
    }

    function onDragStart(ev) {
      var tile = ev.target.closest ? ev.target.closest('.tile') : null;
      if (!tile || tile.classList.contains('tile--fixed') || solved) {
        ev.preventDefault();
        return;
      }
      dragFrom = Number(tile.getAttribute('data-slot'));
      tile.classList.add('is-dragging');
      if (ev.dataTransfer) {
        ev.dataTransfer.effectAllowed = 'move';
        try { ev.dataTransfer.setData('text/plain', String(dragFrom)); } catch (err) { /* ignore */ }
      }
    }

    function onDragEnd(ev) {
      if (!board) return;
      $$('.tile.is-dragging, .tile.is-target', board).forEach(function (t) {
        t.classList.remove('is-dragging', 'is-target');
      });
      dragFrom = null;
      if (ev && ev.preventDefault) { /* no default action to take */ }
    }

    function onDragOver(ev) {
      var tile = ev.target.closest ? ev.target.closest('.tile') : null;
      if (!tile || tile.classList.contains('tile--fixed')) return;
      ev.preventDefault();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
      if (!tile.classList.contains('is-target')) {
        tile.classList.add('is-target');
      }
    }

    function onDragLeave(ev) {
      var tile = ev.target.closest ? ev.target.closest('.tile') : null;
      if (tile) tile.classList.remove('is-target');
    }

    function onDrop(ev) {
      ev.preventDefault();
      var tile = ev.target.closest ? ev.target.closest('.tile') : null;
      if (!tile) return;
      var to = Number(tile.getAttribute('data-slot'));
      if (tile.classList.contains('tile--fixed') || dragFrom === null || dragFrom === to) {
        onDragEnd();
        return;
      }
      var from = dragFrom;
      dragFrom = null;
      swap(from, to);
      clearSelection();
      onDragEnd();
    }

    function init() {
      board = $('#hueBoard');
      if (!board) return;
      statusEl = $('#hueStatus');
      hintBar = $('#hueHintBar');

      build();

      board.addEventListener('click', onClick);
      board.addEventListener('keydown', onKey);
      board.addEventListener('dragstart', onDragStart);
      board.addEventListener('dragend', onDragEnd);
      board.addEventListener('dragover', onDragOver);
      board.addEventListener('dragleave', onDragLeave);
      board.addEventListener('drop', onDrop);

      var hintBtn = $('#hueHint');
      if (hintBtn) hintBtn.addEventListener('click', showHint);

      var resetBtn = $('#hueReset');
      if (resetBtn) {
        resetBtn.addEventListener('click', function () {
          scramble();
          setText(statusEl, 'Shuffled again. There’s no need to hurry.');
        });
      }

      scramble();
    }

    return { init: init, enter: function () {}, leave: function () {} };
  })();

  /* ---------------------------------------------------------
     Calm Memory
     --------------------------------------------------------- */
  var Memory = (function () {
    var SYMBOLS = ['🌿', '🌙', '☁️', '🍵', '🐚', '🕊️', '🌸', '🕯️'];
    var grid = null;
    var movesEl = null;
    var statusEl = null;
    var first = null;
    var second = null;
    var lock = false;
    var moves = 0;
    var matched = 0;

    function updateMoves() {
      setText(movesEl, moves + (moves === 1 ? ' turn' : ' turns'));
    }

    function build() {
      if (!grid) return;
      var deck = [];
      for (var i = 0; i < SYMBOLS.length; i++) {
        deck.push({ symbol: SYMBOLS[i], pair: i });
        deck.push({ symbol: SYMBOLS[i], pair: i });
      }
      shuffleArray(deck);

      grid.innerHTML = '';
      first = null;
      second = null;
      lock = false;
      moves = 0;
      matched = 0;
      updateMoves();
      setText(statusEl, '');

      deck.forEach(function (item, index) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'card';
        btn.setAttribute('data-pair', String(item.pair));
        btn.setAttribute('aria-label', 'Card ' + (index + 1) + ', face down');
        btn.innerHTML =
          '<span class="card__inner">' +
          '<span class="card__face card__face--back" aria-hidden="true"></span>' +
          '<span class="card__face card__face--front" aria-hidden="true"></span>' +
          '</span>';
        btn.querySelector('.card__face--front').textContent = item.symbol;
        btn.addEventListener('click', function () { flip(btn); });
        grid.appendChild(btn);
      });
    }

    function flip(btn) {
      if (lock || btn.classList.contains('is-flipped') || btn.classList.contains('is-matched')) return;
      btn.classList.add('is-flipped');
      btn.setAttribute('aria-label', 'Card, ' + btn.querySelector('.card__face--front').textContent);
      Sound.chime(720, 0.5, 0.035);

      if (!first) {
        first = btn;
        return;
      }
      second = btn;
      moves += 1;
      updateMoves();

      if (first.getAttribute('data-pair') === second.getAttribute('data-pair')) {
        var a = first;
        var b = second;
        first = null;
        second = null;
        window.setTimeout(function () {
          a.classList.add('is-matched');
          b.classList.add('is-matched');
          a.setAttribute('aria-label', 'Matched card, ' + a.querySelector('.card__face--front').textContent);
          b.setAttribute('aria-label', 'Matched card, ' + b.querySelector('.card__face--front').textContent);
          matched += 1;
          Sound.chime(659.25, 1.8, 0.085);
          if (matched === SYMBOLS.length) {
            setText(statusEl, 'All eight pairs are in their places. That’s lovely.');
            Sound.chime(783.99, 3, 0.09);
            Track.event('activity_complete', { activity: 'memory', turns: moves });
          }
        }, 380);
      } else {
        lock = true;
        var c = first;
        var d = second;
        window.setTimeout(function () {
          c.classList.remove('is-flipped');
          d.classList.remove('is-flipped');
          c.setAttribute('aria-label', 'Card, face down');
          d.setAttribute('aria-label', 'Card, face down');
          first = null;
          second = null;
          lock = false;
        }, 900);
      }
    }

    function init() {
      grid = $('#memoryGrid');
      if (!grid) return;
      movesEl = $('#memoryMoves');
      statusEl = $('#memoryStatus');
      var resetBtn = $('#memoryReset');
      if (resetBtn) {
        resetBtn.addEventListener('click', function () {
          build();
          setText(statusEl, 'The cards are shuffled again.');
        });
      }
      build();
    }

    return { init: init, enter: function () {}, leave: function () {} };
  })();

  /* ---------------------------------------------------------
     Let It Go — the sixty-second ritual

     One sentence goes in. For a minute it becomes a lantern that lifts,
     shrinks and fades, and a quiet line changes at fifteen, thirty,
     forty-five and sixty seconds so the minute has a shape you can feel
     without watching a clock. Then one small question, then a card with
     today's date on it.

     What is written is never kept: not in storage, not in the card. Only
     the number of times something was set down is counted, and only the
     three-way answer to "how does it feel now" is measured.
     --------------------------------------------------------- */
  var Release = (function () {
    var MAX = 120;
    var COUNT_KEY = 'kumbi.release.sets';
    var TOTAL = 60; // seconds in the ritual
    var LINES = [
      { at: 0, text: 'It is here. You can just sit with it for a moment.' },
      { at: 15, text: 'It is lifting, slowly.' },
      { at: 30, text: 'It is smaller now.' },
      { at: 45, text: 'It is further away than it was.' },
      { at: 60, text: 'It is gone. You are still here.' }
    ];
    var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
      'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    var input = null;
    var button = null;
    var counter = null;
    var stage = null;
    var empty = null;
    var message = null;
    var wrapInput = null;
    var activity = null;
    var ritual = null;
    var after = null;
    var done = null;
    var cardImg = null;
    var doneNote = null;
    var shareBtn = null;
    var linkBox = null;

    var timers = [];
    var running = false;
    var cardBlob = null;
    var cardFile = null;
    var cardUrl = '';

    function pad(n) { return (n < 10 ? '0' : '') + n; }

    function isoToday() {
      var d = new Date();
      return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    }

    function prettyToday() {
      var d = new Date();
      return d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear();
    }

    function update() {
      if (!input || !button) return;
      var len = input.value.length;
      setText(counter, len + ' / ' + MAX);
      button.disabled = input.value.trim().length === 0;
    }

    // Only how many times someone has set something down is kept, never the
    // words themselves. The count is a small private tally, never a score.
    function noteSettingDown() {
      var n = 0;
      try { n = parseInt(window.localStorage.getItem(COUNT_KEY), 10) || 0; } catch (err) { n = 0; }
      try { window.localStorage.setItem(COUNT_KEY, String(n + 1)); } catch (err2) { /* ignore */ }
    }

    function clearTimers() {
      while (timers.length) window.clearTimeout(timers.pop());
    }

    function say(text) {
      if (!ritual) return;
      ritual.classList.remove('is-shown');
      // Restart the fade even when the same line is set twice in a row.
      void ritual.offsetWidth;
      ritual.textContent = text;
      ritual.classList.add('is-shown');
    }

    function setStage(reset) {
      if (!activity) return;
      activity.classList.toggle('is-ritual', !reset);
      if (reset && stage) {
        $$('.release-lantern', stage).forEach(function (el) {
          if (el.parentNode) el.parentNode.removeChild(el);
        });
        if (empty) empty.classList.remove('is-watching');
      }
    }

    // A lantern carrying the sentence rises. It is the only copy of the words,
    // and it goes when the minute is over.
    function lantern(text) {
      var el = document.createElement('div');
      el.className = 'release-lantern';
      el.setAttribute('aria-hidden', 'true');
      el.textContent = text.length > 110 ? text.slice(0, 110) + '…' : text;
      el.style.marginLeft = (Math.random() * 30 - 15).toFixed(0) + 'px';
      stage.appendChild(el);
      if (empty) empty.classList.add('is-watching');
      el.addEventListener('animationend', function () {
        if (el.parentNode) el.parentNode.removeChild(el);
        if (empty && !stage.querySelector('.release-lantern')) empty.classList.remove('is-watching');
      });
    }

    function begin() {
      if (!input || !stage || running) return;
      var text = input.value.trim();
      if (!text) return;

      running = true;
      clearTimers();
      setStage(false);
      if (after) after.hidden = true;
      if (done) done.hidden = true;
      if (wrapInput) wrapInput.hidden = true;
      if (message) message.classList.remove('is-shown');

      lantern(text);
      say(LINES[0].text);

      for (var i = 1; i < LINES.length; i++) {
        (function (line, isLast) {
          timers.push(window.setTimeout(function () {
            say(line.text);
            if (!isLast) Sound.chime(329.63, 2.2, 0.05);
          }, line.at * 1000));
        })(LINES[i], i === LINES.length - 1);
      }

      timers.push(window.setTimeout(finish, TOTAL * 1000 + 1400));

      noteSettingDown();
      Track.event('letgo_start', { seconds: TOTAL });
      Sound.chime(392, 2.4, 0.08);

      // The words leave the page's memory now; what follows never needs them.
      input.value = '';
      update();
    }

    function finish() {
      running = false;
      clearTimers();
      if (after) after.hidden = false;
      prepareCard();
      Track.event('letgo_complete', { seconds: TOTAL });
    }

    function reset() {
      running = false;
      clearTimers();
      setStage(true);
      if (ritual) {
        ritual.classList.remove('is-shown');
        ritual.textContent = '';
      }
      if (after) after.hidden = true;
      if (done) done.hidden = true;
      if (linkBox) linkBox.hidden = true;
      if (wrapInput) wrapInput.hidden = false;
      $$('.release-feel').forEach(function (btn) {
        btn.classList.remove('is-on');
        btn.setAttribute('aria-pressed', 'false');
      });
      if (input) {
        input.value = '';
        try { input.focus({ preventScroll: true }); } catch (err) { input.focus(); }
      }
      update();
    }

    /* ---------- the card: a date, one line, and nothing of yours ---------- */

    function letterSpaced(c, text, x, y, track) {
      var widths = [];
      var i;
      var total = 0;
      for (i = 0; i < text.length; i++) {
        widths.push(c.measureText(text.charAt(i)).width);
        total += widths[i];
      }
      total += track * (text.length - 1);
      var left = x - total / 2;
      var align = c.textAlign;
      c.textAlign = 'left';
      for (i = 0; i < text.length; i++) {
        c.fillText(text.charAt(i), left, y);
        left += widths[i] + track;
      }
      c.textAlign = align;
    }

    function drawCard() {
      var W = 1080;
      var H = 1350;
      var c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      var g = c.getContext('2d');
      if (!g) return null;

      // Paper, then a warm light from above and a breath of sage below.
      var paper = g.createLinearGradient(0, 0, W * 0.35, H);
      paper.addColorStop(0, '#fdfaf3');
      paper.addColorStop(0.55, '#faf5ec');
      paper.addColorStop(1, '#f0ebdf');
      g.fillStyle = paper;
      g.fillRect(0, 0, W, H);

      var warm = g.createRadialGradient(W / 2, H * 0.30, 20, W / 2, H * 0.30, W * 0.72);
      warm.addColorStop(0, 'rgba(255, 246, 226, 0.95)');
      warm.addColorStop(1, 'rgba(255, 246, 226, 0)');
      g.fillStyle = warm;
      g.fillRect(0, 0, W, H);

      // A thin inner rule, like the edge of a card.
      g.strokeStyle = 'rgba(198, 142, 114, 0.20)';
      g.lineWidth = 2;
      g.strokeRect(44, 44, W - 88, H - 88);

      // Raked sand rings around the lantern.
      g.strokeStyle = 'rgba(198, 142, 114, 0.14)';
      g.lineWidth = 2;
      for (var r = 120; r < 470; r += 44) {
        g.beginPath();
        g.arc(W / 2, H * 0.315, r, 0, Math.PI * 2);
        g.stroke();
      }

      // The lantern itself: a soft light with a small paper body inside it.
      var glow = g.createRadialGradient(W / 2, H * 0.315, 4, W / 2, H * 0.315, 150);
      glow.addColorStop(0, 'rgba(255, 226, 170, 0.95)');
      glow.addColorStop(1, 'rgba(255, 226, 170, 0)');
      g.fillStyle = glow;
      g.beginPath();
      g.arc(W / 2, H * 0.315, 150, 0, Math.PI * 2);
      g.fill();

      var lw = 66;
      var lh = 92;
      var lx = W / 2 - lw / 2;
      var ly = H * 0.315 - lh / 2;
      g.fillStyle = 'rgba(255, 251, 240, 0.92)';
      g.strokeStyle = 'rgba(198, 142, 114, 0.35)';
      g.lineWidth = 2;
      g.beginPath();
      g.roundRect ? g.roundRect(lx, ly, lw, lh, [26]) : g.rect(lx, ly, lw, lh);
      g.fill();
      g.stroke();
      g.strokeStyle = 'rgba(198, 142, 114, 0.22)';
      g.beginPath();
      g.roundRect ? g.roundRect(lx + 8, ly + 8, lw - 16, lh - 16, [20]) : g.rect(lx + 8, ly + 8, lw - 16, lh - 16);
      g.stroke();
      g.fillStyle = 'rgba(246, 200, 130, 0.95)';
      g.beginPath();
      g.arc(W / 2, H * 0.315 + 2, 8, 0, Math.PI * 2);
      g.fill();

      // The words on the card are the site's, never the visitor's.
      g.textAlign = 'center';
      g.textBaseline = 'alphabetic';
      g.fillStyle = 'rgba(110, 109, 96, 0.85)';
      g.font = '600 22px "Nunito", "Pretendard", system-ui, sans-serif';
      letterSpaced(g, 'SIXTY QUIET SECONDS', W / 2, H * 0.545, 5);

      g.fillStyle = '#3e4238';
      g.font = '500 66px "Lora", Georgia, serif';
      g.fillText('I let something go.', W / 2, H * 0.625);

      g.fillStyle = 'rgba(110, 109, 96, 0.85)';
      g.font = '400 28px "Nunito", "Pretendard", system-ui, sans-serif';
      g.fillText('Kumbi · Mind Sanctuary', W / 2, H * 0.685);

      // The date, in a stamp pressed a little crooked.
      g.save();
      g.translate(W / 2, H * 0.805);
      g.rotate(-4 * Math.PI / 180);
      g.strokeStyle = 'rgba(198, 142, 114, 0.55)';
      g.lineWidth = 3;
      g.beginPath();
      g.arc(0, 0, 104, 0, Math.PI * 2);
      g.stroke();
      g.strokeStyle = 'rgba(198, 142, 114, 0.30)';
      g.lineWidth = 1;
      g.beginPath();
      g.arc(0, 0, 94, 0, Math.PI * 2);
      g.stroke();

      g.fillStyle = 'rgba(155, 153, 140, 0.95)';
      g.font = '600 18px "Nunito", "Pretendard", system-ui, sans-serif';
      letterSpaced(g, 'LET GO', 0, -52, 4);
      g.fillStyle = 'rgba(123, 91, 70, 0.92)';
      g.font = '500 34px "Lora", Georgia, serif';
      g.fillText(prettyToday().replace(' ' + new Date().getFullYear(), ''), 0, 4);
      g.fillStyle = 'rgba(155, 153, 140, 0.95)';
      g.font = '600 20px "Nunito", "Pretendard", system-ui, sans-serif';
      letterSpaced(g, String(new Date().getFullYear()), 0, 48, 3);
      g.restore();

      g.fillStyle = 'rgba(155, 153, 140, 0.8)';
      g.font = '400 20px "Nunito", "Pretendard", system-ui, sans-serif';
      g.fillText('kumbimind.com/let-it-go', W / 2, H - 84);

      return c;
    }

    function prepareCard() {
      cardBlob = null;
      cardFile = null;
      cardUrl = '';
      if (shareBtn) shareBtn.hidden = !(navigator.share && window.File && navigator.canShare);

      var canvas;
      try { canvas = drawCard(); } catch (err) { canvas = null; }
      if (done) done.hidden = false;
      if (!canvas) {
        if (cardImg) cardImg.hidden = true;
        if (shareBtn) shareBtn.hidden = true;
        return;
      }

      if (cardImg) {
        try {
          cardUrl = canvas.toDataURL('image/png');
          cardImg.src = cardUrl;
          cardImg.hidden = false;
        } catch (err2) {
          cardImg.hidden = true;
        }
      }
      if (!canvas.toBlob) return;
      canvas.toBlob(function (blob) {
        if (!blob) return;
        cardBlob = blob;
        try {
          cardFile = new File([blob], 'kumbi-let-go-' + isoToday() + '.png', { type: 'image/png' });
        } catch (err3) {
          cardFile = null;
        }
        if (shareBtn && (!navigator.canShare || !cardFile || !navigator.canShare({ files: [cardFile] }))) {
          shareBtn.hidden = true;
        }
      }, 'image/png');
    }

    function note(text) {
      if (doneNote) doneNote.textContent = text;
    }

    function saveCard() {
      if (!cardBlob && !cardUrl) {
        note('The card could not be drawn on this device, but the minute still happened.');
        return;
      }
      if (cardBlob) {
        var url = URL.createObjectURL(cardBlob);
        Save.download(url, 'let-go');
        Track.event('letgo_card', { action: 'save' });
        note('The card is on its way to your downloads.');
        return;
      }
      Save.download(cardUrl, 'let-go');
      Track.event('letgo_card', { action: 'save' });
      note('The card is on its way to your downloads.');
    }

    function shareCard() {
      if (!cardFile) { saveCard(); return; }
      var payload = {
        files: [cardFile],
        title: 'Kumbi · Mind Sanctuary',
        text: 'I took sixty seconds to let something go.'
      };
      if (navigator.canShare && !navigator.canShare({ files: [cardFile] })) {
        saveCard();
        return;
      }
      navigator.share(payload).then(function () {
        Track.event('letgo_card', { action: 'share' });
        note('Thank you for passing the minute on.');
      }).catch(function (err) {
        if (err && err.name === 'AbortError') return;
        note('Sharing is not open here, so the card is saved instead.');
        saveCard();
      });
    }

    function copyLink() {
      var link = 'https://kumbimind.com/let-it-go/';
      // The address is shown either way, so the button still helps where a
      // clipboard is not open to a page (the mini-app, or a phone that says no).
      if (linkBox) linkBox.hidden = false;
      function ok() {
        Track.event('letgo_card', { action: 'copy' });
        note('The link is copied. It opens this minute, not what you wrote.');
      }
      function show() {
        note('Press and hold the address to copy it.');
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(link).then(ok, attempt);
        return;
      }
      attempt();

      function attempt() {
        var box = document.createElement('textarea');
        box.value = link;
        box.setAttribute('readonly', 'readonly');
        box.style.position = 'fixed';
        box.style.left = '-9999px';
        document.body.appendChild(box);
        box.select();
        var copied = false;
        try { copied = document.execCommand('copy'); } catch (err) { copied = false; }
        if (box.parentNode) box.parentNode.removeChild(box);
        if (copied) ok(); else show();
      }
    }

    function chooseFeeling(btn) {
      var feel = btn.getAttribute('data-feel') || '';
      $$('.release-feel').forEach(function (other) {
        var on = other === btn;
        other.classList.toggle('is-on', on);
        other.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      Track.event('letgo_checkin', { feeling: feel });
      Sound.chime(feel === 'lighter' ? 659.25 : 523.25, 1.4, 0.03);
      // The answer is only counted. A heavy answer gets one gentle line back.
      note(feel === 'heavier' ? 'Thank you for saying so. Be gentle with yourself today.' : '');
    }

    function init() {
      input = $('#releaseInput');
      if (!input) return;
      button = $('#releaseBtn');
      counter = $('#releaseCount');
      stage = $('#releaseStage');
      empty = $('#releaseEmpty');
      message = $('#releaseMessage');
      wrapInput = $('#releaseInputWrap');
      activity = $('#releaseActivity');
      ritual = $('#releaseRitual');
      after = $('#releaseAfter');
      done = $('#releaseDone');
      cardImg = $('#releaseCardImg');
      doneNote = $('#releaseDoneNote');
      shareBtn = $('#releaseShare');
      linkBox = $('#releaseDoneLink');

      input.addEventListener('input', update);
      input.addEventListener('keydown', function (ev) {
        if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
          ev.preventDefault();
          begin();
        }
      });
      if (button) button.addEventListener('click', begin);

      $$('.release-feel').forEach(function (btn) {
        btn.addEventListener('click', function () { chooseFeeling(btn); });
      });

      var share = $('#releaseShare');
      if (share) share.addEventListener('click', shareCard);
      var save = $('#releaseSave');
      if (save) save.addEventListener('click', saveCard);
      var copy = $('#releaseCopy');
      if (copy) copy.addEventListener('click', copyLink);
      var again = $('#releaseAgain');
      if (again) again.addEventListener('click', reset);

      update();
    }

    function leave() {
      // Leaving in the middle of the minute puts the page back where it was;
      // nothing of what was written is kept by that either.
      if (running) reset();
    }

    return { init: init, enter: function () {}, leave: leave };
  })();

  /* ---------------------------------------------------------
     Breathe — a few rhythms to choose from
     The first one is the gentle 4 · 4 · 6 this place started with.
     --------------------------------------------------------- */
  var Breath = (function () {
    var PATTERNS = [
      {
        id: 'easy', name: 'Easy', label: '4 · 4 · 6',
        note: 'The gentle rhythm this place started with.',
        phases: [
          { key: 'in', label: 'Breathe in', seconds: 4, scale: 1, ring: 0 },
          { key: 'hold', label: 'Hold softly', seconds: 4, scale: 1, ring: 0 },
          { key: 'out', label: 'Breathe out', seconds: 6, scale: 0.62, ring: 100 }
        ]
      },
      {
        id: 'box', name: 'Box', label: '4 · 4 · 4 · 4',
        note: 'A slow square: in, hold, out, hold.',
        phases: [
          { key: 'in', label: 'Breathe in', seconds: 4, scale: 1, ring: 0 },
          { key: 'hold', label: 'Hold softly', seconds: 4, scale: 1, ring: 0 },
          { key: 'out', label: 'Breathe out', seconds: 4, scale: 0.62, ring: 100 },
          { key: 'hold', label: 'Rest a moment', seconds: 4, scale: 0.62, ring: 100 }
        ]
      },
      {
        id: 'four-seven-eight', name: 'Unwind', label: '4 · 7 · 8',
        note: 'A longer hold, then a long, slow breath out.',
        phases: [
          { key: 'in', label: 'Breathe in', seconds: 4, scale: 1, ring: 0 },
          { key: 'hold', label: 'Hold softly', seconds: 7, scale: 1, ring: 0 },
          { key: 'out', label: 'Breathe out', seconds: 8, scale: 0.62, ring: 100 }
        ]
      },
      {
        id: 'gentle', name: 'Gentle', label: '4 · 6',
        note: 'No holding at all — just in, and out a little longer.',
        phases: [
          { key: 'in', label: 'Breathe in', seconds: 4, scale: 1, ring: 0 },
          { key: 'out', label: 'Breathe out', seconds: 6, scale: 0.62, ring: 100 }
        ]
      },
      {
        id: 'coherent', name: 'Coherent', label: '5.5 · 5.5',
        note: 'Even in and out, around five and a half seconds each.',
        phases: [
          { key: 'in', label: 'Breathe in', seconds: 5.5, scale: 1, ring: 0 },
          { key: 'out', label: 'Breathe out', seconds: 5.5, scale: 0.62, ring: 100 }
        ]
      }
    ];
    var KEY = 'kumbi.breath.pattern';
    var pattern = PATTERNS[0];
    var circle = null;
    var phaseEl = null;
    var cycleEl = null;
    var startBtn = null;
    var stopBtn = null;
    var ringEl = null;
    var subEl = null;
    var noteEl = null;
    var rowEl = null;
    var timer = null;
    var step = 0;
    var cycles = 0;
    var running = false;
    var completedOnce = false;

    function find(id) {
      for (var i = 0; i < PATTERNS.length; i++) {
        if (PATTERNS[i].id === id) return PATTERNS[i];
      }
      return null;
    }

    function roundSeconds() {
      var total = 0;
      for (var i = 0; i < pattern.phases.length; i++) total += pattern.phases[i].seconds;
      return Math.round(total);
    }

    function buildPatterns() {
      if (!rowEl) return;
      rowEl.innerHTML = '';
      PATTERNS.forEach(function (p) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pattern-chip' + (p.id === pattern.id ? ' is-on' : '');
        btn.setAttribute('data-pattern', p.id);
        btn.setAttribute('aria-pressed', p.id === pattern.id ? 'true' : 'false');
        var name = document.createElement('span');
        name.className = 'pattern-chip__name';
        name.textContent = p.name;
        btn.appendChild(name);
        btn.appendChild(document.createTextNode(p.label));
        btn.addEventListener('click', function () { choose(p.id); });
        rowEl.appendChild(btn);
      });
    }

    function resetRing() {
      if (!ringEl) return;
      ringEl.style.transitionDuration = '0.4s';
      ringEl.style.strokeDashoffset = '100';
    }

    function paintPattern() {
      if (rowEl) {
        $$('.pattern-chip', rowEl).forEach(function (btn) {
          var on = btn.getAttribute('data-pattern') === pattern.id;
          btn.classList.toggle('is-on', on);
          btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
      }
      setText(subEl, pattern.label);
      setText(noteEl, pattern.note + ' One round is about ' + roundSeconds() + ' seconds.');
      resetRing();
    }

    function setPhase(phase) {
      if (circle) {
        circle.style.transitionDuration = phase.seconds + 's';
        circle.style.transform = 'scale(' + phase.scale + ')';
      }
      if (ringEl) {
        ringEl.style.transitionDuration = phase.seconds + 's';
        ringEl.style.strokeDashoffset = String(phase.ring);
      }
      setText(phaseEl, phase.label);
      if (phaseEl) phaseEl.setAttribute('aria-live', 'polite');
      Sound.breathPhase(phase.key, phase.seconds);
    }

    function scheduleNext() {
      var phase = pattern.phases[step];
      timer = window.setTimeout(function () {
        step = (step + 1) % pattern.phases.length;
        if (step === 0) {
          cycles += 1;
          setText(cycleEl, 'Round ' + cycles + '.');
          if (!completedOnce) {
            completedOnce = true;
            Track.event('activity_complete', { activity: 'breath', rhythm: pattern.id });
          }
        }
        setPhase(pattern.phases[step]);
        scheduleNext();
      }, phase.seconds * 1000);
    }

    function stopTimer() {
      if (timer) {
        window.clearTimeout(timer);
        timer = null;
      }
    }

    function start() {
      stopTimer();
      step = 0;
      cycles = 1;
      running = true;
      completedOnce = false;
      setText(cycleEl, 'Round 1.');
      if (startBtn) startBtn.hidden = true;
      if (stopBtn) stopBtn.hidden = false;
      Sound.breathStart();
      setPhase(pattern.phases[0]);
      scheduleNext();
    }

    function stop() {
      stopTimer();
      running = false;
      Sound.breathStop();
      setText(phaseEl, 'Slowly, gently');
      if (circle) {
        circle.style.transitionDuration = '0.8s';
        circle.style.transform = 'scale(0.72)';
      }
      resetRing();
      if (startBtn) startBtn.hidden = false;
      if (stopBtn) stopBtn.hidden = true;
      setText(cycleEl, '');
    }

    function choose(id) {
      var next = find(id);
      if (!next || next.id === pattern.id) return;
      var wasRunning = running;
      stop();
      pattern = next;
      try { window.localStorage.setItem(KEY, pattern.id); } catch (err) { /* ignore */ }
      paintPattern();
      Sound.chime(523.25, 0.7, 0.028);
      Track.event('breath_pattern_select', { pattern: next.id });
      if (wasRunning) start();
    }

    function init() {
      circle = $('#breathCircle');
      phaseEl = $('#breathPhase');
      cycleEl = $('#breathCycle');
      startBtn = $('#breathStart');
      stopBtn = $('#breathStop');
      ringEl = $('#breathRing');
      subEl = $('#breathSub');
      noteEl = $('#breathPatternNote');
      rowEl = $('#breathPatterns');

      var saved = null;
      try { saved = window.localStorage.getItem(KEY); } catch (err) { saved = null; }
      var stored = saved ? find(saved) : null;
      if (stored) pattern = stored;

      buildPatterns();
      paintPattern();

      if (startBtn) startBtn.addEventListener('click', start);
      if (stopBtn) stopBtn.addEventListener('click', stop);
    }

    function enter() {
      stop();
    }

    function leave() {
      stop();
    }

    return { init: init, enter: enter, leave: leave };
  })();

  /* ---------------------------------------------------------
     Sand Garden
     --------------------------------------------------------- */
  var Sand = (function () {
    var canvas = null;
    var ctx = null;
    var base = null;
    var bctx = null;
    var w = 0;
    var h = 0;
    var dpr = 1;
    var active = false;
    var tool = 'rake';
    var stones = [];
    var drawing = false;
    var lastPt = null;
    var dragStone = null;
    var statusEl = null;
    var rakeBtn = null;
    var stoneBtn = null;
    var hasSand = false;
    var MAX_STONES = 12;

    var STONE_COLORS = [
      { light: '#d9d3c5', base: '#b9b3a4', dark: '#948d7d' },
      { light: '#d0d3c7', base: '#aeb3a5', dark: '#8a8f82' },
      { light: '#dacfc1', base: '#b8a998', dark: '#93847a' },
      { light: '#d4d7d9', base: '#aab0b5', dark: '#878e94' },
      { light: '#ddd4c1', base: '#bfb097', dark: '#9a8b73' }
    ];

    function size(force) {
      if (!canvas) return;
      var rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      if (!force && ctx && Math.abs(rect.width - w) < 1 && Math.abs(rect.height - h) < 1) {
        return;
      }
      var m = fitCanvas(canvas);
      w = m.w;
      h = m.h;
      dpr = m.dpr;
      ctx = m.ctx;

      // Keep whatever was raked if the window is only changing shape.
      // The old bitmap is copied out first, because resizing the canvas below
      // clears it.
      var prevBase = null;
      var prevW = 0;
      var prevH = 0;
      if (base && hasSand && base.width) {
        prevW = base.width;
        prevH = base.height;
        prevBase = document.createElement('canvas');
        prevBase.width = prevW;
        prevBase.height = prevH;
        try { prevBase.getContext('2d').drawImage(base, 0, 0); } catch (err) { prevBase = null; }
      }

      if (!base) base = document.createElement('canvas');
      base.width = canvas.width;
      base.height = canvas.height;
      bctx = base.getContext('2d');
      bctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      if (prevBase) {
        try {
          bctx.drawImage(prevBase, 0, 0, prevW, prevH, 0, 0, w, h);
        } catch (err) {
          paintSand();
        }
      } else {
        paintSand();
      }
      render();
    }

    function paintSand() {
      if (!bctx) return;
      hasSand = true;
      bctx.clearRect(0, 0, w, h);
      var g = bctx.createLinearGradient(0, 0, w * 0.25, h);
      g.addColorStop(0, '#f4e7ce');
      g.addColorStop(0.5, '#eeddbf');
      g.addColorStop(1, '#e5d0ac');
      bctx.fillStyle = g;
      bctx.fillRect(0, 0, w, h);

      var dots = Math.round((w * h) / (Calm.on() ? 620 : 320));
      for (var i = 0; i < dots; i++) {
        var alpha = Math.random() * 0.05 + 0.012;
        bctx.fillStyle = Math.random() < 0.5
          ? 'rgba(255,255,255,' + alpha.toFixed(3) + ')'
          : 'rgba(150,120,85,' + alpha.toFixed(3) + ')';
        bctx.fillRect(Math.random() * w, Math.random() * h, 1.4, 1.4);
      }

      var v = bctx.createRadialGradient(w * 0.25, h * 0.1, 8, w * 0.25, h * 0.1, Math.max(w, h) * 0.95);
      v.addColorStop(0, 'rgba(255,255,255,0.24)');
      v.addColorStop(1, 'rgba(255,255,255,0)');
      bctx.fillStyle = v;
      bctx.fillRect(0, 0, w, h);

      render();
    }

    function render() {
      if (!ctx) return;
      ctx.clearRect(0, 0, w, h);
      if (base) ctx.drawImage(base, 0, 0, w, h);
      for (var i = 0; i < stones.length; i++) drawStone(stones[i]);
    }

    function stoneOutline(stone) {
      var n = 20;
      ctx.beginPath();
      for (var i = 0; i <= n; i++) {
        var a = (i / n) * Math.PI * 2;
        var wob = 1 + 0.07 * Math.sin(a * 3 + stone.seed) + 0.04 * Math.cos(a * 5 - stone.seed * 1.7);
        var px = Math.cos(a) * stone.rx * wob;
        var py = Math.sin(a) * stone.ry * wob;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    }

    function drawStone(stone) {
      ctx.save();
      ctx.translate(stone.x, stone.y);
      ctx.rotate(stone.rot);

      ctx.beginPath();
      ctx.ellipse(3, stone.ry * 0.58, stone.rx * 0.92, stone.ry * 0.4, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(130,105,75,0.15)';
      ctx.fill();

      stoneOutline(stone);
      var grd = ctx.createRadialGradient(-stone.rx * 0.35, -stone.ry * 0.45, 2, 0, 0, stone.rx * 1.3);
      grd.addColorStop(0, stone.light);
      grd.addColorStop(0.55, stone.base);
      grd.addColorStop(1, stone.dark);
      ctx.fillStyle = grd;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.26)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.beginPath();
      ctx.ellipse(-stone.rx * 0.28, -stone.ry * 0.4, stone.rx * 0.32, stone.ry * 0.22, -0.4, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.28)';
      ctx.fill();

      ctx.restore();
    }

    function createStone(x, y) {
      var scale = clamp(w / 700, 0.68, 1.15);
      var rx = rand(21, 33) * scale;
      var ry = rx * rand(0.55, 0.78);
      var colors = STONE_COLORS[Math.floor(Math.random() * STONE_COLORS.length)];
      return {
        x: clamp(x, rx + 4, w - rx - 4),
        y: clamp(y, ry + 4, h - ry - 4),
        rx: rx,
        ry: ry,
        rot: rand(-0.2, 0.2),
        seed: rand(0, 10),
        light: colors.light,
        base: colors.base,
        dark: colors.dark
      };
    }

    function setTool(next) {
      tool = next;
      if (rakeBtn) {
        rakeBtn.classList.toggle('is-active', next === 'rake');
        rakeBtn.setAttribute('aria-pressed', next === 'rake' ? 'true' : 'false');
      }
      if (stoneBtn) {
        stoneBtn.classList.toggle('is-active', next === 'stone');
        stoneBtn.setAttribute('aria-pressed', next === 'stone' ? 'true' : 'false');
      }
      if (canvas) canvas.style.cursor = next === 'stone' ? 'pointer' : 'crosshair';
      setText(statusEl, next === 'stone'
        ? 'Tap where you’d like to set a pebble. A stone already placed can be dragged to move it.'
        : 'Draw the rake slowly through the sand.');
    }

    function rakeSegment(x0, y0, x1, y1, speed) {
      if (!bctx) return;
      var dx = x1 - x0;
      var dy = y1 - y0;
      var len = Math.sqrt(dx * dx + dy * dy);
      if (len < 0.4) return;
      var ang = Math.atan2(dy, dx);
      var nx = Math.cos(ang + Math.PI / 2);
      var ny = Math.sin(ang + Math.PI / 2);
      // A slow fingertip presses the rake deeper than a quick one, which
      // leaves a finer, lighter line behind it.
      var press = clamp(1.2 - (speed || 0) / 52, 0.3, 1);
      var spread = 9 * (0.7 + press * 0.36);
      var offsets = [-1, -0.52, 0, 0.52, 1];
      bctx.lineCap = 'round';
      for (var i = 0; i < offsets.length; i++) {
        var ox = nx * offsets[i] * spread;
        var oy = ny * offsets[i] * spread;
        var edge = Math.abs(offsets[i]) === 1 ? 1 : 0.62;
        bctx.beginPath();
        bctx.moveTo(x0 + ox, y0 + oy);
        bctx.lineTo(x1 + ox, y1 + oy);
        bctx.strokeStyle = 'rgba(118, 92, 62, ' + (0.125 * press * edge).toFixed(3) + ')';
        bctx.lineWidth = (2.1 + 1.6 * press) * (edge === 1 ? 1 : 0.85);
        bctx.stroke();

        bctx.beginPath();
        bctx.moveTo(x0 + ox + 0.6, y0 + oy + 1.4);
        bctx.lineTo(x1 + ox + 0.6, y1 + oy + 1.4);
        bctx.strokeStyle = 'rgba(255, 250, 238, ' + (0.46 * press * edge).toFixed(3) + ')';
        bctx.lineWidth = 1.4;
        bctx.stroke();
      }
      // A few grains lift to the side of the rake.
      if (press > 0.5 && Math.random() < 0.4) {
        var side = Math.random() < 0.5 ? -1 : 1;
        var gx = x1 + nx * (spread + rand(1, 6)) * side;
        var gy = y1 + ny * (spread + rand(1, 6)) * side;
        bctx.fillStyle = 'rgba(150, 120, 85, 0.09)';
        bctx.fillRect(gx, gy, 1.4, 1.4);
      }
    }

    function onDown(ev) {
      if (!canvas) return;
      ev.preventDefault();
      var p = localPoint(canvas, ev);

      for (var i = stones.length - 1; i >= 0; i--) {
        var s = stones[i];
        if (distance(p.x, p.y, s.x, s.y) < Math.max(s.rx, s.ry) + 8) {
          dragStone = s;
          capture(ev);
          return;
        }
      }

      if (tool === 'stone') {
        if (stones.length >= MAX_STONES) {
          setText(statusEl, 'The garden is full. Drag a stone to move it, or clear the garden.');
          return;
        }
        stones.push(createStone(p.x, p.y));
        render();
        Sound.chime(rand(470, 560), 0.9, 0.045);
        setText(statusEl, 'A pebble is set. You can drag it with your fingertip too.');
        return;
      }

      drawing = true;
      lastPt = p;
      capture(ev);
    }

    function onMove(ev) {
      if (!canvas) return;
      var p = localPoint(canvas, ev);

      if (dragStone) {
        dragStone.x = clamp(p.x, dragStone.rx + 4, w - dragStone.rx - 4);
        dragStone.y = clamp(p.y, dragStone.ry + 4, h - dragStone.ry - 4);
        render();
        return;
      }

      if (!drawing || !lastPt) return;
      var moved = distance(lastPt.x, lastPt.y, p.x, p.y);
      if (moved < 0.6) return;
      rakeSegment(lastPt.x, lastPt.y, p.x, p.y, moved);
      lastPt = p;
      render();
    }

    function onUp() {
      drawing = false;
      lastPt = null;
      dragStone = null;
    }

    function reset() {
      stones = [];
      paintSand();
      setText(statusEl, 'The garden is freshly raked. Start again whenever you like.');
    }

    function init() {
      canvas = $('#sandCanvas');
      if (!canvas) return;
      statusEl = $('#sandStatus');
      rakeBtn = $('#sandToolRake');
      stoneBtn = $('#sandToolStone');

      canvas.addEventListener('pointerdown', onDown);
      canvas.addEventListener('pointermove', onMove);
      canvas.addEventListener('pointerup', onUp);
      canvas.addEventListener('pointercancel', onUp);
      canvas.addEventListener('pointerleave', onUp);

      if (rakeBtn) rakeBtn.addEventListener('click', function () { setTool('rake'); });
      if (stoneBtn) stoneBtn.addEventListener('click', function () { setTool('stone'); });

      var resetBtn = $('#sandReset');
      if (resetBtn) resetBtn.addEventListener('click', reset);

      var saveBtn = $('#sandSave');
      if (saveBtn) {
        saveBtn.addEventListener('click', function () {
          var ok = Save.fromCanvas(canvas, 'sand-garden', '#eeddbf');
          if (ok) Track.event('export_png', { activity: 'sand' });
          setText(statusEl, ok
            ? 'Saved as a picture — the rake lines and every pebble are in it.'
            : 'The picture could not be saved just now. Try once more.');
        });
      }

      window.addEventListener('resize', function () {
        if (!active) return;
        size(true);
      });
    }

    function enter() {
      active = true;
      size(false);
      render();
      setTool(tool);
    }

    function leave() {
      active = false;
      onUp();
    }

    return { init: init, enter: enter, leave: leave };
  })();

  /* ---------------------------------------------------------
     Rainy Window
     --------------------------------------------------------- */
  var Rain = (function () {
    var canvas = null;
    var ctx = null;
    var w = 0;
    var h = 0;
    var dpr = 1;
    var bg = null;
    var bgctx = null;
    var fog = null;
    var fctx = null;
    var drops = [];
    var beads = [];
    var active = false;
    var raf = null;
    var lastT = 0;
    var wiping = false;
    var lastPt = null;
    var statusEl = null;
    var resetBtn = null;
    var soundBtn = null;
    var rainOn = false;

    function size(force) {
      if (!canvas) return;
      var rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      if (!force && ctx && Math.abs(rect.width - w) < 1 && Math.abs(rect.height - h) < 1) {
        return;
      }
      var m = fitCanvas(canvas);
      w = m.w;
      h = m.h;
      dpr = m.dpr;
      ctx = m.ctx;

      if (!bg) bg = document.createElement('canvas');
      bg.width = canvas.width;
      bg.height = canvas.height;
      bgctx = bg.getContext('2d');
      bgctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      if (!fog) fog = document.createElement('canvas');
      fog.width = canvas.width;
      fog.height = canvas.height;
      fctx = fog.getContext('2d');
      fctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      buildScene();
      fillFog();
      buildDrops();
      buildBeads();
    }

    function buildScene() {
      if (!bgctx) return;
      var sky = bgctx.createLinearGradient(0, 0, 0, h);
      sky.addColorStop(0, '#1b2532');
      sky.addColorStop(0.42, '#2f3d4c');
      sky.addColorStop(0.72, '#5b6a75');
      sky.addColorStop(1, '#8b8176');
      bgctx.fillStyle = sky;
      bgctx.fillRect(0, 0, w, h);

      var glow = bgctx.createRadialGradient(w * 0.72, h * 0.78, 6, w * 0.72, h * 0.78, h * 0.75);
      glow.addColorStop(0, 'rgba(255, 196, 132, 0.22)');
      glow.addColorStop(1, 'rgba(255, 196, 132, 0)');
      bgctx.fillStyle = glow;
      bgctx.fillRect(0, 0, w, h);

      bgctx.fillStyle = 'rgba(16,22,30,0.55)';
      var x = -14;
      while (x < w + 30) {
        var bw = rand(38, 92);
        var bh = rand(h * 0.16, h * 0.38);
        bgctx.fillRect(x, h - bh - h * 0.05, bw, bh);
        x += bw + rand(5, 16);
      }

      for (var i = 0; i < 30; i++) {
        var lx = rand(0, w);
        var ly = rand(h * 0.6, h * 0.97);
        var lr = rand(1.6, 7);
        var lg = bgctx.createRadialGradient(lx, ly, 0, lx, ly, lr * 2.6);
        lg.addColorStop(0, 'rgba(255, 218, 156, 0.92)');
        lg.addColorStop(0.42, 'rgba(255, 190, 120, 0.24)');
        lg.addColorStop(1, 'rgba(255, 190, 120, 0)');
        bgctx.fillStyle = lg;
        bgctx.beginPath();
        bgctx.arc(lx, ly, lr * 2.6, 0, Math.PI * 2);
        bgctx.fill();
      }

      var frame = 'rgba(26,24,22,0.55)';
      bgctx.fillStyle = frame;
      if (w > 620) {
        bgctx.fillRect(w * 0.5 - 5, 0, 10, h);
        bgctx.fillRect(0, h * 0.44 - 5, w, 10);
      } else {
        bgctx.fillRect(w * 0.5 - 3.5, 0, 7, h);
      }

      bgctx.strokeStyle = 'rgba(20,20,20,0.35)';
      bgctx.lineWidth = 26;
      bgctx.strokeRect(0, 0, w, h);

      var sill = bgctx.createLinearGradient(0, h - 34, 0, h);
      sill.addColorStop(0, 'rgba(28,24,22,0)');
      sill.addColorStop(1, 'rgba(28,24,22,0.5)');
      bgctx.fillStyle = sill;
      bgctx.fillRect(0, h - 34, w, 34);
    }

    function fillFog() {
      if (!fctx) return;
      fctx.save();
      fctx.setTransform(1, 0, 0, 1, 0, 0);
      fctx.globalCompositeOperation = 'source-over';
      fctx.clearRect(0, 0, fog.width, fog.height);
      fctx.restore();

      var g = fctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, 'rgba(227, 233, 237, 0.88)');
      g.addColorStop(0.55, 'rgba(220, 228, 234, 0.8)');
      g.addColorStop(1, 'rgba(209, 219, 227, 0.72)');
      fctx.fillStyle = g;
      fctx.fillRect(0, 0, w, h);

      var n = Math.round((w * h) / 5200);
      for (var i = 0; i < n; i++) {
        fctx.beginPath();
        fctx.arc(Math.random() * w, Math.random() * h, rand(0.7, 2.4), 0, Math.PI * 2);
        fctx.fillStyle = 'rgba(255,255,255,' + rand(0.1, 0.3).toFixed(2) + ')';
        fctx.fill();
      }

      for (var j = 0; j < 16; j++) {
        var bx = Math.random() * w;
        var by = Math.random() * h;
        var br = rand(3, 7);
        var bgd = fctx.createRadialGradient(bx - br * 0.3, by - br * 0.4, 0, bx, by, br);
        bgd.addColorStop(0, 'rgba(255,255,255,0.42)');
        bgd.addColorStop(0.7, 'rgba(240,246,250,0.14)');
        bgd.addColorStop(1, 'rgba(230,238,244,0)');
        fctx.fillStyle = bgd;
        fctx.beginPath();
        fctx.arc(bx, by, br, 0, Math.PI * 2);
        fctx.fill();
      }
    }

    function wipeAt(x, y) {
      if (!fctx) return;
      var r = clamp(Math.min(w, h) * 0.075, 24, 52);
      fctx.save();
      fctx.globalCompositeOperation = 'destination-out';
      var g = fctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, 'rgba(0,0,0,1)');
      g.addColorStop(0.62, 'rgba(0,0,0,0.9)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      fctx.fillStyle = g;
      fctx.beginPath();
      fctx.arc(x, y, r, 0, Math.PI * 2);
      fctx.fill();
      fctx.restore();
    }

    function buildDrops() {
      var count = Math.round((w * h) / 7800);
      count = clamp(count, 24, 90);
      if (Calm.on()) count = Math.round(count * 0.6);
      drops = [];
      for (var i = 0; i < count; i++) {
        drops.push({
          x: rand(-40, w + 40),
          y: rand(-h, h),
          len: rand(9, 26),
          speed: rand(320, 720),
          drift: rand(30, 90),
          alpha: rand(0.08, 0.26),
          width: rand(0.7, 1.6)
        });
      }
    }

    function updateDrops(dt) {
      for (var i = 0; i < drops.length; i++) {
        var d = drops[i];
        d.y += d.speed * dt;
        d.x -= d.drift * dt;
        if (d.y > h + d.len || d.x < -50) {
          d.y = rand(-60, -10);
          d.x = rand(0, w + 60);
        }
      }
    }

    /* A few fat beads sit on the glass. Now and then one gathers enough
       weight to run, bending the view behind it as it goes. */
    function buildBeads() {
      var count = clamp(Math.round((w * h) / 42000), 4, Calm.on() ? 6 : 12);
      beads = [];
      for (var i = 0; i < count; i++) {
        beads.push({
          x: rand(12, Math.max(20, w - 12)),
          y: rand(24, Math.max(34, h - 60)),
          r: rand(1.3, 2.7),
          vy: 0,
          wob: rand(0, 6.28),
          wait: rand(0, 8)
        });
      }
    }

    function updateBeads(dt) {
      for (var i = 0; i < beads.length; i++) {
        var b = beads[i];
        if (b.vy < 1) {
          b.wait -= dt;
          if (b.wait <= 0) b.vy = rand(7, 24);
          continue;
        }
        b.vy += 55 * dt;
        b.y += b.vy * dt;
        b.x += Math.sin(b.wob + b.y * 0.045) * 9 * dt;
        if (b.y > h - 26 || b.x < 8 || b.x > w - 8) {
          b.x = rand(12, Math.max(20, w - 12));
          b.y = rand(18, Math.max(30, h * 0.32));
          b.vy = 0;
          b.wait = rand(2, 9);
          b.r = rand(1.3, 2.7);
        }
      }
    }

    function drawBeads() {
      if (!ctx) return;
      var sc = canvas.width / w;
      for (var i = 0; i < beads.length; i++) {
        var b = beads[i];
        var rr = b.r * 1.9;

        // The water bends a little of the view behind it, then catches light.
        ctx.save();
        ctx.beginPath();
        ctx.arc(b.x, b.y, rr, 0, Math.PI * 2);
        ctx.clip();
        if (bg) {
          var src = rr * 2.6;
          ctx.globalAlpha = 0.3;
          ctx.drawImage(
            bg,
            (b.x - src * 0.5) * sc, (b.y - src * 0.5) * sc, src * sc, src * sc,
            b.x - rr * 1.2, b.y - rr * 1.2, rr * 2.4, rr * 2.4
          );
          ctx.globalAlpha = 1;
        }
        var glow = ctx.createRadialGradient(b.x - rr * 0.3, b.y - rr * 0.35, 0, b.x, b.y, rr);
        glow.addColorStop(0, 'rgba(255,255,255,0.5)');
        glow.addColorStop(0.6, 'rgba(255,255,255,0.26)');
        glow.addColorStop(1, 'rgba(255,255,255,0.14)');
        ctx.fillStyle = glow;
        ctx.fillRect(b.x - rr, b.y - rr, rr * 2, rr * 2);
        ctx.restore();

        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.33)';
        ctx.lineWidth = 0.8;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(b.x - b.r * 0.3, b.y - b.r * 0.36, Math.max(0.6, b.r * 0.3), 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.8)';
        ctx.fill();
      }
    }

    function draw() {
      if (!ctx) return;
      ctx.clearRect(0, 0, w, h);
      if (bg) ctx.drawImage(bg, 0, 0, w, h);

      ctx.lineCap = 'round';
      for (var i = 0; i < drops.length; i++) {
        var d = drops[i];
        ctx.beginPath();
        ctx.moveTo(d.x, d.y);
        ctx.lineTo(d.x + d.drift * 0.02, d.y + d.len);
        ctx.strokeStyle = 'rgba(214, 230, 244, ' + d.alpha.toFixed(2) + ')';
        ctx.lineWidth = d.width;
        ctx.stroke();
      }

      if (fog) ctx.drawImage(fog, 0, 0, w, h);

      drawBeads();

      var vignette = ctx.createRadialGradient(w * 0.5, h * 0.5, Math.min(w, h) * 0.3, w * 0.5, h * 0.5, Math.max(w, h) * 0.78);
      vignette.addColorStop(0, 'rgba(20,26,34,0)');
      vignette.addColorStop(1, 'rgba(20,26,34,0.22)');
      ctx.fillStyle = vignette;
      ctx.fillRect(0, 0, w, h);
    }

    function frame(t) {
      if (!active) return;
      raf = window.requestAnimationFrame(frame);
      if (!lastT) lastT = t;
      var dt = Math.min((t - lastT) / 1000, 0.05);
      lastT = t;
      updateDrops(dt);
      updateBeads(dt);
      draw();
    }

    function startLoop() {
      if (raf) window.cancelAnimationFrame(raf);
      lastT = 0;
      raf = window.requestAnimationFrame(frame);
    }

    function stopLoop() {
      if (raf) window.cancelAnimationFrame(raf);
      raf = null;
    }

    function onDown(ev) {
      if (!canvas) return;
      ev.preventDefault();
      wiping = true;
      var p = localPoint(canvas, ev);
      lastPt = p;
      wipeAt(p.x, p.y);
      capture(ev);
      setText(statusEl, 'The view outside shows through wherever you wipe.');
    }

    function onMove(ev) {
      if (!wiping || !canvas) return;
      var p = localPoint(canvas, ev);
      if (lastPt) {
        var steps = Math.max(1, Math.ceil(distance(lastPt.x, lastPt.y, p.x, p.y) / 14));
        for (var i = 1; i <= steps; i++) {
          var t = i / steps;
          wipeAt(lastPt.x + (p.x - lastPt.x) * t, lastPt.y + (p.y - lastPt.y) * t);
        }
      } else {
        wipeAt(p.x, p.y);
      }
      lastPt = p;
    }

    function endWipe() {
      wiping = false;
      lastPt = null;
    }

    function updateSoundUI() {
      var on = Sound.isEnabled() && rainOn;
      if (soundBtn) soundBtn.textContent = on ? 'Rain sound off' : 'Rain sound on';
      if (!active) return;
      if (on) Sound.rainStart();
      else Sound.rainStop();
    }

    function init() {
      canvas = $('#rainCanvas');
      if (!canvas) return;
      statusEl = $('#rainStatus');
      resetBtn = $('#rainReset');
      soundBtn = $('#rainSoundBtn');

      onVisibility(function (visible) {
        if (!active) return;
        if (!visible) stopLoop();
        else if (!raf) startLoop();
      });

      canvas.addEventListener('pointerdown', onDown);
      canvas.addEventListener('pointermove', onMove);
      canvas.addEventListener('pointerup', endWipe);
      canvas.addEventListener('pointercancel', endWipe);
      canvas.addEventListener('pointerleave', endWipe);

      if (resetBtn) {
        resetBtn.addEventListener('click', function () {
          fillFog();
          setText(statusEl, 'The mist is back. Wipe it slowly.');
        });
      }

      if (soundBtn) {
        soundBtn.addEventListener('click', function () {
          // The rain keeps its own switch, so turning it off leaves the
          // rest of the sound (and the home music) as it is.
          if (rainOn) {
            rainOn = false;
          } else {
            rainOn = true;
            if (!Sound.isEnabled()) {
              Sound.setEnabled(true);
              setSoundUI(true);
            }
          }
          updateSoundUI();
        });
      }

      Sound.onChange(updateSoundUI);

      window.addEventListener('resize', function () {
        if (!active) return;
        size(true);
      });
    }

    function enter() {
      active = true;
      if (!Sound.isEnabled()) rainOn = false;
      size(false);
      draw();
      startLoop();
      updateSoundUI();
    }

    function leave() {
      active = false;
      stopLoop();
      endWipe();
      Sound.rainStop();
    }

    return { init: init, enter: enter, leave: leave };
  })();

  /* ---------------------------------------------------------
     Untangle
     --------------------------------------------------------- */
  var Untangle = (function () {
    var LEVELS = [
      { n: 5, edges: 6 },
      { n: 6, edges: 8 },
      { n: 7, edges: 10 },
      { n: 8, edges: 12 }
    ];
    var canvas = null;
    var ctx = null;
    var w = 0;
    var h = 0;
    var nodes = [];
    var edges = [];
    var level = 0;
    var solved = false;
    var dragging = null;
    var dragOffset = { x: 0, y: 0 };
    var hover = null;
    var active = false;
    var chip = null;
    var statusEl = null;
    var nextBtn = null;
    var built = false;
    var wobbleRaf = null;

    function intersectionPoint(p1, p2, p3, p4) {
      var x1 = p1.x, y1 = p1.y, x2 = p2.x, y2 = p2.y;
      var x3 = p3.x, y3 = p3.y, x4 = p4.x, y4 = p4.y;
      var den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
      if (Math.abs(den) < 0.00001) return { x: (x1 + x2 + x3 + x4) / 4, y: (y1 + y2 + y3 + y4) / 4 };
      var t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / den;
      return { x: x1 + t * (x2 - x1), y: y1 + t * (y2 - y1) };
    }

    function size(force) {
      if (!canvas) return;
      var rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      if (!force && ctx && Math.abs(rect.width - w) < 1 && Math.abs(rect.height - h) < 1) return;
      var m = fitCanvas(canvas);
      w = m.w;
      h = m.h;
      ctx = m.ctx;
      if (built) clampNodes();
    }

    function clampNodes() {
      for (var i = 0; i < nodes.length; i++) {
        nodes[i].x = clamp(nodes[i].x, nodes[i].r + 6, w - nodes[i].r - 6);
        nodes[i].y = clamp(nodes[i].y, nodes[i].r + 6, h - nodes[i].r - 6);
      }
      render();
    }

    function chordsCross(a, b, c, d) {
      var lo1 = Math.min(a, b);
      var hi1 = Math.max(a, b);
      var lo2 = Math.min(c, d);
      var hi2 = Math.max(c, d);
      return (lo1 < lo2 && lo2 < hi1 && hi1 < hi2) || (lo2 < lo1 && lo1 < hi2 && hi2 < hi1);
    }

    function canAddChord(list, cand) {
      for (var i = 0; i < list.length; i++) {
        var e = list[i];
        if (e[0] === cand[0] || e[0] === cand[1] || e[1] === cand[0] || e[1] === cand[1]) continue;
        if (chordsCross(e[0], e[1], cand[0], cand[1])) return false;
      }
      return true;
    }

    function buildLevel(index) {
      var spec = LEVELS[index % LEVELS.length];
      var n = spec.n;
      edges = [];
      for (var i = 0; i < n; i++) edges.push([i, (i + 1) % n]);

      var candidates = [];
      for (var a = 0; a < n; a++) {
        for (var b = a + 2; b < n; b++) {
          if (a === 0 && b === n - 1) continue;
          candidates.push([a, b]);
        }
      }
      shuffleArray(candidates);
      for (var c = 0; c < candidates.length && edges.length < spec.edges; c++) {
        if (canAddChord(edges, candidates[c])) edges.push(candidates[c]);
      }

      var tries = 0;
      do {
        nodes = [];
        var placed = false;
        for (var k = 0; k < n; k++) {
          placed = false;
          for (var attempt = 0; attempt < 260 && !placed; attempt++) {
            var pad = 44;
            var px = rand(pad, Math.max(pad + 10, w - pad));
            var py = rand(pad, Math.max(pad + 10, h - pad));
            var ok = true;
            var minDist = clamp(Math.min(w, h) * 0.19, 62, 104);
            for (var q = 0; q < nodes.length; q++) {
              if (distance(px, py, nodes[q].x, nodes[q].y) < minDist) {
                ok = false;
                break;
              }
            }
            if (ok) {
              nodes.push({ x: px, y: py, r: 17, phase: rand(0, 6.28), wob: 0 });
              placed = true;
            }
          }
          if (!placed) {
            nodes.push({ x: rand(40, Math.max(50, w - 40)), y: rand(40, Math.max(50, h - 40)), r: 17, phase: rand(0, 6.28), wob: 0 });
          }
        }
        tries++;
      } while (countCrossings().length === 0 && tries < 12);

      solved = false;
      if (nextBtn) nextBtn.hidden = true;
      render();
    }

    function segmentCross(p1, p2, p3, p4) {
      function orient(a, b, c) {
        return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      }
      var d1 = orient(p3, p4, p1);
      var d2 = orient(p3, p4, p2);
      var d3 = orient(p1, p2, p3);
      var d4 = orient(p1, p2, p4);
      return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
        ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
    }

    function countCrossings() {
      var list = [];
      for (var i = 0; i < edges.length; i++) {
        for (var j = i + 1; j < edges.length; j++) {
          var e1 = edges[i];
          var e2 = edges[j];
          if (e1[0] === e2[0] || e1[0] === e2[1] || e1[1] === e2[0] || e1[1] === e2[1]) continue;
          if (segmentCross(nodes[e1[0]], nodes[e1[1]], nodes[e2[0]], nodes[e2[1]])) {
            list.push([i, j]);
          }
        }
      }
      return list;
    }

    // A released dot springs back into place instead of stopping dead.
    function startWobble() {
      if (wobbleRaf) window.cancelAnimationFrame(wobbleRaf);
      var last = 0;
      function step(t) {
        if (!active || document.hidden) {
          wobbleRaf = null;
          return;
        }
        if (!last) last = t;
        var dt = Math.min((t - last) / 1000, 0.05);
        last = t;
        var alive = false;
        for (var i = 0; i < nodes.length; i++) {
          if (nodes[i].wob > 0.004) {
            nodes[i].wob = Math.max(0, nodes[i].wob - dt * 2.8);
            alive = true;
          } else {
            nodes[i].wob = 0;
          }
        }
        render();
        wobbleRaf = alive ? window.requestAnimationFrame(step) : null;
      }
      wobbleRaf = window.requestAnimationFrame(step);
    }

    // Where a dot is drawn while it is still settling after a drag.
    function nxy(n) {
      if (!n.wob) return { x: n.x, y: n.y };
      var t = n.wob;
      return {
        x: n.x + Math.sin(n.phase + t * 9) * t * 3,
        y: n.y + Math.cos(n.phase * 1.3 + t * 7) * t * 2.2
      };
    }

    function render() {
      if (!ctx) return;
      ctx.clearRect(0, 0, w, h);

      var bg = ctx.createLinearGradient(0, 0, 0, h);
      bg.addColorStop(0, '#fbf7f0');
      bg.addColorStop(1, '#f2ebdf');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      var glow = ctx.createRadialGradient(w * 0.5, h * 0.45, 10, w * 0.5, h * 0.45, Math.max(w, h) * 0.7);
      glow.addColorStop(0, 'rgba(255,255,255,0.55)');
      glow.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);

      var crossings = countCrossings();
      var marked = {};
      for (var c = 0; c < crossings.length; c++) {
        marked[crossings[c][0]] = true;
        marked[crossings[c][1]] = true;
      }

      ctx.lineCap = 'round';
      for (var i = 0; i < edges.length; i++) {
        var e = edges[i];
        var a = nodes[e[0]];
        var b = nodes[e[1]];
        if (!a || !b) continue;
        var pa = nxy(a);
        var pb = nxy(b);

        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.strokeStyle = 'rgba(150, 110, 92, 0.13)';
        ctx.lineWidth = 7;
        ctx.stroke();

        var thread = ctx.createLinearGradient(pa.x, pa.y, pb.x, pb.y);
        if (marked[i]) {
          thread.addColorStop(0, 'rgba(197, 124, 112, 0.95)');
          thread.addColorStop(1, 'rgba(179, 150, 190, 0.9)');
        } else {
          thread.addColorStop(0, 'rgba(198, 142, 114, 0.5)');
          thread.addColorStop(0.5, 'rgba(206, 156, 126, 0.9)');
          thread.addColorStop(1, 'rgba(190, 132, 112, 0.95)');
        }
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.strokeStyle = thread;
        ctx.lineWidth = 3;
        ctx.stroke();
      }

      for (var m = 0; m < crossings.length; m++) {
        var e1 = edges[crossings[m][0]];
        var e2 = edges[crossings[m][1]];
        if (!e1 || !e2) continue;
        var crossPoint = intersectionPoint(nodes[e1[0]], nodes[e1[1]], nodes[e2[0]], nodes[e2[1]]);
        ctx.beginPath();
        ctx.arc(crossPoint.x, crossPoint.y, 3.4, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(179, 165, 199, 0.9)';
        ctx.fill();
      }

      for (var k = 0; k < nodes.length; k++) {
        var n = nodes[k];
        var p = nxy(n);
        var isDrag = dragging === n;
        var isHover = hover === n;
        var r = n.r + (isDrag ? 3 : isHover ? 1.5 : 0);

        ctx.beginPath();
        ctx.arc(p.x + 1, p.y + 3, r, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(120, 100, 78, 0.12)';
        ctx.fill();

        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        var ng = ctx.createRadialGradient(p.x - r * 0.35, p.y - r * 0.4, 2, p.x, p.y, r);
        ng.addColorStop(0, '#fffdf8');
        ng.addColorStop(1, isDrag ? '#dfe8d5' : '#eef2e7');
        ctx.fillStyle = ng;
        ctx.fill();
        ctx.strokeStyle = isDrag ? 'rgba(107, 131, 96, 0.9)' : 'rgba(143, 163, 126, 0.75)';
        ctx.lineWidth = 1.6;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(143, 163, 126, 0.55)';
        ctx.fill();
      }

      setText(chip, crossings.length === 1 ? '1 crossing' : crossings.length + ' crossings');

      if (crossings.length === 0 && !solved && built) {
        solved = true;
        setText(statusEl, 'Every thread is lying smooth. That’s lovely.');
        if (nextBtn) nextBtn.hidden = false;
        Sound.chime(587.33, 2.6, 0.1);
        Track.event('activity_complete', { activity: 'untangle' });
      }
    }

    function findNode(x, y) {
      for (var i = nodes.length - 1; i >= 0; i--) {
        if (distance(x, y, nodes[i].x, nodes[i].y) <= nodes[i].r + 10) return nodes[i];
      }
      return null;
    }

    function onDown(ev) {
      if (!canvas) return;
      ev.preventDefault();
      var p = localPoint(canvas, ev);
      var node = findNode(p.x, p.y);
      if (!node) return;
      dragging = node;
      dragOffset.x = node.x - p.x;
      dragOffset.y = node.y - p.y;
      capture(ev);
      render();
    }

    function onMove(ev) {
      if (!canvas) return;
      var p = localPoint(canvas, ev);
      if (dragging) {
        dragging.x = clamp(p.x + dragOffset.x, dragging.r, w - dragging.r);
        dragging.y = clamp(p.y + dragOffset.y, dragging.r, h - dragging.r);
        render();
        return;
      }
      var node = findNode(p.x, p.y);
      if (node !== hover) {
        hover = node;
        canvas.style.cursor = node ? 'grab' : 'default';
        render();
      }
    }

    function onUp() {
      if (!dragging) return;
      dragging.wob = 1;
      dragging = null;
      render();
      startWobble();
    }

    function reset() {
      buildLevel(level);
      setText(statusEl, 'The threads are tangled again. Untangle them slowly.');
    }

    function next() {
      level += 1;
      buildLevel(level);
      setText(statusEl, 'A fresh tangle. Ease it open until nothing crosses.');
    }

    function init() {
      canvas = $('#untangleCanvas');
      if (!canvas) return;
      chip = $('#untangleChip');
      statusEl = $('#untangleStatus');
      nextBtn = $('#untangleNext');

      canvas.addEventListener('pointerdown', onDown);
      canvas.addEventListener('pointermove', onMove);
      canvas.addEventListener('pointerup', onUp);
      canvas.addEventListener('pointercancel', onUp);
      canvas.addEventListener('pointerleave', onUp);

      var resetBtn = $('#untangleReset');
      if (resetBtn) resetBtn.addEventListener('click', reset);
      if (nextBtn) nextBtn.addEventListener('click', next);

      window.addEventListener('resize', function () {
        if (!active) return;
        size(true);
      });
    }

    function enter() {
      active = true;
      size(false);
      if (!built) {
        buildLevel(0);
        built = true;
        render();
        setText(statusEl, 'Drag the dots until the threads no longer cross.');
      } else {
        clampNodes();
        render();
      }
    }

    function leave() {
      active = false;
      dragging = null;
      hover = null;
      if (wobbleRaf) {
        window.cancelAnimationFrame(wobbleRaf);
        wobbleRaf = null;
      }
      if (canvas) canvas.style.cursor = 'default';
    }

    return { init: init, enter: enter, leave: leave };
  })();

  /* ---------------------------------------------------------
     Stone Stacking
     --------------------------------------------------------- */
  var Stones = (function () {
    var canvas = null;
    var ctx = null;
    var w = 0;
    var h = 0;
    var active = false;
    var raf = null;
    var lastT = 0;
    var stack = [];
    var current = null;
    var state = 'aim';
    var count = 0;
    var goal = 7;
    var groundY = 0;
    var chip = null;
    var statusEl = null;
    var celebrated = false;
    var toppling = [];
    var capturing = false;

    var PALETTE = [
      { light: '#ddd6c7', base: '#bdb6a6', dark: '#958d7c' },
      { light: '#d3d6ca', base: '#b1b6a7', dark: '#8b9084' },
      { light: '#ddcfc0', base: '#bcaa98', dark: '#958578' },
      { light: '#d5d8da', base: '#adb3b8', dark: '#888f95' },
      { light: '#e0d7c3', base: '#c2b39a', dark: '#9c8d75' }
    ];

    function size(force) {
      if (!canvas) return;
      var rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      if (!force && ctx && Math.abs(rect.width - w) < 1 && Math.abs(rect.height - h) < 1) return;
      var m = fitCanvas(canvas);
      w = m.w;
      h = m.h;
      ctx = m.ctx;
      groundY = h - 26;
    }

    function newStone(x) {
      var scale = clamp(w / 660, 0.58, 1.15);
      var sw = rand(64, 108) * scale;
      var sh = sw * rand(0.32, 0.44);
      var colors = PALETTE[Math.floor(Math.random() * PALETTE.length)];
      return {
        x: clamp(x, sw / 2 + 8, w - sw / 2 - 8),
        y: 44,
        w: sw,
        h: sh,
        rot: rand(-0.05, 0.05),
        seed: rand(0, 10),
        color: colors,
        wob: 0,
        squash: 0,
        vy: 0,
        vy0: 0,
        targetY: 0
      };
    }

    function updateChip() {
      setText(chip, count === 1 ? '1 stone stacked' : count + ' stones stacked');
    }

    function restY(stone) {
      var y = groundY - stone.h / 2;
      for (var i = 0; i < stack.length; i++) {
        var s = stack[i];
        var overlap = Math.min(stone.x + stone.w / 2, s.x + s.w / 2) -
          Math.max(stone.x - stone.w / 2, s.x - s.w / 2);
        if (overlap > Math.min(stone.w, s.w) * 0.3) {
          var candidate = s.y - s.h / 2 - stone.h / 2 + 1;
          if (candidate < y) y = candidate;
        }
      }
      return y;
    }

    function drop() {
      if (state !== 'aim' || !current) return;
      current.targetY = restY(current);
      current.vy = 0;
      state = 'fall';
      Sound.chime(rand(330, 390), 0.6, 0.04);
    }

    function land(stone) {
      stone.y = stone.targetY;
      stone.wob = 1;
      stone.squash = 1;
      stack.push(stone);
      count += 1;
      updateChip();
      Sound.chime(rand(200, 260), 1.1, 0.07);

      var idx = stack.length - 1;
      var stable = true;
      if (idx > 0) {
        var below = stack[idx - 1];
        var overlap = Math.min(stone.x + stone.w / 2, below.x + below.w / 2) -
          Math.max(stone.x - stone.w / 2, below.x - below.w / 2);
        if (overlap < below.w * 0.2 || Math.abs(stone.x - below.x) > below.w * 0.42) {
          stable = false;
        }
      }

      if (!stable) {
        stack.pop();
        count -= 1;
        updateChip();
        stone.vy = -40;
        stone.vy0 = 0;
        stone.tx = stone.x < stack[idx - 1].x ? -1 : 1;
        stone.tilt = 0;
        toppling.push(stone);
        setText(statusEl, 'Oops, it wobbled a little, and that’s all right. Shall we try again?');
        Sound.chime(174.61, 1.2, 0.05);
        state = 'aim';
        current = newStone(stone.x);
        return;
      }

      state = 'aim';
      current = newStone(stone.x);

      if (count >= goal && !celebrated) {
        celebrated = true;
        setText(statusEl, 'Seven stones stacked. Take a breath, and add more if you like.');
        Sound.chime(783.99, 3, 0.09);
      } else if (count >= goal) {
        setText(statusEl, 'You’re stacking well. One more, slowly.');
      } else {
        setText(statusEl, 'Nice. Keep the middle lined up and you can go higher.');
      }
    }

    function update(dt) {
      if (state === 'fall' && current) {
        current.vy += 1500 * dt;
        current.y += current.vy * dt;
        if (current.y >= current.targetY) {
          var landed = current;
          land(landed);
        }
      }

      for (var i = 0; i < stack.length; i++) {
        if (stack[i].wob > 0) stack[i].wob = Math.max(0, stack[i].wob - dt * 2.2);
        if (stack[i].squash) stack[i].squash = Math.max(0, stack[i].squash - dt * 3.4);
      }

      for (var j = toppling.length - 1; j >= 0; j--) {
        var s = toppling[j];
        s.vy += 1500 * dt;
        s.y += s.vy * dt;
        s.x += s.tx * 120 * dt;
        s.tilt += dt * 2.2 * s.tx;
        if (s.y > h + 140) toppling.splice(j, 1);
      }
    }

    function stonePath(s, cx, cy, rw, rh, rot, wob) {
      var n = 22;
      ctx.beginPath();
      for (var i = 0; i <= n; i++) {
        var a = (i / n) * Math.PI * 2;
        var wobble = 1 + 0.035 * Math.sin(a * 3 + s.seed) + 0.02 * Math.cos(a * 5 - s.seed);
        var px = Math.cos(a) * rw * wobble;
        var py = Math.sin(a) * rh * wobble;
        var rx2 = px * Math.cos(rot) - py * Math.sin(rot);
        var ry2 = px * Math.sin(rot) + py * Math.cos(rot);
        if (i === 0) ctx.moveTo(cx + rx2, cy + ry2);
        else ctx.lineTo(cx + rx2, cy + ry2);
      }
      ctx.closePath();
      if (wob) { /* placeholder, keeps the signature steady */ }
    }

    function drawStoneShape(s, cx, cy, rw, rh, rot, wob) {
      // A stone presses down for a moment as it settles, then eases back.
      var sq = Calm.on() ? 0 : (s.squash || 0);
      var rw2 = rw * (1 + 0.04 * sq);
      var rh2 = rh * (1 - 0.075 * sq);

      ctx.save();
      ctx.beginPath();
      ctx.ellipse(cx + 3, cy + rh2 * 0.64, rw2 * 0.98, rh2 * 0.3, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(126, 104, 76, ' + (0.1 + 0.05 * sq).toFixed(3) + ')';
      ctx.fill();
      ctx.restore();

      stonePath(s, cx, cy, rw2, rh2, rot, wob);
      var g = ctx.createRadialGradient(cx - rw2 * 0.32, cy - rh2 * 0.42, 2, cx, cy, rw2 * 1.15);
      g.addColorStop(0, s.color.light);
      g.addColorStop(0.55, s.color.base);
      g.addColorStop(1, s.color.dark);
      ctx.fillStyle = g;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.24)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.beginPath();
      ctx.ellipse(cx - rw2 * 0.26, cy - rh2 * 0.34, rw2 * 0.3, rh2 * 0.18, -0.35, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.26)';
      ctx.fill();
    }

    function draw() {
      if (!ctx) return;
      ctx.clearRect(0, 0, w, h);

      var sky = ctx.createLinearGradient(0, 0, 0, h);
      sky.addColorStop(0, '#faf6ee');
      sky.addColorStop(0.7, '#f2ecdf');
      sky.addColorStop(1, '#e9dfcd');
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, w, h);

      var floor = ctx.createLinearGradient(0, groundY - 30, 0, h);
      floor.addColorStop(0, 'rgba(206, 188, 160, 0)');
      floor.addColorStop(1, 'rgba(196, 176, 146, 0.5)');
      ctx.fillStyle = floor;
      ctx.fillRect(0, groundY - 30, w, h - groundY + 30);

      ctx.beginPath();
      ctx.moveTo(0, groundY);
      ctx.lineTo(w, groundY);
      ctx.strokeStyle = 'rgba(150, 128, 98, 0.32)';
      ctx.lineWidth = 1;
      ctx.stroke();

      var now = (window.performance && performance.now) ? performance.now() : Date.now();
      for (var i = 0; i < stack.length; i++) {
        var s = stack[i];
        var wobbleRot = s.rot + Math.sin(now / 90 + i) * 0.025 * s.wob;
        drawStoneShape(s, s.x, s.y, s.w / 2, s.h / 2, wobbleRot, s.wob);
      }

      for (var j = 0; j < toppling.length; j++) {
        var t = toppling[j];
        drawStoneShape(t, t.x, t.y, t.w / 2, t.h / 2, t.tilt, 0);
      }

      if (!capturing && state === 'aim' && current) {
        var ty = restY(current);
        ctx.beginPath();
        ctx.ellipse(current.x, ty + current.h * 0.42, current.w * 0.42, 7, 0, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(126, 104, 76, 0.12)';
        ctx.fill();

        ctx.save();
        ctx.setLineDash([5, 7]);
        ctx.beginPath();
        ctx.moveTo(current.x, 60);
        ctx.lineTo(current.x, ty - current.h * 0.4);
        ctx.strokeStyle = 'rgba(150, 128, 98, 0.24)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();

        drawStoneShape(current, current.x, current.y, current.w / 2, current.h / 2, current.rot, 0);
      } else if (current && !capturing) {
        drawStoneShape(current, current.x, current.y, current.w / 2, current.h / 2, current.rot, 0);
      }
    }

    function tick(t) {
      if (!active) return;
      raf = window.requestAnimationFrame(tick);
      if (!lastT) lastT = t;
      var dt = Math.min((t - lastT) / 1000, 0.05);
      lastT = t;
      update(dt);
      draw();
    }

    function onDown(ev) {
      if (!canvas || state !== 'aim') return;
      ev.preventDefault();
      var p = localPoint(canvas, ev);
      if (current) current.x = clamp(p.x, current.w / 2 + 8, w - current.w / 2 - 8);
      capture(ev);
    }

    function onMove(ev) {
      if (!canvas || state !== 'aim' || !current) return;
      var p = localPoint(canvas, ev);
      current.x = clamp(p.x, current.w / 2 + 8, w - current.w / 2 - 8);
    }

    function onUp() {
      if (!canvas || state !== 'aim') return;
      drop();
    }

    function reset() {
      stack = [];
      toppling = [];
      count = 0;
      celebrated = false;
      state = 'aim';
      current = newStone(w / 2);
      updateChip();
      setText(statusEl, 'Move the stone left and right, then lift your finger to let it drop.');
    }

    function init() {
      canvas = $('#stonesCanvas');
      if (!canvas) return;
      chip = $('#stonesChip');
      statusEl = $('#stonesStatus');

      canvas.addEventListener('pointerdown', onDown);
      canvas.addEventListener('pointermove', onMove);
      canvas.addEventListener('pointerup', onUp);
      canvas.addEventListener('pointercancel', function () { /* on cancel, don’t drop the stone */ });

      var resetBtn = $('#stonesReset');
      if (resetBtn) resetBtn.addEventListener('click', reset);

      var saveBtn = $('#stonesSave');
      if (saveBtn) {
        saveBtn.addEventListener('click', function () {
          // The stone still in the air and its guiding line belong to the
          // play, not to the picture, so the picture is taken without them.
          capturing = true;
          draw();
          var ok = Save.fromCanvas(canvas, 'stone-stack', '#f6f0e4');
          if (ok) Track.event('export_png', { activity: 'stones' });
          capturing = false;
          draw();
          setText(statusEl, ok
            ? 'Saved as a picture. Your stack will be there whenever you want to look at it.'
            : 'The picture could not be saved just now. Try once more.');
        });
      }

      window.addEventListener('resize', function () {
        if (!active) return;
        var oldW = w;
        var oldH = h;
        size(true);
        if (!oldW || !oldH) return;
        // Keep the stack that was built instead of starting over.
        var kx = w / oldW;
        var ky = h / oldH;
        for (var i = 0; i < stack.length; i++) {
          stack[i].x *= kx;
          stack[i].y *= ky;
          stack[i].w *= kx;
          stack[i].h *= ky;
        }
        if (current) {
          current.x *= kx;
          current.y *= ky;
          current.w *= kx;
          current.h *= ky;
        }
        updateChip();
      });

      onVisibility(function (visible) {
        if (!active) return;
        if (!visible) {
          if (raf) window.cancelAnimationFrame(raf);
          raf = null;
        } else if (!raf) {
          lastT = 0;
          raf = window.requestAnimationFrame(tick);
        }
      });
    }

    function enter() {
      active = true;
      var first = !current;
      size(false);
      if (!w) return;
      if (first) {
        current = newStone(w / 2);
        updateChip();
      }
      if (raf) window.cancelAnimationFrame(raf);
      lastT = 0;
      raf = window.requestAnimationFrame(tick);
    }

    function leave() {
      active = false;
      if (raf) window.cancelAnimationFrame(raf);
      raf = null;
    }

    return { init: init, enter: enter, leave: leave };
  })();

  /* ---------------------------------------------------------
     Mandala Coloring
     --------------------------------------------------------- */
  var Mandala = (function () {
    var COLORS = [
      '#f2d2bb', '#efd9a8', '#dde6c3', '#cddfd2',
      '#c8dae3', '#d8cfe6', '#ecd0d8', '#cdb9a7', '#fffaf1'
    ];
    var svg = null;
    var paletteEl = null;
    var statusEl = null;
    var currentColor = COLORS[0];
    var total = 0;
    var symmetry = true;
    var symBtn = null;

    function el(name, attrs) {
      var node = document.createElementNS('http://www.w3.org/2000/svg', name);
      for (var key in attrs) {
        if (Object.prototype.hasOwnProperty.call(attrs, key)) {
          node.setAttribute(key, attrs[key]);
        }
      }
      return node;
    }

    function buildArt() {
      if (!svg) return;
      svg.innerHTML = '';
      total = 0;

      var backdrop = el('circle', {
        cx: 200, cy: 200, r: 192,
        fill: 'rgba(255,255,255,0.5)',
        'pointer-events': 'none'
      });
      svg.appendChild(backdrop);

      var guides = [
        { r: 88, w: 0.8 },
        { r: 122, w: 0.8 },
        { r: 158, w: 0.8 }
      ];
      for (var g = 0; g < guides.length; g++) {
        var ring = el('circle', {
          cx: 200, cy: 200, r: guides[g].r,
          fill: 'none',
          stroke: 'rgba(110,109,96,0.18)',
          'stroke-width': guides[g].w,
          'pointer-events': 'none'
        });
        svg.appendChild(ring);
      }

      function petalRing(radius, countPetals, rx, ry, offset) {
        for (var i = 0; i < countPetals; i++) {
          var angle = (360 / countPetals) * i + (offset || 0);
          var mirror = (countPetals - i) % countPetals;
          var petal = el('ellipse', {
            cx: 200,
            cy: 200 - radius,
            rx: rx,
            ry: ry,
            fill: 'rgba(255,255,255,0)',
            transform: 'rotate(' + angle.toFixed(2) + ' 200 200)',
            'data-sym': 'p' + radius + '-' + Math.min(i, mirror),
            'class': 'piece'
          });
          svg.appendChild(petal);
          total += 1;
        }
      }

      var center = el('circle', {
        cx: 200, cy: 200, r: 30,
        fill: 'rgba(255,255,255,0)', 'data-sym': 'c0', 'class': 'piece'
      });
      svg.appendChild(center);
      total += 1;

      var centerDot = el('circle', {
        cx: 200, cy: 200, r: 12,
        fill: 'rgba(255,255,255,0)', 'data-sym': 'c1', 'class': 'piece'
      });
      svg.appendChild(centerDot);
      total += 1;

      petalRing(62, 8, 23, 44, 0);
      petalRing(104, 8, 15, 30, 22.5);
      petalRing(140, 16, 11, 26, 0);

      for (var d = 0; d < 24; d++) {
        var da = (d / 24) * Math.PI * 2 - Math.PI / 2;
        var dot = el('circle', {
          cx: 200 + Math.cos(da) * 178,
          cy: 200 + Math.sin(da) * 178,
          r: 6,
          fill: 'rgba(255,255,255,0)',
          'data-sym': 'd' + Math.min(d, (24 - d) % 24),
          'class': 'piece'
        });
        svg.appendChild(dot);
        total += 1;
      }
    }

    function buildPalette() {
      if (!paletteEl) return;
      paletteEl.innerHTML = '';

      COLORS.forEach(function (color, index) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'swatch' + (index === 0 ? ' is-active' : '');
        btn.style.setProperty('--sw', color);
        btn.setAttribute('data-color', color);
        btn.setAttribute('aria-label', 'Color ' + (index + 1));
        btn.setAttribute('aria-pressed', index === 0 ? 'true' : 'false');
        btn.addEventListener('click', function () { setColor(color, btn); });
        paletteEl.appendChild(btn);
      });

      var eraser = document.createElement('button');
      eraser.type = 'button';
      eraser.className = 'swatch swatch--erase';
      eraser.setAttribute('data-color', 'erase');
      eraser.setAttribute('aria-label', 'Eraser');
      eraser.setAttribute('aria-pressed', 'false');
      eraser.addEventListener('click', function () { setColor('erase', eraser); });
      paletteEl.appendChild(eraser);
    }

    function setColor(color, btn) {
      currentColor = color;
      $$('.swatch', paletteEl).forEach(function (node) {
        node.classList.toggle('is-active', node === btn);
        node.setAttribute('aria-pressed', node === btn ? 'true' : 'false');
      });
      setText(statusEl, color === 'erase' ? 'Tap a piece to wipe its color away.' : 'Tap the pieces that call to you to fill them.');
    }

    function filledCount() {
      return $$('.piece.is-filled', svg).length;
    }

    function paintPiece(piece) {
      if (currentColor === 'erase') {
        piece.setAttribute('fill', 'rgba(255,255,255,0)');
        piece.classList.remove('is-filled');
      } else {
        piece.setAttribute('fill', currentColor);
        piece.classList.add('is-filled');
      }
      // A moment of softness, as if the color were soaking into paper.
      if (!motionOff()) {
        piece.classList.add('is-bleeding');
        window.setTimeout(function () { piece.classList.remove('is-bleeding'); }, 420);
      }
    }

    function onSvgClick(ev) {
      var piece = ev.target;
      if (!piece || !piece.classList || !piece.classList.contains('piece')) return;

      var group = symmetry ? piece.getAttribute('data-sym') : null;
      var targets = group ? $$('.piece[data-sym="' + group + '"]', svg) : [piece];
      for (var i = 0; i < targets.length; i++) paintPiece(targets[i]);

      Sound.chime(rand(620, 760), 0.7, 0.03);

      if (filledCount() === total) {
        setText(statusEl, 'The whole mandala is filled. Sit with it for a moment.');
        Sound.chime(698.46, 2.8, 0.08);
      }
    }

    function clearAll() {
      $$('.piece', svg).forEach(function (piece) {
        piece.setAttribute('fill', 'rgba(255,255,255,0)');
        piece.classList.remove('is-filled');
      });
      setText(statusEl, 'All the color is cleared. Fill it in again from the start.');
    }

    function init() {
      svg = $('#mandalaSvg');
      if (!svg) return;
      paletteEl = $('#mandalaPalette');
      statusEl = $('#mandalaStatus');

      buildArt();
      buildPalette();
      svg.addEventListener('click', onSvgClick);

      var clearBtn = $('#mandalaClear');
      if (clearBtn) clearBtn.addEventListener('click', clearAll);

      symBtn = $('#mandalaSym');
      if (symBtn) {
        symBtn.addEventListener('click', function () {
          symmetry = !symmetry;
          symBtn.setAttribute('aria-pressed', symmetry ? 'true' : 'false');
          symBtn.textContent = symmetry ? 'Paint both sides' : 'Paint one side';
          setText(statusEl, symmetry
            ? 'A tap will color the matching shape on the other side too.'
            : 'Each shape is colored on its own now.');
        });
      }

      var saveBtn = $('#mandalaSave');
      if (saveBtn) {
        saveBtn.addEventListener('click', function () {
          var ok = Save.fromSvg(svg, 'mandala', '#faf5ec');
          if (ok) Track.event('export_png', { activity: 'mandala' });
          setText(statusEl, ok
            ? 'Saved as a picture. Every color you chose is in it.'
            : 'The picture could not be saved just now. Try once more.');
        });
      }
    }

    return { init: init, enter: function () {}, leave: function () {} };
  })();

  /* ---------------------------------------------------------
     Sound Room — an ambient mixer
     Every layer is made here with Web Audio: filtered noise, a slow
     LFO or two, and a few soft crackles. No files, so nothing has to
     be downloaded and the phone's web view can play wherever a sound
     can be started at all.
     --------------------------------------------------------- */
  var SoundRoom = (function () {
    var LAYERS = [
      { id: 'rain', name: 'Rain', base: 0.52 },
      { id: 'wind', name: 'Wind', base: 0.44 },
      { id: 'fire', name: 'Fire', base: 0.4 },
      { id: 'crickets', name: 'Night crickets', base: 0.085 },
      { id: 'brown', name: 'Brown noise', base: 0.46 },
      { id: 'tone', name: 'Soft tone', base: 0.15 }
    ];
    var DEFAULTS = { rain: 40, wind: 22, fire: 0, crickets: 0, brown: 0, tone: 0 };
    var MASTER_KEY = 'kumbi.sound.master';
    var SLEEP_CHOICES = [0, 15, 30, 60];
    // Three rooms already made. A preset is only a set of levels, so it costs
    // nothing and the sliders stay the one place the mix lives.
    var PRESETS = [
      {
        id: 'rainy-study',
        name: 'Rainy Study',
        note: 'rain with a little wind, and brown noise underneath — the one for reading.',
        mix: { rain: 58, wind: 18, fire: 0, crickets: 0, brown: 36, tone: 0 }
      },
      {
        id: 'fireside-night',
        name: 'Fireside Night',
        note: 'a small fire, soft wind, and crickets at the edge of it.',
        mix: { rain: 14, wind: 26, fire: 56, crickets: 20, brown: 22, tone: 6 }
      },
      {
        id: 'deep-brown-rest',
        name: 'Deep Brown Rest',
        note: 'deep brown noise and a warm low hum, and almost nothing else.',
        mix: { rain: 6, wind: 10, fire: 0, crickets: 0, brown: 62, tone: 24 }
      }
    ];
    var MEANDER_KEY = 'kumbi.sound.meander';

    var values = {};
    var masterValue = 70;
    var built = false;
    var started = false;
    var active = false;
    var bus = null;
    var gains = {};
    var ctxRef = null;
    var crackleTimer = null;
    var popBuffer = null;
    var sleepMinutes = 0;
    var sleepEndsAt = 0;
    var sleepWatch = null;
    var sleepTimeout = null;
    var presetRow = null;
    var presetNote = null;
    var activePreset = null;
    var glide = null;
    var meanderOn = false;
    var meanderTimer = null;
    var meanderWalk = {};
    var meanderPhase = {};
    var touchedAt = {};
    var els = {};

    /* --- stored levels --- */

    function keyFor(id) { return 'kumbi.sound.' + id; }

    function readNum(key, fallback) {
      var raw;
      try { raw = window.localStorage.getItem(key); } catch (err) { return fallback; }
      if (raw === null || raw === '') return fallback;
      var n = Number(raw);
      if (!isFinite(n)) return fallback;
      return clamp(n, 0, 100);
    }

    function writeNum(key, n) {
      try { window.localStorage.setItem(key, String(Math.round(n))); } catch (err) { /* ignore */ }
    }

    function loadValues() {
      for (var i = 0; i < LAYERS.length; i++) {
        values[LAYERS[i].id] = readNum(keyFor(LAYERS[i].id), DEFAULTS[LAYERS[i].id]);
      }
      masterValue = readNum(MASTER_KEY, 70);
    }

    function levelFromPercent(percent, base) {
      var t = clamp(percent, 0, 100) / 100;
      return Math.pow(t, 1.6) * base;
    }

    function levelFor(id) {
      for (var i = 0; i < LAYERS.length; i++) {
        if (LAYERS[i].id === id) return levelFromPercent(values[id], LAYERS[i].base);
      }
      return 0;
    }

    /* --- the sounds themselves --- */

    function noiseBuffer(c, seconds, brown) {
      var len = Math.floor(c.sampleRate * seconds);
      var buffer = c.createBuffer(1, len, c.sampleRate);
      var data = buffer.getChannelData(0);
      var last = 0;
      for (var i = 0; i < len; i++) {
        var white = Math.random() * 2 - 1;
        if (brown) {
          last = (last + 0.02 * white) / 1.02;
          data[i] = last * 3.4;
        } else {
          data[i] = white * 0.55;
        }
      }
      return buffer;
    }

    function popBufferFor(c) {
      var len = Math.floor(c.sampleRate * 0.05);
      var buffer = c.createBuffer(1, len, c.sampleRate);
      var data = buffer.getChannelData(0);
      for (var i = 0; i < len; i++) {
        var t = i / len;
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, 3.4);
      }
      return buffer;
    }

    function looped(c, buffer) {
      var src = c.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      return src;
    }

    function filter(c, type, freq, q) {
      var f = c.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      if (q) f.Q.value = q;
      return f;
    }

    function voice(c, id) {
      var g = c.createGain();
      g.gain.value = 0.0001;
      g.connect(bus);
      gains[id] = g;
      return g;
    }

    function build() {
      var c = Sound.ctx();
      var master = Sound.bus();
      if (!c || !master || built) return false;
      built = true;
      ctxRef = c;
      popBuffer = popBufferFor(c);

      bus = c.createGain();
      bus.gain.value = Math.max(0.0001, levelFromPercent(masterValue, 1));
      bus.connect(master);

      var white = noiseBuffer(c, 4, false);
      var brown = noiseBuffer(c, 6, true);

      // Rain: white noise through a high pass and a soft top end.
      var rainGain = voice(c, 'rain');
      var rainSrc = looped(c, white);
      var rainHp = filter(c, 'highpass', 430, 0.6);
      var rainLp = filter(c, 'lowpass', 7800, 0.5);
      rainSrc.connect(rainHp);
      rainHp.connect(rainLp);
      rainLp.connect(rainGain);
      rainSrc.start();

      // Wind: low, wide noise whose filter opens and closes very slowly.
      var windGain = voice(c, 'wind');
      var windSrc = looped(c, white);
      var windLp = filter(c, 'lowpass', 560, 0.9);
      var windLfo = c.createOscillator();
      windLfo.type = 'sine';
      windLfo.frequency.value = 0.055;
      var windDepth = c.createGain();
      windDepth.gain.value = 240;
      windLfo.connect(windDepth);
      windDepth.connect(windLp.frequency);
      windLfo.start();
      var windBody = filter(c, 'highpass', 90, 0.6);
      windSrc.connect(windBody);
      windBody.connect(windLp);
      windLp.connect(windGain);
      windSrc.start();

      // Fire: a low rumble, with small crackles laid over it now and then.
      var fireGain = voice(c, 'fire');
      var fireSrc = looped(c, white);
      var fireLp = filter(c, 'lowpass', 880, 0.7);
      fireSrc.connect(fireLp);
      fireLp.connect(fireGain);
      fireSrc.start();

      // Night crickets: two high tones, pulsed quickly and swelled slowly.
      var cricketGain = voice(c, 'crickets');
      var cricketTone = c.createOscillator();
      cricketTone.type = 'sine';
      cricketTone.frequency.value = 4280;
      var cricketTone2 = c.createOscillator();
      cricketTone2.type = 'sine';
      cricketTone2.frequency.value = 5120;
      var cricketSecond = c.createGain();
      cricketSecond.gain.value = 0.42;
      var pulse = c.createGain();
      pulse.gain.value = 0.5;
      var pulseLfo = c.createOscillator();
      pulseLfo.type = 'sine';
      pulseLfo.frequency.value = 7.2;
      var pulseDepth = c.createGain();
      pulseDepth.gain.value = 0.46;
      pulseLfo.connect(pulseDepth);
      pulseDepth.connect(pulse.gain);
      pulseLfo.start();
      var swell = c.createGain();
      swell.gain.value = 0.5;
      var swellLfo = c.createOscillator();
      swellLfo.type = 'sine';
      swellLfo.frequency.value = 0.12;
      var swellDepth = c.createGain();
      swellDepth.gain.value = 0.42;
      swellLfo.connect(swellDepth);
      swellDepth.connect(swell.gain);
      swellLfo.start();
      var cricketSoft = filter(c, 'lowpass', 6400, 0.5);
      cricketTone.connect(pulse);
      cricketTone2.connect(cricketSecond);
      cricketSecond.connect(pulse);
      pulse.connect(swell);
      swell.connect(cricketSoft);
      cricketSoft.connect(cricketGain);
      cricketTone.start();
      cricketTone2.start();

      // Brown noise: the soft, deep one.
      var brownGain = voice(c, 'brown');
      var brownSrc = looped(c, brown);
      var brownLp = filter(c, 'lowpass', 300, 0.7);
      brownSrc.connect(brownLp);
      brownLp.connect(brownGain);
      brownSrc.start();

      // Soft tone: a warm two-note hum.
      var toneGain = voice(c, 'tone');
      var toneFilter = filter(c, 'lowpass', 820, 0.6);
      var toneA = c.createOscillator();
      toneA.type = 'sine';
      toneA.frequency.value = 174.0;
      var toneB = c.createOscillator();
      toneB.type = 'sine';
      toneB.frequency.value = 261.63;
      var toneBLevel = c.createGain();
      toneBLevel.gain.value = 0.45;
      toneA.connect(toneFilter);
      toneB.connect(toneBLevel);
      toneBLevel.connect(toneFilter);
      toneFilter.connect(toneGain);
      toneA.start();
      toneB.start();

      return true;
    }

    function applyAll() {
      if (!ctxRef) return;
      var t = ctxRef.currentTime;
      for (var i = 0; i < LAYERS.length; i++) {
        var id = LAYERS[i].id;
        if (gains[id]) gains[id].gain.setTargetAtTime(levelFor(id), t, 0.22);
      }
    }

    function scheduleCrackle() {
      if (crackleTimer) return;
      crackleTimer = window.setTimeout(crackle, rand(120, 420));
    }

    function crackle() {
      crackleTimer = null;
      if (!started || !ctxRef || !gains.fire) return;
      var v = values.fire;
      if (v > 1) {
        try {
          var c = ctxRef;
          var src = c.createBufferSource();
          src.buffer = popBuffer;
          var f = filter(c, 'bandpass', rand(950, 2700), 1.1);
          var g = c.createGain();
          g.gain.value = 0.14 * Math.pow(v / 100, 0.8);
          src.connect(f);
          f.connect(g);
          g.connect(gains.fire);
          src.start();
        } catch (err) { /* ignore a missed crackle */ }
      }
      crackleTimer = window.setTimeout(crackle, rand(90, 430));
    }

    function stopCrackle() {
      if (crackleTimer) {
        window.clearTimeout(crackleTimer);
        crackleTimer = null;
      }
    }

    /* --- starting and stopping --- */

    function ensureStarted() {
      if (started) return true;
      var c = Sound.ctx();
      if (!c) {
        if (els.startBtn) els.startBtn.hidden = true;
        if (els.beginNote) {
          els.beginNote.textContent = 'This browser cannot make these sounds, so the room may stay silent here. The home music still plays.';
        }
        return false;
      }
      if (!Sound.isEnabled()) {
        Sound.setEnabled(true);
        setSoundUI(true);
      }
      if (!build()) return false;
      started = true;
      Track.event('sound_start', { activity: 'sound' });
      bus.gain.cancelScheduledValues(c.currentTime);
      bus.gain.setValueAtTime(Math.max(bus.gain.value, 0.0001), c.currentTime);
      bus.gain.linearRampToValueAtTime(Math.max(0.0001, levelFromPercent(masterValue, 1)), c.currentTime + 1.2);
      applyAll();
      scheduleCrackle();
      if (els.begin) els.begin.hidden = true;
      // A room left meandering begins drifting again as soon as it sounds.
      startMeander();
      return true;
    }

    function stopRoom(fade) {
      window.clearTimeout(sleepTimeout);
      sleepTimeout = null;
      if (sleepWatch) {
        window.clearInterval(sleepWatch);
        sleepWatch = null;
      }
      sleepMinutes = 0;
      sleepEndsAt = 0;
      stopCrackle();
      if (meanderTimer) {
        window.clearInterval(meanderTimer);
        meanderTimer = null;
      }
      meanderWalk = {};
      meanderPhase = {};
      if (bus && ctxRef) {
        var t = ctxRef.currentTime;
        bus.gain.cancelScheduledValues(t);
        bus.gain.setValueAtTime(Math.max(bus.gain.value, 0.0001), t);
        bus.gain.linearRampToValueAtTime(0.0001, t + (fade === undefined ? 0.9 : fade));
      }
      started = false;
      Sound.setHomeHold(false);
      if (els.begin) els.begin.hidden = false;
      // A drifting level is not the listener's own: put the sliders back.
      if (meanderOn) restMeander();
      updateSleepUI();
    }

    /* --- the sleep timer --- */

    function setSleep(minutes) {
      var min = Number(minutes) || 0;
      window.clearTimeout(sleepTimeout);
      sleepTimeout = null;
      if (sleepWatch) {
        window.clearInterval(sleepWatch);
        sleepWatch = null;
      }
      sleepMinutes = min;

      if (!min) {
        sleepEndsAt = 0;
        if (started && bus && ctxRef) {
          var now = ctxRef.currentTime;
          bus.gain.cancelScheduledValues(now);
          bus.gain.setValueAtTime(Math.max(bus.gain.value, 0.0001), now);
          bus.gain.linearRampToValueAtTime(Math.max(0.0001, levelFromPercent(masterValue, 1)), now + 0.8);
        }
        updateSleepUI();
        return;
      }

      if (!ensureStarted()) {
        sleepMinutes = 0;
        updateSleepUI();
        return;
      }

      var c = ctxRef;
      var total = min * 60;
      var fade = Math.min(50, total * 0.3);
      var level = Math.max(0.0001, levelFromPercent(masterValue, 1));
      var t = c.currentTime;
      sleepEndsAt = Date.now() + total * 1000;
      bus.gain.cancelScheduledValues(t);
      bus.gain.setValueAtTime(Math.max(bus.gain.value, 0.0001), t);
      bus.gain.setValueAtTime(Math.max(bus.gain.value, 0.0001), t + (total - fade));
      bus.gain.linearRampToValueAtTime(0.0001, t + total);
      if (level <= 0) level = 0.0001;

      sleepTimeout = window.setTimeout(function () {
        sleepTimeout = null;
        stopRoom(0.2);
        if (els.sleepStatus) els.sleepStatus.textContent = 'The room has gone quiet. Sleep well.';
      }, total * 1000 + 300);

      sleepWatch = window.setInterval(paintSleepStatus, 1000);
      updateSleepUI();
    }

    function paintSleepStatus() {
      if (!els.sleepStatus) return;
      if (!sleepMinutes || !sleepEndsAt) {
        els.sleepStatus.textContent = '';
        return;
      }
      var left = Math.max(0, Math.round((sleepEndsAt - Date.now()) / 1000));
      var m = Math.floor(left / 60);
      var s = left % 60;
      els.sleepStatus.textContent = 'Fading out in ' + m + ':' + (s < 10 ? '0' + s : s) + '.';
    }

    function updateSleepUI() {
      if (!els.choices) return;
      $$('.sleep-option', els.choices).forEach(function (btn) {
        var on = Number(btn.getAttribute('data-min')) === sleepMinutes;
        btn.classList.toggle('is-on', on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      paintSleepStatus();
    }

    /* --- the screen's controls --- */

    function paintSlider(input, value) {
      if (!input) return;
      input.value = String(Math.round(value));
      input.style.setProperty('--fill', Math.round(value) + '%');
    }

    function setLayer(id, raw) {
      if (glide) stopGlide();
      if (activePreset) {
        activePreset = null;
        paintPresets();
      }
      touchedAt[id] = Date.now();
      setBase(id, raw);
      if (!started) ensureStarted();
    }

    // One layer's level, on the slider and in the sound, without starting the
    // room. The presets and Meander use this: the room stays silent until the
    // listener presses Begin listening, exactly as its note promises.
    function setBase(id, raw, smooth) {
      var v = clamp(Number(raw) || 0, 0, 100);
      values[id] = v;
      paintSlider($('#mix-' + id), v);
      setText($('#mixval-' + id), String(Math.round(v)));
      if (gains[id] && ctxRef) {
        gains[id].gain.setTargetAtTime(levelFor(id), ctxRef.currentTime, smooth === undefined ? 0.25 : smooth);
      }
    }

    function setMaster(raw) {
      masterValue = clamp(Number(raw) || 0, 0, 100);
      paintSlider(els.master, masterValue);
      setText(els.masterValue, String(Math.round(masterValue)));
      if (!started) ensureStarted();
      if (bus && ctxRef) {
        bus.gain.setTargetAtTime(Math.max(0.0001, levelFromPercent(masterValue, 1)), ctxRef.currentTime, 0.2);
      }
    }

    /* --- the rooms already made --- */

    function paintPresets() {
      if (!presetRow) return;
      $$('.preset-chip', presetRow).forEach(function (btn) {
        var on = btn.getAttribute('data-preset') === activePreset;
        btn.classList.toggle('is-on', on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    }

    function stopGlide() {
      if (!glide) return;
      if (glide.raf && window.cancelAnimationFrame) window.cancelAnimationFrame(glide.raf);
      glide = null;
    }

    // Sliders travel to the preset's levels rather than jumping, so a room can
    // be changed while it plays without a step in the sound.
    function glideTo(mix, ms) {
      stopGlide();
      var from = {};
      var target = {};
      var i;
      for (i = 0; i < LAYERS.length; i++) {
        var id = LAYERS[i].id;
        from[id] = values[id];
        target[id] = mix[id] === undefined ? from[id] : clamp(Number(mix[id]) || 0, 0, 100);
      }
      var duration = ms || 720;
      var noFrames = !window.requestAnimationFrame;
      if (noFrames || motionOff()) {
        for (i = 0; i < LAYERS.length; i++) setBase(LAYERS[i].id, target[LAYERS[i].id], 0.55);
        persistValues();
        return;
      }
      var startedAt = null;
      glide = { raf: 0 };
      var step = function (now) {
        if (!glide) return;
        if (startedAt === null) startedAt = now;
        var p = clamp((now - startedAt) / duration, 0, 1);
        var eased = 1 - Math.pow(1 - p, 3);
        for (var j = 0; j < LAYERS.length; j++) {
          var lid = LAYERS[j].id;
          setBase(lid, from[lid] + (target[lid] - from[lid]) * eased, 0.5);
        }
        if (p < 1) {
          glide.raf = window.requestAnimationFrame(step);
        } else {
          glide = null;
          persistValues();
        }
      };
      glide.raf = window.requestAnimationFrame(step);
    }

    function persistValues() {
      for (var i = 0; i < LAYERS.length; i++) writeNum(keyFor(LAYERS[i].id), values[LAYERS[i].id]);
    }

    function applyPreset(preset) {
      if (!preset) return;
      activePreset = preset.id;
      paintPresets();
      glideTo(preset.mix);
      if (presetNote) presetNote.textContent = preset.name + ' — ' + preset.note;
      Track.event('sound_preset_select', { preset: preset.id });
    }

    /* --- Meander: the levels drift a little on their own --- */

    // A slow random walk added to a slow sine, kept very shallow: enough that
    // the room never repeats itself exactly, never enough to notice a level
    // moving. A calmer setting drifts more gently still.
    function meanderDepth() {
      return motionOff() ? 0.07 : 0.15;
    }

    function meanderTick() {
      if (!meanderOn || !started || !ctxRef) return;
      var depth = meanderDepth();
      var now = Date.now();
      for (var i = 0; i < LAYERS.length; i++) {
        var layer = LAYERS[i];
        var id = layer.id;
        var base = values[id];
        // A layer the listener has set to silence stays silent.
        if (base <= 1) {
          if (gains[id]) gains[id].gain.setTargetAtTime(0, ctxRef.currentTime, 1.6);
          continue;
        }
        var walk = meanderWalk[id];
        if (walk === undefined) walk = Math.random() * 2 - 1;
        walk = clamp(walk * 0.86 + (Math.random() * 2 - 1) * 0.42, -1, 1);
        meanderWalk[id] = walk;
        var phase = meanderPhase[id];
        if (phase === undefined) phase = Math.random() * Math.PI * 2;
        phase += 0.16 + i * 0.013;
        meanderPhase[id] = phase;
        var drift = 0.55 * walk + 0.45 * Math.sin(phase);
        var shown = clamp(base * (1 + depth * drift), 0, 100);
        if (gains[id]) {
          gains[id].gain.setTargetAtTime(levelFromPercent(shown, layer.base), ctxRef.currentTime, 1.1);
        }
        // A hand on a slider always wins for a moment, so dragging one never
        // fights the drift.
        if (now - (touchedAt[id] || 0) > 1600) {
          paintSlider($('#mix-' + id), shown);
          setText($('#mixval-' + id), String(Math.round(shown)));
        }
      }
    }

    function startMeander() {
      if (!meanderOn || !started || meanderTimer) return;
      meanderTimer = window.setInterval(meanderTick, 900);
      meanderTick();
    }

    // The drift stops and every slider goes back to the level the listener set.
    function restMeander() {
      if (meanderTimer) {
        window.clearInterval(meanderTimer);
        meanderTimer = null;
      }
      meanderWalk = {};
      meanderPhase = {};
      for (var i = 0; i < LAYERS.length; i++) {
        var id = LAYERS[i].id;
        paintSlider($('#mix-' + id), values[id]);
        setText($('#mixval-' + id), String(Math.round(values[id])));
        if (gains[id] && ctxRef) {
          gains[id].gain.setTargetAtTime(levelFor(id), ctxRef.currentTime, 0.7);
        }
      }
    }

    function setMeander(next, remember) {
      meanderOn = !!next;
      if (els.meander) {
        els.meander.classList.toggle('is-on', meanderOn);
        els.meander.setAttribute('aria-pressed', meanderOn ? 'true' : 'false');
      }
      if (meanderOn) startMeander();
      else restMeander();
      if (remember) {
        try { window.localStorage.setItem(MEANDER_KEY, meanderOn ? 'on' : 'off'); } catch (err) { /* ignore */ }
      }
    }

    function buildUI() {
      if (!els.mixer) return;
      els.mixer.innerHTML = '';

      LAYERS.forEach(function (layer) {
        var row = document.createElement('div');
        row.className = 'mixer-row';
        row.innerHTML =
          '<div class="mixer-row__top">' +
          '<label class="mixer-row__name" for="mix-' + layer.id + '">' + layer.name + '</label>' +
          '<span class="mixer-row__value" id="mixval-' + layer.id + '">0</span>' +
          '</div>' +
          '<input class="mix-slider" id="mix-' + layer.id + '" type="range" min="0" max="100" step="1" value="0" aria-label="' + layer.name + ' volume">';
        els.mixer.appendChild(row);

        var input = row.querySelector('.mix-slider');
        paintSlider(input, values[layer.id]);
        setText(row.querySelector('.mixer-row__value'), String(Math.round(values[layer.id])));

        input.addEventListener('input', function () { setLayer(layer.id, input.value); });
        input.addEventListener('change', function () { writeNum(keyFor(layer.id), Number(input.value)); });
      });

      if (els.choices) {
        els.choices.innerHTML = '';
        SLEEP_CHOICES.forEach(function (min) {
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'sleep-option';
          btn.setAttribute('data-min', String(min));
          btn.setAttribute('aria-pressed', 'false');
          btn.textContent = min ? min + ' min' : 'Off';
          btn.addEventListener('click', function () {
            setSleep(min);
            Track.event('sound_timer_select', { minutes: min });
          });
          els.choices.appendChild(btn);
        });
      }

      if (els.master) {
        paintSlider(els.master, masterValue);
        setText(els.masterValue, String(Math.round(masterValue)));
        els.master.addEventListener('input', function () { setMaster(els.master.value); });
        els.master.addEventListener('change', function () { writeNum(MASTER_KEY, Number(els.master.value)); });
      }

      if (presetRow) {
        presetRow.innerHTML = '';
        PRESETS.forEach(function (preset) {
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'preset-chip';
          btn.setAttribute('data-preset', preset.id);
          btn.setAttribute('aria-pressed', 'false');
          btn.title = preset.name + ' — ' + preset.note;
          btn.textContent = preset.name;
          btn.addEventListener('click', function () { applyPreset(preset); });
          presetRow.appendChild(btn);
        });
        paintPresets();
      }

      updateSleepUI();
    }

    function init() {
      els.mixer = $('#mixer');
      els.master = $('#mixMaster');
      els.masterValue = $('#mixMasterValue');
      els.choices = $('#sleepOptions');
      els.sleepStatus = $('#sleepStatus');
      els.begin = $('#mixerBegin');
      els.beginNote = $('#mixerBeginNote');
      els.startBtn = $('#mixerStart');
      els.meander = $('#meanderToggle');
      presetRow = $('#soundPresetRow');
      presetNote = $('#soundPresetNote');
      if (!els.mixer) return;

      loadValues();
      buildUI();

      if (els.startBtn) {
        els.startBtn.addEventListener('click', function () { ensureStarted(); });
      }

      if (els.meander) {
        els.meander.addEventListener('click', function () {
          setMeander(!meanderOn, true);
          Track.event('sound_meander_toggle', { enabled: meanderOn ? 'on' : 'off' });
        });
      }
      var savedMeander = null;
      try { savedMeander = window.localStorage.getItem(MEANDER_KEY); } catch (err) { savedMeander = null; }
      setMeander(savedMeander === 'on', false);

      Sound.onChange(function (on) {
        if (on) return;
        if (sleepMinutes) setSleep(0);
      });
    }

    function enter() {
      active = true;
      if (!built) return;
      var c = Sound.ctx();
      if (started && c && c.state === 'suspended' && c.resume) {
        try { c.resume(); } catch (err) { /* ignore */ }
      }
    }

    function leave() {
      active = false;
      if (!started) return;
      // A room set to fade on its own keeps playing after the screen changes;
      // otherwise leaving quiets it so nothing competes with the home music.
      if (sleepMinutes > 0) {
        Sound.setHomeHold(true);
        return;
      }
      stopRoom();
    }

    return { init: init, enter: enter, leave: leave };
  })();

  /* ---------------------------------------------------------
     Choseong Cards — three Korean words a day

     Each day is dealt in trios of warm Korean words, shown at first only by
     the initial consonant of every syllable (초성). The trios come from the
     date itself, so everyone who opens the page on the same day in Seoul
     meets the same words in the same order, and an earlier day can be opened
     again by turning its date back into cards. When all three of a trio are
     turned over, another trio can be drawn: it walks on through the word pool
     without repeating a word, and only starts a new round once the pool is
     spent. Nothing is fetched, and nothing is stored but which trio this
     browser is on and an optional one-word check-in.
     --------------------------------------------------------- */
  var Choseong = (function () {
    // Two to four syllables, warm and ordinary: weather, small animals,
    // things in a kitchen, a path, a light. No slang, no brands, and no
    // word made by pushing two words together by hand.
    var WORDS = [
      { word: '이슬비', rom: 'i-seul-bi', en: 'drizzle', line: 'A light rain that barely makes a sound.' },
      { word: '보름달', rom: 'bo-reum-dal', en: 'full moon', line: 'The moon at its roundest, over the roof.' },
      { word: '햇살', rom: 'haet-sal', en: 'sunlight', line: 'Sunlight that falls warm and unhurried.' },
      { word: '가을밤', rom: 'ga-eul-bam', en: 'autumn night', line: 'A night in autumn, cool and clear.' },
      { word: '소나기', rom: 'so-na-gi', en: 'sudden shower', line: 'Rain that arrives all at once, then leaves.' },
      { word: '봄바람', rom: 'bom-ba-ram', en: 'spring breeze', line: 'The first breeze that does not feel cold.' },
      { word: '아침안개', rom: 'a-chim-an-gae', en: 'morning mist', line: 'Mist lying low before anyone is up.' },
      { word: '노을빛', rom: 'no-eul-bit', en: 'sunset glow', line: 'The red-gold light of a setting sun.' },
      { word: '별빛', rom: 'byeol-bit', en: 'starlight', line: 'Light that has come a long way to reach you.' },
      { word: '달빛', rom: 'dal-bit', en: 'moonlight', line: 'A quiet light to walk home by.' },
      { word: '첫눈', rom: 'cheot-nun', en: 'first snow', line: 'The first snow of the year, still falling.' },
      { word: '눈송이', rom: 'nun-song-i', en: 'snowflake', line: 'One flake, seen closely, on a sleeve.' },
      { word: '산들바람', rom: 'san-deul-ba-ram', en: 'gentle breeze', line: 'A breeze just strong enough to move a leaf.' },
      { word: '풀잎', rom: 'pul-ip', en: 'blade of grass', line: 'A single blade of grass, wet with dew.' },
      { word: '솔바람', rom: 'sol-ba-ram', en: 'wind in pines', line: 'Wind passing through a pine wood.' },
      { word: '물소리', rom: 'mul-so-ri', en: 'water sound', line: 'The sound of water going somewhere.' },
      { word: '빗소리', rom: 'bit-so-ri', en: 'rain sound', line: 'Rain on a window, at an easy volume.' },
      { word: '새소리', rom: 'sae-so-ri', en: 'birdsong', line: 'Birds at an hour when nothing else is loud.' },
      { word: '고양이', rom: 'go-yang-i', en: 'cat', line: 'A cat, asleep in the warmest spot in the room.' },
      { word: '강아지풀', rom: 'gang-a-ji-pul', en: 'foxtail grass', line: 'Foxtail grass nodding by the path.' },
      { word: '민들레', rom: 'min-deul-le', en: 'dandelion', line: 'A dandelion that has gone to seed.' },
      { word: '진달래', rom: 'jin-dal-rae', en: 'azalea', line: 'The pink of azaleas in early spring.' },
      { word: '목련꽃', rom: 'mok-ryeon-kkot', en: 'magnolia', line: 'A magnolia flower, open before its leaves.' },
      { word: '라일락', rom: 'ra-i-rak', en: 'lilac', line: 'Lilac, and the smell of a May evening.' },
      { word: '은하수', rom: 'eun-ha-su', en: 'Milky Way', line: 'The pale band of stars on a clear night.' },
      { word: '잔물결', rom: 'jan-mul-gyeol', en: 'small ripples', line: 'Ripples small enough to count.' },
      { word: '물안개', rom: 'mul-an-gae', en: 'mist on water', line: 'Mist sitting on the surface of a lake.' },
      { word: '오솔길', rom: 'o-sol-gil', en: 'narrow path', line: 'A narrow path that asks you to walk slowly.' },
      { word: '돌담길', rom: 'dol-dam-gil', en: 'wall-lined lane', line: 'A lane beside an old stone wall.' },
      { word: '기와집', rom: 'gi-wa-jip', en: 'tiled house', line: 'A house with a curved tiled roof.' },
      { word: '온돌방', rom: 'on-dol-bang', en: 'warm-floor room', line: 'A room warmed from the floor up.' },
      { word: '담요', rom: 'dam-yo', en: 'blanket', line: 'A blanket that is just the right weight.' },
      { word: '목도리', rom: 'mok-do-ri', en: 'scarf', line: 'A scarf wrapped twice against the cold.' },
      { word: '따뜻함', rom: 'tta-tteut-ham', en: 'warmth', line: 'The warmth left in a mug by your hand.' },
      { word: '포근함', rom: 'po-geun-ham', en: 'snugness', line: 'The feeling of being tucked in.' },
      { word: '고요함', rom: 'go-yo-ham', en: 'stillness', line: 'A stillness with nothing in it that needs you.' },
      { word: '아침밥', rom: 'a-chim-bap', en: 'breakfast', line: 'Rice in the morning, warm and plain.' },
      { word: '된장국', rom: 'doen-jang-guk', en: 'soybean soup', line: 'Soybean paste soup, still steaming.' },
      { word: '보리차', rom: 'bo-ri-cha', en: 'barley tea', line: 'Barley tea, cooled, in a glass jug.' },
      { word: '찻잔', rom: 'chat-jan', en: 'teacup', line: 'A teacup warming both hands.' },
      { word: '등불', rom: 'deung-bul', en: 'small lamp', line: 'One lamp left on in a dark room.' },
      { word: '촛불', rom: 'chot-bul', en: 'candlelight', line: 'Candlelight, moving a little when you breathe.' },
      { word: '모닥불', rom: 'mo-dak-bul', en: 'campfire', line: 'A small fire, and faces around it.' },
      { word: '수평선', rom: 'su-pyeong-seon', en: 'horizon', line: 'The line where the sea gives up being sea.' },
      { word: '파도소리', rom: 'pa-do-so-ri', en: 'wave sound', line: 'Waves arriving, and arriving.' },
      { word: '갈매기', rom: 'gal-mae-gi', en: 'seagull', line: 'A seagull going nowhere in particular.' },
      { word: '조약돌', rom: 'jo-yak-dol', en: 'pebble', line: 'A pebble worn smooth by water.' },
      { word: '자갈길', rom: 'ja-gal-gil', en: 'gravel path', line: 'Gravel underfoot, the sound of the walk.' },
      { word: '밤하늘', rom: 'bam-ha-neul', en: 'night sky', line: 'The sky you look up into by accident.' },
      { word: '초승달', rom: 'cho-seung-dal', en: 'crescent moon', line: 'A thin crescent, early in the evening.' },
      { word: '무지개', rom: 'mu-ji-gae', en: 'rainbow', line: 'A rainbow you did not expect to see.' },
      { word: '안개꽃', rom: 'an-gae-kkot', en: 'baby’s breath', line: 'Small white flowers among larger ones.' },
      { word: '낮잠', rom: 'nat-jam', en: 'afternoon nap', line: 'A nap that lasts exactly long enough.' },
      { word: '느티나무', rom: 'neu-ti-na-mu', en: 'zelkova tree', line: 'An old zelkova shading the whole yard.' },
      { word: '이끼', rom: 'i-kki', en: 'moss', line: 'Moss on a stone that has not moved.' }
    ];

    // The nineteen initial consonants of the Hangul syllable block, in order.
    var INITIALS = ['ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ',
      'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
    var FEELS = [
      { id: 'lighter', label: 'A little lighter' },
      { id: 'same', label: 'About the same' },
      { id: 'softer', label: 'Softer' }
    ];
    var DAYS_BACK = 7;
    var FEEL_KEY = 'kumbi.choseong.feel';
    // "day|trio|turned" — the trio this browser is on today and which of its
    // cards have been turned over, so a reload comes back where it left off.
    var TRIO_KEY = 'kumbi.choseong.trio';
    var MAX_TRIO = 120;
    var ORDINAL = ['one', 'two', 'three'];
    var WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    var MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
      'August', 'September', 'October', 'November', 'December'];
    var MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    var imul = Math.imul || function (a, b) {
      var ah = (a >>> 16) & 0xffff;
      var al = a & 0xffff;
      var bh = (b >>> 16) & 0xffff;
      var bl = b & 0xffff;
      return ((al * bl) + (((ah * bl + al * bh) << 16) >>> 0) | 0);
    };

    var list = null;
    var statusEl = null;
    var dayLabel = null;
    var todayBtn = null;
    var guessWrap = null;
    var guessInput = null;
    var feelBox = null;
    var feelChips = null;
    var pastRow = null;
    var nextWrap = null;
    var nextBtn = null;

    var currentKey = '';
    var onToday = true;
    var setIndex = 0;
    var picked = [];
    var revealed = [];
    var hintStage = [];
    var celebrated = false;

    function pad(n) { return n < 10 ? '0' + n : String(n); }

    function keyFromDate(d) {
      return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
    }

    // Korea keeps one time all year, so a fixed +9 hours is the Seoul clock.
    function kstNow(offsetDays) {
      return new Date(Date.now() + 9 * 3600000 + (offsetDays || 0) * 86400000);
    }

    function todayKey() { return keyFromDate(kstNow(0)); }

    function shiftKey(key, days) {
      var p = key.split('-');
      return keyFromDate(new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]) + days * 86400000));
    }

    function prettyDate(key) {
      var p = key.split('-');
      var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
      return WEEKDAY[d.getUTCDay()] + ', ' + (+p[2]) + ' ' + MONTH[+p[1] - 1] + ' ' + p[0];
    }

    function seedOf(text) {
      var h = 2166136261;
      for (var i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = imul(h, 16777619);
      }
      return h >>> 0;
    }

    // mulberry32: small, and the same sequence in every browser.
    function randomFrom(seed) {
      var a = seed >>> 0;
      return function () {
        a = (a + 0x6D2B79F5) >>> 0;
        var t = a;
        t = imul(t ^ (t >>> 15), t | 1);
        t ^= t + imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }

    // 초성, worked out from the syllable's place in the Hangul block:
    // one initial consonant for every 588 syllables, in the order above.
    function initialsOf(word) {
      var out = [];
      for (var i = 0; i < word.length; i++) {
        var code = word.charCodeAt(i);
        if (code >= 0xAC00 && code <= 0xD7A3) {
          out.push(INITIALS[Math.floor((code - 0xAC00) / 588)]);
        } else {
          out.push(word.charAt(i));
        }
      }
      return out;
    }

    function syllablesOf(word) {
      var n = 0;
      for (var i = 0; i < word.length; i++) {
        var c = word.charCodeAt(i);
        if (c >= 0xAC00 && c <= 0xD7A3) n += 1;
      }
      return n || word.length;
    }

    function shapeOf(word) {
      return initialsOf(word).join('') + syllablesOf(word);
    }

    // The day's trios, in order. The first one is the trio this page has
    // always shown — the date seeded, then the pool shuffled once. Each trio
    // after it walks on through the rest of that same shuffled pool, so no
    // word comes back before the pool is spent; then a new round is shuffled
    // from the same date, and the page goes round again. Every visitor of the
    // day meets the same words in the same order, so nothing has to be kept
    // to make it work.
    function setsFor(key, need) {
      var sets = [];
      var round = 0;
      while (sets.length < need && round < 60) {
        var seed = round === 0 ? 'choseong:' + key : 'choseong:' + key + ':r' + round;
        var rand = randomFrom(seedOf(seed));
        var pool = WORDS.slice();
        for (var i = pool.length - 1; i > 0; i--) {
          var j = Math.floor(rand() * (i + 1));
          var tmp = pool[i];
          pool[i] = pool[j];
          pool[j] = tmp;
        }
        var trio = [];
        var shapes = [];
        for (var k = 0; k < pool.length; k++) {
          // Two cards with the same letters and the same length would read as
          // one card twice, so the second of them waits for the next trio.
          var shape = shapeOf(pool[k].word);
          if (shapes.indexOf(shape) !== -1) continue;
          shapes.push(shape);
          trio.push(pool[k]);
          if (trio.length === 3) {
            sets.push(trio);
            trio = [];
            shapes = [];
            if (sets.length >= need) break;
          }
        }
        round += 1;
      }
      return sets;
    }

    function turnedMask() {
      var mask = 0;
      for (var i = 0; i < revealed.length; i++) {
        if (revealed[i]) mask |= (1 << i);
      }
      return mask;
    }

    function readTrio() {
      var raw = null;
      try { raw = window.localStorage.getItem(TRIO_KEY); } catch (err) { raw = null; }
      if (!raw) return null;
      var parts = raw.split('|');
      if (parts.length < 2 || !parts[0]) return null;
      var index = parseInt(parts[1], 10);
      var mask = parseInt(parts[2], 10);
      if (!(index >= 0)) index = 0;
      if (index > MAX_TRIO) index = MAX_TRIO;
      if (!(mask >= 0 && mask <= 7)) mask = 0;
      return { day: parts[0], index: index, mask: mask };
    }

    function saveTrio() {
      if (!onToday) return;
      try {
        window.localStorage.setItem(TRIO_KEY, currentKey + '|' + setIndex + '|' + turnedMask());
      } catch (err) { /* ignore */ }
    }

    function el(tag, className, text) {
      var node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined && text !== null) node.textContent = text;
      return node;
    }

    function cardEl(item, i) {
      var syllables = syllablesOf(item.word);
      var li = el('li', 'choseong-slot');

      var card = el('button', 'choseong-card');
      card.type = 'button';
      card.setAttribute('aria-pressed', 'false');
      card.setAttribute('aria-label', 'Card ' + ORDINAL[i] + ', ' + syllables +
        (syllables === 1 ? ' syllable' : ' syllables') + ', face down');

      var inner = el('span', 'choseong-card__inner');
      var front = el('span', 'choseong-card__face choseong-card__face--front');
      front.appendChild(el('span', 'choseong-card__count',
        'Card ' + ORDINAL[i] + ' · ' + syllables + (syllables === 1 ? ' syllable' : ' syllables')));
      var initials = el('span', 'choseong-card__initials', initialsOf(item.word).join(' '));
      initials.lang = 'ko';
      front.appendChild(initials);
      var hintLine = el('span', 'choseong-card__hint', 'Tap to turn it over');
      hintLine.setAttribute('aria-live', 'polite');
      front.appendChild(hintLine);

      var back = el('span', 'choseong-card__face choseong-card__face--back');
      var wordEl = el('span', 'choseong-card__word', item.word);
      wordEl.lang = 'ko';
      back.appendChild(wordEl);
      back.appendChild(el('span', 'choseong-card__rom', item.rom));
      back.appendChild(el('span', 'choseong-card__en', item.en));
      back.appendChild(el('span', 'choseong-card__line', item.line));

      inner.appendChild(front);
      inner.appendChild(back);
      card.appendChild(inner);
      card.addEventListener('click', function () {
        if (revealed[i]) {
          // A card that has been seen can be turned over again and again;
          // nothing about it changes.
          card.classList.toggle('is-showing');
          Sound.chime(523.25, 0.5, 0.02);
          return;
        }
        reveal(i, 'tap');
      });

      var tools = el('div', 'choseong-slot__tools');
      var hintBtn = el('button', 'ghost-btn small', 'Hint');
      hintBtn.type = 'button';
      hintBtn.setAttribute('data-tool', 'hint');
      hintBtn.setAttribute('aria-label', 'A hint for card ' + ORDINAL[i]);
      hintBtn.addEventListener('click', function () { hint(i); });
      var revealBtn = el('button', 'ghost-btn small', 'Reveal');
      revealBtn.type = 'button';
      revealBtn.setAttribute('data-tool', 'reveal');
      revealBtn.setAttribute('aria-label', 'Turn over card ' + ORDINAL[i]);
      revealBtn.addEventListener('click', function () { reveal(i, 'button'); });
      tools.appendChild(hintBtn);
      tools.appendChild(revealBtn);

      li.appendChild(card);
      li.appendChild(tools);
      return li;
    }

    function hintText(item, stage) {
      var romParts = item.rom.split('-');
      if (stage === 0) return 'It starts with ' + item.word.charAt(0) + ' — ' + romParts[0] + '.';
      if (stage === 1) return 'In English it begins with “' + item.en.charAt(0).toLowerCase() + '”.';
      return 'It ends with ' + item.word.charAt(item.word.length - 1) + ' — ' +
        romParts[romParts.length - 1] + '.';
    }

    function hint(i) {
      if (!list || revealed[i] || !picked[i]) return;
      var slot = list.children[i];
      if (!slot || hintStage[i] >= 3) return;
      var stage = hintStage[i];
      hintStage[i] = stage + 1;
      var lineEl = slot.querySelector('.choseong-card__hint');
      if (lineEl) {
        setText(lineEl, hintText(picked[i], stage));
        lineEl.classList.add('is-on');
      }
      var hintBtn = slot.querySelector('[data-tool="hint"]');
      if (hintBtn) {
        if (hintStage[i] >= 3) {
          hintBtn.textContent = 'No more hints';
          hintBtn.disabled = true;
        } else {
          hintBtn.textContent = 'One more hint';
        }
      }
      Sound.chime(587.33, 0.9, 0.03);
      Track.event('choseong_hint', { position: i + 1, stage: hintStage[i] });
    }

    // The look of a card that has been turned over, without the sound and the
    // event: a card turned by a tap and one found again after a reload are the
    // same card, and the page should not sing twice for it.
    function paintTurned(i) {
      if (!list || !picked[i]) return;
      var slot = list.children[i];
      if (!slot) return;
      var card = slot.querySelector('.choseong-card');
      if (card) {
        card.classList.add('is-flipped');
        card.classList.add('is-showing');
        card.setAttribute('aria-pressed', 'true');
        card.setAttribute('aria-label', 'Card ' + ORDINAL[i] + ', ' + picked[i].word + ' — ' +
          picked[i].rom + ', ' + picked[i].en + '. ' + picked[i].line);
      }
      var revealBtn = slot.querySelector('[data-tool="reveal"]');
      if (revealBtn) {
        revealBtn.textContent = 'Turned over';
        revealBtn.disabled = true;
      }
      var hintBtn = slot.querySelector('[data-tool="hint"]');
      if (hintBtn) {
        hintBtn.textContent = 'Seen';
        hintBtn.disabled = true;
      }
    }

    function reveal(i, source) {
      if (!list || revealed[i] || !picked[i]) return;
      revealed[i] = true;
      paintTurned(i);
      Sound.chime(659.25, 1.8, 0.055);
      Track.event('choseong_reveal', { position: i + 1, source: source || 'tap' });
      saveTrio();
      checkAll();
    }

    function checkAll(quiet) {
      for (var i = 0; i < picked.length; i++) {
        if (!revealed[i]) return;
      }
      if (feelBox) {
        feelBox.hidden = false;
        paintFeels();
      }
      // Another trio is offered only for today: an earlier day keeps the one
      // trio it was dealt, so the last seven days stay what they were.
      if (nextWrap) nextWrap.hidden = !onToday;
      if (celebrated) return;
      celebrated = true;
      setText(statusEl, 'That’s all three of this trio. Another three are here whenever you would like them.');
      if (!quiet) window.setTimeout(function () { Sound.chime(783.99, 3, 0.07); }, 420);
    }

    function drawNext() {
      if (!onToday) return;
      // A page left open past midnight would otherwise deal from yesterday.
      if (currentKey !== todayKey()) {
        render(todayKey());
        return;
      }
      setIndex = Math.min(setIndex + 1, MAX_TRIO);
      buildSet(0);
      saveTrio();
      Sound.chime(587.33, 1.4, 0.045);
      Track.event('choseong_next_set', { trio: setIndex + 1 });
      if (list && list.scrollIntoView) {
        try {
          list.scrollIntoView({ block: 'start', behavior: reduceMotion ? 'auto' : 'smooth' });
        } catch (err) { list.scrollIntoView(); }
      }
    }

    function readFeel() {
      var raw = null;
      try { raw = window.localStorage.getItem(FEEL_KEY); } catch (err) { raw = null; }
      if (!raw) return { day: '', feel: '' };
      var at = raw.indexOf('|');
      if (at === -1) return { day: '', feel: raw };
      return { day: raw.slice(0, at), feel: raw.slice(at + 1) };
    }

    function paintFeels() {
      if (!feelChips) return;
      var saved = readFeel();
      var on = saved.day === currentKey ? saved.feel : '';
      $$('.choseong-feel__chip', feelChips).forEach(function (chip) {
        var pressed = chip.getAttribute('data-feel') === on;
        chip.classList.toggle('is-on', pressed);
        chip.setAttribute('aria-pressed', pressed ? 'true' : 'false');
      });
    }

    function chooseFeel(id) {
      try { window.localStorage.setItem(FEEL_KEY, currentKey + '|' + id); } catch (err) { /* ignore */ }
      paintFeels();
      Sound.chime(659.25, 1.2, 0.04);
      Track.event('choseong_feel', { feeling: id });
    }

    function checkGuess() {
      if (!guessInput) return;
      var guess = (guessInput.value || '').replace(/\s+/g, '');
      if (!guess) {
        setText(statusEl, 'A word, if you would like to try one — or simply turn a card over.');
        return;
      }
      for (var i = 0; i < picked.length; i++) {
        if (picked[i].word !== guess) continue;
        if (revealed[i]) {
          setText(statusEl, picked[i].word + ' — you have already turned that one over. Lovely.');
          return;
        }
        reveal(i, 'guess');
        setText(statusEl, picked[i].word + ' — that’s it. ' + picked[i].rom + ' · ' + picked[i].en + '. Well found.');
        Sound.chime(783.99, 2.4, 0.075);
        Track.event('choseong_guess_correct', { position: i + 1 });
        guessInput.value = '';
        return;
      }
      setText(statusEl, 'Not quite — and nothing is lost by it. A hint is there, or turn the card over whenever you like.');
      Sound.chime(523.25, 0.6, 0.02);
    }

    function paintPast() {
      if (!pastRow) return;
      pastRow.innerHTML = '';
      var today = todayKey();
      for (var i = 1; i <= DAYS_BACK; i++) {
        var key = shiftKey(today, -i);
        var p = key.split('-');
        var chip = el('button', 'choseong-past__chip',
          i === 1 ? 'Yesterday' : MONTH_SHORT[+p[1] - 1] + ' ' + (+p[2]));
        chip.type = 'button';
        chip.setAttribute('data-day', key);
        chip.setAttribute('aria-label', prettyDate(key));
        chip.setAttribute('aria-pressed', key === currentKey ? 'true' : 'false');
        if (key === currentKey) chip.classList.add('is-on');
        chip.addEventListener('click', function (ev) {
          render(ev.currentTarget.getAttribute('data-day'));
        });
        pastRow.appendChild(chip);
      }
    }

    // Deals the trio the day is on into the page. mask brings back the cards
    // that were already turned over when the page was left.
    function buildSet(mask) {
      var sets = setsFor(currentKey, setIndex + 1);
      if (!sets.length) return;
      if (setIndex >= sets.length) setIndex = sets.length - 1;
      picked = sets[setIndex];
      revealed = [];
      hintStage = [];
      celebrated = false;
      for (var i = 0; i < picked.length; i++) {
        revealed.push(false);
        hintStage.push(0);
      }
      if (list) {
        list.innerHTML = '';
        for (var j = 0; j < picked.length; j++) list.appendChild(cardEl(picked[j], j));
      }
      if (nextWrap) nextWrap.hidden = true;
      setText(statusEl, '');
      if (list) {
        list.setAttribute('aria-label', onToday ? 'Today’s three cards' : prettyDate(currentKey) + ' cards');
      }
      if (dayLabel) {
        var label = onToday ? 'Today · ' + prettyDate(currentKey) : prettyDate(currentKey);
        if (onToday && setIndex > 0) label += ' · trio ' + (setIndex + 1);
        setText(dayLabel, label);
      }
      if (todayBtn) todayBtn.hidden = onToday;
      if (feelBox) feelBox.hidden = true;
      if (guessWrap) guessWrap.hidden = false;
      if (guessInput) guessInput.value = '';
      paintPast();
      if (mask) {
        for (var m = 0; m < revealed.length; m++) {
          if (mask & (1 << m)) {
            revealed[m] = true;
            paintTurned(m);
          }
        }
        checkAll(true);
      }
    }

    function render(key) {
      currentKey = key || todayKey();
      onToday = currentKey === todayKey();
      var saved = onToday ? readTrio() : null;
      var restore = saved && saved.day === currentKey ? saved : null;
      setIndex = restore ? restore.index : 0;
      buildSet(restore ? restore.mask : 0);
    }

    function rollOver() {
      if (onToday && currentKey !== todayKey()) render(todayKey());
    }

    function init() {
      list = $('#choseongCards');
      if (!list) return;
      statusEl = $('#choseongStatus');
      dayLabel = $('#choseongDayLabel');
      todayBtn = $('#choseongToday');
      guessWrap = $('#choseongGuessWrap');
      guessInput = $('#choseongGuess');
      feelBox = $('#choseongFeel');
      feelChips = $('#choseongFeelChips');
      pastRow = $('#choseongPastRow');
      nextWrap = $('#choseongNext');
      nextBtn = $('#choseongNextBtn');

      if (nextBtn) nextBtn.addEventListener('click', drawNext);
      if (todayBtn) {
        todayBtn.addEventListener('click', function () { render(todayKey()); });
      }
      if (feelChips) {
        FEELS.forEach(function (f) {
          var chip = el('button', 'choseong-feel__chip', f.label);
          chip.type = 'button';
          chip.setAttribute('data-feel', f.id);
          chip.setAttribute('aria-pressed', 'false');
          chip.addEventListener('click', function () { chooseFeel(f.id); });
          feelChips.appendChild(chip);
        });
      }
      if (guessInput) {
        guessInput.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            checkGuess();
          }
        });
      }
      var checkBtn = $('#choseongCheck');
      if (checkBtn) checkBtn.addEventListener('click', checkGuess);

      render(todayKey());
      onVisibility(function (visible) {
        if (visible) rollOver();
      });
    }

    return { init: init, enter: rollOver, leave: function () {} };
  })();

  /* ---------------------------------------------------------
     Moving between screens
     Every play has a page and an address of its own now
     (/sand-garden/ and so on). The home screen still shows the same
     plays without a reload, and on the real site the address follows
     with history.pushState. Anywhere the pages do not exist — the
     mini-app, a copy opened from a file, a preview link — the address
     is left alone and only the screen changes, so nothing can ever
     point at a page that is not there.
     --------------------------------------------------------- */
  var VIEW_PATHS = {
    sand: '/sand-garden/',
    rain: '/rainy-window/',
    untangle: '/untangle/',
    stones: '/stone-stacking/',
    mandala: '/mandala-coloring/',
    hue: '/hue-harmony/',
    memory: '/calm-memory/',
    choseong: '/choseong-cards/',
    release: '/let-it-go/',
    breath: '/breathe/',
    sound: '/sound-room/'
  };
  var PATH_VIEWS = {};
  for (var viewPathKey in VIEW_PATHS) {
    if (Object.prototype.hasOwnProperty.call(VIEW_PATHS, viewPathKey)) {
      PATH_VIEWS[VIEW_PATHS[viewPathKey]] = viewPathKey;
    }
  }
  // The addresses exist on the site itself. Elsewhere — the mini-app, a copy
  // opened from a file, a local preview — the hash keeps working and nothing
  // is ever pushed that could point at a page that is not there.
  var PATH_HOSTS = ['kumbimind.com', 'www.kumbimind.com', 'kumbimind.github.io'];
  // A page that holds one play says which one it is; it has no home screen.
  var singlePlay = '';

  var views = {};
  var currentView = 'home';
  var entered = {};

  function canPushPaths() {
    if (singlePlay) return false;
    var proto = window.location.protocol;
    if (proto !== 'http:' && proto !== 'https:') return false;
    var host = (window.location.hostname || '').toLowerCase();
    return PATH_HOSTS.indexOf(host) !== -1;
  }

  // '/sand-garden', '/sand-garden/', '/sand-garden/index.html' → sand
  function viewFromPath(pathname) {
    var p = String(pathname || '/').split('?')[0].split('#')[0];
    p = p.replace(/index\.html?$/i, '');
    if (p.charAt(0) !== '/') p = '/' + p;
    if (p.length > 1 && p.charAt(p.length - 1) !== '/') p += '/';
    if (p === '/') return 'home';
    return PATH_VIEWS[p] || null;
  }

  function viewFromHash() {
    var hash = (window.location.hash || '').replace(/^#\/?/, '');
    return views[hash] && hash !== 'home' ? hash : null;
  }

  function routeFromLocation() {
    // An old link like /#rain still works: the play opens, and the address is
    // quietly replaced with the page that play now lives on.
    var fromHash = viewFromHash();
    if (fromHash) {
      if (canPushPaths()) {
        try {
          window.history.replaceState({ view: fromHash }, '', VIEW_PATHS[fromHash]);
        } catch (err) { /* the hash will do */ }
      }
      showView(fromHash);
      return;
    }
    var fromPath = canPushPaths() ? viewFromPath(window.location.pathname) : null;
    showView(fromPath || 'home');
  }

  // Moving to another play without loading a page. Same-origin links on the
  // site update the address; everywhere else only the screen changes.
  function goTo(name) {
    var path = name === 'home' ? '/' : VIEW_PATHS[name];
    if (path && canPushPaths() && viewFromPath(window.location.pathname) !== name) {
      try {
        window.history.pushState({ view: name }, '', path);
      } catch (err) {
        window.location.hash = name === 'home' ? '#/' : '#' + name;
        return;
      }
    }
    showView(name);
  }

  function onScreenLinkClick(ev) {
    if (ev.defaultPrevented || ev.button || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    var target = ev.target;
    var link = target && target.closest ? target.closest('a[data-activity], a.back-link') : null;
    if (!link) return;
    var name = link.getAttribute('data-activity') || 'home';
    // Only take over a link whose screen is already on this page.
    if (!views[name] || !views[name].el) return;
    var href = link.getAttribute('href') || '';
    if (/^https?:/i.test(href)) {
      var absolute = null;
      try { absolute = new URL(href, window.location.href); } catch (err) { absolute = null; }
      // A link that leaves this site is the browser's business.
      if (absolute && absolute.origin !== window.location.origin && canPushPaths()) return;
    }
    ev.preventDefault();
    goTo(name);
  }

  function showView(name) {
    if (!views[name]) name = 'home';
    if (currentView === name && entered[name]) return;

    if (currentView && views[currentView] && views[currentView].leave) {
      views[currentView].leave();
    }

    for (var key in views) {
      if (!Object.prototype.hasOwnProperty.call(views, key)) continue;
      var view = views[key];
      var on = key === name;
      if (view.el) {
        view.el.hidden = !on;
        view.el.classList.toggle('is-active', on);
      }
    }

    currentView = name;
    if (name !== 'home') Track.event('activity_open', { activity: name });
    // The home music sounds on the home screen only.
    Sound.onViewChange(name);
    // Away from the home screen the nudge goes with it.
    MusicHint.sync();
    var mod = views[name];
    if (mod.enter) mod.enter();
    entered[name] = true;

    // A quiet note of where they were last, and of the days someone stopped by.
    if (name === 'home') {
      LastPlay.render();
      QuietWalk.render();
    } else {
      LastPlay.remember(name);
      QuietWalk.mark(name);
    }

    document.title = singlePlay ? document.title :
      (mod.title ? mod.title + ' · Kumbi Mind Sanctuary' : 'Kumbi · Mind Sanctuary');

    if (mod.el) {
      try {
        window.scrollTo({ top: 0, behavior: motionOff() ? 'auto' : 'smooth' });
      } catch (err) {
        window.scrollTo(0, 0);
      }
      try {
        mod.el.focus({ preventScroll: true });
      } catch (err2) {
        mod.el.focus();
      }
    }
  }

  function init() {
    singlePlay = (document.body && document.body.getAttribute('data-activity')) || '';

    Calm.init();
    // On a page of its own the home track has no home to belong to.
    if (singlePlay) Sound.setHomeWanted(false);
    initSoundUI();
    MusicHint.init();
    Arrival.init();
    LastPlay.render();
    DayPick.init();
    QuietWalk.init();

    Hue.init();
    Memory.init();
    Choseong.init();
    Release.init();
    Breath.init();
    Sand.init();
    Rain.init();
    Untangle.init();
    Stones.init();
    Mandala.init();
    SoundRoom.init();

    views.home = { el: $('#view-home'), title: '', enter: function () {}, leave: function () {} };
    views.sand = { el: $('#view-sand'), title: 'Sand Garden', enter: Sand.enter, leave: Sand.leave };
    views.rain = { el: $('#view-rain'), title: 'Rainy Window', enter: Rain.enter, leave: Rain.leave };
    views.untangle = { el: $('#view-untangle'), title: 'Untangle', enter: Untangle.enter, leave: Untangle.leave };
    views.stones = { el: $('#view-stones'), title: 'Stone Stacking', enter: Stones.enter, leave: Stones.leave };
    views.mandala = { el: $('#view-mandala'), title: 'Mandala Coloring', enter: Mandala.enter, leave: Mandala.leave };
    views.hue = { el: $('#view-hue'), title: 'Hue Harmony', enter: Hue.enter, leave: Hue.leave };
    views.memory = { el: $('#view-memory'), title: 'Calm Memory', enter: Memory.enter, leave: Memory.leave };
    views.choseong = { el: $('#view-choseong'), title: 'Choseong Cards', enter: Choseong.enter, leave: Choseong.leave };
    views.release = { el: $('#view-release'), title: 'Let It Go', enter: Release.enter, leave: Release.leave };
    views.breath = { el: $('#view-breath'), title: 'Breathe', enter: Breath.enter, leave: Breath.leave };
    views.sound = { el: $('#view-sound'), title: 'Sound Room', enter: SoundRoom.enter, leave: SoundRoom.leave };

    window.addEventListener('hashchange', function () {
      routeFromLocation();
    });
    window.addEventListener('popstate', routeFromLocation);
    document.addEventListener('click', onScreenLinkClick);

    // A page built around one play opens straight into it.
    if (singlePlay && views[singlePlay] && views[singlePlay].el) {
      showView(singlePlay);
      return;
    }
    routeFromLocation();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
