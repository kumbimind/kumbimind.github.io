/* =========================================================
   Kumbi · Photo & Signature Resizer — tool.js
   Everything runs in the browser: the image is read with a
   local object URL, drawn on a canvas, compressed by a quality
   binary search (JPG / WebP), or encoded losslessly (PNG) or
   as a 24-bit BMP, and wrapped in a minimal PDF 1.4 on demand.
   No network request ever carries image data.
   ========================================================= */

(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  // GA4 event that never interrupts the tool when the tag is absent/inert.
  function track(name, params) {
    try {
      if (typeof window.gtag !== 'function') return;
      window.gtag('event', name, params || {});
    } catch (err) { /* measurement must never break a conversion */ }
  }

  var LABEL = { jpg: 'JPG', png: 'PNG', webp: 'WebP', bmp: 'BMP' };

  var FORMAT_NOTE = {
    jpg: 'JPG compresses with adjustable quality and fills transparent areas with white. Quality is matched automatically so the file lands inside the KB range.',
    png: 'PNG is lossless, so quality cannot be lowered. If a PNG is over the KB limit, switch to JPG or WebP, or use “Reduce resolution to fit PNG limit”.',
    webp: 'WebP compresses with adjustable quality and keeps transparency. Quality is matched automatically so the file lands inside the KB range.',
    bmp: 'BMP is a 24-bit uncompressed bitmap (about width × height × 3 bytes + 54). Its size cannot be compressed — choose JPG or WebP when a KB limit applies. Transparent areas are filled with white.'
  };

  var PRESETS = {
    upsc: { label: 'UPSC Photo', w: 350, h: 350, min: 20, max: 300, format: 'jpg', fit: 'cover',
      note: 'UPSC photo — 350 × 350 px, 20–300 KB, JPG.' },
    ssc: { label: 'SSC Photo', w: 413, h: 531, min: 20, max: 50, format: 'jpg', fit: 'cover',
      note: 'SSC photo — 3.5 × 4.5 cm (413 × 531 px at 300 dpi), 20–50 KB, JPG.' },
    neet: { label: 'NEET / Passport', w: 200, h: 230, min: 10, max: 200, format: 'jpg', fit: 'cover',
      note: 'NEET / passport photo — 200 × 230 px, 10–200 KB, JPG. For the 600 × 600 px variant, type 600 in both size boxes.' },
    signature: { label: 'Signature', w: 140, h: 60, min: 10, max: 20, format: 'jpg', fit: 'contain',
      note: 'Signature — 10–20 KB, JPG. SSC is 140 × 60 px (set here); for the UPSC signature (350 × 150 px) type 350 and 150 in the size boxes.' },
    custom: { label: 'Custom', w: null, h: null, min: null, max: null, format: null, fit: null,
      note: 'Custom — type any width, height, KB range and output format.' }
  };

  var state = {
    preset: 'ssc',
    file: null,
    img: null,
    srcUrl: null,
    srcW: 0,
    srcH: 0,
    srcBytes: 0,
    srcFormat: 'IMG',
    srcHasAlpha: false,
    result: null,
    resultUrl: null,
    seq: 0,
    timer: null,
    webpOk: null
  };

  /* ---------------------------------------------------------
     Small helpers
     --------------------------------------------------------- */

  function kbText(bytes) {
    var kb = bytes / 1024;
    if (kb >= 100) return kb.toFixed(0) + ' KB';
    return kb.toFixed(1) + ' KB';
  }

  function kbOneDecimal(bytes) {
    return Math.round(bytes / 102.4) / 10;
  }

  function clampInt(v, lo, hi, dflt) {
    var n = parseInt(String(v).trim(), 10);
    if (!isFinite(n)) return dflt;
    return Math.max(lo, Math.min(hi, n));
  }

  function checkedVal(name, dflt) {
    var el = document.querySelector('input[name="' + name + '"]:checked');
    return el ? el.value : dflt;
  }

  function setRadio(name, value) {
    var list = $$('input[name="' + name + '"]');
    for (var i = 0; i < list.length; i++) {
      list[i].checked = (list[i].value === value);
    }
  }

  function readSettings() {
    var maxRaw = $('maxKbInput').value.trim();
    return {
      w: clampInt($('wInput').value, 1, 8000, 0),
      h: clampInt($('hInput').value, 1, 8000, 0),
      min: clampInt($('minKbInput').value, 0, 100000, 0),
      max: maxRaw === '' ? 0 : clampInt(maxRaw, 1, 100000, 0),
      format: checkedVal('outFormat', 'jpg'),
      fit: checkedVal('fitMode', 'cover')
    };
  }

  function paintPresets() {
    $$('.preset-btn').forEach(function (btn) {
      btn.setAttribute('aria-pressed', btn.getAttribute('data-preset') === state.preset ? 'true' : 'false');
    });
  }

  function updateFormatNote() {
    var f = checkedVal('outFormat', 'jpg');
    $('formatNote').textContent = FORMAT_NOTE[f] || FORMAT_NOTE.jpg;
  }

  function showUploadMsg(msg) {
    var el = $('uploadMsg');
    el.textContent = msg;
    el.hidden = false;
  }

  /* ---------------------------------------------------------
     Reading the file
     --------------------------------------------------------- */

  function fmtLabelFromMime(type, name) {
    var t = (type || '').toLowerCase();
    if (t === 'image/jpeg' || t === 'image/jpg') return 'JPG';
    if (t === 'image/png') return 'PNG';
    if (t === 'image/webp') return 'WEBP';
    if (t === 'image/bmp' || t === 'image/x-ms-bmp') return 'BMP';
    var n = (name || '').toLowerCase();
    if (/\.jpe?g$/.test(n)) return 'JPG';
    if (/\.png$/.test(n)) return 'PNG';
    if (/\.webp$/.test(n)) return 'WEBP';
    if (/\.bmp$/.test(n)) return 'BMP';
    return 'IMG';
  }

  function displaySrc(fmt) {
    if (fmt === 'WEBP') return 'WebP';
    return fmt;
  }

  function detectAlpha(img) {
    try {
      var c = document.createElement('canvas');
      var s = 48;
      c.width = s;
      c.height = s;
      var ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, s, s);
      var d = ctx.getImageData(0, 0, s, s).data;
      for (var i = 3; i < d.length; i += 4) {
        if (d[i] < 250) return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  function openFile(file) {
    $('uploadMsg').hidden = true;
    if (!file) return;
    var okType = /^image\/(jpeg|jpg|png|webp|bmp|x-ms-bmp)$/i.test(file.type || '');
    var okExt = /\.(jpe?g|png|webp|bmp)$/i.test(file.name || '');
    if (!okType && !okExt) {
      showUploadMsg('Please choose a JPG, PNG, WebP or BMP image.');
      return;
    }
    var url = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      if (state.srcUrl) URL.revokeObjectURL(state.srcUrl);
      state.file = file;
      state.img = img;
      state.srcUrl = url;
      state.srcW = img.naturalWidth || img.width;
      state.srcH = img.naturalHeight || img.height;
      state.srcBytes = file.size;
      state.srcFormat = displaySrc(fmtLabelFromMime(file.type, file.name));
      state.srcHasAlpha = detectAlpha(img);

      $('srcThumb').src = url;
      $('srcName').textContent = file.name || 'image';
      $('srcFacts').textContent = state.srcW + ' × ' + state.srcH + ' px · ' + kbText(file.size) + ' · ' + state.srcFormat;
      $('dropZone').hidden = true;
      $('sourceInfo').hidden = false;
      $('actionNote').textContent = '';
      convert();
    };
    img.onerror = function () {
      URL.revokeObjectURL(url);
      showUploadMsg('This file could not be read as an image. Please choose a JPG, PNG, WebP or BMP file.');
    };
    img.src = url;
  }

  /* ---------------------------------------------------------
     Presets & fields
     --------------------------------------------------------- */

  function applyPreset(id) {
    var p = PRESETS[id];
    if (!p) return;
    if (id !== 'custom') {
      $('wInput').value = p.w;
      $('hInput').value = p.h;
      $('minKbInput').value = p.min;
      $('maxKbInput').value = p.max;
      setRadio('outFormat', p.format);
      setRadio('fitMode', p.fit);
    }
    state.preset = id;
    $('presetNote').textContent = p.note;
    paintPresets();
    updateFormatNote();
    scheduleConvert(0);
  }

  function markCustom() {
    if (state.preset !== 'custom') {
      state.preset = 'custom';
      $('presetNote').textContent = 'Custom — edited by hand. Type any width, height, KB range and output format.';
      paintPresets();
    }
  }

  /* ---------------------------------------------------------
     Canvas drawing
     --------------------------------------------------------- */

  function drawCanvas(img, sw, sh, w, h, fit, fillWhite) {
    var c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    var ctx = c.getContext('2d');
    if (fillWhite) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
    }
    ctx.imageSmoothingEnabled = true;
    try { ctx.imageSmoothingQuality = 'high'; } catch (e) { /* ignore */ }

    if (fit === 'contain') {
      var sc = Math.min(w / sw, h / sh);
      var dw = Math.max(1, Math.round(sw * sc));
      var dh = Math.max(1, Math.round(sh * sc));
      if (dw > w) dw = w;
      if (dh > h) dh = h;
      var dx = Math.floor((w - dw) / 2);
      var dy = Math.floor((h - dh) / 2);
      ctx.drawImage(img, 0, 0, sw, sh, dx, dy, dw, dh);
    } else if (fit === 'exact') {
      ctx.drawImage(img, 0, 0, sw, sh, 0, 0, w, h);
    } else { // cover crop
      var s2 = Math.max(w / sw, h / sh);
      var cw = w / s2;
      var ch = h / s2;
      var sx = (sw - cw) / 2;
      var sy = (sh - ch) / 2;
      ctx.drawImage(img, sx, sy, cw, ch, 0, 0, w, h);
    }
    return c;
  }

  /* ---------------------------------------------------------
     Encoders
     --------------------------------------------------------- */

  function toBlob(canvas, mime, q) {
    return new Promise(function (resolve) {
      try {
        if (q === undefined) canvas.toBlob(resolve, mime);
        else canvas.toBlob(resolve, mime, q);
      } catch (e) { resolve(null); }
    });
  }

  function webpSupported() {
    if (state.webpOk != null) return Promise.resolve(state.webpOk);
    return new Promise(function (resolve) {
      try {
        var c = document.createElement('canvas');
        c.width = 2;
        c.height = 2;
        c.toBlob(function (b) {
          state.webpOk = !!(b && b.type === 'image/webp');
          resolve(state.webpOk);
        }, 'image/webp', 0.8);
      } catch (e) {
        state.webpOk = false;
        resolve(false);
      }
    });
  }

  // Binary search on quality: the largest quality whose file is still <= maxBytes.
  async function encodeLossy(canvas, mime, maxBytes) {
    var hiBlob = await toBlob(canvas, mime, 1.0);
    if (!hiBlob) throw new Error('The browser could not encode this image.');
    if (maxBytes <= 0) {
      var dflt = await toBlob(canvas, mime, 0.92);
      return { blob: dflt || hiBlob, quality: 0.92 };
    }
    if (hiBlob.size <= maxBytes) return { blob: hiBlob, quality: 1.0 };
    var loBlob = await toBlob(canvas, mime, 0.01);
    if (!loBlob) throw new Error('The browser could not encode this image.');
    if (loBlob.size > maxBytes) return { blob: loBlob, quality: 0.01, over: true };

    var lo = 0.01;
    var hi = 1.0;
    var best = loBlob;
    var bestQ = 0.01;
    for (var i = 0; i < 10; i++) {
      var mid = (lo + hi) / 2;
      var b = await toBlob(canvas, mime, mid);
      if (!b) break;
      if (b.size <= maxBytes) {
        best = b;
        bestQ = mid;
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return { blob: best, quality: bestQ };
  }

  // 24-bit uncompressed BMP (BITMAPFILEHEADER + BITMAPINFOHEADER), bottom-up BGR.
  function encodeBmp(canvas, w, h) {
    var ctx = canvas.getContext('2d');
    var data = ctx.getImageData(0, 0, w, h).data;
    var rowSize = Math.ceil((w * 3) / 4) * 4;
    var pixelSize = rowSize * h;
    var fileSize = 54 + pixelSize;
    var buf = new ArrayBuffer(fileSize);
    var u8 = new Uint8Array(buf);
    var dv = new DataView(buf);

    u8[0] = 0x42; // 'B'
    u8[1] = 0x4D; // 'M'
    dv.setUint32(2, fileSize, true);
    dv.setUint32(6, 0, true);
    dv.setUint32(10, 54, true);
    dv.setUint32(14, 40, true);
    dv.setInt32(18, w, true);
    dv.setInt32(22, h, true); // positive height = bottom-up rows
    dv.setUint16(26, 1, true);
    dv.setUint16(28, 24, true);
    dv.setUint32(30, 0, true); // BI_RGB
    dv.setUint32(34, pixelSize, true);
    dv.setInt32(38, 2835, true); // 72 dpi
    dv.setInt32(42, 2835, true);
    dv.setUint32(46, 0, true);
    dv.setUint32(50, 0, true);

    for (var y = 0; y < h; y++) {
      var srcRow = (h - 1 - y) * w * 4;
      var dst = 54 + y * rowSize;
      for (var x = 0; x < w; x++) {
        var si = srcRow + x * 4;
        var di = dst + x * 3;
        u8[di] = data[si + 2];
        u8[di + 1] = data[si + 1];
        u8[di + 2] = data[si];
      }
    }
    return new Blob([buf], { type: 'image/bmp' });
  }

  // Add standards-compliant JPEG COM (comment) segments filled with spaces so a
  // file that is below the minimum KB reaches it without touching the pixels.
  function padJpegToBytes(buffer, targetBytes) {
    var src = new Uint8Array(buffer);
    if (src.length >= targetBytes || src.length < 4 || src[0] !== 0xFF || src[1] !== 0xD8) return src;
    var extra = targetBytes - src.length;
    if (extra < 4) return src;

    var k = Math.ceil(extra / 65537); // each COM adds 4 header bytes + up to 65533 content bytes
    var rem = extra - 4 * k;
    var out = new Uint8Array(targetBytes);
    out[0] = 0xFF;
    out[1] = 0xD8;
    var pos = 2;
    for (var i = 0; i < k; i++) {
      var chunk = Math.min(rem, 65533);
      rem -= chunk;
      out[pos++] = 0xFF;
      out[pos++] = 0xFE;
      var len = chunk + 2;
      out[pos++] = (len >> 8) & 0xFF;
      out[pos++] = len & 0xFF;
      out.fill(0x20, pos, pos + chunk);
      pos += chunk;
    }
    out.set(src.subarray(2), pos);
    return out;
  }

  // Minimal PDF 1.4: one page, the JPEG drawn to fill it (1 px = 1 pt).
  function buildPdf(jpegBytes, w, h) {
    var enc = new TextEncoder();
    var chunks = [];
    var pos = 0;
    function put(x) {
      var b = (typeof x === 'string') ? enc.encode(x) : x;
      chunks.push(b);
      pos += b.length;
    }
    var offsets = [0, 0, 0, 0, 0, 0];

    put('%PDF-1.4\n');
    put(new Uint8Array([0x25, 0xE2, 0xE3, 0xCF, 0xD3, 0x0A])); // binary marker comment

    offsets[1] = pos;
    put('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
    offsets[2] = pos;
    put('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
    offsets[3] = pos;
    put('3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + w + ' ' + h + '] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>\nendobj\n');

    var content = 'q\n' + w + ' 0 0 ' + h + ' 0 0 cm\n/Im0 Do\nQ\n';
    offsets[4] = pos;
    put('4 0 obj\n<< /Length ' + content.length + ' >>\nstream\n' + content + 'endstream\nendobj\n');

    offsets[5] = pos;
    put('5 0 obj\n<< /Type /XObject /Subtype /Image /Width ' + w + ' /Height ' + h +
      ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + jpegBytes.length + ' >>\nstream\n');
    put(jpegBytes);
    put('\nendstream\nendobj\n');

    var xrefPos = pos;
    var xref = 'xref\n0 6\n0000000000 65535 f \n';
    for (var i = 1; i <= 5; i++) {
      xref += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
    }
    put(xref);
    put('trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xrefPos + '\n%%EOF\n');

    return new Blob(chunks, { type: 'application/pdf' });
  }

  async function jpegBytesForPdf(r) {
    if (r.format === 'jpg') {
      return new Uint8Array(await r.blob.arrayBuffer());
    }
    // Flatten transparency onto white and encode as JPEG for embedding.
    var c = document.createElement('canvas');
    c.width = r.w;
    c.height = r.h;
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, r.w, r.h);
    ctx.drawImage(r.canvas, 0, 0);
    var b = await toBlob(c, 'image/jpeg', 0.92);
    if (!b) throw new Error('The browser could not encode the image for PDF.');
    return new Uint8Array(await b.arrayBuffer());
  }

  function filenameFor(r) {
    if (r.format === 'jpg') return 'resized-photo-' + Math.max(1, Math.round(r.bytes / 1024)) + 'kb.jpg';
    return 'converted-photo.' + r.format;
  }

  function downloadBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      URL.revokeObjectURL(url);
      if (a.parentNode) a.parentNode.removeChild(a);
    }, 1500);
  }

  /* ---------------------------------------------------------
     The conversion itself
     --------------------------------------------------------- */

  function scheduleConvert(delay) {
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(function () {
      state.timer = null;
      convert();
    }, delay == null ? 300 : delay);
  }

  function convert() {
    if (!state.img) {
      $('actionNote').textContent = 'Choose an image first.';
      return;
    }
    var s = readSettings();
    if (!s.w || !s.h) {
      $('actionNote').textContent = 'Enter a width and height in pixels (1–8000).';
      return;
    }
    if (s.max > 0 && s.min > s.max) {
      $('actionNote').textContent = 'The minimum (' + s.min + ' KB) is higher than the maximum (' + s.max + ' KB). Lower the minimum or raise the maximum.';
      return;
    }
    var seq = ++state.seq;
    $('actionNote').textContent = 'Converting…';
    setTimeout(function () {
      runConvert(s, seq).catch(function (err) {
        if (seq !== state.seq) return;
        $('actionNote').textContent = 'Something went wrong while converting: ' + (err && err.message ? err.message : 'unknown error');
      });
    }, 16);
  }

  async function runConvert(s, seq) {
    var fmt = s.format;
    // JPG and BMP always get a white background; PNG and WebP keep transparency
    // when the source has an alpha channel, and get white padding otherwise.
    var fillWhite = !((fmt === 'png' || fmt === 'webp') && state.srcHasAlpha);

    var canvas = drawCanvas(state.img, state.srcW, state.srcH, s.w, s.h, s.fit, fillWhite);
    var minBytes = s.min * 1024;
    var maxBytes = s.max * 1024;

    var blob = null;
    var quality = null;
    var over = false;

    if (fmt === 'png') {
      blob = await toBlob(canvas, 'image/png');
      if (!blob) throw new Error('PNG encoding is not supported in this browser.');
    } else if (fmt === 'bmp') {
      blob = encodeBmp(canvas, s.w, s.h);
    } else if (fmt === 'webp') {
      var ok = await webpSupported();
      if (seq !== state.seq) return;
      if (!ok) {
        $('actionNote').textContent = 'This browser cannot save WebP. Please choose JPG, PNG or BMP.';
        return;
      }
      var rw = await encodeLossy(canvas, 'image/webp', maxBytes);
      blob = rw.blob;
      quality = rw.quality;
      over = !!rw.over;
    } else {
      var rj = await encodeLossy(canvas, 'image/jpeg', maxBytes);
      blob = rj.blob;
      quality = rj.quality;
      over = !!rj.over;
    }

    if (seq !== state.seq) return;

    if ((fmt === 'png' || fmt === 'bmp') && maxBytes > 0 && blob.size > maxBytes) over = true;

    // JPEG: if the best-quality file is below the requested minimum, pad it with
    // a JPEG comment segment so it lands inside the KB range.
    var padded = null;
    if (fmt === 'jpg' && minBytes > 0 && blob.size < minBytes && (maxBytes === 0 || minBytes <= maxBytes)) {
      var before = blob.size;
      var paddedBytes = padJpegToBytes(await blob.arrayBuffer(), Math.ceil(minBytes));
      blob = new Blob([paddedBytes], { type: 'image/jpeg' });
      padded = { from: before, to: blob.size };
      if (seq !== state.seq) return;
    }

    var under = minBytes > 0 && blob.size < minBytes;
    if (!over && maxBytes > 0 && blob.size > maxBytes) over = true;

    state.result = {
      blob: blob,
      canvas: canvas,
      w: s.w,
      h: s.h,
      bytes: blob.size,
      format: fmt,
      quality: quality,
      padded: padded,
      over: over,
      under: under
    };

    renderResult(s);
    $('actionNote').textContent = '';

    track('tool_resize_done', {
      preset: state.preset,
      format_in: state.srcFormat,
      format_out: LABEL[fmt],
      width: s.w,
      height: s.h,
      kb: kbOneDecimal(blob.size),
      within_target: (over || under) ? 'no' : 'yes'
    });
  }

  /* ---------------------------------------------------------
     Showing the result
     --------------------------------------------------------- */

  function renderResult(s) {
    var r = state.result;
    if (!r) return;

    $('resultCard').hidden = false;

    $('origPreview').src = state.srcUrl;
    $('origMeta').textContent = state.srcW + ' × ' + state.srcH + ' px · ' + kbText(state.srcBytes) + ' · ' + state.srcFormat;

    if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
    state.resultUrl = URL.createObjectURL(r.blob);
    $('outPreview').src = state.resultUrl;
    $('outMeta').textContent = r.w + ' × ' + r.h + ' px · ' + kbText(r.bytes) + ' · ' + LABEL[r.format];

    $('fmtBadge').textContent = state.srcFormat + ' → ' + LABEL[r.format];

    var maxBytes = s.max * 1024;
    var minBytes = s.min * 1024;
    var msg = '';
    var warn = false;
    var note = '';

    if (r.over) {
      warn = true;
      if (r.format === 'png') {
        msg = '⚠ ' + kbText(r.bytes) + ' — over the ' + s.max + ' KB limit. PNG is lossless, so quality cannot be lowered: switch to JPG or WebP, or press “Reduce resolution to fit PNG limit”.';
      } else if (r.format === 'bmp') {
        msg = '⚠ ' + kbText(r.bytes) + ' — over the ' + s.max + ' KB limit. BMP is uncompressed (' + r.w + ' × ' + r.h + ' × 3 bytes), so choose JPG or WebP when a KB limit applies.';
      } else {
        msg = '⚠ ' + kbText(r.bytes) + ' — over the ' + s.max + ' KB limit even at the lowest quality. Try a slightly smaller width and height.';
      }
    } else if (r.under) {
      warn = true;
      var lossless = r.format === 'png' ? 'PNG' : r.format === 'bmp' ? 'BMP' : 'WebP';
      msg = '⚠ ' + kbText(r.bytes) + ' — below the ' + s.min + ' KB minimum. ' + lossless + ' cannot be padded; switch the format to JPG to reach the minimum.';
    } else if (minBytes > 0 && maxBytes > 0) {
      msg = '✓ ' + kbText(r.bytes) + ' — within the ' + s.min + '–' + s.max + ' KB target.';
    } else if (maxBytes > 0) {
      msg = '✓ ' + kbText(r.bytes) + ' — under the ' + s.max + ' KB limit.';
    } else if (minBytes > 0) {
      msg = '✓ ' + kbText(r.bytes) + ' — above the ' + s.min + ' KB minimum.';
    } else {
      msg = '✓ ' + kbText(r.bytes) + ' — no KB limit set.';
    }

    var statusEl = $('resultStatus');
    statusEl.textContent = msg;
    statusEl.classList.toggle('is-warn', warn);

    if (r.padded) {
      note = 'The highest-quality JPG was only ' + kbText(r.padded.from) + ', so a standards-compliant JPEG comment (spaces) was added to reach ' + kbText(r.padded.to) + '. The pixels are unchanged.';
    } else if (r.quality != null && !r.over && (r.format === 'jpg' || r.format === 'webp')) {
      note = 'Quality ' + Math.round(r.quality * 100) + '% (auto-adjusted to meet the KB range).';
    } else if (r.format === 'bmp') {
      note = 'Uncompressed 24-bit BMP: ' + r.w + ' × ' + r.h + ' px × 3 bytes + a 54-byte header.';
    } else if (r.format === 'png') {
      note = 'Lossless PNG — no quality setting. 1 KB is counted as 1,024 bytes.';
    }

    var noteEl = $('resultNote');
    noteEl.textContent = note;
    noteEl.hidden = !note;

    var name = filenameFor(r);
    $('downloadBtn').textContent = 'Download ' + LABEL[r.format];
    $('downloadBtn').disabled = false;
    $('pdfBtn').textContent = 'Download as PDF';
    $('pdfBtn').disabled = false;
    $('resultFilename').textContent = 'Image file: ' + name + ' · PDF file: converted-photo.pdf';
    $('shrinkBtn').hidden = !(r.format === 'png' && r.over && !!state.img);
  }

  /* ---------------------------------------------------------
     Downloads
     --------------------------------------------------------- */

  function onDownloadImage() {
    var r = state.result;
    if (!r) return;
    var name = filenameFor(r);
    downloadBlob(r.blob, name);
    $('actionNote').textContent = 'Saved ' + name;
    track('tool_download', {
      type: 'image',
      format: LABEL[r.format],
      format_in: state.srcFormat,
      preset: state.preset,
      kb: kbOneDecimal(r.bytes),
      filename: name
    });
  }

  async function onDownloadPdf() {
    var r = state.result;
    if (!r) return;
    var btn = $('pdfBtn');
    btn.disabled = true;
    try {
      var jpeg = await jpegBytesForPdf(r);
      var pdf = buildPdf(jpeg, r.w, r.h);
      downloadBlob(pdf, 'converted-photo.pdf');
      $('actionNote').textContent = 'Saved converted-photo.pdf';
      track('tool_download', {
        type: 'pdf',
        format: 'PDF',
        format_in: state.srcFormat,
        preset: state.preset,
        kb: kbOneDecimal(pdf.size),
        filename: 'converted-photo.pdf'
      });
    } catch (err) {
      $('actionNote').textContent = 'Could not create the PDF: ' + (err && err.message ? err.message : 'unknown error');
    }
    btn.disabled = false;
  }

  /* ---------------------------------------------------------
     PNG: step the resolution down until a lossless file fits
     --------------------------------------------------------- */

  async function onShrinkPng() {
    if (!state.img || !state.result) return;
    var s = readSettings();
    var maxBytes = s.max * 1024;
    if (maxBytes <= 0) return;
    var btn = $('shrinkBtn');
    btn.disabled = true;
    $('actionNote').textContent = 'Reducing resolution to fit…';
    var seq = ++state.seq;
    try {
      var scale = 1;
      var curW = s.w;
      var curH = s.h;
      var fillWhite = !state.srcHasAlpha;
      var blob = null;
      var curCanvas = null;
      for (var i = 0; i < 60; i++) {
        scale *= 0.94;
        curW = Math.max(16, Math.floor(s.w * scale));
        curH = Math.max(16, Math.floor(s.h * scale));
        if (curW <= 16 || curH <= 16) break;
        curCanvas = drawCanvas(state.img, state.srcW, state.srcH, curW, curH, s.fit, fillWhite);
        blob = await toBlob(curCanvas, 'image/png');
        if (seq !== state.seq) return;
        if (blob && blob.size <= maxBytes) break;
      }
      if (!blob || blob.size > maxBytes) {
        $('actionNote').textContent = 'Could not fit the PNG under ' + s.max + ' KB by reducing resolution. Please switch to JPG or WebP.';
        btn.disabled = false;
        return;
      }
      $('wInput').value = curW;
      $('hInput').value = curH;
      state.preset = 'custom';
      paintPresets();
      $('presetNote').textContent = 'PNG reduced to ' + curW + ' × ' + curH + ' px (from ' + s.w + ' × ' + s.h + ' px) so the lossless file fits ' + s.max + ' KB.';
      state.result = {
        blob: blob,
        canvas: curCanvas,
        w: curW,
        h: curH,
        bytes: blob.size,
        format: 'png',
        quality: null,
        padded: null,
        over: false,
        under: (s.min > 0 && blob.size < s.min * 1024)
      };
      renderResult(readSettings());
      $('actionNote').textContent = 'Reduced to ' + curW + ' × ' + curH + ' px to fit the PNG limit.';
      track('tool_resize_done', {
        preset: 'custom',
        format_in: state.srcFormat,
        format_out: 'PNG',
        width: curW,
        height: curH,
        kb: kbOneDecimal(blob.size),
        within_target: (s.min > 0 && blob.size < s.min * 1024) ? 'no' : 'yes',
        action: 'shrink_png'
      });
    } catch (err) {
      $('actionNote').textContent = 'Could not reduce the PNG: ' + (err && err.message ? err.message : 'unknown error');
    }
    btn.disabled = false;
  }

  /* ---------------------------------------------------------
     Wiring
     --------------------------------------------------------- */

  $('pickBtn').addEventListener('click', function (e) {
    e.stopPropagation();
    $('fileInput').click();
  });
  $('changeBtn').addEventListener('click', function () {
    $('fileInput').click();
  });
  $('dropZone').addEventListener('click', function (e) {
    if (e.target && e.target.closest && e.target.closest('button')) return;
    $('fileInput').click();
  });
  $('fileInput').addEventListener('change', function () {
    var f = this.files && this.files[0];
    if (f) openFile(f);
    this.value = '';
  });

  ['dragenter', 'dragover'].forEach(function (ev) {
    $('dropZone').addEventListener(ev, function (e) {
      e.preventDefault();
      e.stopPropagation();
      $('dropZone').classList.add('is-drag');
    });
  });
  ['dragleave', 'dragend'].forEach(function (ev) {
    $('dropZone').addEventListener(ev, function (e) {
      e.preventDefault();
      $('dropZone').classList.remove('is-drag');
    });
  });
  $('dropZone').addEventListener('drop', function (e) {
    e.preventDefault();
    e.stopPropagation();
    $('dropZone').classList.remove('is-drag');
    var dt = e.dataTransfer;
    if (dt && dt.files && dt.files[0]) openFile(dt.files[0]);
  });
  window.addEventListener('dragover', function (e) { e.preventDefault(); });
  window.addEventListener('drop', function (e) { e.preventDefault(); });

  $$('.preset-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      applyPreset(btn.getAttribute('data-preset'));
    });
  });

  ['wInput', 'hInput', 'minKbInput', 'maxKbInput'].forEach(function (id) {
    $(id).addEventListener('input', function () {
      markCustom();
      scheduleConvert(350);
    });
  });
  $$('input[name="outFormat"]').forEach(function (el) {
    el.addEventListener('change', function () {
      updateFormatNote();
      scheduleConvert(0);
    });
  });
  $$('input[name="fitMode"]').forEach(function (el) {
    el.addEventListener('change', function () {
      markCustom();
      scheduleConvert(0);
    });
  });

  $('resizeBtn').addEventListener('click', function () { convert(); });
  $('downloadBtn').addEventListener('click', onDownloadImage);
  $('pdfBtn').addEventListener('click', function () { onDownloadPdf(); });
  $('shrinkBtn').addEventListener('click', function () { onShrinkPng(); });

  // Initial paint
  paintPresets();
  updateFormatNote();
})();
