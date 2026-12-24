/* Yard finder: the plate engine. A model trained on licence plates (fast-plate-ocr cct_s_v2_global, vendor/plate/) run by
   onnxruntime-web (vendor/ort/, WebAssembly, one thread). It reads the whole box in one pass and gives, for each of 10 places, how likely
   each character is (0-9 A-Z, _ = no character). The page uses it first; when it cannot start, the page reads plates with ocr.js instead.
   Published (the page uses these):
     YFPlate.init(base?)                    -> Promise: the engine ready (base: the vendor/ folder). Rejects, and keeps rejecting for this
                                              page, when it cannot run here: no WebAssembly SIMD, the runtime or the model does not load or start.
     YFPlate.readPlate(source, box, plates) -> Promise<{hit: {plate, d} | null, text, chars, clear, read, guard?}>, the same shape as
                                              YFOcr.readPlate. box: the yellow box itself (no margin), in source pixels.
                                              Rejects only when the engine itself fails (the page then uses ocr.js).
     YFPlate.busy()                         -> true while a read runs
   Two reads, one after the other from the same source: the box, and the box with 8% more around it (or, at the edge of the frame, 7% less). A plate small in
   the crop makes the model repeat or swap characters with high confidence (DUSL1034 read as DUSL1033 at 0.92, MIPG1551 as MIPG1555 at
   0.97), and differently at each scale: both reads must give the same text, each passing the gate, or nothing is said.
   When the box reads give no answer, the plate is looked for inside the box (find(): the line of characters) and that crop is read the same
   way (two reads that must agree). An ON THE LIST from that crop becomes NOT SURE when another list plate looks the same (I/L, 0/O, 8/B ...);
   that crop never gives NOT NEEDED (a crop may cut characters off).
   A plate found too small to read gives hint: 'closer' (the page says "Move closer"); the hint never comes with an answer.
   The verdict on the box read (as measured in the trial, score.js "guard2"):
     1. every one of the 10 places must be read with probability >= 0.5, or nothing is said (chars = what was read, for the status line)
     2. ON THE LIST only when match.js bestPlate() finds exactly one list plate for the read, AND no other list plate is at least 1% as likely
        as that one, AND no valid German plate one character away (the 4 likeliest characters per place) is at least 0.1 as likely as the
        read; otherwise NOT SURE (clear, read = the list plate it may be, guard set), and the page offers the closest list plates to pick
     3. no list plate fits but the read is a valid German plate: clear, read = it
   With every clear answer, cands: the list plates the reading may be after all (cands(), likeliest first): a list plate differs from the
   read only at places where one of the reads' own ALTK likeliest characters (each at least FLOOR likely) is that plate's character (the
   place after a shorter plate's end must allow "no character"); or it passes that test once one character more or less, or two
   neighbouring characters swapped, line it up with the read (a repeated, dropped or extra character shifts every place after it, which
   the place-by-place test alone cannot see). The page says NOT NEEDED for a clear read (no guard) only when there is
   none, and offers only these list plates on the pick screen. */
(function (root) {
  'use strict';
  var M = root.YFMatch;
  var W = 128, H = 64, SLOTS = 10, ALPHA = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_';
  var TAU = 0.5, RIVAL = 0.01, RHO = 0.1;               // the gate, the list-rival guard and the valid-plate guard (trial: tuning photos)
  var ALTK = 4, FLOOR = 0.001;                          // a list plate the read may be: its character among the 4 likeliest, at least 0.1% likely
  var SHAPE = /^[A-Z]{2,5}[1-9][0-9]{0,3}[EH]?$/;       // German plate: district + 1-2 letters, 1-4 digits (no leading 0), optional E / H
  var MORE = 0.08, LESS = 0.07;                         // the second read: 8% more on each side, or 7% less where the frame ends
  var START_MS = 60000;                                 // loading and starting the engine; longer = it does not run here
  var RUN_MS = 10000;                                   // one model run takes about 0.1-0.4 s; longer = stuck (the page then uses ocr.js)
  // the smallest module using a WebAssembly SIMD instruction: a browser without SIMD (the only build shipped) cannot run the engine
  var SIMD = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
  var ready = null, session = null, BUSY = false;
  var cv = null, cg = null;

  function simd() { try { return typeof WebAssembly === 'object' && WebAssembly.validate(SIMD); } catch (e) { return false; } }
  function script(src) {                               // the runtime, only when it is wanted (an old phone never downloads it)
    if (root.ort) return Promise.resolve();
    return new Promise(function (ok, no) {
      var s = document.createElement('script'); s.src = src; s.async = true;
      s.onload = function () { root.ort ? ok() : no(new Error('no ort')); }; s.onerror = function () { no(new Error('ort did not load')); };
      document.head.appendChild(s);
    });
  }
  function init(base) {
    if (ready) return ready;
    var b = new URL(base || 'vendor/', location.href).href, timer;
    ready = new Promise(function (ok, no) {
      timer = setTimeout(function () { no(new Error('engine start timed out')); }, START_MS);
      if (!M || !M.bestPlate) throw new Error('no match.js');
      if (!simd()) throw new Error('no WebAssembly SIMD');
      script(b + 'ort/ort.wasm.min.js').then(function () {
        var ort = root.ort;
        ort.env.wasm.numThreads = 1; ort.env.wasm.proxy = false; ort.env.wasm.wasmPaths = b + 'ort/'; ort.env.logLevel = 'error';
        return ort.InferenceSession.create(b + 'plate/cct_s_v2_global.onnx', { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
      }).then(function (s) {
        cv = document.createElement('canvas'); cv.width = W; cv.height = H;
        cg = cv.getContext('2d', { willReadFrequently: true });
        if (!cg) throw new Error('no canvas');
        session = s;
        return run(new Uint8Array(W * H * 3));           // one run on a blank picture: the model's memory is taken now, not at the first plate
      }).then(function () { ok(); }).catch(no);
    });
    ready.then(function () { clearTimeout(timer); }, function () { clearTimeout(timer); session = null; });   // a failure stays: this page uses ocr.js
    return ready;
  }

  function lp(full, plate) {                            // log P(plate) under the per-place probabilities (padded with _)
    if (plate.length > SLOTS) return -Infinity;
    var p = (plate + '__________').slice(0, SLOTS), s = 0;
    for (var i = 0; i < SLOTS; i++) s += Math.log(Math.max(full[i][ALPHA.indexOf(p[i])], 1e-12));
    return s;
  }
  function altRatio(full, top) {                        // the likeliest other valid German plate one character away (top 4 per place), vs the read
    var t = top.map(function (j) { return ALPHA[j]; }).join(''), best = 0;
    full.forEach(function (row, i) {
      var order = row.map(function (v, j) { return j; }).sort(function (a, b) { return row[b] - row[a]; }).slice(1, 4);
      order.forEach(function (j) {
        var u = (t.slice(0, i) + ALPHA[j] + t.slice(i + 1)).replace(/_+$/, '');
        if (u.indexOf('_') >= 0 || !SHAPE.test(u)) return;
        best = Math.max(best, row[j] / row[top[i]]);
      });
    });
    return best;
  }
  function cands(fulls, plates, k, floor, noSwap) {   // the list plates the reads may be (see the top): likeliest first (noSwap: for measuring)
    k = k || ALTK; floor = floor == null ? FLOOR : floor;
    var ok = [], seen = {}, out = [];
    for (var i = 0; i < SLOTS; i++) {                  // per place: each read's own k likeliest characters at least floor likely, and its top one
      var allow = {};
      fulls.forEach(function (row) {
        row = row[i];
        row.map(function (v, j) { return j; }).sort(function (a, b) { return row[b] - row[a]; }).slice(0, k)
          .forEach(function (j, n) { if (n === 0 || row[j] >= floor) allow[ALPHA[j]] = 1; });
      });
      ok.push(allow);
    }
    var t = M.norm(fulls[0].map(function (row) { var j = 0; for (var m = 1; m < row.length; m++) if (row[m] > row[j]) j = m; return ALPHA[j]; }).join(''));
    function fits(n) {                                 // n place by place against the allowed characters
      if (n.length > SLOTS) return false;
      var p = (n + '__________').slice(0, SLOTS);
      for (var i = 0; i < SLOTS; i++) if (!ok[i][p[i]]) return false;
      return true;
    }
    function shifted(n) {                              // n lined up with the read: one character of n left out (the read dropped it), the read's
      var g;                                           // own character put in (the read has one more), or two neighbours swapped
      if (n.length === t.length + 1) { for (g = 0; g < n.length; g++) if (fits(n.slice(0, g) + n.slice(g + 1))) return true; }
      else if (n.length === t.length - 1) { for (g = 0; g < t.length; g++) if (fits(n.slice(0, g) + t[g] + n.slice(g))) return true; }
      else if (n.length === t.length && !noSwap) { for (g = 0; g + 1 < n.length; g++) if (fits(n.slice(0, g) + n[g + 1] + n[g] + n.slice(g + 2))) return true; }
      return false;
    }
    (plates || []).forEach(function (q) {
      var n = M.norm(q); if (!n || n.length > SLOTS || seen[n]) return; seen[n] = 1;
      if (!fits(n) && !shifted(n)) return;
      var s = 0; fulls.forEach(function (f) { s += lp(f, n); });
      out.push({ q: q, s: s });
    });
    return out.sort(function (a, b) { return b.s - a.s; }).map(function (x) { return x.q; });
  }
  function decide(full, plates) {                       // the per-place probabilities -> the page's answer (exported for tests)
    var top = full.map(function (row) { var j = 0; for (var k = 1; k < row.length; k++) if (row[k] > row[j]) j = k; return j; });
    var text = top.map(function (j) { return ALPHA[j]; }).join('').replace(/_+$/, '');
    var conf = Math.min.apply(null, full.map(function (row, i) { return row[top[i]]; }));
    var out = { hit: null, text: text, chars: M.norm(text).length, clear: false, read: '', conf: conf };
    if (!(conf >= TAU)) return out;                     // a place read without confidence: no answer (keep trying)
    var hit = M.bestPlate(text, plates);
    if (hit) {
      var k = M.norm(hit.plate), h = lp(full, k), seen = {}, rival = false;
      (plates || []).forEach(function (q) { var n = M.norm(q); if (!n || n === k || seen[n]) return; seen[n] = 1; if (lp(full, n) > h + Math.log(RIVAL)) rival = true; });
      var alt = altRatio(full, top);
      if (rival || alt >= RHO) { out.clear = true; out.read = hit.plate; out.guard = rival ? 'rival' : 'alt'; out.cands = cands([full], plates); return out; }   // NOT SURE: pick from the list
      out.hit = { plate: hit.plate, d: hit.d }; return out;
    }
    if (SHAPE.test(text)) { out.clear = true; out.read = text; out.cands = cands([full], plates); }
    return out;
  }

  function size(src) {                                 // the source's own pixels
    return { w: src.videoWidth || src.naturalWidth || src.width || 0, h: src.videoHeight || src.naturalHeight || src.height || 0 };
  }
  function second(box, src) {                          // the box with 8% more around it; where the frame ends there, 7% less
    var s = size(src), mx = box.w * MORE, my = box.h * MORE;
    if (box.x - mx >= 0 && box.y - my >= 0 && box.x + box.w + mx <= s.w && box.y + box.h + my <= s.h)
      return { x: box.x - mx, y: box.y - my, w: box.w + 2 * mx, h: box.h + 2 * my };
    mx = box.w * LESS; my = box.h * LESS;
    return { x: box.x + mx, y: box.y + my, w: box.w - 2 * mx, h: box.h - 2 * my };
  }
  function probs(source, r) {                          // the model's per-place probabilities for this part of the source: 10 x 37
    cg.imageSmoothingEnabled = true; cg.imageSmoothingQuality = 'low';
    cg.clearRect(0, 0, W, H);
    cg.drawImage(source, r.x, r.y, r.w, r.h, 0, 0, W, H);
    var px = cg.getImageData(0, 0, W, H).data, x = new Uint8Array(W * H * 3);
    for (var i = 0, j = 0; i < px.length; i += 4) { x[j++] = px[i]; x[j++] = px[i + 1]; x[j++] = px[i + 2]; }
    return run(x);
  }
  function run(x) {                                    // one model run on an RGB picture W x H -> 10 x 37 probabilities
    var feeds = {}; feeds[session.inputNames[0]] = new root.ort.Tensor('uint8', x, [1, H, W, 3]);
    var timer, late = new Promise(function (_, no) { timer = setTimeout(function () { no(new Error('read timed out')); }, RUN_MS); });
    return Promise.race([session.run(feeds), late]).then(function (res) {
      clearTimeout(timer);
      var name = Object.keys(res).filter(function (n) { return res[n].data && res[n].data.length === SLOTS * ALPHA.length; })[0];
      if (!name) throw new Error('unexpected model output');
      var o = res[name].data, full = [];
      for (var k = 0; k < SLOTS; k++) full.push(Array.prototype.slice.call(o, k * ALPHA.length, (k + 1) * ALPHA.length));
      return full;
    }, function (e) { clearTimeout(timer); throw e; });
  }
  // The plate found inside the box: the band of rows with the most strong left-right brightness changes (a line of characters), then the
  // columns of that band with such changes (runs closer than 2 band heights joined: the gap of the seals; any other run with a quarter of
  // the main run's changes joined too: a district cut off by a wider gap). The crop around it has the margin of the photos the engine was
  // measured on (plate 0.87 of the crop's width, characters' band 0.38 of its height). Null when nothing like a line of characters is there.
  var FW = 192, fcv = null, fcg = null;
  function find(source, box) {
    var fh = Math.max(16, Math.round(FW * box.h / box.w)), x, y, i, j;
    if (!fcg) { var c = document.createElement('canvas'), g2 = c.getContext('2d', { willReadFrequently: true }); if (!g2) return null; fcv = c; fcg = g2; }
    fcv.width = FW; fcv.height = fh;
    fcg.imageSmoothingEnabled = true; fcg.imageSmoothingQuality = 'medium';
    fcg.drawImage(source, box.x, box.y, box.w, box.h, 0, 0, FW, fh);
    var px = fcg.getImageData(0, 0, FW, fh).data, g = new Float32Array(FW * fh);
    for (i = 0, j = 0; i < px.length; i += 4, j++) g[j] = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    var gx = new Float32Array(FW * fh), all = [];
    for (y = 0; y < fh; y++) for (x = 1; x < FW - 1; x++) { var v = Math.abs(g[y * FW + x + 1] - g[y * FW + x - 1]); gx[y * FW + x] = v; all.push(v); }
    all.sort(function (a, b) { return a - b; });
    var thr = Math.max(40, all[Math.floor(all.length * 0.85)]), row = new Float32Array(fh), sm = new Float32Array(fh);
    for (y = 0; y < fh; y++) for (x = 1; x < FW - 1; x++) if (gx[y * FW + x] > thr) row[y]++;
    for (y = 0; y < fh; y++) { var s = 0, n = 0; for (var k = -1; k <= 1; k++) if (y + k >= 0 && y + k < fh) { s += row[y + k]; n++; } sm[y] = s / n; }
    var peak = 0; for (y = 1; y < fh; y++) if (sm[y] > sm[peak]) peak = y;
    if (sm[peak] < 6) return null;
    var lim = sm[peak] * 0.4, y0 = peak, y1 = peak;
    while (y0 > 0 && sm[y0 - 1] >= lim) y0--;
    while (y1 < fh - 1 && sm[y1 + 1] >= lim) y1++;
    var bh = y1 - y0 + 1;
    if (bh < fh * 0.12 || bh < 5) return null;
    var col = new Float32Array(FW), gap = Math.max(2, Math.round(bh * 2)), runs = [], st = -1, last = -1;
    for (x = 0; x < FW; x++) for (y = y0; y <= y1; y++) if (gx[y * FW + x] > thr) col[x]++;
    for (x = 0; x < FW; x++) if (col[x] >= Math.max(1, bh * 0.15)) { if (st < 0 || x - last > gap) { if (st >= 0) runs.push([st, last]); st = x; } last = x; }
    if (st >= 0) runs.push([st, last]);
    if (!runs.length) return null;
    var mass = function (r) { var m = 0; for (var q = r[0]; q <= r[1]; q++) m += col[q]; return m; };
    var best = runs.reduce(function (a, b) { return mass(b) > mass(a) ? b : a; }), bm = mass(best);
    runs.forEach(function (r) { if (mass(r) >= bm * 0.25) best = [Math.min(best[0], r[0]), Math.max(best[1], r[1])]; });
    var tw = best[1] - best[0] + 1;
    if (tw < bh * 1.5) return null;                   // not a line of characters
    var sx = box.w / FW, sy = box.h / fh, cw = tw / 0.87, ch = bh / 0.38, cx = (best[0] + best[1] + 1) / 2, cy = (y0 + y1 + 1) / 2;
    var z = size(source), r = { x: box.x + (cx - cw / 2) * sx, y: box.y + (cy - ch / 2) * sy, w: cw * sx, h: ch * sy };
    var rx0 = Math.max(0, r.x), ry0 = Math.max(0, r.y), rx1 = Math.min(z.w, r.x + r.w), ry1 = Math.min(z.h, r.y + r.h);   // inside the frame
    return rx1 - rx0 > 8 && ry1 - ry0 > 8 ? { x: rx0, y: ry0, w: rx1 - rx0, h: ry1 - ry0, small: bh * sy < 10 } : null;
  }
  function pair(source, r, plates) {                   // two reads (r, and r 8% wider): the verdict on r when both read the same text, each with confidence
    return probs(source, r).then(function (full) {
      var a = decide(full, plates);
      if (!(a.conf >= TAU)) return a;
      return probs(source, second(r, source)).then(function (full2) {
        var b = decide(full2, []);
        if (b.conf >= TAU && b.text === a.text) {
          if (a.clear || a.hit) { a.cands = cands([full, full2], plates); a.fulls = [full, full2]; }   // both reads' alternatives count (a hit: for the
                                                       // look-alike guard of the crop, which may make it NOT SURE; fulls: for measuring)
          return a;
        }
        return { hit: null, text: a.text, chars: a.chars, clear: false, read: '', conf: Math.min(a.conf, b.conf), other: b.text };
      });
    });
  }
  function answered(a) { return !!(a && (a.hit || (a.clear && a.read))); }
  function twinGuard(b, plates) {                      // a read of the plate found in the box (further away), before the page sees it:
    b.found = 1;
    if (b.hit) {                                       // another list plate that looks the same (I/L, 0/O, 8/B ...): NOT SURE, never ON THE LIST
      var k = M.norm(b.hit.plate);
      if (M.near && (plates || []).some(function (q) { var n = M.norm(q); return n && n !== k && M.near(k, [n]) === 0; })) { b.clear = true; b.read = b.hit.plate; b.guard = 'twin'; b.hit = null; }
    } else if (b.clear && !b.guard) {                  // no list plate fits: never NOT NEEDED from this crop (it may have cut characters off the
      b.clear = false; b.read = '';                    // plate, or joined something else to it); nothing is said, the page keeps trying
    }
    return b;
  }
  function readPlate(source, box, plates) {
    var none = { hit: null, text: '', chars: 0, clear: false, read: '' };
    if (BUSY || !box || !(box.w > 8 && box.h > 8)) return Promise.resolve(none);
    BUSY = true;
    var f = null;
    return init().then(function () {
      return pair(source, box, plates);
    }).then(function (a) {                             // the box read answered: that is the answer. Else the plate found in the box, read the same way
      if (answered(a)) return a;
      f = find(source, box);
      if (f && f.small) { a.hint = 'closer'; return a; }   // the characters are too few pixels high to read: the page says "Move closer"
      if (!f || f.w > box.w * 0.99) return a;          // nothing found, or it fills the box: the box read was already the tight read
      return pair(source, f, plates).then(function (b) {
        b = twinGuard(b, plates);
        if (answered(b)) return b;
        if (f.w < box.w * 0.75 && !(b.text && (M.bestPlate(b.text, plates) || (M.near && M.near(b.text, plates || []) === 0)))) a.hint = 'closer';   // a plate small in the box that neither read
                                                       // could answer, and not a list plate read without confidence: "Move closer"
        return a;
      });
    }).then(function (r) { BUSY = false; return r; }, function (e) { BUSY = false; throw e; });
  }

  function busy() { return BUSY; }

  root.YFPlate = { init: init, readPlate: readPlate, busy: busy,
                   decide: decide, cands: cands, find: find, twin: twinGuard, probs: function (s, r) { return init().then(function () { return probs(s, r); }); } };   // for tests: one read, its verdict
})(typeof window !== 'undefined' ? window : this);
