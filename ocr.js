/* Yard finder: reading a plate in a camera frame.
   Published (the page uses these; tell the Project Agent before changing them):
     YFOcr.init(base?)                   -> Promise: the one Tesseract worker (vendor/tesseract/ by default)
     YFOcr.readPlate(source, box, plates) -> Promise<{hit: {plate, d} | null, text, candidates, chars, fits, clear, read}>, never rejects.
         clear/read: no hit, but a reading clear enough to act on (see clearRead); read is that plate, '' otherwise.
         source: video, image or canvas; box {x, y, w, h} in its own pixels; plates: the list's plates.
         hit only when exactly ONE list plate fits; chars 0 = no plate found in the box.
     YFOcr.busy()                        -> true while a read runs
   How: clean() finds the plate's characters (below), then Tesseract reads the clean line several ways; every place of a list plate
   (same number of characters) needs a reading for it and strictly more votes for than against: the whole-line reads lined up with the
   plate (2 votes when nearly all agree), the character read on its own (digits only / letters only), and its shape (a 0's hole or two
   sides; a straight left edge for K E D..., which rules out X Y Z). Look-alikes count only across kinds. Two plates as good = no answer.
   A read that takes over 20 s drops the worker (a new one starts next time).
   clean(src, sx, sy, sw, sh) -> {canvas, chars, groups, angle} or null
     src is a video, image or canvas; (sx, sy, sw, sh) is the part of it inside the plate box.
     1. grey, with the blue EU strip (and its D) made white
     2. local threshold (copes with shade, wet plates, sun)
     3. dark shapes; the plate's characters are the largest group of shapes of the SAME height on one straight line.
        That drops the EU "D", the round stickers (half height, coloured), the dealer text under the plate (small), the frame (too wide).
     4. a tilted plate is turned level and found again
     5. the characters are drawn again, black on white, evenly sized, with a wide gap where the plate has one (the sticker gap, the space),
        which is what Tesseract reads best (one line). */
(function (root) {
  'use strict';
  var WORK_W = 1000, CHAR_H = 72, PAD = 48;

  function draw(src, sx, sy, sw, sh, angle, shear, tall, slope, ww) {
    var w = ww || WORK_W, scale = w / sw, h = Math.max(8, Math.round(sh * scale * (tall || 1)));   // tall: a plate seen from above or below is squat
    var c = document.createElement('canvas'); c.width = w; c.height = h;
    var g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
    if (shear) g.transform(1, 0, shear, 1, -shear * h / 2, 0);   // a plate seen from the side: its letters lean; upright again (after the turn)
    if (angle) { g.translate(w / 2, h / 2); g.rotate(-angle); g.translate(-w / 2, -h / 2); }
    if (slope) g.transform(1, -slope, 0, 1, 0, slope * w / 2);   // a plate seen at an angle: its line slopes, its letters stay upright; level the line only
    g.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
    return g.getImageData(0, 0, w, h);
  }

  function binarise(img) {                               // grey + saturation; dark = clearly darker than its surroundings
    var w = img.width, h = img.height, d = img.data, n = w * h;
    var L = new Float32Array(n), sat = new Float32Array(n), i, x, y;
    for (i = 0; i < n; i++) {
      var r = d[i * 4], gg = d[i * 4 + 1], b = d[i * 4 + 2];
      var mx = Math.max(r, gg, b), mn = Math.min(r, gg, b);
      sat[i] = (mx - mn) / 255;                         // colour strength (not a ratio: dark letters in warm light stay "not coloured")
      L[i] = (b - Math.max(r, gg) > 45 && b > 95) ? 255 : 0.299 * r + 0.587 * gg + 0.114 * b;   // the EU strip (a strong blue): white
    }
    var I = new Float64Array((w + 1) * (h + 1));          // integral image for the local mean
    for (y = 0; y < h; y++) {
      var row = 0;
      for (x = 0; x < w; x++) { row += L[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row; }
    }
    var R = Math.max(6, Math.round(Math.min(w, h) / 4)), dark = new Uint8Array(n);
    for (y = 0; y < h; y++) {
      var y0 = Math.max(0, y - R), y1 = Math.min(h, y + R + 1);
      for (x = 0; x < w; x++) {
        var x0 = Math.max(0, x - R), x1 = Math.min(w, x + R + 1);
        var s = I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0];
        var m = s / ((x1 - x0) * (y1 - y0)), v = L[y * w + x];
        dark[y * w + x] = (v < m * 0.78 && v < 150) ? 1 : 0;
      }
    }
    unframe(dark, w, h);
    return { w: w, h: h, dark: dark, core: erode(dark, w, h), sat: sat, L: L };
  }

  function unframe(m, w, h, maxH, maxV) {               // the frame, the holder and the box edges: long straight dark runs, which no letter has
    var x, y, s;
    maxH = Math.round(maxH || w * 0.3); maxV = Math.round(maxV || h * 0.85);
    for (y = 0; y < h; y++) {
      for (x = 0; x <= w; x++) {
        if (x < w && m[y * w + x]) { if (s === undefined) s = x; continue; }
        if (s !== undefined && x - s > maxH) for (var k = s; k < x; k++) m[y * w + k] = 2;
        s = undefined;
      }
    }
    for (x = 0; x < w; x++) {
      s = undefined;
      for (y = 0; y <= h; y++) {
        if (y < h && m[y * w + x]) { if (s === undefined) s = y; continue; }
        if (s !== undefined && y - s > maxV) for (var k2 = s; k2 < y; k2++) m[k2 * w + x] = 2;
        s = undefined;
      }
    }
    for (var i = 0; i < w * h; i++) if (m[i] === 2) m[i] = 0;
  }

  function erode(m, w, h) {                              // 3x3: a letter touching the plate frame by a thin link comes loose
    var o = new Uint8Array(w * h);
    for (var y = 1; y < h - 1; y++) for (var x = 1; x < w - 1; x++) {
      var i = y * w + x;
      o[i] = m[i] & m[i - 1] & m[i + 1] & m[i - w] & m[i + w] & m[i - w - 1] & m[i - w + 1] & m[i + w - 1] & m[i + w + 1];
    }
    return o;
  }

  function shapes(b) {                                   // 8-connected dark shapes (found on the eroded mask, then grown back): box, pixels, colour
    var w = b.w, h = b.h, lab = new Int32Array(w * h), out = [], stack = new Int32Array(w * h), id = 0, core = b.core;
    for (var p0 = 0; p0 < w * h; p0++) {
      if (!core[p0] || lab[p0]) continue;
      id++; var sp = 0, x0 = w, y0 = h, x1 = -1, y1 = -1, cnt = 0, ss = 0;
      stack[sp++] = p0; lab[p0] = id;
      while (sp) {
        var p = stack[--sp], x = p % w, y = (p - x) / w;
        cnt++; ss += b.sat[p];
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (var dy = -1; dy <= 1; dy++) {
          var yy = y + dy; if (yy < 0 || yy >= h) continue;
          for (var dx = -1; dx <= 1; dx++) {
            var xx = x + dx; if (xx < 0 || xx >= w) continue;
            var q = yy * w + xx;
            if (core[q] && !lab[q]) { lab[q] = id; stack[sp++] = q; }
          }
        }
      }
      out.push({ id: id, n: 0, ss: 0 });
    }
    for (var g = 0; g < 1; g++) {                        // grow each shape back by one pixel, only onto dark pixels
      var add = [];
      for (var y2 = 1; y2 < h - 1; y2++) for (var x2 = 1; x2 < w - 1; x2++) {
        var i2 = y2 * w + x2;
        if (!b.dark[i2] || lab[i2]) continue;
        var l = lab[i2 - 1] || lab[i2 + 1] || lab[i2 - w] || lab[i2 + w];
        if (l) add.push(i2, l);
      }
      for (var a2 = 0; a2 < add.length; a2 += 2) lab[add[a2]] = add[a2 + 1];
    }
    var box = out.map(function (k) { return { id: k.id, x0: w, y0: h, x1: -1, y1: -1, n: 0, ss: 0 }; });
    for (var pp = 0; pp < w * h; pp++) {
      var L2 = lab[pp]; if (!L2) continue;
      var k2 = box[L2 - 1], xx2 = pp % w, yy2 = (pp - xx2) / w;
      k2.n++; k2.ss += b.sat[pp];
      if (xx2 < k2.x0) k2.x0 = xx2; if (xx2 > k2.x1) k2.x1 = xx2; if (yy2 < k2.y0) k2.y0 = yy2; if (yy2 > k2.y1) k2.y1 = yy2;
    }
    out = box.filter(function (k) { return k.n; }).map(function (k) {
      var bs = 0, bn = 0;                                // how bright the background inside its box is (a letter sits on the white plate)
      for (var yy3 = k.y0; yy3 <= k.y1; yy3 += 2) for (var xx3 = k.x0; xx3 <= k.x1; xx3 += 2) {
        var i3 = yy3 * w + xx3; if (lab[i3] !== k.id) { bs += b.L[i3]; bn++; }
      }
      return { bg: bn ? bs / bn : 0, id: k.id, x0: k.x0, y0: k.y0, x1: k.x1, y1: k.y1, w: k.x1 - k.x0 + 1, h: k.y1 - k.y0 + 1, n: k.n, sat: k.ss / k.n, cx: (k.x0 + k.x1) / 2, cy: (k.y0 + k.y1) / 2 };
    });
    return { list: out, lab: lab };
  }

  function mergeStacked(list, lab) {                   // a worn letter in two pieces one above the other (a 0 with a gap): one shape again
    list = list.slice().sort(function (p, q) { return p.x0 - q.x0; });
    for (var i = 0; i < list.length; i++) {
      for (var j = i + 1; j < list.length; j++) {
        var p = list[i], q = list[j];
        if (!p || !q) continue;
        var ov = Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0), narrow = Math.min(p.w, q.w);
        if (ov < narrow * 0.6) continue;
        var uh = Math.max(p.y1, q.y1) - Math.min(p.y0, q.y0) + 1;
        var vgap = Math.max(p.y0, q.y0) - Math.min(p.y1, q.y1);
        if (vgap > uh * 0.06 || Math.max(p.h, q.h) < uh * 0.45) continue;   // the two round stickers (apart, equal halves) stay apart
        var u = { id: p.id, x0: Math.min(p.x0, q.x0), y0: Math.min(p.y0, q.y0), x1: Math.max(p.x1, q.x1), y1: Math.max(p.y1, q.y1),
                  n: p.n + q.n, sat: (p.sat * p.n + q.sat * q.n) / (p.n + q.n), bg: (p.bg * p.n + q.bg * q.n) / (p.n + q.n), ids: (p.ids || [p.id]).concat(q.ids || [q.id]) };
        u.w = u.x1 - u.x0 + 1; u.h = u.y1 - u.y0 + 1; u.cx = (u.x0 + u.x1) / 2; u.cy = (u.y0 + u.y1) / 2;
        list[i] = u; list[j] = null;
      }
    }
    return list.filter(Boolean);
  }

  function isZero(lab, W, c) {                         // the plate font's 0: one tall middle hole, or two (its short slash) overlapping in height
    var w = c.w + 2, h = c.h + 2, ids = c.ids || [c.id], ink = new Uint8Array(w * h), seen = new Uint8Array(w * h), x, y;
    for (y = 0; y < c.h; y++) for (x = 0; x < c.w; x++) if (ids.indexOf(lab[(c.y0 + y) * W + c.x0 + x]) >= 0) ink[(y + 1) * w + x + 1] = 1;
    for (var g = 0, G = Math.max(2, Math.round(c.h * 0.06)); g < G; g++) {   // close the 0's notch (its slash) and worn gaps first
      var nx = ink.slice();
      for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) { var i = y * w + x; if (!ink[i] && (ink[i - 1] || ink[i + 1] || ink[i - w] || ink[i + w])) nx[i] = 1; }
      ink = nx;
    }
    var holes = [], stack = [];
    for (var p0 = 0; p0 < w * h; p0++) {
      if (ink[p0] || seen[p0]) continue;
      var y0 = h, y1 = -1, x0 = w, x1 = -1, cnt = 0, edge = false;
      stack.push(p0); seen[p0] = 1;
      while (stack.length) {
        var p = stack.pop(), px = p % w, py = (p - px) / w; cnt++;
        if (px === 0 || py === 0 || px === w - 1 || py === h - 1) edge = true;
        if (py < y0) y0 = py; if (py > y1) y1 = py; if (px < x0) x0 = px; if (px > x1) x1 = px;
        [p - 1, p + 1, p - w, p + w].forEach(function (q) { if (q >= 0 && q < w * h && !ink[q] && !seen[q] && Math.abs((q % w) - px) <= 1) { seen[q] = 1; stack.push(q); } });
      }
      if (!edge && cnt > c.w * c.h * 0.02) holes.push({ y0: y0, y1: y1, x0: x0, x1: x1 });
    }
    if (!holes.length || holes.length > 2 || c.w >= c.h * 0.85) return false;
    var top = Math.min.apply(null, holes.map(function (o) { return o.y0; })), bot = Math.max.apply(null, holes.map(function (o) { return o.y1; }));
    var span = (bot - top + 1) / c.h, mid = ((top + bot) / 2 - 1) / c.h;
    if (span <= 0.55 || mid <= 0.38 || mid >= 0.62) return false;
    if (holes.length === 1) return true;
    var ov = Math.min(holes[0].y1, holes[1].y1) - Math.max(holes[0].y0, holes[1].y0);   // the slashed 0: two holes side by side, overlapping in height;
    return ov > c.h * 0.2;                                                                 // an 8's two holes sit one above the other
  }

  function twoSided(lab, W, c) {                       // the 0 by its rows: across the middle half nearly every row has a stroke at the left
    var ids = c.ids || [c.id], all = 0, okAll = 0, mid = 0, okMid = 0;   // and one at the right with paper between (a 6 has one stroke in its
    for (var y = Math.round(c.h * 0.25); y < Math.round(c.h * 0.75); y++) {   // upper middle, an 8 one at its waist); scale-free, and a
      var runs = [], on = false;                                          // notch that opens the hole does not matter
      for (var x = 0; x < c.w; x++) {
        var k = ids.indexOf(lab[(c.y0 + y) * W + c.x0 + x]) >= 0;
        if (k && !on) runs.push([x, x]); if (k) runs[runs.length - 1][1] = x; on = k;
      }
      var ok = runs.length >= 2 && runs[0][0] < c.w * 0.3 && runs[runs.length - 1][1] > c.w * 0.7, f = (y / c.h);
      all++; if (ok) okAll++;
      if (f >= 0.4 && f < 0.6) { mid++; if (ok) okMid++; }
    }
    return all > 6 && okAll >= all * 0.9 && okMid >= mid * 0.9 && c.w < c.h * 0.85;
  }

  /* ---- the shape of one character: what it plainly is among the look-alikes Tesseract mixes up on this font (measured on the
     real tuning photos: no false proof among 450 characters) */
  function shapeOf(ink, w, h) {
    var L = [], R = [];
    for (var y = Math.floor(h * 0.1); y < Math.floor(h * 0.9); y++) {
      var a = -1, b = -1;
      for (var x = 0; x < w; x++) if (ink(x, y)) { if (a < 0) a = x; b = x; }
      if (a >= 0) { L.push([y / h, a / w]); R.push([y / h, b / w]); }
    }
    function fit(P) {
      var n = P.length, sy = 0, sx = 0, syy = 0, sxy = 0;
      if (n < 4) return [0, 1];
      P.forEach(function (q) { sy += q[0]; sx += q[1]; syy += q[0] * q[0]; sxy += q[0] * q[1]; });
      var den = n * syy - sy * sy, k = den ? (n * sxy - sy * sx) / den : 0, b0 = (sx - k * sy) / n;
      var r = P.map(function (q) { return Math.abs(q[1] - (k * q[0] + b0)); }).sort(function (u, v) { return u - v; });
      return [k, r[Math.min(n - 1, Math.floor(0.9 * (n - 1) + 0.5))]];
    }
    var fl = fit(L), fr = fit(R);
    var g = Math.max(2, Math.round(h * 0.06)), P = g + 1, W2 = w + 2 * P, H2 = h + 2 * P, m = new Uint8Array(W2 * H2), i, x2, y2, k2;
    for (y2 = 0; y2 < h; y2++) for (x2 = 0; x2 < w; x2++) if (ink(x2, y2)) m[(y2 + P) * W2 + x2 + P] = 1;
    function step(src, grow) {
      var d = new Uint8Array(src.length);
      for (var yy = 0; yy < H2; yy++) for (var xx = 0; xx < W2; xx++) {
        var j = yy * W2 + xx, v = src[j];
        var nb = [xx > 0 ? src[j - 1] : 0, xx < W2 - 1 ? src[j + 1] : 0, yy > 0 ? src[j - W2] : 0, yy < H2 - 1 ? src[j + W2] : 0];
        d[j] = grow ? (v || nb[0] || nb[1] || nb[2] || nb[3] ? 1 : 0) : (v && nb[0] && nb[1] && nb[2] && nb[3] ? 1 : 0);
      }
      return d;
    }
    for (k2 = 0; k2 < g; k2++) m = step(m, true);
    for (k2 = 0; k2 < g; k2++) m = step(m, false);
    var seen = new Uint8Array(W2 * H2), holes = [];
    for (i = 0; i < W2 * H2; i++) {
      if (m[i] || seen[i]) continue;
      var st = [i], y0 = H2, y1 = -1, cnt = 0, edge = false; seen[i] = 1;
      while (st.length) {
        var p = st.pop(), px = p % W2, py = (p - px) / W2; cnt++;
        if (px === 0 || py === 0 || px === W2 - 1 || py === H2 - 1) edge = true;
        if (py < y0) y0 = py; if (py > y1) y1 = py;
        if (px > 0 && !m[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; st.push(p - 1); }
        if (px < W2 - 1 && !m[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; st.push(p + 1); }
        if (py > 0 && !m[p - W2] && !seen[p - W2]) { seen[p - W2] = 1; st.push(p - W2); }
        if (py < H2 - 1 && !m[p + W2] && !seen[p + W2]) { seen[p + W2] = 1; st.push(p + W2); }
      }
      if (!edge && cnt >= w * h * 0.02) holes.push([(y0 - P) / h, (y1 - P) / h]);
    }
    holes.sort(function (u, v) { return u[0] - v[0]; });
    function span(a, b) {
      var lo = w, hi = -1, y0 = Math.floor(h * a), y1 = Math.max(y0 + 1, Math.floor(h * b));
      for (var yy = y0; yy < y1 && yy < h; yy++) for (var xx = 0; xx < w; xx++) if (ink(xx, yy)) { if (xx < lo) lo = xx; if (xx > hi) hi = xx; }
      return hi < 0 ? 0 : (hi - lo + 1) / w;
    }
    var mid = 0;                                       // ink runs across the middle (H: its crossbar, one run; M N: three)
    for (var yy = Math.floor(h * 0.5) - 1; yy <= Math.floor(h * 0.5) + 1; yy++) {
      var rn = 0, on = false;
      for (var xx = 0; xx < w; xx++) { var q = yy >= 0 && yy < h && ink(xx, yy); if (q && !on) rn++; on = q; }
      mid = Math.max(mid, rn);
    }
    return { kl: fl[0], rl: fl[1], kr: fr[0], rr: fr[1], conv: fl[0] - fr[0], holes: holes, top: span(0, 0.12), bot: span(0.88, 1), mid: mid, ar: w / h };
  }
  var PAIRS = ['06', '08', '09', '68', '69', '89', '17', 'MW', 'NW', 'HW', 'HM', 'HN', 'KX', 'UV', 'UY', 'UA', 'VY', 'VA', 'YA',
               'DO', 'DQ', 'DB', 'OQ', 'OB', 'QB', 'EF', 'ET', 'FT', 'EB', 'IL'];   // look-alikes of the same kind Tesseract mixes up on this plate font
  function partners(ch) { var o = ''; PAIRS.forEach(function (p) { var i = p.indexOf(ch); if (i >= 0) o += p[1 - i]; }); return o; }
  function looks(f, ch) {                              // true: the shape plainly is ch rather than any of its look-alikes; false: no such proof
    var H = f.holes, one = H.length === 1 ? H[0] : null, tall = one && one[0] < 0.25 && one[1] > 0.75;
    var two = H.length === 2 && H[0][1] < 0.55 && H[1][0] > 0.4;
    switch (ch) {
      case '0': return !!tall && f.conv < 0.15;
      case '6': return !!one && one[0] > 0.36 && one[0] < 0.62 && one[1] > 0.75 && f.conv < -0.5;
      case '8': return two;
      case '9': return (!!one && one[0] < 0.25 && one[1] > 0.38 && one[1] < 0.66 && f.conv > 0.5)
                    || (!H.length && f.conv > 0.6 && f.top > 0.5 && f.bot < 0.5);   // an open loop: no 0 6 8 leans like this (0 8 below 0.2, 6 below -0.7)
      case '1': return !H.length && f.top < 0.7 && f.bot > 0.6;          // 1: a narrow flag on top, its foot below; 7: its bar on top, a
      case '7': return !H.length && f.top > 0.62 && f.bot < 0.45;        // narrow end below (the top looks narrower when the plate leans)
      case 'M': case 'N': return !H.length && f.conv < 0.13 && f.rl < 0.04 && f.rr < 0.04 && f.mid >= 3;
      case 'H': return !H.length && f.conv < 0.13 && f.rl < 0.04 && f.rr < 0.04 && f.mid <= 2;   // the bar (1 run), or the bar just off the middle row (2): an M, N or W shows 3 or more
      case 'W': return !H.length && f.conv > 0.18 && f.conv < 0.45 && f.rl < 0.04 && f.rr < 0.04;
      case 'K': return !H.length && f.rl < 0.04 && f.rr > 0.08;
      case 'X': return !H.length && f.rl > 0.07 && f.rr > 0.07;
      case 'U': return !H.length && f.conv > -0.05 && f.conv < 0.15 && f.bot > 0.6;
      case 'V': return !H.length && f.conv > 0.4 && f.conv < 0.75 && f.bot > 0.42 && f.bot < 0.7;
      case 'Y': return !H.length && f.conv > 0.8 && f.bot < 0.35;
      case 'A': return H.length === 1 && f.conv < -0.4;
      case 'D': return !!tall && f.conv > -0.07 && f.conv < 0.12;
      case 'O': return !!tall && f.conv < -0.09 && f.conv > -0.32;
      case 'Q': return H.length >= 1 && H[0][0] < 0.25 && f.conv > 0.2 && f.conv < 0.35;
      case 'B': return two;
      case 'E': return !H.length && f.bot > 0.5 && f.top > 0.5;
      case 'F': return !H.length && f.bot < 0.35 && f.top > 0.8 && f.rl < 0.05;
      case 'T': return !H.length && f.bot < 0.4 && f.top > 0.85 && f.rl > 0.12;   // its stem stands in the middle: a jumpy left edge
      case 'I': return !H.length && f.top > 0.5 && f.top < 0.8 && f.conv > -0.4 && f.rr < 0.18 && f.ar > 0.42;   // an L whose foot was cut off is narrower than an I
      case 'L': return !H.length && f.rr > 0.22 && f.conv < -0.5;   // the foot: the right edge jumps (an I stays below 0.21)
    }
    return false;
  }

  function band(b, ch) {
    for (var y = 0; y < b.h; y++) for (var x = 0; x < b.w; x++) {
      var m = ch.a * x + ch.c, i = y * b.w + x;
      if (y < m + ch.top || y > m + ch.bot) { b.dark[i] = 0; b.core[i] = 0; }
    }
  }

  function fit(cs) {                                     // least squares line cy = a*cx + c
    var n = cs.length, sx = 0, sy = 0, sxx = 0, sxy = 0;
    cs.forEach(function (k) { sx += k.cx; sy += k.cy; sxx += k.cx * k.cx; sxy += k.cx * k.cy; });
    var den = n * sxx - sx * sx, a = den ? (n * sxy - sx * sy) / den : 0;
    return { a: a, c: (sy - a * sx) / n };
  }

  function fitH(cs) {                                    // the characters' height along the line: h = a*cx + c (median-robust: drops the
    var hs = cs.map(function (k) { return k.h; }).sort(function (p, q) { return p - q; }), m = hs[hs.length >> 1];   // odd one out first)
    var core = cs.filter(function (k) { return Math.abs(k.h - m) <= m * 0.1; });
    if (core.length < 3) return { a: 0, c: m };
    var n = core.length, sx = 0, sy = 0, sxx = 0, sxy = 0;
    core.forEach(function (k) { sx += k.cx; sy += k.h; sxx += k.cx * k.cx; sxy += k.cx * k.h; });
    var den = n * sxx - sx * sx, a = den ? (n * sxy - sx * sy) / den : 0;
    return { a: a, c: (sy - a * sx) / n };
  }

  function characters(b, sh) {                           // the plate's characters among the shapes, left to right, or null
    var H = b.h, cand = sh.list.filter(function (k) {
      return k.x0 > 1 && k.x1 < b.w - 2 && k.h >= Math.max(14 * b.w / WORK_W, H * (b.small ? 0.08 : 0.18)) && k.h <= H * 0.97 && k.w <= k.h * 1.15 && k.w >= k.h * 0.06 && k.n >= k.w * k.h * 0.1 && k.n <= k.w * k.h * 0.92 && k.sat < 0.3 && k.n > 30;
    });
    if (cand.length < 3) return null;
    var best = null;
    cand.forEach(function (k) {                          // the height most shapes share, on one line
      var same = cand.filter(function (o) { return o.h >= k.h * 0.82 && o.h <= k.h * 1.22; });
      if (same.length < 3) return;
      var L = fit(same), tol = k.h * 0.28;
      same = same.filter(function (o) { return Math.abs(o.cy - (L.a * o.cx + L.c)) <= tol; });
      if (same.length < 3) return;
      var score = same.length * 1000 + k.h;
      if (!best || score > best.score) best = { score: score, list: same, h: k.h };
    });
    if (!best) return null;
    var cs = best.list.slice().sort(function (p, q) { return p.cx - q.cx; }), line = fit(cs);
    var hs = cs.map(function (k) { return k.h; }).sort(function (p, q) { return p - q; });
    var hm = hs[hs.length >> 1];
    var bgs = cs.map(function (k) { return k.bg; }).sort(function (p, q) { return p - q; }), bgm = bgs[bgs.length >> 1];
    cs = cs.filter(function (k) {                        // '1' and 'I' stay (thin, full height); frame pieces go (thin stroke, or not on the white plate)
      return k.h >= hm * 0.8 && k.h <= hm * 1.25 && k.n / k.h >= hm * 0.16 && k.bg >= bgm * 0.5;   // (0.5: a plate half in shade keeps its letters)
    });
    if (cs.length < 3) return { weak: true, a: line.a };   // the line's slope still tells how far the plate is turned (a steep line's
    var F = fit(cs), top = 0, bot = 0;                   // characters look thin until it is turned level)
    cs.forEach(function (k) { var m = F.a * k.cx + F.c; top = Math.min(top, k.y0 - m); bot = Math.max(bot, k.y1 - m); });
    return { list: cs, h: hm, a: F.a, c: F.c, top: top - hm * 0.06, bot: bot + hm * 0.06 };
  }

  function render(b, sh, ch, opt) {                      // the characters again, black on white, same height, plate gaps kept as one wide gap
    var CH = (opt && opt.h) || CHAR_H, SP = (opt && opt.sp) || 0.14, k = CH * 2 / ch.h, cs = ch.list, gaps = [], groups = [1];
    for (var i = 1; i < cs.length; i++) {
      var gap = cs[i].x0 - cs[i - 1].x1;
      var wide = gap > ch.h * 0.32;
      gaps.push(wide);
      if (wide) groups.push(1); else groups[groups.length - 1]++;
    }
    var C2 = CH * 2, P2 = PAD * 2, width = P2 * 2, j;              // drawn at twice the size, then made smaller with smoothing (no jagged edges)
    for (j = 0; j < cs.length; j++) width += Math.round(cs[j].w * k) + (j ? (gaps[j - 1] ? C2 * 0.6 : C2 * SP) : 0);
    var out = document.createElement('canvas'); out.width = Math.round(width); out.height = C2 + P2 * 2;
    var g = out.getContext('2d'), img = g.createImageData(out.width, out.height), d = img.data;
    for (j = 0; j < d.length; j++) d[j] = 255;
    var ox = PAD;
    for (j = 0; j < cs.length; j++) {
      var c = cs[j];
      if (j) ox += gaps[j - 1] ? C2 * 0.6 : C2 * SP;
      var tw = Math.max(1, Math.round(c.w * k)), th = Math.max(1, Math.round(c.h * k)), oy = P2 + (C2 - th);
      for (var ty = 0; ty < th; ty++) {
        var sy = c.y0 + Math.min(c.h - 1, Math.floor(ty / k));
        for (var tx = 0; tx < tw; tx++) {
          var sx = c.x0 + Math.min(c.w - 1, Math.floor(tx / k));
          var lb = sh.lab[sy * b.w + sx];
          if (lb === c.id || (c.ids && lb && c.ids.indexOf(lb) >= 0)) {
            var o = ((oy + ty) * out.width + Math.round(ox) + tx) * 4;
            if (o >= 0 && o + 2 < d.length) { d[o] = d[o + 1] = d[o + 2] = 0; }
          }
        }
      }
      ox += tw;
    }
    g.putImageData(img, 0, 0);
    var small = document.createElement('canvas'); small.width = Math.round(out.width / 2); small.height = Math.round(out.height / 2);
    var sg = small.getContext('2d'); sg.imageSmoothingEnabled = true; sg.imageSmoothingQuality = 'high';
    sg.drawImage(out, 0, 0, small.width, small.height);
    return { canvas: small, groups: groups };
  }

  function level(src, sx, sy, sw, sh, shear, tall, small, ww) {   // the characters found with this lean and squash undone, the plate turned
                                                       // level; small: the plate may fill only a part of the box (characters from 8% of its height)
    var angle = 0, slope = 0, b, s, ch, a0 = null;
    var look = function (an, sl) { var bb = binarise(draw(src, sx, sy, sw, sh, an, shear, tall, sl, ww)); bb.small = small; var ss = shapes(bb); return { b: bb, s: ss, ch: characters(bb, ss) }; };
    var cnt = function (x) { return x.ch && !x.ch.weak ? x.ch.list.length : 0; };
    for (var pass = 0; pass < 3; pass++) {
      var t = look(angle, slope);
      b = t.b; s = t.s; ch = t.ch;
      if (!ch) return null;
      var tilt = Math.atan(ch.a);
      if (pass === 0) a0 = ch.a;
      if (pass < 2 && Math.abs(tilt) > 0.035 && (pass === 0 || ch.weak)) { angle += tilt; continue; }   // more than about 2 degrees: turn it
      break;                                                                                         // level and look again (once more if still unclear)
    }
    if (a0 !== null && Math.abs(a0) > 0.15) {             // steeper than about 9 degrees: maybe seen at an angle rather than turned; level the line
      var u = look(0, a0);                               // without turning the letters, and keep whichever shows more characters
      if (u.ch && !u.ch.weak && Math.abs(u.ch.a) > 0.035) { var sl2 = a0 + u.ch.a; var u2 = look(0, sl2); if (cnt(u2) >= cnt(u)) { u = u2; a0 = sl2; } }
      if (cnt(u) > cnt({ ch: ch })) { b = u.b; s = u.s; ch = u.ch; angle = 0; slope = a0; }
    }
    if (ch.weak) return null;
    unframe(b.dark, b.w, b.h, ch.h * 1.6, ch.h * 1.15); // now that the letter height is known: anything straighter and longer is frame
    b.core = erode(b.dark, b.w, b.h);
    band(b, ch);                                         // only the characters' own band: a letter touching the frame above or below comes loose
    var s2 = shapes(b);
    s2.list = s2.list.filter(function (k) {              // cut by the band = it reaches outside the characters' line: the frame, the holder, an edge
      var m = ch.a * k.cx + ch.c;
      return k.y0 > m + ch.top + 2 && k.y1 < m + ch.bot - 2;
    });
    s2.list = mergeStacked(s2.list, s2.lab);
    var ch2 = characters(b, s2);
    if (ch2 && !ch2.weak && ch2.list.length >= ch.list.length) { s = s2; ch = ch2; }
    return { b: b, s: s, ch: ch, angle: angle, slope: slope, shear: shear, tall: tall };
  }

  var VIEWS = [[0.35, 1], [-0.35, 1], [0, 1.6], [0.35, 1.6], [-0.35, 1.6], [0.7, 1.6], [-0.7, 1.6], [0, 1, 1], [0.35, 1, 1], [-0.35, 1, 1]];   // [lean, stretch, small],
  var MIN_CHARS = 7;                                   // tried in turn while the view shows fewer characters than nearly every fleet plate has (6: 5 of 113)

  function clean(src, sx, sy, sw, sh, opt) {
    if (!(sw > 4 && sh > 4)) return null;
    var v = level(src, sx, sy, sw, sh, 0, 1), got = v ? v.ch.list.length : 0, picks = [];
    if (got < MIN_CHARS) {                               // the other views looked at half size first (4 times faster); the 3 best at full size
      VIEWS.forEach(function (q, i) {
        var u = level(src, sx, sy, sw, sh, q[0], q[1], q[2], WORK_W / 2), m = u ? u.ch.list.length : 0;
        if (m <= 9 && m > got) picks.push({ q: q, m: m, i: i });   // more than 9: small print, not the plate
      });
      picks.sort(function (x, y) { return y.m - x.m || x.i - y.i; });
      for (var q = 0; q < Math.min(3, picks.length) && (!v || v.ch.list.length < MIN_CHARS); q++) {
        var full = level(src, sx, sy, sw, sh, picks[q].q[0], picks[q].q[1], picks[q].q[2]);
        if (full && full.ch.list.length <= 9 && (!v || full.ch.list.length > v.ch.list.length)) v = full;
      }
    }
    if (!v) return null;
    var angle = v.angle, b = v.b, s = v.s, ch = v.ch;
    var r = render(b, s, ch, opt);
    var hf = fitH(ch.list), whole = ch.list.map(function (c) {   // as tall as its neighbours (the line's own height there, perspective kept):
      var e = hf.a * c.cx + hf.c;                        // a character cut by the box edge or joined to something has no shape proof
      return c.h >= e * 0.93 && c.h <= e * 1.07;
    });
    var zero = ch.list.map(function (c, i) { return whole[i] && (isZero(s.lab, b.w, c) || twoSided(s.lab, b.w, c)); });
    var form = ch.list.map(function (c, i) {
      if (!whole[i]) return null;
      var ids = c.ids || [c.id];
      return shapeOf(function (x, y) { return ids.indexOf(s.lab[(c.y0 + y) * b.w + c.x0 + x]) >= 0; }, c.w, c.h);
    });
    return { zero: zero, form: form, _b: b, _s: s, boxes: ch.list.map(function (k) { return [k.x0, k.y0, k.w, k.h]; }), canvas: r.canvas, chars: ch.list.length, groups: r.groups, angle: angle, shear: v.shear, tall: v.tall, slope: v.slope, redraw: function (o) { return render(b, s, ch, o).canvas; },
             one: function (i, o) { return render(b, s, { list: [ch.list[i]], h: ch.h }, o).canvas; } };
  }

  function debug(src, sx, sy, sw, sh) {               // for tests: the final mask with the characters found (red) and the other tall shapes (blue)
    var cl = clean(src, sx, sy, sw, sh);
    if (!cl) return null;
    var b = cl._b, c = document.createElement('canvas'); c.width = b.w; c.height = b.h; var g = c.getContext('2d'), im = g.createImageData(b.w, b.h);
    for (var i = 0; i < b.w * b.h; i++) { var v = b.dark[i] ? 0 : 255; im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = v; im.data[i * 4 + 3] = 255; }
    g.putImageData(im, 0, 0); g.lineWidth = 3;
    g.strokeStyle = 'blue'; cl._s.list.forEach(function (k) { if (k.h > b.h * 0.25) g.strokeRect(k.x0, k.y0, k.w, k.h); });
    g.strokeStyle = 'red'; cl.boxes.forEach(function (q) { g.strokeRect(q[0], q[1], q[2], q[3]); });
    return { mask: c.toDataURL(), w: b.w, h: b.h, clean: { chars: cl.chars, groups: cl.groups, angle: cl.angle, shear: cl.shear, tall: cl.tall, slope: cl.slope },
             shapes: cl._s.list.filter(function (k) { return k.h > b.h * 0.25; }).map(function (k) { return [k.x0, k.y0, k.w, k.h, k.n, +k.sat.toFixed(2), Math.round(k.bg)]; }) };
  }

  /* ---- reading: one Tesseract worker (single line, A-Z 0-9), several reads of the cleaned line, then the list decides */
  var LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', DIGITS = '0123456789';
  var W = null, BUSY = false;
  var LINES = [{ h: 40, sp: 0.5 }, { h: 28, sp: 0.6 }, { h: 56, sp: 0.3 }, { h: 40, sp: 0.8 }, { h: 72, sp: 0.14 }];   // whole-line reads, A-Z 0-9
  var D2L = { '0': 'O', '1': 'I', '2': 'Z', '5': 'S', '6': 'G', '8': 'B' }, L2D = { O: '0', Q: '0', D: '0', I: '1', Z: '2', S: '5', B: '8' };   // no G: the FE 0 reads as G as often as a 6 does (says())

  function init(base) {
    if (W) return W.then(function () {});
    var T = root.Tesseract;
    if (!T) return Promise.reject(new Error('no Tesseract'));
    var b = new URL(base || 'vendor/tesseract/', location.href).href;
    W = T.createWorker('eng', 1, { workerPath: b + 'worker.min.js', corePath: b + 'tesseract-core-lstm.wasm.js', langPath: b.replace(/\/$/, ''),
                                   workerBlobURL: false, gzip: true })
      .then(function (w) { return w.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: LETTERS + DIGITS }).then(function () { w._set = 'all7'; return w; }); });
    W.catch(function () { W = null; });
    return W.then(function () {});
  }

  function n(t) { return String(t || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

  function fits(k, i, c) {                             // reading c at place i is the plate's character k[i] (or its look-alike of the other kind there)
    var want = k[i], dig = want >= '0' && want <= '9';
    if (c === want) return true;
    if (i === k.length - 1 && want === 'E' && c === 'F') return true;   // a plate never ends in F: a final F is the E (electric) of the FE font
    return dig ? L2D[c] === want : D2L[c] === want;
  }

  function align(k, t) {                                // per place of k: '+' reading t shows it, else the character t shows there, '' t misses it
    var N = k.length, T = t.length, i, j, D = [];          // (best alignment, at most 3 edits; null when t is too far from k)
    if (!T || Math.abs(N - T) > 3) return null;
    for (i = 0; i <= N; i++) { D.push(new Array(T + 1)); D[i][0] = i; }
    for (j = 0; j <= T; j++) D[0][j] = j;
    for (i = 1; i <= N; i++) for (j = 1; j <= T; j++)
      D[i][j] = Math.min(D[i - 1][j] + 1, D[i][j - 1] + 1, D[i - 1][j - 1] + (fits(k, i - 1, t[j - 1]) ? 0 : 1));
    if (D[N][T] > 3) return null;
    var out = new Array(N); i = N; j = T; out.ch = new Array(N);   // out.ch: the character t has at each place ('' none)
    for (var z = 0; z < N; z++) { out[z] = ''; out.ch[z] = ''; }
    while (i > 0 && j > 0) {
      var f = fits(k, i - 1, t[j - 1]);
      if (D[i][j] === D[i - 1][j - 1] + (f ? 0 : 1)) { out[i - 1] = f ? '+' : t[j - 1]; out.ch[i - 1] = t[j - 1]; i--; j--; }
      else if (D[i][j] === D[i][j - 1] + 1) j--;
      else i--;
    }
    return out;
  }

  function plain(sh, i, ch, last) {                 // the shape at place i proves ch against its look-alikes (a 0 also by its hole tests)
    var f = sh.form && sh.form[i];
    if (!f) return false;
    if (ch === '0' && sh.zero && sh.zero[i]) return true;
    return looks(f, ch);
  }
  function rivals(ch, last) {                          // look-alikes of ch a reading may mean instead (a plate never ends in F)
    var p = partners(ch);
    return last && ch === 'E' ? p.replace('F', '') : p;
  }
  function shapeOther(sh, i, ch, last) {               // the shape proves a look-alike of ch instead
    var f = sh.form && sh.form[i];
    return !!f && rivals(ch, last).split('').some(function (o) { return looks(f, o); });
  }

  function says(ch, v, ok) {                           // what a read v at a place means for the plate's character ch there (ok: the shape
    if (v === '+' || v === ch) return 1;               // proves ch): 1 for it, -1 against it, 0 nothing
    if (!v) return 0;
    if (ch >= '0' && ch <= '9' && v === 'G') return 0;  // a G where a digit stands: a 0 or a 6, so it says nothing
    if (ok && partners(ch).indexOf(v) >= 0) return 0;  // a known misread of ch (W for M, X for K, 6 for 0 ...) when the shape proves ch
    if (ok && ch === '0' && 'GCDOQU6'.indexOf(v) >= 0) return 0;
    return -1;
  }

  function tally(lines, one, shape, k) {               // per place of plate k: votes for and against, one vote each from
    var N = k.length, sup = new Array(N).fill(0), con = new Array(N).fill(0), read = new Array(N).fill(0), ls = new Array(N).fill(0), lc = new Array(N).fill(0);
    var ok = [], other = [];
    for (var q = 0; q < N; q++) { ok.push(plain(shape, q, k[q], q === N - 1)); other.push(shapeOther(shape, q, k[q], q === N - 1)); }
    lines.forEach(function (t) { var a = align(k, t); if (a) a.forEach(function (v, i) { var x = says(k[i], v, ok[i]); if (x > 0) ls[i]++; else if (x < 0) lc[i]++; }); });
    for (var i = 0; i < N; i++) {
      var ch = k[i], dig = ch >= '0' && ch <= '9', o = one[i] || {}, c = dig ? o.D : o.L, x = c ? says(ch, c, ok[i]) : 0;
      var L = lines.length, w = function (a, b) { return a >= L - 1 && b <= 1 && L >= 4 ? 2 : 1; };   // 1. the whole-line reads together (they share
      if (ls[i] > lc[i]) { sup[i] += w(ls[i], lc[i]); read[i]++; }                     //    Tesseract's habits): 2 votes when nearly all agree;
      else if (lc[i] > ls[i] && lc[i] * 2 > L) con[i] += w(lc[i], ls[i]);              //    against only when most of them show another character
      if (x > 0) { sup[i]++; read[i]++; } else if (x < 0) con[i]++;                     // 2. the character read on its own (digits only / letters only)
      if (ok[i]) { sup[i] += 2; read[i]++; }                                            // 3. its shape: proves it among its look-alikes (2 votes),
      else if (other[i]) con[i] += 2;                                                   //    or proves one of them instead (2 against)
    }
    return { sup: sup, con: con, read: read, lines: ls, lc: lc, ok: ok };
  }

  var AS_DIGIT = { O: '0', Q: '0', D: '0', U: '0', G: '06', I: '1', L: '1', T: '1', Z: '2', S: '5', B: '8', A: '4' };
  var AS_LETTER = { '0': 'ODQ', '1': 'IL', '2': 'Z', '4': 'A', '5': 'S', '6': 'G', '8': 'B', '7': 'T' };
  function means(v, dig) {                             // the characters a read v may stand for at a digit (dig) or letter place, itself included
    var isD = v >= '0' && v <= '9';
    return v + (dig ? (isD ? '' : AS_DIGIT[v] || '') : (isD ? AS_LETTER[v] || '' : ''));
  }

  function softPlaces(lines, one, shape, k) {         // places of plate k that are not plainly shown: another valid plate (a twin, listed or
    var soft = [], t = tally(lines, one, shape, k);      // not) may be the van. A place is firm only when no read there, nor what it may stand
    for (var i = 0; i < k.length; i++) {                 // for, makes another valid plate, except a known look-alike of k's character that its
      var ch = k[i], dig = ch >= '0' && ch <= '9', last = i === k.length - 1, o = one[i] || {}, c = dig ? o.D : o.L;   // shape disproves
      var seen = [];                                     // (only with at least one read of the character itself), and k's character shows
      lines.forEach(function (tx) { var a = align(k, tx); if (a && a.ch[i]) seen.push(a.ch[i]); });
      if (c) seen.push(c);
      var strong = ch === '0' && !!(shape.zero && shape.zero[i]);   // the 0's tall single hole: no other digit has one
      var exact = seen.filter(function (v) { return v === ch || means(v, dig) === v + ch; }).length;   // ch itself, or a read that can only mean ch
      var mayM = (ch === 'M' || ch === 'N');             // the shape tells M and N from W and H, not from each other
      var alt = false, cands = {};
      seen.forEach(function (v) {
        if (v === ch) return;
        means(v, dig).split('').forEach(function (m) {
          if (m === ch || !DE_PLATE.test(k.slice(0, i) + m + k.slice(i + 1))) return;   // the same plate, or no plate at all
          cands[m] = 1;
        });
      });
      Object.keys(cands).forEach(function (m) {         // another valid plate's character m may stand here
        var plainN = seen.filter(function (v) { return v === m; }).length;   // reads that name m outright (a G only may mean a 6)
        var excl = (t.ok[i] || strong) && !(mayM && (m === 'M' || m === 'N'))
                   && (partners(ch).indexOf(m) >= 0 || (strong && m >= '0' && m <= '9'));   // the shape proves ch rather than m
        var quiet = excl ? plainN * 2 < seen.length                         // the shape settles ambiguous reads or a minority, never a majority
                         : (plainN === 0 ? false : plainN === 1 && exact >= 3);   // no shape proof: one stray read against 3 of ch at most
        if (!quiet) alt = true;
      });
      var shown = exact >= 1 || strong || (t.ok[i] && seen.length > 0);
      var looksOk = !rivals(ch, last) || t.ok[i] || strong;
      if (mayM && !exact) looksOk = false;
      if (last && ch === 'F') looksOk = false;          // no plate ends in F
      if (alt || !shown || !looksOk) soft.push(i);
    }
    return soft;
  }

  function hits(lines, one, shape, chars, plates) {     // the list plate the readings show, or none: at every place at least one vote for it and
    var good = [];                                       // no more against; a second plate shown as well = no answer
    (plates || []).forEach(function (p) {
      var k = n(p);
      if (k.length !== chars || good.some(function (g) { return g.k === k; })) return;   // as many characters as were found on the plate
      var t = tally(lines, one, shape, k), score = 0, raw = 0;
      for (var i = 0; i < chars; i++) { if (!t.read[i] || t.sup[i] <= t.con[i]) return; score += t.sup[i] - t.con[i]; raw += t.lines[i]; }   // a read (or a 0's hole) must show it; a left edge alone never does
      good.push({ k: k, p: p, score: score * 100 + raw });
    });
    good.sort(function (a, b) { return b.score - a.score; });
    if (good.length > 1 && good[0].score - good[1].score < 100) return good.map(function (g) { return g.p; });
    return good.slice(0, 1).map(function (g) { return g.p; });
  }

  function needed(lines, chars, plates) {               // which places to read on their own: where a nearly-fitting list plate is not clearly shown
    var want = {};
    (plates || []).forEach(function (p) {
      var k = n(p);
      if (k.length !== chars) return;
      var t = tally(lines, [], {}, k), weak = [];
      for (var i = 0; i < chars; i++) if (t.sup[i] <= t.con[i]) weak.push(i);
      if (weak.length > Math.max(3, chars >> 1)) return;
      weak.forEach(function (i) { var d = k[i] >= '0' && k[i] <= '9'; want[i + (d ? 'D' : 'L')] = [i, d ? 'D' : 'L']; });
    });
    return Object.keys(want).map(function (x) { return want[x]; });
  }

  function recogC(w, img, set, psm) {                  // text and Tesseract's score (0-100) for it
    var wl = set === 'D' ? DIGITS : set === 'L' ? LETTERS : LETTERS + DIGITS, key = set + psm;
    var go = w._set === key ? Promise.resolve() : w.setParameters({ tessedit_char_whitelist: wl, tessedit_pageseg_mode: psm }).then(function () { w._set = key; });
    return go.then(function () { return w.recognize(img); }).then(function (r) { return { t: n(r && r.data && r.data.text), c: +(r && r.data && r.data.confidence) || 0 }; });
  }
  function recog(w, img, set, psm) { return recogC(w, img, set, psm).then(function (x) { return x.t; }); }

  var CLEAR_AGREE = 4, CLEAR_CONF = 80;               // fixtures: right single characters score 84-97; the misread X of KRQQ1831 60
  var DE_PLATE = /^[A-Z]{2,5}[1-9][0-9]{0,3}[EH]?$/;   // district 1-3 letters + 1-2 letters, 1-4 digits (never a leading 0), optional E / H

  function consensus(lines, chars) {                   // the reading nearly every line read shows at every place (at least 4 of 5), or ''
    if (lines.length < CLEAR_AGREE) return '';
    var best = '', top = 0;
    lines.forEach(function (t) {
      if (t.length !== chars) return;
      var c = lines.filter(function (u) { return u === t; }).length;
      if (c > top) { top = c; best = t; }
    });
    if (!best || !DE_PLATE.test(best)) return '';
    for (var i = 0; i < chars; i++) {
      var agree = 0;
      lines.forEach(function (t) { var a = align(best, t); if (a && a[i] === '+') agree++; });
      if (agree < CLEAR_AGREE) return '';
    }
    return best;
  }

  function clearRead(w, cl, lines) {                   // a reading the page may act on although no list plate fits: the consensus, and every
    var best = consensus(lines, cl.chars), ok = !!best, c = Promise.resolve();   // character read on its own (digits only / letters only)
    if (!best) return Promise.resolve('');            // is that same character with a high score; a 0's shape must agree too
    best.split('').forEach(function (ch, i) {
      var dig = ch >= '0' && ch <= '9';
      if (dig && cl.zero[i] !== (ch === '0')) ok = false;
      if (dig && ch === '0' && cl.zero[i]) return;     // the 0 scores badly read alone; its shape is the check
      c = c.then(function () { return ok ? recogC(w, cl.one(i, { h: 40 }), dig ? 'D' : 'L', '7') : null; })
           .then(function (x) { if (x && (x.t.slice(0, 1) !== ch || x.c < CLEAR_CONF)) ok = false; });
    });
    return c.then(function () { return ok ? best : ''; });
  }

  function readPlate(source, box, plates) {
    var none = { hit: null, text: '', candidates: [], chars: 0, fits: [], clear: false, read: '' };
    if (BUSY || !box) return Promise.resolve(none);
    BUSY = true;
    var done = function (r) { BUSY = false; return r; };
    return init().then(function () { return W; }).then(function (w) {
      var cl = clean(source, box.x, box.y, box.w, box.h);
      if (!cl) return none;
      var timer, late = new Promise(function (_, no) { timer = setTimeout(function () { no(new Error('timeout')); }, READ_MS); });
      return Promise.race([read(w, cl, plates), late]).then(function (r) { clearTimeout(timer); return r; }, function (e) {
        clearTimeout(timer);                             // a read that never ends (a worker crash): drop the worker, the next read starts a new one
        if (e && e.message === 'timeout') { W = null; try { Promise.resolve(w.terminate()).catch(function () {}); } catch (x) { /* already gone */ } }
        throw e;
      });
    }).then(done, function () { return done(none); });
  }

  function read(w, cl, plates) {                       // the reads of one cleaned plate and the list's verdict
      var lines = [], one = [], chain = Promise.resolve();
      LINES.forEach(function (o) { chain = chain.then(function () { return recog(w, cl.redraw(o), 'all', '7'); }).then(function (t) { lines.push(t); }); });
      return chain.then(function () {                    // then single characters, only where a list plate that nearly fits still needs it
        var c2 = Promise.resolve();
        needed(lines, cl.chars, plates).forEach(function (q) {
          c2 = c2.then(function () { return recog(w, cl.one(q[0], { h: 40 }), q[1], '7'); })
                 .then(function (t) { (one[q[0]] = one[q[0]] || {})[q[1]] = t.slice(0, 1); });
        });
        return c2;
      }).then(function () {
        var shp = { zero: cl.zero, form: cl.form }, plate = hits(lines, one, shp, cl.chars, plates);
        var best = lines.filter(function (t) { return t.length === cl.chars; })[0] || lines[0] || '';
        var uniq = lines.filter(function (t, i) { return t && lines.indexOf(t) === i; });
        var hit = plate.length === 1 ? { plate: plate[0], d: 0 } : null, soft = hit ? softPlaces(lines, one, shp, n(hit.plate)) : [];
        if (soft.length) {                               // the winner is shown only through a look-alike somewhere: a twin plate (the one the reads
          var twin = n(hit.plate);                       // show there) may be the van, listed or not. Not ON THE LIST: NOT SURE, scan the QR
          return { hit: null, text: best, candidates: uniq, chars: cl.chars, fits: plate, clear: true, read: twin, guard: soft };
        }
        return (hit ? Promise.resolve('') : clearRead(w, cl, lines)).then(function (sure) {
          return { hit: hit, text: best, candidates: uniq, chars: cl.chars, fits: plate, clear: !!sure, read: sure };
        });
      });
  }

  var READ_MS = 20000;                                 // one plate read takes 1-3 s on a phone; far longer means the worker is stuck

  function busy() { return BUSY; }

  root.YFOcr = { init: init, readPlate: readPlate, busy: busy, clean: clean, debug: debug,
                 decide: { hits: hits, softPlaces: softPlaces } };   // for tests: the list verdict from given reads
})(typeof window !== 'undefined' ? window : this);
