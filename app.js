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
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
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
    return { w: w, h: h, dpr: dpr, ctx: ctx };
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
     Sound — one setting for the whole place.
     A quiet ambient track belongs to the home screen, played through an
     <audio> element so the phone's web view can hear it too. The other
     screens keep their own soft chimes. The track sounds on the home
     screen only; anywhere else it is paused at once.
     --------------------------------------------------------- */
  var Sound = (function () {
    var PREF_KEY = 'kumbi.sound';
    // The track file is already quiet (its own level is about 0.35 of a
    // normal mix) because the phone's web view ignores an audio element's
    // volume. This number is the gentle ceiling for the browsers that
    // do honour it.
    var HOME_VOLUME = 0.9;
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
    var homeFade = null;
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
        master.gain.value = 0;
        master.connect(ctx.destination);
      }
      if (ctx.state === 'suspended' && ctx.resume) {
        try { ctx.resume(); } catch (err2) { /* ignore */ }
      }
      return ctx;
    }

    /* --- the home screen's ambient track (an <audio> element) --- */

    function homeEl() {
      if (homeAudio) return homeAudio;
      homeAudio = document.getElementById('homeMusic');
      if (!homeAudio) {
        homeAudio = document.createElement('audio');
        homeAudio.id = 'homeMusic';
        homeAudio.src = 'audio/home-ambient.mp3';
        homeAudio.preload = 'auto';
        homeAudio.setAttribute('playsinline', '');
        homeAudio.setAttribute('aria-hidden', 'true');
        document.body.appendChild(homeAudio);
      }
      homeAudio.loop = true;
      return homeAudio;
    }

    function stopFade() {
      if (homeFade) {
        window.clearInterval(homeFade);
        homeFade = null;
      }
    }

    function fadeHome(to, ms) {
      stopFade();
      var el = homeEl();
      var from = el.volume;
      var steps = Math.max(1, Math.round(ms / 60));
      var i = 0;
      homeFade = window.setInterval(function () {
        i++;
        var v = from + (to - from) * (i / steps);
        el.volume = Math.max(0, Math.min(1, v));
        if (i >= steps) {
          el.volume = to;
          stopFade();
        }
      }, 60);
    }

    function homePlay() {
      if (!enabled || !homeWanted) return;
      var el = homeEl();
      if (!el.paused && !el.ended) {
        if (el.volume < HOME_VOLUME) fadeHome(HOME_VOLUME, 700);
        return;
      }
      el.volume = 0;
      var start;
      try {
        start = el.play();
      } catch (err) {
        return;
      }
      if (!start || !start.then) {
        fadeHome(HOME_VOLUME, 1400);
        return;
      }
      start.then(function () {
        if (!enabled || !homeWanted) return;
        fadeHome(HOME_VOLUME, el.currentTime > 0.2 ? 900 : 2000);
      }).catch(function () {
        // Held back until the listener touches the screen; that tap tries again.
        stopFade();
      });
    }

    function homeStop() {
      stopFade();
      if (!homeAudio) return;
      try {
        homeAudio.pause();
        homeAudio.volume = 0;
      } catch (err) { /* ignore */ }
    }

    function isHomePlaying() {
      return !!homeAudio && !homeAudio.paused && !homeAudio.ended;
    }

    // Called by the router: the ambient track belongs to the home screen alone.
    function onViewChange(name) {
      homeWanted = name === 'home';
      if (homeWanted) {
        if (enabled) homePlay();
      } else {
        homeStop();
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
      return ready && Sound.isEnabled() && currentView === 'home' && !Sound.isHomePlaying();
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
     Let It Go
     --------------------------------------------------------- */
  var Release = (function () {
    var MAX = 120;
    var MESSAGES = [
      'That feeling is resting with the breeze for now.',
      'You made it this far. It’s all right to rest a moment.',
      'You set something heavy down, and your mind has a little more room.',
      'It’s okay to leave this feeling exactly as it is.',
      'What you sent off is quietly drifting away. You are still here.'
    ];
    var input = null;
    var button = null;
    var counter = null;
    var stage = null;
    var empty = null;
    var message = null;
    var messageIndex = -1;

    function update() {
      if (!input || !button) return;
      var len = input.value.length;
      setText(counter, len + ' / ' + MAX);
      button.disabled = input.value.trim().length === 0;
    }

    function release() {
      if (!input || !stage) return;
      var text = input.value.trim();
      if (!text) return;

      var card = document.createElement('div');
      card.className = 'release-card';
      card.textContent = text.length > 110 ? text.slice(0, 110) + '…' : text;
      stage.appendChild(card);
      if (empty) empty.classList.add('is-hidden');

      card.addEventListener('animationend', function () {
        if (card.parentNode) card.parentNode.removeChild(card);
        if (empty && !stage.querySelector('.release-card')) empty.classList.remove('is-hidden');
      });

      messageIndex = (messageIndex + 1) % MESSAGES.length;
      if (message) {
        message.textContent = MESSAGES[messageIndex];
        message.classList.remove('is-shown');
        void message.offsetWidth;
        message.classList.add('is-shown');
      }

      Sound.chime(392, 2.4, 0.08);
      input.value = '';
      update();
    }

    function init() {
      input = $('#releaseInput');
      if (!input) return;
      button = $('#releaseBtn');
      counter = $('#releaseCount');
      stage = $('#releaseStage');
      empty = $('#releaseEmpty');
      message = $('#releaseMessage');

      input.addEventListener('input', update);
      input.addEventListener('keydown', function (ev) {
        if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
          ev.preventDefault();
          release();
        }
      });
      if (button) button.addEventListener('click', release);
      update();
    }

    return { init: init, enter: function () {}, leave: function () {} };
  })();

  /* ---------------------------------------------------------
     Breathe (4 · 4 · 6)
     --------------------------------------------------------- */
  var Breath = (function () {
    var PHASES = [
      { key: 'in', label: 'Breathe in', seconds: 4, scale: 1 },
      { key: 'hold', label: 'Hold softly', seconds: 4, scale: 1 },
      { key: 'out', label: 'Breathe out', seconds: 6, scale: 0.62 }
    ];
    var circle = null;
    var phaseEl = null;
    var cycleEl = null;
    var startBtn = null;
    var stopBtn = null;
    var timer = null;
    var step = 0;
    var cycles = 0;

    function setPhase(phase) {
      if (circle) {
        circle.style.transitionDuration = phase.seconds + 's';
        circle.style.transform = 'scale(' + phase.scale + ')';
      }
      setText(phaseEl, phase.label);
      if (phaseEl) phaseEl.setAttribute('aria-live', 'polite');
      Sound.breathPhase(phase.key, phase.seconds);
    }

    function scheduleNext() {
      var phase = PHASES[step];
      timer = window.setTimeout(function () {
        step = (step + 1) % PHASES.length;
        if (step === 0) {
          cycles += 1;
          setText(cycleEl, 'Breath ' + cycles + '.');
        }
        setPhase(PHASES[step]);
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
      setText(cycleEl, 'Breath 1.');
      if (startBtn) startBtn.hidden = true;
      if (stopBtn) stopBtn.hidden = false;
      Sound.breathStart();
      setPhase(PHASES[0]);
      scheduleNext();
    }

    function stop() {
      stopTimer();
      Sound.breathStop();
      setText(phaseEl, 'Slowly, gently');
      if (circle) {
        circle.style.transitionDuration = '0.8s';
        circle.style.transform = 'scale(0.72)';
      }
      if (startBtn) startBtn.hidden = false;
      if (stopBtn) stopBtn.hidden = true;
      setText(cycleEl, '');
    }

    function init() {
      circle = $('#breathCircle');
      phaseEl = $('#breathPhase');
      cycleEl = $('#breathCycle');
      startBtn = $('#breathStart');
      stopBtn = $('#breathStop');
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

      if (!base) base = document.createElement('canvas');
      base.width = canvas.width;
      base.height = canvas.height;
      bctx = base.getContext('2d');
      bctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      paintSand();
    }

    function paintSand() {
      if (!bctx) return;
      bctx.clearRect(0, 0, w, h);
      var g = bctx.createLinearGradient(0, 0, w * 0.25, h);
      g.addColorStop(0, '#f4e7ce');
      g.addColorStop(0.5, '#eeddbf');
      g.addColorStop(1, '#e5d0ac');
      bctx.fillStyle = g;
      bctx.fillRect(0, 0, w, h);

      var dots = Math.round((w * h) / 320);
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

    function rakeSegment(x0, y0, x1, y1) {
      if (!bctx) return;
      var dx = x1 - x0;
      var dy = y1 - y0;
      var len = Math.sqrt(dx * dx + dy * dy);
      if (len < 0.5) return;
      var ang = Math.atan2(dy, dx);
      var nx = Math.cos(ang + Math.PI / 2);
      var ny = Math.sin(ang + Math.PI / 2);
      var offsets = [-9, -4.5, 0, 4.5, 9];
      bctx.lineCap = 'round';
      for (var i = 0; i < offsets.length; i++) {
        var ox = nx * offsets[i];
        var oy = ny * offsets[i];
        bctx.beginPath();
        bctx.moveTo(x0 + ox, y0 + oy);
        bctx.lineTo(x1 + ox, y1 + oy);
        bctx.strokeStyle = 'rgba(122,96,66,0.10)';
        bctx.lineWidth = 2.6;
        bctx.stroke();

        bctx.beginPath();
        bctx.moveTo(x0 + ox + 0.5, y0 + oy + 1.2);
        bctx.lineTo(x1 + ox + 0.5, y1 + oy + 1.2);
        bctx.strokeStyle = 'rgba(255,250,238,0.5)';
        bctx.lineWidth = 1.5;
        bctx.stroke();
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
      rakeSegment(lastPt.x, lastPt.y, p.x, p.y);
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
              nodes.push({ x: px, y: py, r: 17 });
              placed = true;
            }
          }
          if (!placed) {
            nodes.push({ x: rand(40, Math.max(50, w - 40)), y: rand(40, Math.max(50, h - 40)), r: 17 });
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

        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = 'rgba(150, 110, 92, 0.16)';
        ctx.lineWidth = 7;
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = marked[i] ? 'rgba(196, 140, 120, 0.95)' : 'rgba(198, 142, 114, 0.82)';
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
        var isDrag = dragging === n;
        var isHover = hover === n;
        var r = n.r + (isDrag ? 3 : isHover ? 1.5 : 0);

        ctx.beginPath();
        ctx.arc(n.x + 1, n.y + 3, r, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(120, 100, 78, 0.12)';
        ctx.fill();

        ctx.beginPath();
        ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
        var ng = ctx.createRadialGradient(n.x - r * 0.35, n.y - r * 0.4, 2, n.x, n.y, r);
        ng.addColorStop(0, '#fffdf8');
        ng.addColorStop(1, isDrag ? '#dfe8d5' : '#eef2e7');
        ctx.fillStyle = ng;
        ctx.fill();
        ctx.strokeStyle = isDrag ? 'rgba(107, 131, 96, 0.9)' : 'rgba(143, 163, 126, 0.75)';
        ctx.lineWidth = 1.6;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(n.x, n.y, 3, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(143, 163, 126, 0.55)';
        ctx.fill();
      }

      setText(chip, crossings.length === 1 ? '1 crossing' : crossings.length + ' crossings');

      if (crossings.length === 0 && !solved && built) {
        solved = true;
        setText(statusEl, 'Every thread is lying smooth. That’s lovely.');
        if (nextBtn) nextBtn.hidden = false;
        Sound.chime(587.33, 2.6, 0.1);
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
      dragging = null;
      render();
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
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(cx + 4, cy + rh * 0.62, rw * 0.95, rh * 0.28, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(126, 104, 76, 0.13)';
      ctx.fill();
      ctx.restore();

      stonePath(s, cx, cy, rw, rh, rot, wob);
      var g = ctx.createRadialGradient(cx - rw * 0.32, cy - rh * 0.42, 2, cx, cy, rw * 1.15);
      g.addColorStop(0, s.color.light);
      g.addColorStop(0.55, s.color.base);
      g.addColorStop(1, s.color.dark);
      ctx.fillStyle = g;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.24)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.beginPath();
      ctx.ellipse(cx - rw * 0.26, cy - rh * 0.34, rw * 0.3, rh * 0.18, -0.35, 0, Math.PI * 2);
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

      if (state === 'aim' && current) {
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
      } else if (current) {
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

      window.addEventListener('resize', function () {
        if (!active) return;
        size(true);
        reset();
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
          var petal = el('ellipse', {
            cx: 200,
            cy: 200 - radius,
            rx: rx,
            ry: ry,
            fill: 'rgba(255,255,255,0)',
            transform: 'rotate(' + angle.toFixed(2) + ' 200 200)',
            'class': 'piece'
          });
          svg.appendChild(petal);
          total += 1;
        }
      }

      var center = el('circle', {
        cx: 200, cy: 200, r: 30,
        fill: 'rgba(255,255,255,0)', 'class': 'piece'
      });
      svg.appendChild(center);
      total += 1;

      var centerDot = el('circle', {
        cx: 200, cy: 200, r: 12,
        fill: 'rgba(255,255,255,0)', 'class': 'piece'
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
          fill: 'rgba(255,255,255,0)', 'class': 'piece'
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

    function onSvgClick(ev) {
      var piece = ev.target;
      if (!piece || !piece.classList || !piece.classList.contains('piece')) return;

      if (currentColor === 'erase') {
        piece.setAttribute('fill', 'rgba(255,255,255,0)');
        piece.classList.remove('is-filled');
      } else {
        piece.setAttribute('fill', currentColor);
        piece.classList.add('is-filled');
      }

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
    }

    return { init: init, enter: function () {}, leave: function () {} };
  })();

  /* ---------------------------------------------------------
     Moving between screens
     --------------------------------------------------------- */
  var views = {};
  var currentView = 'home';
  var entered = {};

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
    // The home music sounds on the home screen only.
    Sound.onViewChange(name);
    // Away from the home screen the nudge goes with it.
    MusicHint.sync();
    var mod = views[name];
    if (mod.enter) mod.enter();
    entered[name] = true;

    document.title = mod.title ? mod.title + ' · Kumbi Mind Sanctuary' : 'Kumbi · Mind Sanctuary';

    if (mod.el) {
      try {
        window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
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

  function route() {
    var hash = (window.location.hash || '').replace(/^#\/?/, '');
    var name = views[hash] && hash !== 'home' ? hash : 'home';
    showView(name);
  }

  function init() {
    initSoundUI();
    MusicHint.init();

    Hue.init();
    Memory.init();
    Release.init();
    Breath.init();
    Sand.init();
    Rain.init();
    Untangle.init();
    Stones.init();
    Mandala.init();

    views.home = { el: $('#view-home'), title: '', enter: function () {}, leave: function () {} };
    views.sand = { el: $('#view-sand'), title: 'Sand Garden', enter: Sand.enter, leave: Sand.leave };
    views.rain = { el: $('#view-rain'), title: 'Rainy Window', enter: Rain.enter, leave: Rain.leave };
    views.untangle = { el: $('#view-untangle'), title: 'Untangle', enter: Untangle.enter, leave: Untangle.leave };
    views.stones = { el: $('#view-stones'), title: 'Stone Stacking', enter: Stones.enter, leave: Stones.leave };
    views.mandala = { el: $('#view-mandala'), title: 'Mandala Coloring', enter: Mandala.enter, leave: Mandala.leave };
    views.hue = { el: $('#view-hue'), title: 'Hue Harmony', enter: Hue.enter, leave: Hue.leave };
    views.memory = { el: $('#view-memory'), title: 'Calm Memory', enter: Memory.enter, leave: Memory.leave };
    views.release = { el: $('#view-release'), title: 'Let It Go', enter: Release.enter, leave: Release.leave };
    views.breath = { el: $('#view-breath'), title: 'Breathe', enter: Breath.enter, leave: Breath.leave };

    window.addEventListener('hashchange', route);
    route();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
