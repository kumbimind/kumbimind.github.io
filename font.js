/* =========================================================
   Kumbi · Mind Sanctuary  —  font.js
   A reading font, chosen by the reader: four quiet pairs of a title
   face and a reading face, kept on their own device (kumbi.font) and
   applied by one attribute on <html> so every page follows along.
   This file is loaded in <head> without defer: the stored choice is
   set before the first paint, so the page never flashes its default.
   ========================================================= */

(function () {
  'use strict';

  var KEY = 'kumbi.font';
  var THEMES = [
    { id: 'default', name: 'Default', note: 'Lora & Nunito' },
    { id: 'soft', name: 'Soft rounded', note: 'Jua & Gowun Dodum' },
    { id: 'serif', name: 'Calm serif', note: 'Lora & EB Garamond' },
    { id: 'korean', name: 'Korean warm', note: 'Gowun Batang & Gowun Dodum' }
  ];

  var root = document.documentElement;
  var current = 'default';
  var built = false;
  var switchEl = null;
  var btnEl = null;
  var menuEl = null;
  var statusEl = null;

  function known(id) {
    for (var i = 0; i < THEMES.length; i++) {
      if (THEMES[i].id === id) return THEMES[i].id;
    }
    return '';
  }

  function themeOf(id) {
    for (var i = 0; i < THEMES.length; i++) {
      if (THEMES[i].id === id) return THEMES[i];
    }
    return THEMES[0];
  }

  function saved() {
    try { return known(window.localStorage.getItem(KEY) || ''); } catch (err) { return ''; }
  }

  // The same quiet guard the plays use: no Google tag, no call, no error.
  function track(id) {
    try {
      if (typeof window.gtag !== 'function') return;
      window.gtag('event', 'font_select', { font: id });
    } catch (err) { /* measurement must never interrupt reading */ }
  }

  /* ---------- the choice itself ---------- */

  current = saved() || 'default';
  root.setAttribute('data-font', current);

  function label() {
    var theme = themeOf(current);
    return 'Reading font: ' + theme.name + ' — ' + theme.note + '. Choose another font.';
  }

  function paint() {
    if (!menuEl) return;
    var options = menuEl.querySelectorAll('.font-menu__option');
    for (var i = 0; i < options.length; i++) {
      var on = options[i].getAttribute('data-font') === current;
      options[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    if (btnEl) btnEl.setAttribute('aria-label', label());
  }

  function choose(id) {
    if (!known(id)) return;
    current = id;
    root.setAttribute('data-font', id);
    try { window.localStorage.setItem(KEY, id); } catch (err) { /* private mode */ }
    paint();
    track(id);
    if (statusEl) {
      statusEl.textContent = 'Reading font: ' + themeOf(id).name + '.';
    }
    close(true);
  }

  /* ---------- the small button and its list ---------- */

  function open() {
    if (!menuEl || !btnEl) return;
    menuEl.hidden = false;
    btnEl.setAttribute('aria-expanded', 'true');
    var first = menuEl.querySelector('.font-menu__option[aria-pressed="true"]') ||
      menuEl.querySelector('.font-menu__option');
    if (first) first.focus();
  }

  function close(returnFocus) {
    if (!menuEl || !btnEl) return;
    menuEl.hidden = true;
    btnEl.setAttribute('aria-expanded', 'false');
    if (returnFocus) btnEl.focus();
  }

  function isOpen() {
    return !!(menuEl && !menuEl.hidden);
  }

  function optionEl(theme) {
    var option = document.createElement('button');
    option.type = 'button';
    option.className = 'font-menu__option';
    option.setAttribute('data-font', theme.id);
    option.setAttribute('aria-pressed', 'false');

    var sample = document.createElement('span');
    sample.className = 'font-menu__sample';
    sample.setAttribute('aria-hidden', 'true');
    sample.textContent = theme.id === 'korean' ? '가' : 'Aa';

    var text = document.createElement('span');
    text.className = 'font-menu__text';
    var name = document.createElement('span');
    name.className = 'font-menu__name';
    name.textContent = theme.name;
    var note = document.createElement('span');
    note.className = 'font-menu__note';
    note.textContent = theme.note;
    text.appendChild(name);
    text.appendChild(note);

    option.appendChild(sample);
    option.appendChild(text);
    option.addEventListener('click', function () { choose(theme.id); });
    return option;
  }

  function build() {
    if (built || document.querySelector('.font-switch')) return;
    built = true;

    var host = document.querySelector('.header-actions');
    var docTop = document.querySelector('.doc__top');

    switchEl = document.createElement('div');
    switchEl.className = 'font-switch';

    btnEl = document.createElement('button');
    btnEl.type = 'button';
    btnEl.className = 'font-switch__btn';
    btnEl.setAttribute('aria-haspopup', 'true');
    btnEl.setAttribute('aria-expanded', 'false');
    btnEl.setAttribute('aria-label', label());
    btnEl.textContent = 'Aa';
    btnEl.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (isOpen()) close(true);
      else open();
    });

    menuEl = document.createElement('div');
    menuEl.className = 'font-menu';
    menuEl.hidden = true;
    menuEl.setAttribute('role', 'group');
    menuEl.setAttribute('aria-label', 'Reading font');

    var menuLabel = document.createElement('p');
    menuLabel.className = 'font-menu__label';
    menuLabel.textContent = 'Reading font';
    menuEl.appendChild(menuLabel);

    THEMES.forEach(function (theme) { menuEl.appendChild(optionEl(theme)); });

    var foot = document.createElement('p');
    foot.className = 'font-menu__foot';
    foot.textContent = 'Kept on this device, and followed on every page.';
    menuEl.appendChild(foot);

    menuEl.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        close(true);
        return;
      }
      if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
      var options = Array.prototype.slice.call(menuEl.querySelectorAll('.font-menu__option'));
      var at = options.indexOf(document.activeElement);
      if (at === -1) at = 0;
      var next = ev.key === 'ArrowDown' ? at + 1 : at - 1;
      if (next < 0) next = options.length - 1;
      if (next >= options.length) next = 0;
      ev.preventDefault();
      options[next].focus();
    });

    switchEl.appendChild(btnEl);
    switchEl.appendChild(menuEl);

    if (host) {
      host.appendChild(switchEl);
    } else if (docTop) {
      // The document pages keep their way back and the font button together.
      var link = docTop.querySelector('.doc__toplink');
      var actions = document.createElement('div');
      actions.className = 'doc__top-actions';
      docTop.insertBefore(actions, link || null);
      if (link) actions.appendChild(link);
      actions.appendChild(switchEl);
    } else {
      var main = document.querySelector('main') || document.body;
      var corner = document.createElement('div');
      corner.className = 'doc__top-actions';
      corner.style.marginTop = '12px';
      corner.appendChild(switchEl);
      main.insertBefore(corner, main.firstChild);
    }

    statusEl = document.createElement('p');
    statusEl.className = 'visually-hidden';
    statusEl.setAttribute('role', 'status');
    statusEl.setAttribute('aria-live', 'polite');
    switchEl.appendChild(statusEl);

    paint();

    document.addEventListener('click', function (ev) {
      if (!isOpen()) return;
      if (switchEl.contains(ev.target)) return;
      close(false);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', build);
  } else {
    build();
  }
})();
